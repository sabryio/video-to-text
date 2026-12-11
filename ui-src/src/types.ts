export type Mode = "transcribe" | "audio";

export interface Segment {
  index: number;
  start: number;
  end: number;
  text: string;
  timestamp: string;
}

export interface Transcript {
  text: string;
  language: string;
  duration: number;
  segments: Segment[];
}

export interface VttEvent {
  kind: "stage" | "segment" | "finished" | "failed" | "cancelled";
  jobId: string;
  stage?: string;
  percent?: number;
  message?: string;
  segment?: Segment;
  transcript?: Transcript;
  outputPath?: string;
  error?: string;
}

export const STAGE_LABEL: Record<string, string> = {
  queued: "Queued",
  extracting: "Extracting audio…",
  loading_model: "Loading model…",
  transcribing: "Transcribing…",
  finished: "Done",
  failed: "Error",
  cancelled: "Cancelled",
};
