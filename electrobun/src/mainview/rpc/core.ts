/**
 * Transport core for the oRPC link — no imports, no globals.
 *
 * Copied unchanged from ui-src/src/rpc/pywebview-core.ts, the core the Python
 * app's link is built on: it decides how a call reaches the main process and how
 * stream frames are routed, and it is transport-neutral by design. Only the
 * wording of a few error messages changed, because this side's bridge is
 * Electrobun's rather than pywebview's.
 *
 * Everything that decides *how* a call reaches Python and *how* stream frames
 * are routed lives here, driven entirely through the injected options below.
 * `link.ts` is the thin adapter that wires this core to `@orpc/client` and to
 * the browser's `window`; this file stays runnable under plain `node --test`.
 *
 * Protocol (mirrored by the main process in src/bun/hub.ts):
 *
 *   call        api[method](input) → value, or {"$orpc": "subscription", "id": "<id>"}
 *   envelope    window.state[frameStateKey] = {id, seq, frame}
 *   frames      {event:"message", data} | {event:"error", data} | {event:"close"}
 *   handshake   api[readyMethod](id)   — handler installed, start publishing
 *   cancel      api[cancelMethod](id)  — consumer gone, stop publishing
 *
 * Edge cases this core owns, so every consumer gets them without repeating the
 * work: an input of `undefined` means "no input" and is not sent at all, while
 * `null` is a value and is passed through; an aborted signal is rejected before
 * the call starts, during it, and is a no-op after it settled; a call that loses
 * a race to its own timeout keeps its rejection handled; a descriptor without a
 * usable id, a removed or unknown marker, a frame with no event, an unknown
 * event, a repeated `seq`, a lost frame, a buffer overflow and a stream that
 * never starts all end loudly instead of hanging or passing silently; and every
 * way of giving up on a stream tells Python to stop producing.
 */

/** The bridge API object: one async function per procedure the page may call. */
export interface BridgeApi {
  [method: string]: (...args: unknown[]) => Promise<unknown>;
}

export type StateUnsubscribe = () => void;

/** Subscribes to one state key; returns an unsubscribe function. */
export type SubscribeState = (
  key: string,
  listener: (value: unknown) => void,
) => StateUnsubscribe;

/** Maps an oRPC procedure path to a bridge method name. */
export type MethodResolver = (path: string[], api: BridgeApi) => string;

export interface RetryPolicy {
  /** Extra attempts after the first one. Default 2. */
  attempts?: number;
  /** Delay between attempts in milliseconds. Default 100. */
  delayMs?: number;
}

/**
 * How a subscription descriptor is recognised.
 *
 * The descriptor is namespaced (`{"$orpc": "subscription", "id": "<id>"}`) so a
 * procedure can never be mistaken for a stream because its own payload happens
 * to contain a marker key. That namespaced shape is the only accepted one: a
 * result carrying the removed `{"__sub__": "<id>"}` marker, or a `$orpc` value
 * other than `"subscription"`, is rejected with a `BridgeProtocolError` instead
 * of being silently passed on as an ordinary value.
 */
export interface DescriptorShape {
  subKey?: string;
  subValue?: string;
}

/** Reported when the sequence numbers of a stream skip a frame. */
export interface FrameGap {
  streamId: string;
  expected: number;
  received: number;
}

export interface LinkOptions extends DescriptorShape {
  /** Where the bridge API object comes from. */
  getApi?: () => BridgeApi | undefined;
  /** Procedure path → bridge method name. */
  resolveMethod?: MethodResolver;
  /** State-key subscription primitive (the transport's state channel). */
  subscribeState?: SubscribeState;
  /** State key carrying frame envelopes. Default `orpc_frame`. */
  frameStateKey?: string;
  /** Readiness method name, or null to skip the handshake. Default `sub_ready`. */
  readyMethod?: string | null;
  /** Cancellation method name, or null to disable it. Default `sub_cancel`. */
  cancelMethod?: string | null;
  /** Reject a regular call after this many ms. 0 (default) waits forever. */
  callTimeoutMs?: number;
  /**
   * Reject a stream that neither confirms readiness nor yields a frame within
   * this many ms. 0 disables the guard. Default 15000.
   */
  streamReadyTimeoutMs?: number;
  /** Retry a call made before the bridge answered. */
  retry?: RetryPolicy | false;
  /** Buffered frames allowed for a slow consumer before the stream errors. */
  maxBufferedFrames?: number;
  /** Called when frames are missing; default logs a warning. */
  onFrameGap?: (gap: FrameGap) => void;
  /**
   * Resolves once the state channel that carries frames is attached. The
   * readiness handshake waits for it, so a frame published immediately after
   * `sub_ready` cannot be written before there is anything listening.
   * `link.ts` supplies the page's own channel; omit it when the channel is
   * guaranteed to exist already.
   */
  awaitState?: () => Promise<void>;
}

export const DEFAULT_LINK_OPTIONS = {
  frameStateKey: "orpc_frame",
  subKey: "$orpc",
  subValue: "subscription",
  readyMethod: "sub_ready",
  cancelMethod: "sub_cancel",
  callTimeoutMs: 0,
  streamReadyTimeoutMs: 15_000,
  maxBufferedFrames: 1024,
  retry: { attempts: 2, delayMs: 100 },
} as const;

/** Thrown when the bridge is not available yet. */
export class BridgeNotReadyError extends Error {
  constructor(message = "the bridge is not ready yet.") {
    super(message);
    this.name = "BridgeNotReadyError";
  }
}

/** Thrown when a call or a stream handshake exceeds its configured timeout. */
export class BridgeTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BridgeTimeoutError";
  }
}

/**
 * Thrown when a call or a stream is abandoned because its signal aborted.
 *
 * A subclass of {@link BridgeTimeoutError} on purpose: aborting and timing out
 * are the same kind of "this call will never answer", and existing handlers
 * that catch the timeout keep working. The distinct `name` lets a caller that
 * cares tell the two apart.
 */
export class BridgeAbortError extends BridgeTimeoutError {
  constructor(message: string) {
    super(message);
    this.name = "BridgeAbortError";
  }
}

/** Thrown when a procedure name cannot be resolved to a bridge method. */
export class BridgeMethodError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BridgeMethodError";
  }
}

/** Thrown when a procedure result uses a subscription shape the protocol does not accept. */
export class BridgeProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BridgeProtocolError";
  }
}

type Frame =
  | { event: "message"; data: unknown }
  | { event: "error"; data: string }
  | { event: "close" };

interface FrameEnvelope {
  id?: string;
  seq?: number;
  frame?: Frame;
}

/**
 * Resolves the bridge method for a procedure path.
 *
 * The default tries the dotted path first and falls back to the last segment,
 * so a flat router (`["get_message"]`) and a nested one (`["posts", "list"]`,
 * `["users", "list"]`) both work without configuration.
 */
export function resolveMethodName(
  path: string[],
  api: BridgeApi,
  resolver?: MethodResolver,
): string {
  if (resolver) return resolver(path, api);
  const dotted = path.join(".");
  if (path.length > 1 && typeof api[dotted] === "function") return dotted;
  return path[path.length - 1] ?? "";
}

/** True when a procedure result is the namespaced subscription descriptor. */
export function isSubscriptionDescriptor(
  value: unknown,
  shape: DescriptorShape = {},
): boolean {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  const key = shape.subKey ?? DEFAULT_LINK_OPTIONS.subKey;
  const kind = shape.subValue ?? DEFAULT_LINK_OPTIONS.subValue;
  return record[key] === kind && isUsableSubscriptionId(record.id);
}

/**
 * A subscription id has to be a non-empty string: frames are routed by exact
 * match, so an empty or blank id could never receive one and would leave the
 * consumer waiting on a stream that cannot start.
 */
function isUsableSubscriptionId(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Reads the subscription id out of a descriptor. */
export function subscriptionId(value: unknown): string {
  return (value as Record<string, unknown>).id as string;
}

/** Marker of the protocol's first version. Removed: it is rejected, never accepted. */
const REMOVED_SUB_KEY = "__sub__";

/**
 * Rejects a result that reaches for the subscription namespace without using
 * the one accepted shape.
 *
 * Call it after `isSubscriptionDescriptor` returned false, before handing the
 * result back as an ordinary value. A procedure that returns the removed
 * `{"__sub__": "<id>"}` marker, a `$orpc` value other than `"subscription"`, or
 * a descriptor without a string `id` is a bug in the bridge, not a value: it
 * fails here with a message that names the expected shape, instead of surfacing
 * later as a stream that never starts or a payload nobody expected.
 */
export function rejectMalformedDescriptor(
  value: unknown,
  shape: DescriptorShape = {},
): void {
  if (isSubscriptionDescriptor(value, shape)) return;
  if (value === null || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  const key = shape.subKey ?? DEFAULT_LINK_OPTIONS.subKey;
  const kind = shape.subValue ?? DEFAULT_LINK_OPTIONS.subValue;

  if (typeof record[REMOVED_SUB_KEY] === "string") {
    throw new BridgeProtocolError(
      `procedure returned the removed legacy descriptor {"__sub__": "<id>"}; ` +
        `return {"${key}": "${kind}", "id": "<id>"} instead.`,
    );
  }
  if (record[key] === kind) {
    throw new BridgeProtocolError(
      `procedure returned {"${key}": "${kind}"} without a usable "id" ` +
        `(got ${JSON.stringify(record.id)}); a subscription id must be a non-empty string, ` +
        `otherwise no frame could ever be routed to it.`,
    );
  }
  if (key in record) {
    throw new BridgeProtocolError(
      `procedure returned "${key}": ${JSON.stringify(record[key])}; ` +
        `the only accepted subscription marker is "${kind}".`,
    );
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Waits for `getApi()` to return an API object, retrying per `retry`.
 * Throws `BridgeNotReadyError` when the API never shows up.
 */
export async function resolveApi(
  getApi: () => BridgeApi | undefined,
  retry: RetryPolicy | false = false,
): Promise<BridgeApi> {
  const attempts = retry === false ? 0 : Math.max(0, retry.attempts ?? 2);
  const delayMs = retry === false ? 0 : Math.max(0, retry.delayMs ?? 100);
  for (let attempt = 0; ; attempt += 1) {
    const api = getApi();
    if (api) return api;
    if (attempt >= attempts) throw new BridgeNotReadyError();
    await delay(delayMs);
  }
}

export interface CallOptions {
  /** Reject after this many ms; 0 waits forever. */
  timeoutMs?: number;
  /** Aborts the pending call (the promise rejects; the work is not recalled). */
  signal?: AbortSignal;
}

/**
 * Invokes one bridge method.
 *
 * `undefined` means "this procedure takes no input" and the argument is left
 * out entirely. `null` is a value the caller chose to send, so it is passed
 * through — a procedure whose input is legitimately `null` must receive it.
 */
export async function callMethod(
  api: BridgeApi,
  method: string,
  input: unknown,
  options: CallOptions = {},
): Promise<unknown> {
  if (!method || typeof api[method] !== "function") {
    throw new BridgeMethodError(
      typeof method === "string" && method.startsWith("_")
        ? `the bridge has no method "${method}": a name that starts with an underscore ` +
            `is never exposed, so the procedure has to be renamed.`
        : `the bridge has no method "${String(method)}".`,
    );
  }
  const invoke = async (): Promise<unknown> =>
    input === undefined ? await api[method]() : await api[method](input);

  const { timeoutMs = 0, signal } = options;
  if (signal?.aborted) {
    throw new BridgeAbortError(`the call to ${method} was aborted before it started.`);
  }
  if (timeoutMs <= 0 && !signal) return invoke();

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const guards: Promise<never>[] = [];
    if (timeoutMs > 0) {
      guards.push(
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new BridgeTimeoutError(
                  `${method} did not answer within ${timeoutMs} ms.`,
                ),
              ),
            timeoutMs,
          );
        }),
      );
    }
    if (signal) {
      guards.push(
        new Promise<never>((_, reject) => {
          onAbort = () => reject(new BridgeAbortError(`the call to ${method} was aborted.`));
          signal.addEventListener("abort", onAbort, { once: true });
        }),
      );
    }
    // Promise.race subscribes to every input, so the call's own late rejection
    // stays handled after a guard wins: a timeout or abort never surfaces twice,
    // once as this rejection and once as an unhandled one.
    return await Promise.race([invoke(), ...guards]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export interface FrameSource {
  /** Next frame as an iterator result; never resolves twice concurrently. */
  next(): Promise<IteratorResult<unknown, unknown>>;
  /** Stops the stream and tells Python to stop producing. Idempotent. */
  close(): Promise<void>;
}

export interface SubscriptionOptions {
  id: string;
  api: BridgeApi;
  subscribeState: SubscribeState;
  frameStateKey?: string;
  readyMethod?: string | null;
  cancelMethod?: string | null;
  streamReadyTimeoutMs?: number;
  maxBufferedFrames?: number;
  onFrameGap?: (gap: FrameGap) => void;
  /** Resolves once the frame channel is attached; the handshake waits for it. */
  awaitState?: () => Promise<void>;
  signal?: AbortSignal;
}

/**
 * Turns one subscription id into a pull-based frame source.
 *
 * Guarantees the link relies on:
 *
 * - frames for other subscriptions are ignored, and a frame that cannot be
 *   understood (no `frame`, no `event`, an unknown event) ends the stream with
 *   a `BridgeProtocolError` instead of stalling it;
 * - the state listener and the abort listener are released on close, and
 *   `close()` is idempotent;
 * - an already aborted signal closes the stream immediately;
 * - a missing or refused readiness acknowledgement ends the stream with an
 *   error instead of hanging, and the handshake waits for `awaitState` so no
 *   frame can be published before the channel is listening;
 * - a slow consumer gets a bounded buffer rather than unbounded memory;
 * - a gap in the sequence numbers is reported instead of silently losing a
 *   frame, and a repeated number is dropped instead of duplicating one;
 * - concurrent `next()` calls all settle;
 * - every way of giving up on a stream (overflow, readiness timeout, a frame
 *   the bridge got wrong) also calls `sub_cancel`, so Python stops producing
 *   instead of writing into a subscription nobody reads.
 */
export function createFrameSource(options: SubscriptionOptions): FrameSource {
  const {
    id,
    api,
    subscribeState,
    frameStateKey = DEFAULT_LINK_OPTIONS.frameStateKey,
    readyMethod = DEFAULT_LINK_OPTIONS.readyMethod,
    cancelMethod = DEFAULT_LINK_OPTIONS.cancelMethod,
    streamReadyTimeoutMs = DEFAULT_LINK_OPTIONS.streamReadyTimeoutMs,
    maxBufferedFrames = DEFAULT_LINK_OPTIONS.maxBufferedFrames,
    onFrameGap,
    awaitState,
    signal,
  } = options;

  // 0 (or less) means "no bound", the same convention as the timeout options.
  const bufferLimit = maxBufferedFrames > 0 ? maxBufferedFrames : Number.POSITIVE_INFINITY;

  const queue: Array<IteratorResult<unknown, unknown>> = [];
  const errors: unknown[] = [];
  const waiters: Array<() => void> = [];
  let unsubscribe: StateUnsubscribe = () => {};
  let cancelPromise: Promise<void> = Promise.resolve();
  let onAbort: (() => void) | undefined;
  let closed = false;
  let confirmed = false;
  let lastSeq: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const wake = (): void => {
    for (const resolve of waiters.splice(0)) resolve();
  };

  const clearTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const reportGap = (expected: number, received: number): void => {
    const gap: FrameGap = { streamId: id, expected, received };
    if (onFrameGap) onFrameGap(gap);
    else {
      console.warn(
        `[orpc] stream ${id} skipped frames: expected ${gap.expected}, received ${gap.received}`,
      );
    }
  };

  /**
   * Stops production on the main-process side. Best effort: a bridge without a
   * cancel method, or one that already dropped the subscription, needs nothing.
   */
  const cancelSubscription = async (): Promise<void> => {
    if (!cancelMethod) return;
    const cancel = api[cancelMethod];
    if (typeof cancel !== "function") return;
    try {
      await cancel.call(api, id);
    } catch {
      // best-effort: the main process drops the subscription when the window goes away
    }
  };

  /**
   * Ends the stream locally. `cancel` also tells Python to stop producing,
   * which matters whenever the stream ends for a reason the main process cannot see
   * (buffer overflow, a readiness timeout, a frame it got wrong).
   */
  const finish = (cancel: boolean): void => {
    if (closed) return;
    closed = true;
    clearTimer();
    unsubscribe();
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    wake();
    if (cancel) cancelPromise = cancelSubscription();
  };

  const fail = (error: unknown, cancel = false): void => {
    if (closed) return;
    errors.push(error);
    finish(cancel);
  };

  const confirm = (): void => {
    if (confirmed) return;
    confirmed = true;
    clearTimer();
  };

  /**
   * Keeps the stream in order. A frame whose number was already delivered is
   * dropped: the wire sent it twice, and handing the same value to the consumer
   * twice is worse than dropping the copy. A jump forward is reported and still
   * delivered, because losing one frame is better than discarding every later
   * one.
   */
  const checkSequence = (seq: number | undefined): boolean => {
    if (typeof seq !== "number") return true;
    if (lastSeq !== undefined) {
      if (seq <= lastSeq) {
        reportGap(lastSeq + 1, seq);
        return false;
      }
      if (seq !== lastSeq + 1) reportGap(lastSeq + 1, seq);
    }
    lastSeq = seq;
    return true;
  };

  unsubscribe = subscribeState(frameStateKey, (value) => {
    if (closed) return;
    if (value === null || typeof value !== "object") return;
    const envelope = value as FrameEnvelope;
    if (envelope.id !== id) return;

    const frame = envelope.frame;
    if (!frame || typeof frame !== "object" || typeof frame.event !== "string") {
      fail(
        new BridgeProtocolError(
          `stream ${id} received an envelope without a frame {event, data}; ` +
            `the bridge and the link disagree about the protocol.`,
        ),
        true,
      );
      return;
    }
    if (!checkSequence(envelope.seq)) return;

    const event: string = frame.event;
    switch (frame.event) {
      case "message":
        if (queue.length >= bufferLimit) {
          fail(
            new Error(
              `stream ${id} buffered ${maxBufferedFrames} frames without being consumed.`,
            ),
            true,
          );
          return;
        }
        confirm();
        queue.push({ done: false, value: frame.data });
        wake();
        break;
      case "error":
        confirm();
        errors.push(new Error(frame.data));
        finish(false);
        break;
      case "close":
        confirm();
        queue.push({ done: true, value: undefined });
        finish(false);
        break;
      default:
        fail(
          new BridgeProtocolError(
            `stream ${id} received an unknown frame event ${JSON.stringify(event)}; ` +
              `expected "message", "error" or "close".`,
          ),
          true,
        );
    }
  });

  /**
   * Readiness handshake: Python holds its frames until the consumer's handler
   * is installed, so this call is what starts the stream. A bridge without the
   * method, or one that answers `{ready: false}`, must end the stream loudly:
   * staying quiet would leave `next()` pending forever.
   */
  const start = async (): Promise<void> => {
    if (closed) return; // abandoned before the handshake: nothing to start
    if (awaitState) {
      try {
        await awaitState();
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      if (closed) return;
    }
    if (!readyMethod) return;

    const ready = api[readyMethod];
    if (typeof ready !== "function") {
      fail(
        new Error(
          `bridge method "${readyMethod}" is missing, so stream ${id} can never start.`,
        ),
        true,
      );
      return;
    }
    try {
      const ack = (await ready.call(api, id)) as { ready?: boolean; reason?: string } | undefined;
      if (closed) return;
      if (ack && ack.ready === false) {
        fail(
          new Error(`stream ${id} was refused by the bridge (${ack.reason ?? "not ready"}).`),
        );
        return;
      }
      confirm();
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
    }
  };

  if (streamReadyTimeoutMs > 0) {
    timer = setTimeout(() => {
      if (confirmed || closed) return;
      fail(
        new BridgeTimeoutError(
          `stream ${id} did not start within ${streamReadyTimeoutMs} ms ` +
            `(no readiness acknowledgement and no frame).`,
        ),
        true,
      );
    }, streamReadyTimeoutMs);
  }

  if (signal?.aborted) {
    // The consumer is already gone: a listener registered now would never fire,
    // and Python would keep producing into a stream nobody reads.
    void close();
  } else {
    onAbort = () => {
      void close();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  }

  void start();

  async function close(): Promise<void> {
    finish(true);
    await cancelPromise;
  }

  return {
    async next(): Promise<IteratorResult<unknown, unknown>> {
      while (queue.length === 0 && errors.length === 0 && !closed) {
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
        });
      }
      // Buffered data first: a stream that yielded values before it failed must
      // deliver them, then throw. Reporting the error first would drop them.
      const item = queue.shift();
      if (item) return item;
      if (errors.length > 0) {
        throw errors.shift();
      }
      return { done: true, value: undefined };
    },
    close,
  };
}
