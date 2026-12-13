//! The Tauri shell: the window, and the host half of the oRPC link the page
//! talks to.
//!
//! This file is deliberately thin. The work lives in `vtt-core` (domain, use
//! cases, tools) and the transport lives in `orpc.rs`; what is here is the
//! wiring between them and the window, which is the only part that needs
//! webkit and therefore the only part that cannot be built on a box without it.

pub mod app;
pub mod orpc;

use std::sync::Arc;

use orpc::OrpcState;
use tauri::Manager;
use vtt_core::application::Service;
use vtt_core::infrastructure::ffmpeg::Ffmpeg;
use vtt_core::infrastructure::files::{LocalFiles, TempDir};
use vtt_core::infrastructure::opener::DesktopOpener;
use vtt_core::infrastructure::whisper::Whisper;

/// Builds the use cases over the tools this machine has.
///
/// The engine is optional on purpose: whisper.cpp is not always installed, and
/// the app says so in the window rather than refusing to start.
fn service() -> Service {
    let ffmpeg = Arc::new(Ffmpeg::new("ffmpeg", "ffprobe"));
    let engine = Whisper::discover().map(|w| Arc::new(w) as Arc<dyn vtt_core::application::Transcriber>);
    Service::new(
        ffmpeg.clone(),
        ffmpeg,
        engine,
        Arc::new(LocalFiles),
        Arc::new(TempDir::new()),
        Arc::new(DesktopOpener),
    )
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let settings_path = app
                .path()
                .app_config_dir()
                .map(|dir| dir.join("settings.json"))
                .unwrap_or_else(|_| std::path::PathBuf::from("settings.json"));

            let handle = app.handle().clone();
            let state = Arc::new(app::App::new(service(), settings_path));
            let router = app::router(Arc::clone(&state), handle);

            app.manage(OrpcState::new(router));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            orpc::orpc,
            orpc::orpc_cancel,
            orpc::page_ready
        ])
        .run(tauri::generate_context!())
        .expect("the window failed to start");
}
