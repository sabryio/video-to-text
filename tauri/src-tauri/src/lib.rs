//! The Tauri shell: the window, and the host half of the oRPC link the page
//! talks to.
//!
//! This file is deliberately thin. The work lives in `vtt-core` (domain, use
//! cases, tools) and the transport lives in `orpc.rs`; what is here is the
//! wiring between them and the window, which is the only part that needs
//! webkit and therefore the only part that cannot be built on a box without it.

pub mod orpc;

use std::sync::Arc;

use orpc::{OrpcState, Router};
use tauri::Manager;
use vtt_core::application::Service;
use vtt_core::infrastructure::ffmpeg::Ffmpeg;
use vtt_core::infrastructure::files::{LocalFiles, TempDir};
use vtt_core::infrastructure::opener::DesktopOpener;
use vtt_core::infrastructure::whisper::Whisper;

/// Everything the procedures reach: the use cases, and where settings live.
pub struct App {
    pub service: Service,
    pub settings_path: std::path::PathBuf,
}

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

/// The procedures the page may call.
///
/// Empty for now: the transport is proven by the `orpc-tauri` package's tests,
/// and the app's own procedures are the next commit. A call that reaches this
/// router today is answered with NOT_FOUND, which is what the page shows.
fn router() -> Router {
    Router::new()
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let settings_path = app
                .path()
                .app_config_dir()
                .map(|dir| dir.join("settings.json"))
                .unwrap_or_else(|_| std::path::PathBuf::from("settings.json"));

            app.manage(App {
                service: service(),
                settings_path,
            });
            app.manage(OrpcState::new(router()));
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
