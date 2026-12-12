"""Pydantic schemas for the pywebview bridge wire protocol.

These models are the Python-side mirror of ui-src/src/rpc/contract.ts:
inputs validate what the UI sends, outputs serialise with camelCase aliases
so the JS contract parses them unchanged, and the event models reproduce the
Zod discriminated union on "kind".

Everything here is presentation-layer only: domain and application layers
keep their own dataclasses and stay pydantic-free.

The reusable protocol package (orpc_bridge) intentionally does NOT import
this file — schemas belong to each app's bridge, not to the transport.
"""

from __future__ import annotations

from typing import Literal, TypeVar

from pydantic import BaseModel, ConfigDict, Field, ValidationError

# ─── Shared config ─────────────────────────────────────────────────────────────


class Wire(BaseModel):
    """Base model: snake_case fields in Python, camelCase keys on the wire."""

    model_config = ConfigDict(populate_by_name=True)


TWire = TypeVar("TWire", bound=Wire)


def validate_or_value_error(model: type[TWire], payload: object) -> TWire:
    """Validates payload against a schema, raising bridge-level ValueError.

    Pydantic's ValidationError is multi-line and English-verbose; the UI shows
    one status line, so the message is compressed to "field: message" pairs.
    """
    try:
        return model.model_validate(payload or {})
    except ValidationError as error:
        parts = [
            f"{'.'.join(str(loc) for loc in item['loc'])}: {item['msg']}" for item in error.errors()
        ]
        raise ValueError("; ".join(parts)) from error


# ─── Input schemas (JS → Python) ──────────────────────────────────────────────


class UsePathInput(Wire):
    path: str


class StartInput(Wire):
    path: str
    mode: Literal["transcribe", "audio"]
    model_size: str | None = None
    language: str | None = None
    format: str | None = None
    quality: str | None = None
    target: str | None = None


class WatchJobInput(Wire):
    job_id: str = Field(alias="jobId")


class SaveTextInput(Wire):
    timestamps: bool = False
    source: str | None = None
    path: str | None = None


class SaveAudioCopyInput(Wire):
    path: str | None = None


class SaveSettingsInput(Wire):
    model_size: str | None = None
    language: str | None = None
    timestamps: bool | None = None
    quality: str | None = None


class OpenFolderInput(Wire):
    path: str


# ─── Output schemas (Python → JS) ─────────────────────────────────────────────


class ModelInfo(Wire):
    name: str
    size_mb: float = Field(alias="sizeMb")
    hint: str


class FormatInfo(Wire):
    name: str
    label: str
    available: bool
    note: str


class QualityInfo(Wire):
    name: str
    label: str
    note: str


class ModeInfo(Wire):
    name: str
    label: str


class Bootstrap(Wire):
    models: list[ModelInfo]
    default_model: str = Field(alias="defaultModel")
    settings: dict[str, object]
    supported_extensions: list[str] = Field(alias="supportedExtensions")
    running: bool
    modes: list[ModeInfo]
    formats: list[FormatInfo]
    qualities: list[QualityInfo]


class FileInfo(Wire):
    path: str
    name: str
    size_mb: float = Field(alias="sizeMb")


class Snapshot(Wire):
    job_id: str = Field(alias="jobId")
    running: bool
    stage: str
    percent: float
    message: str
    language: str
    segment_count: int = Field(alias="segmentCount")
    duration: float
    elapsed: float
    error: str
    output_path: str = Field(alias="outputPath")


class SavedPath(Wire):
    path: str


# ─── Event schemas (Python → JS stream frames) ────────────────────────────────


class Segment(Wire):
    index: int
    start: float
    end: float
    text: str
    timestamp: str


class Transcript(Wire):
    text: str
    language: str
    duration: float
    segments: list[Segment]


class StageEvent(Wire):
    kind: Literal["stage"] = "stage"
    job_id: str = Field(alias="jobId")
    stage: str
    percent: float
    message: str


class SegmentEvent(Wire):
    kind: Literal["segment"] = "segment"
    job_id: str = Field(alias="jobId")
    segment: Segment


class FinishedEvent(Wire):
    kind: Literal["finished"] = "finished"
    job_id: str = Field(alias="jobId")
    output_path: str | None = Field(None, alias="outputPath")
    transcript: Transcript | None = None


class FailedEvent(Wire):
    kind: Literal["failed"] = "failed"
    job_id: str = Field(alias="jobId")
    error: str


class CancelledEvent(Wire):
    kind: Literal["cancelled"] = "cancelled"
    job_id: str = Field(alias="jobId")


# Union of every event payload published on the wire — mirrors contract.ts watch_job output.
JobEventPayload = StageEvent | SegmentEvent | FinishedEvent | FailedEvent | CancelledEvent
