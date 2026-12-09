//! Linux collection grant for Proactive. This crate does not read the screen.
//! It records which sources the user turned on, and whether X11 or Wayland can
//! supply a window title. Events themselves are written by the runtime behavior
//! store, which applies the same grant.

use std::env;
use std::fmt;
use std::sync::{Arc, Mutex};

use serde::Serialize;

#[cfg(test)]
#[path = "collector_test.rs"]
mod collector_test;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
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

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SourceStatus {
    pub kind: SourceKind,
    pub available: bool,
    pub reason: String,
    pub authorized: bool,
    pub paused: bool,
    pub generation: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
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
/// another application's title or pixels. event_id stays the same across retries.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FocusEvent {
    pub event_id: String,
    pub app_id: String,
    pub focused: bool,
    pub summary: String,
    pub grant_generation: u64,
    pub attempts: u32,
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
    next_event: u64,
    /// Last event this process noted, including one already acknowledged.
    /// An acceptance replay uses this id. A new focus mints another id.
    last_noted: Option<FocusEvent>,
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
                next_event: 1,
                last_noted: None,
            })),
        }
    }

    /// Copies the generation the runtime just stored. The desktop does not
    /// invent the next generation. A zero generation is not a grant.
    /// Revoking (`!authorized && !paused`, or a generation change while
    /// unauthorized) drops unconsumed queued focus events so stale-generation
    /// events can never be flushed later.
    pub fn apply_runtime_grant(&self, kind: SourceKind, generation: u64, authorized: bool, paused: bool) {
        let mut inner = self.inner.lock().expect("collector lock");
        let prev_generation = inner.grant(kind).generation;
        let is_authorized = authorized && generation > 0 && !paused;
        let grant = inner.grant_mut(kind);
        grant.generation = generation;
        grant.authorized = is_authorized;
        grant.paused = paused && generation > 0;
        if kind == SourceKind::OwnFocus {
            if !is_authorized && (!paused || generation != prev_generation || generation == 0) {
                inner.focus.clear();
            } else if is_authorized && prev_generation != 0 && generation != prev_generation {
                inner.focus.retain(|event| event.grant_generation == generation);
            }
        }
    }

    /// Current runtime grant generation cached for `own_focus`.
    pub fn own_focus_generation(&self) -> u64 {
        self.inner.lock().expect("collector lock").own_focus.generation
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
        let generation = inner.own_focus.generation;
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let event_id = format!("own-focus-{}-{}", stamp, inner.next_event);
        inner.next_event = inner.next_event.saturating_add(1);
        let event = FocusEvent {
            event_id,
            app_id: "lucky-agent".to_string(),
            focused,
            summary,
            grant_generation: generation,
            attempts: 0,
        };
        inner.last_noted = Some(event.clone());
        inner.focus.push(event);
        true
    }

    /// The last noted focus, still carrying its original event_id after an ack.
    pub fn last_noted_focus(&self) -> Option<FocusEvent> {
        self.inner.lock().expect("collector lock").last_noted.clone()
    }

    pub fn own_focus_events(&self) -> Vec<FocusEvent> {
        self.inner.lock().expect("collector lock").focus.clone()
    }

    /// Copies the authorized focus events and clears the buffer. Prefer
    /// ack_own_focus so a failed send keeps the same event_id.
    pub fn drain_own_focus(&self) -> Vec<FocusEvent> {
        let mut inner = self.inner.lock().expect("collector lock");
        std::mem::take(&mut inner.focus)
    }

    /// Returns events waiting to be sent. A failed send stays queued.
    pub fn pending_own_focus(&self) -> Vec<FocusEvent> {
        self.inner.lock().expect("collector lock").focus.clone()
    }

    /// Removes one event after the runtime accepted it. The event_id is the
    /// idempotency key, so a retry of the same id does not create a new event.
    pub fn ack_own_focus(&self, event_id: &str) -> bool {
        let mut inner = self.inner.lock().expect("collector lock");
        let before = inner.focus.len();
        inner.focus.retain(|event| event.event_id != event_id);
        inner.focus.len() != before
    }

    /// Records one failed send and leaves the event queued with the same id.
    pub fn retry_own_focus(&self, event_id: &str) -> Option<FocusEvent> {
        let mut inner = self.inner.lock().expect("collector lock");
        inner.focus.iter_mut().find(|event| event.event_id == event_id).map(|event| {
            event.attempts = event.attempts.saturating_add(1);
            event.clone()
        })
    }

    /// Local authorize is a test stand-in for a runtime response of generation+1.
    /// Production code uses apply_runtime_grant with the stored generation.
    pub fn authorize(&self, kind: SourceKind) -> u64 {
        let mut inner = self.inner.lock().expect("collector lock");
        let grant = inner.grant_mut(kind);
        let next = grant.generation.saturating_add(1);
        grant.generation = next;
        grant.authorized = true;
        grant.paused = false;
        next
    }

    pub fn pause(&self, kind: SourceKind) {
        let mut inner = self.inner.lock().expect("collector lock");
        let grant = inner.grant_mut(kind);
        if grant.generation > 0 {
            grant.authorized = false;
            grant.paused = true;
        }
    }

    pub fn resume(&self, kind: SourceKind) -> bool {
        let mut inner = self.inner.lock().expect("collector lock");
        let grant = inner.grant_mut(kind);
        if grant.generation == 0 || !grant.paused {
            return false;
        }
        grant.authorized = true;
        grant.paused = false;
        true
    }

    pub fn revoke(&self, kind: SourceKind) -> u64 {
        let mut inner = self.inner.lock().expect("collector lock");
        let next = {
            let grant = inner.grant_mut(kind);
            grant.authorized = false;
            grant.paused = false;
            let next = grant.generation.saturating_add(1);
            grant.generation = next;
            next
        };
        if kind == SourceKind::OwnFocus {
            inner.focus.clear();
        }
        next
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
        let is_x11 = inner.session == "x11";
        let wayland_available = inner.session == "wayland" && inner.wayland_title_available;
        PlatformReport {
            session: inner.session.clone(),
            x11: SourceStatus {
                kind: SourceKind::ForegroundApp,
                available: is_x11,
                reason: if is_x11 {
                    String::new()
                } else {
                    format!("foreground app collection is unavailable on {}", inner.session)
                },
                authorized: is_x11 && inner.foreground.authorized,
                paused: inner.foreground.paused,
                generation: inner.foreground.generation,
            },
            wayland: SourceStatus {
                kind: SourceKind::WindowTitle,
                available: is_x11 || wayland_available,
                reason: if is_x11 || wayland_available {
                    String::new()
                } else if inner.session != "wayland" {
                    format!("session is {}", inner.session)
                } else {
                    "compositor does not expose window titles".to_string()
                },
                authorized: (is_x11 || wayland_available) && inner.window_title.authorized,
                paused: inner.window_title.paused,
                generation: inner.window_title.generation,
            },
            own_focus: SourceStatus {
                kind: SourceKind::OwnFocus,
                available: true,
                reason: String::new(),
                authorized: inner.own_focus.authorized,
                paused: inner.own_focus.paused,
                generation: inner.own_focus.generation,
            },
        }
    }

    fn source_available(&self, kind: SourceKind) -> bool {
        let inner = self.inner.lock().expect("collector lock");
        match kind {
            SourceKind::ForegroundApp => inner.session == "x11",
            SourceKind::WindowTitle => {
                inner.session == "x11" || (inner.session == "wayland" && inner.wayland_title_available)
            }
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

/// GrantClient reads the runtime grant and submits events. authorize_own_focus
/// is the explicit user action that creates a grant. current_own_focus only
/// reads the stored row and must not create one.
pub trait GrantClient {
    fn authorize_own_focus(&self) -> Result<u64, String>;
    fn pause_own_focus(&self) -> Result<u64, String>;
    fn resume_own_focus(&self) -> Result<u64, String>;
    fn revoke_own_focus(&self) -> Result<u64, String>;
    fn current_own_focus(&self) -> Result<(u64, bool, bool), String>;
    fn submit_focus(&self, event: &FocusEvent) -> Result<(), String>;
}

/// Applies one desktop window focus event for the main window. Other window
/// labels are ignored. The callback reads the stored grant. It does not
/// create one. A paused, revoked, or missing grant records nothing. A noted
/// event is submitted with the generation the runtime returned. A failed
/// submit stays queued under the same event_id and is retried on the next focus.
pub fn on_main_window_focus_with_client(
    collector: &Collector,
    client: &dyn GrantClient,
    label: &str,
    focused: bool,
) -> bool {
    if label != "main" {
        return false;
    }
    match client.current_own_focus() {
        Ok((generation, true, false)) if generation > 0 => {
            collector.apply_runtime_grant(SourceKind::OwnFocus, generation, true, false);
        }
        Ok((generation, _, paused)) => {
            collector.apply_runtime_grant(SourceKind::OwnFocus, generation, false, paused);
            return false;
        }
        Err(_) => {
            return false;
        }
    }
    let noted = collector.note_own_focus(focused);
    flush_pending_focus(collector, client);
    noted
}

fn flush_pending_focus(collector: &Collector, client: &dyn GrantClient) {
    let pending = collector.pending_own_focus();
    for event in pending {
        if event.grant_generation == 0 {
            continue;
        }
        match client.submit_focus(&event) {
            Ok(()) => {
                collector.ack_own_focus(&event.event_id);
            }
            Err(_) => {
                collector.retry_own_focus(&event.event_id);
            }
        }
    }
}

/// Applies one desktop window focus event for the main window. Other window
/// labels are ignored. The collector writes a record only when own_focus is
/// already authorized by a runtime grant.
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
