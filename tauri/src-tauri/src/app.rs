//! The app's procedures: what the page may ask for, served over the oRPC wire
//! in `orpc.rs`.
//!
//! The work itself is `vtt-core`'s. What is here is the translation the window
//! needs: the contract's JSON shapes on one side, the core's typed use cases on
//! the other, and one running job whose progress is pushed rather than polled.
//!
//! One job at a time, like the app: starting a second one is refused rather than
//! queued, because the page's UI is a single job's UI.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use vtt_core::application::{Options, Service};
use vtt_core::domain::{self, Format, Mode, Quality, Segment};

use crate::orpc::{FrameSink, ProcedureResult, Router, WireError};

/// How often the stream loop wakes to look for a cancellation when the job has
/// nothing to say. Not a poll of the job: a poll of the channel's emptiness.
const TICK: Duration = Duration::from_millis(250);

/// One running job, and what the page is told about it.
#[derive(Default)]
struct Job {
    id: String,
    running: bool,
    stage: String,
    percent: f64,
    message: String,
    language: String,
    segments: Vec<Segment>,
    duration: f64,
    started: Option<Instant>,
    error: String,
    output_path: String,
    cancel: Option<Arc<AtomicBool>>,
    listeners: Vec<mpsc::Sender<Value>>,
}

/// Everything the procedures reach.
pub struct App {
    service: Service,
    settings_path: PathBuf,
    job: Mutex<Job>,
    /// The audio the last job made, for "save the audio" after the fact.
    last_audio: Mutex<Option<PathBuf>>,
    /// Whether the transcription engine was found at startup.
    engine_available: bool,
    /// Removes the last job's scratch audio. Held rather than run at once,
    /// because the page can still ask to save a copy of that audio after the
    /// job has finished; it runs when the next job starts.
    cleanup: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl App {
    pub fn new(service: Service, settings_path: PathBuf) -> Self {
        let engine_available = service.engine_available();
        Self {
            service,
            settings_path,
            job: Mutex::new(Job::default()),
            last_audio: Mutex::new(None),
            engine_available,
            cleanup: Mutex::new(None),
        }
    }
}

/// Pushes one job event to every page listening for it, and drops the ones that
/// have gone away.
fn publish(job: &Mutex<Job>, event: Value) {
    let mut slot = job.lock().unwrap();
    slot.listeners.retain(|sender| sender.send(event.clone()).is_ok());
}

/// The job's state as the page reads it, without the running clock.
fn snapshot(job: &Job) -> Value {
    json!({
        "jobId": job.id,
        "running": job.running,
        "stage": job.stage,
        "percent": job.percent,
        "message": job.message,
        "language": job.language,
        "segmentCount": job.segments.len(),
        "duration": job.duration,
        "elapsed": job.started.map(|t| t.elapsed().as_secs_f64()).unwrap_or(0.0),
        "error": job.error,
        "outputPath": job.output_path,
    })
}

fn text(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(|v| v.as_str()).map(|s| s.to_string())
}

fn one_segment(index: usize, segment: &Segment) -> Value {
    json!({
        "index": index,
        "start": segment.start,
        "end": segment.end,
        "text": segment.text,
        "timestamp": format!("{} - {}", domain::clock(segment.start), domain::clock(segment.end)),
    })
}

/// Whether an executable is on the path. Used only for what the page shows
/// before any work starts; the tools themselves report their own failures.
fn on_path(binary: &str) -> bool {
    std::env::var_os("PATH")
        .map(|paths| {
            std::env::split_paths(&paths).any(|dir| {
                let candidate = dir.join(binary);
                candidate.is_file()
            })
        })
        .unwrap_or(false)
}

fn format_named(name: &str) -> Format {
    if name.eq_ignore_ascii_case("mp3") {
        Format::Mp3
    } else {
        Format::Wav
    }
}

fn quality_named(name: &str) -> Quality {
    match name {
        "best" => Quality::Best,
        "high" => Quality::High,
        "low" => Quality::Low,
        _ => Quality::Standard,
    }
}

fn mode_named(name: &str) -> Mode {
    if name == "audio" {
        Mode::AudioOnly
    } else {
        Mode::Transcribe
    }
}

/// Reads the settings the page saved last time, as a JSON object.
fn read_settings(path: &Path) -> Value {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}))
}

/// The app's file size, rounded to two places, as the page shows it.
fn size_mb(path: &Path) -> f64 {
    std::fs::metadata(path)
        .map(|m| (m.len() as f64 / 1_048_576.0 * 100.0).round() / 100.0)
        .unwrap_or(0.0)
}

fn file_info(path: &Path) -> Value {
    json!({
        "path": path.to_string_lossy(),
        "name": path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        "sizeMb": size_mb(path),
    })
}

/// The router: every procedure the page calls, and the one stream.
pub fn router(app: Arc<App>, handle: AppHandle) -> Router {
    let a = app.clone();
    let h = handle.clone();
    let mut router = Router::new()
        .procedure("bootstrap", move |_| Ok(bootstrap(&a)))
        .procedure("use_path", move |input| {
            let path = text(input, "path").ok_or_else(|| WireError::new("BAD_REQUEST", "no path"))?;
            let path = PathBuf::from(path);
            a.service
                .inspect(&path)
                .map_err(|e| WireError::new("UNREADABLE", e.to_string()))?;
            Ok(file_info(&path))
        });

    let a = app.clone();
    let h_dialog = handle.clone();
    router = router.procedure("choose_file", move |_| {
        let picked = h_dialog
            .dialog()
            .file()
            .add_filter(
                "Video and audio",
                &["mp4", "mov", "mkv", "webm", "avi", "m4v", "wav", "mp3", "m4a", "aac", "flac", "ogg"],
            )
            .blocking_pick_file();
        let Some(picked) = picked else {
            return Ok(json!({ "cancelled": true }));
        };
        let path = picked
            .into_path()
            .map_err(|e| WireError::new("BAD_REQUEST", e.to_string()))?;
        a.service
            .inspect(&path)
            .map_err(|e| WireError::new("UNREADABLE", e.to_string()))?;
        Ok(file_info(&path))
    });

    let a = app.clone();
    let h_start = handle.clone();
    router = router.procedure("start", move |input| start(&a, &h_start, input));

    let a = app.clone();
    router = router.procedure("cancel", move |_| {
        let mut job = a.job.lock().unwrap();
        if let Some(flag) = job.cancel.as_ref() {
            flag.store(true, Ordering::Relaxed);
        }
        Ok(json!({ "cancelling": true }))
    });

    let a = app.clone();
    router = router.procedure("snapshot", move |_| Ok(snapshot(&a.job.lock().unwrap())));

    let a = app.clone();
    router = router.procedure("open_folder", move |input| {
        let path = text(input, "path").ok_or_else(|| WireError::new("BAD_REQUEST", "no path"))?;
        let path = PathBuf::from(path);
        a.service
            .open_folder(&path)
            .map_err(|e| WireError::new("OPEN_FAILED", e.to_string()))?;
        Ok(json!({ "opened": path.to_string_lossy() }))
    });

    let a = app.clone();
    let h_save = handle.clone();
    router = router.procedure("save_text", move |input| save_text(&a, &h_save, input));

    let a = app.clone();
    let h_audio = handle.clone();
    router = router.procedure("save_audio_copy", move |input| save_audio(&a, &h_audio, input));

    let a = app.clone();
    router = router.procedure("save_settings", move |input| {
        let mut settings = read_settings(&a.settings_path);
        if let (Some(object), Some(given)) = (settings.as_object_mut(), input.as_object()) {
            for (key, value) in given {
                object.insert(key.clone(), value.clone());
            }
        }
        if let Some(parent) = a.settings_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        std::fs::write(&a.settings_path, settings.to_string())
            .map_err(|e| WireError::new("SAVE_FAILED", e.to_string()))?;
        Ok(json!({ "saved": true, "settings": settings }))
    });

    let a = app.clone();
    router = router.stream("watch_job", move |input, sink| watch(&a, input, sink))
}

fn bootstrap(app: &App) -> Value {
    let mp3 = on_path("ffmpeg");
    json!({
        "models": [
            { "name": "tiny", "sizeMb": 75, "hint": "Fastest, lower accuracy" },
            { "name": "base", "sizeMb": 145, "hint": "Fast, moderate accuracy" },
            { "name": "small", "sizeMb": 484, "hint": "Balanced speed and accuracy" },
            { "name": "medium", "sizeMb": 1530, "hint": "Default: higher accuracy, much slower" },
            { "name": "large-v3", "sizeMb": 3090, "hint": "Best accuracy, slowest" },
        ],
        "defaultModel": domain::DEFAULT_MODEL,
        "settings": read_settings(&app.settings_path),
        "supportedExtensions": [".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v",
                                ".wav", ".mp3", ".m4a", ".aac", ".flac", ".ogg"],
        "running": app.job.lock().unwrap().running,
        "modes": [
            { "name": "transcribe", "label": "Transcribe" },
            { "name": "audio", "label": "Audio only" },
        ],
        "formats": [
            { "name": "wav", "label": "WAV", "available": true, "note": "" },
            { "name": "mp3", "label": "MP3", "available": mp3,
              "note": if mp3 { "" } else { "Needs ffmpeg built with libmp3lame" } },
        ],
        "qualities": [
            { "name": "best", "label": "Best - variable bitrate", "note": "" },
            { "name": "high", "label": "High - 128 kbps", "note": "" },
            { "name": "standard", "label": "Standard - 64 kbps", "note": "" },
            { "name": "low", "label": "Low - 32 kbps", "note": "" },
        ],
    })
}

/// Starts a job and answers at once: the work is pushed through watch_job.
fn start(app: &Arc<App>, handle: &AppHandle, input: &Value) -> ProcedureResult {
    let path = text(input, "path").ok_or_else(|| WireError::new("BAD_REQUEST", "no path"))?;
    let source = PathBuf::from(&path);
    let mode = mode_named(&text(input, "mode").unwrap_or_else(|| "transcribe".into()));

    {
        let job = app.job.lock().unwrap();
        if job.running {
            return Err(WireError::new("BUSY", "a job is already running"));
        }
    }

    // Audio mode writes where the page says, or next to the source.
    let target = text(input, "target").map(PathBuf::from);
    let format = format_named(&text(input, "format").unwrap_or_else(|| "wav".into()));
    let options = Options {
        mode,
        format,
        quality: quality_named(&text(input, "quality").unwrap_or_else(|| "standard".into())),
        model: text(input, "model_size").unwrap_or_else(|| domain::DEFAULT_MODEL.to_string()),
        language: text(input, "language").unwrap_or_else(|| "auto".into()),
    };

    // The previous job's scratch audio goes now, if it is still there.
    if let Some(cleanup) = app.cleanup.lock().unwrap().take() {
        cleanup();
    }
    *app.last_audio.lock().unwrap() = None;

    let id = format!("job-{}", now_millis());
    let cancel = Arc::new(AtomicBool::new(false));

    {
        let mut job = app.job.lock().unwrap();
        job.id = id.clone();
        job.running = true;
        job.stage = "queued".into();
        job.percent = 0.0;
        job.message = String::new();
        job.language = String::new();
        job.segments.clear();
        job.duration = 0.0;
        job.error.clear();
        job.output_path.clear();
        job.started = Some(Instant::now());
        job.cancel = Some(Arc::clone(&cancel));
    }

    let app_for_thread = Arc::clone(app);
    let id_for_thread = id.clone();

    std::thread::spawn(move || {
        let a = app_for_thread;
        let job_id = id_for_thread;
        let flag = cancel;

        let mut stage = |name: &str| {
            {
                let mut job = a.job.lock().unwrap();
                job.stage = name.to_string();
                job.percent = 0.0;
            }
            publish(
                &a.job,
                json!({ "kind": "stage", "jobId": job_id, "stage": name, "percent": 0.0,
                        "message": stage_message(name) }),
            );
        };
        let mut progress = |percent: f64| {
            {
                let mut job = a.job.lock().unwrap();
                job.percent = percent;
            }
            publish(
                &a.job,
                json!({ "kind": "stage", "jobId": job_id, "stage": "extracting",
                        "percent": percent, "message": "" }),
            );
        };
        let mut segment = |seg: Segment| {
            let index = {
                let mut job = a.job.lock().unwrap();
                job.segments.push(seg.clone());
                job.segments.len() - 1
            };
            publish(
                &a.job,
                json!({ "kind": "segment", "jobId": job_id, "stage": "transcribing",
                        "segment": one_segment(index, &seg) }),
            );
        };

        if flag.load(Ordering::Relaxed) {
            finish_cancelled(&a, &job_id);
            return;
        }

        stage("extracting");
        let outcome = a
            .service
            .run(&source, &options, &mut |s| stage(s), &mut progress, &mut segment);

        match outcome {
            Ok(job) => {
                let audio = job.audio_path.clone();
                let text_path = job.text_path.clone();
                let transcript = job.transcript.clone();
                let duration = job.transcript.segments.last().map(|s| s.end).unwrap_or(0.0);

                // Audio mode: the page asked for the file itself, so it is
                // written where it said before the job is reported finished.
                if let Some(target) = target.as_ref() {
                    if let Some(audio_path) = audio.as_ref() {
                        if let Err(err) = a.service.save_audio(audio_path, target) {
                            fail(&a, &job_id, &err.to_string());
                            return;
                        }
                    }
                }

                if let Some(audio_path) = audio.as_ref() {
                    *a.last_audio.lock().unwrap() = Some(audio_path.clone());
                }

                {
                    let mut slot = a.job.lock().unwrap();
                    slot.running = false;
                    slot.stage = "finished".into();
                    slot.percent = 100.0;
                    slot.language = transcript.language.clone();
                    slot.duration = duration;
                    slot.output_path = target
                        .as_ref()
                        .map(|t| t.to_string_lossy().to_string())
                        .or_else(|| text_path.as_ref().map(|t| t.to_string_lossy().to_string()))
                        .unwrap_or_default();
                    slot.cancel = None;
                }

                let segments: Vec<Value> = transcript
                    .segments
                    .iter()
                    .enumerate()
                    .map(|(i, s)| one_segment(i, s))
                    .collect();
                publish(
                    &a.job,
                    json!({
                        "kind": "finished",
                        "jobId": job_id,
                        "stage": "finished",
                        "percent": 100.0,
                        "outputPath": target.as_ref().map(|t| t.to_string_lossy().to_string()).unwrap_or_default(),
                        "transcript": {
                            "text": transcript.text(),
                            "language": transcript.language,
                            "duration": duration,
                            "segments": segments,
                        },
                    }),
                );
                if let Some(cleanup) = job.cleanup {
                    // The audio stays until the app is done with it: the page can
                    // still save a copy of it, so the removal waits for the next job.
                    *a.cleanup.lock().unwrap() = Some(cleanup);
                }
            }
            Err(err) => {
                if flag.load(Ordering::Relaxed) {
                    finish_cancelled(&a, &job_id);
                } else {
                    fail(&a, &job_id, &err.to_string());
                }
            }
        }
    });

    if mode == Mode::Transcribe {
        Ok(json!({ "jobId": id, "mode": "transcribe" }))
    } else {
        Ok(json!({
            "jobId": id,
            "mode": "audio",
            "outputPath": target.map(|t| t.to_string_lossy().to_string()).unwrap_or_default(),
        }))
    }
}

fn stage_message(stage: &str) -> &'static str {
    match stage {
        "extracting" => "Extracting audio",
        "transcribing" => "Transcribing",
        _ => "",
    }
}

fn now_millis() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn finish_cancelled(app: &Arc<App>, job_id: &str) {
    {
        let mut job = app.job.lock().unwrap();
        job.running = false;
        job.stage = "cancelled".into();
        job.cancel = None;
    }
    publish(
        &app.job,
        json!({ "kind": "cancelled", "jobId": job_id, "stage": "cancelled" }),
    );
}

fn fail(app: &Arc<App>, job_id: &str, why: &str) {
    {
        let mut job = app.job.lock().unwrap();
        job.running = false;
        job.stage = "failed".into();
        job.error = why.to_string();
        job.cancel = None;
    }
    publish(
        &app.job,
        json!({ "kind": "failed", "jobId": job_id, "stage": "failed", "error": why }),
    );
}

/// The stream: everything the job has said since the page subscribed, then each
/// event as it happens, until the job reaches a terminal state.
///
/// Subscribing is not the same as polling: the page gets what it missed (the
/// snapshot and the segments so far) and then the live events, so a page that
/// attached late is still correct.
fn watch(app: &Arc<App>, input: &Value, sink: FrameSink) -> ProcedureResult {
    let wanted = text(input, "jobId").unwrap_or_default();
    let (sender, receiver) = mpsc::channel::<Value>();

    {
        let mut job = app.job.lock().unwrap();
        if !wanted.is_empty() && job.id != wanted {
            return Err(WireError::new("NOT_FOUND", "no such job"));
        }

        // What has already happened, before subscribing to what happens next.
        if !job.stage.is_empty() {
            sink.value(json!({
                "kind": "stage",
                "jobId": job.id,
                "stage": job.stage,
                "percent": job.percent,
                "message": job.message,
            }));
        }
        for (index, segment) in job.segments.iter().enumerate() {
            sink.value(json!({
                "kind": "segment",
                "jobId": job.id,
                "stage": "transcribing",
                "segment": one_segment(index, segment),
            }));
        }

        if job.running {
            job.listeners.push(sender);
        } else {
            // A job that has already ended ends the stream at once, with its
            // outcome rather than a hang.
            let event = match job.stage.as_str() {
                "finished" => json!({
                    "kind": "finished",
                    "jobId": job.id,
                    "stage": "finished",
                    "percent": 100.0,
                    "outputPath": job.output_path,
                }),
                "failed" => json!({
                    "kind": "failed",
                    "jobId": job.id,
                    "stage": "failed",
                    "error": job.error,
                }),
                _ => json!({ "kind": "cancelled", "jobId": job.id, "stage": "cancelled" }),
            };
            sink.value(event);
            sink.end();
            return Ok(());
        }
    }

    loop {
        if sink.is_cancelled() {
            return Ok(());
        }
        match receiver.recv_timeout(TICK) {
            Ok(event) => {
                let terminal = matches!(
                    event.get("kind").and_then(|k| k.as_str()),
                    Some("finished") | Some("failed") | Some("cancelled")
                );
                sink.value(event);
                if terminal {
                    sink.end();
                    return Ok(());
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                sink.end();
                return Ok(());
            }
        }
    }
}

fn save_text(app: &Arc<App>, handle: &AppHandle, input: &Value) -> ProcedureResult {
    let timestamps = input
        .get("timestamps")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let source = text(input, "source").map(PathBuf::from);
    let segments = app.job.lock().unwrap().segments.clone();

    let body = if timestamps {
        segments
            .iter()
            .map(|s| format!("[{} - {}] {}", domain::clock(s.start), domain::clock(s.end), s.text))
            .collect::<Vec<_>>()
            .join("\r\n")
    } else {
        segments
            .iter()
            .map(|s| s.text.clone())
            .collect::<Vec<_>>()
            .join("\r\n")
    };

    let target = match text(input, "path").map(PathBuf::from) {
        Some(path) => path,
        None => {
            let suggested = source
                .as_ref()
                .and_then(|p| p.file_stem())
                .map(|s| format!("{}.txt", s.to_string_lossy()))
                .unwrap_or_else(|| "transcript.txt".to_string());
            let picked = handle
                .dialog()
                .file()
                .set_file_name(&suggested)
                .add_filter("Text", &["txt"])
                .blocking_save_file();
            let Some(picked) = picked else {
                return Ok(json!({ "cancelled": true }));
            };
            picked
                .into_path()
                .map_err(|e| WireError::new("BAD_REQUEST", e.to_string()))?
        }
    };

    let transcript = vtt_core::domain::Transcript {
        segments,
        language: app.job.lock().unwrap().language.clone(),
    };
    // The app's own convention for a text file (BOM and CRLF, so Notepad reads
    // it as it should) lives in the core; the timestamped variant is written here.
    let written = if timestamps {
        std::fs::write(&target, format!("\u{feff}{body}\r\n"))
            .map_err(|e| WireError::new("SAVE_FAILED", e.to_string()))
    } else {
        app.service
            .save_text(&target, &transcript)
            .map_err(|e| WireError::new("SAVE_FAILED", e.to_string()))
    };
    written?;
    Ok(json!({ "path": target.to_string_lossy() }))
}

fn save_audio(app: &Arc<App>, handle: &AppHandle, input: &Value) -> ProcedureResult {
    let from = match text(input, "path").map(PathBuf::from) {
        Some(path) => path,
        None => match app.last_audio.lock().unwrap().clone() {
            Some(path) => path,
            None => return Ok(json!({ "cancelled": true })),
        },
    };
    let suggested = from
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "audio.wav".to_string());
    let picked = handle
        .dialog()
        .file()
        .set_file_name(&suggested)
        .blocking_save_file();
    let Some(picked) = picked else {
        return Ok(json!({ "cancelled": true }));
    };
    let target = picked
        .into_path()
        .map_err(|e| WireError::new("BAD_REQUEST", e.to_string()))?;
    app.service
        .save_audio(&from, &target)
        .map_err(|e| WireError::new("SAVE_FAILED", e.to_string()))?;
    Ok(json!({ "path": target.to_string_lossy() }))
}
