// Package media is the domain: what a source file is, what the app can make
// of it, and what a transcript is. It imports the standard library only, and
// knows nothing about windows, ffmpeg or the toolkit.
package domain

import (
	"errors"
	"path/filepath"
	"strings"
)

// Mode is what the user asked for.
type Mode int

const (
	// Transcribe extracts the audio and transcribes it.
	Transcribe Mode = iota
	// AudioOnly extracts the audio and stops.
	AudioOnly
)

// Kind is what a source file holds.
type Kind int

const (
	Unknown Kind = iota
	Video
	Audio
)

var (
	videoExts = map[string]bool{
		".mp4": true, ".mkv": true, ".mov": true, ".avi": true, ".webm": true,
		".m4v": true, ".wmv": true, ".flv": true, ".mpeg": true, ".mpg": true,
		".ts": true, ".3gp": true, ".ogv": true,
	}
	audioExts = map[string]bool{
		".mp3": true, ".wav": true, ".m4a": true, ".aac": true, ".flac": true,
		".ogg": true, ".opus": true, ".wma": true, ".amr": true, ".aiff": true, ".aif": true,
	}
)

// ErrUnsupported is returned for a file the app cannot read.
var ErrUnsupported = errors.New("نوع الملف غير مدعوم")

// KindOf says what a path holds, by its extension.
func KindOf(path string) Kind {
	ext := strings.ToLower(filepath.Ext(path))
	switch {
	case videoExts[ext]:
		return Video
	case audioExts[ext]:
		return Audio
	default:
		return Unknown
	}
}

// Check refuses a path the app cannot read.
func Check(path string) error {
	if KindOf(path) == Unknown {
		return ErrUnsupported
	}
	return nil
}

// Format is the audio file the app writes.
type Format string

const (
	WAV Format = "wav"
	MP3 Format = "mp3"
)

// Extension is the file name suffix of the format.
func (f Format) Extension() string { return "." + string(f) }

// Label is the format as the window shows it.
func (f Format) Label() string {
	if f == MP3 {
		return "MP3"
	}
	return "WAV 16 kHz mono"
}

// Quality is the MP3 quality step; it means nothing for WAV.
type Quality string

const (
	Best     Quality = "best"
	Standard Quality = "standard"
	Compact  Quality = "compact"
	Tiny     Quality = "tiny"
)

// AllQualities is the order the window offers them in.
var AllQualities = []Quality{Best, Standard, Compact, Tiny}

// Bitrate is the MP3 target in kbps, or 0 for the near-transparent variable
// bitrate the best step uses.
func (q Quality) Bitrate() int {
	switch q {
	case Standard:
		return 128
	case Compact:
		return 64
	case Tiny:
		return 32
	default:
		return 0
	}
}

// Label is the quality as the window shows it.
func (q Quality) Label() string {
	if b := q.Bitrate(); b > 0 {
		return itoa(b) + " kbps"
	}
	return "~190 kbps VBR"
}

// Segment is one piece of a transcript, as an engine hands them out.
type Segment struct {
	Start float64 // seconds from the start of the audio
	End   float64
	Text  string
}

// Transcript is a whole transcription.
type Transcript struct {
	Segments []Segment
	Language string
}

// Text is the transcript as one file's worth of text, a segment a line.
func (t Transcript) Text() string {
	var b strings.Builder
	for _, s := range t.Segments {
		b.WriteString(strings.TrimSpace(s.Text))
		b.WriteString("\n")
	}
	return b.String()
}

// Model is a Whisper model size the app can ask for.
type Model struct {
	ID    string // what the engine is asked for: "small", "large-v3"
	Label string // what the window shows
	Note  string // how heavy it is, for the person choosing
}

// Models are the sizes the window offers, lightest first.
var Models = []Model{
	{"tiny", "tiny", "سريع، دقة أقل"},
	{"base", "base", "سريع"},
	{"small", "small", "متوازن"},
	{"medium", "medium", "دقة أفضل للعربية"},
	{"large-v3", "large-v3", "الأدق، الأثقل"},
}

// DefaultModel is the size the app starts on.
const DefaultModel = "medium"

// Language is a language the engine may be told, or Auto.
type Language struct {
	Code  string // "" is the engine's own detection
	Label string
}

// Languages are the choices the window offers: automatic first, then the
// ones this app is used for.
var Languages = []Language{
	{"", "تلقائي"},
	{"ar", "العربية"},
	{"en", "الإنجليزية"},
	{"fr", "الفرنسية"},
	{"tr", "التركية"},
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [8]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}
