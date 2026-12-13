/**
 * The app's own state keys, as App.tsx uses them.
 *
 * The same three primitives the Python page has (onStateChange, readState,
 * stateChannelReady) with the same contract, over the Electrobun transport
 * instead of pywebview's shared state. Keeping the names is what let App.tsx be
 * reused with one import changed rather than rewritten around a new channel.
 *
 * Two properties are worth knowing, because they are easy to mistake for bugs:
 *   - a consumer that needs the current value reads it with readState(); a value
 *     pushed before the page subscribed is in that cache, not in a replay.
 *   - the channel is attached as soon as the transport module is imported, so
 *     stateChannelReady() resolves immediately; it stays a promise so the link's
 *     handshake is unchanged.
 */

export {
	announceReady,
	onStateChange,
	readState,
	whenReady,
} from "./rpc/transport";

/** Resolves once the state channel exists; kept as a promise for the link. */
export function stateChannelReady(): Promise<void> {
	return Promise.resolve();
}
