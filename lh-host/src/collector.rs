//! Linux collection grant for Proactive. This crate does not read the screen.
//! It records which sources the user turned on, and whether X11 or Wayland can
//! supply a window title. Events themselves are written by the runtime behavior
//! store, which applies the same grant.

use std::env;
use std::fmt;

#[cfg(test)]
#[path = "collector_test.rs"]
mod collector_test;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SourceKind {
    ForegroundApp,
    WindowTitle,
    OwnFocus,
}

impl SourceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            SourceKind::ForegroundApp => "foreground_app",
            SourceKind::WindowTitle => "window_title",
            SourceKind::OwnFocus => "own_focus",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SourceStatus {
    pub kind: SourceKind,
    pub available: bool,
    pub reason: String,
    pub authorized: bool,
    pub paused: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlatformReport {
    pub session: String,
    pub x11: SourceStatus,
    pub wayland: SourceStatus,
    pub own_focus: SourceStatus,
}

#[derive(Clone, Debug, Default)]
struct SourceGrant {
    authorized: bool,
    paused: bool,
    generation: u64,
}

#[derive(Clone, Debug)]
pub struct Collector {
    foreground: SourceGrant,
    window_title: SourceGrant,
    own_focus: SourceGrant,
    session: String,
    wayland_title_available: bool,
}

impl Collector {
    /// Every source starts off. The session kind comes from the environment the
    /// desktop process already has. Wayland window titles are unavailable until
    /// a compositor protocol says otherwise; an empty title is not success.
    pub fn from_env() -> Self {
        Self::new(detect_session(), false)
    }

    pub fn new(session: impl Into<String>, wayland_title_available: bool) -> Self {
        Self {
            foreground: SourceGrant::default(),
            window_title: SourceGrant::default(),
            own_focus: SourceGrant::default(),
            session: session.into(),
            wayland_title_available,
        }
    }

    pub fn authorize(&mut self, kind: SourceKind) -> u64 {
        let grant = self.grant_mut(kind);
        grant.generation = grant.generation.saturating_add(1);
        grant.authorized = true;
        grant.paused = false;
        grant.generation
    }

    pub fn pause(&mut self, kind: SourceKind) {
        self.grant_mut(kind).paused = true;
    }

    pub fn revoke(&mut self, kind: SourceKind) -> u64 {
        let grant = self.grant_mut(kind);
        grant.authorized = false;
        grant.paused = true;
        grant.generation = grant.generation.saturating_add(1);
        grant.generation
    }

    /// A write is allowed only for an authorized, unpaused source at the
    /// current generation. This does not authorize upload or a task.
    pub fn allows(&self, kind: SourceKind, generation: u64) -> bool {
        if !self.source_available(kind) {
            return false;
        }
        let grant = self.grant(kind);
        grant.authorized && !grant.paused && grant.generation == generation
    }

    pub fn report(&self) -> PlatformReport {
        let x11_available = self.session == "x11";
        let wayland_available = self.session == "wayland" && self.wayland_title_available;
        PlatformReport {
            session: self.session.clone(),
            x11: SourceStatus {
                kind: SourceKind::WindowTitle,
                available: x11_available,
                reason: if x11_available {
                    String::new()
                } else {
                    format!("session is {}", self.session)
                },
                authorized: self.window_title.authorized && x11_available,
                paused: self.window_title.paused,
            },
            wayland: SourceStatus {
                kind: SourceKind::WindowTitle,
                available: wayland_available,
                reason: if self.session != "wayland" {
                    format!("session is {}", self.session)
                } else if !self.wayland_title_available {
                    "compositor does not expose window titles".to_string()
                } else {
                    String::new()
                },
                authorized: self.window_title.authorized && wayland_available,
                paused: self.window_title.paused,
            },
            own_focus: SourceStatus {
                kind: SourceKind::OwnFocus,
                available: true,
                reason: String::new(),
                authorized: self.own_focus.authorized,
                paused: self.own_focus.paused,
            },
        }
    }

    fn source_available(&self, kind: SourceKind) -> bool {
        match kind {
            SourceKind::OwnFocus | SourceKind::ForegroundApp => true,
            SourceKind::WindowTitle => match self.session.as_str() {
                "x11" => true,
                "wayland" => self.wayland_title_available,
                _ => false,
            },
        }
    }

    fn grant(&self, kind: SourceKind) -> &SourceGrant {
        match kind {
            SourceKind::ForegroundApp => &self.foreground,
            SourceKind::WindowTitle => &self.window_title,
            SourceKind::OwnFocus => &self.own_focus,
        }
    }

    fn grant_mut(&mut self, kind: SourceKind) -> &mut SourceGrant {
        match kind {
            SourceKind::ForegroundApp => &mut self.foreground,
            SourceKind::WindowTitle => &mut self.window_title,
            SourceKind::OwnFocus => &mut self.own_focus,
        }
    }
}

fn detect_session() -> String {
    let kind = env::var("XDG_SESSION_TYPE").unwrap_or_default();
    match kind.trim().to_ascii_lowercase().as_str() {
        "x11" => "x11".to_string(),
        "wayland" => "wayland".to_string(),
        other => {
            if env::var_os("WAYLAND_DISPLAY").is_some() {
                "wayland".to_string()
            } else if env::var_os("DISPLAY").is_some() && other != "wayland" {
                "x11".to_string()
            } else {
                "unknown".to_string()
            }
        }
    }
}

impl fmt::Display for SourceStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.available {
            write!(f, "{} available", self.kind.as_str())
        } else {
            write!(f, "{} unavailable: {}", self.kind.as_str(), self.reason)
        }
    }
}
