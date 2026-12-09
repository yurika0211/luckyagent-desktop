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

#[allow(non_camel_case_types)]
struct fixedGrant {
    generation: std::sync::Mutex<u64>,
    authorized: std::sync::Mutex<bool>,
    paused: std::sync::Mutex<bool>,
    fail_submit: bool,
    seen: std::sync::Mutex<Vec<String>>,
}

impl fixedGrant {
    fn ok(generation: u64) -> Self {
        Self {
            generation: std::sync::Mutex::new(generation),
            authorized: std::sync::Mutex::new(generation > 0),
            paused: std::sync::Mutex::new(false),
            fail_submit: false,
            seen: std::sync::Mutex::new(Vec::new()),
        }
    }

    fn failing(generation: u64) -> Self {
        Self {
            generation: std::sync::Mutex::new(generation),
            authorized: std::sync::Mutex::new(generation > 0),
            paused: std::sync::Mutex::new(false),
            fail_submit: true,
            seen: std::sync::Mutex::new(Vec::new()),
        }
    }
}

impl GrantClient for fixedGrant {
    fn authorize_own_focus(&self) -> Result<u64, String> {
        let mut generation = self.generation.lock().expect("gen");
        if *generation == 0 {
            *generation = 1;
        }
        *self.authorized.lock().expect("auth") = true;
        *self.paused.lock().expect("paused") = false;
        Ok(*generation)
    }
    fn pause_own_focus(&self) -> Result<u64, String> {
        let generation = *self.generation.lock().expect("gen");
        let mut authorized = self.authorized.lock().expect("auth");
        if generation == 0 || (!*authorized && !*self.paused.lock().expect("paused")) {
            return Err("not authorized".to_string());
        }
        *authorized = false;
        *self.paused.lock().expect("paused") = true;
        Ok(generation)
    }
    fn resume_own_focus(&self) -> Result<u64, String> {
        let generation = *self.generation.lock().expect("gen");
        let mut paused = self.paused.lock().expect("paused");
        if generation == 0 || !*paused {
            return Err("not authorized".to_string());
        }
        *paused = false;
        *self.authorized.lock().expect("auth") = true;
        Ok(generation)
    }
    fn revoke_own_focus(&self) -> Result<u64, String> {
        let mut generation = self.generation.lock().expect("gen");
        *generation = generation.saturating_add(1);
        *self.authorized.lock().expect("auth") = false;
        *self.paused.lock().expect("paused") = false;
        Ok(*generation)
    }
    fn current_own_focus(&self) -> Result<(u64, bool, bool), String> {
        let generation = *self.generation.lock().expect("gen");
        let authorized = *self.authorized.lock().expect("auth");
        let paused = *self.paused.lock().expect("paused");
        if generation == 0 {
            return Ok((0, false, false));
        }
        Ok((generation, authorized && !paused, paused))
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
    let failing = fixedGrant::failing(4);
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
    let collector = Collector::new("wayland", false);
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
fn x11_foreground_app_and_window_title_require_explicit_grant() {
    let collector = Collector::new("x11", false);
    let before = collector.report();
    assert_eq!(before.x11.kind, SourceKind::ForegroundApp);
    assert!(before.x11.available);
    assert!(!before.x11.authorized);
    assert!(!collector.allows(SourceKind::ForegroundApp, 1));
    assert!(!collector.allows(SourceKind::WindowTitle, 1));

    let fg_gen = collector.authorize(SourceKind::ForegroundApp);
    let wt_gen = collector.authorize(SourceKind::WindowTitle);
    assert!(collector.allows(SourceKind::ForegroundApp, fg_gen));
    assert!(collector.allows(SourceKind::WindowTitle, wt_gen));
    let after = collector.report();
    assert!(after.x11.authorized);
    assert!(after.wayland.authorized);
}

#[test]
fn default_all_off_records_nothing_and_reports_generation_zero() {
    let collector = Collector::new("x11", false);
    let report = collector.report();
    assert_eq!(report.session, "x11");
    assert_eq!(collector.own_focus_generation(), 0);
    assert!(report.own_focus.available);
    assert!(!report.own_focus.authorized);
    assert!(!report.own_focus.paused);
    assert_eq!(report.own_focus.generation, 0);
    assert!(report.x11.available);
    assert!(!report.x11.authorized);
    assert!(report.wayland.available);
    assert!(!report.wayland.authorized);
    assert!(!collector.note_own_focus(true));
    assert!(collector.pending_own_focus().is_empty());
}

#[test]
fn authorize_pause_resume_lifecycle_preserves_generation_and_gates_notes() {
    let collector = wayland();
    let client = fixedGrant::ok(0);

    // Authorize creates generation 1
    let gen = client.authorize_own_focus().expect("authorize");
    collector.apply_runtime_grant(SourceKind::OwnFocus, gen, true, false);
    assert_eq!(collector.own_focus_generation(), gen);
    assert_eq!(collector.report().own_focus.generation, gen);
    assert!(collector.report().own_focus.authorized);
    assert!(!collector.report().own_focus.paused);

    // Note succeeds while authorized
    assert!(on_main_window_focus_with_client(&collector, &client, "main", true));
    assert_eq!(client.seen.lock().expect("seen").len(), 1);

    // Pause keeps the same generation and ignores new focus events
    let paused_gen = client.pause_own_focus().expect("pause");
    assert_eq!(paused_gen, gen);
    collector.apply_runtime_grant(SourceKind::OwnFocus, paused_gen, false, true);
    let paused_report = collector.report().own_focus;
    assert_eq!(paused_report.generation, gen);
    assert!(!paused_report.authorized);
    assert!(paused_report.paused);
    assert!(!collector.note_own_focus(false));
    assert!(!on_main_window_focus_with_client(&collector, &client, "main", false));
    assert_eq!(client.seen.lock().expect("seen").len(), 1);

    // Resume keeps the same generation and records again
    let resumed_gen = client.resume_own_focus().expect("resume");
    assert_eq!(resumed_gen, gen);
    collector.apply_runtime_grant(SourceKind::OwnFocus, resumed_gen, true, false);
    let resumed_report = collector.report().own_focus;
    assert_eq!(resumed_report.generation, gen);
    assert!(resumed_report.authorized);
    assert!(!resumed_report.paused);
    assert!(on_main_window_focus_with_client(&collector, &client, "main", true));
    assert_eq!(client.seen.lock().expect("seen").len(), 2);
}

#[test]
fn revoke_drops_unconsumed_pending_events_and_prevents_late_flush() {
    let collector = wayland();
    let failing = fixedGrant::failing(5);
    assert!(on_main_window_focus_with_client(&collector, &failing, "main", true));
    assert_eq!(collector.pending_own_focus().len(), 1);
    let stale_id = collector.pending_own_focus()[0].event_id.clone();

    // Runtime revokes (!authorized && !paused, generation advances to 6)
    let revoked_gen = failing.revoke_own_focus().expect("revoke");
    assert_eq!(revoked_gen, 6);
    collector.apply_runtime_grant(SourceKind::OwnFocus, revoked_gen, false, false);
    assert!(collector.pending_own_focus().is_empty());
    assert!(!collector.note_own_focus(true));
    assert!(collector.pending_own_focus().is_empty());
    let revoked_report = collector.report().own_focus;
    assert_eq!(revoked_report.generation, 6);
    assert!(!revoked_report.authorized);
    assert!(!revoked_report.paused);

    // Even if re-authorized later at generation 7, the revoked event is gone and never flushed
    let next_client = fixedGrant::ok(7);
    assert!(on_main_window_focus_with_client(&collector, &next_client, "main", true));
    let seen = next_client.seen.lock().expect("seen");
    assert_eq!(seen.len(), 1);
    assert_ne!(seen[0], stale_id);
}

#[test]
fn apply_runtime_grant_drops_stale_events_when_generation_advances_while_unauthorized() {
    let collector = wayland();
    collector.apply_runtime_grant(SourceKind::OwnFocus, 2, true, false);
    assert!(collector.note_own_focus(true));
    assert_eq!(collector.pending_own_focus().len(), 1);

    // Even if a caller passes paused=true with an advanced generation while unauthorized,
    // stale queued events from generation 2 must be dropped.
    collector.apply_runtime_grant(SourceKind::OwnFocus, 3, false, true);
    assert!(collector.pending_own_focus().is_empty());
}

#[test]
fn local_revoke_also_clears_unconsumed_pending_events() {
    let collector = wayland();
    let gen = collector.authorize(SourceKind::OwnFocus);
    assert!(collector.note_own_focus(true));
    assert_eq!(collector.pending_own_focus().len(), 1);
    let next = collector.revoke(SourceKind::OwnFocus);
    assert_eq!(next, gen + 1);
    assert!(collector.pending_own_focus().is_empty());
    assert!(!collector.note_own_focus(true));
}

#[test]
fn wayland_title_and_x11_foreground_app_explicitly_report_unavailable_with_reason() {
    let wl = Collector::new("wayland", false).report();
    assert_eq!(wl.wayland.kind, SourceKind::WindowTitle);
    assert!(!wl.wayland.available);
    assert!(!wl.wayland.reason.trim().is_empty());
    assert!(wl.wayland.reason.contains("compositor"));
    assert_eq!(wl.x11.kind, SourceKind::ForegroundApp);
    assert!(!wl.x11.available);
    assert!(!wl.x11.reason.trim().is_empty());

    let x11 = Collector::new("x11", false).report();
    assert_eq!(x11.x11.kind, SourceKind::ForegroundApp);
    assert!(x11.x11.available);
    assert!(!x11.x11.authorized);
    assert_eq!(x11.wayland.kind, SourceKind::WindowTitle);
    assert!(x11.wayland.available);
    assert!(!x11.wayland.authorized);
}
