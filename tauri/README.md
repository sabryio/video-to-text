# Video & Audio to Text — Tauri

The same app as the Python original, in a Tauri window: a Rust core, the app's
own React page in the system webview, and oRPC over Tauri's commands and events.

## What it does

Point it at a video or audio file and it either transcribes it to text or
extracts the audio and stops. Same two modes, same file types, same Whisper
models as the original.

## What this version does differently

- **Rust instead of Python.** The domain, the use cases and the tools are a Rust
  crate (`crates/vtt-core`), taken unchanged from the GPUI rewrite on the
  `rust/gpui` branch: the same ffmpeg and whisper.cpp calls, the same rules about
  which files it will read. What is new is the crate boundary, because a Tauri
  app is a library plus a binary and the core has to be testable without either.
- **The same page, on a different transport.** `src/mainview` is the Electrobun
  version's React UI copied as it is: `App.tsx`, `store.ts`, the icons and both
  stylesheets, with one import changed - the name of the module that knows the
  transport. `src/shared/contract.ts` is the same contract file, copied, so the
  page's calls are typed against the same schema. The page is the original's
  English UI, reused; it has not been restyled or translated.
- **oRPC over Tauri's own IPC, written here.** `orpc-tauri/` is our own adapter,
  not `tauri-plugin-orpc` and not the JSR link package. It depends on
  `@orpc/client` and `@orpc/contract` and on nothing else - not on Tauri's
  JavaScript API either, which is injected, so the package's tests run against a
  stand-in host.

### Requests go through the contract, pushes do not

A call is a request and it goes through the oRPC contract, so the page and the
Rust side are typed by one schema. A push is not a call: the `state` event the
Rust side uses to hand the page a value carries no answer and nothing awaits it,
so it stays on Tauri's own event channel rather than being dressed up as a
procedure. The `watch_job` stream is a request - it is opened by a call and it
answers with a stream of values - so it is in the contract, and its path is
proven by the package's tests rather than by the app's use of it.

### Why the ids live in two namespaces

Tauri gives two mechanisms and no third: a command answers exactly once, an event
answers nothing, and a streaming procedure needs both. So a correlation id has to
cross from one to the other, and the rule that keeps a call and a push apart is
structural rather than a convention: calls are `c-1`, `c-2` in a command's
arguments and return value; streams are `s-1`, `s-2` in an event's payload and
nowhere else. The link refuses a response whose id is not the one it sent,
refuses a stream id in the call namespace, and ignores frames naming another
stream. The tests prove it specifically: a frame carrying a call's id reaches no
stream and resolves no call, a late reply for another call is refused, and
giving up on a stream sends `orpc_cancel`.

## Running it

```sh
cd tauri && bun install && bun run tauri dev
```

That is the whole thing on Linux or Windows 11. `bun run tauri build` makes the
bundle. The page alone can be built without the shell: `bun run build:view`.

## Windows 11

1. Install Rust: <https://rustup.rs>. The MSVC toolchain is the default on
   Windows; it needs "Desktop development with C++" from the Visual Studio Build
   Tools, which the installer offers.
2. Install Bun: `powershell -c "irm bun.sh/install.ps1 | iex"`.
3. Install ffmpeg and whisper.cpp and put both on `PATH`: `ffmpeg`, `ffprobe`,
   and `whisper-cli` (or `whisper-cpp`). The app finds them by name, the same way
   the Python original does.
4. `cd tauri && bun install && bun run tauri dev`.

WebView2 ships with Windows 11, so there is nothing to install for the window.
Nothing in this version is Linux-specific; the crate, the page and the adapter
are the same on both.

## What was proven here, and what was not

Proven on the box this was written on (Linux, no desktop webview):

- `cargo test -p vtt-core` — 17 tests, the domain and the use cases.
- `cd orpc-tauri && bun test` — 14 tests: a typed call, an error and a stream
  in-process, and again over a real WebSocket where a command is one frame kind
  and an event another, plus the correlation tests described above.
- `bun run typecheck` — clean for the page and for the adapter.
- `bun run build:view` — Vite builds the page.

Not proven, and this is the part to check first on a machine that can:

- **The Rust shell has never been compiled.** `tauri-build` needs
  `webkit2gtk-4.1`, which this box does not have, so the build stops before our
  code:

  ```
  [LAUNCHER] Electrobun cannot start because Linux desktop runtime libraries are missing.
  Missing shared libraries: libwebkit2gtk-4.1.so.0, libsoup-3.0.so.0,
  libjavascriptcoregtk-4.1.so.0, libayatana-appindicator3.so.1
  ```

  and `pkg-config --exists webkit2gtk-4.1` fails too. Nothing about that error is
  specific to Electrobun: it is the GTK webview both toolkits sit on.
- **No window has been opened**, so no screenshot of this version exists. The
  page is the Electrobun version's page; the shell around it is what is new.
- **The icons are Tauri's scaffold placeholders.** They are copied from the
  template so the bundle builds; they are not this app's icons.

## Layout

```
tauri/
  crates/vtt-core/   the domain, the use cases, the tools (Rust, 17 tests)
  orpc-tauri/        oRPC over Tauri's commands and events (14 tests)
  src/mainview/      the page: the Electrobun version's React UI, reused
  src/shared/        the contract, copied from the Electrobun version
  src-tauri/         the shell: the commands, the router, the window config
```

The workspace at `tauri/Cargo.toml` holds `crates/vtt-core` and excludes
`src-tauri`, so the core builds and tests on a machine with no webview at all -
which is exactly how it was checked here.
