package infrastructure

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"video2text/application"
	"video2text/domain"
)

// Whisper is the transcription adapter: it drives whisper.cpp's command line
// engine, the way the Python app drives faster-whisper, and streams the
// segments it prints as it prints them.
type Whisper struct {
	// Binary is whisper-cli (or whisper.cpp's older main).
	Binary string
	// Models is the directory holding ggml-<size>.bin.
	Models string
}

// NewWhisper finds the engine and its models, or returns nil when there is
// none: the app then says so instead of pretending.
func NewWhisper() *Whisper {
	bin, err := exec.LookPath("whisper-cli")
	if err != nil {
		return nil
	}
	return &Whisper{Binary: bin, Models: defaultModelsDir()}
}

// defaultModelsDir is where the app keeps its models.
func defaultModelsDir() string {
	if dir := os.Getenv("V2T_MODELS"); dir != "" {
		return dir
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "models"
	}
	return filepath.Join(home, ".local", "share", "video-to-text", "models")
}

// ModelPath is the model file for a size, and whether it is on disk.
func (w *Whisper) ModelPath(size string) (string, bool) {
	p := filepath.Join(w.Models, "ggml-"+size+".bin")
	_, err := os.Stat(p)
	return p, err == nil
}

// Models returns the sizes that are actually installed.
func (w *Whisper) ModelsInstalled() []string {
	var out []string
	for _, m := range domain.Models {
		if _, ok := w.ModelPath(m.ID); ok {
			out = append(out, m.ID)
		}
	}
	return out
}

var segmentLine = regexp.MustCompile(`^\[(\d+):(\d+):(\d+[.,]\d+)\s*-->\s*(\d+):(\d+):(\d+[.,]\d+)\]\s*(.*)$`)
var progressLine = regexp.MustCompile(`progress\s*=\s*(\d+)%`)

// Transcribe runs the engine over audio and reports each segment as it comes.
func (w *Whisper) Transcribe(ctx context.Context, audio string, opts app.Options, onSegment func(domain.Segment), progress func(float64)) (domain.Transcript, error) {
	model, ok := w.ModelPath(opts.Model)
	if !ok {
		return domain.Transcript{}, fmt.Errorf("النموذج %s غير محمّل", opts.Model)
	}
	// -ml and -sow keep the engine from folding a whole 30 s window into one
	// block: the original app's faster-whisper cuts at phrases, so the rewrite
	// cuts at words too, and a long recording reads as many short segments.
	args := []string{"-m", model, "-f", audio, "-pp", "-otxt", "-ml", "64", "-sow"}
	if opts.Language != "" {
		args = append(args, "-l", opts.Language)
	}
	cmd := exec.CommandContext(ctx, w.Binary, args...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return domain.Transcript{}, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return domain.Transcript{}, err
	}
	if err := cmd.Start(); err != nil {
		return domain.Transcript{}, err
	}

	// whisper.cpp prints its progress and its segments on stderr and, in
	// some builds, the segments on stdout too: both streams are read the same
	// way, so it does not matter which one carries them.
	done := make(chan struct{}, 2)
	read := func(r io.Reader) {
		defer func() { done <- struct{}{} }()
		sc := bufio.NewScanner(r)
		sc.Buffer(make([]byte, 0, 64*1024), 1<<20)
		for sc.Scan() {
			line := sc.Text()
			if m := progressLine.FindStringSubmatch(line); m != nil {
				if pct, err := strconv.Atoi(m[1]); err == nil && progress != nil {
					progress(float64(pct) / 100)
				}
				continue
			}
			if m := segmentLine.FindStringSubmatch(line); m != nil && onSegment != nil {
				onSegment(domain.Segment{
					Start: seconds(m[1], m[2], m[3]),
					End:   seconds(m[4], m[5], m[6]),
					Text:  strings.TrimSpace(m[7]),
				})
			}
		}
	}
	go read(stderr)
	go read(stdout)

	err = cmd.Wait()
	<-done
	<-done
	if err != nil {
		return domain.Transcript{}, fmt.Errorf("whisper-cli: %w", err)
	}

	tr := domain.Transcript{Language: opts.Language}
	if text, err := os.ReadFile(strings.TrimSuffix(audio, filepath.Ext(audio)) + ".txt"); err == nil {
		for _, line := range strings.Split(strings.TrimSpace(string(text)), "\n") {
			if line = strings.TrimSpace(line); line != "" {
				tr.Segments = append(tr.Segments, domain.Segment{Text: line})
			}
		}
	}
	if len(tr.Segments) == 0 {
		tr.Segments = []domain.Segment{{Text: ""}}
	}
	return tr, nil
}

// seconds turns h, m, s.s into seconds.
func seconds(h, m, s string) float64 {
	hh, _ := strconv.ParseFloat(h, 64)
	mm, _ := strconv.ParseFloat(m, 64)
	ss, _ := strconv.ParseFloat(strings.Replace(s, ",", ".", 1), 64)
	return hh*3600 + mm*60 + ss
}
