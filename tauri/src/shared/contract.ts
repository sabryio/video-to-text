/**
 * The contract, shared by the page and the main process: one schema per
 * procedure, exactly as ui-src/src/rpc/contract.ts defines it for the Python
 * app. Copied here rather than imported so this tree builds on its own; the
 * shapes are unchanged.
 *
 * The page uses it to type its oRPC client, and the main process derives its
 * RPC handler types from it, so a change on one side cannot leave the other
 * silently behind.
 */
/**
 * oRPC contract — one procedure per public method on bridge.py Bridge class.
 *
 * Structure:
 *   1. Named Zod schemas for reusable shapes.
 *   2. Named procedure constants using those schemas.
 *   3. `contract` export that assembles them.
 *
 * The transport (PywebviewLink) and the ready-to-use `orpc` client live in
 * index.ts. Push-direction state keys (vtt_file / vtt_error) are not RPC
 * procedures; App.tsx subscribes to them through the generic state module.
 */

import { asyncIteratorObject, oc } from "@orpc/contract";
import { z } from "zod";

// ─── Shared schemas ────────────────────────────────────────────────────────────

/** One Whisper model entry returned by bootstrap(). */
const ModelInfo = z.object({
  name: z.string(),
  /** Approximate first-download size in megabytes. */
  sizeMb: z.number(),
  /** One-line description shown next to the model name in the UI. */
  hint: z.string(),
});

/** One audio output format entry returned by bootstrap(). */
const FormatInfo = z.object({
  name: z.string(),
  label: z.string(),
  /** False when the format requires ffmpeg and it is not installed. */
  available: z.boolean(),
  /** Optional note shown below the selector (e.g. install instructions). */
  note: z.string(),
});

/** One audio quality (bitrate) entry returned by bootstrap(). */
const QualityInfo = z.object({
  name: z.string(),
  /** Human-readable label, e.g. "Compact — 64 kbps". */
  label: z.string(),
  /** One-line note shown below the selector. */
  note: z.string(),
});

/** UI mode descriptor returned by bootstrap(). */
const ModeInfo = z.object({
  name: z.string(),
  label: z.string(),
});

/** Persisted key/value settings returned by bootstrap() and save_settings(). */
const Settings = z.record(z.string(), z.unknown());

/** File metadata returned by choose_file() and use_path(). */
const FileInfo = z.object({
  path: z.string(),
  name: z.string(),
  /** File size rounded to two decimal places. */
  sizeMb: z.number(),
});

/** Returned when a native save/open dialog is dismissed without a selection. */
const Cancelled = z.object({ cancelled: z.literal(true) });

/** Result of save_text() or save_audio_copy() — a saved path or a cancellation. */
const SaveResult = z.union([
  z.object({ path: z.string(), cancelled: z.undefined().optional() }),
  z.object({ cancelled: z.literal(true), path: z.undefined().optional() }),
]);

// ─── Procedures ────────────────────────────────────────────────────────────────

/**
 * Called once on startup.
 * Returns everything the UI needs to render its initial state: the list of
 * Whisper model sizes, the last-saved user settings, the supported audio
 * formats (MP3 is disabled when ffmpeg is absent), the two modes
 * ("transcribe" / "audio"), and whether a job is already running (possible
 * if the window was reloaded mid-job).
 */
const bootstrap = oc.input(z.void()).output(
  z.object({
    models: z.array(ModelInfo),
    defaultModel: z.string(),
    settings: Settings,
    /** File extensions the backend accepts, e.g. [".mp4", ".wav"]. */
    supportedExtensions: z.array(z.string()),
    /** True if a job is already running when the page loads. */
    running: z.boolean(),
    modes: z.array(ModeInfo),
    formats: z.array(FormatInfo),
    qualities: z.array(QualityInfo),
  }),
);

/**
 * Opens the native file-open dialog filtered to supported media types.
 * Returns FileInfo on success.
 * Returns { cancelled: true } if the user dismisses the dialog.
 * Raises ValueError if the chosen file has an unsupported extension.
 */
const choose_file = oc.input(z.void()).output(z.union([FileInfo, Cancelled]));

/**
 * Validates and loads a file path that arrived via drag-and-drop or any
 * external source (e.g. the pywebview DOM drop event).
 * Returns the same FileInfo shape as choose_file on success.
 * On error (missing file, bad extension) bridge.py catches the ValueError
 * and pushes it as __vttError instead of propagating to the caller.
 */
const use_path = oc.input(z.object({ path: z.string() })).output(FileInfo);

/**
 * Starts a transcription job or an audio-extraction job depending on `mode`.
 *
 * Transcribe mode inputs: path, mode: "transcribe", model_size, language.
 * Audio-only mode inputs:  path, mode: "audio", format, optional target path.
 *
 * For audio mode without a pre-supplied `target`, Python opens a native save
 * dialog; returns { cancelled: true } if the user dismisses it.
 *
 * On success the job runs on a background thread; progress arrives via the
 * watch_job stream rather than through this return value.
 */
const start = oc
  .input(
    z.object({
      /** Absolute path to the source video or audio file. */
      path: z.string(),
      mode: z.enum(["transcribe", "audio"]),
      /** Whisper model size key, e.g. "medium". Transcribe mode only. */
      model_size: z.string().optional(),
      /** BCP-47 language code or "auto". Transcribe mode only. */
      language: z.string().optional(),
      /** Audio format key, e.g. "wav" or "mp3". Audio mode only. */
      format: z.string().optional(),
      /** Audio quality key, e.g. "standard" or "compact". MP3 output only. */
      quality: z.string().optional(),
      /** Pre-supplied output path; skips the save dialog. Audio mode only. */
      target: z.string().optional(),
    }),
  )
  .output(
    z.union([
      z.object({ jobId: z.string(), mode: z.literal("transcribe") }),
      z.object({
        jobId: z.string(),
        mode: z.literal("audio"),
        /** Absolute path where the audio file will be written. */
        outputPath: z.string(),
      }),
      Cancelled,
    ]),
  );

/**
 * Requests cooperative cancellation of the currently running job.
 * Cancellation happens at the next safe checkpoint (between pipeline steps),
 * not immediately — audio extraction in progress will finish its current
 * chunk first.
 */
const cancel = oc
  .input(z.void())
  .output(z.object({ cancelling: z.literal(true) }));

/**
 * Returns a point-in-time snapshot of the running job's state.
 * Used only for elapsed wall-clock time; watch_job stream events are the
 * primary update path and take precedence over snapshot values.
 */
const snapshot = oc.input(z.void()).output(
  z.object({
    jobId: z.string(),
    running: z.boolean(),
    /** Current pipeline stage key, e.g. "extracting" | "transcribing". */
    stage: z.string(),
    /** Completion percentage 0–100. */
    percent: z.number(),
    /** Human-readable status message. */
    message: z.string(),
    /** Detected or forced language code; empty string if not yet known. */
    language: z.string(),
    /** Number of transcript segments received so far. */
    segmentCount: z.number(),
    /** Total audio duration in seconds (0 until extraction finishes). */
    duration: z.number(),
    /** Seconds elapsed since the job started. */
    elapsed: z.number(),
    /** Non-empty string when stage is "failed". */
    error: z.string(),
    /** Absolute path to the saved output file (audio mode). */
    outputPath: z.string(),
  }),
);

/**
 * Saves the current transcript to a UTF-8 BOM .txt file with CRLF line
 * endings (Notepad-compatible).
 * Without a `path`, Python opens a native save dialog with a suggested
 * filename derived from the source file name.
 * Returns { cancelled: true } if the user dismisses the dialog.
 */
const save_text = oc
  .input(
    z.object({
      /** Prepend [start - end] timestamps before each segment line. */
      timestamps: z.boolean().optional(),
      /**
       * Source file path — used only to derive the suggested save filename
       * when no explicit `path` is given.
       */
      source: z.string().optional(),
      /** Skip the dialog and write directly to this absolute path. */
      path: z.string().optional(),
    }),
  )
  .output(SaveResult);

/**
 * Copies the last extracted audio file to a user-chosen location via a
 * native save dialog.
 * `path` overrides the internally tracked last-output path; omit it to use
 * the path from the most recent audio-extraction job.
 * Returns { cancelled: true } if the user dismisses the dialog.
 */
const save_audio_copy = oc
  .input(
    z.object({
      /** Absolute path of the audio file to copy; defaults to last job output. */
      path: z.string().optional(),
    }),
  )
  .output(SaveResult);

/**
 * Persists UI settings to a JSON file on disk so they survive app restarts.
 * Returns the full settings object as stored (useful for confirmation).
 */
const save_settings = oc
  .input(
    z.object({
      /** Whisper model size key to remember, e.g. "medium". */
      model_size: z.string().optional(),
      /** Language code to remember, e.g. "auto" or "en". */
      language: z.string().optional(),
      /** Whether to include timestamps when saving transcripts. */
      timestamps: z.boolean().optional(),
      /** Audio quality key to remember for MP3 exports, e.g. "compact". */
      quality: z.string().optional(),
    }),
  )
  .output(
    z.object({
      saved: z.literal(true),
      settings: Settings,
    }),
  );

/**
 * Opens the OS file manager (Explorer / Finder / Nautilus) at the folder
 * that contains the given path.
 * If `path` is itself a directory it is opened directly.
 * Raises ValueError when the resolved folder does not exist.
 */
const open_folder = oc
  .input(z.object({ path: z.string() }))
  .output(z.object({ opened: z.string() }));

// ─── Streaming schemas ─────────────────────────────────────────────────────────

/** A single transcription segment, yielded in real time during transcription. */
const JobSegment = z.object({
  index: z.number(),
  start: z.number(),
  end: z.number(),
  text: z.string(),
  timestamp: z.string(),
});

/**
 * One real-time event pushed by Python while a job is running.
 * Mirrors the payload produced by _to_js() in event_push.py.
 */
const JobEvent = z.discriminatedUnion("kind", [
  /** A pipeline stage changed or percent progressed. */
  z.object({
    kind: z.literal("stage"),
    jobId: z.string(),
    stage: z.string(),
    percent: z.number(),
    message: z.string(),
  }),
  /** A new transcription segment streamed live from the model. */
  z.object({
    kind: z.literal("segment"),
    jobId: z.string(),
    stage: z.string().optional(),
    percent: z.number().optional(),
    message: z.string().optional(),
    segment: JobSegment,
  }),
  /** Job completed successfully. Carries the full transcript for transcribe mode
   *  or the output file path for audio-only mode. */
  z.object({
    kind: z.literal("finished"),
    jobId: z.string(),
    stage: z.string().optional(),
    percent: z.number().optional(),
    message: z.string().optional(),
    outputPath: z.string().optional(),
    transcript: z
      .object({
        text: z.string(),
        language: z.string(),
        duration: z.number(),
        segments: z.array(JobSegment),
      })
      .optional(),
  }),
  /** Job failed — error carries the user-facing message. */
  z.object({
    kind: z.literal("failed"),
    jobId: z.string(),
    stage: z.string().optional(),
    percent: z.number().optional(),
    message: z.string().optional(),
    error: z.string(),
  }),
  /** Job was cancelled by the user. */
  z.object({
    kind: z.literal("cancelled"),
    jobId: z.string(),
    stage: z.string().optional(),
    percent: z.number().optional(),
    message: z.string().optional(),
  }),
]);

// ─── Streaming procedure ───────────────────────────────────────────────────────

/**
 * Subscribe to real-time events for a running job.
 *
 * Returns an async iterator that yields JobEvent objects as the Python worker
 * progresses. The stream closes naturally when the job finishes, fails, or is
 * cancelled.
 *
 * Implementation:
 *   Python bridge returns { "$orpc": "subscription", "id": "<id>" } which
 *   PywebviewLink detects and converts to an AsyncIteratorClass. Python
 *   publishes frames by assigning window.state.orpc_frame = { id, seq, frame }
 *   (shared state channel); each assignment propagates to pywebview.state in
 *   JS and routes to the iterator that owns the id. `seq` is monotonic per
 *   subscription, so two identical payloads in a row are still two frames and
 *   a gap is reported instead of hidden. A terminal frame ({ event: "close" })
 *   ends the stream, and cancel()/iterator.return() triggers api.sub_cancel(id).
 *
 * Usage:
 *   const result = await orpc.start({ path, mode, ... });
 *   if (!result.cancelled) {
 *     for await (const ev of await orpc.watch_job({ jobId: result.jobId })) {
 *       dispatch(ev);  // ev is fully typed as JobEvent
 *     }
 *   }
 */
const watch_job = oc
  .input(z.object({ jobId: z.string() }))
  .output(asyncIteratorObject(JobEvent));

// ─── Contract ──────────────────────────────────────────────────────────────────

export const contract = {
  bootstrap,
  choose_file,
  use_path,
  start,
  cancel,
  snapshot,
  save_text,
  save_audio_copy,
  save_settings,
  open_folder,
  watch_job,
};
