# فيديو إلى نص — Go + MyGo (native)

The same app as the Python one in this repository, rewritten in Go with
[MyGo](https://mygo.run) and drawn by MyGo itself: no HTML, no webview, no
React. The interface is Arabic, the work happens on the machine.

- MyGo `v1.0.0-beta.13`, Go `1.27.5`
- ffmpeg and ffprobe for the audio (found on the PATH)
- whisper.cpp (`whisper-cli`) for the speech, with a `ggml-<size>.bin` model

## What it does today

Pick a file (or name it on the command line), see what it is, then either
extract the audio or extract it and transcribe it. Progress and the stage are
live, the transcript streams in segment by segment, and the text is saved the
way the Python saves it: UTF-8 with a BOM and CRLF line endings.

Both modes work. Transcription is real: whisper.cpp runs on the machine, and
the screenshot in `screenshots/2-transcript.png` is a transcript of a real
11-second clip, produced by this app on this machine.

## The layers

```
go/
  domain/          what a file is, the formats and quality steps, segments,
                   the transcript. Imports the standard library only.
  application/     the use cases: ExtractAudio and Transcribe over ports
                   (Probe, AudioExtractor, Transcriber, TextWriter, Workspace).
  infrastructure/  the ports, implemented: ffmpeg, whisper.cpp, the text file.
  native/          the window: the only package that imports MyGo.
  main.go          the composition root: pick the tools, wire them, open.
```

The dependency rule is enforced by a test, not a diagram: `go list -deps` over
`domain` and `application` fails if `github.com/egoist/mygo` appears in either
graph, and `native` must import it. The use cases run in tests over fakes, with
no window, no ffmpeg and no engine binary.

## Run it

```sh
# the engine, once
git clone https://github.com/ggml-org/whisper.cpp
cmake -B whisper.cpp/build -DCMAKE_BUILD_TYPE=Release -DWHISPER_BUILD_TESTS=OFF
cmake --build whisper.cpp/build -j --target whisper-cli
curl -L -o whisper.cpp/models/ggml-tiny.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin

cd go
V2T_MODELS=$PWD/../whisper.cpp/models \
PATH=$PWD/../whisper.cpp/build/bin:$PATH \
go run . /path/to/video.mp4
```

On a machine with GTK 4.14+ this is all of it. The box this was built on has
GTK 3, so the binary there runs against a private GTK prefix through its own
loader, the same way as the hello world in sabryio/mygo-hello.

## What the Python does that this does not, yet

- **Model sizes above tiny.** The picker offers tiny, base, small, medium and
  large-v3, and the app uses whichever `ggml-<size>.bin` is in the models
  directory; only tiny is downloaded here, and the app starts on an installed
  model rather than the one it would prefer.
- **Drag and drop.** The drop zone is drawn, and the Choose file button works;
  dropping a file onto the window is not wired.
- **Open folder** after a save, and **Save as** for the audio file (the text
  has Save as; the audio does not).
- **The four MP3 quality steps** are in the UI and reach ffmpeg as `-q:a`, but
  the Python maps them to explicit bitrates and VBR; here WAV is always PCM
  16 kHz mono and MP3 is ffmpeg's VBR.
- **Cancellation** stops the wait but does not kill a running engine promptly:
  the context cancels, and ffmpeg dies with it, while whisper-cli finishes its
  current window.
- **The pywebview RPC bridge** has no equivalent, because there is no page.
  The same use cases would be driven by a second frontend through a bound
  service, as in sabryio/mygo-hello's React build.

## Tests

```sh
cd go && go test ./...
```

domain: the file kinds, the quality labels, the transcript's text.
application: both use cases over fakes, including that audio-only needs no
engine and that transcribing without one returns ErrNoEngine.
architecture: the dependency rule above.
