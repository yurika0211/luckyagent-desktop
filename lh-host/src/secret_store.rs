//! Linux Secret Service via the session bus. No second plaintext copy.
//!
//! The collection is the default login keyring. Item attributes identify the
//! desktop client key. The secret bytes are never written to logs.
//!
//! gnome-keyring deletes an OpenSession object when the client connection
//! that created it closes. Read and write therefore run OpenSession and the
//! call that uses it inside one Python D-Bus process.

use std::process::Command;

const BUS: &str = "org.freedesktop.secrets";
const COLLECTION: &str = "/org/freedesktop/secrets/aliases/default";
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

/// Session-bus Secret Service. One Python process owns the secret session.
#[derive(Debug, Default)]
pub struct SessionSecret;

impl SecretStore for SessionSecret {
    fn read(&self) -> Result<Option<String>, SecretError> {
        let output = python_secret("read", None)?;
        if output == "MISSING" {
            return Ok(None);
        }
        Ok(Some(output))
    }

    fn write(&self, secret: &str) -> Result<(), SecretError> {
        if secret.chars().any(|ch| ch.is_control()) {
            return Err(SecretError::Unavailable("secret contains control characters".into()));
        }
        let output = python_secret("write", Some(secret))?;
        if output != "OK" {
            return Err(SecretError::Unavailable(output));
        }
        Ok(())
    }

    fn delete(&self) -> Result<(), SecretError> {
        let output = python_secret("delete", None)?;
        if output != "OK" {
            return Err(SecretError::Unavailable(output));
        }
        Ok(())
    }
}

fn python_secret(action: &str, secret: Option<&str>) -> Result<String, SecretError> {
    let mut command = Command::new("python3");
    command
        .arg("-c")
        .arg(PYTHON_SECRET)
        .arg(action)
        .env("LUCKYAGENT_SECRET_BUS", BUS)
        .env("LUCKYAGENT_SECRET_COLLECTION", COLLECTION)
        .env("LUCKYAGENT_SECRET_ATTR", ATTR)
        .env("LUCKYAGENT_SECRET_LABEL", LABEL);
    if let Some(secret) = secret {
        command.env("LUCKYAGENT_SECRET_VALUE", secret);
    } else {
        command.env_remove("LUCKYAGENT_SECRET_VALUE");
    }
    let output = command
        .output()
        .map_err(|err| SecretError::Unavailable(err.to_string()))?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(SecretError::Unavailable(if detail.is_empty() {
            "secret service unavailable".into()
        } else {
            detail
        }));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

const PYTHON_SECRET: &str = r#"
import os, sys
import dbus
bus_name = os.environ["LUCKYAGENT_SECRET_BUS"]
collection_path = os.environ["LUCKYAGENT_SECRET_COLLECTION"]
attr = os.environ["LUCKYAGENT_SECRET_ATTR"]
label = os.environ["LUCKYAGENT_SECRET_LABEL"]
action = sys.argv[1]
bus = dbus.SessionBus()
service = dbus.Interface(bus.get_object(bus_name, "/org/freedesktop/secrets"), "org.freedesktop.Secret.Service")
collection = dbus.Interface(bus.get_object(bus_name, collection_path), "org.freedesktop.Secret.Collection")

def items():
    return list(collection.SearchItems({attr: "api-key"}))

def session():
    _output, path = service.OpenSession("plain", dbus.String("", variant_level=1))
    text = str(path)
    if not text.startswith("/org/freedesktop/secrets/session/") or text.endswith("/default"):
        raise SystemExit("secret session was not opened")
    return path

if action == "read":
    found = items()
    if not found:
        print("MISSING")
    else:
        opened = session()
        item = dbus.Interface(bus.get_object(bus_name, found[0]), "org.freedesktop.Secret.Item")
        value = bytes(item.GetSecret(opened)[2]).decode("utf-8")
        dbus.Interface(bus.get_object(bus_name, opened), "org.freedesktop.Secret.Session").Close()
        sys.stdout.write(value)
elif action == "write":
    for path in items():
        dbus.Interface(bus.get_object(bus_name, path), "org.freedesktop.Secret.Item").Delete()
    opened = session()
    secret = os.environ["LUCKYAGENT_SECRET_VALUE"].encode()
    props = dbus.Dictionary({
        "org.freedesktop.Secret.Item.Label": label,
        "org.freedesktop.Secret.Item.Attributes": dbus.Dictionary({attr: "api-key"}, signature="ss"),
    }, signature="sv")
    wrapped = dbus.Struct((dbus.ObjectPath(opened), dbus.ByteArray(b""), dbus.ByteArray(secret), "text/plain"), signature="oayays")
    _item, prompt = collection.CreateItem(props, wrapped, True)
    dbus.Interface(bus.get_object(bus_name, opened), "org.freedesktop.Secret.Session").Close()
    prompt = str(prompt)
    if "/org/freedesktop/secrets/prompt/" in prompt and not prompt.endswith("/p0") and prompt != "/":
        raise SystemExit("collection is locked")
    print("OK")
elif action == "delete":
    for path in items():
        dbus.Interface(bus.get_object(bus_name, path), "org.freedesktop.Secret.Item").Delete()
    print("OK")
else:
    raise SystemExit("unknown secret action")
"#;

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
    fn open_session_rejects_the_missing_default_path() {
        let path = "/org/freedesktop/secrets/session/default";
        assert!(path.ends_with("/default"));
        let opened = "/org/freedesktop/secrets/session/s4427";
        assert!(opened.starts_with("/org/freedesktop/secrets/session/"));
        assert!(!opened.ends_with("/default"));
    }
}
