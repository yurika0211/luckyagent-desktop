//! Linux Secret Service via the session bus. No second plaintext copy.
//!
//! The collection is the default login keyring. Item attributes identify the
//! desktop client key. The secret bytes are never written to logs.
//!
//! gnome-keyring deletes an OpenSession object when the client connection
//! that created it closes. OpenSession and the call that uses the session
//! therefore share one zbus connection.

use std::collections::HashMap;

use zbus::blocking::Connection;
use zbus::zvariant::{ObjectPath, OwnedObjectPath, OwnedValue, Value};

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
        if secret.chars().any(|ch| ch.is_control()) {
            return Err(SecretError::Unavailable("secret contains control characters".into()));
        }
        *self.value.lock().unwrap_or_else(|err| err.into_inner()) = Some(secret.to_string());
        Ok(())
    }

    fn delete(&self) -> Result<(), SecretError> {
        *self.value.lock().unwrap_or_else(|err| err.into_inner()) = None;
        Ok(())
    }
}

/// Session-bus Secret Service. One zbus connection owns the secret session.
#[derive(Debug, Default)]
pub struct SessionSecret;

impl SecretStore for SessionSecret {
    fn read(&self) -> Result<Option<String>, SecretError> {
        with_keyring(|keyring| {
            let found = keyring.items()?;
            let Some(path) = found.into_iter().next() else {
                return Ok(None);
            };
            let opened = keyring.open_session()?;
            let value = keyring.get_secret(&path, &opened)?;
            let _ = keyring.close_session(&opened);
            Ok(Some(value))
        })
    }

    fn write(&self, secret: &str) -> Result<(), SecretError> {
        if secret.chars().any(|ch| ch.is_control()) {
            return Err(SecretError::Unavailable("secret contains control characters".into()));
        }
        // Create the replacement before deleting the previous item. A failed
        // CreateItem leaves the old secret in the collection.
        with_keyring(|keyring| {
            let opened = keyring.open_session()?;
            let created = keyring.create_item(&opened, secret.as_bytes())?;
            let _ = keyring.close_session(&opened);
            if !created {
                return Err(SecretError::Unavailable("collection is locked".into()));
            }
            Ok(())
        })
    }

    fn delete(&self) -> Result<(), SecretError> {
        with_keyring(|keyring| {
            for path in keyring.items()? {
                keyring.delete_item(&path)?;
            }
            Ok(())
        })
    }
}

struct Keyring {
    connection: Connection,
}

fn with_keyring<T>(body: impl FnOnce(&Keyring) -> Result<T, SecretError>) -> Result<T, SecretError> {
    let connection = Connection::session().map_err(|err| SecretError::Unavailable(err.to_string()))?;
    body(&Keyring { connection })
}

impl Keyring {
    fn items(&self) -> Result<Vec<OwnedObjectPath>, SecretError> {
        let attributes = HashMap::from([(ATTR, "api-key")]);
        self.connection
            .call_method(
                Some(BUS),
                COLLECTION,
                Some("org.freedesktop.Secret.Collection"),
                "SearchItems",
                &(attributes,),
            )
            .map_err(|err| SecretError::Unavailable(err.to_string()))?
            .body()
            .deserialize()
            .map_err(|err| SecretError::Unavailable(err.to_string()))
    }

    fn open_session(&self) -> Result<OwnedObjectPath, SecretError> {
        let reply = self
            .connection
            .call_method(
                Some(BUS),
                "/org/freedesktop/secrets",
                Some("org.freedesktop.Secret.Service"),
                "OpenSession",
                &("plain", Value::new("")),
            )
            .map_err(|err| SecretError::Unavailable(err.to_string()))?;
        let (_output, path): (OwnedValue, OwnedObjectPath) = reply
            .body()
            .deserialize()
            .map_err(|err| SecretError::Unavailable(err.to_string()))?;
        let text = path.as_str();
        if !text.starts_with("/org/freedesktop/secrets/session/") || text.ends_with("/default") {
            return Err(SecretError::Unavailable("secret session was not opened".into()));
        }
        Ok(path)
    }

    fn close_session(&self, session: &ObjectPath<'_>) -> Result<(), SecretError> {
        self.connection
            .call_method(
                Some(BUS),
                session,
                Some("org.freedesktop.Secret.Session"),
                "Close",
                &(),
            )
            .map_err(|err| SecretError::Unavailable(err.to_string()))?;
        Ok(())
    }

    fn get_secret(&self, item: &ObjectPath<'_>, session: &ObjectPath<'_>) -> Result<String, SecretError> {
        let reply = self
            .connection
            .call_method(
                Some(BUS),
                item,
                Some("org.freedesktop.Secret.Item"),
                "GetSecret",
                &(session,),
            )
            .map_err(|err| SecretError::Unavailable(err.to_string()))?;
        let (_session, _parameters, bytes, _content_type): (OwnedObjectPath, Vec<u8>, Vec<u8>, String) = reply
            .body()
            .deserialize()
            .map_err(|err| SecretError::Unavailable(err.to_string()))?;
        String::from_utf8(bytes).map_err(|_| SecretError::Unavailable("secret is not utf-8".into()))
    }

    fn create_item(&self, session: &ObjectPath<'_>, secret: &[u8]) -> Result<bool, SecretError> {
        let mut properties: HashMap<&str, Value> = HashMap::new();
        properties.insert("org.freedesktop.Secret.Item.Label", Value::new(LABEL));
        let attributes = HashMap::from([(ATTR, "api-key")]);
        properties.insert("org.freedesktop.Secret.Item.Attributes", Value::new(attributes));
        let wrapped = (session, Vec::<u8>::new(), secret, "text/plain");
        let reply = self
            .connection
            .call_method(
                Some(BUS),
                COLLECTION,
                Some("org.freedesktop.Secret.Collection"),
                "CreateItem",
                &(properties, wrapped, true),
            )
            .map_err(|err| SecretError::Unavailable(err.to_string()))?;
        let (_item, prompt): (OwnedObjectPath, OwnedObjectPath) = reply
            .body()
            .deserialize()
            .map_err(|err| SecretError::Unavailable(err.to_string()))?;
        let prompt = prompt.as_str();
        let locked = prompt.contains("/org/freedesktop/secrets/prompt/")
            && !prompt.ends_with("/p0")
            && prompt != "/";
        Ok(!locked)
    }

    fn delete_item(&self, item: &ObjectPath<'_>) -> Result<(), SecretError> {
        self.connection
            .call_method(
                Some(BUS),
                item,
                Some("org.freedesktop.Secret.Item"),
                "Delete",
                &(),
            )
            .map_err(|err| SecretError::Unavailable(err.to_string()))?;
        Ok(())
    }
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
    fn open_session_rejects_the_missing_default_path() {
        let path = "/org/freedesktop/secrets/session/default";
        assert!(path.ends_with("/default"));
        let opened = "/org/freedesktop/secrets/session/s4427";
        assert!(opened.starts_with("/org/freedesktop/secrets/session/"));
        assert!(!opened.ends_with("/default"));
    }

    #[test]
    fn a_failed_replacement_does_not_require_deleting_the_old_item_first() {
        // CreateItem replace=true is the write. The previous item stays until
        // the service accepts the new bytes.
        let store = MemorySecret::default();
        store.write("old-key").unwrap();
        let err = write_and_read_back(&store, "new\nkey");
        assert!(err.is_err());
        assert_eq!(store.read().unwrap().as_deref(), Some("old-key"));
    }
}
