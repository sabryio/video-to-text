/**
 * Ambient declaration for the globals pywebview injects into the page.
 *
 * - window.pywebview.api — the Python Bridge class exposed as a JS object.
 *   Method names match the Python class 1:1 (snake_case). Every call returns
 *   a Promise that resolves to the Python return value converted to JS types
 *   (dict → plain object, list → array, None → undefined/null). Exceptions
 *   raised in Python reject the promise inside an Error object.
 * - window.pywebview.state — shared-state proxy (pywebview 6+). Assigning a
 *   top-level property on Window.state in Python propagates the decoded value
 *   here and fires a "change" CustomEvent on the proxy with
 *   detail { key, value }. JS-side assignments propagate back to Python.
 * - platform / token — runtime metadata exposed by pywebview.
 *
 * pywebview.api is NOT guaranteed to exist on window.onload — subscribe to
 * the window-level "pywebviewready" event instead.
 */

declare global {
  interface Window {
    pywebview?: {
      /** Python Bridge methods; index signature keeps this app-agnostic. */
      api: {
        [method: string]: (...args: unknown[]) => Promise<unknown>;
      };
      /** Shared-state proxy over an EventTarget (pywebview 6+). */
      state?: EventTarget & Record<string, unknown>;
      platform?: string;
      token?: string;
    };
  }
}

export {};
