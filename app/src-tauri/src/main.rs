#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod icon;
mod server;
mod text;
mod watch;

use std::collections::HashSet;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, Wry};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as _};
use tauri_plugin_notification::NotificationExt;
use text::{bytes, fill, text};
use watch::{Level, Status, Watcher};

const EVERY: Duration = Duration::from_secs(10);
// low memory is worth one reminder, not one every ten seconds
const LOW_MEMORY_AGAIN: Duration = Duration::from_secs(30 * 60);
const BACKGROUND: &str = "--background";

struct Shared {
    server: Mutex<server::Server>,
}

fn open_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let built = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Doctor Project")
        .inner_size(1260.0, 880.0)
        .min_inner_size(720.0, 480.0)
        .build();
    if built.is_err() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let result = app
            .state::<Shared>()
            .server
            .lock()
            .map_err(|e| e.to_string())
            .and_then(|mut s| s.ensure());
        let Some(w) = app.get_webview_window("main") else {
            return;
        };
        match result.and_then(|url| url.parse::<tauri::Url>().map_err(|e| e.to_string())) {
            Ok(url) => {
                let _ = w.navigate(url);
            }
            Err(e) => {
                let _ = w.eval(format!(
                    "window.showError({})",
                    serde_json::to_string(&e).unwrap_or_default()
                ));
            }
        }
    });
}

fn shutdown(app: &AppHandle) {
    if let Ok(mut s) = app.state::<Shared>().server.lock() {
        s.shutdown();
    }
}

fn list(names: &[String]) -> String {
    let mut out = names.iter().take(3).cloned().collect::<Vec<_>>().join(", ");
    if names.len() > 3 {
        out.push_str(&format!(" +{}", names.len() - 3));
    }
    out
}

fn notify(app: &AppHandle, title: &str, body: String) {
    let _ = app.notification().builder().title(title).body(body).show();
}

struct Menus {
    status: MenuItem<Wry>,
    flagged: MenuItem<Wry>,
}

fn show(tray: &TrayIcon, menus: &Menus, st: &Status) {
    let t = text();
    let used = st.total.saturating_sub(st.available);
    let memory = format!("{}: {} {} {}", t.memory, bytes(used), t.of, bytes(st.total));
    let flagged_mem: u64 = st.flagged.iter().map(|f| f.memory).sum();
    let node = fill(
        t.node,
        &[("n", st.node_count.to_string()), ("mem", bytes(st.node_memory))],
    );
    let headline = match st.level() {
        Level::Calm => t.calm.to_string(),
        _ if !st.flagged.is_empty() => fill(
            t.abandoned_found,
            &[("n", st.flagged.len().to_string()), ("mem", bytes(flagged_mem))],
        ),
        _ => memory.clone(),
    };
    let _ = tray.set_icon(Some(icon::draw(st.level())));
    let _ = tray.set_tooltip(Some(format!("Doctor Project\n{headline}\n{memory}\n{node}")));
    let _ = menus.status.set_text(&memory);
    if st.flagged.is_empty() {
        let _ = menus.flagged.set_text(&node);
        let _ = menus.flagged.set_enabled(false);
    } else {
        let _ = menus.flagged.set_text(fill(
            t.flagged_menu,
            &[("n", st.flagged.len().to_string()), ("mem", bytes(flagged_mem))],
        ));
        let _ = menus.flagged.set_enabled(true);
    }
}

fn watch_loop(app: AppHandle, tray: TrayIcon, menus: Menus) {
    let t = text();
    let mut watcher = Watcher::new();
    let mut told: HashSet<u32> = HashSet::new();
    let mut told_heavy: HashSet<u32> = HashSet::new();
    let mut low_since: Option<Instant> = None;
    let mut first = true;
    loop {
        let st = watcher.sample();
        show(&tray, &menus, &st);

        // what was already there at launch gets one summary, later ones a notification each round
        let fresh: Vec<_> = st.flagged.iter().filter(|f| !told.contains(&f.pid)).collect();
        if first && !fresh.is_empty() {
            let mem: u64 = fresh.iter().map(|f| f.memory).sum();
            notify(
                &app,
                t.abandoned_title,
                fill(
                    t.abandoned_found,
                    &[("n", fresh.len().to_string()), ("mem", bytes(mem))],
                ),
            );
        } else if !fresh.is_empty() {
            let names: Vec<String> = fresh.iter().map(|f| f.label.clone()).collect();
            notify(
                &app,
                t.abandoned_title,
                fill(t.abandoned_body, &[("list", list(&names))]),
            );
        }
        told.extend(fresh.iter().map(|f| f.pid));
        // a pid that's gone may come back as something else
        let alive: HashSet<u32> = st.flagged.iter().map(|f| f.pid).collect();
        told.retain(|p| alive.contains(p));

        let heavy: Vec<_> = st.heavy.iter().filter(|h| !told_heavy.contains(&h.pid)).collect();
        if let Some(h) = heavy.first() {
            notify(
                &app,
                t.heavy_title,
                fill(t.heavy_body, &[("list", h.label.clone()), ("mem", bytes(h.memory))]),
            );
        }
        told_heavy.extend(heavy.iter().map(|h| h.pid));
        let heavy_alive: HashSet<u32> = st.heavy.iter().map(|h| h.pid).collect();
        told_heavy.retain(|p| heavy_alive.contains(p));

        if st.low_memory() {
            if low_since.map(|at| at.elapsed() >= LOW_MEMORY_AGAIN).unwrap_or(true) {
                notify(
                    &app,
                    t.low_title,
                    fill(
                        t.low_body,
                        &[
                            ("free", bytes(st.available)),
                            ("total", bytes(st.total)),
                            ("node", bytes(st.node_memory)),
                        ],
                    ),
                );
                low_since = Some(Instant::now());
            }
        } else {
            low_since = None;
        }
        first = false;
        std::thread::sleep(EVERY);
    }
}

fn main() {
    let app = tauri::Builder::default()
        // a second launch opens the window of the first instead of a second tray icon
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| open_window(app)))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![BACKGROUND]),
        ))
        .plugin(tauri_plugin_notification::init())
        .manage(Shared {
            server: Mutex::new(server::Server::default()),
        })
        .setup(|app| {
            let t = text();
            let handle = app.handle().clone();
            let status = MenuItem::with_id(app, "status", t.calm, false, None::<&str>)?;
            let flagged = MenuItem::with_id(app, "flagged", "node", false, None::<&str>)?;
            let open = MenuItem::with_id(app, "open", t.open, true, None::<&str>)?;
            let enabled = app.autolaunch().is_enabled().unwrap_or(false);
            let autostart = CheckMenuItem::with_id(app, "autostart", t.autostart, true, enabled, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", t.quit, true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &status,
                    &flagged,
                    &PredefinedMenuItem::separator(app)?,
                    &open,
                    &autostart,
                    &PredefinedMenuItem::separator(app)?,
                    &quit,
                ],
            )?;

            let check = autostart.clone();
            let tray = TrayIconBuilder::with_id("main")
                .icon(icon::draw(Level::Calm))
                .tooltip("Doctor Project")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "open" | "flagged" => open_window(app),
                    "autostart" => {
                        let launch = app.autolaunch();
                        let on = launch.is_enabled().unwrap_or(false);
                        let _ = if on { launch.disable() } else { launch.enable() };
                        let _ = check.set_checked(launch.is_enabled().unwrap_or(!on));
                    }
                    "quit" => {
                        shutdown(app);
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
                        open_window(tray.app_handle());
                    }
                })
                .build(app)?;

            let menus = Menus { status, flagged };
            std::thread::spawn(move || watch_loop(handle, tray, menus));

            // started by hand: show something; started with Windows: just the tray
            if !std::env::args().any(|a| a == BACKGROUND) {
                open_window(app.handle());
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to start");

    app.run(|app, event| match event {
        // closing the window frees its memory; the tray stays until Quit
        RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
        RunEvent::Exit => shutdown(app),
        _ => {}
    });
}
