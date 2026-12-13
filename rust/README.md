# فيديو إلى نص — Rust + GPUI

A native Rust rewrite of the video-to-text app, drawn with [GPUI](https://gpui.rs/).
It sits beside the Python original (the repository root) and the Go/MyGo rewrite
(`go/` on the `go-native` branch); this one lives on `rust/gpui` under `rust/`.

It does what the original does: two modes (transcribe, or extract the audio
only), the same four MP3 quality steps, the same Arabic right-to-left window,
everything local — ffmpeg for the audio, whisper.cpp for the speech, no upload
and no API key.

## The frame below is the app drawing itself

![The window, rendered headlessly by GPUI](screenshots/window.png)

That is the real element tree this app builds, rendered by GPUI's own renderer
off-screen, by this command:

```sh
cargo test --test screenshot        # writes screenshots/window.png
```

It is rendered rather than photographed for a measured reason. On the machine
this was written on, GPUI opens a 32-bit ARGB window; the software Vulkan
driver there (lavapipe) and the GL backend both refuse to make a surface for
that visual, and the virtual X server refuses a 32-bit root screen outright
(`Xvfb :99 -screen 0 1400x900x32` → `Couldn't add screen 0`). A minimal wgpu
program that clears a *24-bit* window to a colour presents fine on the same
machine, so the box is not the problem — that window depth is. Off-screen
rendering has no such mismatch.

What that means, plainly: the interface you see is the app's own, drawn by the
framework, but **nobody has yet seen this window on a real desktop**. The Go
version (`go-native`) is the one that has been photographed running. If you
run this on Windows 11 or on a Linux desktop with a GPU, you will be the first
person to see it in a window.

What is proven on the machine it was built on:

- `cargo build` succeeds (about six minutes cold on one core).
- `cargo test` passes: the domain, the use cases with fake ports, the engine's
  line parser, the file writer, the layering rule, and the headless render
  above.
- The use cases run with no window at all, which is what the tests do.

## Run

```sh
./run.sh                       # opens the window
./run.sh /path/to/clip.mp4     # opens it with a file already loaded
```

`run.sh` builds in release mode and runs the binary. On a normal desktop it is
just `cargo build --release`. On a box without the `-dev` packages it also sets
`RUST_FONTCONFIG_DLOPEN=1` and a directory of `.so` symlinks, because the box
has the runtime libraries but not the development ones.

### Toolchain

- Rust stable (built with 1.100.1), edition 2021.
- `gpui = "0.3.0"`, `gpui_platform = "0.3.0"` with the `x11` feature. Without
  that feature the Linux platform builds headless-only and no window appears.
- `ffmpeg` and `ffprobe` on `PATH`.
- `whisper-cli` (whisper.cpp) on `PATH`, and ggml models in `V2T_MODELS`, or in
  `~/.cache/whisper.cpp`, or in `~/.local/share/whisper.cpp`, or
  `/tmp/whisper.cpp/models`. The app starts on `tiny` and lists the models it
  actually finds; without a model it still extracts audio and says so.

## Windows 11

The code is written to build and run there: the scratch directory comes from
the platform's own temp directory, the engine binary is looked up with `.exe`,
the models directory falls back to `USERPROFILE`, opening a folder uses
`explorer` rather than `xdg-open`, and the `x11` feature GPUI needs on Linux is
asked for only on Linux.

**Nobody has compiled this for Windows yet, including the machine it was
written on.** That machine tried and could not: `cargo check --target
x86_64-pc-windows-msvc` was killed by the out-of-memory killer while compiling
the `windows` crate, twice, the second time with debug info off. It never
reached this app's own code. So the portability above is by inspection, not by
compiler. The check that settles it takes about thirty seconds on a machine
with real memory, and it is yours to run:

```powershell
rustup target add x86_64-pc-windows-msvc
cargo check --target x86_64-pc-windows-msvc
```

1. **Rust.** Install [rustup](https://rustup.rs/) and, when it asks, the
   *Desktop development with C++* workload of Visual Studio Build Tools (the
   MSVC linker is what Rust needs on Windows). Then:

   ```powershell
   rustup default stable
   ```

2. **ffmpeg.** Either `winget install Gyan.FFmpeg`, or download a build from
   <https://www.gyan.dev/ffmpeg/builds/> and put its `bin` folder on `PATH`.
   Check with `ffmpeg -version` and `ffprobe -version` in a new terminal.

3. **whisper.cpp.** You need two things: the `whisper-cli` binary and one model
   file.
   - Binary: take a Windows release from
     <https://github.com/ggml-org/whisper.cpp/releases> (or build it: `cmake -B
     build -DWHISPER_BUILD_TESTS=OFF`, then `cmake --build build --config
     Release`). Put `whisper-cli.exe` somewhere on `PATH`.
   - Model: download `ggml-tiny.bin` from
     <https://huggingface.co/ggerganov/whisper.cpp/tree/main> (about 75 MB).
     Put it in one folder and point the app at that folder:

     ```powershell
     setx V2T_MODELS "%USERPROFILE%\whisper-models"
     ```

     Without a model the app still extracts audio and says it cannot
     transcribe; it never pretends to have a transcript.

4. **Run it.**

   ```powershell
   cargo run --release
   cargo run --release -- "C:\path\to\clip.mp4"
   ```

   The window is Arabic and reads right to left. The transcript stays in the
   language it was spoken in.

If the window opens and paints nothing, that is a GPU surface problem, not a
build problem — the same one that kept this window off a screen on the machine
it was written on. Try `set WGPU_BACKEND=gl` or `set WGPU_BACKEND=vulkan`
before running, and if neither works, an up-to-date GPU driver is the thing to
look at.

## The layers

```
domain  <-  application  <-  infrastructure
                        <-  ui  <-  main
```

- `src/domain.rs` — media, formats, the four quality steps and their bitrates,
  models, languages, segments, transcripts. No toolkit, no tools.
- `src/application.rs` — the use cases over ports: `Probe`, `AudioExtractor`,
  `Transcriber`, `Files`, `Workspace`, `Opener`. It knows the order of the work
  and nothing about how any of it is done.
- `src/infrastructure/` — ffmpeg and ffprobe, whisper.cpp, the file writer
  (UTF-8 BOM and CRLF, like the original), the scratch directory, xdg-open.
- `src/ui.rs` — the GPUI window. It calls the use cases and draws what they
  report.
- `src/main.rs` — the composition root: it picks the tools this machine has.

`tests/architecture.rs` enforces the rule rather than describing it: the domain
and the use cases must not mention the toolkit, the UI must not spawn processes
or build engine commands, and the infrastructure must not import GPUI.

## Parity with the Python original

Done: two modes; drag and drop (a file argument and the chooser; GPUI's own drop
targets are not wired yet — see below); open folder; save as for the text and
for the extracted audio; the four MP3 quality steps (VBR best, then 128, 64 and
32 kbps, WAV PCM 16 kHz mono); right-to-left Arabic; segment times beside their
lines; the pane follows the newest segment.

Not done, and known: settings beyond model and language (the pickers cycle
through their options rather than opening a menu); the job manager; Windows
packaging; cancellation stops the window's wait but the engine finishes the
window it is on; GPUI drag-and-drop is not wired to the drop zone yet, so a file
arrives through the chooser or the command line.
