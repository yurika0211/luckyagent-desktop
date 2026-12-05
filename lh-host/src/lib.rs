//! Find or start a loopback `lh serve`, then stop only a child this process spawned.
//!
//! No GTK, no Tauri, no HTTP client crate. Health is one HTTP/1.1 GET over `TcpStream`.

use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde::Deserialize;

pub mod collector;
pub mod secret_store;

pub const DEFAULT_BIND: &str = "127.0.0.1";
pub const DEFAULT_START_PORT: u16 = 9090;
pub const PORT_TRIES: u16 = 20;
pub const HEALTH_PATH: &str = "/api/v1/health/live";
pub const HEALTH_TIMEOUT: Duration = Duration::from_millis(300);
pub const POLL_INTERVAL: Duration = Duration::from_millis(200);
pub const SPAWN_DEADLINE: Duration = Duration::from_secs(20);
pub const LOG_TAIL_LINES: usize = 40;

const STOP_WAIT: Duration = Duration::from_millis(800);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostConfig {
    pub lh_path: Option<PathBuf>,
    pub bind_addr: String,
    pub start_port: u16,
}

impl Default for HostConfig {
    fn default() -> Self {
        Self {
            lh_path: None,
            bind_addr: DEFAULT_BIND.to_string(),
            start_port: DEFAULT_START_PORT,
        }
    }
}

#[derive(Debug, Deserialize)]
struct ConfigFile {
    lh_path: Option<String>,
    bind_addr: Option<String>,
    start_port: Option<u16>,
}

#[derive(Debug)]
pub enum ConfigError {
    Io(std::io::Error),
    Toml(toml::de::Error),
    Bind(String),
}

impl std::fmt::Display for ConfigError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ConfigError::Io(err) => write!(f, "read config: {err}"),
            ConfigError::Toml(err) => write!(f, "parse config: {err}"),
            ConfigError::Bind(addr) => write!(f, "bind_addr {addr} is not loopback"),
        }
    }
}

impl std::error::Error for ConfigError {}

/// Client address. Only `127.0.0.1`, `localhost`, and `::1`, with an optional port.
/// `127.0.0.8` is loopback for a bind socket and is still rejected here: the
/// issue allows those three names only.
pub fn accept_client_address(raw: &str) -> Result<(String, u16), ConfigError> {
    let text = raw.trim();
    let (host, port) = split_host_port(text).ok_or_else(|| ConfigError::Bind(text.to_string()))?;
    let normalized = host.trim_matches(|ch| ch == '[' || ch == ']').to_ascii_lowercase();
    if normalized != "127.0.0.1" && normalized != "localhost" && normalized != "::1" {
        return Err(ConfigError::Bind(text.to_string()));
    }
    if port == 0 {
        return Err(ConfigError::Bind(text.to_string()));
    }
    Ok((normalized, port))
}

fn split_host_port(text: &str) -> Option<(String, u16)> {
    let no_scheme = text
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(text);
    if no_scheme.contains('/') || no_scheme.contains('?') || no_scheme.contains('#') || no_scheme.contains('@') {
        return None;
    }
    let no_path = no_scheme;
    if let Some(rest) = no_path.strip_prefix('[') {
        let (host, port) = rest.split_once("]:")?;
        let port: u16 = port.parse().ok()?;
        return Some((host.to_string(), port));
    }
    match no_path.rsplit_once(':') {
        Some((host, port)) if !host.is_empty() && !host.contains(':') => {
            let port: u16 = port.parse().ok()?;
            Some((host.to_string(), port))
        }
        _ => None,
    }
}

/// Loopback only. `0.0.0.0`, `::`, and public addresses are rejected.
pub fn validate_bind(addr: &str) -> Result<(), ConfigError> {
    let ip: IpAddr = addr
        .parse()
        .map_err(|_| ConfigError::Bind(addr.to_string()))?;
    let ok = match ip {
        IpAddr::V4(v4) => v4.is_loopback(),
        IpAddr::V6(v6) => v6.is_loopback(),
    };
    if ok {
        Ok(())
    } else {
        Err(ConfigError::Bind(addr.to_string()))
    }
}

/// `$LUCKYAGENT_DESKTOP_CONFIG`, else `$XDG_CONFIG_HOME/luckyagent-desktop/config.toml`,
/// else `~/.config/luckyagent-desktop/config.toml`.
pub fn config_path(env: &dyn Env) -> Option<PathBuf> {
    if let Some(over) = env.var("LUCKYAGENT_DESKTOP_CONFIG") {
        if !over.is_empty() {
            return Some(PathBuf::from(over));
        }
    }
    if let Some(xdg) = env.var("XDG_CONFIG_HOME") {
        if !xdg.is_empty() {
            return Some(Path::new(&xdg).join("luckyagent-desktop").join("config.toml"));
        }
    }
    env.var("HOME")
        .filter(|home| !home.is_empty())
        .map(|home| {
            Path::new(&home)
                .join(".config")
                .join("luckyagent-desktop")
                .join("config.toml")
        })
}

pub fn load_config(path: Option<&Path>) -> Result<HostConfig, ConfigError> {
    let Some(path) = path else {
        return Ok(HostConfig::default());
    };
    if !path.exists() {
        return Ok(HostConfig::default());
    }
    let text = fs::read_to_string(path).map_err(ConfigError::Io)?;
    parse_config(&text)
}

pub fn parse_config(text: &str) -> Result<HostConfig, ConfigError> {
    if text.trim().is_empty() {
        return Ok(HostConfig::default());
    }
    let file: ConfigFile = toml::from_str(text).map_err(ConfigError::Toml)?;
    let bind = file
        .bind_addr
        .unwrap_or_else(|| DEFAULT_BIND.to_string());
    validate_bind(&bind)?;
    let lh_path = file.lh_path.filter(|value| !value.is_empty()).map(PathBuf::from);
    Ok(HostConfig {
        lh_path,
        bind_addr: bind,
        start_port: file.start_port.unwrap_or(DEFAULT_START_PORT),
    })
}

pub trait Env {
    fn var(&self, key: &str) -> Option<String>;
}

pub struct ProcessEnv;

impl Env for ProcessEnv {
    fn var(&self, key: &str) -> Option<String> {
        std::env::var(key).ok()
    }
}

/// First executable wins: configured path, `LUCKYAGENT_LH`, the known ELF, then `lh` on `PATH`.
pub fn find_binary(config: &HostConfig, env: &dyn Env) -> Option<PathBuf> {
    if let Some(path) = &config.lh_path {
        if is_executable(path) {
            return Some(path.clone());
        }
    }
    if let Some(from_env) = env.var("LUCKYAGENT_LH") {
        let path = PathBuf::from(from_env);
        if is_executable(&path) {
            return Some(path);
        }
    }
    if let Some(home) = env.var("HOME") {
        let elf = Path::new(&home).join(".local/share/luckyagent/lh");
        if is_executable(&elf) {
            return Some(elf);
        }
    }
    if let Some(path_var) = env.var("PATH") {
        for dir in path_var.split(':') {
            if dir.is_empty() {
                continue;
            }
            let candidate = Path::new(dir).join("lh");
            if is_executable(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

fn is_executable(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(path)
            .map(|meta| meta.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        true
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Probe {
    Healthy { body: String },
    Refused,
    Occupied,
}

impl Probe {
    pub fn is_healthy(&self) -> bool {
        matches!(self, Probe::Healthy { .. })
    }
}

/// What a health body is allowed to prove. lh today returns `status` and a
/// build `version`. It has no product name and no protocol version. Callers
/// pass the marks they observed; this function does not invent them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IdentityView {
    pub status_healthy: bool,
    pub version: Option<String>,
    /// Present only when the body actually carried a product mark.
    pub product: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IdentityDecision {
    /// Healthy, and every mark that was present matches.
    Match,
    /// The body named a product or version and it does not match.
    Mismatch,
    /// Not a healthy lh. Do not treat this as a foreign product.
    NotHealthy,
}

pub fn decide_identity(view: &IdentityView, expect_version: Option<&str>, expect_product: Option<&str>) -> IdentityDecision {
    if !view.status_healthy {
        return IdentityDecision::NotHealthy;
    }
    if let Some(expect) = expect_product {
        match &view.product {
            Some(got) if got == expect => {}
            _ => return IdentityDecision::Mismatch,
        }
    } else if view.product.is_some() {
        // A product mark we did not ask for is still a mark. Attaching would
        // hide it. Refuse until the caller names the expected product.
        return IdentityDecision::Mismatch;
    }
    if let Some(expect) = expect_version {
        match &view.version {
            Some(got) if got == expect => {}
            _ => return IdentityDecision::Mismatch,
        }
    }
    IdentityDecision::Match
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttachGate {
    Attach,
    /// Do not send the key, do not load the web UI, do not stop the process.
    Refuse,
}

/// Read the marks lh actually returns. Missing `product` stays None.
/// This does not add a product field to the protocol.
pub fn identity_from_health_body(body: &str) -> IdentityView {
    let compact: String = body.chars().filter(|ch| !ch.is_whitespace()).collect();
    let status_healthy = compact.contains("\"status\":\"healthy\"");
    IdentityView {
        status_healthy,
        version: json_string_field(&compact, "version"),
        product: json_string_field(&compact, "product"),
    }
}

fn json_string_field(compact: &str, name: &str) -> Option<String> {
    let needle = format!("\"{name}\":\"");
    let start = compact.find(&needle)? + needle.len();
    let rest = &compact[start..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}

pub fn gate_attach(decision: IdentityDecision) -> AttachGate {
    match decision {
        IdentityDecision::Match => AttachGate::Attach,
        IdentityDecision::Mismatch | IdentityDecision::NotHealthy => AttachGate::Refuse,
    }
}

pub fn health_url(bind: &str, port: u16) -> String {
    format!("http://{bind}:{port}{HEALTH_PATH}")
}

/// One GET. 200 with a body containing `"status":"healthy"` (whitespace ignored) is healthy.
/// Connection refused is a free port. Anything else is occupied by something else.
pub fn probe_health(bind: &str, port: u16, timeout: Duration) -> Probe {
    let ip: IpAddr = match bind.parse() {
        Ok(ip) => ip,
        Err(_) => return Probe::Occupied,
    };
    let addr = SocketAddr::new(ip, port);
    let mut stream = match TcpStream::connect_timeout(&addr, timeout) {
        Ok(stream) => stream,
        Err(err) if err.kind() == std::io::ErrorKind::ConnectionRefused => return Probe::Refused,
        Err(_) => return Probe::Occupied,
    };
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let request = format!(
        "GET {HEALTH_PATH} HTTP/1.1\r\nHost: {bind}:{port}\r\nConnection: close\r\nAccept: application/json\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return Probe::Occupied;
    }
    let mut buf = Vec::new();
    let mut chunk = [0_u8; 1024];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.len() > 16 * 1024 {
                    break;
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock || err.kind() == std::io::ErrorKind::TimedOut => {
                break;
            }
            Err(_) => return Probe::Occupied,
        }
    }
    if http_status_ok(&buf) && body_is_healthy(&buf) {
        let text = String::from_utf8_lossy(&buf);
        let body = text.split("\r\n\r\n").nth(1).unwrap_or("").to_string();
        Probe::Healthy { body }
    } else {
        Probe::Occupied
    }
}

fn http_status_ok(raw: &[u8]) -> bool {
    let text = String::from_utf8_lossy(raw);
    let status = text.lines().next().unwrap_or("");
    status.starts_with("HTTP/1.1 200") || status.starts_with("HTTP/1.0 200")
}

fn body_is_healthy(raw: &[u8]) -> bool {
    let text = String::from_utf8_lossy(raw);
    let compact: String = text.chars().filter(|ch| !ch.is_whitespace()).collect();
    compact.contains("\"status\":\"healthy\"") || compact.contains("\"status\":\'healthy\'")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionKind {
    Attach,
    Spawn,
}

#[derive(Debug)]
pub struct HostError {
    pub message: String,
    pub log_tail: String,
}

impl std::fmt::Display for HostError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for HostError {}

pub struct Session {
    kind: SessionKind,
    bind: String,
    port: u16,
    binary: PathBuf,
    child: Option<Child>,
    logs: LogPaths,
    /// True only for a process this launch spawned. A crash rediscovery
    /// constructs an attach session, so it does not inherit stop rights.
    owns_stop: bool,
}

impl Session {
    pub fn kind(&self) -> SessionKind {
        self.kind
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn bind(&self) -> &str {
        &self.bind
    }

    pub fn binary(&self) -> &Path {
        &self.binary
    }

    pub fn health_url(&self) -> String {
        health_url(&self.bind, self.port)
    }

    pub fn logs(&self) -> &LogPaths {
        &self.logs
    }

    pub fn owns_stop(&self) -> bool {
        self.owns_stop
    }
}

/// A healthy loopback service found after a crash. No child, no stop right.
pub fn rediscover(bind: &str, port: u16, binary: PathBuf, logs: LogPaths) -> Session {
    Session {
        kind: SessionKind::Attach,
        bind: bind.to_string(),
        port,
        binary,
        child: None,
        logs,
        owns_stop: false,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LaunchClaim {
    /// This process may start discovery. The second claim must focus the existing instance.
    First,
    AlreadyRunning,
}

/// In-memory single-instance gate. The real window focus stays in the shell.
/// A second claim does not create another process manager.
pub fn claim_launch(already_held: bool) -> LaunchClaim {
    if already_held {
        LaunchClaim::AlreadyRunning
    } else {
        LaunchClaim::First
    }
}

/// Exclusive lock file. The holder keeps `file` open. Drop releases it, so a
/// crash does not leave a stop right or a stuck claim behind.
pub struct InstanceLock {
    file: fs::File,
}

/// Try to become the only process manager. `AlreadyRunning` means another
/// live process holds the lock. A dead holder does not keep it.
pub fn try_lock_instance(path: &Path) -> Result<InstanceLock, LaunchClaim> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|_| LaunchClaim::AlreadyRunning)?;
    }
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(path)
        .map_err(|_| LaunchClaim::AlreadyRunning)?;
    #[cfg(unix)]
    {
        let fd = std::os::unix::io::AsRawFd::as_raw_fd(&file);
        if unsafe { flock_exclusive(fd) } != 0 {
            return Err(LaunchClaim::AlreadyRunning);
        }
    }
    let _ = writeln!(&file, "{}", std::process::id());
    Ok(InstanceLock { file })
}

#[cfg(unix)]
unsafe fn flock_exclusive(fd: std::os::unix::io::RawFd) -> i32 {
    extern "C" {
        fn flock(fd: i32, op: i32) -> i32;
    }
    flock(fd, 2 | 4) // LOCK_EX | LOCK_NB
}

#[cfg(unix)]
fn flock_unlock(fd: std::os::unix::io::RawFd) {
    extern "C" {
        fn flock(fd: i32, op: i32) -> i32;
    }
    unsafe {
        flock(fd, 8); // LOCK_UN
    }
}

impl Drop for InstanceLock {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            let fd = std::os::unix::io::AsRawFd::as_raw_fd(&self.file);
            flock_unlock(fd);
        }
    }
}

pub fn instance_lock_path(env: &dyn Env) -> PathBuf {
    log_paths(env).desktop.parent().unwrap_or(Path::new(".")).join("instance.lock")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartGuard {
    Proceed,
    Busy,
}

/// A retry that is already probing must not start a second `lh`.
pub fn guard_start(inflight: bool) -> StartGuard {
    if inflight {
        StartGuard::Busy
    } else {
        StartGuard::Proceed
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogPaths {
    pub desktop: PathBuf,
    pub lh: PathBuf,
}

pub fn log_paths(env: &dyn Env) -> LogPaths {
    let root = if let Some(xdg) = env.var("XDG_DATA_HOME") {
        if xdg.is_empty() {
            default_data_home(env)
        } else {
            PathBuf::from(xdg)
        }
    } else {
        default_data_home(env)
    };
    let dir = root.join("luckyagent-desktop");
    LogPaths {
        desktop: dir.join("desktop.log"),
        lh: dir.join("lh.log"),
    }
}

fn default_data_home(env: &dyn Env) -> PathBuf {
    match env.var("HOME") {
        Some(home) if !home.is_empty() => Path::new(&home).join(".local/share"),
        _ => PathBuf::from(".local/share"),
    }
}

pub fn desktop_log(paths: &LogPaths, line: &str) {
    if let Some(parent) = paths.desktop.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&paths.desktop) {
        let _ = writeln!(file, "{line}");
    }
}

pub fn tail_lines(path: &Path, n: usize) -> String {
    let Ok(text) = fs::read_to_string(path) else {
        return String::new();
    };
    let lines: Vec<&str> = text.lines().collect();
    let start = lines.len().saturating_sub(n);
    lines[start..].join("\n")
}

/// Attach to a healthy loopback server, or spawn `lh serve --addr <bind>:<port>`.
pub fn start(config: &HostConfig, env: &dyn Env) -> Result<Session, HostError> {
    let logs = log_paths(env);
    if let Err(err) = validate_bind(&config.bind_addr) {
        return Err(fail(&logs, err.to_string()));
    }
    let Some(binary) = find_binary(config, env) else {
        return Err(fail(&logs, "lh binary not found".to_string()));
    };
    desktop_log(&logs, &format!("search hit {}", binary.display()));

    for offset in 0..PORT_TRIES {
        let port = match config.start_port.checked_add(offset) {
            Some(port) => port,
            None => break,
        };
        match probe_health(&config.bind_addr, port, HEALTH_TIMEOUT) {
            Probe::Healthy { body } => {
                let identity = identity_from_health_body(&body);
                if identity.product.is_some()
                    && gate_attach(decide_identity(&identity, None, Some("luckyagent"))) != AttachGate::Attach
                {
                    desktop_log(&logs, &format!("identity mismatch on {port}; leave the process"));
                    return Err(fail(
                        &logs,
                        "身份不匹配：不发送密钥，不装入网页，不停止占用进程".to_string(),
                    ));
                }
                desktop_log(&logs, &format!("attach {bind}:{port}", bind = config.bind_addr));
                return Ok(Session {
                    kind: SessionKind::Attach,
                    bind: config.bind_addr.clone(),
                    port,
                    binary,
                    child: None,
                    logs,
                    owns_stop: false,
                });
            }
            Probe::Refused => {
                return spawn_and_wait(config, binary, port, logs);
            }
            Probe::Occupied => {
                desktop_log(&logs, &format!("skip occupied {port}"));
            }
        }
    }
    Err(fail(
        &logs,
        format!("no free healthy port in {PORT_TRIES} tries from {}", config.start_port),
    ))
}

struct SpawnWait {
    deadline: Duration,
    poll: Duration,
    health_timeout: Duration,
}

fn production_wait() -> SpawnWait {
    SpawnWait {
        deadline: SPAWN_DEADLINE,
        poll: POLL_INTERVAL,
        health_timeout: HEALTH_TIMEOUT,
    }
}

fn spawn_and_wait(
    config: &HostConfig,
    binary: PathBuf,
    port: u16,
    logs: LogPaths,
) -> Result<Session, HostError> {
    spawn_child_for(config, binary, port, logs, &production_wait(), false)
}

/// Waits only on `child`. A timeout signals that process group, never whatever
/// else is already listening on `port`.
/// `require_new_listener` is for a replacement on a port the old process still
/// holds. A healthy reply from that old process is not a successful start.
fn spawn_child_for(
    config: &HostConfig,
    binary: PathBuf,
    port: u16,
    logs: LogPaths,
    wait: &SpawnWait,
    require_new_listener: bool,
) -> Result<Session, HostError> {
    if let Some(parent) = logs.lh.parent() {
        fs::create_dir_all(parent).map_err(|err| fail(&logs, format!("lh log dir: {err}")))?;
    }
    let log_file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&logs.lh)
        .map_err(|err| fail(&logs, format!("lh log: {err}")))?;
    let log_err = log_file
        .try_clone()
        .map_err(|err| fail(&logs, format!("lh log: {err}")))?;
    let addr = format!("{}:{port}", config.bind_addr);
    desktop_log(&logs, &format!("spawn {} serve --addr {addr}", binary.display()));

    let mut command = Command::new(&binary);
    command
        .arg("serve")
        .arg("--addr")
        .arg(&addr)
        .stdin(Stdio::null())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(log_err));
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let child = command.spawn().map_err(|err| fail(&logs, format!("spawn lh: {err}")))?;
    let child_pid = child.id();
    match wait_until_healthy(child, &config.bind_addr, port, binary, logs, wait, require_new_listener, child_pid) {
        Ok(session) => Ok(session),
        Err((mut failed, err)) => {
            stop_owned(&mut failed);
            Err(err)
        }
    }
}

fn wait_until_healthy(
    child: Child,
    bind: &str,
    port: u16,
    binary: PathBuf,
    logs: LogPaths,
    wait: &SpawnWait,
    require_new_listener: bool,
    child_pid: u32,
) -> Result<Session, (Session, HostError)> {
    let mut session = Session {
        kind: SessionKind::Spawn,
        bind: bind.to_string(),
        port,
        binary,
        child: Some(child),
        logs,
        owns_stop: true,
    };
    let deadline = Instant::now() + wait.deadline;
    loop {
        let healthy = probe_health(&session.bind, session.port, wait.health_timeout).is_healthy();
        let listener_is_new = !require_new_listener || port_listener_is(child_pid, port);
        if healthy && listener_is_new {
            desktop_log(&session.logs, &format!("spawned healthy on {port}"));
            return Ok(session);
        }
        if let Some(child) = session.child.as_mut() {
            if let Ok(Some(status)) = child.try_wait() {
                let tail = tail_lines(&session.logs.lh, LOG_TAIL_LINES);
                return Err((
                    session,
                    HostError {
                        message: format!("lh exited before healthy: {status}"),
                        log_tail: tail,
                    },
                ));
            }
        }
        if Instant::now() >= deadline {
            let tail = tail_lines(&session.logs.lh, LOG_TAIL_LINES);
            return Err((
                session,
                HostError {
                    message: format!("lh did not become healthy within {}s", wait.deadline.as_secs()),
                    log_tail: tail,
                },
            ));
        }
        thread::sleep(wait.poll);
    }
}

fn fail(logs: &LogPaths, message: String) -> HostError {
    desktop_log(logs, &message);
    HostError {
        message,
        log_tail: tail_lines(&logs.lh, LOG_TAIL_LINES),
    }
}

/// SIGTERM the spawned process group, then SIGKILL if it is still alive.
/// An attached server is left running.
pub fn stop(session: &mut Session) {
    if !session.owns_stop || session.kind != SessionKind::Spawn {
        desktop_log(&session.logs, "exit attach; leave existing lh");
        return;
    }
    stop_owned(session);
}

/// Confirmed restart of the process this launch started. An attached session
/// returns false and the caller must only tell the user to restart it.
pub fn restart_owned(session: &Session) -> bool {
    session.owns_stop && session.kind == SessionKind::Spawn
}

/// Starts the replacement before the old child is stopped. A failed start
/// leaves the original session running. An attached session is not touched.
///
/// The same port is still occupied by the old process, so a healthy probe
/// there is not proof that the new child is up. The new child must be the
/// listener, and it must still be running. A timeout or an early exit stops
/// only that new child. The old child keeps the session.
pub fn replace_owned(session: &mut Session) -> Result<(), HostError> {
    replace_owned_for(session, &production_wait())
}

fn replace_owned_for(session: &mut Session, wait: &SpawnWait) -> Result<(), HostError> {
    if !restart_owned(session) {
        return Err(HostError {
            message: "这个窗口没有停止权".to_string(),
            log_tail: String::new(),
        });
    }
    let original_pid = session.child.as_ref().map(Child::id);
    let config = HostConfig {
        lh_path: Some(session.binary.clone()),
        bind_addr: session.bind.clone(),
        start_port: session.port,
    };
    let spawned = spawn_child_for(
        &config,
        session.binary.clone(),
        session.port,
        session.logs.clone(),
        wait,
        true,
    );
    let mut next = match spawned {
        Ok(next) => next,
        Err(err) => return Err(err),
    };
    let replacement_alive = match next.child.as_mut().and_then(|child| child.try_wait().ok()) {
        Some(status) => status.is_none(),
        None => false,
    };
    let same_process = next.child.as_ref().map(Child::id) == original_pid;
    if !replacement_alive || same_process {
        let message = if same_process {
            "新进程与原进程是同一个，不替换".to_string()
        } else {
            "新进程在健康检查时已经退出".to_string()
        };
        let tail = tail_lines(&next.logs.lh, LOG_TAIL_LINES);
        stop_owned(&mut next);
        return Err(HostError { message, log_tail: tail });
    }
    stop_owned(session);
    *session = next;
    Ok(())
}

/// True when `pid` is the process listening on loopback `port`.
fn port_listener_is(pid: u32, port: u16) -> bool {
    #[cfg(unix)]
    {
        let needle = format!(":{port:04X}");
        let Ok(table) = fs::read_to_string("/proc/net/tcp") else {
            return false;
        };
        let mut inodes = Vec::new();
        for line in table.lines().skip(1) {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() < 10 || cols[3] != "0A" || !cols[1].ends_with(needle.as_str()) {
                continue;
            }
            inodes.push(format!("socket:[{}]", cols[9]));
        }
        if inodes.is_empty() {
            return false;
        }
        let Ok(fds) = fs::read_dir(format!("/proc/{pid}/fd")) else {
            return false;
        };
        for fd in fds.flatten() {
            let Ok(link) = fs::read_link(fd.path()) else {
                continue;
            };
            let text = link.to_string_lossy();
            if inodes.iter().any(|inode| text.as_ref() == inode) {
                return true;
            }
        }
        false
    }
    #[cfg(not(unix))]
    {
        let _ = (pid, port);
        false
    }
}

fn stop_owned(session: &mut Session) {
    let Some(child) = session.child.as_mut() else {
        return;
    };
    let pid = child.id();
    desktop_log(&session.logs, &format!("stop spawned pid {pid}"));
    #[cfg(unix)]
    {
        signal_group(pid, libc_sigterm());
    }
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) if started.elapsed() < STOP_WAIT => thread::sleep(Duration::from_millis(50)),
            Ok(None) => break,
            Err(_) => break,
        }
    }
    #[cfg(unix)]
    {
        signal_group(pid, libc_sigkill());
    }
    let _ = child.wait();
}

#[cfg(unix)]
fn libc_sigterm() -> i32 {
    15
}

#[cfg(unix)]
fn libc_sigkill() -> i32 {
    9
}

#[cfg(unix)]
fn signal_group(pid: u32, sig: i32) {
    // Child was started with process_group(0), so its pgid equals its pid.
    unsafe {
        libc_kill(-(pid as i32), sig);
    }
}

#[cfg(unix)]
unsafe fn libc_kill(pid: i32, sig: i32) -> i32 {
    extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }
    kill(pid, sig)
}

/// Drop still stops a spawned child. Attach stays untouched.
impl Drop for Session {
    fn drop(&mut self) {
        stop(self);
    }
}

#[cfg(test)]
fn unused_loopback_port() -> u16 {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    listener.local_addr().expect("addr").port()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::net::TcpListener;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::{Arc, Mutex};

    struct MapEnv {
        vars: HashMap<String, String>,
    }

    impl Env for MapEnv {
        fn var(&self, key: &str) -> Option<String> {
            self.vars.get(key).cloned()
        }
    }

    fn scratch() -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("lh-host-{nanos}-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn shell_quote(path: &Path) -> String {
        format!("'{}'", path.display().to_string().replace('\'', "'\\''"))
    }

    fn write_exec(path: &Path, body: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, body).unwrap();
        let mut perms = fs::metadata(path).unwrap().permissions();
        perms.set_mode(0o755);
        fs::set_permissions(path, perms).unwrap();
    }

    #[test]
    fn default_config_and_missing_file() {
        let cfg = HostConfig::default();
        assert_eq!(cfg.bind_addr, "127.0.0.1");
        assert_eq!(cfg.start_port, 9090);
        assert!(cfg.lh_path.is_none());
        let missing = scratch().join("nope.toml");
        let loaded = load_config(Some(&missing)).unwrap();
        assert_eq!(loaded, HostConfig::default());
        assert_eq!(load_config(None).unwrap(), HostConfig::default());
    }

    #[test]
    fn client_address_allows_only_three_names() {
        assert!(accept_client_address("http://192.0.2.10:9090").is_err());
        assert!(accept_client_address("http://0.0.0.0:9090").is_err());
        assert!(accept_client_address("http://127.0.0.8:9090").is_err());
        assert!(accept_client_address("http://example.com:9090").is_err());
        assert_eq!(accept_client_address("127.0.0.1:9091").unwrap(), ("127.0.0.1".into(), 9091));
        assert_eq!(accept_client_address("http://localhost:9090").unwrap(), ("localhost".into(), 9090));
        assert_eq!(accept_client_address("http://[::1]:9090").unwrap(), ("::1".into(), 9090));
        assert!(accept_client_address("http://127.0.0.1:9090/extra").is_err());
    }

    #[test]
    fn identity_mismatch_refuses_key_ui_and_stop() {
        let foreign = IdentityView {
            status_healthy: true,
            version: Some("v0.21.0".into()),
            product: Some("other".into()),
        };
        assert_eq!(
            gate_attach(decide_identity(&foreign, None, Some("luckyagent"))),
            AttachGate::Refuse
        );
        let unmarked = IdentityView {
            status_healthy: true,
            version: Some("v0.21.0".into()),
            product: None,
        };
        // No product mark in the body, and the caller does not demand one.
        // Version matches, so this is the current lh health body.
        assert_eq!(
            decide_identity(&unmarked, Some("v0.21.0"), None),
            IdentityDecision::Match
        );
        assert_eq!(
            decide_identity(&unmarked, Some("v9"), None),
            IdentityDecision::Mismatch
        );
        // A product mark we did not expect is a mismatch. Do not attach.
        assert_eq!(decide_identity(&foreign, None, None), IdentityDecision::Mismatch);
        let dead = IdentityView { status_healthy: false, version: None, product: None };
        assert_eq!(gate_attach(decide_identity(&dead, None, None)), AttachGate::Refuse);
        let body = r#"{"status":"healthy","version":"v0.21.0"}"#;
        let parsed = identity_from_health_body(body);
        assert_eq!(parsed.product, None);
        assert_eq!(parsed.version.as_deref(), Some("v0.21.0"));
        assert_eq!(gate_attach(decide_identity(&parsed, Some("v0.21.0"), None)), AttachGate::Attach);
        let marked = identity_from_health_body(r#"{"status":"healthy","product":"other"}"#);
        assert_eq!(gate_attach(decide_identity(&marked, None, Some("luckyagent"))), AttachGate::Refuse);
    }

    #[test]
    fn second_launch_does_not_claim_and_crash_rediscovery_has_no_stop() {
        assert_eq!(claim_launch(false), LaunchClaim::First);
        assert_eq!(claim_launch(true), LaunchClaim::AlreadyRunning);
        let dir = scratch();
        let lock_path = dir.join("instance.lock");
        let first = try_lock_instance(&lock_path).expect("first lock");
        assert!(try_lock_instance(&lock_path).is_err());
        drop(first);
        let again = try_lock_instance(&lock_path).expect("lock after release");
        drop(again);
        assert_eq!(guard_start(false), StartGuard::Proceed);
        assert_eq!(guard_start(true), StartGuard::Busy);
        let logs = LogPaths {
            desktop: PathBuf::from("/tmp/unused-desktop.log"),
            lh: PathBuf::from("/tmp/unused-lh.log"),
        };
        let mut session = rediscover("127.0.0.1", 9090, PathBuf::from("lh"), logs);
        assert_eq!(session.kind(), SessionKind::Attach);
        assert!(!session.owns_stop());
        assert!(!restart_owned(&session));
        let err = replace_owned(&mut session).expect_err("attach");
        assert!(err.message.contains("没有停止权"));
        assert_eq!(session.kind(), SessionKind::Attach);
    }

    #[test]
    fn replace_owned_keeps_the_child_when_the_binary_is_missing() {
        let logs = LogPaths {
            desktop: PathBuf::from("/tmp/unused-desktop.log"),
            lh: PathBuf::from("/tmp/unused-lh.log"),
        };
        let mut session = Session {
            kind: SessionKind::Spawn,
            bind: "127.0.0.1".into(),
            port: 9,
            binary: PathBuf::from("/no/such/lh"),
            child: None,
            logs,
            owns_stop: true,
        };
        assert!(replace_owned(&mut session).is_err());
        assert!(session.owns_stop());
        assert_eq!(session.port(), 9);
        assert_eq!(session.binary(), PathBuf::from("/no/such/lh"));
        assert!(session.child.is_none());
    }

    fn short_wait() -> SpawnWait {
        SpawnWait {
            deadline: Duration::from_millis(350),
            poll: Duration::from_millis(40),
            health_timeout: Duration::from_millis(80),
        }
    }

    /// Answers health probes with HTTP 500 so they finish immediately.
    fn occupy_unhealthy(port: u16) -> std::thread::JoinHandle<()> {
        thread::spawn(move || {
            let listener = TcpListener::bind(("127.0.0.1", port)).expect("occupy");
            let _ = listener.set_nonblocking(true);
            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline {
                match listener.accept() {
                    Ok((mut sock, _)) => {
                        let _ = sock.write_all(b"HTTP/1.1 500 No\r\nContent-Length: 2\r\nConnection: close\r\n\r\nno");
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        })
    }

    fn spawn_grouped(binary: &Path) -> Child {
        let mut command = Command::new(binary);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        command.spawn().expect("spawn grouped")
    }

    fn owned_session(binary: PathBuf, port: u16, child: Child, logs: LogPaths) -> Session {
        Session {
            kind: SessionKind::Spawn,
            bind: "127.0.0.1".into(),
            port,
            binary,
            child: Some(child),
            logs,
            owns_stop: true,
        }
    }

    fn pid_alive(pid: u32) -> bool {
        Path::new(&format!("/proc/{pid}")).exists()
    }

    #[test]
    fn replace_owned_timeout_stops_only_the_new_child() {
        let port = unused_loopback_port();
        let occupier = occupy_unhealthy(port);
        thread::sleep(Duration::from_millis(20));
        let dir = scratch();
        let hang = dir.join("hang");
        write_exec(&hang, "#!/bin/sh\nwhile true; do sleep 1; done\n");
        let old = spawn_grouped(&hang);
        let old_pid = old.id();
        let logs = LogPaths {
            desktop: dir.join("desktop.log"),
            lh: dir.join("lh.log"),
        };
        let mut session = owned_session(hang, port, old, logs);
        let err = replace_owned_for(&mut session, &short_wait()).expect_err("timeout");
        assert!(err.message.contains("did not become healthy") || err.message.contains("已经退出"), "{}", err.message);
        assert!(pid_alive(old_pid), "original {old_pid} died");
        assert_eq!(session.child.as_ref().map(Child::id), Some(old_pid));
        assert!(session.owns_stop());
        assert_eq!(session.kind(), SessionKind::Spawn);
        assert_eq!(session.port(), port);
        stop(&mut session);
        let _ = occupier.join();
        let gone = (0..30).any(|_| {
            thread::sleep(Duration::from_millis(50));
            !pid_alive(old_pid)
        });
        assert!(gone, "original {old_pid} still alive after explicit stop");
    }

    #[test]
    fn replace_owned_early_exit_keeps_the_original() {
        let port = unused_loopback_port();
        let occupier = occupy_unhealthy(port);
        thread::sleep(Duration::from_millis(20));
        let dir = scratch();
        let old_bin = dir.join("old");
        write_exec(&old_bin, "#!/bin/sh\nwhile true; do sleep 1; done\n");
        let exit_bin = dir.join("exit");
        write_exec(&exit_bin, "#!/bin/sh\nexit 7\n");
        let old = spawn_grouped(&old_bin);
        let old_pid = old.id();
        let logs = LogPaths {
            desktop: dir.join("desktop.log"),
            lh: dir.join("lh.log"),
        };
        let mut session = owned_session(exit_bin, port, old, logs);
        let err = replace_owned_for(&mut session, &short_wait()).expect_err("exit");
        assert!(err.message.contains("exited before healthy"), "{}", err.message);
        assert!(pid_alive(old_pid), "original {old_pid} died");
        assert_eq!(session.child.as_ref().map(Child::id), Some(old_pid));
        assert!(session.owns_stop());
        assert_eq!(session.port(), port);
        stop(&mut session);
        let _ = occupier.join();
    }

    #[test]
    fn reject_non_loopback_bind() {
        for bad in ["0.0.0.0", "::", "8.8.8.8", "192.168.1.9", "not-an-ip"] {
            assert!(validate_bind(bad).is_err(), "{bad}");
            let text = format!("bind_addr = \"{bad}\"");
            assert!(parse_config(&text).is_err(), "{bad}");
        }
        assert!(validate_bind("127.0.0.1").is_ok());
        assert!(validate_bind("127.0.0.8").is_ok());
        assert!(validate_bind("::1").is_ok());
        let cfg = parse_config("lh_path = \"/tmp/lh\"\nstart_port = 19090\n").unwrap();
        assert_eq!(cfg.start_port, 19090);
        assert_eq!(cfg.lh_path.unwrap(), PathBuf::from("/tmp/lh"));
    }

    #[test]
    fn binary_search_order() {
        let dir = scratch();
        let configured = dir.join("cfg/lh");
        let from_env = dir.join("env/lh");
        let elf = dir.join("home/.local/share/luckyagent/lh");
        let on_path = dir.join("pathbin/lh");
        for path in [&configured, &from_env, &elf, &on_path] {
            write_exec(path, "#!/bin/sh\nexit 0\n");
        }
        let home = dir.join("home");
        let mut vars = HashMap::new();
        vars.insert("HOME".into(), home.display().to_string());
        vars.insert("PATH".into(), dir.join("pathbin").display().to_string());
        vars.insert("LUCKYAGENT_LH".into(), from_env.display().to_string());
        let env = MapEnv { vars };

        let mut config = HostConfig::default();
        config.lh_path = Some(configured.clone());
        assert_eq!(find_binary(&config, &env).unwrap(), configured);

        config.lh_path = Some(dir.join("missing"));
        assert_eq!(find_binary(&config, &env).unwrap(), from_env);

        let mut vars = env.vars.clone();
        vars.remove("LUCKYAGENT_LH");
        let env = MapEnv { vars };
        assert_eq!(find_binary(&config, &env).unwrap(), elf);

        let mut vars = env.vars.clone();
        vars.insert("HOME".into(), dir.join("empty-home").display().to_string());
        let env = MapEnv { vars };
        assert_eq!(find_binary(&config, &env).unwrap(), on_path);
    }

    const FAKE_LH_PY: &str = r#"import os, socket, sys, time
# argv: fake_lh.py <argv-file> <pid-file> serve --addr host:port
argv_path, pid_path = sys.argv[1], sys.argv[2]
launched = sys.argv[3:]
addr = launched[2]
open(argv_path, "a", encoding="utf-8").write(" ".join(launched) + "\n")
open(pid_path, "w", encoding="utf-8").write(str(os.getpid()) + "\n")
port = int(addr.rsplit(":", 1)[1])
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", port))
s.listen(1)
s.settimeout(15)
try:
    c, _ = s.accept()
    c.settimeout(2)
    try:
        c.recv(1024)
    except Exception:
        pass
    body = b'{"status":"healthy"}'
    head = ("HTTP/1.1 200 OK\r\nContent-Length: %d\r\nConnection: close\r\n\r\n" % len(body)).encode()
    c.sendall(head + body)
    c.close()
except Exception as exc:
    sys.stderr.write("fake-lh: %s\n" % exc)
s.close()
time.sleep(30)
"#;

    fn write_fake_lh(dir: &Path) -> PathBuf {
        let py = dir.join("fake_lh.py");
        fs::write(&py, FAKE_LH_PY).unwrap();
        let script = dir.join("lh");
        let argv = dir.join("argv");
        let pidfile = dir.join("child.pid");
        write_exec(
            &script,
            &format!(
                "#!/bin/sh\nexec python3 \"$(dirname \"$0\")/fake_lh.py\" {} {} \"$@\"\n",
                shell_quote(&argv),
                shell_quote(&pidfile),
            ),
        );
        script
    }

    fn serve_healthy(port: u16) -> std::thread::JoinHandle<()> {
        thread::spawn(move || {
            let listener = TcpListener::bind(("127.0.0.1", port)).unwrap();
            if let Ok((mut sock, _)) = listener.accept() {
                let _ = sock.set_read_timeout(Some(Duration::from_millis(500)));
                let mut buf = [0_u8; 512];
                let _ = sock.read(&mut buf);
                let body = b"{\"status\":\"healthy\"}";
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = sock.write_all(resp.as_bytes());
                let _ = sock.write_all(body);
            }
        })
    }

    #[test]
    fn health_200_attaches_without_spawn() {
        let port = unused_loopback_port();
        assert_ne!(port, 9090);
        let handle = serve_healthy(port);
        thread::sleep(Duration::from_millis(30));
        let dir = scratch();
        let binary = dir.join("lh");
        write_exec(&binary, "#!/bin/sh\necho should-not-run >> \"$LH_MARK\"\n");
        let mark = dir.join("mark");
        let mut vars = HashMap::new();
        vars.insert("HOME".into(), dir.join("nohome").display().to_string());
        vars.insert("PATH".into(), String::new());
        vars.insert("XDG_DATA_HOME".into(), dir.join("data").display().to_string());
        vars.insert("LH_MARK".into(), mark.display().to_string());
        let env = MapEnv { vars };
        let config = HostConfig {
            lh_path: Some(binary),
            bind_addr: "127.0.0.1".into(),
            start_port: port,
        };
        let mut session = start(&config, &env).unwrap();
        assert_eq!(session.kind(), SessionKind::Attach);
        assert_eq!(session.port(), port);
        assert!(session.child.is_none());
        assert_eq!(
            session.health_url(),
            format!("http://127.0.0.1:{port}/api/v1/health/live")
        );
        stop(&mut session);
        drop(session);
        assert!(!mark.exists());
        let _ = handle.join();
    }

    #[test]
    fn refused_spawns_with_addr_and_stop_kills() {
        let port = unused_loopback_port();
        assert_ne!(port, 9090);
        let dir = scratch();
        let script = write_fake_lh(&dir);
        let argv = dir.join("argv");
        let pidfile = dir.join("child.pid");
        let mut vars = HashMap::new();
        vars.insert("HOME".into(), dir.join("nohome").display().to_string());
        vars.insert("PATH".into(), String::new());
        vars.insert("XDG_DATA_HOME".into(), dir.join("data").display().to_string());
        let env = MapEnv { vars };
        let config = HostConfig {
            lh_path: Some(script),
            bind_addr: "127.0.0.1".into(),
            start_port: port,
        };
        let mut session = match start(&config, &env) {
            Ok(session) => session,
            Err(err) => panic!("spawn failed: {} tail={}", err.message, err.log_tail),
        };
        assert_eq!(session.kind(), SessionKind::Spawn);
        assert_eq!(session.port(), port);
        let recorded = fs::read_to_string(&argv).unwrap();
        assert_eq!(recorded.trim(), format!("serve --addr 127.0.0.1:{port}"));
        let child_pid: i32 = fs::read_to_string(&pidfile).unwrap().trim().parse().unwrap();
        assert!(Path::new(&format!("/proc/{child_pid}")).exists());
        stop(&mut session);
        let gone = (0..30).any(|_| {
            thread::sleep(Duration::from_millis(50));
            !Path::new(&format!("/proc/{child_pid}")).exists()
        });
        assert!(gone, "spawned child {child_pid} still alive");
        let desktop = fs::read_to_string(&session.logs().desktop).unwrap_or_default();
        assert!(desktop.contains("spawn"));
        assert_ne!(session.logs().desktop, session.logs().lh);
    }

    #[test]
    fn occupied_non_health_skips_to_next_port() {
        let first = unused_loopback_port();
        let second = first + 1;
        if second == 9090 || first == 9090 {
            return;
        }
        let occupier = thread::spawn(move || {
            let listener = TcpListener::bind(("127.0.0.1", first)).unwrap();
            let _ = listener.set_nonblocking(true);
            let deadline = Instant::now() + Duration::from_secs(2);
            let mut accepted = false;
            while Instant::now() < deadline && !accepted {
                match listener.accept() {
                    Ok((mut sock, _)) => {
                        accepted = true;
                        let _ = sock.set_read_timeout(Some(Duration::from_millis(100)));
                        let mut buf = [0_u8; 128];
                        let _ = sock.read(&mut buf);
                        let _ = sock.write_all(b"HTTP/1.1 500 No\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });
        thread::sleep(Duration::from_millis(30));
        let dir = scratch();
        let script = write_fake_lh(&dir);
        let argv = dir.join("argv");
        let mut vars = HashMap::new();
        vars.insert("HOME".into(), dir.join("nohome").display().to_string());
        vars.insert("PATH".into(), String::new());
        vars.insert("XDG_DATA_HOME".into(), dir.join("data").display().to_string());
        let env = MapEnv { vars };
        let config = HostConfig {
            lh_path: Some(script),
            bind_addr: "127.0.0.1".into(),
            start_port: first,
        };
        let mut session = start(&config, &env).expect("skip then spawn");
        assert_eq!(session.port(), second);
        let recorded = fs::read_to_string(&argv).unwrap();
        assert!(recorded.contains(&format!("serve --addr 127.0.0.1:{second}")), "{recorded}");
        assert!(!recorded.contains(&format!("127.0.0.1:{first}")), "{recorded}");
        stop(&mut session);
        occupier.join().unwrap();
    }

    #[test]
    fn attach_exit_leaves_server_running() {
        let port = unused_loopback_port();
        let hits = Arc::new(Mutex::new(0_u32));
        let hits2 = hits.clone();
        let server = thread::spawn(move || {
            let listener = TcpListener::bind(("127.0.0.1", port)).unwrap();
            let _ = listener.set_nonblocking(true);
            let deadline = Instant::now() + Duration::from_secs(2);
            while Instant::now() < deadline && *hits2.lock().unwrap() < 2 {
                match listener.accept() {
                    Ok((mut sock, _)) => {
                        *hits2.lock().unwrap() += 1;
                        let _ = sock.set_read_timeout(Some(Duration::from_millis(200)));
                        let mut buf = [0_u8; 256];
                        let _ = sock.read(&mut buf);
                        let body = b"{\"status\":\"healthy\"}";
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        );
                        let _ = sock.write_all(resp.as_bytes());
                        let _ = sock.write_all(body);
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });
        thread::sleep(Duration::from_millis(30));
        let dir = scratch();
        let script = dir.join("lh");
        write_exec(&script, "#!/bin/sh\necho ran\n");
        let mut vars = HashMap::new();
        vars.insert("HOME".into(), dir.join("nohome").display().to_string());
        vars.insert("PATH".into(), String::new());
        vars.insert("XDG_DATA_HOME".into(), dir.join("data").display().to_string());
        let env = MapEnv { vars };
        let config = HostConfig {
            lh_path: Some(script),
            bind_addr: "127.0.0.1".into(),
            start_port: port,
        };
        {
            let mut session = start(&config, &env).unwrap();
            assert_eq!(session.kind(), SessionKind::Attach);
            stop(&mut session);
        }
        assert!(probe_health("127.0.0.1", port, HEALTH_TIMEOUT).is_healthy());
        let _ = server.join();
        assert!(*hits.lock().unwrap() >= 2);
    }

    #[test]
    fn twenty_tries_then_error() {
        let start_port = unused_loopback_port();
        let base: u16 = 21000 + (start_port % 1000);
        let base = if (base..base.saturating_add(PORT_TRIES)).contains(&9090) {
            22000
        } else {
            base
        };
        // Reply at once with a non-200 so each probe is Occupied without the read timeout.
        let ports: Vec<u16> = (base..base + PORT_TRIES).collect();
        let servers: Vec<_> = ports
            .into_iter()
            .map(|port| {
                thread::spawn(move || {
                    let listener = TcpListener::bind(("127.0.0.1", port)).expect("bind range");
                    let _ = listener.set_nonblocking(true);
                    let deadline = Instant::now() + Duration::from_secs(3);
                    while Instant::now() < deadline {
                        match listener.accept() {
                            Ok((mut sock, _)) => {
                                let _ = sock.set_read_timeout(Some(Duration::from_millis(100)));
                                let mut buf = [0_u8; 256];
                                let _ = sock.read(&mut buf);
                                let body = b"no";
                                let resp = format!(
                                    "HTTP/1.1 500 No\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                    body.len()
                                );
                                let _ = sock.write_all(resp.as_bytes());
                                let _ = sock.write_all(body);
                                return;
                            }
                            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                                thread::sleep(Duration::from_millis(5));
                            }
                            Err(_) => return,
                        }
                    }
                })
            })
            .collect();
        thread::sleep(Duration::from_millis(30));
        let dir = scratch();
        let script = dir.join("lh");
        write_exec(&script, "#!/bin/sh\necho no\n");
        let mut vars = HashMap::new();
        vars.insert("HOME".into(), dir.join("nohome").display().to_string());
        vars.insert("PATH".into(), String::new());
        vars.insert("XDG_DATA_HOME".into(), dir.join("data").display().to_string());
        let env = MapEnv { vars };
        let config = HostConfig {
            lh_path: Some(script),
            bind_addr: "127.0.0.1".into(),
            start_port: base,
        };
        let started = Instant::now();
        let err = match start(&config, &env) {
            Err(err) => err,
            Ok(_) => panic!("expected port scan to fail"),
        };
        assert!(err.message.contains("20"));
        assert!(started.elapsed() < Duration::from_secs(5), "port scan took too long");
        for handle in servers {
            handle.join().unwrap();
        }
    }

    #[test]
    fn live_url_and_split_logs() {
        assert_eq!(
            health_url("127.0.0.1", 19091),
            "http://127.0.0.1:19091/api/v1/health/live"
        );
        let dir = scratch();
        let mut vars = HashMap::new();
        vars.insert("XDG_DATA_HOME".into(), dir.display().to_string());
        let env = MapEnv { vars };
        let logs = log_paths(&env);
        assert_ne!(logs.desktop, logs.lh);
        assert!(logs.desktop.ends_with("luckyagent-desktop/desktop.log"));
        assert!(logs.lh.ends_with("luckyagent-desktop/lh.log"));
        desktop_log(&logs, "desktop-only");
        fs::write(&logs.lh, "lh-stdout-line\n").unwrap();
        let desktop = fs::read_to_string(&logs.desktop).unwrap();
        assert!(desktop.contains("desktop-only"));
        assert!(!desktop.contains("lh-stdout-line"));
        assert!(tail_lines(&logs.lh, 40).contains("lh-stdout-line"));
    }

    #[test]
    fn config_path_override() {
        let mut vars = HashMap::new();
        vars.insert("LUCKYAGENT_DESKTOP_CONFIG".into(), "/tmp/custom.toml".into());
        let env = MapEnv { vars };
        assert_eq!(config_path(&env).unwrap(), PathBuf::from("/tmp/custom.toml"));
    }
}
