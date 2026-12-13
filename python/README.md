# Video & Audio to Text

This is the Python implementation, in `python/`. The repository root README
lists all four implementations; this file covers this one.

A desktop app with an Arabic UI that runs entirely on your machine. It has two modes:

- **Transcribe**: pick a video or audio file, extract the audio, transcribe it locally with Whisper, stream the text to the screen segment by segment as it arrives, then save it as a `.txt` file.
- **Audio only**: extract the audio and save it as a file (WAV or MP3) with no transcription.

Everything runs locally: no server uploads, no API key, no internet after the first model download.

---

## 1. Requirements

| Requirement         | Details                                                                      |
| ------------------- | ---------------------------------------------------------------------------- |
| Windows 10 or 11    | The app also runs on macOS and Linux, but these instructions cover Windows   |
| Python 3.11 or 3.12 | No manual install needed — `uv` downloads it automatically                   |
| `uv`                | Package and project manager (replaces pip + virtualenv)                      |
| Disk space          | ~100 MB (tiny model) up to ~3.2 GB (large-v3), plus temporary audio storage  |
| ffmpeg              | **Optional** — if absent the app extracts audio via the bundled PyAV library |

### Install `uv` on Windows

Open PowerShell and run:

```powershell
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
```

Then close and reopen PowerShell, and verify:

```powershell
uv --version
```

> To install ffmpeg (faster audio extraction on large files):
> `winget install Gyan.FFmpeg` — then open a new terminal window. The app finds it on the PATH automatically; if it's absent, PyAV is used instead with no other impact.

---

## 2. Running the app

From inside `python/`:

```powershell
uv sync
uv run video-to-text
```

Or double-click `run.bat`.

- `uv sync` on first run downloads Python 3.12 and all dependencies (a few minutes on a normal connection).
- The first launch downloads the Whisper model (default: medium ≈ 1.5 GB) once, then caches it in `%USERPROFILE%\.cache\huggingface`.

### How to use it

0. Choose a mode at the top: **Transcribe** (default) or **Audio only**.
1. Drag a file onto the drop zone, or click **Choose file**.
2. The default model size is **medium** (best Arabic accuracy). Switch to **small** on a slow machine. Leave the language set to **Auto** unless you know the source language.
3. Click **Start**. Text streams in segment by segment; the progress bar shows the current stage and percentage.
4. **Save txt** writes the result as UTF-8 with BOM and CRLF line endings, so Arabic displays correctly in Notepad.

### Audio only mode

- Choose a format: **WAV (16 kHz mono)** — always available, works with any AI tool — or **MP3**.
- **MP3 requires ffmpeg**. If ffmpeg is not installed, the MP3 option appears disabled in the UI; the app continues with WAV without issue (PyAV handles decoding; only MP3 encoding needs ffmpeg).
- When you click **Start**, a save dialog opens with a suggested name `<original filename>.wav` (or `.mp3`) in the same folder as the source file. You can change the destination.
- After extraction, the output path appears in the UI along with **Open folder** and **Save as** buttons.

> Drag-and-drop uses pywebview's drop event (which delivers the real file path). If your system or pywebview version doesn't support it, the **Choose file** button does the same thing.

---

## 3. Models: size and expected time

Sizes below are download sizes. Times are estimates for one hour of audio on an average laptop (CPU, 4–8 cores, no GPU); actual time varies significantly by processor.

| Model                | Download | ~1 hour of audio | Arabic accuracy        |
| -------------------- | -------- | ---------------- | ---------------------- |
| tiny                 | ~75 MB   | 8–12 min         | Weak                   |
| base                 | ~145 MB  | 15–20 min        | Acceptable             |
| small                | ~484 MB  | 25–35 min        | Good                   |
| **medium** (default) | ~1.5 GB  | 60–90 min        | Much better for Arabic |
| large-v3             | ~3.0 GB  | 2–3 hours        | Best                   |

A benchmark from development (single-core server, no GPU): 20 seconds of audio extracted and transcribed by `tiny` in ~3 seconds — roughly 6× real-time on one core. The table above is calibrated for a 4–8 core laptop, so your results will likely be faster.

Notes:

- Time scales roughly with audio length: 30 minutes of audio ≈ half the figures above.
- On a machine with an NVIDIA GPU, the app uses it automatically (`float16`), reducing times to roughly 5–10% of the CPU figures.
- Long files don't create a memory problem: the model is loaded once into RAM, not reloaded per chunk.

---

## 4. Development commands

```powershell
uv sync                 # install everything including dev tools
uv run ruff check .     # lint
uv run ruff format .    # format
uv run ty check         # type check
uv run pytest -q        # tests
```

---

## 5. Project structure (Clean Architecture)

```
src/video_to_text/
├── domain/            # Entities and ports — zero third-party imports
│   ├── models.py      # Segment, Transcript, Progress, Stage
│   ├── errors.py      # Domain errors with Arabic messages
│   └── ports.py       # AudioExtractor, Transcriber, TextWriter, TempWorkspace
├── application/       # Use cases and orchestration
│   ├── use_case.py    # Extract → transcribe → emit events
│   ├── extract_audio.py # Standalone use case: audio only (WAV/MP3)
│   ├── events.py      # Progress event construction (shared by both use cases)
│   ├── validation.py  # Shared input file validation
│   ├── job_manager.py # Worker thread + state snapshot for the UI
│   ├── save_text.py   # Text saving
│   ├── cancellation.py
│   └── models.py      # TranscribeRequest, JobEvent, JobSnapshot
├── infrastructure/    # Concrete implementations
│   ├── audio/         # ffmpeg + PyAV + fallback chain + MP3 encoder
│   ├── transcription/ # faster-whisper + model catalog
│   └── storage/       # txt writer, file copy, JSON settings, temp workspace
└── presentation/      # pywebview
    ├── app.py         # Wiring and startup
    ├── bridge.py      # pywebview.api
    ├── event_push.py  # Python → JS event push
    └── ui/            # index.html + style.css + app.js (Arabic RTL)
```

Dependencies all point inward: `presentation → application → domain`. `infrastructure` implements the domain ports. The domain layer has no knowledge of Whisper, pywebview, or ffmpeg.

### Adding another transcription engine (e.g. an API) later

Implement the `Transcriber` port from `domain/ports.py`:

```python
class OpenAITranscriber:
    def transcribe(self, audio, *, language, on_segment, on_progress=None) -> Transcript: ...
```

Then swap the line that constructs `FasterWhisperFactory()` in `presentation/app.py`. Nothing else changes — the use case and UI work against the port, not the implementation.

---

## 6. What has actually been tested

Verified during development:

- `uv sync` on a clean environment; `uv.lock` generated and covers Windows, macOS, and Linux.
- `uv run ruff check .` and `uv run ruff format --check .` pass clean.
- `uv run ty check` passes clean (zero type errors).
- `uv run pytest -q` → 20 tests pass (domain, use case, job manager, storage).
- Real transcription from an mp4 file: audio extracted by ffmpeg, transcribed by faster-whisper, text streamed segment by segment during processing (not buffered to the end).
- PyAV-only extraction path (no ffmpeg) on the same file: mono 16 kHz WAV with correct duration.
- Text save: UTF-8 with BOM and CRLF line endings.
- Audio only mode end-to-end on a real mp4: produced a WAV (800 KB) and an MP3 (164 KB), both 25.02 seconds matching the source; all stages and progress events fired correctly.

What has **not** been verified: the pywebview window itself was not launched (no display or Windows environment during development), so drag-and-drop and the visual UI need confirmation on first run. If drag-and-drop doesn't work, the **Choose file** button is a full substitute.

---

## 7. Known limitations

- **Cancellation** happens between steps: audio extraction (ffmpeg/PyAV) is not interrupted mid-stream, so cancellation waits a second or two for the current step to finish.
- **Large model + low RAM**: `medium` and `large-v3` need roughly 2–3 GB of free RAM. On a 4 GB machine, use `small` from the model size dropdown.
- **Transcription is not human-edited**: names, numbers, and technical terms can be wrong, especially with smaller models.
- Output is `.txt` only — no Word export in the current version.
