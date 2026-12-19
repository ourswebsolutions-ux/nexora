fn main() {
    // The app's own commands get permissions (allow-<command>), so each window and origin can be
    // given exactly the commands it needs in capabilities/ and in lib.rs (the server's origin).
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
        "desktop_get_config",
        "desktop_save_config",
        "desktop_check_server",
        "desktop_open_server",
        "desktop_info",
        "desktop_notify",
        "desktop_set_close_to_tray",
        "desktop_switch_server",
    ])))
    .expect("failed to run tauri-build");
}
