# فيديو إلى نص — Video & Audio to Text

One desktop app, four implementations, all in this repository. Each one takes a
video or audio file, extracts the audio on the machine, transcribes it locally
with Whisper, streams the text to the screen segment by segment, and saves it as
`.txt` (or, in audio-only mode, saves the extracted audio as WAV or MP3). Nothing
is uploaded and there is no API key.

| Directory | Language and toolkit | The window | The one command |
| --- | --- | --- | --- |
| `python/` | Python 3.12 + pywebview | the original: React page, Arabic RTL | `cd python && uv sync && uv run video-to-text` |
| `go/` | Go 1.27 + MyGo (native, no webview) | Arabic RTL, drawn by MyGo | `cd go && go run . /path/to/video.mp4` |
| `rust/` | Rust + GPUI (native) | Arabic RTL, drawn by GPUI | `cd rust && ./run.sh` |
| `electrobun/` | TypeScript on Bun 1.4 + Electrobun | the same React page in the system webview, English | `cd electrobun && ./run.sh` |

Each directory has its own README: requirements, the engine it needs, how to get
it, what has been verified on a real machine and what has not.

All four need `ffmpeg` (the Python app falls back to PyAV when it is absent) and
a Whisper engine: `faster-whisper` in the Python app, `whisper-cli` from
whisper.cpp in the other three.

## What is shared

The Python app is the original, and its React page and oRPC contract are what the
Electrobun version reuses: same `App.tsx`, same store, same contract, same
design system. The Go and Rust versions are native rewrites of the same
behaviour, drawing their own Arabic interface.

## What has been seen running

The Python app and the Go app have both run on a real machine. The Rust window
has been rendered off-screen by GPUI but never seen on a desktop, and the
Electrobun window has not launched on Linux yet (this box lacks the WebKitGTK
4.1 runtime it needs); both say so in their own READMEs.
