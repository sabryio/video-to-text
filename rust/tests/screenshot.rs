//! Renders the window headlessly, with GPUI's own renderer, to a PNG.
//!
//! This exists because this machine cannot show the window on a screen: GPUI
//! opens a 32-bit ARGB window and no GPU backend here can make a surface for
//! that visual. Rendering off-screen has no such mismatch, and it draws the
//! same element tree the window draws.

#![cfg(target_os = "linux")]

use std::sync::Arc;

use gpui::{px, size, AppContext, HeadlessAppContext};

use video2text::application::Service;
use video2text::infrastructure::{DesktopOpener, Ffmpeg, LocalFiles, TempDir};
use video2text::ui::Screen;

#[test]
fn the_window_renders_to_an_image() {
    let text_system = Arc::new(gpui_renderer_wgpu::CosmicTextSystem::new("Noto Sans"));
    let mut cx = HeadlessAppContext::with_platform(text_system, Arc::new(()), || {
        gpui_platform::current_headless_renderer()
    });

    let ffmpeg = Arc::new(Ffmpeg::default());
    let service = Arc::new(Service::new(
        ffmpeg.clone(),
        ffmpeg,
        None,
        Arc::new(LocalFiles),
        Arc::new(TempDir::new()),
        Arc::new(DesktopOpener),
    ));

    let window = cx
        .open_window(size(px(1180.0), px(800.0)), move |_window, cx| {
            cx.new(|_| Screen::new(service.clone(), "ffmpeg فقط".to_string(), Vec::new()))
        })
        .expect("open a headless window");

    cx.run_until_parked();
    let image = cx.capture_screenshot(window.into()).expect("render the window");

    std::fs::create_dir_all("screenshots").expect("screenshots directory");
    image.save("screenshots/window.png").expect("write the png");
    println!("wrote screenshots/window.png ({}x{})", image.width(), image.height());
}
