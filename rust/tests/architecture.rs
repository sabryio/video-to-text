//! The layering rule, enforced rather than described: the domain and the use
//! cases must not mention the window toolkit, and the UI must not run ffmpeg
//! or whisper itself. This is the Rust equivalent of the Go version's
//! architecture_test.go, which asks `go list -deps` the same question.

use std::fs;
use std::path::Path;

fn source(relative: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(relative);
    fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

#[test]
fn the_domain_and_the_use_cases_know_nothing_about_the_window() {
    for file in ["src/domain.rs", "src/application.rs"] {
        let text = source(file);
        for forbidden in ["gpui", "x11", "winit", "Window"] {
            assert!(
                !text.contains(forbidden),
                "{file} mentions {forbidden}, so the framework has leaked into the core"
            );
        }
    }
}

#[test]
fn the_ui_does_not_run_the_tools_itself() {
    let text = source("src/ui.rs");
    // The window may name the tools in what it says to the user; it may not
    // run them. Spawning processes and building engine commands are the
    // infrastructure's work.
    for forbidden in ["Command::new", "std::process", "whisper-cli"] {
        assert!(
            !text.contains(forbidden),
            "src/ui.rs mentions {forbidden}, so the adapter is doing infrastructure's work"
        );
    }
}

#[test]
fn the_infrastructure_does_not_draw() {
    for file in [
        "src/infrastructure/ffmpeg.rs",
        "src/infrastructure/whisper.rs",
        "src/infrastructure/files.rs",
    ] {
        assert!(
            !source(file).contains("gpui"),
            "{file} imports the toolkit, so it cannot be tested without a window"
        );
    }
}
