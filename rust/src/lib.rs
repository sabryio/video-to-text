//! فيديو إلى نص: a native Rust rewrite of the video-to-text app, drawn with
//! GPUI.
//!
//! The arrow points one way:
//!
//! ```text
//! domain  <-  application  <-  infrastructure
//!                         <-  ui  <-  main
//! ```
//!
//! `domain` knows media and transcripts. `application` knows the order of the
//! work and the ports it needs, and nothing about a window. `infrastructure`
//! implements those ports with ffmpeg and whisper.cpp. `ui` draws, and knows
//! nothing about how any of the work is done.

pub mod application;
pub mod domain;
pub mod infrastructure;
pub mod ui;
