import type { PaneInfo } from "../src/tmux.ts";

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
		title: "",
		height: 40,
		width: 120,
		historySize: 0,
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
