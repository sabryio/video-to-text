import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import "./App.css";
import { orpc } from "./rpc";
import { onStateChange, readState, whenReady } from "./electrobun-state";
import { initial, reduce, renderBody, STAGE_LABEL } from "./store";
import type { FileInfo, Mode } from "./store";
import {
  AppMarkIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  CopyIcon,
  DeleteIcon,
  DismissIcon,
  FileIcon,
  FolderIcon,
  PlayIcon,
  SaveIcon,
  SlidersIcon,
  TextIcon,
  VideoIcon,
  WarningIcon,
  WaveIcon,
} from "./ui/icons";

/** App-owned state keys for drag-and-drop pushes from Python. */
const STATE_FILE_KEY = "vtt_file";
const STATE_ERROR_KEY = "vtt_error";

// ─── Sub-components ───────────────────────────────────────────────────────────

function ModeTab({
  label,
  icon,
  active,
  disabled,
  onClick,
}: {
  label: string;
  icon: React.ReactNode;
  active: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      disabled={disabled}
      onClick={onClick}
      className={
        active ? "segmented__item segmented__item--active" : "segmented__item"
      }
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}

function ProgressBar({ percent }: { percent: number }) {
  return (
    <div
      className="progress__track"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
    >
      <div className="progress__value" style={{ width: `${percent}%` }} />
    </div>
  );
}

// ─── App ──────────────────────────────────────────────────────────────────────

export default function App() {
  const [s, dispatch] = useReducer(reduce, initial);
  const textBoxRef = useRef<HTMLPreElement>(null);
  const watchAbortRef = useRef<AbortController | null>(null);
  const [dragging, setDragging] = useState(false);

  // ── app-owned state subscriptions (pushes from outside the page) ───────────
  // The main process pushes vtt_file / vtt_error (a file named on the command
  // line, or a path it refused); we subscribe to our own keys through the
  // generic state module, so the rpc link stays domain-neutral. A value pushed
  // before this effect ran is still readable, so drain the cache once.
  useEffect(() => {
    const applyFile = (value: unknown) => {
      const file = value as FileInfo | null;
      if (file) dispatch({ type: "SET_FILE", file });
    };
    const applyError = (value: unknown) => {
      dispatch({ type: "JOB_FAILED", error: String(value || "Invalid file") });
    };

    const unsubscribeFile = onStateChange(STATE_FILE_KEY, applyFile);
    const unsubscribeError = onStateChange(STATE_ERROR_KEY, applyError);

    applyFile(readState(STATE_FILE_KEY));
    const initialError = readState(STATE_ERROR_KEY);
    if (initialError != null) applyError(initialError);

    return () => {
      unsubscribeFile();
      unsubscribeError();
    };
  }, []);

  // ── bootstrap ──────────────────────────────────────────────────────────────
  const bootstrap = useCallback(async () => {
    try {
      const data = await orpc.bootstrap();
      dispatch({ type: "BOOTSTRAP", data });
      if (data.running) {
        dispatch({ type: "SET_RUNNING", running: true });
        dispatch({ type: "STATUS", msg: "A job is already running" });
      }
    } catch (e) {
      dispatch({ type: "JOB_FAILED", error: `Failed to load settings: ${e}` });
    }
  }, []);

  // The transport exists as soon as the module is loaded, so there is no
  // "bridge is up" event to wait for; whenReady() resolves once the page has
  // told the main process its listeners are attached.
  useEffect(() => {
    let cancelled = false;
    void whenReady().then(() => {
      if (!cancelled) void bootstrap();
    });
    return () => {
      cancelled = true;
    };
  }, [bootstrap]);

  // ── auto-scroll transcript ─────────────────────────────────────────────────
  useEffect(() => {
    const el = textBoxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [s.segments, s.text]);

  // ── watch_job stream ───────────────────────────────────────────────────────
  const watchJob = useCallback(async (jobId: string) => {
    watchAbortRef.current?.abort();
    const abort = new AbortController();
    watchAbortRef.current = abort;

    try {
      const stream = await orpc.watch_job({ jobId }, { signal: abort.signal });

      for await (const ev of stream) {
        if (abort.signal.aborted) break;

        if ("stage" in ev && ev.stage) {
          dispatch({
            type: "SET_STAGE",
            stage: ev.stage,
            percent: ev.percent ?? 0,
            message: ev.message ?? "",
          });
        }

        switch (ev.kind) {
          case "segment":
            dispatch({ type: "ADD_SEGMENT", segment: ev.segment });
            break;
          case "finished":
            dispatch({
              type: "JOB_FINISHED",
              segments: ev.transcript?.segments ?? [],
              text: ev.transcript?.text ?? "",
              lang: ev.transcript?.language ?? "",
              outputPath: ev.outputPath ?? "",
            });
            break;
          case "failed":
            dispatch({
              type: "JOB_FAILED",
              error: ev.error || ev.message || "Job failed",
            });
            break;
          case "cancelled":
            dispatch({ type: "JOB_CANCELLED" });
            break;
        }
      }
    } catch (e) {
      if (!abort.signal.aborted) {
        dispatch({ type: "JOB_FAILED", error: `Stream error: ${e}` });
      }
    } finally {
      watchAbortRef.current = null;
    }
  }, []);

  // ── elapsed poll (snapshot only — stream handles all state) ───────────────
  useEffect(() => {
    if (!s.running) return;
    const id = setInterval(async () => {
      try {
        const snap = await orpc.snapshot();
        dispatch({ type: "SET_ELAPSED", elapsed: snap.elapsed ?? 0 });
      } catch {
        /* non-fatal */
      }
    }, 1200);
    return () => clearInterval(id);
  }, [s.running]);

  // ── drag-and-drop (browser-side fallback) ─────────────────────────────────
  const onDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragging(true);
  }, []);

  const onDragLeave = useCallback(() => setDragging(false), []);

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const f = e.dataTransfer?.files?.[0] as
      | (File & { path?: string })
      | undefined;
    const path = f?.path;
    if (!path) return;
    orpc
      .use_path({ path })
      .then((info) => {
        if (!("cancelled" in info)) dispatch({ type: "SET_FILE", file: info });
      })
      .catch((err: unknown) =>
        dispatch({ type: "JOB_FAILED", error: String(err) }),
      );
  }, []);

  // ── actions ───────────────────────────────────────────────────────────────
  const chooseFile = async () => {
    try {
      const info = await orpc.choose_file();
      if (!("cancelled" in info)) dispatch({ type: "SET_FILE", file: info });
    } catch (e) {
      dispatch({ type: "JOB_FAILED", error: `Could not open file: ${e}` });
    }
  };

  const startJob = async () => {
    if (!s.file) return;
    dispatch({ type: "JOB_STARTED", outputPath: "" });
    try {
      await orpc.save_settings({
        model_size: s.modelSize,
        language: s.language,
        timestamps: s.timestamps,
        quality: s.quality,
      });
      const result = await orpc.start({
        path: s.file.path,
        mode: s.mode,
        format: s.format,
        quality: s.quality,
        model_size: s.modelSize,
        language: s.language,
      });

      if ("cancelled" in result) {
        dispatch({ type: "SET_RUNNING", running: false });
        dispatch({ type: "STATUS", msg: "Save location cancelled" });
        return;
      }

      if ("outputPath" in result) {
        dispatch({ type: "JOB_STARTED", outputPath: result.outputPath });
      }

      void watchJob(result.jobId);
    } catch (e) {
      dispatch({ type: "JOB_FAILED", error: `Could not start job: ${e}` });
    }
  };

  const cancelJob = async () => {
    dispatch({ type: "STATUS", msg: "Cancelling..." });
    watchAbortRef.current?.abort();
    try {
      await orpc.cancel();
    } catch (e) {
      dispatch({ type: "JOB_FAILED", error: `Could not cancel: ${e}` });
    }
  };

  const saveText = async () => {
    try {
      const result = await orpc.save_text({
        timestamps: s.timestamps,
        source: s.file?.path ?? "transcript.txt",
      });
      if (!("cancelled" in result) && result.path) {
        dispatch({ type: "SAVED_TEXT", path: result.path });
      }
    } catch (e) {
      dispatch({ type: "JOB_FAILED", error: `Could not save: ${e}` });
    }
  };

  const copyText = async () => {
    const body = renderBody(s.segments, s.text, s.timestamps);
    if (!body.trim()) return;
    try {
      await navigator.clipboard.writeText(body);
      dispatch({ type: "STATUS", msg: "Text copied", tone: "ok" });
    } catch {
      const area = document.createElement("textarea");
      area.value = body;
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      document.body.removeChild(area);
      dispatch({ type: "STATUS", msg: "Text copied", tone: "ok" });
    }
  };

  const openFolder = async (path: string) => {
    try {
      await orpc.open_folder({ path });
    } catch (e) {
      dispatch({ type: "JOB_FAILED", error: `Could not open folder: ${e}` });
    }
  };

  const saveAudioAs = async () => {
    if (!s.outputPath) return;
    try {
      const result = await orpc.save_audio_copy({ path: s.outputPath });
      if (!("cancelled" in result) && result.path) {
        dispatch({ type: "SAVED_AUDIO", path: result.path });
      }
    } catch (e) {
      dispatch({ type: "JOB_FAILED", error: `Could not save: ${e}` });
    }
  };

  // ── derived ───────────────────────────────────────────────────────────────
  const body = renderBody(s.segments, s.text, s.timestamps);
  const hasText = body.trim().length > 0;
  const isAudio = s.mode === "audio";
  const chosenFormat = s.formats.find((f) => f.name === s.format);
  const chosenQuality = s.qualities.find((q) => q.name === s.quality);
  const stageLabel = STAGE_LABEL[s.stage] ?? s.stage;
  const showStage = s.running || s.stage !== "queued";
  const stageTone =
    s.statusTone === "ok"
      ? " badge--ok"
      : s.statusTone === "bad"
        ? " badge--bad"
        : "";
  const statusTone =
    s.statusTone === "ok"
      ? " status--ok"
      : s.statusTone === "bad"
        ? " status--bad"
        : "";

  // ── render ────────────────────────────────────────────────────────────────
  return (
    <div className="app">
      <div className="page">
        {/* Header */}
        <header className="page__head">
          <div className="page__identity">
            <span className="page__mark">
              <AppMarkIcon />
            </span>
            <div>
              <h1 className="page__title">Video &amp; Audio to Text</h1>
              <p className="page__subtitle">
                Everything runs on your machine: audio extraction then local
                transcription with Whisper. No uploads.
              </p>
            </div>
          </div>
          <div className="badges">
            <span className="badge badge--accent">
              {isAudio ? <WaveIcon /> : <TextIcon />}
              <span>{isAudio ? "Audio only" : "Transcribe"}</span>
            </span>
            {showStage && (
              <span className={`badge${stageTone}`}>
                {s.statusTone === "ok" ? (
                  <CheckIcon />
                ) : s.statusTone === "bad" ? (
                  <WarningIcon />
                ) : (
                  <span className="badge__dot" />
                )}
                <span>{stageLabel}</span>
              </span>
            )}
            {s.elapsed > 0 && (
              <span className="badge badge--mono">
                <ClockIcon />
                <span>{Math.round(s.elapsed)}s</span>
              </span>
            )}
            {s.file && (
              <span className="badge badge--mono">{s.file.sizeMb} MB</span>
            )}
          </div>
        </header>

        {/* Mode */}
        <div className="segmented" role="tablist" aria-label="Mode">
          {(["transcribe", "audio"] as Mode[]).map((m) => (
            <ModeTab
              key={m}
              label={m === "transcribe" ? "Transcribe" : "Audio only"}
              icon={m === "transcribe" ? <TextIcon /> : <WaveIcon />}
              active={s.mode === m}
              disabled={s.running}
              onClick={() => dispatch({ type: "SET_MODE", mode: m })}
            />
          ))}
        </div>

        {/* Drop zone */}
        <section
          id="dropzone"
          className={
            dragging ? "card dropzone dropzone--armed" : "card dropzone"
          }
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
        >
          <span className="dropzone__icon">
            <VideoIcon width={24} height={24} />
          </span>
          <div className="dropzone__body">
            <p className="dropzone__title">Drop a video or audio file here</p>
          </div>
          {s.file && (
            <div className="file-chip">
              <FileIcon />
              <span className="file-chip__name">{s.file.name}</span>
              <span className="file-chip__meta">{s.file.sizeMb} MB</span>
            </div>
          )}
          <button
            type="button"
            disabled={s.running}
            onClick={chooseFile}
            className="btn"
          >
            <FolderIcon />
            <span>Choose a file</span>
          </button>
        </section>

        {/* Settings */}
        <section className="card">
          <div className="card__head">
            <h2 className="card__title">
              <SlidersIcon />
              <span>Settings</span>
            </h2>
          </div>
          <div className="fields">
            {!isAudio && (
              <label className="field field--wide">
                <span className="field__label">Model size</span>
                <div className="select">
                  <select
                    value={s.modelSize}
                    onChange={(e) =>
                      dispatch({ type: "SET_MODEL", modelSize: e.target.value })
                    }
                  >
                    {s.models.map((m) => (
                      <option key={m.name} value={m.name}>
                        {m.name} — {m.hint} ({m.sizeMb} MB)
                      </option>
                    ))}
                  </select>
                  <ChevronDownIcon className="select__chevron" />
                </div>
              </label>
            )}

            {!isAudio && (
              <label className="field">
                <span className="field__label">Audio language</span>
                <div className="select">
                  <select
                    value={s.language}
                    onChange={(e) =>
                      dispatch({
                        type: "SET_LANGUAGE",
                        language: e.target.value,
                      })
                    }
                  >
                    <option value="auto">Auto-detect</option>
                    <option value="ar">Arabic</option>
                    <option value="en">English</option>
                  </select>
                  <ChevronDownIcon className="select__chevron" />
                </div>
              </label>
            )}

            {isAudio && (
              <label className="field">
                <span className="field__label">Audio format</span>
                <div className="select">
                  <select
                    value={s.format}
                    onChange={(e) =>
                      dispatch({ type: "SET_FORMAT", format: e.target.value })
                    }
                  >
                    {s.formats.map((f) => (
                      <option
                        key={f.name}
                        value={f.name}
                        disabled={!f.available}
                      >
                        {f.label}
                        {f.available ? "" : " — unavailable"}
                      </option>
                    ))}
                  </select>
                  <ChevronDownIcon className="select__chevron" />
                </div>
                {chosenFormat?.note && (
                  <small
                    className={
                      chosenFormat.available
                        ? "field__note field__note--muted"
                        : "field__note field__note--bad"
                    }
                  >
                    {chosenFormat.note}
                  </small>
                )}
              </label>
            )}

            {isAudio && (
              <label className="field">
                <span className="field__label">
                  Quality (smaller = smaller file)
                </span>
                <div className="select">
                  <select
                    value={s.quality}
                    disabled={s.format !== "mp3"}
                    onChange={(e) =>
                      dispatch({ type: "SET_QUALITY", quality: e.target.value })
                    }
                  >
                    {s.qualities.map((q) => (
                      <option key={q.name} value={q.name}>
                        {q.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDownIcon className="select__chevron" />
                </div>
                {s.format !== "mp3" ? (
                  <small className="field__note field__note--muted">
                    Quality applies to MP3 output — WAV is uncompressed.
                  </small>
                ) : (
                  chosenQuality?.note && (
                    <small className="field__note field__note--muted">
                      {chosenQuality.note}
                    </small>
                  )
                )}
              </label>
            )}

            {!isAudio && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={s.timestamps}
                  onChange={(e) =>
                    dispatch({
                      type: "SET_TIMESTAMPS",
                      timestamps: e.target.checked,
                    })
                  }
                />
                <span>Timestamps per segment</span>
              </label>
            )}
          </div>
        </section>

        {/* Run + progress */}
        <section className="card">
          <div className="card__head">
            <h2 className="card__title">
              <ClockIcon />
              <span>Progress</span>
            </h2>
            <div className="actions">
              <button
                type="button"
                disabled={s.running || !s.file}
                onClick={startJob}
                className="btn btn--accent"
              >
                <PlayIcon />
                <span>{isAudio ? "Extract audio" : "Start transcription"}</span>
              </button>
              <button
                type="button"
                disabled={!s.running}
                onClick={cancelJob}
                className="btn btn--critical"
              >
                <DismissIcon />
                <span>Cancel</span>
              </button>
            </div>
          </div>
          <div className="progress">
            <ProgressBar percent={s.percent} />
            <div className="progress__meta">
              {/* A failure sets the status and the panel hint to the same
                  sentence; printing it twice reads as a bug, so the status
                  line yields to the InfoBar that already carries it. */}
              <span className={`status${statusTone}`}>
                {s.statusMsg === s.hint ? "" : s.statusMsg}
              </span>
              {s.elapsed > 0 && <span>{Math.round(s.elapsed)}s elapsed</span>}
              <span>{Math.round(s.percent)}%</span>
            </div>
          </div>
        </section>

        {/* Transcript */}
        {!isAudio && (
          <section className="card transcript">
            <div className="card__head">
              <h2 className="card__title">
                <TextIcon />
                <span>Transcript</span>
              </h2>
              <div className="toolbar">
                <button
                  type="button"
                  className="btn btn--small"
                  disabled={!hasText}
                  onClick={copyText}
                >
                  <CopyIcon />
                  <span>Copy</span>
                </button>
                <button
                  type="button"
                  className="btn btn--small"
                  disabled={!hasText}
                  onClick={saveText}
                >
                  <SaveIcon />
                  <span>Save txt</span>
                </button>
                <button
                  type="button"
                  className="btn btn--small"
                  disabled={!s.savedPath}
                  onClick={() => openFolder(s.savedPath)}
                >
                  <FolderIcon />
                  <span>Open folder</span>
                </button>
                <button
                  type="button"
                  className="btn btn--small"
                  disabled={!hasText && !s.running}
                  onClick={() => dispatch({ type: "CLEAR_TEXT" })}
                >
                  <DeleteIcon />
                  <span>Clear</span>
                </button>
              </div>
            </div>
            <pre ref={textBoxRef} dir="auto" className="well transcript__body">
              {body}
            </pre>
            {s.hintBad ? (
              <div className="infobar">
                <span className="infobar__icon">
                  <WarningIcon />
                </span>
                <p className="infobar__body">{s.hint}</p>
              </div>
            ) : (
              <p className="transcript__hint">{s.hint}</p>
            )}
          </section>
        )}

        {/* Audio result */}
        {isAudio && s.showAudioResult && (
          <section className="card transcript">
            <div className="card__head">
              <h2 className="card__title">
                <WaveIcon />
                <span>Audio file</span>
              </h2>
              <div className="toolbar">
                <button
                  type="button"
                  className="btn btn--small"
                  onClick={() => openFolder(s.outputPath)}
                >
                  <FolderIcon />
                  <span>Open folder</span>
                </button>
                <button
                  type="button"
                  className="btn btn--small"
                  onClick={saveAudioAs}
                >
                  <SaveIcon />
                  <span>Save as</span>
                </button>
              </div>
            </div>
            <p dir="auto" className="well audio-path">
              {s.outputPath}
            </p>
            <p className="transcript__hint">
              The file has been saved to your machine and is ready to use in any
              other tool.
            </p>
          </section>
        )}

        {/* Hint when audio mode but no result yet */}
        {isAudio && !s.showAudioResult && (
          <p
            className={
              s.hintBad
                ? "transcript__hint transcript__hint--bad"
                : "transcript__hint"
            }
          >
            {s.hint}
          </p>
        )}
      </div>
    </div>
  );
}
