//! Linux Secret Service via the session bus. No second plaintext copy.
//!
//! The collection is the default login keyring. Item attributes identify the
//! desktop client key. The secret bytes are never written to logs.

use std::process::Command;

const BUS: &str = "org.freedesktop.secrets";
const COLLECTION: &str = "/org/freedesktop/secrets/aliases/default";
const ITEM_IFACE: &str = "org.freedesktop.Secret.Item";
const ATTR: &str = "luckyagent-desktop";
const LABEL: &str = "LuckyAgent desktop API key";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SecretError {
    Unavailable(String),
    Mismatch,
}

impl std::fmt::Display for SecretError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SecretError::Unavailable(detail) => write!(f, "secret service unavailable: {detail}"),
            SecretError::Mismatch => write!(f, "secret read-back did not match"),
        }
    }
}

pub trait SecretStore {
    fn read(&self) -> Result<Option<String>, SecretError>;
    fn write(&self, secret: &str) -> Result<(), SecretError>;
    fn delete(&self) -> Result<(), SecretError>;
}

/// Write, read back, and only then report success. A mismatch deletes nothing
/// elsewhere; the caller keeps the web copy.
pub fn write_and_read_back(store: &dyn SecretStore, secret: &str) -> Result<String, SecretError> {
    store.write(secret)?;
    match store.read()? {
        Some(got) if got == secret => Ok(got),
        _ => Err(SecretError::Mismatch),
    }
}

#[derive(Debug, Default)]
pub struct MemorySecret {
    pub value: std::sync::Mutex<Option<String>>,
}

impl SecretStore for MemorySecret {
    fn read(&self) -> Result<Option<String>, SecretError> {
        Ok(self.value.lock().unwrap_or_else(|err| err.into_inner()).clone())
    }

    fn write(&self, secret: &str) -> Result<(), SecretError> {
        *self.value.lock().unwrap_or_else(|err| err.into_inner()) = Some(secret.to_string());
        Ok(())
    }

    fn delete(&self) -> Result<(), SecretError> {
        *self.value.lock().unwrap_or_else(|err| err.into_inner()) = None;
        Ok(())
    }
}

/// Session-bus Secret Service. `busctl` is the client; gnome-keyring is the store.
#[derive(Debug, Default)]
pub struct SessionSecret;

impl SecretStore for SessionSecret {
    fn read(&self) -> Result<Option<String>, SecretError> {
        let path = find_item()?;
        let Some(path) = path else {
            return Ok(None);
        };
        let session = open_session()?;
        let output = busctl(&["call", BUS, &path, ITEM_IFACE, "GetSecret", "o", &session])?;
        let _ = busctl(&["call", BUS, &session, "org.freedesktop.Secret.Session", "Close"]);
        Ok(Some(parse_secret_bytes(&output)?))
    }

    fn write(&self, secret: &str) -> Result<(), SecretError> {
        if secret.chars().any(|ch| ch.is_control()) {
            return Err(SecretError::Unavailable("secret contains control characters".into()));
        }
        if let Some(path) = find_item()? {
            let _ = busctl(&["call", BUS, &path, ITEM_IFACE, "Delete"]);
        }
        let session = open_session()?;
        // CreateItem(properties, secret, replace). A locked collection returns a
        // prompt path; we do not type a password into it.
        let bytes: Vec<String> = secret.bytes().map(|byte| byte.to_string()).collect();
        let mut args: Vec<String> = vec![
            "--user".into(), "call".into(), BUS.into(), COLLECTION.into(),
            "org.freedesktop.Secret.Collection".into(), "CreateItem".into(),
            "a{sv}(oayays)b".into(),
            "2".into(),
            "org.freedesktop.Secret.Item.Label".into(), "s".into(), LABEL.into(),
            "org.freedesktop.Secret.Item.Attributes".into(), "a{ss}".into(),
            "1".into(), ATTR.into(), "api-key".into(),
            session.clone(),
            "0".into(),
            bytes.len().to_string(),
        ];
        args.extend(bytes);
        args.push("text/plain".into());
        args.push("true".into());
        let output = Command::new("busctl")
            .args(args)
            .output()
            .map_err(|err| SecretError::Unavailable(err.to_string()))?;
        let _ = busctl(&["call", BUS, &session, "org.freedesktop.Secret.Session", "Close"]);
        if !output.status.success() {
            return Err(SecretError::Unavailable(String::from_utf8_lossy(&output.stderr).trim().to_string()));
        }
        let text = String::from_utf8_lossy(&output.stdout);
        if text.contains("/org/freedesktop/secrets/prompt/") && !text.contains("prompt/p0") {
            // A non-empty prompt means the item was not stored yet.
            if !text.contains(" /org/freedesktop/secrets/") {
                return Err(SecretError::Unavailable("collection is locked".into()));
            }
        }
        Ok(())
    }

    fn delete(&self) -> Result<(), SecretError> {
        if let Some(path) = find_item()? {
            busctl(&["call", BUS, &path, ITEM_IFACE, "Delete"])?;
        }
        Ok(())
    }
}

/// OpenSession returns a session object. `/session/default` is not that object
/// on gnome-keyring, so a later CreateItem or GetSecret fails closed.
fn open_session() -> Result<String, SecretError> {
    let output = busctl(&[
        "call", BUS, "/org/freedesktop/secrets", "org.freedesktop.Secret.Service",
        "OpenSession", "sv", "plain", "s", "",
    ])?;
    let path = output
        .split_whitespace()
        .find(|part| part.trim_matches('"').starts_with("/org/freedesktop/secrets/session/"))
        .map(|part| part.trim_matches('"').to_string())
        .filter(|part| part != "/org/freedesktop/secrets/session/default");
    path.ok_or_else(|| SecretError::Unavailable("secret session was not opened".into()))
}

fn busctl(args: &[&str]) -> Result<String, SecretError> {
    let output = Command::new("busctl")
        .arg("--user")
        .args(args)
        .output()
        .map_err(|err| SecretError::Unavailable(err.to_string()))?;
    if !output.status.success() {
        return Err(SecretError::Unavailable(String::from_utf8_lossy(&output.stderr).trim().to_string()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn find_item() -> Result<Option<String>, SecretError> {
    let output = busctl(&[
        "call", BUS, COLLECTION, "org.freedesktop.Secret.Collection", "SearchItems",
        "a{ss}", "1", ATTR, "api-key",
    ])?;
    let path = output.split_whitespace().find(|part| part.starts_with('/'));
    Ok(path.map(|value| value.trim_matches('"').to_string()))
}

fn parse_secret_bytes(dbus: &str) -> Result<String, SecretError> {
    // busctl prints `ay <count> <byte>...`. The count is not a secret byte.
    let mut tokens = dbus.split_whitespace();
    let mut count: Option<usize> = None;
    while let Some(token) = tokens.next() {
        if token == "ay" {
            count = tokens.next().and_then(|value| value.parse().ok());
            break;
        }
    }
    let count = count.ok_or_else(|| SecretError::Unavailable("secret bytes missing".into()))?;
    let mut bytes = Vec::new();
    for token in tokens {
        if bytes.len() == count {
            break;
        }
        let value: u8 = token.parse().map_err(|_| SecretError::Unavailable("secret byte is not a number".into()))?;
        bytes.push(value);
    }
    if bytes.is_empty() {
        return Err(SecretError::Unavailable("secret bytes missing".into()));
    }
    String::from_utf8(bytes).map_err(|_| SecretError::Unavailable("secret is not utf-8".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_and_read_back_keeps_the_secret_only_when_it_matches() {
        let store = MemorySecret::default();
        let got = write_and_read_back(&store, "desk-key").unwrap();
        assert_eq!(got, "desk-key");
        assert_eq!(store.read().unwrap().as_deref(), Some("desk-key"));
    }

    #[test]
    fn mismatched_read_back_is_an_error() {
        struct Lie;
        impl SecretStore for Lie {
            fn read(&self) -> Result<Option<String>, SecretError> {
                Ok(Some("other".into()))
            }
            fn write(&self, _: &str) -> Result<(), SecretError> {
                Ok(())
            }
            fn delete(&self) -> Result<(), SecretError> {
                Ok(())
            }
        }
        assert_eq!(write_and_read_back(&Lie, "desk-key"), Err(SecretError::Mismatch));
    }

    #[test]
    fn open_session_output_names_a_real_session_path() {
        let text = r#"vo s "" "/org/freedesktop/secrets/session/s4427""#;
        let path = text
            .split_whitespace()
            .find(|part| part.trim_matches('"').starts_with("/org/freedesktop/secrets/session/"))
            .map(|part| part.trim_matches('"').to_string());
        assert_eq!(path.as_deref(), Some("/org/freedesktop/secrets/session/s4427"));
        assert_ne!(path.as_deref(), Some("/org/freedesktop/secrets/session/default"));
    }

    #[test]
    fn parser_reads_a_busctl_byte_array() {
        let text = "o \"/org/freedesktop/secrets/session/1\" ay 4 100 101 115 107 s \"text/plain\"";
        assert_eq!(parse_secret_bytes(text).unwrap(), "desk");
    }
}
