/**
 * Output file naming: the transcript's suggested name, and the scratch audio
 * name. Both strip what Windows refuses in a file name, so a name that came off
 * another machine cannot make a save fail here.
 */

const FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f]+/g;

/** A path's file name without its extension. */
export function stemOf(path: string): string {
	const name = path.split(/[\\/]/).pop() ?? "";
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(0, dot) : name;
}

/** The folder holding a path, with either separator accepted. */
export function parentOf(path: string): string {
	const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
	return index > 0 ? path.slice(0, index) : path;
}

/** "<original name>.txt", safe to create on Windows. */
export function suggestedTextFilename(source: string): string {
	const stem = stemOf(source).replace(FORBIDDEN, "_").replace(/^[ ._]+|[ ._]+$/g, "");
	return `${stem || "transcript"}.txt`;
}

/** A short, safe name for the intermediate audio file in the scratch folder. */
export function scratchStem(source: string): string {
	const safe = stemOf(source)
		.replace(/[^0-9A-Za-z_-]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 40);
	return safe || "audio";
}
