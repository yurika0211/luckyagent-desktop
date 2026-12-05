//! Linux collection grant for Proactive. This crate does not read the screen.
//! It records which sources the user turned on, and whether X11 or Wayland can
//! supply a window title. Events themselves are written by the runtime behavior
//! store, which applies the same grant.

use std::env;
use std::fmt;
use std::sync::{Arc, Mutex};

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

/// One LuckyAgent window focus change. This is the desktop's own window, not
/// another application's title or pixels.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FocusEvent {
    pub app_id: String,
    pub focused: bool,
    pub summary: String,
}

#[derive(Clone, Debug)]
pub struct Collector {
    inner: Arc<Mutex<CollectorInner>>,
}

#[derive(Clone, Debug)]
struct CollectorInner {
    foreground: SourceGrant,
    window_title: SourceGrant,
    own_focus: SourceGrant,
    session: String,
    wayland_title_available: bool,
    focus: Vec<FocusEvent>,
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
            inner: Arc::new(Mutex::new(CollectorInner {
                foreground: SourceGrant::default(),
                window_title: SourceGrant::default(),
                own_focus: SourceGrant::default(),
                session: session.into(),
                wayland_title_available,
                focus: Vec::new(),
            })),
        }
    }

    /// Records one focus change of this LuckyAgent window when own_focus is
    /// authorized. A focused event names this app. Other apps are not read.
    /// Returns false when the grant is off, so the caller writes nothing.
    pub fn note_own_focus(&self, focused: bool) -> bool {
        let mut inner = self.inner.lock().expect("collector lock");
        if !inner.own_focus.authorized || inner.own_focus.paused {
            return false;
        }
        let summary = if focused {
            "LuckyAgent window focused".to_string()
        } else {
            "LuckyAgent window blurred".to_string()
        };
        inner.focus.push(FocusEvent {
            app_id: "lucky-agent".to_string(),
            focused,
            summary,
        });
        true
    }

    pub fn own_focus_events(&self) -> Vec<FocusEvent> {
        self.inner.lock().expect("collector lock").focus.clone()
    }

    /// Copies the authorized focus events and clears the buffer. The caller
    /// sends each event to the runtime collector. Unauthorized events are
    /// never in the buffer.
    pub fn drain_own_focus(&self) -> Vec<FocusEvent> {
        let mut inner = self.inner.lock().expect("collector lock");
        std::mem::take(&mut inner.focus)
    }

    pub fn authorize(&self, kind: SourceKind) -> u64 {
        let mut inner = self.inner.lock().expect("collector lock");
        let grant = inner.grant_mut(kind);
        grant.generation = grant.generation.saturating_add(1);
        grant.authorized = true;
        grant.paused = false;
        grant.generation
    }

    pub fn pause(&self, kind: SourceKind) {
        self.inner.lock().expect("collector lock").grant_mut(kind).paused = true;
    }

    pub fn revoke(&self, kind: SourceKind) -> u64 {
        let mut inner = self.inner.lock().expect("collector lock");
        let grant = inner.grant_mut(kind);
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
        let inner = self.inner.lock().expect("collector lock");
        let grant = inner.grant(kind);
        grant.authorized && !grant.paused && grant.generation == generation
    }

    pub fn report(&self) -> PlatformReport {
        let inner = self.inner.lock().expect("collector lock");
        let wayland_available = inner.session == "wayland" && inner.wayland_title_available;
        PlatformReport {
            session: inner.session.clone(),
            x11: SourceStatus {
                kind: SourceKind::WindowTitle,
                available: false,
                reason: format!("window title collection is unavailable on {}", inner.session),
                authorized: false,
                paused: inner.window_title.paused,
            },
            wayland: SourceStatus {
                kind: SourceKind::WindowTitle,
                available: false,
                reason: if wayland_available {
                    "window title collection is not implemented".to_string()
                } else if inner.session != "wayland" {
                    format!("session is {}", inner.session)
                } else {
                    "compositor does not expose window titles".to_string()
                },
                authorized: false,
                paused: inner.window_title.paused,
            },
            own_focus: SourceStatus {
                kind: SourceKind::OwnFocus,
                available: true,
                reason: String::new(),
                authorized: inner.own_focus.authorized,
                paused: inner.own_focus.paused,
            },
        }
    }

    fn source_available(&self, kind: SourceKind) -> bool {
        match kind {
            // Reading whichever app is in front, or its title, is not
            // implemented. Own focus is this process's window only.
            SourceKind::ForegroundApp | SourceKind::WindowTitle => false,
            SourceKind::OwnFocus => true,
        }
    }
}

impl CollectorInner {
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

/// Applies one desktop window focus event for the main window. Other window
/// labels are ignored. The collector writes a record only when own_focus is
/// authorized. The desktop shell calls this from its window focus callback.
pub fn on_main_window_focus(collector: &Collector, label: &str, focused: bool) -> bool {
    if label != "main" {
        return false;
    }
    collector.note_own_focus(focused)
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
