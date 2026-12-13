//! The files the app writes, and the scratch space it writes them in.

use std::fs;
use std::path::{Path, PathBuf};

use crate::application::{Error, Files, Workspace};
use crate::domain::Format;

/// Writes text the way the original app does: UTF-8 with a byte order mark
/// and CRLF line endings, so Arabic reads correctly in Notepad on Windows.
pub struct LocalFiles;

impl Files for LocalFiles {
    fn write_text(&self, path: &Path, text: &str) -> Result<(), Error> {
        let normalised = text.replace("\r\n", "\n").replace('\n', "\r\n");
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice(normalised.as_bytes());
        fs::write(path, bytes).map_err(|e| Error::Failed(e.to_string()))
    }

    fn copy_file(&self, from: &Path, to: &Path) -> Result<(), Error> {
        fs::copy(from, to).map(|_| ()).map_err(|e| Error::Failed(e.to_string()))
    }
}

/// A scratch directory per job. The audio it holds outlives the job so the
/// window can offer to save it, and the whole directory goes when the caller
/// says the job's files are no longer wanted.
pub struct TempDir {
    root: PathBuf,
}

impl TempDir {
    pub fn new() -> Self {
        Self { root: std::env::temp_dir() }
    }

    pub fn in_dir(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }
}

impl Default for TempDir {
    fn default() -> Self {
        Self::new()
    }
}

impl Workspace for TempDir {
    fn audio_path(
        &self,
        stem: &str,
        format: Format,
    ) -> Result<(PathBuf, Box<dyn FnOnce() + Send>), Error> {
        let name = format!(
            "video-to-text-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        );
        let dir = self.root.join(name);
        fs::create_dir_all(&dir).map_err(|e| Error::Failed(e.to_string()))?;
        let stem = if stem.is_empty() { "audio" } else { stem };
        let path = dir.join(format!("{stem}.{}", format.extension()));
        let root = dir.clone();
        Ok((
            path,
            Box::new(move || {
                let _ = fs::remove_dir_all(&root);
            }),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_saved_with_a_bom_and_crlf() {
        let dir = std::env::temp_dir().join("v2t-files-test");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("out.txt");
        LocalFiles.write_text(&path, "أهلا\nworld\n").unwrap();
        let bytes = fs::read(&path).unwrap();
        assert_eq!(&bytes[..3], &[0xEF, 0xBB, 0xBF]);
        assert!(bytes.windows(2).any(|w| w == b"\r\n".as_slice()));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_scratch_audio_is_kept_until_the_caller_drops_it() {
        let root = std::env::temp_dir().join("v2t-workspace-test");
        let workspace = TempDir::in_dir(&root);
        let (audio, cleanup) = workspace.audio_path("clip", Format::Mp3).unwrap();
        assert!(audio.to_string_lossy().ends_with("clip.mp3"));
        fs::write(&audio, b"ID3").unwrap();
        assert!(audio.is_file());
        cleanup();
        assert!(!audio.exists());
        let _ = fs::remove_dir_all(&root);
    }
}
