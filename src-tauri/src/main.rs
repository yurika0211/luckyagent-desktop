// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Mutex;

use lh_host::secret_store::{SecretStore, SessionSecret};
use lh_host::{try_lock_instance, InstanceLock, LaunchClaim, ProcessEnv, Session, SessionKind};
use luckyagent_desktop::remote_bridge;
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
    /// Loopback socket that adds X-API-Key when the page targets a remote lh.
    bridge: BridgeSlot,
}

fn main() {
    let host = HostState {
        session: Mutex::new(None),
        status: Mutex::new(None),
        api_base: Mutex::new(None),
        api_key: Mutex::new(None),
        instance: Mutex::new(None),
        bridge: Mutex::new(None),
    };
    tauri::Builder::default()
        .manage(host)
        .on_page_load(|webview, payload| {
            let Some(window) = webview.app_handle().get_webview_window(webview.label()) else {
                return;
            };
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                // The web bundle reads window.luckyDesktop on first paint.
                // Started runs before that script, so the bridge has to land
                // on Finished and the page has to read it again.
                inject_bridge(&window);
                let _ = window.eval("window.dispatchEvent(new Event('lucky-desktop-ready'))");
                let win = window.clone();
                let _ = window.eval_with_callback(
                    "(function(){ return JSON.stringify({ base: localStorage.getItem('lh-gui-api-base') || '', apiKey: localStorage.getItem('lh-gui-api-key') || '' }); })()",
                    move |raw| open_remote_from_page(&win, &raw),
                );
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
}

impl RemoteTarget {
    fn api_key_field(&self) -> &str {
        if !self.api_key.is_empty() {
            &self.api_key
        } else {
            &self.api_key_camel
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
    if !remote_bridge::needs_bridge(&value.base) || value.api_key_field().is_empty() {
        return;
    }
    let Ok(opened) = remote_bridge::start(&value.base, value.api_key_field()) else {
        return;
    };
    let Some(state) = window.try_state::<HostState>() else {
        return;
    };
    if let Ok(mut slot) = state.bridge.lock() {
        *slot = Some(opened);
    };
}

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
    let key = state.api_key.lock().ok().and_then(|slot| slot.clone());
    let key_json = match &key {
        Some(value) => serde_json::to_string(value).unwrap_or_else(|_| "null".to_string()),
        None => "null".to_string(),
    };
    let script = format!(
        "window.luckyDesktop = {{ platform: 'tauri', apiBase: {}, apiKey: {key_json}, isElectron: false }};",
        serde_json::to_string(&base).unwrap_or_else(|_| "\"http://127.0.0.1:9090\"".to_string())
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
