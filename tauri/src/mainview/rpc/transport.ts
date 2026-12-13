/**
 * The page's side of the bridge: Tauri's commands and events, under the oRPC
 * link, plus the state channel the Rust side pushes values on.
 *
 * This is the only file in the page that knows the transport. The link itself
 * lives in `orpc-tauri` and is transport-agnostic by design: it is handed
 * `invoke` and `listen` here, so the package has no dependency on Tauri's
 * JavaScript API and its tests can run against a stand-in host.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { TauriLink } from "orpc-tauri";

type StateListener = (value: unknown) => void;

const listeners = new Map<string, Set<StateListener>>();
const lastValue = new Map<string, unknown>();
const readyWaiters: Array<() => void> = [];
let announced = false;

/** The link, over Tauri's own two mechanisms. */
export const link = new TauriLink({
	invoke: (command, args) => invoke(command, args),
	listen: (event, handler) => listen(event, (e) => handler(e.payload)),
});

/**
 * The state channel: one event name, a key and a value per push. A push is not
 * a call, so it does not travel through the contract - the same split the
 * Electrobun version makes, for the same reason.
 */
void listen<{ key: string; value: unknown }>("state", (event) => {
	const { key, value } = event.payload;
	lastValue.set(key, value);
	for (const listener of listeners.get(key) ?? []) {
		try {
			listener(value);
		} catch {
			// one faulty listener must not break the others
		}
	}
});

/** Subscribes to one state key; the unsubscribe is idempotent. */
export function onStateChange(key: string, listener: StateListener): () => void {
	let set = listeners.get(key);
	if (!set) {
		set = new Set();
		listeners.set(key, set);
	}
	set.add(listener);
	return () => {
		const current = listeners.get(key);
		if (!current) return;
		current.delete(listener);
		if (current.size === 0) listeners.delete(key);
	};
}

/** The last value pushed for a key, or undefined when none has been. */
export function readState(key: string): unknown {
	return lastValue.get(key);
}

/**
 * Tells the Rust side the page's listeners are attached, once. Anything it was
 * holding back (a file named on the command line) is sent after this.
 */
export function announceReady(): Promise<void> {
	if (announced) return Promise.resolve();
	announced = true;
	void invoke("page_ready");
	for (const resolve of readyWaiters.splice(0)) resolve();
	return Promise.resolve();
}

/** Resolves once the page has announced itself to the Rust side. */
export function whenReady(): Promise<void> {
	if (announced) return Promise.resolve();
	return new Promise<void>((resolve) => readyWaiters.push(resolve));
}
