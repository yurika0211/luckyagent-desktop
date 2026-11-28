fn main() {
    // Same commands as invoke_handler. Autogenerates allow-/deny- only for these.
    let manifest = tauri_build::AppManifest::new().commands(&[
        "save_desktop_key",
        "restart_desktop_lh",
        "browser_native_show",
        "browser_native_bounds",
        "browser_native_hide",
        "browser_native_nav",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to run tauri-build");
}
