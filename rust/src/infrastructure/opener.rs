//! The desktop's file manager, asked to show a folder.

use std::path::Path;

use crate::application::{Error, Opener};

/// Opens folders with xdg-open, which is what a Linux desktop uses.
pub struct DesktopOpener;

impl Opener for DesktopOpener {
    fn open_folder(&self, path: &Path) -> Result<(), Error> {
        let folder = if path.is_dir() {
            path.to_path_buf()
        } else {
            path.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| path.to_path_buf())
        };
        std::process::Command::new("xdg-open")
            .arg(folder)
            .spawn()
            .map(|_| ())
            .map_err(|e| Error::Failed(format!("تعذر فتح المجلد: {e}")))
    }
}
