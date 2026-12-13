package native

import (
	"context"
	"fmt"
	"math"
	"math/rand/v2"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"video2text/application"
	"video2text/domain"
)

// star is a fixed point of the sky that breathes.
type star struct{ x, y, radius, phase, speed, glow float32 }

// UI is the window: the use cases, and the state the window keeps itself.
type UI struct {
	svc  *app.Service
	post func(func()) // runs on the window's thread, from a job's goroutine
	open func() (*mygo.Window, error)

	path     *ui.Signal[string]
	media    *ui.Signal[app.Media]
	mode     *ui.Signal[int]
	model    *ui.Signal[string]
	language *ui.Signal[string]
	format   *ui.Signal[int]
	quality  *ui.Signal[string]
	running  *ui.Signal[bool]
	progress *ui.Signal[float64]
	stage    *ui.Signal[string]
	segments *ui.Signal[[]domain.Segment]
	output   *ui.Signal[string]
	problem  *ui.Signal[string]
	phase    *ui.Signal[float64]
	dragging *ui.Signal[bool]
	audio    *ui.Signal[string]
	note     *ui.Signal[string]

	engine     string
	models     []string
	cancel     context.CancelFunc
	transcript domain.Transcript
	// cleanup removes the last job's scratch files. The audio stays readable
	// until the next job starts, so the window can save a copy of it.
	cleanup func()

	bg      ui.Element
	sky     *ui.Canvas
	skySize [2]int
	stars   []star
	rng     *rand.Rand
	last    ui.Rect

	// lastRow is the newest segment's row, kept so the pane can follow it.
	lastRow ui.Element
}

// New returns the window's adapter over the use cases.
func New(svc *app.Service, engine string, models []string, post func(func()), open func() (*mygo.Window, error)) *UI {
	// Start on the model the app would choose, unless it is not installed.
	initial := domain.DefaultModel
	if len(models) > 0 && !hasModel(models, initial) {
		initial = models[0]
	}
	u := &UI{
		svc:      svc,
		post:     post,
		open:     open,
		engine:   engine,
		models:   models,
		path:     ui.NewSignal(""),
		media:    ui.NewSignal(app.Media{}),
		mode:     ui.NewSignal(0),
		model:    ui.NewSignal(initial),
		language: ui.NewSignal(""),
		format:   ui.NewSignal(0),
		quality:  ui.NewSignal(string(domain.Standard)),
		running:  ui.NewSignal(false),
		progress: ui.NewSignal(0.0),
		stage:    ui.NewSignal(""),
		segments: ui.NewSignalFunc[[]domain.Segment](nil, nil),
		output:   ui.NewSignal(""),
		problem:  ui.NewSignal(""),
		phase:    ui.NewSignal(0.0),
		dragging: ui.NewSignal(false),
		audio:    ui.NewSignal(""),
		note:     ui.NewSignal(""),
		rng:      rand.New(rand.NewPCG(0x5eed, 0x1)),
	}
	for i := 0; i < 150; i++ {
		u.stars = append(u.stars, star{
			x: float32(u.rng.Float64()), y: float32(u.rng.Float64()),
			radius: 0.5 + float32(u.rng.Float64())*1.4,
			phase:  float32(u.rng.Float64() * math.Pi * 2),
			speed:  0.25 + float32(u.rng.Float64())*0.85,
			glow:   0.25 + float32(u.rng.Float64())*0.75,
		})
	}
	return u
}

// labelOfModel, labelOfLanguage and labelOfQuality name a stored value for
// the pickers, which hold the value itself rather than its place.
func hasModel(models []string, id string) bool {
	for _, m := range models {
		if m == id {
			return true
		}
	}
	return false
}

func labelOfModel(id string) string {
	for _, m := range domain.Models {
		if m.ID == id {
			return m.Label
		}
	}
	return id
}

func labelOfLanguage(code string) string {
	for _, l := range domain.Languages {
		if l.Code == code {
			return l.Label
		}
	}
	return code
}

func labelOfQuality(q string) string {
	return domain.Quality(q).Label()
}

func formatAt(i int) domain.Format {
	if i == 1 {
		return domain.MP3
	}
	return domain.WAV
}

func qualityAt(i int) domain.Quality {
	if i >= 0 && i < len(domain.AllQualities) {
		return domain.AllQualities[i]
	}
	return domain.Standard
}

func labelsOfModels() []string {
	out := make([]string, len(domain.Models))
	for i, m := range domain.Models {
		out[i] = m.Label
	}
	return out
}

func labelsOfLanguages() []string {
	out := make([]string, len(domain.Languages))
	for i, l := range domain.Languages {
		out[i] = l.Label
	}
	return out
}

func labelsOfQualities() []string {
	out := make([]string, len(domain.AllQualities))
	for i, q := range domain.AllQualities {
		out[i] = q.Label()
	}
	return out
}

// View makes the window. It runs once, as the window opens.
func (u *UI) View() {
	ui.OnFrame(func(f ui.Frame) bool {
		// The stars stop while a job runs: this box has one core, and the
		// engine needs it more than the sky does.
		if !u.running.Get() {
			u.phase.Update(func(p float64) float64 { return p + f.Delta.Seconds() })
		}
		return true
	})
	ui.Effect(func() {
		u.phase.Get()
		u.bg.Repaint()
	})
	// The pane keeps the newest segment in view, so a long transcript does
	// not make the reader chase it.
	ui.Effect(func() {
		if len(u.segments.Get()) == 0 {
			return
		}
		// End, not "as little as shows it": a segment that wraps to two lines
		// otherwise leaves its second line just below the pane's edge.
		u.lastRow.ScrollIntoView(ui.ScrollIntoViewOptions{Align: s.End, NearestContainer: true})
	})

	ui.Themed(theme()).Style(s.Width(s.Fill), s.Height(s.Fill), s.Background(s.Transparent)).Children(func() {
		ui.Box().Ref(&u.bg).Style(s.Width(s.Fill), s.Height(s.Fill)).Draw(u.drawSky).Children(func() {
			ui.Column().Style(page).Children(func() {
				u.header()
				ui.Row().Style(s.Width(s.Fill), s.Grow(1), s.Gap(18), s.Overflow(s.Clip)).Children(func() {
					u.transcriptCard()
					u.controls()
				})
				u.footer()
			})
		})
	})
}

func (u *UI) header() {
	// Right to left: the engine sits at the far end, the title at the start.
	ui.Row().Style(s.Width(s.Fill), s.Align(s.Center), s.Gap(14)).Children(func() {
		ui.Text(u.engine).Style(chip)
		ui.Column().Style(s.Grow(1), s.Gap(3), s.TextAlign(s.End)).Children(func() {
			ui.Row().Style(s.Gap(9), s.Align(s.Center), s.Justify(s.End)).Children(func() {
				ui.Text("فيديو إلى نص").Style(title)
				ui.Box().Style(dot)
			})
			ui.Text("تحويل محلي على جهازك: الصوت يُستخرج بـ ffmpeg والنص يُنسخ بـ whisper.cpp").Style(subtitle)
		})
	})
}

func (u *UI) controls() {
	// At the smallest window height the cards above the button scroll, and
	// the button stays where it is: the one control that must never be below
	// the fold, and never in the footer's band.
	ui.Column().Style(s.Width(430), s.Height(s.Fill), s.Gap(14)).Children(func() {
		ui.Column().Style(s.Width(s.Fill), s.Grow(1), s.Gap(14), s.Overflow(s.Scroll)).Children(func() {
			ui.Column().Style(card).Children(func() {
				ui.Segmented(u.mode, "نسخ النص", "استخراج الصوت").Label("الوضع").Style(s.Width(s.Fill))
				u.dropZone()
				u.facts()
			})

			ui.Column().Style(card).Children(func() {
				ui.Text("الإعدادات").Style(section)
				ui.Row().Style(s.Gap(10)).Children(func() {
					ui.Column().Style(s.Grow(1), s.Gap(6)).Children(func() {
						ui.Text("النموذج").Style(caption)
						ui.SelectNamed(u.model, labelsOfModels(), labelOfModel).Style(s.Width(s.Fill))
					})
					ui.Column().Style(s.Grow(1), s.Gap(6)).Children(func() {
						ui.Text("اللغة").Style(caption)
						ui.SelectNamed(u.language, labelsOfLanguages(), labelOfLanguage).Style(s.Width(s.Fill))
					})
				})
				ui.Show(func() bool { return u.mode.Get() == 1 }, func() {
					ui.Row().Style(s.Gap(10)).Children(func() {
						ui.Column().Style(s.Grow(1), s.Gap(6)).Children(func() {
							ui.Text("الصيغة").Style(caption)
							ui.Segmented(u.format, "WAV", "MP3").Label("الصيغة").Style(s.Width(s.Fill))
						})
						ui.Column().Style(s.Grow(1), s.Gap(6)).Children(func() {
							ui.Text("الجودة").Style(caption)
							ui.SelectNamed(u.quality, labelsOfQualities(), labelOfQuality).Style(s.Width(s.Fill))
						})
					})
				})
			})
		})

		ui.Column().Style(card).Children(func() {
			ui.Row().Style(s.Gap(12), s.Align(s.Center)).Children(func() {
				ui.Column().Style(s.Grow(1), s.Gap(6)).Children(func() {
					ui.Text(func() string {
						if s := u.stage.Get(); s != "" {
							return s
						}
						return "جاهز"
					}).Style(caption, s.TextAlign(s.End))
					ui.ProgressBar(func() float64 { return u.progress.Get() }).Style(s.Width(s.Fill))
				})
				ui.PrimaryButton(func() string {
					if u.running.Get() {
						return "إيقاف"
					}
					return "ابدأ"
				}).Style(s.Height(40), s.Padding(0, 30), s.Radius(11), s.FontWeight(s.Semibold)).
					OnClick(func() { u.start() })
			})
			ui.Show(func() bool { return u.problem.Get() != "" }, func() {
				ui.Text(func() string { return u.problem.Get() }).Style(s.FontSize(12.5), s.TextColor(s.Hex("#fca5a5")))
			})
		})
	})
}

func (u *UI) dropZone() {
	ui.Column().Style(dropZone, s.When(u.dragging, s.BorderColor(accent), s.Background(s.RGBA(124, 92, 255, 0.10)))).
		OnFileDragOver(func(over bool) { u.dragging.Set(over) }).
		OnFileDrop(func(paths []string) {
			u.dragging.Set(false)
			if len(paths) > 0 {
				u.load(paths[0])
			}
		}).Children(func() {
		ui.Text("أفلت ملف فيديو أو صوت هنا").Style(s.FontSize(14.5), s.FontWeight(s.Medium), s.TextColor(ink))
		ui.Text("mp4, mkv, mov, mp3, wav, m4a …").Style(caption)
		ui.Button("اختر ملفًا").Style(s.Height(34), s.Padding(0, 18), s.Radius(10)).OnClick(func() { u.choose() })
	})
}

func (u *UI) facts() {
	ui.Show(func() bool { return u.path.Get() != "" }, func() {
		ui.Column().Style(s.Gap(8)).Children(func() {
			ui.Text(func() string { return filepath.Base(u.path.Get()) }).Style(mono)
			ui.Row().Style(s.Gap(6)).Children(func() {
				ui.Text(func() string { return duration(u.media.Get().DurationSeconds) }).Style(chip)
				ui.Show(func() bool { return u.media.Get().Width > 0 }, func() {
					ui.Text(func() string {
						m := u.media.Get()
						return fmt.Sprintf("%dx%d", m.Width, m.Height)
					}).Style(chip)
				})
				ui.Text(func() string { return codecText(u.media.Get()) }).Style(chip)
			})
		})
	})
}

func (u *UI) transcriptCard() {
	ui.Column().Style(card, s.Grow(1), s.Height(s.Fill)).Children(func() {
		ui.Row().Style(s.Width(s.Fill), s.Align(s.Center)).Children(func() {
			ui.Text("النص").Style(section)
			ui.Spacer()
			ui.Show(func() bool { return len(u.segments.Get()) > 0 }, func() {
				ui.Text(func() string { return fmt.Sprintf("%d مقطع", len(u.segments.Get())) }).Style(caption)
			})
		})
		ui.Box().Style(transcriptBox, s.Grow(1)).Children(func() {
			ui.Show(func() bool { return len(u.segments.Get()) == 0 }, func() {
				ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill), s.Align(s.Center), s.Justify(s.Center), s.Gap(8)).Children(func() {
					ui.Text("لا يوجد نص بعد").Style(s.FontSize(15), s.FontWeight(s.Medium), s.TextColor(s.RGBA(226, 232, 255, 0.5)))
					ui.Text("اختر ملفًا واضغط ابدأ، وسيظهر النص هنا مقطعًا مقطعًا").Style(caption, s.TextAlign(s.Center), s.MaxWidth(340))
				})
			})
			ui.Show(func() bool { return len(u.segments.Get()) > 0 }, func() {
				ui.ScrollView().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
					ui.Column().Style(s.Width(s.Fill), s.Gap(10)).Children(func() {
						ui.For(u.segments, func(sg domain.Segment) int { return int(sg.Start * 1000) }, func(sg domain.Segment) {
							// The time labels the line, so it sits where the line
							// starts: the English runs left to right, and a time
							// across the row from its line labels nothing.
							row := ui.Row().Style(s.Width(s.Fill), s.Gap(12), s.Align(s.Start)).Children(func() {
								ui.Text(clock(sg.Start)).Style(s.FontSize(11.5), s.TextColor(inkFaint), s.Width(46), s.TextAlign(s.Start))
								ui.Text(sg.Text).Style(body, s.Grow(1))
							})
							row.Ref(&u.lastRow)
						})
					})
				})
			})
		})
		ui.Show(func() bool { return u.resultPath() != "" }, func() {
			// Right to left: the folder button at the right end, then the two
			// saves, and the path reading from the left.
			ui.Row().Style(s.Width(s.Fill), s.Gap(10), s.Align(s.Center)).Children(func() {
				ui.Text(func() string { return u.resultPath() }).Style(mono, s.Grow(1), s.SingleLine(true), s.TextAlign(s.Start))
				ui.Show(func() bool { return u.transcript.Text() != "" }, func() {
					ui.Button("حفظ باسم").Style(s.Height(32), s.Padding(0, 14), s.Radius(9)).OnClick(func() { u.saveAs() })
				})
				ui.Show(func() bool { return u.audio.Get() != "" }, func() {
					ui.Button("حفظ الصوت").Style(s.Height(32), s.Padding(0, 14), s.Radius(9)).OnClick(func() { u.saveAudio() })
				})
				ui.Button("فتح المجلد").Style(s.Height(32), s.Padding(0, 14), s.Radius(9)).OnClick(func() { u.openFolder() })
			})
		})
		ui.Show(func() bool { return u.note.Get() != "" }, func() {
			ui.Text(func() string { return u.note.Get() }).Style(caption, s.TextAlign(s.End), s.SingleLine(true))
		})
	})
}

func (u *UI) footer() {
	ui.Row().Style(s.Width(s.Fill), s.Align(s.Center), s.Gap(10)).Children(func() {
		ui.Text("كل شيء يعمل على الجهاز: لا رفع ولا مفتاح API").Style(footerSty)
		ui.Spacer()
		ui.Text(u.modelLine()).Style(footerSty)
	})
}

// start runs the job off the window's thread, posting what changes back.
func (u *UI) start() {
	if u.running.Peek() {
		if u.cancel != nil {
			u.cancel()
		}
		return
	}
	if u.path.Peek() == "" {
		u.problem.Set("اختر ملفًا أولًا")
		return
	}
	opts := app.Options{
		Mode:     domain.Transcribe,
		Format:   formatAt(u.format.Peek()),
		Quality:  domain.Quality(u.quality.Peek()),
		Model:    u.model.Peek(),
		Language: u.language.Peek(),
	}
	if u.mode.Peek() == 1 {
		opts.Mode = domain.AudioOnly
	}

	u.dropScratch()
	ctx, cancel := context.WithCancel(context.Background())
	u.cancel = cancel
	u.running.Set(true)
	u.progress.Set(0)
	u.problem.Set("")
	u.segments.Set(nil)
	u.output.Set("")
	u.note.Set("")

	source := u.path.Peek()
	go func() {
		res, err := u.svc.Run(ctx, source,
			opts,
			func(stage string) { u.post(func() { u.stage.Set(stage) }) },
			func(p float64) { u.post(func() { u.progress.Set(p) }) },
			func(sg domain.Segment) {
				u.post(func() { u.segments.Update(func(list []domain.Segment) []domain.Segment { return append(list, sg) }) })
			})
		u.post(func() {
			u.running.Set(false)
			u.progress.Set(1)
			if err != nil {
				u.problem.Set(err.Error())
				u.stage.Set("توقف")
				return
			}
			u.stage.Set("تم")
			u.transcript = res.Transcript
			u.audio.Set(res.AudioPath)
			u.cleanup = res.Cleanup
			switch {
			case res.TextPath != "":
				u.output.Set(res.TextPath)
			case opts.Mode == domain.AudioOnly:
				u.output.Set(res.AudioPath)
			}
		})
	}()
}

// choose opens the file dialog and reads what the file holds.
func (u *UI) choose() {
	win, err := u.open()
	if err != nil {
		return
	}
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent: win,
		Title:  "اختر فيديو أو ملف صوت",
		Filters: []mygo.FileFilter{{
			Name: "فيديو وصوت",
			Extensions: []string{"mp4", "mkv", "mov", "avi", "webm", "m4v",
				"mp3", "wav", "m4a", "aac", "flac", "ogg"},
		}},
	})
	if err != nil || len(paths) == 0 {
		return
	}
	u.load(paths[0])
}

// Load takes a file named on the command line, as choosing one would.
func (u *UI) Load(path string) { u.load(path) }

// load records a chosen file and asks the prober about it.
func (u *UI) load(path string) {
	u.dropScratch()
	u.path.Set(path)
	u.problem.Set("")
	u.segments.Set(nil)
	u.output.Set("")
	u.note.Set("")
	u.media.Set(app.Media{})
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		m, err := u.svc.Inspect(ctx, path)
		u.post(func() {
			if err != nil {
				u.problem.Set(err.Error())
				return
			}
			u.media.Set(m)
		})
	}()
}

// resultPath is the file the result row offers: the transcript once it is
// written, the extracted audio before that.
func (u *UI) resultPath() string {
	if p := u.output.Get(); p != "" {
		return p
	}
	return u.audio.Get()
}

// dropScratch removes the previous job's scratch files, audio included.
func (u *UI) dropScratch() {
	if u.cleanup != nil {
		u.cleanup()
		u.cleanup = nil
	}
	u.audio.Set("")
	u.transcript = domain.Transcript{}
}

// saveAudio copies the extracted audio where the user says.
func (u *UI) saveAudio() {
	win, err := u.open()
	if err != nil {
		return
	}
	from := u.audio.Peek()
	if from == "" {
		u.problem.Set(app.ErrNoAudio.Error())
		return
	}
	stem := strings.TrimSuffix(filepath.Base(u.path.Peek()), filepath.Ext(u.path.Peek()))
	if stem == "" {
		stem = "audio"
	}
	ext := strings.TrimPrefix(filepath.Ext(from), ".")
	path, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
		Parent:      win,
		Title:       "حفظ الصوت",
		DefaultPath: stem + filepath.Ext(from),
		Filters:     []mygo.FileFilter{{Name: "صوت", Extensions: []string{ext}}},
	})
	if err != nil || path == "" {
		return
	}
	if err := u.svc.SaveAudio(from, path); err != nil {
		u.problem.Set(err.Error())
		return
	}
	u.note.Set("حُفظ الصوت في " + ltr(path))
}

// openFolder shows the result in the desktop's file manager.
func (u *UI) openFolder() {
	path := u.resultPath()
	if path == "" {
		return
	}
	_ = exec.Command("xdg-open", filepath.Dir(path)).Start()
}

// saveAs writes the transcript where the user says.
func (u *UI) saveAs() {
	win, err := u.open()
	if err != nil {
		return
	}
	path, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
		Parent:      win,
		Title:       "حفظ النص",
		DefaultPath: strings.TrimSuffix(u.path.Peek(), filepath.Ext(u.path.Peek())) + ".txt",
		Filters:     []mygo.FileFilter{{Name: "نص", Extensions: []string{"txt"}}},
	})
	if err != nil || path == "" {
		return
	}
	if err := u.svc.SaveText(path, u.transcript); err != nil {
		u.problem.Set(err.Error())
		return
	}
	u.output.Set(path)
}

func (u *UI) modelLine() string {
	if u.engine == "" {
		return "لا يوجد محرك نسخ"
	}
	return u.engine
}

// drawSky paints the sky once into a canvas and the stars over it every frame.
func (u *UI) drawSky(p *ui.Painter, r ui.Rect) {
	u.last = r
	w, h := int(math.Round(float64(r.W))), int(math.Round(float64(r.H)))
	if u.sky == nil || u.skySize != [2]int{w, h} {
		u.sky = ui.NewCanvas(w, h)
		u.skySize = [2]int{w, h}
		u.sky.Draw(p, func(cp *ui.Painter) { paintNight(cp, ui.Rect{W: r.W, H: r.H}) })
	}
	p.Image(u.sky.Bitmap(), r, ui.FillBox)
	ph := u.phase.Peek()
	for _, st := range u.stars {
		a := 0.20 + 0.62*st.glow*float32(0.5+0.5*math.Sin(ph*float64(st.speed)+float64(st.phase)))
		var dot ui.Path
		dot.Circle(r.X+st.x*r.W, r.Y+st.y*r.H, st.radius)
		p.FillPath(&dot, s.RGBA(255, 255, 255, float32(a)))
	}
}

// ltr keeps a left-to-right string, such as a path, reading in its own
// direction inside an Arabic sentence: without it the slash jumps to the end.
func ltr(text string) string { return "\u2066" + text + "\u2069" }

// clock is a segment's start as a time: 0:00, 1:07, 12:03.
func clock(seconds float64) string {
	total := int(math.Round(seconds))
	return fmt.Sprintf("%d:%02d", total/60, total%60)
}

func duration(seconds float64) string {
	if seconds <= 0 {
		return "—"
	}
	total := int(math.Round(seconds))
	return fmt.Sprintf("%d:%02d", total/60, total%60)
}

func codecText(m app.Media) string {
	var parts []string
	if m.VideoCodec != "" {
		parts = append(parts, m.VideoCodec)
	}
	if m.AudioCodec != "" {
		parts = append(parts, m.AudioCodec)
	}
	if len(parts) == 0 {
		return "—"
	}
	return strings.Join(parts, " · ")
}
