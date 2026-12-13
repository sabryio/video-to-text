//! ffmpeg and ffprobe: the prober and the audio extractor.

use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Command, Stdio};

use crate::application::{AudioExtractor, Error, Media, Probe};
use crate::domain::{Format, Quality};

/// The system ffmpeg, found on PATH.
pub struct Ffmpeg {
    binary: String,
    prober: String,
}

impl Default for Ffmpeg {
    fn default() -> Self {
        Self::new("ffmpeg", "ffprobe")
    }
}

impl Ffmpeg {
    pub fn new(binary: &str, prober: &str) -> Self {
        Self { binary: binary.into(), prober: prober.into() }
    }

    /// Reads one key=value fact from ffprobe, for a stream or the container.
    fn probe_value(&self, path: &Path, stream: &str, entries: &str, key: &str) -> Option<String> {
        let output = Command::new(&self.prober)
            .args(["-v", "error", "-select_streams", stream, "-show_entries", entries])
            .args(["-of", "default=noprint_wrappers=1"])
            .arg(path)
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&output.stdout);
        for line in text.lines() {
            if let Some((name, value)) = line.split_once('=') {
                if name.trim() == key {
                    return Some(value.trim().to_string());
                }
            }
        }
        None
    }

    /// The container duration in seconds, used for the progress bar.
    pub fn duration_seconds(&self, path: &Path) -> Option<f64> {
        self.probe_value(path, "", "format=duration", "duration")
            .and_then(|v| v.parse::<f64>().ok())
    }
}

impl Probe for Ffmpeg {
    fn info(&self, path: &Path) -> Result<Media, Error> {
        let mut media = Media {
            duration_seconds: self.duration_seconds(path).unwrap_or(0.0),
            width: self
                .probe_value(path, "v:0", "stream=width", "width")
                .and_then(|v| v.parse().ok())
                .unwrap_or(0),
            height: self
                .probe_value(path, "v:0", "stream=height", "height")
                .and_then(|v| v.parse().ok())
                .unwrap_or(0),
            video_codec: self
                .probe_value(path, "v:0", "stream=codec_name", "codec_name")
                .unwrap_or_default(),
            audio_codec: self
                .probe_value(path, "a:0", "stream=codec_name", "codec_name")
                .unwrap_or_default(),
        };
        if media.audio_codec.is_empty() && media.video_codec.is_empty() {
            return Err(Error::Failed("لا يوجد صوت ولا صورة في هذا الملف".into()));
        }
        media.duration_seconds = media.duration_seconds.max(0.0);
        Ok(media)
    }
}

impl AudioExtractor for Ffmpeg {
    fn extract(
        &self,
        source: &Path,
        target: &Path,
        format: Format,
        quality: Quality,
        progress: &mut dyn FnMut(f64),
    ) -> Result<(), Error> {
        let total = self.duration_seconds(source).unwrap_or(0.0);
        let mut command = Command::new(&self.binary);
        command.args(["-y", "-nostdin", "-i"]).arg(source);
        command.args(["-vn", "-ac", "1", "-ar", "16000"]);
        match format {
            Format::Wav => command.args(["-c:a", "pcm_s16le"]),
            Format::Mp3 => command.args(quality.mp3_args()),
        };
        command.args(["-progress", "pipe:1", "-loglevel", "error"]).arg(target);

        let mut child = command
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| Error::Failed(format!("تعذر تشغيل ffmpeg: {e}")))?;

        if let Some(stdout) = child.stdout.take() {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Some(value) = line.strip_prefix("out_time_ms=") {
                    if let Ok(micros) = value.trim().parse::<f64>() {
                        if total > 0.0 {
                            progress((micros / 1_000_000.0 / total).clamp(0.0, 1.0));
                        }
                    }
                }
            }
        }

        let output = child
            .wait_with_output()
            .map_err(|e| Error::Failed(e.to_string()))?;
        if !output.status.success() {
            let why = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(Error::Failed(if why.is_empty() {
                "فشل ffmpeg بلا رسالة".into()
            } else {
                why
            }));
        }
        progress(1.0);
        Ok(())
    }
}
