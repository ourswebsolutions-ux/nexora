//! NEXORA desktop app.
//!
//! One window. It starts on the connection screen bundled from the web app (/desktop/), which
//! checks the chosen NEXORA and then opens it in the same window: the server serves the same web
//! app, first-party, so sign-in works exactly as in a browser. There is no second frontend and no
//! business logic here; the app adds a window, notifications, a tray and updates.
//!
//! What pages may ask of the app:
//! - the bundled connection screen: read and save these settings, check and open a server
//!   (capabilities/connection-screen.json);
//! - the chosen server's pages: the app's info, a notification, the close-to-tray switch and the way
//!   back to the connection screen (granted at runtime for that address only, see `grant`).

mod check;
pub mod config;

use std::{
    collections::HashSet,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::{
    ipc::CapabilityBuilder,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::NewWindowResponse,
    AppHandle, Manager, RunEvent, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use url::Url;

use crate::check::ServerCheck;
use crate::config::{DesktopConfig, Mode};

const MAIN: &str = "main";

/// Commands the chosen server's pages may use; nothing else.
const SERVER_PERMISSIONS: [&str; 4] = ["allow-desktop-info", "allow-desktop-notify", "allow-desktop-set-close-to-tray", "allow-desktop-switch-server"];

struct AppState {
    path: PathBuf,
    config: Arc<Mutex<DesktopConfig>>,
    granted: Mutex<HashSet<String>>,
    quitting: AtomicBool,
    last_notice: Mutex<Option<Instant>>,
    /// A downloaded, signature-checked update, installed when the app quits.
    update: Mutex<Option<(tauri_plugin_updater::Update, Vec<u8>)>>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// The bundled connection screen's address (tauri://localhost on Linux and macOS,
/// http://tauri.localhost on Windows).
fn connection_url(choose: bool) -> Url {
    let base = if cfg!(windows) { "http://tauri.localhost/" } else { "tauri://localhost/" };
    Url::parse(base).and_then(|b| b.join(if choose { "desktop/?choose=1" } else { "desktop/" })).expect("valid app url")
}

fn is_app_url(url: &Url) -> bool {
    url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost")
}

fn same_origin(a: &Url, b: &Url) -> bool {
    a.origin() == b.origin()
}

/// Lets the chosen server's pages use the few commands meant for them. Granted per address, so a
/// page from anywhere else gets nothing.
fn grant(app: &AppHandle, state: &AppState, server: &Url) -> Result<(), String> {
    let origin = server.origin().ascii_serialization();
    let mut granted = lock(&state.granted);
    if granted.contains(&origin) {
        return Ok(());
    }
    let mut cap = CapabilityBuilder::new(format!("server-{}", granted.len() + 1)).local(false).remote(format!("{origin}/*")).window(MAIN);
    for p in SERVER_PERMISSIONS {
        cap = cap.permission(p);
    }
    app.add_capability(cap).map_err(|e| e.to_string())?;
    granted.insert(origin);
    Ok(())
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn persist(state: &AppState, next: DesktopConfig) -> Result<(), String> {
    config::save(&state.path, &next).map_err(|e| format!("Couldn’t save the setting: {e}"))?;
    *lock(&state.config) = next;
    Ok(())
}

/* ---------------------------------------------------- connection screen ---- */

#[tauri::command]
fn desktop_get_config(state: State<'_, AppState>) -> DesktopConfig {
    lock(&state.config).clone()
}

#[tauri::command]
fn desktop_save_config(state: State<'_, AppState>, config: DesktopConfig) -> Result<(), String> {
    persist(&state, config.validated()?)
}

#[tauri::command]
async fn desktop_check_server(url: String) -> ServerCheck {
    match config::normalize_any(&url) {
        Ok(u) => check::check_server(&u).await,
        Err(error) => ServerCheck { ok: false, mode: None, error: Some(error) },
    }
}

#[tauri::command]
fn desktop_open_server(app: AppHandle, window: WebviewWindow, state: State<'_, AppState>) -> Result<(), String> {
    let server = lock(&state.config).active_url().ok_or("Choose where NEXORA runs first.")?;
    grant(&app, &state, &server)?;
    window.navigate(server).map_err(|e| e.to_string())
}

/* --------------------------------------------------- the server's pages ---- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopInfo {
    version: String,
    mode: Option<Mode>,
    server: String,
    os: &'static str,
    close_to_tray: bool,
    /// A downloaded update's version, installed when NEXORA quits.
    update_ready: Option<String>,
}

#[tauri::command]
fn desktop_info(app: AppHandle, state: State<'_, AppState>) -> DesktopInfo {
    let c = lock(&state.config).clone();
    DesktopInfo {
        version: app.package_info().version.to_string(),
        mode: c.active,
        server: c.active_url().map(|u| u.as_str().trim_end_matches('/').to_string()).unwrap_or_default(),
        os: match std::env::consts::OS {
            "linux" => "Linux",
            "windows" => "Windows",
            "macos" => "macOS",
            other => other,
        },
        close_to_tray: c.close_to_tray,
        update_ready: lock(&state.update).as_ref().map(|(u, _)| u.version.clone()),
    }
}

fn clip(s: &str, max: usize) -> String {
    let t: String = s.chars().take(max).collect();
    if t.len() < s.len() {
        format!("{}…", t.trim_end())
    } else {
        t
    }
}

#[tauri::command]
fn desktop_notify(app: AppHandle, window: WebviewWindow, state: State<'_, AppState>, title: String, body: String) -> Result<(), String> {
    // Only while NEXORA isn't in front, and at most one a second.
    if window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false) {
        return Ok(());
    }
    {
        let mut last = lock(&state.last_notice);
        if last.is_some_and(|t| t.elapsed() < Duration::from_secs(1)) {
            return Ok(());
        }
        *last = Some(Instant::now());
    }
    app.notification().builder().title(clip(&title, 120)).body(clip(&body, 300)).show().map_err(|e| e.to_string())
}

#[tauri::command]
fn desktop_set_close_to_tray(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    let mut next = lock(&state.config).clone();
    next.close_to_tray = enabled;
    persist(&state, next)
}

#[tauri::command]
fn desktop_switch_server(window: WebviewWindow) -> Result<(), String> {
    window.navigate(connection_url(true)).map_err(|e| e.to_string())
}

/* ------------------------------------------------------------------ app ---- */

fn open_outside(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto" | "tel") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

fn check_for_update(app: AppHandle) {
    use tauri_plugin_updater::UpdaterExt;
    tauri::async_runtime::spawn(async move {
        let Ok(updater) = app.updater() else { return };
        let Ok(Some(update)) = updater.check().await else { return };
        // The plugin checks the download's signature against the public key built into the app.
        let Ok(bytes) = update.download(|_, _| {}, || {}).await else { return };
        let version = update.version.clone();
        *lock(&app.state::<AppState>().update) = Some((update, bytes));
        let _ = app
            .notification()
            .builder()
            .title("NEXORA update ready")
            .body(format!("Version {version} installs when you quit NEXORA."))
            .show();
    });
}

pub fn run() {
    let app = tauri::Builder::default()
        // First, so a second start just brings the open window to the front.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_main(app)))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(tauri_plugin_window_state::StateFlags::all() & !tauri_plugin_window_state::StateFlags::VISIBLE)
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            desktop_get_config,
            desktop_save_config,
            desktop_check_server,
            desktop_open_server,
            desktop_info,
            desktop_notify,
            desktop_set_close_to_tray,
            desktop_switch_server
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let path = app.path().app_config_dir()?.join("connection.json");
            let shared = Arc::new(Mutex::new(config::load(&path)));
            app.manage(AppState {
                path,
                config: shared.clone(),
                granted: Mutex::new(HashSet::new()),
                quitting: AtomicBool::new(false),
                last_notice: Mutex::new(None),
                update: Mutex::new(None),
            });

            // Only this app's pages and the chosen NEXORA open inside the window; any other link
            // opens in the normal browser.
            let nav_app = handle.clone();
            let nav_config = shared.clone();
            let popup_app = handle.clone();
            WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("desktop/".into()))
                .title("NEXORA")
                .inner_size(1280.0, 820.0)
                .min_inner_size(900.0, 600.0)
                .center()
                .on_navigation(move |url| {
                    if is_app_url(url) || url.scheme() == "about" {
                        return true;
                    }
                    let c = lock(&nav_config).clone();
                    if c.active_url().is_some_and(|s| same_origin(&s, url)) {
                        return true;
                    }
                    open_outside(&nav_app, url);
                    false
                })
                .on_new_window(move |url, _| {
                    open_outside(&popup_app, &url);
                    NewWindowResponse::Deny
                })
                .build()?;

            let open = MenuItem::with_id(app, "open", "Open NEXORA", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit NEXORA", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            let mut tray = TrayIconBuilder::with_id("nexora")
                .tooltip("NEXORA")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => show_main(app),
                    "quit" => {
                        app.state::<AppState>().quitting.store(true, Ordering::SeqCst);
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show_main(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            // Updates only in release builds that were given an update address and signing key.
            if app.config().plugins.0.contains_key("updater") {
                handle.plugin(tauri_plugin_updater::Builder::new().build())?;
                check_for_update(handle.clone());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                if lock(&state.config).close_to_tray && !state.quitting.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("NEXORA couldn’t start");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            if let Some((update, bytes)) = lock(&app.state::<AppState>().update).take() {
                let _ = update.install(bytes);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connection_screen_address_is_the_bundled_app() {
        let u = connection_url(true);
        assert!(is_app_url(&u));
        assert_eq!(u.path(), "/desktop/");
        assert_eq!(u.query(), Some("choose=1"));
    }

    #[test]
    fn only_the_chosen_server_counts_as_inside() {
        let server = Url::parse("https://nexora.example.com/").unwrap();
        assert!(same_origin(&server, &Url::parse("https://nexora.example.com/orders/").unwrap()));
        assert!(!same_origin(&server, &Url::parse("https://nexora.example.com.evil.test/").unwrap()));
        assert!(!same_origin(&server, &Url::parse("http://nexora.example.com/").unwrap()));
        assert!(!is_app_url(&Url::parse("https://tauri.localhost.evil.test/").unwrap()));
    }

    #[test]
    fn clips_notification_text() {
        assert_eq!(clip("short", 10), "short");
        assert_eq!(clip("a much longer text", 6), "a much…");
        assert_eq!(clip("ééééé", 3), "ééé…");
    }
}
