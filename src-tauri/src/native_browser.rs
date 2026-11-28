//! Native browser view for the right-hand browser pane.
//!
//! The web GUI's iframe cannot show sites that forbid framing, which is most
//! of them. On the desktop shell the pane asks for a real WebKit view
//! instead, laid over the pane's body rectangle.
//!
//! Linux: Tauri packs a child webview into the window's GtkBox next to the
//! main one, so its bounds are ignored. Here the main webview is moved into a
//! GtkOverlay once, and a plain WebKitWebView (not a Tauri webview: it has no
//! IPC and no injected scripts) is added as an overlay child positioned by
//! margins. Other platforms report "unsupported" and the page keeps the iframe.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct PageState {
    pub url: String,
    pub title: String,
    pub loading: bool,
    pub can_back: bool,
    pub can_forward: bool,
}

/// JS run in the main page whenever the native view's page changes.
pub fn state_event_js(state: &PageState) -> String {
    let detail = serde_json::to_string(state).unwrap_or_else(|_| "{}".into());
    format!("window.dispatchEvent(new CustomEvent('lucky-browser-state', {{ detail: {detail} }}))")
}

/// Only web pages; never file:, javascript:, tauri: or a custom scheme.
pub fn allowed_url(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://") || lower == "about:blank"
}

/// Clamp to sane non-negative integer bounds; GTK wants whole logical pixels.
pub fn clamp_bounds(b: Bounds) -> (i32, i32, i32, i32) {
    let fix = |v: f64| {
        if v.is_finite() {
            v.round().clamp(0.0, 100_000.0) as i32
        } else {
            0
        }
    };
    (
        fix(b.x),
        fix(b.y),
        fix(b.width).max(1),
        fix(b.height).max(1),
    )
}

#[cfg(target_os = "linux")]
mod imp {
    use super::{allowed_url, clamp_bounds, state_event_js, Bounds, PageState};
    use std::cell::RefCell;
    use std::path::PathBuf;

    use gtk::prelude::*;
    use tauri::{Runtime, WebviewWindow};
    use webkit2gtk::{
        LoadEvent, URIRequestExt, WebContext, WebViewExt, WebsiteDataManager,
    };

    struct Native {
        view: webkit2gtk::WebView,
    }

    thread_local! {
        static NATIVE: RefCell<Option<Native>> = const { RefCell::new(None) };
    }

    fn page_state(view: &webkit2gtk::WebView) -> PageState {
        PageState {
            url: view.uri().map(|u| u.to_string()).unwrap_or_default(),
            title: view.title().map(|t| t.to_string()).unwrap_or_default(),
            loading: view.is_loading(),
            can_back: view.can_go_back(),
            can_forward: view.can_go_forward(),
        }
    }

    fn report<R: Runtime>(window: &WebviewWindow<R>, view: &webkit2gtk::WebView) {
        let _ = window.eval(&state_event_js(&page_state(view)));
    }

    fn place(view: &webkit2gtk::WebView, bounds: Bounds) {
        let (x, y, w, h) = clamp_bounds(bounds);
        view.set_margin_start(x);
        view.set_margin_top(y);
        view.set_size_request(w, h);
    }

    /// Moves the main webview into a GtkOverlay (once) and adds the browser view on top.
    fn create<R: Runtime>(
        window: &WebviewWindow<R>,
        data_dir: PathBuf,
    ) -> Result<webkit2gtk::WebView, String> {
        let vbox = window.default_vbox().map_err(|e| e.to_string())?;
        let children = vbox.children();
        let main = children.first().cloned().ok_or("window has no webview")?;
        let overlay = match main.clone().downcast::<gtk::Overlay>() {
            Ok(existing) => existing,
            Err(main) => {
                let overlay = gtk::Overlay::new();
                vbox.remove(&main);
                overlay.add(&main);
                vbox.pack_start(&overlay, true, true, 0);
                overlay.show();
                main.show();
                overlay
            }
        };

        let data = data_dir.join("data").to_string_lossy().into_owned();
        let cache = data_dir.join("cache").to_string_lossy().into_owned();
        let manager = WebsiteDataManager::builder()
            .base_data_directory(data)
            .base_cache_directory(cache)
            .build();
        let context = WebContext::with_website_data_manager(&manager);
        let view = webkit2gtk::WebView::with_context(&context);
        view.set_halign(gtk::Align::Start);
        view.set_valign(gtk::Align::Start);

        // target=_blank and window.open load in the same view.
        view.connect_create(|view, action| {
            if let Some(uri) = action.clone().request().and_then(|r| r.uri()) {
                if allowed_url(&uri) {
                    view.load_uri(&uri);
                }
            }
            None
        });
        let win = window.clone();
        view.connect_load_changed(move |view, event| {
            if matches!(
                event,
                LoadEvent::Started | LoadEvent::Committed | LoadEvent::Finished
            ) {
                report(&win, view);
            }
        });
        let win = window.clone();
        view.connect_uri_notify(move |view| report(&win, view));
        let win = window.clone();
        view.connect_title_notify(move |view| report(&win, view));

        overlay.add_overlay(&view);
        Ok(view)
    }

    pub fn show<R: Runtime>(
        window: &WebviewWindow<R>,
        data_dir: PathBuf,
        url: Option<String>,
        bounds: Bounds,
    ) -> Result<(), String> {
        if let Some(url) = url.as_deref() {
            if !allowed_url(url) {
                return Err("only http and https pages".into());
            }
        }
        NATIVE.with(|slot| {
            let mut slot = slot.borrow_mut();
            if slot.is_none() {
                *slot = Some(Native {
                    view: create(window, data_dir)?,
                });
            }
            let view = &slot.as_ref().unwrap().view;
            place(view, bounds);
            view.show();
            if let Some(url) = url {
                if view.uri().map(|u| u.as_str() != url).unwrap_or(true) {
                    view.load_uri(&url);
                }
            }
            report(window, view);
            Ok(())
        })
    }

    pub fn set_bounds(bounds: Bounds) {
        NATIVE.with(|slot| {
            if let Some(native) = slot.borrow().as_ref() {
                place(&native.view, bounds);
            }
        });
    }

    pub fn hide() {
        NATIVE.with(|slot| {
            if let Some(native) = slot.borrow().as_ref() {
                native.view.hide();
            }
        });
    }

    pub fn navigate<R: Runtime>(window: &WebviewWindow<R>, action: &str) {
        NATIVE.with(|slot| {
            if let Some(native) = slot.borrow().as_ref() {
                let view = &native.view;
                match action {
                    "back" => view.go_back(),
                    "forward" => view.go_forward(),
                    "reload" => view.reload(),
                    "stop" => view.stop_loading(),
                    _ => {}
                }
                report(window, view);
            }
        });
    }
}

#[cfg(not(target_os = "linux"))]
mod imp {
    use super::Bounds;
    use std::path::PathBuf;
    use tauri::{Runtime, WebviewWindow};

    pub fn show<R: Runtime>(
        _: &WebviewWindow<R>,
        _: PathBuf,
        _: Option<String>,
        _: Bounds,
    ) -> Result<(), String> {
        Err("native browser view is only built for Linux".into())
    }
    pub fn set_bounds(_: Bounds) {}
    pub fn hide() {}
    pub fn navigate<R: Runtime>(_: &WebviewWindow<R>, _: &str) {}
}

pub const SUPPORTED: bool = cfg!(target_os = "linux");
pub use imp::{hide, navigate, set_bounds, show};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_urls_are_allowed() {
        assert!(allowed_url("https://example.com"));
        assert!(allowed_url("HTTP://127.0.0.1:8080/x"));
        assert!(allowed_url("about:blank"));
        for bad in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "tauri://localhost",
            "data:text/html,x",
            "",
        ] {
            assert!(!allowed_url(bad), "{bad}");
        }
    }

    #[test]
    fn bounds_are_clamped() {
        assert_eq!(
            clamp_bounds(Bounds {
                x: 10.4,
                y: -3.0,
                width: 0.0,
                height: f64::NAN
            }),
            (10, 0, 1, 1)
        );
        assert_eq!(
            clamp_bounds(Bounds {
                x: 1e9,
                y: 2.6,
                width: 400.5,
                height: 300.0
            }),
            (100_000, 3, 401, 300)
        );
    }

    #[test]
    fn state_event_is_a_custom_event() {
        let js = state_event_js(&PageState {
            url: "https://a.b/'\"".into(),
            ..Default::default()
        });
        assert!(js.starts_with("window.dispatchEvent(new CustomEvent('lucky-browser-state'"));
        assert!(js.contains(r#""url":"https://a.b/'\"""#));
    }
}
