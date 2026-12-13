//! The domain: what the app knows about media and transcripts, with no
//! knowledge of ffmpeg, whisper, or any window toolkit.

use std::fmt;
use std::path::Path;

/// What the app does with a file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// Extract the audio and transcribe it.
    Transcribe,
    /// Extract the audio and stop.
    AudioOnly,
}

impl Mode {
    /// The label the window shows, in the order the switch reads.
    pub fn labels() -> [&'static str; 2] {
        ["نسخ النص", "استخراج الصوت"]
    }

    /// The mode at a switch position.
    pub fn at(index: usize) -> Self {
        if index == 1 {
            Mode::AudioOnly
        } else {
            Mode::Transcribe
        }
    }
}

/// The container the extracted audio is written in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Wav,
    Mp3,
}

impl Format {
    pub fn labels() -> [&'static str; 2] {
        ["WAV", "MP3"]
    }

    pub fn at(index: usize) -> Self {
        if index == 1 {
            Format::Mp3
        } else {
            Format::Wav
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Format::Wav => "wav",
            Format::Mp3 => "mp3",
        }
    }
}

/// The four MP3 quality steps the original app offers, best first.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Quality {
    Best,
    High,
    Standard,
    Low,
}

/// Every quality step, in the order the picker shows them.
pub const ALL_QUALITIES: [Quality; 4] = [Quality::Best, Quality::High, Quality::Standard, Quality::Low];

impl Quality {
    /// The Arabic label, as the original app words it.
    pub fn label(self) -> &'static str {
        match self {
            Quality::Best => "الأفضل",
            Quality::High => "عالية",
            Quality::Standard => "متوسطة",
            Quality::Low => "منخفضة",
        }
    }

    pub fn labels() -> Vec<&'static str> {
        ALL_QUALITIES.iter().map(|q| q.label()).collect()
    }

    pub fn at(index: usize) -> Self {
        ALL_QUALITIES.get(index).copied().unwrap_or(Quality::Standard)
    }

    /// The MP3 settings this step means: the best step is variable bitrate,
    /// the rest are explicit bitrates, which is how the original maps them.
    pub fn mp3_args(self) -> Vec<String> {
        match self {
            Quality::Best => vec!["-q:a".into(), "2".into()],
            Quality::High => vec!["-b:a".into(), "128k".into()],
            Quality::Standard => vec!["-b:a".into(), "64k".into()],
            Quality::Low => vec!["-b:a".into(), "32k".into()],
        }
    }
}

/// One transcription model the app can use.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Model {
    pub id: &'static str,
    pub label: &'static str,
}

/// The models the window offers, best last.
pub const MODELS: [Model; 5] = [
    Model { id: "tiny", label: "tiny" },
    Model { id: "base", label: "base" },
    Model { id: "small", label: "small" },
    Model { id: "medium", label: "medium" },
    Model { id: "large-v3", label: "large-v3" },
];

/// The model the app starts on.
pub const DEFAULT_MODEL: &str = "tiny";

pub fn model_labels() -> Vec<&'static str> {
    MODELS.iter().map(|m| m.label).collect()
}

pub fn model_id_at(index: usize) -> String {
    MODELS
        .get(index)
        .map(|m| m.id.to_string())
        .unwrap_or_else(|| DEFAULT_MODEL.to_string())
}

pub fn model_index(id: &str) -> usize {
    MODELS.iter().position(|m| m.id == id).unwrap_or(0)
}

/// A language the engine can be told to expect.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Language {
    pub code: &'static str,
    pub label: &'static str,
}

/// The languages the window offers: automatic first.
pub const LANGUAGES: [Language; 4] = [
    Language { code: "", label: "تلقائي" },
    Language { code: "ar", label: "العربية" },
    Language { code: "en", label: "الإنجليزية" },
    Language { code: "fr", label: "الفرنسية" },
];

pub fn language_labels() -> Vec<&'static str> {
    LANGUAGES.iter().map(|l| l.label).collect()
}

pub fn language_code_at(index: usize) -> String {
    LANGUAGES.get(index).map(|l| l.code.to_string()).unwrap_or_default()
}

pub fn language_index(code: &str) -> usize {
    LANGUAGES.iter().position(|l| l.code == code).unwrap_or(0)
}

/// The extensions the app accepts.
pub const VIDEO_EXTENSIONS: [&str; 7] = ["mp4", "mkv", "mov", "avi", "webm", "m4v", "flv"];
pub const AUDIO_EXTENSIONS: [&str; 6] = ["mp3", "wav", "m4a", "aac", "flac", "ogg"];

/// Why a file cannot be used.
#[derive(Debug, PartialEq, Eq)]
pub enum MediaError {
    NoExtension,
    Unsupported(String),
}

impl fmt::Display for MediaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            MediaError::NoExtension => write!(f, "الملف بلا امتداد، فلا أعرف نوعه"),
            MediaError::Unsupported(ext) => {
                write!(f, "صيغة غير مدعومة: {ext}")
            }
        }
    }
}

/// Check refuses what the app cannot read, before any work starts.
pub fn check(path: &Path) -> Result<(), MediaError> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .ok_or(MediaError::NoExtension)?;
    if VIDEO_EXTENSIONS.contains(&ext.as_str()) || AUDIO_EXTENSIONS.contains(&ext.as_str()) {
        Ok(())
    } else {
        Err(MediaError::Unsupported(ext))
    }
}

/// One piece of the transcript, as the engine reported it.
#[derive(Clone, Debug, PartialEq)]
pub struct Segment {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

impl Segment {
    /// The segment's start as a time: 0:00, 1:07, 12:03.
    pub fn clock(&self) -> String {
        clock(self.start)
    }
}

/// A time as the window shows it.
pub fn clock(seconds: f64) -> String {
    let total = seconds.round() as i64;
    format!("{}:{:02}", total / 60, total % 60)
}

/// What the engine said, whole.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Transcript {
    pub segments: Vec<Segment>,
    pub language: String,
}

impl Transcript {
    /// The transcript as one text, a segment per line, as the original saves it.
    pub fn text(&self) -> String {
        let mut out = String::new();
        for segment in &self.segments {
            out.push_str(&segment.text);
            out.push('\n');
        }
        out
    }

    pub fn is_empty(&self) -> bool {
        self.segments.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn check_accepts_video_and_audio() {
        assert!(check(Path::new("/tmp/a.mp4")).is_ok());
        assert!(check(Path::new("/tmp/a.MKV")).is_ok());
        assert!(check(Path::new("/tmp/a.mp3")).is_ok());
    }

    #[test]
    fn check_refuses_what_it_cannot_read() {
        assert_eq!(check(Path::new("/tmp/a.pdf")), Err(MediaError::Unsupported("pdf".into())));
        assert_eq!(check(Path::new("/tmp/noext")), Err(MediaError::NoExtension));
    }

    #[test]
    fn quality_steps_match_the_original_bitrates() {
        assert_eq!(Quality::Best.mp3_args(), vec!["-q:a", "2"]);
        assert_eq!(Quality::High.mp3_args(), vec!["-b:a", "128k"]);
        assert_eq!(Quality::Standard.mp3_args(), vec!["-b:a", "64k"]);
        assert_eq!(Quality::Low.mp3_args(), vec!["-b:a", "32k"]);
    }

    #[test]
    fn a_time_reads_as_a_time() {
        assert_eq!(clock(0.0), "0:00");
        assert_eq!(clock(11.4), "0:11");
        assert_eq!(clock(67.0), "1:07");
        assert_eq!(clock(723.0), "12:03");
    }

    #[test]
    fn transcript_text_is_one_line_per_segment() {
        let transcript = Transcript {
            segments: vec![
                Segment { start: 0.0, end: 1.0, text: "hello".into() },
                Segment { start: 1.0, end: 2.0, text: "world".into() },
            ],
            language: "en".into(),
        };
        assert_eq!(transcript.text(), "hello\nworld\n");
    }
}
