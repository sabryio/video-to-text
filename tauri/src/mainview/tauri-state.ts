/**
 * The app's own state keys, as App.tsx uses them.
 *
 * The same three primitives the Python page has (onStateChange, readState,
 * stateChannelReady) with the same contract, over Tauri's event channel instead
 * of pywebview's shared state. Keeping the names is what let App.tsx be reused
 * with one import changed rather than rewritten around a new channel.
 */

export { announceReady, onStateChange, readState, whenReady } from "./rpc/transport";

/** Resolves once the state channel exists; kept as a promise for the link. */
export function stateChannelReady(): Promise<void> {
	return Promise.resolve();
}
