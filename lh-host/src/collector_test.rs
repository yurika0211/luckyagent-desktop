use super::*;



fn wayland() -> Collector {
    Collector::new("wayland", false)
}

#[test]
fn unauthorized_source_is_not_writable() {
    let collector = wayland();
    assert!(!collector.allows(SourceKind::OwnFocus, 1));
}

#[test]
fn pause_stops_writes() {
    let mut collector = wayland();
    let generation = collector.authorize(SourceKind::OwnFocus);
    collector.pause(SourceKind::OwnFocus);
    assert!(!collector.allows(SourceKind::OwnFocus, generation));
}

#[test]
fn revoke_rejects_the_old_generation() {
    let mut collector = wayland();
    let generation = collector.authorize(SourceKind::OwnFocus);
    let next = collector.revoke(SourceKind::OwnFocus);
    assert_ne!(next, generation);
    assert!(!collector.allows(SourceKind::OwnFocus, generation));
    assert!(!collector.allows(SourceKind::OwnFocus, next));
}

#[test]
fn wayland_without_a_title_protocol_is_unavailable() {
    let mut collector = wayland();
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
fn x11_window_title_can_be_authorized() {
    let mut collector = Collector::new("x11", false);
    let generation = collector.authorize(SourceKind::WindowTitle);
    let report = collector.report();
    assert!(report.x11.available);
    assert!(!report.wayland.available);
    assert!(collector.allows(SourceKind::WindowTitle, generation));
}
