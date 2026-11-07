// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Mutex;

use lh_host::{ProcessEnv, Session, SessionKind};
use tauri::{Manager, RunEvent};

struct HostState {
    session: Mutex<Option<Session>>,
}

fn main() {
    let host = HostState {
        session: Mutex::new(None),
    };
    tauri::Builder::default()
        .manage(host)
        .setup(|app| {
            let env = ProcessEnv;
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

fn push_status<R: tauri::Runtime>(app: &tauri::App<R>, message: &str, log_tail: &str) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let payload = serde_json::json!({
        "message": message,
        "log": log_tail,
    })
    .to_string();
    let script = format!("window.setLhStatus({payload})");
    let _ = window.eval(&script);
}
