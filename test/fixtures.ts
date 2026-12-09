import type { PaneInfo, TmuxRunner } from "../src/tmux.ts";

let nextPane = 0;
export function pane(partial: Partial<PaneInfo> & { sessionName: string; windowIndex: number; paneIndex: number }): PaneInfo {
	const id = nextPane++;
	return {
		sessionId: `$${partial.sessionName.length}`,
		windowName: `win${partial.windowIndex}`,
		windowId: `@${partial.sessionName}${partial.windowIndex}`,
		windowActive: false,
		paneId: `%${id}`,
		paneActive: false,
		command: "zsh",
		height: 40,
		width: 120,
		historySize: 100000,
		...partial,
	};
}

export function inventory(): PaneInfo[] {
	return [
		pane({ sessionName: "dev", sessionId: "$1", windowIndex: 0, windowName: "editor", windowId: "@1", paneIndex: 0, paneId: "%1" }),
		pane({ sessionName: "dev", sessionId: "$1", windowIndex: 1, windowName: "server", windowId: "@2", paneIndex: 0, paneId: "%2" }),
		pane({ sessionName: "dev", sessionId: "$1", windowIndex: 1, windowName: "server", windowId: "@2", paneIndex: 1, paneId: "%3" }),
		pane({ sessionName: "dev", sessionId: "$1", windowIndex: 2, windowName: "v1.2", windowId: "@3", paneIndex: 0, paneId: "%4" }),
		pane({ sessionName: "dev", sessionId: "$1", windowIndex: 3, windowName: "7", windowId: "@4", paneIndex: 0, paneId: "%5" }),
		pane({ sessionName: "ops", sessionId: "$2", windowIndex: 1, windowName: "logs", windowId: "@5", paneIndex: 0, paneId: "%6" }),
		pane({ sessionName: "ops", sessionId: "$2", windowIndex: 2, windowName: "logs", windowId: "@6", paneIndex: 0, paneId: "%7" }),
	];
}

/** Output of `list-panes -a -F PANE_FORMAT` for these panes. */
export function paneListOutput(panes: PaneInfo[]): string {
	return panes
		.map((p) =>
			[p.sessionName, p.sessionId, p.windowIndex, p.windowName, p.windowId, p.windowActive ? 1 : 0, p.paneIndex, p.paneId, p.paneActive ? 1 : 0, p.command, p.height, p.width, p.historySize].join("\x1f"),
		)
		.join("\n");
}

/** A fake tmux that serves `panes` and answers capture-pane with `content(paneId)`. Records every call. */
export function fakeTmux(panes: PaneInfo[], content: (paneId: string) => string = () => "", currentSession = "dev") {
	const calls: string[][] = [];
	const run: TmuxRunner = async (args) => {
		calls.push(args);
		if (args[0] === "list-panes") return paneListOutput(panes);
		if (args[0] === "capture-pane") return content(args[args.indexOf("-t") + 1]!);
		if (args[0] === "display-message") return `${currentSession}\n`;
		throw new Error(`unexpected tmux ${args.join(" ")}`);
	};
	return { run, calls };
}
