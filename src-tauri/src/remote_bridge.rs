//! Local WebSocket bridge for a remote lh.
//!
//! The page cannot set X-API-Key on a browser WebSocket, and lh ignores a
//! query-string key. This bridge accepts a loopback socket and dials the
//! remote URL with the header. The key stays in the shell.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use lh_host::accept_client_address;

const BRIDGE_PORT: u16 = 19091;

pub struct RemoteBridge {
    stop: Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<()>>,
    listener: Option<TcpListener>,
}

impl Drop for RemoteBridge {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(listener) = self.listener.take() {
            let _ = listener.set_nonblocking(true);
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

pub enum BridgeError {
    NotRemote,
    BadTarget(String),
    Bind(String),
}

impl std::fmt::Display for BridgeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            BridgeError::NotRemote => write!(f, "本机地址不走转发"),
            BridgeError::BadTarget(detail) => write!(f, "服务地址无效: {detail}"),
            BridgeError::Bind(detail) => write!(f, "本机转发没打开: {detail}"),
        }
    }
}

/// Loopback targets stay direct. Anything else is a remote lh.
pub fn needs_bridge(raw: &str) -> bool {
    accept_client_address(raw).is_err()
}

/// One saved connection. The key belongs to this address only.
#[derive(Clone)]
pub struct ClientSnapshot {
    pub api_base: String,
    pub api_key: String,
    /// Android default is true.
    pub use_bearer: bool,
    /// Empty derives /api/v1/ws from api_base.
    pub ws_url: String,
}

/// Open one loopback listener. Each accepted socket is one remote dial.
pub fn start(snapshot: ClientSnapshot) -> Result<RemoteBridge, BridgeError> {
    if !needs_bridge(&snapshot.api_base) {
        return Err(BridgeError::NotRemote);
    }
    let remote = derive_ws_url(&snapshot.api_base, &snapshot.ws_url).map_err(BridgeError::BadTarget)?;
    let http_origin = http_origin(&snapshot.api_base).map_err(BridgeError::BadTarget)?;
    let auth = auth_header(snapshot.api_key.trim(), snapshot.use_bearer);
    let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], BRIDGE_PORT)))
        .map_err(|err| BridgeError::Bind(err.to_string()))?;
    listener
        .set_nonblocking(true)
        .map_err(|err| BridgeError::Bind(err.to_string()))?;
    let stop = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&stop);
    let accept = listener.try_clone().map_err(|err| BridgeError::Bind(err.to_string()))?;
    let thread = thread::spawn(move || accept_loop(accept, remote, http_origin, auth, flag));
    Ok(RemoteBridge {
        stop,
        thread: Some(thread),
        listener: Some(listener),
    })
}

/// Trimmed empty key sends nothing. Otherwise exactly one of the two headers.
pub fn auth_header(key: &str, use_bearer: bool) -> Option<(String, String)> {
    let key = key.trim();
    if key.is_empty() {
        return None;
    }
    if use_bearer {
        Some(("Authorization".into(), format!("Bearer {key}")))
    } else {
        Some(("X-API-Key".into(), key.to_string()))
    }
}

/// https→wss, http→ws. A non-empty ws_url is the socket address itself.
pub fn derive_ws_url(api_base: &str, ws_url: &str) -> Result<String, String> {
    let override_url = ws_url.trim();
    if !override_url.is_empty() {
        if override_url.starts_with("wss://") || override_url.starts_with("ws://") {
            let (base, query) = override_url.split_once('?').unwrap_or((override_url, ""));
            let base = base.trim_end_matches('/');
            if query.is_empty() {
                return Ok(base.to_string());
            }
            return Ok(format!("{base}?{query}"));
        }
        return Err("WebSocket 地址要以 ws:// 或 wss:// 开头".into());
    }
    let text = api_base.trim().trim_end_matches('/');
    let with_scheme = if text.contains("://") {
        text.to_string()
    } else {
        format!("https://{text}")
    };
    let mut url = url_lite(&with_scheme)?;
    if url.path != "/" && !url.path.is_empty() {
        return Err("地址不能带路径".into());
    }
    url.scheme = if url.scheme == "https" || url.scheme == "wss" {
        "wss".into()
    } else if url.scheme == "http" || url.scheme == "ws" {
        "ws".into()
    } else {
        return Err("只接受 http 或 https".into());
    };
    url.path = "/api/v1/ws".into();
    Ok(url.to_string())
}

/// HTTP stays on the API base. A custom socket URL must not become the HTTP host.
pub fn http_origin(api_base: &str) -> Result<String, String> {
    let text = api_base.trim().trim_end_matches('/');
    if text.is_empty() {
        return Err("地址是空的".into());
    }
    let with_scheme = if text.contains("://") {
        text.to_string()
    } else {
        format!("https://{text}")
    };
    let url = url_lite(&with_scheme)?;
    if url.path != "/" && !url.path.is_empty() {
        return Err("地址不能带路径".into());
    }
    let scheme = if url.scheme == "https" || url.scheme == "wss" {
        "https"
    } else if url.scheme == "http" || url.scheme == "ws" {
        "http"
    } else {
        return Err("只接受 http 或 https".into());
    };
    Ok(format!("{scheme}://{}", url.host))
}

/// A new host must not keep the previous host's key.
pub fn snapshot_for_host(previous: &ClientSnapshot, next: &ClientSnapshot) -> ClientSnapshot {
    let prev = previous.api_base.trim().trim_end_matches('/');
    let next_base = next.api_base.trim().trim_end_matches('/');
    let mut key = next.api_key.trim().to_string();
    if prev != next_base && key == previous.api_key.trim() {
        key.clear();
    }
    ClientSnapshot {
        api_base: next_base.to_string(),
        api_key: key,
        use_bearer: next.use_bearer,
        ws_url: next.ws_url.trim().to_string(),
    }
}

fn accept_loop(
    listener: TcpListener,
    remote: String,
    http_origin: String,
    auth: Option<(String, String)>,
    stop: Arc<AtomicBool>,
) {
    while !stop.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((stream, _)) => {
                let remote = remote.clone();
                let http_origin = http_origin.clone();
                let auth = auth.clone();
                thread::spawn(move || {
                    let _ = serve_one(stream, &remote, &http_origin, auth.as_ref());
                });
            }
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(40));
            }
            Err(_) => thread::sleep(Duration::from_millis(40)),
        }
    }
}

struct UrlParts {
    scheme: String,
    host: String,
    path: String,
}

impl UrlParts {
    fn to_string(&self) -> String {
        format!("{}://{}{}", self.scheme, self.host, self.path)
    }
}

fn url_lite(raw: &str) -> Result<UrlParts, String> {
    let without_query = raw.split_once('?').map(|(base, _)| base).unwrap_or(raw);
    let (scheme, rest) = without_query
        .split_once("://")
        .ok_or_else(|| "地址缺少协议".to_string())?;
    if rest.contains('/') {
        let (host, path) = rest.split_once('/').unwrap();
        if path.contains('?') || path.contains('#') {
            return Err("地址不能带查询".into());
        }
        return Ok(UrlParts {
            scheme: scheme.to_string(),
            host: host.to_string(),
            path: format!("/{path}"),
        });
    }
    if rest.contains('?') || rest.contains('#') {
        return Err("地址不能带查询".into());
    }
    Ok(UrlParts {
        scheme: scheme.to_string(),
        host: rest.to_string(),
        path: "/".into(),
    })
}

fn serve_one(
    mut client: TcpStream,
    remote_base: &str,
    http_origin: &str,
    auth: Option<&(String, String)>,
) -> std::io::Result<()> {
    let message = read_http_message(&mut client)?;
    let prelude = message.text;
    if is_websocket(&prelude) {
        let session = session_query(&prelude).unwrap_or_else(|| "default".into());
        let remote = append_session(remote_base, &session);
        let upstream = match dial_remote(&remote, auth) {
            Ok(upstream) => upstream,
            Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => {
                let denied = err.to_string();
                let (status, body) = if denied.contains("403") {
                    (
                        "HTTP/1.1 403 Forbidden",
                        "{\"error_code\":\"access_denied\",\"message\":\"auth\"}",
                    )
                } else {
                    (
                        "HTTP/1.1 401 Unauthorized",
                        "{\"error_code\":\"authentication_required\",\"message\":\"auth\"}",
                    )
                };
                let response = format!(
                    "{status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                client.write_all(response.as_bytes())?;
                client.write_all(body.as_bytes())?;
                return Ok(());
            }
            Err(err) => return Err(err),
        };
        let accept = websocket_accept(&prelude);
        let response = format!(
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
        );
        client.write_all(response.as_bytes())?;
        client.flush()?;
        return match upstream {
            Upstream::Plain(stream) => splice(client, stream),
            Upstream::Tls(stream) => splice(client, stream),
        };
    }
    proxy_http(&mut client, &prelude, &message.rest, http_origin, auth)
}

fn append_session(remote_base: &str, session: &str) -> String {
    if remote_base.contains('?') {
        format!("{remote_base}&session={session}")
    } else {
        format!("{remote_base}?session={session}")
    }
}

/// RFC 6455 accept value. The page checks this before it fires `open`.
fn websocket_accept(head: &str) -> String {
    let mut client_key = "";
    for line in head.lines() {
        let lower = line.to_ascii_lowercase();
        if let Some(value) = lower.strip_prefix("sec-websocket-key:") {
            client_key = line[line.len() - value.len()..].trim();
            break;
        }
    }
    if client_key.is_empty() {
        client_key = "dGhlIHNhbXBsZSBub25jZQ==";
    }
    use sha1::{Digest, Sha1};
    let mut hasher = Sha1::new();
    hasher.update(client_key.as_bytes());
    hasher.update(b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
    base64_encode(&hasher.finalize())
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    let mut i = 0;
    while i + 3 <= bytes.len() {
        let n = ((bytes[i] as u32) << 16) | ((bytes[i + 1] as u32) << 8) | bytes[i + 2] as u32;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(TABLE[((n >> 6) & 63) as usize] as char);
        out.push(TABLE[(n & 63) as usize] as char);
        i += 3;
    }
    if i < bytes.len() {
        let left = bytes.len() - i;
        let n = if left == 1 {
            (bytes[i] as u32) << 16
        } else {
            ((bytes[i] as u32) << 16) | ((bytes[i + 1] as u32) << 8)
        };
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        if left == 1 {
            out.push('=');
        } else {
            out.push(TABLE[((n >> 6) & 63) as usize] as char);
        }
        out.push('=');
    }
    out
}

fn is_websocket(head: &str) -> bool {
    head.lines().any(|line| {
        let lower = line.to_ascii_lowercase();
        lower.starts_with("upgrade:") && lower.contains("websocket")
    })
}

fn proxy_http(
    client: &mut TcpStream,
    prelude: &str,
    body: &[u8],
    http_origin: &str,
    auth: Option<&(String, String)>,
) -> std::io::Result<()> {
    let first = prelude.lines().next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let target = parts.next().unwrap_or("/");
    let path = target.trim_start_matches("/api");
    let path = if path.starts_with('/') { path } else { "/" };
    let hostport = http_origin
        .trim_start_matches("https://")
        .trim_start_matches("http://");
    let host = hostport.split('/').next().unwrap_or(hostport);
    let mut upstream = dial_http(http_origin)?;
    let key_header = if path.starts_with("/v1/health/") {
        String::new()
    } else if let Some((name, value)) = auth {
        format!("{name}: {value}\r\n")
    } else {
        String::new()
    };
    let mut req = format!("{method} /api{path} HTTP/1.1\r\nHost: {host}\r\n{key_header}Connection: close\r\n");
    for line in prelude.lines().skip(1) {
        if line.is_empty() {
            break;
        }
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("host:")
            || lower.starts_with("x-api-key:")
            || lower.starts_with("authorization:")
            || lower.starts_with("connection:")
        {
            continue;
        }
        req.push_str(line);
        req.push_str("\r\n");
    }
    req.push_str("\r\n");
    match &mut upstream {
        Upstream::Plain(stream) => {
            stream.write_all(req.as_bytes())?;
            stream.write_all(body)?;
            stream.flush()?;
        }
        Upstream::Tls(stream) => {
            stream.write_all(req.as_bytes())?;
            stream.write_all(body)?;
            stream.flush()?;
        }
    }
    let _ = client.set_nonblocking(false);
    let _ = client.set_read_timeout(Some(Duration::from_secs(15)));
    match upstream {
        Upstream::Plain(mut stream) => std::io::copy(&mut stream, client).map(|_| ()),
        Upstream::Tls(mut stream) => std::io::copy(&mut stream, client).map(|_| ()),
    }
}

fn dial_http(origin: &str) -> std::io::Result<Upstream> {
    let https = origin.starts_with("https://");
    let rest = origin.trim_start_matches("https://").trim_start_matches("http://");
    let hostport = rest.split('/').next().unwrap_or(rest);
    let (host, port) = if let Some((host, port)) = hostport.rsplit_once(':') {
        if !host.starts_with('[') {
            if let Ok(port) = port.parse::<u16>() {
                (host.to_string(), port)
            } else {
                (hostport.to_string(), if https { 443 } else { 80 })
            }
        } else {
            (hostport.to_string(), if https { 443 } else { 80 })
        }
    } else {
        (hostport.to_string(), if https { 443 } else { 80 })
    };
    let stream = TcpStream::connect(format!("{host}:{port}"))?;
    if https {
        return Ok(Upstream::Tls(Pending {
            stream: tls_handshake(stream, &host)?,
            extra: Vec::new(),
        }));
    }
    Ok(Upstream::Plain(Pending {
        stream,
        extra: Vec::new(),
    }))
}

fn session_query(head: &str) -> Option<String> {
    let first = head.lines().next()?;
    let path = first.split_whitespace().nth(1)?;
    let query = path.split_once('?')?.1;
    for pair in query.split('&') {
        let (name, value) = pair.split_once('=')?;
        if name == "session" && !value.is_empty() {
            return Some(value.to_string());
        }
    }
    None
}

struct HttpHead {
    text: String,
    rest: Vec<u8>,
}

fn read_http_message(stream: &mut TcpStream) -> std::io::Result<HttpHead> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut buf = Vec::new();
    let mut byte = [0u8; 1];
    let mut split = 0usize;
    while buf.len() < 65536 {
        stream.read_exact(&mut byte)?;
        buf.push(byte[0]);
        if buf.ends_with(b"\r\n\r\n") {
            split = buf.len();
            break;
        }
    }
    let head = String::from_utf8_lossy(&buf[..split]).to_string();
    let length = content_length(&head);
    let mut rest = buf[split..].to_vec();
    while rest.len() < length && buf.len() < 1_000_000 {
        stream.read_exact(&mut byte)?;
        rest.push(byte[0]);
        buf.push(byte[0]);
    }
    let _ = stream.set_read_timeout(None);
    Ok(HttpHead { text: head, rest })
}

fn content_length(head: &str) -> usize {
    for line in head.lines() {
        let lower = line.to_ascii_lowercase();
        if let Some(value) = lower.strip_prefix("content-length:") {
            return value.trim().parse().unwrap_or(0);
        }
    }
    0
}

struct Pending<T> {
    stream: T,
    extra: Vec<u8>,
}

impl<T: Read> Read for Pending<T> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if !self.extra.is_empty() {
            let n = buf.len().min(self.extra.len());
            buf[..n].copy_from_slice(&self.extra[..n]);
            self.extra.drain(..n);
            return Ok(n);
        }
        self.stream.read(buf)
    }
}

impl<T: Write> Write for Pending<T> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.stream.write(buf)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.stream.flush()
    }
}

enum Upstream {
    Plain(Pending<TcpStream>),
    Tls(Pending<rustls::StreamOwned<rustls::ClientConnection, TcpStream>>),
}

fn dial_remote(url: &str, auth: Option<&(String, String)>) -> std::io::Result<Upstream> {
    let (host, port, path) = split_ws(url)?;
    let addr = format!("{host}:{port}");
    let stream = TcpStream::connect(addr)?;
    if url.starts_with("wss://") {
        let mut tls = tls_handshake(stream, &host)?;
        write_upgrade(&mut tls, &host, &path, auth)?;
        tls.flush()?;
        let extra = expect_101(&mut tls)?;
        let _ = tls.sock.set_nonblocking(true);
        return Ok(Upstream::Tls(Pending {
            stream: tls,
            extra,
        }));
    }
    let mut plain = stream;
    write_upgrade(&mut plain, &host, &path, auth)?;
    plain.flush()?;
    let extra = expect_101(&mut plain)?;
    let _ = plain.set_nonblocking(true);
    Ok(Upstream::Plain(Pending {
        stream: plain,
        extra,
    }))
}

fn split_ws(url: &str) -> std::io::Result<(String, u16, String)> {
    let rest = url
        .trim_start_matches("wss://")
        .trim_start_matches("ws://");
    let (hostport, path) = rest.split_once('/').unwrap_or((rest, ""));
    let path = format!("/{path}");
    if let Some((host, port)) = hostport.rsplit_once(':') {
        if !host.starts_with('[') {
            if let Ok(port) = port.parse::<u16>() {
                return Ok((host.to_string(), port, path));
            }
        }
    }
    let port = if url.starts_with("wss://") { 443 } else { 80 };
    Ok((hostport.to_string(), port, path))
}

fn expect_101(stream: &mut impl Read) -> std::io::Result<Vec<u8>> {
    let mut buf = [0u8; 1024];
    let mut got = Vec::new();
    let mut split = 0usize;
    while split == 0 && got.len() < buf.len() {
        let n = stream.read(&mut buf)?;
        if n == 0 {
            break;
        }
        got.extend_from_slice(&buf[..n]);
        if let Some(pos) = got.windows(4).position(|w| w == b"\r\n\r\n") {
            split = pos + 4;
        }
    }
    let status = String::from_utf8_lossy(&got[..split.min(got.len())]);
    let line = status.lines().next().unwrap_or("");
    if !line.contains("101") {
        let kind = if line.contains("401") || line.contains("403") {
            std::io::ErrorKind::PermissionDenied
        } else {
            std::io::ErrorKind::ConnectionRefused
        };
        return Err(std::io::Error::new(kind, line.to_string()));
    }
    Ok(got[split..].to_vec())
}

/// Android onFailure: 401 and 403 are an auth failure and do not reconnect.
pub fn is_auth_failure(status_line: &str) -> bool {
    status_line.contains("401") || status_line.contains("403")
}

/// Android scheduleReconnect: delay = min(500 * attempt, 10_000). No attempt cap.
pub fn reconnect_delay_ms(attempt: u32) -> u64 {
    const BASE_MS: u64 = 500;
    const MAX_MS: u64 = 10_000;
    if attempt == 0 {
        return BASE_MS;
    }
    BASE_MS.saturating_mul(u64::from(attempt)).min(MAX_MS)
}

fn write_upgrade(
    stream: &mut impl Write,
    host: &str,
    path: &str,
    auth: Option<&(String, String)>,
) -> std::io::Result<()> {
    let header = match auth {
        Some((name, value)) => format!("{name}: {value}\r\n"),
        None => String::new(),
    };
    let key = fresh_websocket_key();
    let req = format!(
        "GET {path} HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {key}\r\n{header}\r\n"
    );
    stream.write_all(req.as_bytes())?;
    Ok(())
}

/// 16 random bytes, base64. The RFC sample key is only for the accept test.
fn fresh_websocket_key() -> String {
    let mut bytes = [0u8; 16];
    if let Ok(mut file) = std::fs::File::open("/dev/urandom") {
        use std::io::Read;
        if file.read_exact(&mut bytes).is_ok() {
            return base64_encode(&bytes);
        }
    }
    let ticks = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|tick| tick.as_nanos())
        .unwrap_or(0);
    bytes[..8].copy_from_slice(&ticks.to_le_bytes());
    base64_encode(&bytes)
}

fn tls_handshake(stream: TcpStream, host: &str) -> std::io::Result<rustls::StreamOwned<rustls::ClientConnection, TcpStream>> {
    let root = rustls::RootCertStore {
        roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
    };
    let config = rustls::ClientConfig::builder()
        .with_root_certificates(root)
        .with_no_client_auth();
    let name = rustls::pki_types::ServerName::try_from(host.to_string())
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidInput, err.to_string()))?;
    let conn = rustls::ClientConnection::new(Arc::new(config), name)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::Other, err.to_string()))?;
    Ok(rustls::StreamOwned::new(conn, stream))
}

fn splice(mut client: TcpStream, mut upstream: impl Read + Write) -> std::io::Result<()> {
    let _ = client.set_nonblocking(true);
    let mut from_client = [0u8; 8192];
    let mut from_upstream = [0u8; 8192];
    loop {
        let mut progressed = false;
        match client.read(&mut from_client) {
            Ok(0) => return Ok(()),
            Ok(n) => {
                upstream.write_all(&from_client[..n])?;
                upstream.flush()?;
                progressed = true;
            }
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {}
            Err(err) => return Err(err),
        }
        match upstream.read(&mut from_upstream) {
            Ok(0) => return Ok(()),
            Ok(n) => {
                client.write_all(&from_upstream[..n])?;
                client.flush()?;
                progressed = true;
            }
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {}
            Err(err) => return Err(err),
        }
        if !progressed {
            thread::sleep(Duration::from_millis(8));
        }
    }
}

/// One in-flight bridge. A new target replaces the previous listener.
pub type BridgeSlot = Mutex<Option<RemoteBridge>>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_stays_direct() {
        assert!(!needs_bridge("http://127.0.0.1:9090"));
        assert!(!needs_bridge("localhost:9090"));
        assert!(needs_bridge("https://gf.shiokou.asia"));
        assert!(needs_bridge("gf.shiokou.asia"));
    }

    #[test]
    fn remote_url_is_wss_chat_socket() {
        let url = derive_ws_url("https://gf.shiokou.asia", "").unwrap();
        assert_eq!(url, "wss://gf.shiokou.asia/api/v1/ws");
        let bare = derive_ws_url("gf.shiokou.asia", "").unwrap();
        assert_eq!(bare, "wss://gf.shiokou.asia/api/v1/ws");
        let http = derive_ws_url("http://203.0.113.8:9090", "").unwrap();
        assert_eq!(http, "ws://203.0.113.8:9090/api/v1/ws");
        let over = derive_ws_url("https://gf.shiokou.asia", "wss://other.example/socket").unwrap();
        assert_eq!(over, "wss://other.example/socket");
        let queried = derive_ws_url("https://gf.shiokou.asia", "wss://other.example/socket?token=1").unwrap();
        assert!(queried.contains('?'));
        assert_eq!(http_origin("https://gf.shiokou.asia").unwrap(), "https://gf.shiokou.asia");
        assert_eq!(http_origin("http://203.0.113.8:9090").unwrap(), "http://203.0.113.8:9090");
    }

    #[test]
    fn auth_header_trims_and_picks_one() {
        assert!(auth_header("  ", true).is_none());
        assert!(auth_header("", false).is_none());
        assert_eq!(
            auth_header("  desk-key ", true).unwrap(),
            ("Authorization".into(), "Bearer desk-key".into())
        );
        assert_eq!(
            auth_header(" desk-key", false).unwrap(),
            ("X-API-Key".into(), "desk-key".into())
        );
    }

    #[test]
    fn host_switch_drops_the_previous_key() {
        let previous = ClientSnapshot {
            api_base: "https://old.example".into(),
            api_key: "old-key".into(),
            use_bearer: true,
            ws_url: String::new(),
        };
        let copied = ClientSnapshot {
            api_base: "https://new.example".into(),
            api_key: "old-key".into(),
            use_bearer: true,
            ws_url: String::new(),
        };
        let switched = snapshot_for_host(&previous, &copied);
        assert!(switched.api_key.is_empty());
        let typed = ClientSnapshot {
            api_key: "new-key".into(),
            use_bearer: false,
            ..copied
        };
        let kept = snapshot_for_host(&previous, &typed);
        assert_eq!(kept.api_key, "new-key");
        assert!(!kept.use_bearer);
    }

    #[test]
    fn reconnect_delay_and_auth_status_match_android() {
        assert_eq!(reconnect_delay_ms(1), 500);
        assert_eq!(reconnect_delay_ms(2), 1000);
        assert_eq!(reconnect_delay_ms(40), 10_000);
        assert!(is_auth_failure("HTTP/1.1 401 Unauthorized"));
        assert!(is_auth_failure("HTTP/1.1 403 Forbidden"));
        assert!(!is_auth_failure("HTTP/1.1 502 Bad Gateway"));
    }

    #[test]
    fn session_comes_from_the_page_request() {
        let head = "GET /api/v1/ws?session=desk HTTP/1.1\r\nHost: 127.0.0.1:19091\r\n\r\n";
        assert_eq!(session_query(head).as_deref(), Some("desk"));
    }

    #[test]
    fn accept_matches_the_rfc_sample() {
        let head = "GET /api/v1/ws HTTP/1.1\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n";
        assert_eq!(websocket_accept(head), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    }

    #[test]
    fn a_fresh_key_is_16_bytes_and_not_the_rfc_sample() {
        let key = fresh_websocket_key();
        assert_eq!(key.len(), 24);
        assert_ne!(key, "dGhlIHNhbXBsZSBub25jZQ==");
        assert!(key.ends_with('='));
    }
}
