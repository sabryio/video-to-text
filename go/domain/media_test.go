package domain

import "testing"

func TestKindOf(t *testing.T) {
	cases := map[string]Kind{
		"clip.mp4": Video, "clip.MKV": Video, "talk.webm": Video,
		"voice.mp3": Audio, "voice.WAV": Audio, "sheet.pdf": Unknown, "noext": Unknown,
	}
	for path, want := range cases {
		if got := KindOf(path); got != want {
			t.Errorf("KindOf(%q) = %v, want %v", path, got, want)
		}
	}
	if err := Check("sheet.pdf"); err == nil {
		t.Error("Check accepted a file the app cannot read")
	}
	if err := Check("clip.mov"); err != nil {
		t.Errorf("Check refused a video: %v", err)
	}
}

func TestQualityLabels(t *testing.T) {
	if got := Best.Label(); got != "~190 kbps VBR" {
		t.Errorf("Best.Label() = %q", got)
	}
	if got := Standard.Label(); got != "128 kbps" {
		t.Errorf("Standard.Label() = %q", got)
	}
}

func TestTranscriptText(t *testing.T) {
	tr := Transcript{Segments: []Segment{{Text: " أهلاً "}, {Text: "بالعالم"}}}
	if got, want := tr.Text(), "أهلاً\nبالعالم\n"; got != want {
		t.Errorf("Text() = %q, want %q", got, want)
	}
}
