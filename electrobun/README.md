# فيديو إلى نص — Electrobun

The same app as the Python original in this repository, rebuilt with
[Electrobun](https://electrobun.dev): a Bun main process, and the app's own React
page in the operating system's webview — WebView2 on Windows, WebKitGTK on
Linux, WKWebView on macOS. It sits beside the Python app (`python/`), the Go rewrite (`go/`) and the Rust
rewrite (`rust/`).

## What the original does, and what this does differently

The Python app is a desktop transcription tool that runs entirely on the
machine: pick a video or audio file, extract its audio with ffmpeg (or PyAV if
ffmpeg is absent), transcribe it locally with Whisper, stream the text to the
screen segment by segment as it arrives, and save it as a `.txt` with a BOM and
CRLF so Notepad shows Arabic correctly. It also has an audio-only mode that
extracts and saves the audio as WAV or MP3 at one of four quality steps, with no
transcription at all.

This version does the same work with the same window design:

| | Python original | This version |
| --- | --- | --- |
| Language / runtime | Python 3.12 + pywebview | TypeScript on Bun 1.4 (Electrobun 2.0.8) |
| Window | pywebview (WebView2 / WebKitGTK) | Electrobun: system webview, native window |
| Page | React 19 + Vite, built into `presentation/ui` | **the same React app**, built by Vite into `views/mainview` |
| Bridge | `pywebview.api` + shared state | Electrobun typed RPC + one-way messages |
| Contract | oRPC contract (`python/ui-src/src/rpc/contract.ts`) | **the same contract**, shared by page and main process |
| Engine | faster-whisper (CTranslate2) | whisper.cpp (`whisper-cli`), like the Go and Rust rewrites |
| Audio | ffmpeg, PyAV as a fallback | ffmpeg only (no PyAV equivalent on this side) |
| Save dialog | native save dialog, name included | **folder chooser**: Electrobun's core has no save dialog, so the file is written into the folder you pick under the name the app suggests (the source's own name: `lecture.mp4` becomes `lecture.txt`, `clip.mp4` becomes `clip.wav` or `clip.mp3`) |
| Drag and drop | pywebview's drop event (real path) | not wired: a webview page gets no file path, so the chooser or a command-line argument is used |

Reused from the original, unchanged: `App.tsx`, `store.ts`, `ui/icons.tsx`,
`App.css`, `index.css` (the Windows 11 Fluent design system, light and dark
following the OS), and the oRPC contract. Two things changed in the page: the
module it imports for pushed state, and how it learns the bridge is up. The
transport core the page's oRPC link is built on was written to be
transport-neutral, so it came over as-is apart from a few error strings.

The UI language is English, exactly as `python/ui-src` is today: this page is the
original's English UI, reused as it is, so nobody opens this directory expecting
the Arabic interface the Python app has. The transcript pane keeps `dir="auto"`,
so Arabic text transcribes and displays right to left inside it.

## A picture, and why there is not one of the window

There is no screenshot of the window in this branch, and that is a fact about
the machine this was built on, not a choice. The launcher's own words:

```
[LAUNCHER] Electrobun cannot start because Linux desktop runtime libraries are missing.
[LAUNCHER] Missing shared libraries:
  - libwebkit2gtk-4.1.so.0
  - libsoup-3.0.so.0
  - libjavascriptcoregtk-4.1.so.0
  - libayatana-appindicator3.so.1
```

This box has WebKitGTK **4.0**, and Electrobun's Linux core needs **4.1** (a
different soname, not a version bump). There is no root here to install the
runtime packages, and fetching the four `.deb`s and unpacking them into a
prefix is not something this run completed. What that means for the README is
simple: **the first frame of this app will be seen by you, on your machine.**

The build, however, is real: `hutch electrobun build --env=canary` produces a
complete app bundle at `build/canary-linux-x64/` (launcher, `bin/`, `Resources/`,
a `.desktop` file) on this box.

## Run it

Install Electrobun's build tool once (macOS and Linux):

```sh
curl -fsSL https://hutch.blackboard.sh/hutch/install.sh | sh
```

On Windows 11, in PowerShell:

```powershell
& ([scriptblock]::Create((irm https://hutch.blackboard.sh/hutch/install.ps1)))
```

Then, from this `electrobun/` directory (`./run.sh`, or `run.bat` on Windows,
does the same as the three lines below):

```sh
hutch run install   # once: resolves package.json into hutch.lock and projects the SDK
hutch run start     # builds the page, then builds and launches the app
```

`hutch run start` is the one command: it prepares the Electrobun devkit, runs
Vite over `src/mainview`, and launches the app. `hutch run dev` does the same and
watches the main process; `hutch run build` produces a release build. On Windows
the same three commands work in PowerShell, because Hutch and Vite are both
cross-platform.

You can also pass a file to open with it:

```sh
hutch electrobun dev /path/to/lecture.mp4
```

### The tools it drives

| Tool | Why | Where it is looked for |
| --- | --- | --- |
| `ffmpeg` | audio extraction, and MP3 encoding | `PATH` |
| `ffprobe` | duration, and whether a file has audio at all | `PATH` (optional) |
| `whisper-cli` (whisper.cpp) | the transcription engine | `PATH` |
| `ggml-<model>.bin` | the model itself | `V2T_MODELS`, then `~/.cache/whisper.cpp`, `~/.local/share/whisper.cpp`, `%LOCALAPPDATA%\whisper.cpp\models`, then the temp dir |

Without ffmpeg nothing can be extracted. Without whisper.cpp the app still
opens, audio-only mode still works, and a transcribe request fails with the
sentence that says what to install. Without a model the app says which folder it
looked in.

Getting the engine on Windows 11:

```powershell
winget install Gyan.FFmpeg
git clone https://github.com/ggml-org/whisper.cpp
cmake -B whisper.cpp\build -DCMAKE_BUILD_TYPE=Release -DWHISPER_BUILD_TESTS=OFF
cmake --build whisper.cpp\build --config Release --target whisper-cli
# then put whisper-cli.exe on PATH, and a model in the folder the app prints:
curl -L -o "$env:LOCALAPPDATA\whisper.cpp\models\ggml-tiny.bin" `
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin
```

The app opens with the model it finds installed, not the one it would prefer:
`medium` is the default, and if it is not downloaded the app starts on what is
there and says so next to each model in the list.

## The layers

```
src/
  domain/          what the app works with: file kinds, formats, the four MP3
                   quality steps, stages, segments, transcripts, the model
                   catalog. Imports nothing.
  application/     the use cases over ports: transcribe, audio-only, save text,
                   and the job manager (one job at a time, a snapshot the page
                   can read). Imports the domain only.
  infrastructure/  the ports, implemented: ffmpeg, MP3, whisper.cpp, the text
                   file, the scratch directory, settings, the folder opener.
  bun/             the main process: the RPC bridge, the job stream, and the
                   composition root that picks this machine's tools.
  mainview/        the page: the original React UI, the Electrobun transport, and
                   the oRPC client over it.
  shared/          the contract both sides compile against.
orpc-electrobun/   the reusable oRPC-over-Electrobun package the app is built
                   on: its own package.json, its own tests, nothing of this app
                   in it.
```

`tests/architecture.test.ts` enforces the rule instead of describing it: the
domain may not import anything outside itself; the use cases may not spawn a
process, may not reach into the infrastructure and may not mention Electrobun;
the infrastructure may not mention Electrobun either; and in the page, exactly
one file is allowed to import the view SDK.

### Which call goes where

Two things cross the window boundary, and they are deliberately different:

- **Calls go through oRPC**, over Electrobun's own transport, using the
  `orpc-electrobun` package in `orpc-electrobun/` beside this app. The eleven
  procedures in `src/shared/contract.ts` are served by an oRPC router in
  `src/bun/router.ts`, and the page calls them with a client the package builds
  from that same contract. There is no hand-written link: the page's `orpc` is
  the package's client, and `watch_job` is an oRPC stream — the page for-awaits a
  typed async iterator.
- **Pushes stay on Electrobun's messages.** A pushed value is not a call: the
  main process pushes `vtt_file` / `vtt_error` to the page when a path arrives
  from outside it, and the page says `pageReady` once its listeners are attached.
  Routing a push through a request/response contract to make a point would make
  the app worse.

The package is a `file:` dependency, so `hutch install` copies it into
`node_modules`; after editing it, run `hutch install` again or the app will keep
using the copy.

## Parity with the Python original

Done: the two modes; the file chooser; a file named on the command line; segment
by segment streaming with the pane following the newest line; progress that
moves during extraction and transcription; the four MP3 quality steps and WAV
16 kHz mono; save as for the text (UTF-8 BOM, CRLF) and for the audio; open
folder; the same settings, remembered in the platform's config directory; the
same Arabic-safe transcript pane; light and dark following the OS.

Not done, and known: drag and drop (no file path reaches a webview page — use
the chooser or the command line); a native save dialog with a name you type
(Electrobun has none, so you pick a folder and the app writes the suggested name
into it — the name is not yours to choose in this version); the `medium` model is not downloaded
here, so a real transcription has not been run on this branch; cancellation
stops the wait and kills ffmpeg or the engine it spawned, but the engine's
current window is not checkpointed.

## Tests

```sh
hutch run test        # bun test, app and package
hutch run typecheck   # tsc --noEmit
cd orpc-electrobun && bun test && bunx tsc --noEmit   # the package on its own
```

What they cover: the app's own procedures through the package over a pair of
ports standing in for the window boundary (a typed `bootstrap`, an error, a
streamed `watch_job`, a subscription that starts after the job ended, a
snapshot); the domain (extensions, clock, segments, transcript text,
quality steps); the use cases over fakes with no ffmpeg, no engine and no
window; the job manager; the bridge (bootstrap, choosing, starting, stream order
and replay, saving, settings, pushed files); the infrastructure against real
ffmpeg — a generated tone extracted to mono 16 kHz, an MP3 encoded, a file with
no audio track refused, a live child aborted — and the whisper.cpp line parser
against the engine's own output shapes.
