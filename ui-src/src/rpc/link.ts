/**
 * PywebviewLink — generic oRPC ClientLink for window.pywebview.api.
 *
 * ── Regular (request/response) procedures ──────────────────────────────────
 * Calls window.pywebview.api[methodName](input) and returns the Promise.
 * Python methods that accept no input should handle `payload=None`.
 *
 * ── Streaming (subscription) procedures ────────────────────────────────────
 * When the Python method returns { "__sub__": "<id>" } the link treats the
 * call as a subscription and returns an AsyncIteratorClass.
 *
 * Python pushes frames by calling the global dispatcher:
 *   window.__orpc_frame__("<id>", JSON.stringify(frame))
 *
 * Frame shapes:
 *   { event: "message", data: <any> }    — a yielded value
 *   { event: "error",   data: <string> } — an error (message string)
 *   { event: "close" }                   — normal stream completion
 *
 * JS-side cancellation:
 *   The iterator's return() calls window.pywebview.api.__sub_cancel__("<id>")
 *   so Python can stop producing frames. __sub_cancel__ is optional; if
 *   absent, frames for cancelled subscriptions are silently dropped.
 *
 * This module has no dependency on HTTP, SSE, or any application domain.
 * Any Python Bridge that follows the __sub__ / __orpc_frame__ protocol works.
 */

import { AsyncIteratorClass } from "@orpc/client";
import type { ClientContext, ClientLink, ClientOptions } from "@orpc/client";

// ─── Subscription frame protocol ──────────────────────────────────────────────

type Frame =
  | { event: "message"; data: unknown }
  | { event: "error"; data: string }
  | { event: "close" };

/** Discriminant returned by Python to signal a streaming procedure. */
const SUB_KEY = "__sub__";

/** Global JS function name that Python calls to push frames. */
const FRAME_GLOBAL = "__orpc_frame__";

/** Method name on pywebview.api used to cancel a subscription from JS. */
const CANCEL_METHOD = "__sub_cancel__";

// ─── Global frame dispatcher ───────────────────────────────────────────────────
//
// A single window.__orpc_frame__ function is installed the first time any
// subscription is opened. It dispatches incoming frames to per-subscription
// handlers by subscription ID. Using one global avoids naming collisions and
// makes it trivial to audit all in-flight subscriptions.

type FrameHandler = (frame: Frame) => void;
const _handlers = new Map<string, FrameHandler>();

function ensureGlobalDispatcher(): void {
  const w = window as unknown as Record<string, unknown>;
  if (typeof w[FRAME_GLOBAL] === "function") return;

  w[FRAME_GLOBAL] = (id: string, raw: string): void => {
    const handler = _handlers.get(id);
    if (!handler) return; // subscription already cancelled or never registered

    let frame: Frame;
    try {
      frame = JSON.parse(raw) as Frame;
    } catch {
      handler({ event: "error", data: `Failed to parse frame JSON: ${raw}` });
      return;
    }
    handler(frame);
  };
}

// ─── Subscription builder ──────────────────────────────────────────────────────

function buildSubscription(
  id: string,
  signal: AbortSignal | undefined,
  api: Record<string, (...args: unknown[]) => Promise<unknown>>,
): AsyncIteratorClass<unknown, unknown, unknown> {
  ensureGlobalDispatcher();

  // Pending items for the iterator to consume.
  const queue: Array<IteratorResult<unknown, unknown>> = [];
  // Pending errors to throw on the next next() call.
  const errors: unknown[] = [];
  // Set to true once the stream ends (close/error) or is cancelled.
  let closed = false;
  // Resolve function of the Promise the iterator is currently awaiting.
  let notify: (() => void) | null = null;

  const wake = () => {
    notify?.();
    notify = null;
  };

  _handlers.set(id, (frame: Frame) => {
    if (closed) return;
    switch (frame.event) {
      case "message":
        queue.push({ done: false, value: frame.data });
        wake();
        break;
      case "error":
        errors.push(new Error(frame.data));
        closed = true;
        wake();
        break;
      case "close":
        queue.push({ done: true, value: undefined });
        closed = true;
        wake();
        break;
    }
  });

  /** Called once — on exhaustion, error, or external cancellation. */
  const cleanup = (): void => {
    if (!_handlers.has(id)) return; // already cleaned up
    _handlers.delete(id);
    closed = true;
    wake(); // unblock any suspended next() call

    // Tell Python to stop producing frames.
    if (typeof api[CANCEL_METHOD] === "function") {
      api[CANCEL_METHOD](id).catch(() => {
        // ignore; best-effort cleanup
      });
    }
  };

  // Honour AbortSignal (e.g. from React Query unmount).
  signal?.addEventListener("abort", cleanup, { once: true });

  return new AsyncIteratorClass(
    // next() — called sequentially by AsyncIteratorClass (never concurrent)
    async (): Promise<IteratorResult<unknown, unknown>> => {
      // Drain buffered items / errors first.
      if (errors.length > 0) {
        closed = true;
        throw errors.shift();
      }
      if (queue.length > 0) return queue.shift()!;

      // Wait for the next frame to arrive.
      while (queue.length === 0 && errors.length === 0 && !closed) {
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
      }

      if (errors.length > 0) {
        closed = true;
        throw errors.shift();
      }
      if (queue.length > 0) return queue.shift()!;

      // Stream is closed and queue is empty.
      return { done: true, value: undefined };
    },
    // cleanup() — called by AsyncIteratorClass after done/error/return()
    async () => cleanup(),
  );
}

// ─── PywebviewLink ─────────────────────────────────────────────────────────────

export class PywebviewLink implements ClientLink<ClientContext> {
  async call(
    path: string[],
    input: unknown,
    options: ClientOptions<ClientContext>,
  ): Promise<unknown> {
    const w = window as unknown as {
      pywebview?: {
        api: Record<string, (...args: unknown[]) => Promise<unknown>>;
      };
    };

    const api = w.pywebview?.api;
    if (!api) {
      return new Error(
        "pywebview is not ready — window.pywebview.api is not available yet.",
      );
    }

    // Bridge methods are always top-level; use the last path segment.
    const methodName = path.at(-1);
    if (!methodName || typeof api[methodName] !== "function") {
      return new Error(`pywebview.api has no method "${String(methodName)}".`);
    }

    // Call the Python method. void procedures pass no argument.
    const promise = input == null ? api[methodName]() : api[methodName](input);

    const result = await promise;
    // Detect subscription descriptor: { "__sub__": "<id>" }
    if (
      result !== null &&
      typeof result === "object" &&
      SUB_KEY in (result as object) &&
      typeof (result as Record<string, unknown>)[SUB_KEY] === "string"
    ) {
      const id = (result as Record<string, unknown>)[SUB_KEY] as string;
      return buildSubscription(id, options.signal, api);
    }
    return result;
  }
}
