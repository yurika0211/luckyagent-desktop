use super::*;



fn wayland() -> Collector {
    Collector::new("wayland", false)
}

#[test]
fn own_window_focus_is_recorded_only_after_authorization() {
    let collector = wayland();
    assert!(!collector.note_own_focus(true));
    assert!(collector.own_focus_events().is_empty());
    collector.authorize(SourceKind::OwnFocus);
    assert!(collector.note_own_focus(true));
    assert!(collector.note_own_focus(false));
    let events = collector.own_focus_events();
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].app_id, "lucky-agent");
    assert!(events[0].focused);
    assert!(events[0].summary.contains("LuckyAgent"));
    assert!(!events[1].focused);
    let drained = collector.drain_own_focus();
    assert_eq!(drained.len(), 2);
    assert!(collector.own_focus_events().is_empty());
    collector.revoke(SourceKind::OwnFocus);
    assert!(!collector.note_own_focus(true));
    assert!(collector.drain_own_focus().is_empty());
}

#[test]
fn runtime_grant_is_the_generation_and_retry_keeps_the_event_id() {
    let collector = wayland();
    collector.apply_runtime_grant(SourceKind::OwnFocus, 7, true, false);
    assert!(collector.note_own_focus(true));
    let pending = collector.pending_own_focus();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].grant_generation, 7);
    let id = pending[0].event_id.clone();
    let retried = collector.retry_own_focus(&id).expect("queued");
    assert_eq!(retried.event_id, id);
    assert_eq!(retried.attempts, 1);
    assert!(collector.ack_own_focus(&id));
    assert!(collector.pending_own_focus().is_empty());
    let remembered = collector.last_noted_focus().expect("last noted");
    assert_eq!(remembered.event_id, id);
    collector.apply_runtime_grant(SourceKind::OwnFocus, 0, true, false);
    assert!(!collector.note_own_focus(true));
}

struct fixedGrant {
    generation: u64,
    fail_submit: bool,
    seen: std::sync::Mutex<Vec<String>>,
}

impl fixedGrant {
    fn ok(generation: u64) -> Self {
        Self {
            generation,
            fail_submit: false,
            seen: std::sync::Mutex::new(Vec::new()),
        }
    }
}

impl GrantClient for fixedGrant {
    fn authorize_own_focus(&self) -> Result<u64, String> {
        if self.generation == 0 {
            return Err("runtime refused".to_string());
        }
        Ok(self.generation)
    }
    fn current_own_focus(&self) -> Result<(u64, bool, bool), String> {
        if self.generation == 0 {
            return Ok((0, false, false));
        }
        Ok((self.generation, true, false))
    }
    fn submit_focus(&self, event: &FocusEvent) -> Result<(), String> {
        if event.grant_generation == 0 || event.event_id.is_empty() {
            return Err("missing grant".to_string());
        }
        if self.fail_submit {
            return Err("runtime unavailable".to_string());
        }
        self.seen.lock().expect("seen").push(event.event_id.clone());
        Ok(())
    }
}

#[test]
fn focus_uses_the_runtime_grant_and_does_not_invent_one() {
    let collector = wayland();
    let refused = fixedGrant::ok(0);
    assert!(!on_main_window_focus_with_client(&collector, &refused, "main", true));
    assert!(collector.pending_own_focus().is_empty());
    let client = fixedGrant::ok(3);
    assert!(on_main_window_focus_with_client(&collector, &client, "main", true));
    assert!(collector.pending_own_focus().is_empty());
    let seen = client.seen.lock().expect("seen");
    assert_eq!(seen.len(), 1);
}

#[test]
fn failed_submit_keeps_the_event_id_for_retry() {
    let collector = wayland();
    let failing = fixedGrant {
        generation: 4,
        fail_submit: true,
        seen: std::sync::Mutex::new(Vec::new()),
    };
    assert!(on_main_window_focus_with_client(&collector, &failing, "main", true));
    let pending = collector.pending_own_focus();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].grant_generation, 4);
    assert_eq!(pending[0].attempts, 1);
    let id = pending[0].event_id.clone();
    let client = fixedGrant::ok(4);
    collector.apply_runtime_grant(SourceKind::OwnFocus, 4, true, false);
    assert!(on_main_window_focus_with_client(&collector, &client, "main", false));
    let seen = client.seen.lock().expect("seen");
    assert!(seen.iter().any(|event_id| event_id == &id));
    assert!(collector.pending_own_focus().is_empty());
}

#[test]
fn focus_does_not_create_a_grant_when_the_runtime_has_none() {
    let collector = wayland();
    let client = fixedGrant::ok(0);
    assert!(!on_main_window_focus_with_client(&collector, &client, "main", true));
    assert!(collector.pending_own_focus().is_empty());
    assert!(!collector.report().own_focus.authorized);
}

#[test]
fn main_window_focus_callback_requires_authorization() {
    let collector = wayland();
    assert!(!on_main_window_focus(&collector, "main", true));
    assert!(!on_main_window_focus(&collector, "other", true));
    collector.authorize(SourceKind::OwnFocus);
    assert!(!on_main_window_focus(&collector, "other", true));
    assert!(on_main_window_focus(&collector, "main", true));
    let events = collector.drain_own_focus();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].app_id, "lucky-agent");
}

#[test]
fn foreground_app_and_window_title_stay_unavailable() {
    let collector = Collector::new("x11", true);
    collector.authorize(SourceKind::ForegroundApp);
    collector.authorize(SourceKind::WindowTitle);
    let report = collector.report();
    assert!(!report.x11.available);
    assert!(report.x11.reason.contains("unavailable"));
    assert!(!report.wayland.available);
    assert!(!collector.allows(SourceKind::ForegroundApp, 1));
    assert!(!collector.allows(SourceKind::WindowTitle, 1));
    assert!(collector.allows(SourceKind::OwnFocus, collector.authorize(SourceKind::OwnFocus)));
}

#[test]
fn unauthorized_source_is_not_writable() {
    let collector = wayland();
    assert!(!collector.allows(SourceKind::OwnFocus, 1));
}

#[test]
fn pause_stops_writes() {
    let collector = wayland();
    let generation = collector.authorize(SourceKind::OwnFocus);
    collector.pause(SourceKind::OwnFocus);
    assert!(!collector.allows(SourceKind::OwnFocus, generation));
}

#[test]
fn revoke_rejects_the_old_generation() {
    let collector = wayland();
    let generation = collector.authorize(SourceKind::OwnFocus);
    let next = collector.revoke(SourceKind::OwnFocus);
    assert_ne!(next, generation);
    assert!(!collector.allows(SourceKind::OwnFocus, generation));
    assert!(!collector.allows(SourceKind::OwnFocus, next));
}

#[test]
fn wayland_without_a_title_protocol_is_unavailable() {
    let collector = wayland();
    collector.authorize(SourceKind::WindowTitle);
    let report = collector.report();
    assert!(!report.wayland.available);
    assert!(report.wayland.reason.contains("window titles"));
    assert!(!report.wayland.authorized);
    assert!(!collector.allows(SourceKind::WindowTitle, 1));
    let shown = report.wayland.to_string();
    assert!(shown.contains("unavailable"));
    assert!(!shown.contains("available") || shown.contains("unavailable"));
}

#[test]
fn x11_window_title_is_unavailable_until_implemented() {
    let collector = Collector::new("x11", false);
    let generation = collector.authorize(SourceKind::WindowTitle);
    let report = collector.report();
    assert!(!report.x11.available);
    assert!(report.x11.to_string().contains("unavailable"));
    assert!(!collector.allows(SourceKind::WindowTitle, generation));
}
