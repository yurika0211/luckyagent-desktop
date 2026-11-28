// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use lh_host::secret_store::{write_and_read_back, SecretStore, SessionSecret};
use lh_host::{try_lock_instance, InstanceLock, LaunchClaim, ProcessEnv, Session, SessionKind};
use luckyagent_desktop::remote_bridge;

mod native_browser;
use luckyagent_desktop::remote_bridge::BridgeSlot;
use serde::Deserialize;
use tauri::{Manager, RunEvent, WebviewWindow};

struct StatusText {
    message: String,
    log: String,
}

struct HostState {
    session: Mutex<Option<Session>>,
    status: Mutex<Option<StatusText>>,
    api_base: Mutex<Option<String>>,
    /// Set only after a secret-service write and a matching read-back.
    api_key: Mutex<Option<String>>,
    /// Live lock. Dropped on exit, including a crash of this process.
    instance: Mutex<Option<InstanceLock>>,
    /// Loopback socket that adds the auth header when the page targets a remote lh.
    bridge: BridgeSlot,
    /// The snapshot that opened `bridge`. A host change replaces it.
    bridge_snapshot: Mutex<Option<remote_bridge::ClientSnapshot>>,
    /// Stops the localStorage poll when the window closes.
    bridge_watch: Mutex<Option<Arc<AtomicBool>>>,
}

fn main() {
    let host = HostState {
        session: Mutex::new(None),
        status: Mutex::new(None),
        api_base: Mutex::new(None),
        api_key: Mutex::new(None),
        instance: Mutex::new(None),
        bridge: Mutex::new(None),
        bridge_snapshot: Mutex::new(None),
        bridge_watch: Mutex::new(None),
    };
    tauri::Builder::default()
        .manage(host)
        .invoke_handler(tauri::generate_handler![
            save_desktop_key,
            restart_desktop_lh,
            browser_native_show,
            browser_native_bounds,
            browser_native_hide,
            browser_native_nav
        ])
        .on_page_load(|webview, payload| {
            let Some(window) = webview.app_handle().get_webview_window(webview.label()) else {
                return;
            };
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                // The web bundle reads window.luckyDesktop on first paint.
                // Started runs before that script, so the bridge has to land
                // on Finished and the page has to read it again.
                inject_bridge(&window);
                inject_native_browser(&window);
                let _ = window.eval("window.dispatchEvent(new Event('lucky-desktop-ready'))");
                let win = window.clone();
                let _ = window.eval_with_callback(
                    REMOTE_SNAPSHOT_JS,
                    move |raw| open_remote_from_page(&win, &raw),
                );
                watch_remote_snapshot(&window);
                replay_status(&window);
            }
        })
        .setup(|app| {
            let env = ProcessEnv;
            let lock_path = lh_host::instance_lock_path(&env);
            match try_lock_instance(&lock_path) {
                Ok(lock) => {
                    if let Ok(mut slot) = app.state::<HostState>().instance.lock() {
                        *slot = Some(lock);
                    }
                }
                Err(LaunchClaim::AlreadyRunning) => {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.set_focus();
                    }
                    push_status(app, "已有窗口，这一次不创建第二套进程管理", "");
                    return Ok(());
                }
                Err(LaunchClaim::First) => {}
            }
            if let Ok(stored) = SessionSecret.read() {
                if let Ok(mut slot) = app.state::<HostState>().api_key.lock() {
                    *slot = stored;
                }
            }
            let path = lh_host::config_path(&env);
            let config = match lh_host::load_config(path.as_deref()) {
                Ok(config) => config,
                Err(err) => {
                    push_status(app, &format!("配置错误: {err}"), "");
                    return Ok(());
                }
            };
            match lh_host::start(&config, &env) {
                Ok(session) => {
                    let text = status_line(&session);
                    let base = format!("http://{}:{}", session.bind(), session.port());
                    if let Ok(mut slot) = app.state::<HostState>().api_base.lock() {
                        *slot = Some(base);
                    }
                    push_status(app, &text, "");
                    if let Ok(mut slot) = app.state::<HostState>().session.lock() {
                        *slot = Some(session);
                    }
                }
                Err(err) => {
                    push_status(app, &err.message, &err.log_tail);
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            if matches!(event, RunEvent::Exit) {
                if let Some(state) = app.try_state::<HostState>() {
                    if let Ok(slot) = state.bridge_watch.lock() {
                        if let Some(stop) = slot.as_ref() {
                            stop.store(true, Ordering::SeqCst);
                        }
                    }
                    if let Ok(mut slot) = state.session.lock() {
                        if let Some(session) = slot.as_mut() {
                            lh_host::stop(session);
                        }
                    }
                }
            }
        });
}

fn status_line(session: &Session) -> String {
    match session.kind() {
        SessionKind::Attach => format!(
            "已附着 {}（不是本窗口拉起的，退出时不会停它）",
            session.health_url()
        ),
        SessionKind::Spawn => format!("已拉起 {}", session.health_url()),
    }
}

fn store_status<R: tauri::Runtime>(app: &tauri::App<R>, message: &str, log_tail: &str) {
    if let Ok(mut slot) = app.state::<HostState>().status.lock() {
        *slot = Some(StatusText {
            message: message.to_string(),
            log: log_tail.to_string(),
        });
    }
}

fn push_status<R: tauri::Runtime>(app: &tauri::App<R>, message: &str, log_tail: &str) {
    store_status(app, message, log_tail);
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    eval_status(&window, message, log_tail);
}

fn replay_status<R: tauri::Runtime>(window: &WebviewWindow<R>) {
    let Some(state) = window.try_state::<HostState>() else {
        return;
    };
    let Ok(slot) = state.status.lock() else {
        return;
    };
    let Some(status) = slot.as_ref() else {
        return;
    };
    eval_status(window, &status.message, &status.log);
}

#[derive(Deserialize)]
struct RemoteTarget {
    base: String,
    #[serde(default)]
    api_key: String,
    #[serde(default, rename = "apiKey")]
    api_key_camel: String,
    #[serde(default = "default_bearer", rename = "useBearer")]
    use_bearer: bool,
    #[serde(default, rename = "wsUrl")]
    ws_url: String,
}

fn default_bearer() -> bool {
    true
}

const REMOTE_SNAPSHOT_JS: &str = "(function(){ return JSON.stringify({ base: localStorage.getItem('lh-gui-api-base') || '', apiKey: localStorage.getItem('lh-gui-api-key') || '', useBearer: localStorage.getItem('lh-gui-use-bearer') !== '0', wsUrl: localStorage.getItem('lh-gui-ws-url') || '' }); })()";

/// The page cannot call the shell. Re-read the same four fields until the window closes.
fn watch_remote_snapshot<R: tauri::Runtime>(window: &WebviewWindow<R>) {
    let Some(state) = window.try_state::<HostState>() else {
        return;
    };
    let stop = Arc::new(AtomicBool::new(false));
    if let Ok(mut slot) = state.bridge_watch.lock() {
        if let Some(previous) = slot.replace(Arc::clone(&stop)) {
            previous.store(true, Ordering::SeqCst);
        }
    }
    drop(state);
    let win = window.clone();
    thread::spawn(move || {
        while !stop.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(400));
            if stop.load(Ordering::SeqCst) {
                break;
            }
            let target = win.clone();
            let flag = Arc::clone(&stop);
            let _ = win.eval_with_callback(REMOTE_SNAPSHOT_JS, move |raw| {
                if !flag.load(Ordering::SeqCst) {
                    open_remote_from_page(&target, &raw);
                }
            });
        }
    });
}

impl RemoteTarget {
    fn snapshot(&self) -> remote_bridge::ClientSnapshot {
        remote_bridge::ClientSnapshot {
            api_base: self.base.clone(),
            api_key: if self.api_key.is_empty() {
                self.api_key_camel.clone()
            } else {
                self.api_key.clone()
            },
            use_bearer: self.use_bearer,
            ws_url: self.ws_url.clone(),
        }
    }
}

fn open_remote_from_page<R: tauri::Runtime>(window: &WebviewWindow<R>, raw: &str) {
    let text = raw.trim();
    let text = if text.starts_with('"') {
        serde_json::from_str::<String>(text).unwrap_or_else(|_| text.to_string())
    } else {
        text.to_string()
    };
    let Ok(value) = serde_json::from_str::<RemoteTarget>(&text) else {
        return;
    };
    let next = value.snapshot();
    if !remote_bridge::needs_bridge(&next.api_base) {
        return;
    }
    let Some(state) = window.try_state::<HostState>() else {
        return;
    };
    let previous = state
        .bridge_snapshot
        .lock()
        .ok()
        .and_then(|slot| slot.clone())
        .unwrap_or_else(|| next.clone());
    let opened_snapshot = remote_bridge::snapshot_for_host(&previous, &next);
    if snapshots_match(&previous, &opened_snapshot) && state.bridge.lock().ok().and_then(|slot| slot.as_ref().map(|_| ())).is_some() {
        return;
    }
    let Ok(opened) = remote_bridge::start(opened_snapshot.clone()) else {
        return;
    };
    if let Ok(mut remembered) = state.bridge_snapshot.lock() {
        *remembered = Some(opened_snapshot);
    }
    if let Ok(mut slot) = state.bridge.lock() {
        *slot = Some(opened);
    };
}

fn snapshots_match(left: &remote_bridge::ClientSnapshot, right: &remote_bridge::ClientSnapshot) -> bool {
    left.api_base == right.api_base
        && left.api_key == right.api_key
        && left.use_bearer == right.use_bearer
        && left.ws_url == right.ws_url
}

/// Page asks the shell to store a key. The secret is not written to the log.
/// `null` means the write or the read-back failed and the web copy must stay.
#[tauri::command]
fn save_desktop_key(app: tauri::AppHandle, secret: String) -> Option<String> {
    let trimmed = secret.trim();
    if trimmed.is_empty() || trimmed.chars().any(|ch| ch.is_control()) {
        return None;
    }
    let read_back = write_and_read_back(&SessionSecret, trimmed).ok()?;
    let state = app.state::<HostState>();
    if let Ok(mut slot) = state.api_key.lock() {
        *slot = Some(read_back.clone());
    }
    if let Some(window) = app.get_webview_window("main") {
        // Empty string is the "a key exists" marker. The bytes stay in the shell.
        let _ = window.eval("if (window.luckyDesktop) window.luckyDesktop.apiKey = '';");
    }
    Some(read_back)
}

/// Restarts only the child this window spawned. An attached lh returns false.
/// A failed replacement leaves the original session in place.
#[tauri::command]
fn restart_desktop_lh(state: tauri::State<'_, HostState>) -> bool {
    let Ok(mut slot) = state.session.lock() else {
        return false;
    };
    let Some(session) = slot.as_mut() else {
        return false;
    };
    lh_host::replace_owned(session).is_ok()
}

/// Runs `work` on the GTK main thread and waits for its result. Inline when
/// already there (Tauri handles that case directly), so this cannot deadlock.
fn on_main<R: tauri::Runtime, T: Send + 'static>(
    window: &WebviewWindow<R>,
    work: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(work());
        })
        .ok()?;
    rx.recv().ok()
}

/// Shows the native browser view over the pane body. `url` = None keeps the page.
#[tauri::command]
fn browser_native_show(
    window: WebviewWindow,
    url: Option<String>,
    bounds: native_browser::Bounds,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("not allowed".into());
    }
    let data_dir = window
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("browser");
    let win = window.clone();
    on_main(&window, move || native_browser::show(&win, data_dir, url, bounds))
        .unwrap_or_else(|| Err("main thread unavailable".into()))
}

#[tauri::command]
fn browser_native_bounds(window: WebviewWindow, bounds: native_browser::Bounds) {
    let _ = window.run_on_main_thread(move || native_browser::set_bounds(bounds));
}

#[tauri::command]
fn browser_native_hide(window: WebviewWindow) {
    let _ = window.run_on_main_thread(native_browser::hide);
}

#[tauri::command]
fn browser_native_nav(window: WebviewWindow, action: String) {
    let win = window.clone();
    let _ = window.run_on_main_thread(move || native_browser::navigate(&win, &action));
}

/// window.luckyNativeBrowser, present only where the shell can draw the view.
fn inject_native_browser<R: tauri::Runtime>(window: &WebviewWindow<R>) {
    if !native_browser::SUPPORTED {
        return;
    }
    let _ = window.eval(NATIVE_BROWSER_JS);
}

const NATIVE_BROWSER_JS: &str = "(function () {
  var t = window.__TAURI__;
  if (!t || !t.core || !t.core.invoke) return;
  var call = function (cmd, args) { return t.core.invoke(cmd, args || {}); };
  window.luckyNativeBrowser = {
    show: function (url, bounds) { return call('browser_native_show', { url: url || null, bounds: bounds }); },
    setBounds: function (bounds) { return call('browser_native_bounds', { bounds: bounds }); },
    hide: function () { return call('browser_native_hide'); },
    nav: function (action) { return call('browser_native_nav', { action: action }); }
  };
  window.dispatchEvent(new Event('lucky-native-browser-ready'));
})();";

fn inject_bridge<R: tauri::Runtime>(window: &WebviewWindow<R>) {
    let Some(state) = window.try_state::<HostState>() else {
        return;
    };
    let Ok(base_slot) = state.api_base.lock() else {
        return;
    };
    let Some(base) = base_slot.clone() else {
        return;
    };
    drop(base_slot);
    // The page only learns that a key exists. The bytes stay in the shell.
    let key_present = state
        .api_key
        .lock()
        .ok()
        .and_then(|slot| slot.clone())
        .map(|value| !value.is_empty())
        .unwrap_or(false);
    let key_json = if key_present { "\"\"" } else { "null" };
    let restart_right = state
        .session
        .lock()
        .ok()
        .and_then(|slot| slot.as_ref().map(lh_host::restart_owned))
        .map(|owned| if owned { "owned" } else { "attached" })
        .unwrap_or("none");
    let base_json = serde_json::to_string(&base).unwrap_or_else(|_| "\"http://127.0.0.1:9090\"".to_string());
    // saveKey returns the read-back or null. The key is an argument, not a log line.
    // restartOwned is false when this window did not start lh.
    let script = format!(
        "window.luckyDesktop = {{ platform: 'tauri', apiBase: {base_json}, apiKey: {key_json}, isElectron: false, restartRight: '{restart_right}', saveKey: function(secret) {{ var tauri = window.__TAURI__; if (!tauri || !tauri.core || !tauri.core.invoke) return Promise.resolve(null); return tauri.core.invoke('save_desktop_key', {{ secret: secret }}).then(function(value) {{ return value == null ? null : String(value); }}).catch(function() {{ return null; }}); }}, restartOwned: function() {{ var tauri = window.__TAURI__; if (!tauri || !tauri.core || !tauri.core.invoke) return Promise.resolve(false); return tauri.core.invoke('restart_desktop_lh').then(function(value) {{ return value === true; }}).catch(function() {{ return false; }}); }} }};"
    );
    let _ = window.eval(script);
}

fn eval_status<R: tauri::Runtime>(window: &WebviewWindow<R>, message: &str, log_tail: &str) {
    let payload = serde_json::json!({
        "message": message,
        "log": log_tail,
    })
    .to_string();
    // setLhStatus lives at the bottom of the placeholder. A Finished page load
    // replays this if the first eval ran before that script.
    let script = format!(
        "if (window.setLhStatus) window.setLhStatus({payload})"
    );
    let _ = window.eval(script);
}
