/**
 * PywebviewLink — the oRPC `ClientLink` over `window.pywebview.api`.
 *
 * This file is only the adapter: it wires the transport core
 * (`./pywebview-core`) to `@orpc/client` and to pywebview's shared state
 * channel. Everything configurable — bridge method names, the state key, the
 * subscription marker, timeouts, retry — is an option, so another project can
 * reuse it without touching the demo's names:
 *
 *   const link = new PywebviewLink({
 *     readyMethod: "bridge_ready",
 *     cancelMethod: "bridge_cancel",
 *     frameStateKey: "rpc_frame",
 *     callTimeoutMs: 30_000,
 *   });
 *
 * ── Regular (request/response) procedures ──────────────────────────────────
 * Awaits window.pywebview.api[method](input) and returns the result. Python
 * methods that accept no input should handle `payload=None`; `null`/`undefined`
 * input is not passed at all.
 *
 * ── Streaming (subscription) procedures ────────────────────────────────────
 * When the Python method returns `{ "$orpc": "subscription", "id": "<id>" }`
 * the link returns an `AsyncIteratorClass`. Frames arrive over pywebview's shared state channel:
 * Python assigns `window.state.orpc_frame = {id, seq, frame}` and the link
 * routes each envelope to the iterator that owns `id`.
 *
 * Readiness handshake: right after installing its frame handler — and after the
 * state channel that carries frames is attached — the link calls
 * `api.sub_ready("<id>")`. Python holds the stream's frames until then, so no
 * frame is published before the consumer exists. `sub_cancel("<id>")` stops
 * production when the iterator is closed or aborted. Both method names are
 * configurable, and a bridge that answers `{ready: false}` ends the iterator
 * with an error instead of leaving it pending.
 *
 * This module has no dependency on HTTP, SSE, or any application domain.
 */

import { AsyncIteratorClass } from "@orpc/client";
import type { ClientContext, ClientLink, ClientOptions } from "@orpc/client";

import { onStateChange, stateChannelReady } from "../pywebview-state.ts";
import {
  BridgeAbortError,
  DEFAULT_LINK_OPTIONS,
  callMethod,
  createFrameSource,
  isSubscriptionDescriptor,
  rejectMalformedDescriptor,
  resolveApi,
  resolveMethodName,
  subscriptionId,
} from "./pywebview-core.ts";
import type { BridgeApi, LinkOptions } from "./pywebview-core.ts";

export type { LinkOptions } from "./pywebview-core.ts";

/** Reads the API object pywebview injects into the page. */
const defaultGetApi = (): BridgeApi | undefined =>
  typeof window === "undefined" ? undefined : window.pywebview?.api;

export class PywebviewLink implements ClientLink<ClientContext> {
  private readonly options: LinkOptions;

  constructor(options: LinkOptions = {}) {
    this.options = { ...DEFAULT_LINK_OPTIONS, ...options };
  }

  async call(
    path: string[],
    input: unknown,
    options: ClientOptions<ClientContext>,
  ): Promise<unknown> {
    // Waiting for an API that is already known to be abandoned only delays the
    // answer the caller is going to get anyway.
    if (options.signal?.aborted) {
      throw new BridgeAbortError("call aborted before it started");
    }

    const api = await resolveApi(
      this.options.getApi ?? defaultGetApi,
      this.options.retry ?? DEFAULT_LINK_OPTIONS.retry,
    );

    const methodName = resolveMethodName(path, api, this.options.resolveMethod);
    const result = await callMethod(api, methodName, input, {
      timeoutMs: this.options.callTimeoutMs,
      signal: options.signal,
    });

    const shape = {
      subKey: this.options.subKey,
      subValue: this.options.subValue,
    };
    if (!isSubscriptionDescriptor(result, shape)) {
      // A result that reaches for the subscription namespace in any other shape
      // (the removed `__sub__` marker, a wrong `$orpc` value, no string `id`)
      // fails here with a clear error instead of being passed on as a value.
      rejectMalformedDescriptor(result, shape);
      return result;
    }

    const source = createFrameSource({
      id: subscriptionId(result),
      api,
      subscribeState: this.options.subscribeState ?? onStateChange,
      // The handshake must not run before the frame channel is listening: a
      // frame flushed by `sub_ready` into a channel nobody has wired yet is a
      // frame the consumer never sees.
      awaitState: this.options.awaitState ?? stateChannelReady,
      frameStateKey: this.options.frameStateKey,
      readyMethod: this.options.readyMethod,
      cancelMethod: this.options.cancelMethod,
      streamReadyTimeoutMs: this.options.streamReadyTimeoutMs,
      maxBufferedFrames: this.options.maxBufferedFrames,
      onFrameGap: this.options.onFrameGap,
      signal: options.signal,
    });

    return new AsyncIteratorClass(
      () => source.next(),
      () => source.close(),
    );
  }
}
