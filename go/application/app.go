// Package app is the application: the two things the app does, over ports
// the infrastructure implements. It imports the domain and the standard
// library, and nothing that draws.
package app

import (
	"context"
	"errors"
	"path/filepath"
	"strings"

	"video2text/domain"
)

// AudioExtractor turns any video or audio file into a 16 kHz mono WAV.
type AudioExtractor interface {
	// Extract writes the audio of source to target, reporting 0..1. The
	// quality is the MP3 step; WAV ignores it.
	Extract(ctx context.Context, source, target string, quality domain.Quality, progress func(float64)) error
}

// Probe reads what a file holds, so the window can show it before the work.
type Probe interface {
	Info(ctx context.Context, path string) (Media, error)
}

// Media is what the prober found out about a file.
type Media struct {
	DurationSeconds float64
	Width, Height   int
	VideoCodec      string
	AudioCodec      string
	BitrateKbps     int
}

// Transcriber is one engine, pushing each segment as soon as it is ready.
type Transcriber interface {
	Transcribe(ctx context.Context, audio string, opts Options, onSegment func(domain.Segment), progress func(float64)) (domain.Transcript, error)
}

// Files saves what the app makes: text with the app's own conventions, and
// copies of the files it produced along the way.
type Files interface {
	WriteText(path, text string) error
	CopyFile(from, to string) error
}

// Workspace hands out a scratch path for the intermediate audio.
type Workspace interface {
	AudioPath(stem string) (string, func(), error)
}

// Options are the choices a job runs with.
type Options struct {
	Mode     domain.Mode
	Format   domain.Format
	Quality  domain.Quality
	Model    string
	Language string
	// Target is where the result is written. Empty means the workspace.
	Target string
}

// Result is what a finished job produced.
type Result struct {
	// Cleanup removes the job's scratch files. The audio it points at stays
	// readable until Cleanup runs, so the window can offer to save it; the
	// caller owns that call.
	Cleanup func()
	// AudioPath is the audio the job extracted, if it kept one.
	AudioPath string
	// TextPath is the transcript file, in Transcribe mode.
	TextPath string
	// Transcript is what the engine said.
	Transcript domain.Transcript
}

// ErrNoEngine is returned when no transcription engine is installed.
var ErrNoEngine = errors.New("لا يوجد محرك نسخ مثبت على هذا الجهاز")

// ErrNoAudio is returned when a job produced no audio to save.
var ErrNoAudio = errors.New("لا يوجد صوت محفوظ من هذا التشغيل")

// Service runs jobs. It is the use case layer: it knows the order of the
// work, not how any of it is done.
type Service struct {
	probe     Probe
	extractor AudioExtractor
	engine    Transcriber // nil when none is installed
	files     Files
	workspace Workspace
}

// New wires the use cases to their ports.
func New(probe Probe, extractor AudioExtractor, engine Transcriber, files Files, ws Workspace) *Service {
	return &Service{probe: probe, extractor: extractor, engine: engine, files: files, workspace: ws}
}

// EngineAvailable says whether transcription can run at all here.
func (s *Service) EngineAvailable() bool { return s.engine != nil }

// Inspect reads a file's facts, refusing what the app cannot read.
func (s *Service) Inspect(ctx context.Context, path string) (Media, error) {
	if err := domain.Check(path); err != nil {
		return Media{}, err
	}
	return s.probe.Info(ctx, path)
}

// Run does the job: extract the audio, and in Transcribe mode transcribe it
// and save the text. Segments and progress are reported as they happen.
func (s *Service) Run(
	ctx context.Context,
	source string,
	opts Options,
	onStage func(stage string),
	onProgress func(float64),
	onSegment func(domain.Segment),
) (Result, error) {
	if err := domain.Check(source); err != nil {
		return Result{}, err
	}
	if opts.Mode == domain.Transcribe && s.engine == nil {
		return Result{}, ErrNoEngine
	}

	stem := strings.TrimSuffix(filepath.Base(source), filepath.Ext(source))
	audio, cleanup, err := s.workspace.AudioPath(stem)
	if err != nil {
		return Result{}, err
	}

	stage := func(name string) {
		if onStage != nil {
			onStage(name)
		}
	}
	stage("استخراج الصوت")
	if err := s.extractor.Extract(ctx, source, audio, opts.Quality, onProgress); err != nil {
		cleanup()
		return Result{}, err
	}

	// The scratch audio outlives this call: the window offers to save it, and
	// only drops it when the next job starts.
	res := Result{AudioPath: audio, Cleanup: cleanup}
	if opts.Mode == domain.AudioOnly {
		return res, nil
	}

	stage("نسخ النص")
	tr, err := s.engine.Transcribe(ctx, audio, opts, onSegment, onProgress)
	if err != nil {
		cleanup()
		return Result{}, err
	}
	res.Transcript = tr

	text := tr.Text()
	if opts.Target != "" {
		if err := s.files.WriteText(opts.Target, text); err != nil {
			cleanup()
			return Result{}, err
		}
		res.TextPath = opts.Target
	}
	return res, nil
}

// SaveText writes the transcript to path, for the window's save button.
func (s *Service) SaveText(path string, tr domain.Transcript) error {
	return s.files.WriteText(path, tr.Text())
}

// SaveAudio copies the audio a job extracted to where the user wants it.
func (s *Service) SaveAudio(from, to string) error {
	if from == "" {
		return ErrNoAudio
	}
	return s.files.CopyFile(from, to)
}
