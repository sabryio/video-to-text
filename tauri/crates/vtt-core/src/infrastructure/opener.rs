//! The desktop's file manager, asked to show a folder.

use std::path::Path;

use crate::application::{Error, Opener};

/// Opens folders with the desktop's own tool: explorer on Windows, open on
/// macOS, xdg-open on Linux. No shell is involved, so a path with spaces or
/// Arabic in it is passed as one argument.
pub struct DesktopOpener;

impl Opener for DesktopOpener {
    fn open_folder(&self, path: &Path) -> Result<(), Error> {
        let folder = if path.is_dir() {
            path.to_path_buf()
        } else {
            path.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| path.to_path_buf())
        };
        let (program, args): (&str, Vec<std::ffi::OsString>) = if cfg!(windows) {
            ("explorer", vec![folder.into_os_string()])
        } else if cfg!(target_os = "macos") {
            ("open", vec![folder.into_os_string()])
        } else {
            ("xdg-open", vec![folder.into_os_string()])
        };
        std::process::Command::new(program)
            .args(args)
            .spawn()
            .map(|_| ())
            .map_err(|e| Error::Failed(format!("تعذر فتح المجلد: {e}")))
    }
}
