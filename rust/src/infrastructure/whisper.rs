//! whisper.cpp: the transcription engine, run as the whisper-cli binary the
//! box already has, and read line by line as it speaks.

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;

use crate::application::{Error, Transcriber};
use crate::domain::{self, Segment, Transcript};

/// The engine: a binary and the directory its ggml models live in.
pub struct Whisper {
    binary: PathBuf,
    models: PathBuf,
}

impl Whisper {
    /// Finds the engine, or nothing when this machine has none.
    pub fn discover() -> Option<Self> {
        let binary = which("whisper-cli").or_else(|| which("whisper-cpp"))?;
        let models = models_dir()?;
        Some(Self { binary, models })
    }

    pub fn new(binary: PathBuf, models: PathBuf) -> Self {
        Self { binary, models }
    }

    /// The model file for an id, when it is downloaded.
    pub fn model_path(&self, id: &str) -> Option<PathBuf> {
        let path = self.models.join(format!("ggml-{id}.bin"));
        path.is_file().then_some(path)
    }

    /// Which of the offered models are actually here.
    pub fn models_installed(&self) -> Vec<String> {
        domain::MODELS
            .iter()
            .filter(|m| self.model_path(m.id).is_some())
            .map(|m| m.id.to_string())
            .collect()
    }
}

impl Transcriber for Whisper {
    fn transcribe(
        &self,
        audio: &Path,
        model: &str,
        language: &str,
        on_segment: &mut dyn FnMut(Segment),
        progress: &mut dyn FnMut(f64),
    ) -> Result<Transcript, Error> {
        let model_path = self
            .model_path(model)
            .ok_or_else(|| Error::Failed(format!("النموذج {model} غير محمّل")))?;

        let mut command = Command::new(&self.binary);
        // -ml and -sow keep the engine from folding a whole 30 second window
        // into one block, which is how the original's faster-whisper reads.
        command.args(["-m"]).arg(&model_path).args(["-f"]).arg(audio);
        command.args(["-pp", "-otxt", "-ml", "64", "-sow"]);
        if !language.is_empty() {
            command.args(["-l", language]);
        }
        let mut child = command
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| Error::Failed(format!("تعذر تشغيل المحرك: {e}")))?;

        let (tx, rx) = mpsc::channel::<Line>();
        for stream in [
            child.stdout.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>),
            child.stderr.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>),
        ]
        .into_iter()
        .flatten()
        {
            let tx = tx.clone();
            thread::spawn(move || {
                for line in BufReader::new(stream).lines().map_while(Result::ok) {
                    if tx.send(Line::Text(line)).is_err() {
                        break;
                    }
                }
                let _ = tx.send(Line::Closed);
            });
        }
        drop(tx);

        let mut transcript = Transcript::default();
        let mut closed = 0;
        while closed < 2 {
            match rx.recv() {
                Ok(Line::Text(line)) => {
                    if let Some(pct) = progress_percent(&line) {
                        progress(pct);
                        continue;
                    }
                    if let Some(segment) = parse_segment(&line) {
                        transcript.segments.push(segment.clone());
                        on_segment(segment);
                    }
                }
                Ok(Line::Closed) => closed += 1,
                Err(_) => break,
            }
        }

        let status = child.wait().map_err(|e| Error::Failed(e.to_string()))?;
        if !status.success() {
            return Err(Error::Failed("توقف المحرك قبل أن ينتهي".into()));
        }
        progress(1.0);
        Ok(transcript)
    }
}

enum Line {
    Text(String),
    Closed,
}

/// The progress whisper.cpp prints: `whisper_print_progress_callback: progress = 25%`.
fn progress_percent(line: &str) -> Option<f64> {
    let at = line.find("progress =")?;
    let rest = line[at + "progress =".len()..].trim();
    let number: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    number.parse::<f64>().ok().map(|pct| pct / 100.0)
}

/// A segment line: `[00:00:00.000 --> 00:00:11.000]   the words`.
fn parse_segment(line: &str) -> Option<Segment> {
    let line = line.trim();
    let rest = line.strip_prefix('[')?;
    let (times, text) = rest.split_once(']')?;
    let (start, end) = times.split_once("-->")?;
    Some(Segment {
        start: seconds(start.trim())?,
        end: seconds(end.trim())?,
        text: text.trim().to_string(),
    })
}

fn seconds(stamp: &str) -> Option<f64> {
    let mut parts = stamp.split([':', ',', '.']);
    let hours: f64 = parts.next()?.parse().ok()?;
    let minutes: f64 = parts.next()?.parse().ok()?;
    let seconds: f64 = parts.next()?.parse().ok()?;
    let fraction: f64 = parts.next().and_then(|f| f.parse().ok()).unwrap_or(0.0);
    Some(hours * 3600.0 + minutes * 60.0 + seconds + fraction / 1000.0)
}

/// Finds a binary on PATH, with the extension the platform gives executables.
fn which(name: &str) -> Option<PathBuf> {
    let name = if cfg!(windows) && !name.ends_with(".exe") {
        format!("{name}.exe")
    } else {
        name.to_string()
    };
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(&name))
        .find(|candidate| candidate.is_file())
}

/// Where the models live: V2T_MODELS, then the usual whisper.cpp places.
fn models_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("V2T_MODELS") {
        let dir = PathBuf::from(dir);
        if dir.is_dir() {
            return Some(dir);
        }
    }
    // Windows has no HOME by default; USERPROFILE is the same thing there.
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)?;
    for candidate in [
        home.join(".cache").join("whisper.cpp"),
        home.join(".local").join("share").join("whisper.cpp"),
        std::env::temp_dir().join("whisper.cpp").join("models"),
    ] {
        if candidate.is_dir() {
            return Some(candidate);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_segment_line_is_read_the_way_whisper_prints_it() {
        let segment = parse_segment("[00:00:11.000 --> 00:00:13.480]   And so, my fellow Americans").unwrap();
        assert_eq!(segment.start, 11.0);
        assert!((segment.end - 13.48).abs() < 1e-9);
        assert_eq!(segment.text, "And so, my fellow Americans");
    }

    #[test]
    fn a_long_segment_line_keeps_its_hours() {
        let segment = parse_segment("[01:02:03.500 --> 01:02:05.000] نص").unwrap();
        assert!((segment.start - 3723.5).abs() < 1e-9);
    }

    #[test]
    fn other_lines_are_not_segments() {
        assert!(parse_segment("whisper_init_from_file_with_params_no_state: loading model").is_none());
        assert!(parse_segment("[not a time] words").is_none());
    }

    #[test]
    fn the_progress_line_is_read() {
        let line = "whisper_print_progress_callback: progress = 45%";
        assert_eq!(progress_percent(line), Some(0.45));
        assert_eq!(progress_percent("nothing here"), None);
    }
}
