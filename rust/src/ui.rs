//! The adapter: the window, drawn with GPUI. It knows the use cases and the
//! domain's vocabulary, and nothing about ffmpeg or whisper.

use std::path::PathBuf;
use std::sync::mpsc::{Receiver, TryRecvError};
use std::sync::Arc;
use std::time::Duration;

use gpui::prelude::*;
use gpui::{
    div, px, rgb, rgba, App, Context, FontWeight, PathPromptOptions, Render, SharedString, Window,
};

use crate::application::{self, Media, Options, Service};
use crate::domain::{self, Format, Mode, Quality, Segment, Transcript};

const BG_TOP: u32 = 0x1a1035;
const BG_BOTTOM: u32 = 0x0b1024;
const CARD: u32 = 0x191a33;
const INK: u32 = 0xf2f5ff;
const ACCENT: u32 = 0x7c5cff;
const FAINT: u32 = 0x8b93b0;

/// What a running job reports back to the window.
enum Event {
    Stage(String),
    Progress(f64),
    Segment(Segment),
    Done(Result<application::Job, application::Error>),
}

/// The window's own state: the use cases, and what the user has chosen.
pub struct Screen {
    service: Arc<Service>,
    engine_line: String,
    models: Vec<String>,

    path: Option<PathBuf>,
    media: Media,
    mode_index: usize,
    format_index: usize,
    quality_index: usize,
    model_index: usize,
    language_index: usize,

    running: bool,
    progress: f32,
    stage: String,
    segments: Vec<Segment>,
    transcript: Transcript,
    audio: Option<PathBuf>,
    text: Option<PathBuf>,
    problem: Option<String>,
    note: Option<String>,

    /// Removes the last job's scratch files. The audio stays readable until
    /// the next job starts, so the window can offer to save a copy of it.
    cleanup: Option<Box<dyn FnOnce() + Send>>,
    events: Option<Receiver<Event>>,
}

impl Screen {
    pub fn new(service: Arc<Service>, engine_line: String, models: Vec<String>) -> Self {
        let model_index = models
            .iter()
            .position(|m| m == domain::DEFAULT_MODEL)
            .unwrap_or(0);
        Self {
            service,
            engine_line,
            models,
            path: None,
            media: Media::default(),
            mode_index: 0,
            format_index: 0,
            quality_index: 2,
            model_index,
            language_index: 0,
            running: false,
            progress: 0.0,
            stage: String::new(),
            segments: Vec::new(),
            transcript: Transcript::default(),
            audio: None,
            text: None,
            problem: None,
            note: None,
            cleanup: None,
            events: None,
        }
    }

    fn model(&self) -> String {
        self.models
            .get(self.model_index)
            .cloned()
            .unwrap_or_else(|| domain::DEFAULT_MODEL.to_string())
    }

    /// Records a chosen file and asks the prober about it.
    pub fn load(&mut self, path: PathBuf, cx: &mut Context<Self>) {
        self.drop_scratch();
        self.path = Some(path.clone());
        self.media = Media::default();
        self.problem = None;
        self.note = None;
        self.segments.clear();
        self.transcript = Transcript::default();
        self.text = None;

        let service = self.service.clone();
        cx.spawn(async move |this, cx| {
            let media = cx
                .background_executor()
                .spawn(async move { service.inspect(&path) })
                .await;
            this.update(cx, |this, cx| {
                match media {
                    Ok(media) => this.media = media,
                    Err(err) => this.problem = Some(err.to_string()),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    fn drop_scratch(&mut self) {
        if let Some(cleanup) = self.cleanup.take() {
            cleanup();
        }
        self.audio = None;
        self.transcript = Transcript::default();
    }

    /// Runs the job off the window's thread and posts what changes back.
    fn start(&mut self, cx: &mut Context<Self>) {
        if self.running {
            // Stopping is the next step this app takes; the engine finishes
            // the window it is on, which is a known gap from the Go version.
            self.running = false;
            self.stage = "توقف".into();
            cx.notify();
            return;
        }
        let Some(source) = self.path.clone() else {
            self.problem = Some("اختر ملفًا أولًا".into());
            cx.notify();
            return;
        };

        self.drop_scratch();
        self.running = true;
        self.progress = 0.0;
        self.problem = None;
        self.note = None;
        self.segments.clear();
        self.text = None;

        let opts = Options {
            mode: Mode::at(self.mode_index),
            format: Format::at(self.format_index),
            quality: Quality::at(self.quality_index),
            model: self.model(),
            language: domain::language_code_at(self.language_index),
        };

        let service = self.service.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        self.events = Some(rx);

        std::thread::spawn(move || {
            let mut stage = |name: &str| {
                let _ = tx.send(Event::Stage(name.to_string()));
            };
            let mut progress = |value: f64| {
                let _ = tx.send(Event::Progress(value));
            };
            let mut segment = |segment: Segment| {
                let _ = tx.send(Event::Segment(segment));
            };
            let result = service.run(&source, &opts, &mut stage, &mut progress, &mut segment);
            let _ = tx.send(Event::Done(result));
        });

        cx.spawn(async move |this, cx| loop {
            let mut done = false;
            let mut pending = Vec::new();
            if let Some(rx) = this.update(cx, |this, _| this.events.take()).ok().flatten() {
                loop {
                    match rx.try_recv() {
                        Ok(event) => pending.push(event),
                        Err(TryRecvError::Empty) => break,
                        Err(TryRecvError::Disconnected) => {
                            done = true;
                            break;
                        }
                    }
                }
                let _ = this.update(cx, |this, _| this.events = Some(rx));
            }
            let finished = this
                .update(cx, |this, cx| {
                    for event in pending {
                        match event {
                            Event::Stage(stage) => this.stage = stage,
                            Event::Progress(value) => this.progress = value as f32,
                            Event::Segment(segment) => this.segments.push(segment),
                            Event::Done(result) => {
                                this.running = false;
                                this.progress = 1.0;
                                match result {
                                    Ok(done) => {
                                        this.stage = "تم".into();
                                        this.transcript = done.transcript;
                                        this.audio = done.audio_path.clone();
                                        this.cleanup = done.cleanup;
                                    }
                                    Err(err) => {
                                        this.stage = "توقف".into();
                                        this.problem = Some(err.to_string());
                                    }
                                }
                            }
                        }
                    }
                    cx.notify();
                    !this.running
                })
                .unwrap_or(true);
            if finished || done {
                break;
            }
            cx.background_executor().timer(Duration::from_millis(120)).await;
        })
        .detach();
        cx.notify();
    }

    fn choose(&mut self, cx: &mut Context<Self>) {
        let paths = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: false,
            prompt: Some("اختر فيديو أو ملف صوت".into()),
        });
        cx.spawn(async move |this, cx| {
            let picked = match paths.await {
                Ok(Ok(Some(list))) => list.into_iter().next(),
                _ => None,
            };
            if let Some(path) = picked {
                this.update(cx, |this, cx| this.load(path, cx)).ok();
            }
        })
        .detach();
    }

    fn save_audio(&mut self, cx: &mut Context<Self>) {
        let Some(audio) = self.audio.clone() else {
            self.problem = Some(application::Error::NoAudio.to_string());
            cx.notify();
            return;
        };
        let directory = audio.parent().map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/tmp"));
        let suggested = audio
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.to_string());
        let picked = cx.prompt_for_new_path(&directory, suggested.as_deref());
        let service = self.service.clone();
        cx.spawn(async move |this, cx| {
            let target = match picked.await {
                Ok(Ok(Some(path))) => path,
                _ => return,
            };
            let saved = service.save_audio(&audio, &target);
            this.update(cx, |this, cx| {
                match saved {
                    Ok(()) => this.note = Some(format!("حُفظ الصوت في {}", target.display())),
                    Err(err) => this.problem = Some(err.to_string()),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    fn save_text(&mut self, cx: &mut Context<Self>) {
        if self.transcript.is_empty() {
            return;
        }
        let directory = self
            .path
            .as_ref()
            .and_then(|p| p.parent())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/tmp"));
        let suggested = self
            .path
            .as_ref()
            .and_then(|p| p.file_stem())
            .and_then(|s| s.to_str())
            .map(|stem| format!("{stem}.txt"));
        let picked = cx.prompt_for_new_path(&directory, suggested.as_deref());
        let service = self.service.clone();
        let transcript = self.transcript.clone();
        cx.spawn(async move |this, cx| {
            let target = match picked.await {
                Ok(Ok(Some(path))) => path,
                _ => return,
            };
            let saved = service.save_text(&target, &transcript);
            this.update(cx, |this, cx| {
                match saved {
                    Ok(()) => {
                        this.note = Some(format!("حُفظ النص في {}", target.display()));
                        this.text = Some(target);
                    }
                    Err(err) => this.problem = Some(err.to_string()),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    fn open_folder(&mut self, cx: &mut Context<Self>) {
        let path = self
            .text
            .clone()
            .or_else(|| self.audio.clone());
        if let Some(path) = path {
            if let Err(err) = self.service.open_folder(&path) {
                self.problem = Some(err.to_string());
            }
        }
        cx.notify();
    }
}

/// A row laid out right to left, the way an Arabic window reads: the children
/// are given in reading order and placed from the right edge.
fn rtl_row(children: impl FnOnce(&mut Vec<gpui::AnyElement>)) -> gpui::Div {
    let mut items = Vec::new();
    children(&mut items);
    let mut row = div().flex().flex_row().items_center();
    for item in items.into_iter().rev() {
        row = row.child(item);
    }
    row
}

impl Render for Screen {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .flex()
            .flex_col()
            .size_full()
            .bg(rgb(BG_BOTTOM))
            .text_color(rgb(INK))
            .p(px(28.0))
            .gap_4()
            .child(self.header())
            .child(
                div()
                    .flex()
                    .flex_row()
                    .flex_1()
                    .gap_5()
                    // Right to left: the controls start at the right edge, the
                    // transcript follows them to the left.
                    .child(self.transcript_card(cx))
                    .child(self.controls(cx)),
            )
            .child(self.footer())
    }
}

impl Screen {
    fn header(&self) -> gpui::Div {
        // The title sits at the right, the engine chip at the far left.
        div()
            .flex()
            .flex_row()
            .items_center()
            .w_full()
            .child(
                div()
                    .flex()
                    .flex_col()
                    .items_end()
                    .flex_1()
                    .gap_1()
                    .child(div().text_2xl().font_weight(FontWeight::BOLD).child("فيديو إلى نص"))
                    .child(
                        div()
                            .text_sm()
                            .text_color(rgb(FAINT))
                            .child("تحويل محلي على جهازك: الصوت يُستخرج بـ ffmpeg والنص يُنسخ بـ whisper.cpp"),
                    ),
            )
            .child(
                div()
                    .px_3()
                    .py_1()
                    .rounded_full()
                    .bg(rgba(0xffffff14))
                    .text_xs()
                    .text_color(rgb(FAINT))
                    .child(self.engine_line.clone()),
            )
    }

    fn controls(&self, cx: &mut Context<Self>) -> gpui::Div {
        div()
            .flex()
            .flex_col()
            .w(px(420.0))
            .gap_3()
            .child(self.mode_card(cx))
            .child(self.settings_card(cx))
            .child(self.start_card(cx))
    }

    fn mode_card(&self, cx: &mut Context<Self>) -> gpui::Div {
        let modes = Mode::labels();
        let mut switch = div().flex().flex_row().gap_2().w_full();
        for (index, label) in modes.iter().enumerate().rev() {
            let selected = index == self.mode_index;
            switch = switch.child(
                div()
                    .id(("mode", index))
                    .flex_1()
                    .py_2()
                    .rounded_md()
                    .text_center()
                    .text_sm()
                    .when(selected, |d| d.bg(rgb(ACCENT)).text_color(rgb(0xffffff)))
                    .when(!selected, |d| d.bg(rgba(0xffffff10)).text_color(rgb(FAINT)))
                    .child(*label)
                    .on_click(cx.listener(move |this, _event, _window, cx| {
                        this.mode_index = index;
                        cx.notify();
                    })),
            );
        }

        div()
            .flex()
            .flex_col()
            .gap_3()
            .p_4()
            .rounded_xl()
            .bg(rgb(CARD))
            .child(switch)
            .child(
                div()
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap_2()
                    .py_6()
                    .rounded_lg()
                    .border_1()
                    .border_color(rgba(0xffffff26))
                    .child(
                        div()
                            .text_base()
                            .font_weight(FontWeight::MEDIUM)
                            .child("أفلت ملف فيديو أو صوت هنا"),
                    )
                    .child(
                        div()
                            .text_xs()
                            .text_color(rgb(FAINT))
                            .child("mp4, mkv, mov, mp3, wav, m4a …"),
                    )
                    .child(
                        div()
                            .id("choose")
                            .px_4()
                            .py_2()
                            .rounded_lg()
                            .bg(rgba(0xffffff14))
                            .text_sm()
                            .child("اختر ملفًا")
                            .on_click(cx.listener(|this, _event, _window, cx| this.choose(cx))),
                    ),
            )
            .when_some(self.path.clone(), |card, path| {
                card.child(
                    div()
                        .flex()
                        .flex_col()
                        .items_end()
                        .gap_1()
                        .child(
                            div()
                                .text_xs()
                                .text_color(rgb(INK))
                                .child(SharedString::from(
                                    path.file_name()
                                        .and_then(|n| n.to_str())
                                        .unwrap_or("")
                                        .to_string(),
                                )),
                        )
                        .child(
                            div()
                                .text_xs()
                                .text_color(rgb(FAINT))
                                .child(self.media.facts()),
                        ),
                )
            })
    }

    fn settings_card(&self, cx: &mut Context<Self>) -> gpui::Div {
        let model_label = self
            .models
            .get(self.model_index)
            .cloned()
            .unwrap_or_else(|| "لا نموذج".into());
        let language_label = domain::LANGUAGES[self.language_index].label;
        let quality_label = Quality::at(self.quality_index).label();

        div()
            .flex()
            .flex_col()
            .gap_3()
            .p_4()
            .rounded_xl()
            .bg(rgb(CARD))
            .child(div().text_xs().text_color(rgb(FAINT)).child("الإعدادات"))
            .child(
                div()
                    .flex()
                    .flex_row()
                    .gap_3()
                    // Right to left: the language first, then the model.
                    .child(self.cycler(
                        "language",
                        "اللغة",
                        language_label,
                        cx,
                        |this, cx| {
                            this.language_index =
                                (this.language_index + 1) % domain::LANGUAGES.len();
                            cx.notify();
                        },
                    ))
                    .child(self.cycler("model", "النموذج", &model_label, cx, |this, cx| {
                        if !this.models.is_empty() {
                            this.model_index = (this.model_index + 1) % this.models.len();
                        }
                        cx.notify();
                    })),
            )
            .when(self.mode_index == 1, |card| {
                card.child(
                    div()
                        .flex()
                        .flex_row()
                        .gap_3()
                        .child(self.cycler("quality", "الجودة", quality_label, cx, |this, cx| {
                            this.quality_index = (this.quality_index + 1) % domain::ALL_QUALITIES.len();
                            cx.notify();
                        }))
                        .child(self.cycler(
                            "format",
                            "الصيغة",
                            Format::labels()[self.format_index],
                            cx,
                            |this, cx| {
                                this.format_index = (this.format_index + 1) % 2;
                                cx.notify();
                            },
                        )),
                )
            })
    }

    fn cycler(
        &self,
        id: &'static str,
        caption: &'static str,
        value: &str,
        cx: &mut Context<Self>,
        next: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> gpui::Div {
        div()
            .flex()
            .flex_col()
            .flex_1()
            .gap_1()
            .child(div().text_xs().text_color(rgb(FAINT)).child(caption))
            .child(
                div()
                    .id(id)
                    .px_3()
                    .py_2()
                    .rounded_md()
                    .bg(rgba(0xffffff10))
                    .text_sm()
                    .child(SharedString::from(value.to_string()))
                    .on_click(cx.listener(move |this, _event, _window, cx| next(this, cx))),
            )
    }

    fn start_card(&self, cx: &mut Context<Self>) -> gpui::Div {
        let stage = if self.stage.is_empty() {
            "جاهز".to_string()
        } else {
            self.stage.clone()
        };
        div()
            .flex()
            .flex_col()
            .gap_2()
            .p_4()
            .rounded_xl()
            .bg(rgb(CARD))
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_3()
                    // Right to left: the button at the right end.
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .flex_1()
                            .items_end()
                            .gap_2()
                            .child(div().text_xs().text_color(rgb(FAINT)).child(stage))
                            .child(
                                div()
                                    .w_full()
                                    .h(px(6.0))
                                    .rounded_full()
                                    .bg(rgba(0xffffff14))
                                    .child(
                                        div()
                                            .h(px(6.0))
                                            .rounded_full()
                                            .bg(rgb(ACCENT))
                                            .w(gpui::relative(self.progress.clamp(0.0, 1.0))),
                                    ),
                            ),
                    )
                    .child(
                        div()
                            .id("start")
                            .px_6()
                            .py_2()
                            .rounded_lg()
                            .bg(rgb(ACCENT))
                            .text_color(rgb(0xffffff))
                            .text_sm()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(if self.running { "إيقاف" } else { "ابدأ" })
                            .on_click(cx.listener(|this, _event, _window, cx| this.start(cx))),
                    ),
            )
            .when_some(self.problem.clone(), |card, problem| {
                card.child(div().text_xs().text_color(rgb(0xfca5a5)).child(problem))
            })
    }

    fn transcript_card(&self, cx: &mut Context<Self>) -> gpui::Div {
        let mut list = div().flex().flex_col().gap_2().w_full();
        for segment in &self.segments {
            list = list.child(
                div()
                    .flex()
                    .flex_row()
                    .items_start()
                    .gap_3()
                    .w_full()
                    // The time labels the line, so it sits where the line
                    // starts: the English runs left to right.
                    .child(
                        div()
                            .w(px(44.0))
                            .text_xs()
                            .text_color(rgb(FAINT))
                            .child(segment.clock()),
                    )
                    .child(div().flex_1().text_sm().child(segment.text.clone())),
            );
        }

        div()
            .flex()
            .flex_col()
            .flex_1()
            .gap_3()
            .p_4()
            .rounded_xl()
            .bg(rgb(CARD))
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .w_full()
                    .child(div().flex_1().text_xs().text_color(rgb(FAINT)).child("النص"))
                    .child(
                        div()
                            .text_xs()
                            .text_color(rgb(FAINT))
                            .child(format!("{} مقطع", self.segments.len())),
                    ),
            )
            .child(
                div()
                    .id("transcript")
                    .flex_1()
                    .w_full()
                    .overflow_y_scroll()
                    .rounded_lg()
                    .p_3()
                    .when(self.segments.is_empty(), |pane| {
                        pane.child(
                            div()
                                .text_sm()
                                .text_color(rgb(FAINT))
                                .child("لا يوجد نص بعد. اختر ملفًا واضغط ابدأ، وسيظهر النص هنا مقطعًا مقطعًا"),
                        )
                    })
                    .when(!self.segments.is_empty(), |pane| pane.child(list)),
            )
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_2()
                    .w_full()
                    .child(
                        div()
                            .flex_1()
                            .text_xs()
                            .text_color(rgb(FAINT))
                            .child(SharedString::from(
                                self.text
                                    .clone()
                                    .or_else(|| self.audio.clone())
                                    .map(|p| p.display().to_string())
                                    .unwrap_or_default(),
                            )),
                    )
                    .when(self.transcript.is_empty() == false, |row| {
                        row.child(
                            div()
                                .id("save-text")
                                .px_3()
                                .py_2()
                                .rounded_md()
                                .bg(rgba(0xffffff14))
                                .text_xs()
                                .child("حفظ باسم")
                                .on_click(cx.listener(|this, _event, _window, cx| this.save_text(cx))),
                        )
                    })
                    .when(self.audio.is_some(), |row| {
                        row.child(
                            div()
                                .id("save-audio")
                                .px_3()
                                .py_2()
                                .rounded_md()
                                .bg(rgba(0xffffff14))
                                .text_xs()
                                .child("حفظ الصوت")
                                .on_click(cx.listener(|this, _event, _window, cx| this.save_audio(cx))),
                        )
                    })
                    .when(self.audio.is_some() || self.text.is_some(), |row| {
                        row.child(
                            div()
                                .id("open-folder")
                                .px_3()
                                .py_2()
                                .rounded_md()
                                .bg(rgba(0xffffff14))
                                .text_xs()
                                .child("فتح المجلد")
                                .on_click(cx.listener(|this, _event, _window, cx| this.open_folder(cx))),
                        )
                    }),
            )
            .when_some(self.note.clone(), |card, note| {
                card.child(div().text_xs().text_color(rgb(FAINT)).child(note))
            })
    }

    fn footer(&self) -> gpui::Div {
        div()
            .flex()
            .flex_row()
            .items_center()
            .w_full()
            .child(
                div()
                    .flex_1()
                    .text_xs()
                    .text_color(rgb(FAINT))
                    .child("كل شيء يعمل على الجهاز: لا رفع ولا مفتاح API"),
            )
            .child(
                div()
                    .text_xs()
                    .text_color(rgb(FAINT))
                    .child(self.engine_line.clone()),
            )
    }
}

/// The window itself: the size the Go version opens at, and the app inside it.
pub fn open(
    service: Arc<Service>,
    engine_line: String,
    models: Vec<String>,
    initial_file: Option<PathBuf>,
    cx: &mut App,
) {
    let bounds = gpui::Bounds::centered(None, gpui::size(px(1180.0), px(800.0)), cx);
    let engine_line_for_window = engine_line.clone();
    let models_for_window = models.clone();
    cx.open_window(
        gpui::WindowOptions {
            window_bounds: Some(gpui::WindowBounds::Windowed(bounds)),
            ..Default::default()
        },
        move |_window, cx| {
            let screen = cx.new(|_| {
                Screen::new(service.clone(), engine_line_for_window.clone(), models_for_window.clone())
            });
            if let Some(path) = initial_file.clone() {
                screen.update(cx, |screen, cx| screen.load(path, cx));
            }
            screen
        },
    )
    .detach_and_log_err(cx);
    cx.activate(true);
}
