fn main() {
    // Same two commands as invoke_handler. Autogenerates allow-/deny- only for these.
    let manifest =
        tauri_build::AppManifest::new().commands(&["save_desktop_key", "restart_desktop_lh"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to run tauri-build");
}
