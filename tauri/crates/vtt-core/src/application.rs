//! The application: the two things the app does, over ports the infrastructure
//! implements. It knows the order of the work, not how any of it is done, and
//! it does not know a window exists.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::domain::{self, Format, Mode, Quality, Segment, Transcript};

/// What the prober found out about a file.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Media {
    pub duration_seconds: f64,
    pub width: u32,
    pub height: u32,
    pub video_codec: String,
    pub audio_codec: String,
}

impl Media {
    /// The facts row the window shows: 1:42 · 1280x720 · h264 · aac.
    pub fn facts(&self) -> String {
        let mut parts: Vec<String> = Vec::new();
        if self.duration_seconds > 0.0 {
            parts.push(domain::clock(self.duration_seconds));
        }
        if self.width > 0 && self.height > 0 {
            parts.push(format!("{}x{}", self.width, self.height));
        }
        if !self.video_codec.is_empty() {
            parts.push(self.video_codec.clone());
        }
        if !self.audio_codec.is_empty() {
            parts.push(self.audio_codec.clone());
        }
        parts.join(" · ")
    }
}

/// The choices a job runs with.
#[derive(Clone, Debug)]
pub struct Options {
    pub mode: Mode,
    pub format: Format,
    pub quality: Quality,
    pub model: String,
    pub language: String,
}

/// What a finished job produced. The audio stays readable until the caller
/// runs `cleanup`, so the window can offer to save a copy of it.
pub struct Job {
    pub audio_path: Option<PathBuf>,
    pub text_path: Option<PathBuf>,
    pub transcript: Transcript,
    pub cleanup: Option<Box<dyn FnOnce() + Send>>,
}

impl std::fmt::Debug for Job {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Job")
            .field("audio_path", &self.audio_path)
            .field("text_path", &self.text_path)
            .field("transcript", &self.transcript)
            .finish()
    }
}

/// Why a job could not run.
#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    Media(domain::MediaError),
    NoEngine,
    NoAudio,
    Failed(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Media(e) => write!(f, "{e}"),
            Error::NoEngine => write!(f, "لا يوجد محرك نسخ مثبت على هذا الجهاز"),
            Error::NoAudio => write!(f, "لا يوجد صوت محفوظ من هذا التشغيل"),
            Error::Failed(why) => write!(f, "{why}"),
        }
    }
}

impl From<domain::MediaError> for Error {
    fn from(value: domain::MediaError) -> Self {
        Error::Media(value)
    }
}

/// Turns any video or audio file into a 16 kHz mono WAV, or an MP3.
pub trait AudioExtractor: Send + Sync {
    fn extract(
        &self,
        source: &Path,
        target: &Path,
        format: Format,
        quality: Quality,
        progress: &mut dyn FnMut(f64),
    ) -> Result<(), Error>;
}

/// Reads what a file holds, so the window can show it before the work.
pub trait Probe: Send + Sync {
    fn info(&self, path: &Path) -> Result<Media, Error>;
}

/// One transcription engine, pushing each segment as soon as it is ready.
pub trait Transcriber: Send + Sync {
    fn transcribe(
        &self,
        audio: &Path,
        model: &str,
        language: &str,
        on_segment: &mut dyn FnMut(Segment),
        progress: &mut dyn FnMut(f64),
    ) -> Result<Transcript, Error>;
}

/// Saves what the app makes: text with the app's own conventions, and copies
/// of the files it produced along the way.
pub trait Files: Send + Sync {
    fn write_text(&self, path: &Path, text: &str) -> Result<(), Error>;
    fn copy_file(&self, from: &Path, to: &Path) -> Result<(), Error>;
}

/// Shows a folder in the desktop's file manager. The window asks for this; it
/// does not run the desktop's tools itself.
pub trait Opener: Send + Sync {
    fn open_folder(&self, path: &Path) -> Result<(), Error>;
}

/// Hands out a scratch path for the extracted audio.
pub trait Workspace: Send + Sync {
    /// The path for the audio of `stem`, and the function that removes
    /// everything the job made when the caller is done with it.
    fn audio_path(&self, stem: &str, format: Format) -> Result<(PathBuf, Box<dyn FnOnce() + Send>), Error>;
}

/// The use cases. Nothing here knows a window exists.
pub struct Service {
    probe: Arc<dyn Probe>,
    extractor: Arc<dyn AudioExtractor>,
    engine: Option<Arc<dyn Transcriber>>,
    files: Arc<dyn Files>,
    workspace: Arc<dyn Workspace>,
    opener: Arc<dyn Opener>,
}

impl Service {
    pub fn new(
        probe: Arc<dyn Probe>,
        extractor: Arc<dyn AudioExtractor>,
        engine: Option<Arc<dyn Transcriber>>,
        files: Arc<dyn Files>,
        workspace: Arc<dyn Workspace>,
        opener: Arc<dyn Opener>,
    ) -> Self {
        Self { probe, extractor, engine, files, workspace, opener }
    }

    /// Whether transcription can run at all here.
    pub fn engine_available(&self) -> bool {
        self.engine.is_some()
    }

    /// Reads a file's facts, refusing what the app cannot read.
    pub fn inspect(&self, path: &Path) -> Result<Media, Error> {
        domain::check(path)?;
        self.probe.info(path)
    }

    /// Does the job: extract the audio, and in transcribe mode transcribe it
    /// and save the text. Segments and progress are reported as they happen.
    pub fn run(
        &self,
        source: &Path,
        opts: &Options,
        on_stage: &mut dyn FnMut(&str),
        on_progress: &mut dyn FnMut(f64),
        on_segment: &mut dyn FnMut(Segment),
    ) -> Result<Job, Error> {
        domain::check(source)?;
        if opts.mode == Mode::Transcribe && self.engine.is_none() {
            return Err(Error::NoEngine);
        }

        let stem = source
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("audio");
        let (audio, cleanup) = self.workspace.audio_path(stem, opts.format)?;

        on_stage("استخراج الصوت");
        if let Err(err) = self.extractor.extract(source, &audio, opts.format, opts.quality, on_progress) {
            cleanup();
            return Err(err);
        }

        let mut done = Job {
            audio_path: Some(audio.clone()),
            text_path: None,
            transcript: Transcript::default(),
            cleanup: Some(cleanup),
        };

        if opts.mode == Mode::AudioOnly {
            return Ok(done);
        }

        on_stage("نسخ النص");
        let engine = self.engine.as_ref().expect("checked above");
        match engine.transcribe(&audio, &opts.model, &opts.language, on_segment, on_progress) {
            Ok(transcript) => done.transcript = transcript,
            Err(err) => {
                if let Some(cleanup) = done.cleanup.take() {
                    cleanup();
                }
                return Err(err);
            }
        }
        Ok(done)
    }

    /// Shows the folder holding a result in the desktop's file manager.
    pub fn open_folder(&self, path: &Path) -> Result<(), Error> {
        self.opener.open_folder(path)
    }

    /// Writes the transcript where the user says.
    pub fn save_text(&self, path: &Path, transcript: &Transcript) -> Result<(), Error> {
        self.files.write_text(path, &transcript.text())
    }

    /// Copies the audio a job extracted to where the user says.
    pub fn save_audio(&self, from: &Path, to: &Path) -> Result<(), Error> {
        if from.as_os_str().is_empty() {
            return Err(Error::NoAudio);
        }
        self.files.copy_file(from, to)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    struct FakeProbe;
    impl Probe for FakeProbe {
        fn info(&self, _path: &Path) -> Result<Media, Error> {
            Ok(Media {
                duration_seconds: 11.0,
                width: 640,
                height: 360,
                video_codec: "h264".into(),
                audio_codec: "aac".into(),
            })
        }
    }

    struct FakeExtractor {
        calls: Arc<AtomicUsize>,
        fail: bool,
    }
    impl AudioExtractor for FakeExtractor {
        fn extract(
            &self,
            _source: &Path,
            target: &Path,
            _format: Format,
            _quality: Quality,
            progress: &mut dyn FnMut(f64),
        ) -> Result<(), Error> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if self.fail {
                return Err(Error::Failed("ffmpeg said no".into()));
            }
            std::fs::write(target, b"RIFF").map_err(|e| Error::Failed(e.to_string()))?;
            progress(1.0);
            Ok(())
        }
    }

    struct FakeEngine {
        segments: Vec<Segment>,
    }
    impl Transcriber for FakeEngine {
        fn transcribe(
            &self,
            _audio: &Path,
            _model: &str,
            _language: &str,
            on_segment: &mut dyn FnMut(Segment),
            progress: &mut dyn FnMut(f64),
        ) -> Result<Transcript, Error> {
            for segment in &self.segments {
                on_segment(segment.clone());
            }
            progress(1.0);
            Ok(Transcript { segments: self.segments.clone(), language: "en".into() })
        }
    }

    #[derive(Default)]
    struct FakeFiles {
        text: Mutex<String>,
        copied: Mutex<Vec<(PathBuf, PathBuf)>>,
    }
    impl Files for FakeFiles {
        fn write_text(&self, _path: &Path, text: &str) -> Result<(), Error> {
            *self.text.lock().unwrap() = text.to_string();
            Ok(())
        }
        fn copy_file(&self, from: &Path, to: &Path) -> Result<(), Error> {
            self.copied.lock().unwrap().push((from.to_path_buf(), to.to_path_buf()));
            Ok(())
        }
    }

    struct FakeOpener;
    impl Opener for FakeOpener {
        fn open_folder(&self, _path: &Path) -> Result<(), Error> {
            Ok(())
        }
    }

    struct FakeWorkspace {
        root: PathBuf,
        cleaned: Arc<AtomicUsize>,
    }
    impl Workspace for FakeWorkspace {
        fn audio_path(
            &self,
            stem: &str,
            format: Format,
        ) -> Result<(PathBuf, Box<dyn FnOnce() + Send>), Error> {
            std::fs::create_dir_all(&self.root).map_err(|e| Error::Failed(e.to_string()))?;
            let path = self.root.join(format!("{stem}.{}", format.extension()));
            let cleaned = self.cleaned.clone();
            let root = self.root.clone();
            Ok((
                path,
                Box::new(move || {
                    cleaned.fetch_add(1, Ordering::SeqCst);
                    let _ = std::fs::remove_dir_all(&root);
                }),
            ))
        }
    }

    fn service(engine: Option<Arc<dyn Transcriber>>, extractor_fails: bool) -> (Arc<Service>, Arc<FakeFiles>, Arc<AtomicUsize>) {
        let root = std::env::temp_dir().join(format!("v2t-test-{}", std::process::id()));
        let cleaned = Arc::new(AtomicUsize::new(0));
        let files = Arc::new(FakeFiles::default());
        let svc = Arc::new(Service::new(
            Arc::new(FakeProbe),
            Arc::new(FakeExtractor { calls: Arc::new(AtomicUsize::new(0)), fail: extractor_fails }),
            engine,
            files.clone(),
            Arc::new(FakeWorkspace { root, cleaned: cleaned.clone() }),
            Arc::new(FakeOpener),
        ));
        (svc, files, cleaned)
    }

    fn opts(mode: Mode) -> Options {
        Options { mode, format: Format::Wav, quality: Quality::Standard, model: "tiny".into(), language: String::new() }
    }

    // The use cases run with nothing but fakes: no window, no ffmpeg, no
    // engine binary. That is the point of the seam.
    #[test]
    fn transcribe_reports_segments_and_keeps_the_audio_for_saving() {
        let engine = Arc::new(FakeEngine {
            segments: vec![Segment { start: 0.0, end: 2.0, text: "hello".into() }],
        });
        let (svc, files, cleaned) = service(Some(engine), false);
        let source = std::env::temp_dir().join("clip.mp4");
        std::fs::write(&source, b"x").unwrap();

        let mut stages = Vec::new();
        let mut segments = Vec::new();
        let result = svc
            .run(
                &source,
                &opts(Mode::Transcribe),
                &mut |stage| stages.push(stage.to_string()),
                &mut |_p| {},
                &mut |s| segments.push(s),
            )
            .expect("job runs");

        assert_eq!(stages, vec!["استخراج الصوت", "نسخ النص"]);
        assert_eq!(segments.len(), 1);
        assert_eq!(result.transcript.segments[0].text, "hello");
        assert!(result.audio_path.is_some());
        // The audio is still there for the window to save, and the scratch
        // directory is only removed when the caller says so.
        assert_eq!(cleaned.load(Ordering::SeqCst), 0);
        let audio = result.audio_path.clone().unwrap();
        svc.save_audio(&audio, Path::new("/tmp/out.wav")).unwrap();
        assert_eq!(files.copied.lock().unwrap().len(), 1);
        (result.cleanup.unwrap())();
        assert_eq!(cleaned.load(Ordering::SeqCst), 1);
        let _ = std::fs::remove_file(source);
    }

    #[test]
    fn audio_only_stops_after_the_audio() {
        let (svc, _files, _cleaned) = service(None, false);
        let source = std::env::temp_dir().join("clip2.mp3");
        std::fs::write(&source, b"x").unwrap();
        let result = svc
            .run(&source, &opts(Mode::AudioOnly), &mut |_s| {}, &mut |_p| {}, &mut |_s| {})
            .expect("job runs");
        assert!(result.transcript.is_empty());
        assert!(result.audio_path.unwrap().to_string_lossy().ends_with(".wav"));
        let _ = std::fs::remove_file(source);
    }

    #[test]
    fn transcribing_without_an_engine_says_so() {
        let (svc, _files, _cleaned) = service(None, false);
        let source = std::env::temp_dir().join("clip3.mp4");
        std::fs::write(&source, b"x").unwrap();
        let err = svc
            .run(&source, &opts(Mode::Transcribe), &mut |_s| {}, &mut |_p| {}, &mut |_s| {})
            .unwrap_err();
        assert_eq!(err, Error::NoEngine);
        let _ = std::fs::remove_file(source);
    }

    #[test]
    fn a_failed_extraction_leaves_nothing_behind() {
        let (svc, _files, cleaned) = service(None, true);
        let source = std::env::temp_dir().join("clip4.mp4");
        std::fs::write(&source, b"x").unwrap();
        assert!(svc
            .run(&source, &opts(Mode::AudioOnly), &mut |_s| {}, &mut |_p| {}, &mut |_s| {})
            .is_err());
        assert_eq!(cleaned.load(Ordering::SeqCst), 1);
        let _ = std::fs::remove_file(source);
    }

    #[test]
    fn an_unreadable_file_is_refused_before_any_work() {
        let (svc, _files, _cleaned) = service(None, false);
        let err = svc.inspect(Path::new("/tmp/notes.pdf")).unwrap_err();
        assert_eq!(err, Error::Media(domain::MediaError::Unsupported("pdf".into())));
    }

    #[test]
    fn facts_read_as_one_row() {
        let media = FakeProbe.info(Path::new("/tmp/a.mp4")).unwrap();
        assert_eq!(media.facts(), "0:11 · 640x360 · h264 · aac");
    }
}
