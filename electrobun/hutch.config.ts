// @hutch cli=0.31.0 cottontail=0.7.3
//
// Tasks only: this file is what `hutch run <name>` reads. The Electrobun
// release is pinned below, and Hutch projects that exact devkit into
// .hutch/devkit on prepare, which is also what the TypeScript imports and the
// Vite aliases resolve against.
export default {
	scripts: {
		install: ["hutch", "install", "--frozen-lockfile"],
		start: "hutch electrobun prepare && hutch pm exec -- vite build && hutch electrobun dev",
		dev: "hutch electrobun prepare && hutch pm exec -- vite build && hutch electrobun dev --watch",
		build: "hutch electrobun prepare && hutch pm exec -- vite build && hutch electrobun build --env=stable",
		test: "hutch pm exec -- bun test",
		typecheck: "hutch pm exec -- tsc --noEmit",
	},
	electrobun: {
		version: "2.0.8",
	},
};
