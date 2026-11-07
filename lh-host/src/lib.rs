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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Probe {
    Healthy,
    Refused,
    Occupied,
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
        Probe::Healthy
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
            Probe::Healthy => {
                desktop_log(&logs, &format!("attach {bind}:{port}", bind = config.bind_addr));
                return Ok(Session {
                    kind: SessionKind::Attach,
                    bind: config.bind_addr.clone(),
                    port,
                    binary,
                    child: None,
                    logs,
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

fn spawn_and_wait(
    config: &HostConfig,
    binary: PathBuf,
    port: u16,
    logs: LogPaths,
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
    let mut session = Session {
        kind: SessionKind::Spawn,
        bind: config.bind_addr.clone(),
        port,
        binary,
        child: Some(child),
        logs,
    };

    let deadline = Instant::now() + SPAWN_DEADLINE;
    loop {
        if probe_health(&session.bind, session.port, HEALTH_TIMEOUT) == Probe::Healthy {
            desktop_log(&session.logs, &format!("spawned healthy on {port}"));
            return Ok(session);
        }
        if let Some(child) = session.child.as_mut() {
            if let Ok(Some(status)) = child.try_wait() {
                let tail = tail_lines(&session.logs.lh, LOG_TAIL_LINES);
                return Err(HostError {
                    message: format!("lh exited before healthy: {status}"),
                    log_tail: tail,
                });
            }
        }
        if Instant::now() >= deadline {
            let tail = tail_lines(&session.logs.lh, LOG_TAIL_LINES);
            stop_owned(&mut session);
            return Err(HostError {
                message: format!("lh did not become healthy within {}s", SPAWN_DEADLINE.as_secs()),
                log_tail: tail,
            });
        }
        thread::sleep(POLL_INTERVAL);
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
    if session.kind != SessionKind::Spawn {
        desktop_log(&session.logs, "exit attach; leave existing lh");
        return;
    }
    stop_owned(session);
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
        assert_eq!(probe_health("127.0.0.1", port, HEALTH_TIMEOUT), Probe::Healthy);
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
