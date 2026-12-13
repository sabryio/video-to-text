// Package infrastructure implements the application's ports with the tools
// this machine has: ffprobe and ffmpeg for media, whisper-cli for speech, the
// filesystem for text.
package infrastructure

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"strconv"
	"strings"

	"video2text/application"
	"video2text/domain"
)

// FFmpeg is the media adapter: ffprobe to read a file, ffmpeg to extract its
// audio. Both are found on the PATH, or given explicitly.
type FFmpeg struct {
	FFmpeg  string // binary name or path
	FFprobe string
}

// NewFFmpeg returns the adapter, looking for the binaries on the PATH.
func NewFFmpeg() *FFmpeg { return &FFmpeg{FFmpeg: "ffmpeg", FFprobe: "ffprobe"} }

// Available says whether both binaries can be found.
func (f *FFmpeg) Available() error {
	for _, bin := range []string{f.FFmpeg, f.FFprobe} {
		if _, err := exec.LookPath(bin); err != nil {
			return fmt.Errorf("%s غير موجود", bin)
		}
	}
	return nil
}

// Info reads a file's duration, size and codecs with ffprobe.
func (f *FFmpeg) Info(ctx context.Context, path string) (app.Media, error) {
	cmd := exec.CommandContext(ctx, f.FFprobe, "-v", "error",
		"-show_entries", "format=duration,bit_rate:stream=codec_type,codec_name,width,height",
		"-of", "json", path)
	out, err := cmd.Output()
	if err != nil {
		return app.Media{}, fmt.Errorf("ffprobe: %w", err)
	}
	var probe struct {
		Format struct {
			Duration string `json:"duration"`
			BitRate  string `json:"bit_rate"`
		} `json:"format"`
		Streams []struct {
			CodecType string `json:"codec_type"`
			CodecName string `json:"codec_name"`
			Width     int    `json:"width"`
			Height    int    `json:"height"`
		} `json:"streams"`
	}
	if err := json.Unmarshal(out, &probe); err != nil {
		return app.Media{}, fmt.Errorf("ffprobe: %w", err)
	}
	var m app.Media
	m.DurationSeconds, _ = strconv.ParseFloat(probe.Format.Duration, 64)
	if bps, err := strconv.Atoi(probe.Format.BitRate); err == nil {
		m.BitrateKbps = bps / 1000
	}
	for _, s := range probe.Streams {
		switch s.CodecType {
		case "video":
			if m.VideoCodec == "" {
				m.VideoCodec, m.Width, m.Height = s.CodecName, s.Width, s.Height
			}
		case "audio":
			if m.AudioCodec == "" {
				m.AudioCodec = s.CodecName
			}
		}
	}
	return m, nil
}

// Extract writes the audio of source to target as 16 kHz mono, reporting the
// fraction ffmpeg has reached. target's extension picks the format: .wav is
// PCM, .mp3 is encoded by ffmpeg's own libmp3lame.
func (f *FFmpeg) Extract(ctx context.Context, source, target string, quality domain.Quality, progress func(float64)) error {
	args := []string{"-nostdin", "-y", "-i", source, "-vn", "-ac", "1", "-ar", "16000",
		"-progress", "pipe:1", "-loglevel", "error"}
	if strings.HasSuffix(strings.ToLower(target), ".mp3") {
		// The four steps are the Python's: near-transparent VBR at the top,
		// then 128, 64 and 32 kbps.
		args = append(args, "-codec:a", "libmp3lame")
		if b := quality.Bitrate(); b > 0 {
			args = append(args, "-b:a", strconv.Itoa(b)+"k")
		} else {
			args = append(args, "-q:a", "2")
		}
	} else {
		args = append(args, "-codec:a", "pcm_s16le")
	}
	args = append(args, target)

	cmd := exec.CommandContext(ctx, f.FFmpeg, args...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	var stderr strings.Builder
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		return err
	}
	// ffmpeg reports out_time_ms and, once it knows, the total duration.
	var totalMS float64
	sc := bufio.NewScanner(stdout)
	for sc.Scan() {
		line := sc.Text()
		switch {
		case strings.HasPrefix(line, "out_time_us="), strings.HasPrefix(line, "out_time_ms="):
			us, err := strconv.ParseFloat(strings.TrimSpace(line[strings.Index(line, "=")+1:]), 64)
			if err == nil && totalMS > 0 {
				if p := us / 1000 / totalMS; p >= 0 && p <= 1 && progress != nil {
					progress(p)
				}
			}
		case strings.HasPrefix(line, "duration="):
			if d, err := strconv.ParseFloat(strings.TrimSpace(line[len("duration="):]), 64); err == nil {
				totalMS = d * 1e6
			}
		}
	}
	if err := cmd.Wait(); err != nil {
		return fmt.Errorf("ffmpeg: %v: %s", err, strings.TrimSpace(stderr.String()))
	}
	if progress != nil {
		progress(1)
	}
	return nil
}
