fn main() {
    // Keep in sync with invoke_handler in src/main.rs. Autogenerates allow-/deny- only for these.
    let manifest = tauri_build::AppManifest::new().commands(&[
        "save_desktop_key",
        "restart_desktop_lh",
        "get_collection_status",
        "authorize_own_window_focus",
        "pause_own_window_focus",
        "resume_own_window_focus",
        "revoke_own_window_focus",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to run tauri-build");
}
