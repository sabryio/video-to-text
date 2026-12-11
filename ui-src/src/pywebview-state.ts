/**
 * Generic subscription layer over pywebview's shared state (pywebview 6+).
 *
 * The state object (window.state in Python, pywebview.state in JS) is a Proxy
 * over an EventTarget: assigning a top-level property on either side
 * propagates the decoded value to the other side and fires a "change"
 * CustomEvent on the JS proxy with detail { key, value }.
 *
 * This module exposes two domain-neutral primitives:
 *
 *   onStateChange(key, listener) — subscribe to changes of one state key.
 *                                  Returns an unsubscribe function.
 *   readState(key)               — read the current value of a state key
 *                                  (useful for values set before subscribe,
 *                                  since state survives page reloads).
 *
 * A single shared "change" listener is attached to pywebview.state on first
 * use; if pywebview has not initialised yet, attachment is retried on the
 * window-level "pywebviewready" event.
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

function dispatch(key: string, value: unknown): void {
  const set = _listeners.get(key);
  if (!set) return;
  for (const listener of set) {
    try {
      listener(value);
    } catch {
      // a faulty listener must not break the shared dispatcher
    }
  }
}

function wireStateListener(): void {
  if (_listenerWired) return;

  const state = window.pywebview?.state;
  if (!state || typeof state.addEventListener !== "function") {
    // pywebview not ready yet — attach as soon as it becomes ready.
    window.addEventListener("pywebviewready", () => wireStateListener(), { once: true });
    return;
  }

  _listenerWired = true;
  state.addEventListener("change", (raw: Event) => {
    const event = raw as StateChangeEvent;
    if (!event.detail) return;
    dispatch(event.detail.key, event.detail.value);
  });
}

/**
 * Subscribes to changes of a single top-level state key.
 * Also wires the shared state listener; the current value is NOT delivered
 * automatically — call readState(key) once if a pre-existing value matters.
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

/** Reads the current value of a state key, or undefined when unset/unavailable. */
export function readState(key: string): unknown {
  const state = window.pywebview?.state;
  if (!state) return undefined;
  return (state as Record<string, unknown>)[key];
}
