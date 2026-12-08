mod server;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, Runtime, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use crate::server::{
    ensure_server_running, fetch_due_reminder_count, resolve_data_dir, resolve_project_root,
    ManagedServer,
};

const DEFAULT_SHORTCUT: &str = "CommandOrControl+Shift+M";
const DESKTOP_CONFIG_FILENAME: &str = "desktop.json";
const TRAY_ID: &str = "main-tray";
const TRAY_POLL_INTERVAL: Duration = Duration::from_secs(30);

const NORMAL_TRAY_PNG: &[u8] = include_bytes!("../icons/64x64.png");
const DUE_TRAY_PNG: &[u8] = include_bytes!("../icons/tray-due.png");

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
struct DesktopConfig {
    shortcut: String,
}

impl Default for DesktopConfig {
    fn default() -> Self {
        Self {
            shortcut: DEFAULT_SHORTCUT.to_string(),
        }
    }
}

enum TraySignal {
    Refresh,
    Shutdown,
}

struct TrayState {
    normal_icon: Option<Image<'static>>,
    due_icon: Option<Image<'static>>,
    last_due_count: Mutex<Option<usize>>,
    poller_tx: Mutex<Option<Sender<TraySignal>>>,
}

impl TrayState {
    fn new<R: Runtime>(app: &AppHandle<R>) -> Self {
        let normal_icon = Image::from_bytes(NORMAL_TRAY_PNG)
            .map(Image::to_owned)
            .ok()
            .or_else(|| {
                app.default_window_icon()
                    .map(|img| Image::new_owned(img.rgba().to_vec(), img.width(), img.height()))
            });
        let due_icon = Image::from_bytes(DUE_TRAY_PNG).map(Image::to_owned).ok();

        Self {
            normal_icon,
            due_icon,
            last_due_count: Mutex::new(None),
            poller_tx: Mutex::new(None),
        }
    }

    fn set_poller_tx(&self, tx: Sender<TraySignal>) {
        if let Ok(mut guard) = self.poller_tx.lock() {
            *guard = Some(tx);
        }
    }

    fn signal(&self, msg: TraySignal) {
        if let Ok(guard) = self.poller_tx.lock() {
            if let Some(tx) = guard.as_ref() {
                let _ = tx.send(msg);
            }
        }
    }
}

fn resolve_desktop_config_path<R: Runtime>(
    app: &AppHandle<R>,
    data_dir: Option<&Path>,
) -> Option<PathBuf> {
    if let Some(dir) = data_dir {
        return Some(dir.join(DESKTOP_CONFIG_FILENAME));
    }

    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join(DESKTOP_CONFIG_FILENAME))
}

fn load_or_create_desktop_config<R: Runtime>(
    app: &AppHandle<R>,
    data_dir: Option<&Path>,
) -> DesktopConfig {
    let Some(path) = resolve_desktop_config_path(app, data_dir) else {
        return DesktopConfig::default();
    };

    if path.exists() {
        match fs::read_to_string(&path) {
            Ok(raw) => match serde_json::from_str::<DesktopConfig>(&raw) {
                Ok(cfg) if !cfg.shortcut.trim().is_empty() => return cfg,
                Ok(_) => {
                    eprintln!(
                        "[marimo-desktop] Empty shortcut in {}; using default '{}'.",
                        path.display(),
                        DEFAULT_SHORTCUT
                    );
                    return DesktopConfig::default();
                }
                Err(err) => {
                    eprintln!(
                        "[marimo-desktop] Failed to parse {}: {err}; using default '{}'.",
                        path.display(),
                        DEFAULT_SHORTCUT
                    );
                    return DesktopConfig::default();
                }
            },
            Err(err) => {
                eprintln!(
                    "[marimo-desktop] Failed to read {}: {err}; using default '{}'.",
                    path.display(),
                    DEFAULT_SHORTCUT
                );
                return DesktopConfig::default();
            }
        }
    }

    let default_cfg = DesktopConfig::default();
    if let Some(parent) = path.parent() {
        if let Err(err) = fs::create_dir_all(parent) {
            eprintln!(
                "[marimo-desktop] Failed to create directory {}: {err}",
                parent.display()
            );
            return default_cfg;
        }
    }
    match serde_json::to_string_pretty(&default_cfg) {
        Ok(json) => {
            if let Err(err) = fs::write(&path, format!("{json}\n")) {
                eprintln!(
                    "[marimo-desktop] Failed to write {}: {err}",
                    path.display()
                );
            }
        }
        Err(err) => {
            eprintln!("[marimo-desktop] Failed to serialize default desktop config: {err}");
        }
    }

    default_cfg
}

fn update_tray_due_state<R: Runtime>(app: &AppHandle<R>, due_count: usize) {
    let icon = {
        let tray_state = app.state::<TrayState>();
        {
            let Ok(mut last) = tray_state.last_due_count.lock() else {
                return;
            };
            if *last == Some(due_count) {
                return;
            }
            *last = Some(due_count);
        }

        if due_count > 0 {
            tray_state
                .due_icon
                .clone()
                .or_else(|| tray_state.normal_icon.clone())
        } else {
            tray_state.normal_icon.clone()
        }
    };

    let tooltip = if due_count == 0 {
        "Marimo Bot".to_string()
    } else {
        format!("Marimo Bot — {due_count} due")
    };

    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(tray) = handle.tray_by_id(TRAY_ID) else {
            return;
        };
        let _ = tray.set_tooltip(Some(tooltip));
        if icon.is_some() {
            let _ = tray.set_icon(icon);
        }
    });
}

fn trigger_tray_refresh<R: Runtime>(app: &AppHandle<R>) {
    app.state::<TrayState>().signal(TraySignal::Refresh);
}

fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_minimized().unwrap_or(false) {
            let _ = window.unminimize();
        }
        let _ = window.show();
        let _ = window.set_focus();
    }
    trigger_tray_refresh(app);
}

fn toggle_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let is_visible = window.is_visible().unwrap_or(false);
        let is_minimized = window.is_minimized().unwrap_or(false);
        if is_visible && !is_minimized {
            let _ = window.hide();
            trigger_tray_refresh(app);
        } else {
            show_main_window(app);
        }
    }
}

fn cleanup_before_exit<R: Runtime>(app: &AppHandle<R>) {
    app.state::<TrayState>().signal(TraySignal::Shutdown);
    let _ = app.global_shortcut().unregister_all();
    app.state::<ManagedServer>().shutdown();
}

#[tauri::command]
fn focus_main_window(app: AppHandle) {
    show_main_window(&app);
}

#[tauri::command]
fn set_tray_due_count(app: AppHandle, count: usize) {
    update_tray_due_state(&app, count);
}

fn setup_tray<R: Runtime>(app: &tauri::App<R>) -> tauri::Result<()> {
    let toggle_item = MenuItem::with_id(app, "toggle", "Show / Hide", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&toggle_item, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Marimo Bot")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "toggle" => toggle_main_window(app),
            "quit" => {
                cleanup_before_exit(app);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.state::<TrayState>().normal_icon.clone() {
        builder = builder.icon(icon);
    }

    builder.build(app)?;
    Ok(())
}

fn start_tray_poller<R: Runtime>(app: &AppHandle<R>) {
    let (tx, rx) = mpsc::channel::<TraySignal>();
    app.state::<TrayState>().set_poller_tx(tx);

    let handle = app.clone();
    thread::spawn(move || {
        loop {
            let port = handle.state::<ManagedServer>().port;
            if let Ok(due_count) = fetch_due_reminder_count(port) {
                update_tray_due_state(&handle, due_count);
            }

            match rx.recv_timeout(TRAY_POLL_INTERVAL) {
                Ok(TraySignal::Refresh) | Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Ok(TraySignal::Shutdown) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
    });
}

fn setup_global_shortcut<R: Runtime>(app: &tauri::App<R>, data_dir: Option<&Path>) {
    let config = load_or_create_desktop_config(app.handle(), data_dir);
    let shortcut = config.shortcut.trim().to_string();

    if let Err(err) = app
        .global_shortcut()
        .on_shortcut(shortcut.as_str(), |app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                toggle_main_window(app);
            }
        })
    {
        eprintln!(
            "[marimo-desktop] Could not register global shortcut '{shortcut}': {err}. Continuing without global shortcut."
        );
    }
}

fn create_main_window<R: Runtime>(app: &tauri::App<R>, api_base_url: &str) -> tauri::Result<()> {
    let window_config = app
        .config()
        .app
        .windows
        .first()
        .expect("main window config must be defined in tauri.conf.json");

    let serialized_url = serde_json::to_string(api_base_url)
        .unwrap_or_else(|_| "\"http://127.0.0.1:3456\"".to_string());
    let init_script = format!("window.__MARIMO_API_URL__ = {serialized_url};");

    WebviewWindowBuilder::from_config(app.handle(), window_config)?
        .initialization_script(&init_script)
        .build()?;

    Ok(())
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            focus_main_window,
            set_tray_due_count
        ])
        .setup(|app| {
            let project_root = resolve_project_root();
            let data_dir = resolve_data_dir(app.handle(), project_root.as_deref());

            let managed_server =
                ensure_server_running(app.handle(), project_root.as_deref(), data_dir.as_deref());
            let api_base_url = managed_server.base_url.clone();

            app.manage(managed_server);
            app.manage(TrayState::new(app.handle()));

            setup_tray(app)?;
            setup_global_shortcut(app, data_dir.as_deref());
            create_main_window(app, &api_base_url)?;
            start_tray_poller(app.handle());

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                    trigger_tray_refresh(window.app_handle());
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Marimo Bot desktop shell");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            cleanup_before_exit(app_handle);
        }
    });
}
