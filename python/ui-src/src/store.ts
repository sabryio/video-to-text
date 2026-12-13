/**
 * Application state, action union, reducer, and derived-type helpers.
 * Kept separate from App.tsx so the component file stays focused on rendering.
 */

import type { InferRouterContractOutputs } from "@orpc/contract";
import type { contract } from "./rpc";

// ─── Types derived from the contract ─────────────────────────────────────────

type Outputs = InferRouterContractOutputs<typeof contract>;

/** File info returned by choose_file / use_path (the non-cancelled branch). */
export type FileInfo = Extract<Outputs["choose_file"], { path: string }>;

/** A single yielded value from watch_job. */
export type JobEvent =
  Outputs["watch_job"] extends AsyncIterator<infer T> ? T : never;

/** Transcription segment, nested inside a "segment" JobEvent. */
export type Segment = Extract<JobEvent, { kind: "segment" }>["segment"];

/** Full output of bootstrap(). */
export type BootstrapData = Outputs["bootstrap"];

export type Mode = "transcribe" | "audio";

// ─── Stage labels ─────────────────────────────────────────────────────────────

export const STAGE_LABEL: Record<string, string> = {
  queued: "Queued",
  extracting: "Extracting audio…",
  loading_model: "Loading model…",
  transcribing: "Transcribing…",
  finished: "Done",
  failed: "Error",
  cancelled: "Cancelled",
};

/**
 * Mirror of bridge.py's qualities payload. Used only when bootstrap returns
 * without the list, so the quality selector is never rendered empty.
 */
const FALLBACK_QUALITIES = [
  {
    name: "best",
    label: "Best — ~190 kbps VBR",
    note: "Largest MP3 files — keeps everything audible.",
  },
  {
    name: "standard",
    label: "Standard — 128 kbps",
    note: "Good balance of size and fidelity.",
  },
  {
    name: "compact",
    label: "Compact — 64 kbps",
    note: "Much smaller files; fine for speech.",
  },
  {
    name: "tiny",
    label: "Tiny — 32 kbps",
    note: "Smallest files — speech only.",
  },
] as const;

// ─── State ────────────────────────────────────────────────────────────────────

export interface State {
  // bootstrap
  models: BootstrapData["models"];
  defaultModel: string;
  formats: BootstrapData["formats"];
  qualities: BootstrapData["qualities"];
  // user choices
  mode: Mode;
  modelSize: string;
  language: string;
  timestamps: boolean;
  format: string;
  quality: string;
  // file
  file: FileInfo | null;
  // job
  running: boolean;
  stage: string;
  percent: number;
  statusMsg: string;
  statusTone: "ok" | "bad" | "";
  elapsed: number;
  // transcript
  segments: Segment[];
  text: string;
  savedPath: string;
  // audio-only
  outputPath: string;
  showAudioResult: boolean;
  // hint
  hint: string;
  hintBad: boolean;
}

export const initial: State = {
  models: [],
  defaultModel: "medium",
  formats: [],
  qualities: [],
  mode: "transcribe",
  modelSize: "medium",
  language: "auto",
  timestamps: false,
  format: "wav",
  quality: "standard",
  file: null,
  running: false,
  stage: "queued",
  percent: 0,
  statusMsg: "Ready",
  statusTone: "",
  elapsed: 0,
  segments: [],
  text: "",
  savedPath: "",
  outputPath: "",
  showAudioResult: false,
  hint: "Text streams here segment by segment as it is transcribed.",
  hintBad: false,
};

// ─── Action union ─────────────────────────────────────────────────────────────

export type Action =
  | { type: "BOOTSTRAP"; data: BootstrapData }
  | { type: "SET_MODE"; mode: Mode }
  | { type: "SET_MODEL"; modelSize: string }
  | { type: "SET_LANGUAGE"; language: string }
  | { type: "SET_TIMESTAMPS"; timestamps: boolean }
  | { type: "SET_FORMAT"; format: string }
  | { type: "SET_QUALITY"; quality: string }
  | { type: "SET_FILE"; file: FileInfo }
  | { type: "JOB_STARTED"; outputPath: string }
  | { type: "SET_STAGE"; stage: string; percent: number; message: string }
  | { type: "ADD_SEGMENT"; segment: Segment }
  | {
      type: "JOB_FINISHED";
      segments: Segment[];
      text: string;
      lang: string;
      outputPath: string;
    }
  | { type: "JOB_FAILED"; error: string }
  | { type: "JOB_CANCELLED" }
  | { type: "SET_RUNNING"; running: boolean }
  | { type: "SAVED_TEXT"; path: string }
  | { type: "SAVED_AUDIO"; path: string }
  | { type: "CLEAR_TEXT" }
  | { type: "SET_ELAPSED"; elapsed: number }
  | { type: "STATUS"; msg: string; tone?: "ok" | "bad" | "" };

// ─── Reducer ──────────────────────────────────────────────────────────────────

export function reduce(s: State, a: Action): State {
  switch (a.type) {
    case "BOOTSTRAP": {
      const formats = a.data.formats ?? [];
      // MP3 first: audio exports exist to produce a small shareable file, and
      // WAV is only the fallback when ffmpeg (and therefore MP3) is missing.
      const preferred =
        formats.find((f) => f.name === "mp3" && f.available) ??
        formats.find((f) => f.available);
      return {
        ...s,
        models: a.data.models,
        defaultModel: a.data.defaultModel,
        formats,
        qualities: a.data.qualities?.length
          ? a.data.qualities
          : [...FALLBACK_QUALITIES],
        modelSize:
          (a.data.settings?.model_size as string) || a.data.defaultModel,
        language: (a.data.settings?.language as string) || "auto",
        timestamps: Boolean(a.data.settings?.timestamps),
        format: preferred?.name ?? "wav",
        quality:
          (a.data.settings?.quality as string) ||
          a.data.qualities?.find((q) => q.name === "standard")?.name ||
          a.data.qualities?.[0]?.name ||
          "standard",
      };
    }
    case "SET_MODE":
      return {
        ...s,
        mode: a.mode,
        hint:
          a.mode === "audio"
            ? "An audio file will be saved to your machine — no transcription."
            : "Text streams here segment by segment as it is transcribed.",
        hintBad: false,
        showAudioResult: false,
      };
    case "SET_MODEL":
      return { ...s, modelSize: a.modelSize };
    case "SET_LANGUAGE":
      return { ...s, language: a.language };
    case "SET_TIMESTAMPS":
      return { ...s, timestamps: a.timestamps };
    case "SET_FORMAT":
      return { ...s, format: a.format };
    case "SET_QUALITY":
      return { ...s, quality: a.quality };
    case "SET_FILE":
      return {
        ...s,
        file: a.file,
        segments: [],
        text: "",
        savedPath: "",
        hint: "Ready to transcribe.",
        hintBad: false,
        stage: "queued",
        percent: 0,
        statusMsg: "File selected",
        statusTone: "",
        showAudioResult: false,
      };
    case "JOB_STARTED":
      return {
        ...s,
        running: true,
        segments: [],
        text: "",
        outputPath: a.outputPath,
        showAudioResult: false,
        hint:
          s.mode === "audio"
            ? "Extracting audio…"
            : "Transcribing… text streams in as it goes.",
        hintBad: false,
        stage: "queued",
        percent: 0,
        statusMsg: "Preparing file…",
        statusTone: "",
      };
    case "SET_STAGE":
      return {
        ...s,
        stage: a.stage,
        percent: Math.max(0, Math.min(100, a.percent)),
        statusMsg: a.message || STAGE_LABEL[a.stage] || a.stage,
        statusTone: "",
      };
    case "ADD_SEGMENT":
      return { ...s, segments: [...s.segments, a.segment] };
    case "JOB_FINISHED":
      return {
        ...s,
        running: false,
        stage: "finished",
        percent: 100,
        statusMsg: "Done",
        statusTone: "ok",
        segments: a.segments.length ? a.segments : s.segments,
        text: a.text || s.text,
        outputPath: a.outputPath || s.outputPath,
        showAudioResult: Boolean(a.outputPath),
        hint: a.outputPath
          ? "Audio file ready."
          : `Done: ${a.segments.length || s.segments.length} segment${
              (a.segments.length || s.segments.length) !== 1 ? "s" : ""
            }${a.lang ? ` (${a.lang})` : ""}.`,
        hintBad: false,
      };
    case "JOB_FAILED":
      return {
        ...s,
        running: false,
        stage: "failed",
        statusMsg: a.error,
        statusTone: "bad",
        hint: a.error,
        hintBad: true,
      };
    case "JOB_CANCELLED":
      return {
        ...s,
        running: false,
        stage: "cancelled",
        statusMsg: "Cancelled",
        statusTone: "bad",
        hint: "Job cancelled. Any text that arrived before cancellation is shown above.",
        hintBad: false,
      };
    case "SET_RUNNING":
      return { ...s, running: a.running };
    case "SAVED_TEXT":
      return {
        ...s,
        savedPath: a.path,
        hint: `Saved to: ${a.path}`,
        hintBad: false,
        statusMsg: "File saved",
        statusTone: "ok",
      };
    case "SAVED_AUDIO":
      return {
        ...s,
        outputPath: a.path,
        statusMsg: "Copy saved",
        statusTone: "ok",
      };
    case "CLEAR_TEXT":
      return {
        ...s,
        segments: [],
        text: "",
        savedPath: "",
        hint: "Text streams here segment by segment as it is transcribed.",
        hintBad: false,
        statusMsg: "Ready",
        statusTone: "",
      };
    case "SET_ELAPSED":
      return { ...s, elapsed: a.elapsed };
    case "STATUS":
      return { ...s, statusMsg: a.msg, statusTone: a.tone ?? "" };
  }
}

// ─── Helper ───────────────────────────────────────────────────────────────────

/** Builds the transcript text shown in the pre element. */
export function renderBody(
  segments: Segment[],
  text: string,
  timestamps: boolean,
): string {
  if (segments.length) {
    return segments
      .map((s) => (timestamps ? `[${s.timestamp}] ${s.text}` : s.text))
      .join("\n");
  }
  return text;
}
