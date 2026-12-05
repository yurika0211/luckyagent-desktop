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
