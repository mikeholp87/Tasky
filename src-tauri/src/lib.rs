//! Task Manager backend: application wiring only. Monitoring, platform and
//! command logic live in their own modules.

mod autostart;
mod commands;
mod desktop;
mod logging;
mod security;
mod settings;
mod state;

use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use tauri::webview::PageLoadEvent;
use tauri::{Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_window_state::{StateFlags, WindowExt};
use tm_core::benchmarks::coordinator::Coordinator;
use tm_core::models::MonitoringState;
use tm_core::monitoring::Engine;

use crate::desktop::{DesktopSink, MAIN_WINDOW, WindowVisibility, hide_main_window};
use crate::settings::SettingsStore;
use crate::state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    desktop::prefer_x11_on_gnome_wayland();
    let builder = tauri::Builder::default()
        // Must be registered first: a second launch focuses the running
        // instance instead of starting another engine and window.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            desktop::show_main_window(app);
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("navigation-policy")
                .on_navigation(|_, url| security::navigation_allowed(url))
                .build(),
        )
        .plugin(tauri_plugin_dialog::init());
    // Linux writes its own XDG login entry (see `autostart`).
    #[cfg(not(target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_autostart::init(
        tauri_plugin_autostart::MacosLauncher::LaunchAgent,
        None,
    ));
    let app = builder
        // Restored manually below, only when "Remember window position" is on.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .skip_initial_state(MAIN_WINDOW)
                .build(),
        )
        .setup(|app| {
            let paths = app.path();
            let settings = SettingsStore::load(paths.app_config_dir().ok().as_deref());
            let s = settings.get();
            let logging = logging::init(paths.app_log_dir().ok().as_deref(), s.debug_logging);

            let engine = Arc::new(Engine::start(MonitoringState {
                paused: false,
                interval_ms: s.refresh_interval_ms,
            })?);
            let benchmarks = Arc::new(Coordinator::new(
                Arc::clone(&engine),
                paths.app_data_dir().ok().as_deref(),
            ));
            let state = AppState {
                engine: Arc::clone(&engine),
                benchmarks,
                threads: Arc::default(),
                settings,
                logging,
                visibility: Arc::new(WindowVisibility::default()),
                notifications_enabled: Arc::new(AtomicBool::new(s.notifications_enabled)),
            };
            commands::settings::apply_runtime(&state, &s);
            let notifications = Arc::clone(&state.notifications_enabled);
            app.manage(state);

            let tray = desktop::build_tray(app.handle())?;
            app.manage(tray);
            // The first check runs in the background; closing must never wait on it.
            desktop::tray_host_cached();
            engine.subscribe(
                "desktop".into(),
                Arc::new(DesktopSink::new(app.handle().clone(), notifications)),
            );

            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                if s.remember_window {
                    // Launch-minimized must win over a previously visible restore.
                    let flags = if s.launch_minimized {
                        StateFlags::all() - StateFlags::VISIBLE
                    } else {
                        StateFlags::all()
                    };
                    let _ = window.restore_state(flags);
                }
                if !s.launch_minimized {
                    desktop::show_main_window(app.handle());
                } else if !s.minimize_to_tray {
                    // Without a tray to come back from, start minimized in the taskbar.
                    let _ = window.show();
                    let _ = window.minimize();
                } else {
                    // Starts hidden in the tray; if the desktop has none (stock
                    // GNOME), show the window instead of stranding it.
                    hide_main_window(app.handle());
                    desktop::show_window_if_no_tray(app.handle().clone());
                }
            }
            Ok(())
        })
        .on_page_load(|webview, payload| {
            // A reloaded page starts with no Memory view open; its new
            // requests for memory detail arrive after this event.
            if payload.event() == PageLoadEvent::Started
                && let Some(state) = webview.try_state::<AppState>()
            {
                state.engine.set_memory_detail(false);
            }
        })
        .on_window_event(|window, event| {
            if window.label() != MAIN_WINDOW {
                return;
            }
            let app = window.app_handle();
            let Some(state) = app.try_state::<AppState>() else {
                return;
            };
            match event {
                // Close hides to the tray only when there is a tray to restore
                // it from; otherwise closing quits, as it would without the setting.
                WindowEvent::CloseRequested { api, .. }
                    if state.settings.get().minimize_to_tray && desktop::tray_host_cached() =>
                {
                    api.prevent_close();
                    hide_main_window(app);
                }
                WindowEvent::Resized(_) | WindowEvent::Focused(_) => {
                    // Keeps the tray answer fresh for a later close request.
                    if matches!(event, WindowEvent::Focused(true)) {
                        desktop::tray_host_cached();
                    }
                    let visible = window.is_visible().unwrap_or(true)
                        && !window.is_minimized().unwrap_or(false);
                    let was = state.visibility.get();
                    state.visibility.set(visible);
                    if visible && !was {
                        let _ = state.engine.refresh_now();
                        // Document visibilitychange can miss some Wayland
                        // minimize/restore paths; the UI catches up on this.
                        let _ = app.emit_to(MAIN_WINDOW, desktop::WINDOW_VISIBLE_EVENT, true);
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::services::list_services,
            commands::services::control_service,
            commands::volumes::list_volumes,
            commands::volumes::mount_volume,
            commands::volumes::unmount_volume,
            commands::volumes::power_off_volume,
            commands::monitoring::get_static_info,
            commands::monitoring::subscribe_metrics,
            commands::monitoring::get_history,
            commands::monitoring::get_monitoring_state,
            commands::monitoring::set_monitoring_state,
            commands::monitoring::refresh_now,
            commands::monitoring::set_memory_detail,
            commands::benchmarks::start_benchmark,
            commands::benchmarks::list_gpu_adapters,
            commands::benchmarks::list_disk_targets,
            commands::benchmarks::disk_plan,
            commands::benchmarks::internet_plan,
            commands::benchmarks::cancel_benchmark,
            commands::benchmarks::get_benchmark_status,
            commands::benchmarks::get_benchmark_history,
            commands::benchmarks::delete_benchmark_result,
            commands::processes::get_process_details,
            commands::inspect::list_sockets,
            commands::inspect::list_startup_items,
            commands::inspect::set_startup_enabled,
            commands::inspect::get_open_files,
            commands::inspect::find_file_users,
            commands::inspect::get_memory_map,
            commands::inspect::get_modules,
            commands::inspect::get_threads,
            commands::inspect::get_activity,
            commands::inspect::pick_path,
            commands::inspect::get_hardware_info,
            commands::control::assess_process_action,
            commands::control::perform_process_action,
            commands::control::reveal_executable,
            commands::settings::get_settings,
            commands::settings::update_settings,
            commands::settings::reset_settings,
            commands::settings::get_recent_alerts,
            commands::export::export_processes,
            commands::export::export_system_summary,
            commands::export::export_diagnostics,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|handle, event| {
        if let RunEvent::Exit = event
            && let Some(state) = handle.try_state::<AppState>()
        {
            // Stop a running benchmark so its workers do not outlive the app.
            state.benchmarks.cancel();
            state.engine.shutdown();
        }
    });
}
