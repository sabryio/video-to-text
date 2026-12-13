/**
 * The page's side of the bridge: one Electrobun view, one typed RPC object, and
 * the state channel the main process pushes values on.
 *
 * This is the only place that knows the transport. Everything above it — the
 * oRPC link, the app's state module, App.tsx — talks to what this file exports,
 * so swapping the transport again would touch this file alone.
 */

import { Electroview } from "electrobun/view";

import type { AppRPC } from "../../bun/schema";

type StateListener = (value: unknown) => void;

const listeners = new Map<string, Set<StateListener>>();
const lastValue = new Map<string, unknown>();
const readyWaiters: Array<() => void> = [];
let announced = false;

export const rpc = Electroview.defineRPC<AppRPC>({
	// A job runs as long as the media does; no request may be given up on.
	maxRequestTime: Number.POSITIVE_INFINITY,
	handlers: {
		requests: {},
		messages: {
			state: ({ key, value }) => {
				lastValue.set(key, value);
				for (const listener of listeners.get(key) ?? []) {
					try {
						listener(value);
					} catch {
						// one faulty listener must not break the others
					}
				}
			},
		},
	},
});

/** Creating the view attaches the transport; nothing is sent before this. */
export const view = new Electroview({ rpc });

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
 * Tells the main process the page's listeners are attached, once. Anything it
 * was holding back (a file named on the command line) is sent after this.
 */
export function announceReady(): Promise<void> {
	if (announced) return Promise.resolve();
	announced = true;
	rpc.send.pageReady();
	for (const resolve of readyWaiters.splice(0)) resolve();
	return Promise.resolve();
}

/** Resolves once the page has announced itself to the main process. */
export function whenReady(): Promise<void> {
	if (announced) return Promise.resolve();
	return new Promise<void>((resolve) => readyWaiters.push(resolve));
}
