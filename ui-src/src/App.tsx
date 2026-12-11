import { useCallback, useEffect, useReducer, useRef } from "react";
import "./App.css";
import { orpc } from "./rpc";
import { onStateChange, readState } from "./pywebview-state";
import { initial, reduce, renderBody } from "./store";
import type { FileInfo, Mode } from "./store";

/** App-owned state keys for drag-and-drop pushes from Python. */
const STATE_FILE_KEY = "vtt_file";
const STATE_ERROR_KEY = "vtt_error";

// ─── Sub-components ───────────────────────────────────────────────────────────

function ModeTab({
  label,
  active,
  disabled,
  onClick,
}: {
  label: string;
  active: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={[
        "px-5 py-2 rounded-[9px] text-sm font-medium transition-colors cursor-pointer border-0",
        active
          ? "bg-[#1c2230] text-[#e8edf5] font-bold shadow-[inset_0_0_0_1px_#33405a]"
          : "bg-transparent text-[#93a0b4] hover:text-[#e8edf5]",
        disabled ? "opacity-50 cursor-default" : "",
      ].join(" ")}
    >
      {label}
    </button>
  );
}

function ProgressBar({ percent }: { percent: number }) {
  return (
    <div className="h-2 bg-[#1c2230] rounded-full overflow-hidden border border-[#262e3c]">
      <div
        className="h-full bg-gradient-to-r from-[#1d7fd1] to-[#3ea6ff] transition-[width] duration-300 ease-out"
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

// ─── App ──────────────────────────────────────────────────────────────────────

export default function App() {
  const [s, dispatch] = useReducer(reduce, initial);
  const textBoxRef = useRef<HTMLPreElement>(null);
  const watchAbortRef = useRef<AbortController | null>(null);

  // ── app-owned state subscriptions (drag-and-drop pushes) ───────────────────
  // Python writes window.state.vtt_file / .vtt_error; we subscribe to our own
  // keys through the generic state module — the rpc link stays domain-neutral.
  // Values may already exist (state survives reloads), so drain them once.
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

  useEffect(() => {
    const onReady = () => bootstrap();
    window.addEventListener("pywebviewready", onReady);
    const w = window as unknown as { pywebview?: unknown };
    if (w.pywebview) bootstrap();
    return () => window.removeEventListener("pywebviewready", onReady);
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
  }, []);

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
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
      });
      const result = await orpc.start({
        path: s.file.path,
        mode: s.mode,
        format: s.format,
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

  // ── render ────────────────────────────────────────────────────────────────
  return (
    <div className="max-w-[900px] mx-auto px-5 py-7 pb-12 flex flex-col gap-4">
      {/* Header */}
      <header>
        <h1 className="m-0 mb-1 text-2xl tracking-tight font-semibold text-[#e8edf5]">
          Video &amp; Audio to Text
        </h1>
        <p className="text-[#93a0b4] text-[13.5px]">
          Everything runs on your machine: audio extraction then local
          transcription with Whisper. No uploads.
        </p>
      </header>

      {/* Mode tabs */}
      <div className="flex gap-1.5 bg-[#161b23] border border-[#262e3c] rounded-xl p-1 self-start">
        {(["transcribe", "audio"] as Mode[]).map((m) => (
          <ModeTab
            key={m}
            label={m === "transcribe" ? "Transcribe" : "Audio only"}
            active={s.mode === m}
            disabled={s.running}
            onClick={() => dispatch({ type: "SET_MODE", mode: m })}
          />
        ))}
      </div>

      {/* Drop zone */}
      <div
        id="dropzone"
        onDragOver={onDragOver}
        onDrop={onDrop}
        className="bg-[#161b23] border-2 border-dashed border-[#262e3c] rounded-[14px] px-5 py-7 text-center transition-colors hover:border-[#3ea6ff] hover:bg-[#1c2230]"
      >
        <div className="text-3xl mb-2">🎬</div>
        <p className="font-semibold text-base mb-0.5">
          Drop a video or audio file here
        </p>
        <p className="text-[#93a0b4] text-xs my-2">or</p>
        <button
          type="button"
          disabled={s.running}
          onClick={chooseFile}
          className="px-4 py-2 rounded-[10px] text-sm font-bold bg-gradient-to-b from-[#3ea6ff] to-[#1d7fd1] text-[#06121f] border-0 cursor-pointer disabled:opacity-45 hover:from-[#57b3ff] hover:to-[#2189dc] transition-all"
        >
          Choose a file
        </button>
        {s.file && (
          <p className="mt-3 inline-block bg-[#1c2230] border border-[#262e3c] rounded-full px-3 py-1 text-[13px] text-[#e8edf5]">
            {s.file.name} &middot; {s.file.sizeMb} MB
          </p>
        )}
      </div>

      {/* Controls */}
      <div className="flex flex-wrap gap-3 items-end">
        {!isAudio && (
          <label className="flex flex-col gap-1 text-xs text-[#93a0b4] flex-1 min-w-[180px]">
            Model size
            <select
              value={s.modelSize}
              onChange={(e) =>
                dispatch({ type: "SET_MODEL", modelSize: e.target.value })
              }
              className="bg-[#161b23] text-[#e8edf5] border border-[#262e3c] rounded-[10px] px-2.5 py-2 text-[13.5px] font-[inherit]"
            >
              {s.models.map((m) => (
                <option key={m.name} value={m.name}>
                  {m.name} &mdash; {m.hint} ({m.sizeMb} MB)
                </option>
              ))}
            </select>
          </label>
        )}

        {!isAudio && (
          <label className="flex flex-col gap-1 text-xs text-[#93a0b4] flex-1 min-w-[180px]">
            Audio language
            <select
              value={s.language}
              onChange={(e) =>
                dispatch({ type: "SET_LANGUAGE", language: e.target.value })
              }
              className="bg-[#161b23] text-[#e8edf5] border border-[#262e3c] rounded-[10px] px-2.5 py-2 text-[13.5px] font-[inherit]"
            >
              <option value="auto">Auto-detect</option>
              <option value="ar">Arabic</option>
              <option value="en">English</option>
            </select>
          </label>
        )}

        {isAudio && (
          <label className="flex flex-col gap-1 text-xs text-[#93a0b4] flex-1 min-w-[180px]">
            Audio format
            <select
              value={s.format}
              onChange={(e) =>
                dispatch({ type: "SET_FORMAT", format: e.target.value })
              }
              className="bg-[#161b23] text-[#e8edf5] border border-[#262e3c] rounded-[10px] px-2.5 py-2 text-[13.5px] font-[inherit]"
            >
              {s.formats.map((f) => (
                <option key={f.name} value={f.name} disabled={!f.available}>
                  {f.label}
                  {f.available ? "" : " — unavailable"}
                </option>
              ))}
            </select>
            {chosenFormat?.note && (
              <small
                className={`text-[11.5px] leading-tight ${!chosenFormat.available ? "text-[#f2a33c]" : "text-[#93a0b4]"}`}
              >
                {chosenFormat.note}
              </small>
            )}
          </label>
        )}

        {!isAudio && (
          <label className="flex flex-row items-center gap-2 bg-[#161b23] border border-[#262e3c] rounded-[10px] px-3 py-2.5 text-[13.5px] text-[#e8edf5] cursor-pointer">
            <input
              type="checkbox"
              checked={s.timestamps}
              onChange={(e) =>
                dispatch({
                  type: "SET_TIMESTAMPS",
                  timestamps: e.target.checked,
                })
              }
              className="accent-[#3ea6ff] w-[15px] h-[15px]"
            />
            Timestamps per segment
          </label>
        )}
      </div>

      {/* Actions */}
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          disabled={s.running || !s.file}
          onClick={startJob}
          className="px-4 py-2 rounded-[10px] text-sm font-bold bg-gradient-to-b from-[#3ea6ff] to-[#1d7fd1] text-[#06121f] border-0 cursor-pointer disabled:opacity-45 hover:from-[#57b3ff] hover:to-[#2189dc] transition-all"
        >
          {isAudio ? "Extract audio" : "Start transcription"}
        </button>
        <button
          type="button"
          disabled={!s.running}
          onClick={cancelJob}
          className="px-4 py-2 rounded-[10px] text-sm bg-[#161b23] text-[#e8edf5] border border-[#262e3c] cursor-pointer disabled:opacity-45 hover:bg-[#1c2230] hover:border-[#33405a] transition-colors"
        >
          Cancel
        </button>
        <span
          className={`ml-auto text-[13px] ${s.statusTone === "ok" ? "text-[#35c48a]" : s.statusTone === "bad" ? "text-[#f26d6d]" : "text-[#93a0b4]"}`}
        >
          {s.statusMsg}
        </span>
      </div>

      {/* Progress */}
      <div className="flex flex-col gap-1.5">
        <ProgressBar percent={s.percent} />
        <div className="flex justify-between text-[12.5px] text-[#93a0b4]">
          <span>{Math.round(s.percent)}%</span>
          {s.elapsed > 0 && <span>&#x23F1; {Math.round(s.elapsed)}s</span>}
        </div>
      </div>

      {/* Transcript panel */}
      {!isAudio && (
        <section className="bg-[#161b23] border border-[#262e3c] rounded-[14px] px-4 py-3.5 pb-2.5 flex flex-col gap-2.5 min-h-[260px]">
          <div className="flex items-center justify-between">
            <h2 className="m-0 text-[15px] font-semibold text-[#93a0b4]">
              Transcript
            </h2>
            <div className="flex gap-1.5">
              {(
                [
                  { label: "Copy", disabled: !hasText, onClick: copyText },
                  { label: "Save txt", disabled: !hasText, onClick: saveText },
                  {
                    label: "Open folder",
                    disabled: !s.savedPath,
                    onClick: () => openFolder(s.savedPath),
                  },
                  {
                    label: "Clear",
                    disabled: !hasText && !s.running,
                    onClick: () => dispatch({ type: "CLEAR_TEXT" }),
                  },
                ] as { label: string; disabled: boolean; onClick: () => void }[]
              ).map(({ label, disabled, onClick }) => (
                <button
                  key={label}
                  type="button"
                  disabled={disabled}
                  onClick={onClick}
                  className="px-3 py-1.5 rounded-[10px] text-[13px] bg-transparent text-[#e8edf5] border border-[#262e3c] cursor-pointer disabled:opacity-45 hover:bg-[#1c2230] transition-colors"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <pre
            ref={textBoxRef}
            dir="auto"
            className="m-0 flex-1 min-h-[200px] max-h-[46vh] overflow-auto whitespace-pre-wrap break-words font-[inherit] text-[15.5px] leading-[1.9] bg-[#0b0f15] border border-[#262e3c] rounded-[10px] px-4 py-3.5 scrollbar-thin"
          >
            {body}
          </pre>
          <p
            className={`m-0 text-[12.5px] ${s.hintBad ? "text-[#f26d6d]" : "text-[#93a0b4]"}`}
          >
            {s.hint}
          </p>
        </section>
      )}

      {/* Audio result panel */}
      {isAudio && s.showAudioResult && (
        <section className="bg-[#161b23] border border-[#262e3c] rounded-[14px] px-4 py-3.5 pb-2.5 flex flex-col gap-2.5">
          <div className="flex items-center justify-between">
            <h2 className="m-0 text-[15px] font-semibold text-[#93a0b4]">
              Audio file
            </h2>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => openFolder(s.outputPath)}
                className="px-3 py-1.5 rounded-[10px] text-[13px] bg-transparent text-[#e8edf5] border border-[#262e3c] cursor-pointer hover:bg-[#1c2230] transition-colors"
              >
                Open folder
              </button>
              <button
                type="button"
                onClick={saveAudioAs}
                className="px-3 py-1.5 rounded-[10px] text-[13px] bg-transparent text-[#e8edf5] border border-[#262e3c] cursor-pointer hover:bg-[#1c2230] transition-colors"
              >
                Save as
              </button>
            </div>
          </div>
          <p
            dir="auto"
            className="m-0 bg-[#0b0f15] border border-[#262e3c] rounded-[10px] px-3.5 py-3 text-[13.5px] break-all text-[#e8edf5]"
          >
            {s.outputPath}
          </p>
          <p className="m-0 text-[12.5px] text-[#93a0b4]">
            The file has been saved to your machine and is ready to use in any
            other tool.
          </p>
        </section>
      )}

      {/* Hint when audio mode but no result yet */}
      {isAudio && !s.showAudioResult && (
        <p
          className={`m-0 text-[12.5px] ${s.hintBad ? "text-[#f26d6d]" : "text-[#93a0b4]"}`}
        >
          {s.hint}
        </p>
      )}
    </div>
  );
}
