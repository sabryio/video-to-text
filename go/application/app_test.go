package app_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"video2text/application"
	"video2text/domain"
)

type fakeProbe struct{}

func (fakeProbe) Info(context.Context, string) (app.Media, error) {
	return app.Media{DurationSeconds: 11, Width: 640, Height: 360, VideoCodec: "h264"}, nil
}

type fakeExtractor struct{ calls int }

func (f *fakeExtractor) Extract(_ context.Context, src, dst string, _ domain.Quality, progress func(float64)) error {
	f.calls++
	if progress != nil {
		progress(0.5)
		progress(1)
	}
	return nil
}

type fakeEngine struct{ segments []domain.Segment }

func (f *fakeEngine) Transcribe(_ context.Context, audio string, _ app.Options, onSegment func(domain.Segment), progress func(float64)) (domain.Transcript, error) {
	for _, s := range f.segments {
		if onSegment != nil {
			onSegment(s)
		}
	}
	if progress != nil {
		progress(1)
	}
	return domain.Transcript{Segments: f.segments, Language: "en"}, nil
}

type fakeWriter struct{ path, text, copied, copyTo string }

func (w *fakeWriter) WriteText(path, text string) error {
	w.path, w.text = path, text
	return nil
}

func (w *fakeWriter) CopyFile(from, to string) error {
	w.copied, w.copyTo = from, to
	return nil
}

type fakeWorkspace struct{}

func (fakeWorkspace) AudioPath(stem string) (string, func(), error) {
	return "/tmp/" + stem + ".wav", func() {}, nil
}

// The use cases run with nothing but fakes: no window, no ffmpeg, no engine
// binary. That is the point of the seam.
func TestRunTranscribe(t *testing.T) {
	engine := &fakeEngine{segments: []domain.Segment{{Start: 0, End: 2, Text: "hello"}}}
	writer := &fakeWriter{}
	extractor := &fakeExtractor{}
	svc := app.New(fakeProbe{}, extractor, engine, writer, fakeWorkspace{})

	var stages []string
	var seen []string
	res, err := svc.Run(context.Background(), "clip.mp4",
		app.Options{Mode: domain.Transcribe, Model: "tiny", Target: "/tmp/out.txt"},
		func(stage string) { stages = append(stages, stage) },
		nil,
		func(s domain.Segment) { seen = append(seen, s.Text) })
	if err != nil {
		t.Fatal(err)
	}
	if extractor.calls != 1 {
		t.Errorf("extractor ran %d times, want 1", extractor.calls)
	}
	if strings.Join(stages, ",") != "استخراج الصوت,نسخ النص" {
		t.Errorf("stages = %v", stages)
	}
	if len(seen) != 1 || seen[0] != "hello" {
		t.Errorf("segments streamed = %v", seen)
	}
	if writer.path != "/tmp/out.txt" || !strings.Contains(writer.text, "hello") {
		t.Errorf("written to %q as %q", writer.path, writer.text)
	}
	if res.TextPath != "/tmp/out.txt" {
		t.Errorf("TextPath = %q", res.TextPath)
	}
}

// Audio only stops after the extraction, and needs no engine at all.
func TestRunAudioOnlyWithoutEngine(t *testing.T) {
	svc := app.New(fakeProbe{}, &fakeExtractor{}, nil, &fakeWriter{}, fakeWorkspace{})
	if svc.EngineAvailable() {
		t.Fatal("EngineAvailable reported an engine that is not there")
	}
	res, err := svc.Run(context.Background(), "clip.mp4", app.Options{Mode: domain.AudioOnly}, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.AudioPath == "" {
		t.Error("no audio path in the result")
	}

	_, err = svc.Run(context.Background(), "clip.mp4", app.Options{Mode: domain.Transcribe}, nil, nil, nil)
	if !errors.Is(err, app.ErrNoEngine) {
		t.Errorf("transcribing without an engine = %v, want ErrNoEngine", err)
	}
}

func TestInspectRefusesUnsupported(t *testing.T) {
	svc := app.New(fakeProbe{}, &fakeExtractor{}, nil, &fakeWriter{}, fakeWorkspace{})
	if _, err := svc.Inspect(context.Background(), "sheet.pdf"); !errors.Is(err, domain.ErrUnsupported) {
		t.Errorf("Inspect(pdf) = %v, want ErrUnsupported", err)
	}
}
