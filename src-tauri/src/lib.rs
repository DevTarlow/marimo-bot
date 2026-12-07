use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, Runtime, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

const DEFAULT_SHORTCUT: &str = "CommandOrControl+Shift+M";
const DESKTOP_CONFIG_FILENAME: &str = "desktop.json";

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

fn resolve_desktop_config_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    if let Some(data_dir) = std::env::var_os("MARIMO_DATA_DIR") {
        let dir = PathBuf::from(data_dir);
        if !dir.as_os_str().is_empty() {
            return Some(dir.join(DESKTOP_CONFIG_FILENAME));
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        let local_data = cwd.join("data");
        if local_data.is_dir() {
            return Some(local_data.join(DESKTOP_CONFIG_FILENAME));
        }
        if let Some(parent_data) = cwd.parent().map(|p| p.join("data")) {
            if parent_data.is_dir() {
                return Some(parent_data.join(DESKTOP_CONFIG_FILENAME));
            }
        }
    }

    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join(DESKTOP_CONFIG_FILENAME))
}

fn load_or_create_desktop_config<R: Runtime>(app: &AppHandle<R>) -> DesktopConfig {
    let Some(path) = resolve_desktop_config_path(app) else {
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

fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_minimized().unwrap_or(false) {
            let _ = window.unminimize();
        }
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn toggle_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let is_visible = window.is_visible().unwrap_or(false);
        let is_minimized = window.is_minimized().unwrap_or(false);
        if is_visible && !is_minimized {
            let _ = window.hide();
        } else {
            show_main_window(app);
        }
    }
}

fn setup_tray<R: Runtime>(app: &tauri::App<R>) -> tauri::Result<()> {
    let toggle_item = MenuItem::with_id(app, "toggle", "Show / Hide", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&toggle_item, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("Marimo Bot")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "toggle" => toggle_main_window(app),
            "quit" => {
                let _ = app.global_shortcut().unregister_all();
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

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

fn setup_global_shortcut<R: Runtime>(app: &tauri::App<R>) {
    let config = load_or_create_desktop_config(app.handle());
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

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            setup_tray(app)?;
            setup_global_shortcut(app);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Marimo Bot desktop shell");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let _ = app_handle.global_shortcut().unregister_all();
        }
    });
}
