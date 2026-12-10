// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use lh_host::collector::{Collector, GrantClient};
use lh_host::secret_store::{write_and_read_back, SecretStore, SessionSecret};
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
    /// Loopback socket that adds the auth header when the page targets a remote lh.
    bridge: BridgeSlot,
    /// The snapshot that opened `bridge`. A host change replaces it.
    bridge_snapshot: Mutex<Option<remote_bridge::ClientSnapshot>>,
    /// Stops the localStorage poll when the window closes.
    bridge_watch: Mutex<Option<Arc<AtomicBool>>>,
    /// Own-window focus. Other apps and their titles stay unavailable.
    focus: Collector,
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
        focus: Collector::from_env(),
    };
    tauri::Builder::default()
        .manage(host)
        .invoke_handler(tauri::generate_handler![
            save_desktop_key,
            restart_desktop_lh,
            get_collection_status,
            authorize_own_window_focus,
            pause_own_window_focus,
            resume_own_window_focus,
            revoke_own_window_focus,
            authorize_behavior_source,
            pause_behavior_source,
            resume_behavior_source,
            revoke_behavior_source
        ])
        .on_page_load(|webview, payload| {
            let Some(window) = webview.app_handle().get_webview_window(webview.label()) else {
                return;
            };
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                if std::env::var("LUCKYAGENT_BEHAVIOR_E2E").ok().as_deref() == Some("1") {
                    eprintln!("behavior-e2e page-loaded=1");
                }
                // The web bundle reads window.luckyDesktop on first paint.
                // Started runs before that script, so the bridge has to land
                // on Finished and the page has to read it again.
                inject_bridge(&window);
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
            let has_behavior_token_env = std::env::var("LUCKYAGENT_BEHAVIOR_TOKEN")
                .ok()
                .map(|value| !value.trim().is_empty())
                .unwrap_or(false);
            if !has_behavior_token_env {
                if let Ok(stored) = SessionSecret.read() {
                    if let Ok(mut slot) = app.state::<HostState>().api_key.lock() {
                        *slot = stored;
                    }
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
            if std::env::var("LUCKYAGENT_BEHAVIOR_E2E").ok().as_deref() == Some("1") {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let click = window.clone();
                    thread::spawn(move || {
                        // The window regression writes one button label. The
                        // page runs that button's onClick. A direct grant POST
                        // is not this path.
                        let path = "/tmp/behavior-e2e-click";
                        loop {
                            thread::sleep(Duration::from_millis(200));
                            let Ok(label) = std::fs::read_to_string(path) else {
                                continue;
                            };
                            let label = label.trim();
                            if label.is_empty() {
                                continue;
                            }
                            let _ = std::fs::write(path, "");
                            inject_bridge(&click);
                            let _ = click.eval("window.dispatchEvent(new Event('lucky-desktop-ready'))");
                            let quoted = serde_json::to_string(label).unwrap_or_else(|_| "\"\"".to_string());
                            let diag = click.clone();
                            let diag_label = label.to_string();
                            let _ = diag.eval_with_callback(
                                "(function(){ return JSON.stringify({ ready: document.readyState, hasBridge: !!(window.luckyDesktop && window.luckyDesktop.authorizeOwnFocus), hasChip: !!document.querySelector('button.status-chip'), buttons: document.querySelectorAll('button').length }); })()",
                                move |raw| eprintln!("behavior-e2e click-diag label={diag_label} state={raw}"),
                            );
                            let script = format!(
                                "(function(){{var want={quoted};function find(){{var nodes=document.querySelectorAll('button');for(var i=0;i<nodes.length;i++){{if((nodes[i].textContent||'').trim()===want)return nodes[i];}}return null;}}var tries=0;function attempt(){{var found=find();if(found&&!found.disabled){{found.click();return;}}if(tries===0&&!document.querySelector('.connection-popover')){{var chip=document.querySelector('button.status-chip');if(chip)chip.click();}}tries++;if(tries<40)setTimeout(attempt,100);}}attempt();}})()"
                            );
                            let _ = click.eval(script);
                        }
                    });
                }
                // Replay the last focus with the same event_id. WebKitGTK's
                // JavaScriptCore installs its own SIGUSR1 handler on Linux, so
                // support both a trigger file (/tmp/behavior-e2e-replay) and
                // SIGUSR1.
                let state = app.state::<HostState>();
                let collector = state.focus.clone();
                let base = state.api_base.lock().ok().and_then(|slot| slot.clone());
                let token = state.api_key.lock().ok().and_then(|slot| slot.clone());
                let replay_collector = collector.clone();
                let replay_base = base.clone();
                let replay_token = token.clone();
                thread::spawn(move || {
                    let path = "/tmp/behavior-e2e-replay";
                    loop {
                        thread::sleep(Duration::from_millis(200));
                        let Ok(cmd) = std::fs::read_to_string(path) else {
                            continue;
                        };
                        if cmd.trim().is_empty() {
                            continue;
                        }
                        let _ = std::fs::write(path, "");
                        let Some(event) = replay_collector.last_noted_focus() else {
                            eprintln!("behavior-e2e replay=none");
                            continue;
                        };
                        let client = RuntimeGrant::from_session(replay_base.clone(), replay_token.clone());
                        match client.submit_focus(&event) {
                            Ok(()) => eprintln!("behavior-e2e replay={}", event.event_id),
                            Err(err) => eprintln!("behavior-e2e replay-error={err}"),
                        }
                    }
                });
                thread::spawn(move || {
                    let mut signals = signal_hook::iterator::Signals::new([signal_hook::consts::SIGUSR1])
                        .expect("sigusr1");
                    for _ in signals.forever() {
                        let Some(event) = collector.last_noted_focus() else {
                            eprintln!("behavior-e2e replay=none");
                            continue;
                        };
                        let client = RuntimeGrant::from_session(base.clone(), token.clone());
                        match client.submit_focus(&event) {
                            Ok(()) => eprintln!("behavior-e2e replay={}", event.event_id),
                            Err(err) => eprintln!("behavior-e2e replay-error={err}"),
                        }
                    }
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            if let RunEvent::WindowEvent { label, event, .. } = &event {
                if label == "main" {
                    if let tauri::WindowEvent::Focused(focused) = event {
                        if std::env::var("LUCKYAGENT_BEHAVIOR_E2E").ok().as_deref() == Some("1") {
                            eprintln!("behavior-e2e focused={focused}");
                        }
                        if let Some(state) = app.try_state::<HostState>() {
                            let collector = state.focus.clone();
                            let label = label.clone();
                            let focused = *focused;
                            let base = state
                                .api_base
                                .lock()
                                .ok()
                                .and_then(|slot| slot.clone());
                            let token = state
                                .api_key
                                .lock()
                                .ok()
                                .and_then(|slot| slot.clone());
                            thread::spawn(move || {
                                let client = RuntimeGrant::from_session(base, token);
                                let _ = lh_host::collector::on_main_window_focus_with_client(
                                    &collector,
                                    &client,
                                    &label,
                                    focused,
                                );
                            });
                        }
                    }
                }
            }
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

/// RuntimeGrant posts to the behavior ingress. The generation in each
/// response is the only grant the desktop may cache. A body without a
/// positive generation is a refusal.
struct RuntimeGrant {
    base: String,
    token: String,
}

impl RuntimeGrant {
    /// The behavior ingress defaults to the runtime listen address. It is a
    /// different port from the lh HTTP API, so the session base is not used.
    /// The bearer is the desktop secret saved from the connection popover.
    /// An acceptance run may still name either value through the environment.
    fn from_session(_base: Option<String>, token: Option<String>) -> Self {
        let base = std::env::var("LUCKYAGENT_BEHAVIOR_URL")
            .ok()
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "http://127.0.0.1:8766".to_string());
        let token = std::env::var("LUCKYAGENT_BEHAVIOR_TOKEN")
            .ok()
            .filter(|value| !value.is_empty())
            .or(token)
            .unwrap_or_default();
        Self {
            base: base.trim_end_matches('/').to_string(),
            token,
        }
    }

    fn post_json(&self, path: &str, body: &str) -> Result<String, String> {
        let url = format!("{}{}", self.base, path);
        let rest = url
            .strip_prefix("http://")
            .ok_or_else(|| "behavior url must be http".to_string())?;
        let (host, route) = rest
            .split_once('/')
            .map(|(host, route)| (host, format!("/{route}")))
            .unwrap_or((rest, "/".to_string()));
        let mut stream = TcpStream::connect(host).map_err(|err| err.to_string())?;
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .map_err(|err| err.to_string())?;
        stream
            .set_write_timeout(Some(Duration::from_secs(3)))
            .map_err(|err| err.to_string())?;
        let token = &self.token;
        let request = format!(
            "POST {route} HTTP/1.1\r\nHost: {host}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        stream
            .write_all(request.as_bytes())
            .map_err(|err| err.to_string())?;
        let mut response = String::new();
        stream
            .read_to_string(&mut response)
            .map_err(|err| err.to_string())?;
        parse_http_json_response(&response)
    }
}

fn parse_http_json_response(response: &str) -> Result<String, String> {
    let (head, body) = response
        .split_once("\r\n\r\n")
        .ok_or_else(|| "invalid http response from behavior ingress".to_string())?;
    let status_line = head.lines().next().unwrap_or("").trim();
    let code: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|part| part.parse().ok())
        .ok_or_else(|| format!("malformed http status line: {status_line}"))?;
    if !(200..300).contains(&code) {
        let detail = body.trim();
        if detail.is_empty() {
            return Err(format!("behavior ingress returned HTTP {code}"));
        }
        return Err(format!("behavior ingress returned HTTP {code}: {detail}"));
    }
    Ok(body.to_string())
}

fn parse_json_payload(payload: &str) -> Result<serde_json::Value, String> {
    serde_json::from_str::<serde_json::Value>(payload.trim())
        .map_err(|err| format!("invalid json from behavior ingress: {err}"))
}

fn json_reason(value: &serde_json::Value, fallback: &str) -> String {
    value
        .get("reason")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback)
        .to_string()
}

impl RuntimeGrant {
    fn parse_source(source: &str) -> Result<lh_host::collector::SourceKind, String> {
        match source.trim() {
            "own_focus" => Ok(lh_host::collector::SourceKind::OwnFocus),
            "foreground_app" => Ok(lh_host::collector::SourceKind::ForegroundApp),
            "window_title" => Ok(lh_host::collector::SourceKind::WindowTitle),
            other => Err(format!("unsupported behavior source: {}", other)),
        }
    }

    fn grant_action(&self, source: &str, action_fields: &str, expected_flag: &str, err_msg: &str) -> Result<u64, String> {
        let body = format!(r#"{{"source":{},"device_id":"desktop",{}}}"#, json_string(source), action_fields);
        let payload = self.post_json("/behavior/grant", &body)?;
        let value = parse_json_payload(&payload)?;
        let generation = value.get("generation").and_then(|v| v.as_u64()).unwrap_or(0);
        let flag = value.get(expected_flag).and_then(|v| v.as_bool()).unwrap_or(false);
        if !flag || generation == 0 {
            return Err(json_reason(&value, err_msg));
        }
        Ok(generation)
    }

    fn current_source(&self, source: &str) -> Result<(u64, bool, bool), String> {
        let body = format!(r#"{{"source":{},"device_id":"desktop"}}"#, json_string(source));
        let payload = self.post_json("/behavior/grant/status", &body)?;
        let value = parse_json_payload(&payload)?;
        let generation = value.get("generation").and_then(|v| v.as_u64()).unwrap_or(0);
        let authorized = value.get("authorized").and_then(|v| v.as_bool()).unwrap_or(false);
        let paused = value.get("paused").and_then(|v| v.as_bool()).unwrap_or(false);
        Ok((generation, authorized && generation > 0 && !paused, paused && generation > 0))
    }
}

impl lh_host::collector::GrantClient for RuntimeGrant {
    fn authorize_own_focus(&self) -> Result<u64, String> {
        self.grant_action("own_focus", r#""confirm":true"#, "authorized", "runtime refused the focus grant")
    }

    fn pause_own_focus(&self) -> Result<u64, String> {
        self.grant_action("own_focus", r#""pause":true"#, "paused", "runtime refused the pause")
    }

    fn resume_own_focus(&self) -> Result<u64, String> {
        self.grant_action("own_focus", r#""resume":true"#, "authorized", "runtime refused the resume")
    }

    fn revoke_own_focus(&self) -> Result<u64, String> {
        self.grant_action("own_focus", r#""confirm":true,"revoke":true"#, "revoked", "runtime refused the revoke")
    }

    fn current_own_focus(&self) -> Result<(u64, bool, bool), String> {
        self.current_source("own_focus")
    }

    fn submit_focus(&self, event: &lh_host::collector::FocusEvent) -> Result<(), String> {
        if event.grant_generation == 0 || event.event_id.is_empty() {
            return Err("grant_generation is required".to_string());
        }
        let body = format!(
            "{{\"event_id\":{},\"device_id\":\"desktop\",\"source\":\"own_focus\",\"app_id\":{},\"summary\":{},\"grant_generation\":{}}}",
            json_string(&event.event_id),
            json_string(&event.app_id),
            json_string(&event.summary),
            event.grant_generation
        );
        let payload = self.post_json("/behavior/events", &body)?;
        // Inserted and a legitimate duplicate are the only acknowledgements.
        // A filter drop and an authorization refusal both carry inserted:false
        // and must stay queued.
        let value = parse_json_payload(&payload)?;
        if value
            .get("inserted")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
        {
            return Ok(());
        }
        if value
            .get("duplicate")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
        {
            return Ok(());
        }
        Err(payload)
    }
}

/// Synchronizes `own_focus` from the runtime (falling back to local state if
/// unreachable) and returns the structured Linux collection status report.
#[tauri::command]
fn get_collection_status(
    state: tauri::State<'_, HostState>,
) -> lh_host::collector::PlatformReport {
    let client = session_grant(&state);
    for kind in [
        lh_host::collector::SourceKind::OwnFocus,
        lh_host::collector::SourceKind::ForegroundApp,
        lh_host::collector::SourceKind::WindowTitle,
    ] {
        if let Ok((generation, authorized, paused)) = client.current_source(kind.as_str()) {
            state.focus.apply_runtime_grant(kind, generation, authorized, paused);
        }
    }
    state.focus.report()
}

/// Explicit user action from the connection popover. Focus events only read
/// the stored grant; this command is what creates it.
#[tauri::command]
fn authorize_own_window_focus(state: tauri::State<'_, HostState>) -> Result<u64, String> {
    if std::env::var("LUCKYAGENT_BEHAVIOR_E2E").ok().as_deref() == Some("1") {
        eprintln!("behavior-e2e authorize=clicked");
    }
    let client = session_grant(&state);
    let generation = client.authorize_own_focus()?;
    state.focus.apply_runtime_grant(
        lh_host::collector::SourceKind::OwnFocus,
        generation,
        true,
        false,
    );
    Ok(generation)
}

/// Explicit user pause. Keeps the current generation while suppressing writes.
#[tauri::command]
fn pause_own_window_focus(state: tauri::State<'_, HostState>) -> Result<u64, String> {
    if std::env::var("LUCKYAGENT_BEHAVIOR_E2E").ok().as_deref() == Some("1") {
        eprintln!("behavior-e2e pause=clicked");
    }
    let client = session_grant(&state);
    let generation = client.pause_own_focus()?;
    state.focus.apply_runtime_grant(
        lh_host::collector::SourceKind::OwnFocus,
        generation,
        false,
        true,
    );
    Ok(generation)
}

/// Explicit user resume. Re-enables writes under the same generation.
#[tauri::command]
fn resume_own_window_focus(state: tauri::State<'_, HostState>) -> Result<u64, String> {
    if std::env::var("LUCKYAGENT_BEHAVIOR_E2E").ok().as_deref() == Some("1") {
        eprintln!("behavior-e2e resume=clicked");
    }
    let client = session_grant(&state);
    let generation = client.resume_own_focus()?;
    state.focus.apply_runtime_grant(
        lh_host::collector::SourceKind::OwnFocus,
        generation,
        true,
        false,
    );
    Ok(generation)
}

/// Explicit user revoke. A later focus reads the stored row and records nothing.
#[tauri::command]
fn revoke_own_window_focus(state: tauri::State<'_, HostState>) -> Result<u64, String> {
    if std::env::var("LUCKYAGENT_BEHAVIOR_E2E").ok().as_deref() == Some("1") {
        eprintln!("behavior-e2e revoke=clicked");
    }
    let client = session_grant(&state);
    let generation = client.revoke_own_focus()?;
    state.focus.apply_runtime_grant(
        lh_host::collector::SourceKind::OwnFocus,
        generation,
        false,
        false,
    );
    Ok(generation)
}

#[tauri::command]
fn authorize_behavior_source(source: String, state: tauri::State<'_, HostState>) -> Result<u64, String> {
    let kind = RuntimeGrant::parse_source(&source)?;
    let client = session_grant(&state);
    let generation = client.grant_action(kind.as_str(), r#""confirm":true"#, "authorized", "runtime refused grant")?;
    state.focus.apply_runtime_grant(kind, generation, true, false);
    Ok(generation)
}

#[tauri::command]
fn pause_behavior_source(source: String, state: tauri::State<'_, HostState>) -> Result<u64, String> {
    let kind = RuntimeGrant::parse_source(&source)?;
    let client = session_grant(&state);
    let generation = client.grant_action(kind.as_str(), r#""pause":true"#, "paused", "runtime refused pause")?;
    state.focus.apply_runtime_grant(kind, generation, false, true);
    Ok(generation)
}

#[tauri::command]
fn resume_behavior_source(source: String, state: tauri::State<'_, HostState>) -> Result<u64, String> {
    let kind = RuntimeGrant::parse_source(&source)?;
    let client = session_grant(&state);
    let generation = client.grant_action(kind.as_str(), r#""resume":true"#, "authorized", "runtime refused resume")?;
    state.focus.apply_runtime_grant(kind, generation, true, false);
    Ok(generation)
}

#[tauri::command]
fn revoke_behavior_source(source: String, state: tauri::State<'_, HostState>) -> Result<u64, String> {
    let kind = RuntimeGrant::parse_source(&source)?;
    let client = session_grant(&state);
    let generation = client.grant_action(kind.as_str(), r#""confirm":true,"revoke":true"#, "revoked", "runtime refused revoke")?;
    state.focus.apply_runtime_grant(kind, generation, false, false);
    Ok(generation)
}

fn session_grant(state: &HostState) -> RuntimeGrant {
    let base = state
        .api_base
        .lock()
        .ok()
        .and_then(|slot| slot.clone());
    let token = state
        .api_key
        .lock()
        .ok()
        .and_then(|slot| slot.clone());
    RuntimeGrant::from_session(base, token)
}

fn json_string(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string())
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

fn inject_bridge<R: tauri::Runtime>(window: &WebviewWindow<R>) {
    let Some(state) = window.try_state::<HostState>() else {
        return;
    };
    let Ok(base_slot) = state.api_base.lock() else {
        return;
    };
    let base = base_slot
        .clone()
        .unwrap_or_else(|| "http://127.0.0.1:9090".to_string());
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
        "window.luckyDesktop = {{ platform: 'tauri', apiBase: {base_json}, apiKey: {key_json}, isElectron: false, restartRight: '{restart_right}', saveKey: function(secret) {{ var tauri = window.__TAURI__; if (!tauri || !tauri.core || !tauri.core.invoke) return Promise.resolve(null); return tauri.core.invoke('save_desktop_key', {{ secret: secret }}).then(function(value) {{ return value == null ? null : String(value); }}).catch(function() {{ return null; }}); }}, restartOwned: function() {{ var tauri = window.__TAURI__; if (!tauri || !tauri.core || !tauri.core.invoke) return Promise.resolve(false); return tauri.core.invoke('restart_desktop_lh').then(function(value) {{ return value === true; }}).catch(function() {{ return false; }}); }}, getCollectionStatus: function() {{ var tauri = window.__TAURI__; if (!tauri || !tauri.core || !tauri.core.invoke) return Promise.reject(new Error('desktop shell missing')); return tauri.core.invoke('get_collection_status'); }}, authorizeOwnFocus: function() {{ var tauri = window.__TAURI__; if (!tauri || !tauri.core || !tauri.core.invoke) return Promise.reject(new Error('desktop shell missing')); return tauri.core.invoke('authorize_own_window_focus'); }}, pauseOwnFocus: function() {{ var tauri = window.__TAURI__; if (!tauri || !tauri.core || !tauri.core.invoke) return Promise.reject(new Error('desktop shell missing')); return tauri.core.invoke('pause_own_window_focus'); }}, resumeOwnFocus: function() {{ var tauri = window.__TAURI__; if (!tauri || !tauri.core || !tauri.core.invoke) return Promise.reject(new Error('desktop shell missing')); return tauri.core.invoke('resume_own_window_focus'); }}, revokeOwnFocus: function() {{ var tauri = window.__TAURI__; if (!tauri || !tauri.core || !tauri.core.invoke) return Promise.reject(new Error('desktop shell missing')); return tauri.core.invoke('revoke_own_window_focus'); }} }};"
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
