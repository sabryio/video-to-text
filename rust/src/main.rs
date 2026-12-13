//! The composition root: it picks the tools this machine has (ffmpeg for the
//! audio, whisper.cpp for the speech), hands them to the use cases, and opens
//! the window. The arrow points one way:
//!
//! ```text
//! domain  <-  application  <-  infrastructure
//!                         <-  ui  <-  main
//! ```

use std::sync::Arc;

use video2text::application::{Service, Transcriber};
use video2text::infrastructure::{DesktopOpener, Ffmpeg, LocalFiles, TempDir, Whisper};
use video2text::ui;

fn main() {
    env_logger::init();

    // The transcription engine is optional: without it the app still extracts
    // audio, and says plainly that it cannot transcribe.
    let whisper = Whisper::discover();
    let models = whisper
        .as_ref()
        .map(|whisper| whisper.models_installed())
        .unwrap_or_default();
    let engine_line = match &whisper {
        Some(_) if models.is_empty() => "whisper.cpp · لا نموذج محمّل".to_string(),
        Some(_) => format!("whisper.cpp · {}", models.join(", ")),
        None => "ffmpeg فقط".to_string(),
    };
    let engine: Option<Arc<dyn Transcriber>> =
        whisper.map(|whisper| Arc::new(whisper) as Arc<dyn Transcriber>);

    let ffmpeg = Arc::new(Ffmpeg::default());
    let service = Arc::new(Service::new(
        ffmpeg.clone(),
        ffmpeg,
        engine,
        Arc::new(LocalFiles),
        Arc::new(TempDir::new()),
        Arc::new(DesktopOpener),
    ));

    let initial_file = std::env::args().nth(1).map(std::path::PathBuf::from);

    gpui_platform::application().run(move |cx| {
        ui::open(
            service.clone(),
            engine_line.clone(),
            models.clone(),
            initial_file.clone(),
            cx,
        );
    });
}
