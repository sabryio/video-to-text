/**
 * Generic subscription layer over pywebview's shared state (pywebview 6+).
 *
 * The state object (window.state in Python, pywebview.state in JS) is a Proxy
 * over an EventTarget: assigning a top-level property on either side
 * propagates the decoded value to the other side and fires a "change"
 * CustomEvent on the JS proxy with detail { key, value }.
 *
 * This module exposes three domain-neutral primitives:
 *
 *   onStateChange(key, listener) — subscribe to changes of one state key.
 *                                  Returns an unsubscribe function.
 *   readState(key)               — read the current value of a state key
 *                                  (useful for values set before subscribe,
 *                                  since state survives page reloads).
 *   stateChannelReady()          — resolves once the "change" channel is
 *                                  attached, so a producer cannot publish into
 *                                  a channel that is not listening yet.
 *
 * A single shared "change" listener is attached to pywebview.state on first
 * use; if pywebview has not initialised yet, attachment is retried on the
 * window-level "pywebviewready" event — one pending listener, however many
 * callers asked, so a page that subscribes before pywebview is up does not
 * leave a listener per call behind.
 *
 * Two properties of the channel are worth knowing, because they are easy to
 * mistake for bugs:
 *
 *   - A value equal to the one already held is not delivered again (pywebview
 *     compares before writing). A consumer that needs the current value reads
 *     it with readState() instead of waiting for a change.
 *   - Values are compared and delivered as decoded JSON, so a state write the
 *     page cannot parse (NaN, Infinity) never arrives. Producers validate
 *     before writing; see orpc_bridge.protocol.unserialisable_reason.
 *
 * No key names are hard-coded here — callers own their state schema.
 */

/** "change" CustomEvent dispatched by the pywebview.state proxy. */
interface StateChangeEvent extends Event {
  detail: { key: string; value: unknown };
}

type StateListener = (value: unknown) => void;

const _listeners = new Map<string, Set<StateListener>>();

let _listenerWired = false;
let _readyListenerPending = false;
const _readyWaiters: Array<() => void> = [];

function dispatch(key: string, value: unknown): void {
  const set = _listeners.get(key);
  if (!set) return;
  for (const listener of [...set]) {
    try {
      listener(value);
    } catch {
      // a faulty listener must not break the shared dispatcher
    }
  }
}

/** The state proxy, or undefined while pywebview has not injected it. */
function stateTarget(): (EventTarget & Record<string, unknown>) | undefined {
  if (typeof window === "undefined") return undefined;
  const state = window.pywebview?.state;
  if (!state || typeof state.addEventListener !== "function") return undefined;
  return state as EventTarget & Record<string, unknown>;
}

function markWired(): void {
  _listenerWired = true;
  for (const resolve of _readyWaiters.splice(0)) resolve();
}

function wireStateListener(): void {
  if (_listenerWired) return;

  const state = stateTarget();
  if (!state) {
    // pywebview not ready yet — attach as soon as it becomes ready. One pending
    // listener for the whole page, not one per caller.
    if (_readyListenerPending || typeof window === "undefined") return;
    _readyListenerPending = true;
    window.addEventListener(
      "pywebviewready",
      () => {
        _readyListenerPending = false;
        wireStateListener();
      },
      { once: true },
    );
    return;
  }

  state.addEventListener("change", (raw: Event) => {
    const event = raw as StateChangeEvent;
    if (!event.detail) return;
    dispatch(event.detail.key, event.detail.value);
  });
  markWired();
}

/**
 * Subscribes to changes of a single top-level state key.
 * Also wires the shared state listener; the current value is NOT delivered
 * automatically — call readState(key) once if a pre-existing value matters.
 * Unsubscribing is idempotent.
 */
export function onStateChange(key: string, listener: StateListener): () => void {
  wireStateListener();

  let set = _listeners.get(key);
  if (!set) {
    set = new Set();
    _listeners.set(key, set);
  }
  set.add(listener);

  return () => {
    const current = _listeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) _listeners.delete(key);
  };
}

/**
 * Resolves once the "change" channel is attached, or never if pywebview never
 * injects the state object. Callers that cannot wait forever put their own
 * timeout around it: the link uses this to hold the stream handshake, and its
 * `streamReadyTimeoutMs` bounds the wait.
 */
export function stateChannelReady(): Promise<void> {
  wireStateListener();
  if (_listenerWired) return Promise.resolve();
  return new Promise<void>((resolve) => {
    _readyWaiters.push(resolve);
  });
}

/** Reads the current value of a state key, or undefined when unset/unavailable. */
export function readState(key: string): unknown {
  const state = stateTarget();
  if (!state) return undefined;
  return state[key];
}
