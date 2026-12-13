//! The tools this machine has: ffmpeg for the audio, whisper.cpp for the
//! speech, and the files the app writes. Everything here implements a port the
//! application defines.

pub mod ffmpeg;
pub mod files;
pub mod opener;
pub mod whisper;

pub use ffmpeg::Ffmpeg;
pub use files::{LocalFiles, TempDir};
pub use opener::DesktopOpener;
pub use whisper::Whisper;
