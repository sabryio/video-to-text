//! The core of the app: what it knows and the order of the work, with no window
//! and no toolkit.
//!
//! ```text
//! domain  <-  application  <-  infrastructure
//! ```
//!
//! `domain` knows media and transcripts. `application` knows the order of the
//! work and the ports it needs. `infrastructure` implements those ports with
//! ffmpeg and whisper.cpp. The Tauri shell above this crate is the only place
//! that knows a window exists - which is what makes this crate the part that can
//! be built and tested on a machine with no webview at all.
//!
//! The three layers came from the GPUI rewrite on the `rust/gpui` branch,
//! unchanged: the same domain, the same use cases, the same tools. What is new
//! here is the crate boundary, because a Tauri app is a library plus a binary and
//! the core has to be testable without either.

pub mod application;
pub mod domain;
pub mod infrastructure;
