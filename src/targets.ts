/**
 * Target parsing and resolution against a pane inventory.
 *
 * Supported target forms (tmux-like):
 *   session                  every pane of every window in the session
 *   session:window           every pane of one window (window = index or name)
 *   session:window.pane      a single pane (pane = index or %id)
 *   :window[.pane]           same, in the session pi is running in
 *   %12  @3  $1              tmux pane / window / session ids
 *
 * Windows can be addressed by index or by name. A numeric token is matched
 * against window indexes first and falls back to window names. Window names
 * containing "." are handled by trying the whole token as a window first.
 */
import { paneLabel, type PaneInfo } from "./tmux.ts";

export interface Selector {
	/** Session name or $id. Undefined = current session. */
	session?: string;
	/** Window index, name or @id. */
	window?: string;
	/** Pane index or %id. */
	pane?: string;
	/**
	 * When true, `window` may still carry a ".pane" suffix that has to be
	 * split off during resolution (positional `session:window.pane` form).
	 */
	splitWindowPane?: boolean;
	/** Original user text, for messages. */
	raw: string;
}

export type Scope = "session" | "window" | "pane";

export interface ResolvedTarget {
	scope: Scope;
	label: string;
	panes: PaneInfo[];
}

export class TargetError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "TargetError";
	}
}

/** Parse a positional target string. Throws TargetError on empty input. */
export function parseTarget(raw: string): Selector {
	const text = raw.trim();
	if (!text) throw new TargetError("empty target");
	if (text.startsWith("%")) return { pane: text, raw: text };
	if (text.startsWith("@")) return { window: text, raw: text };
	const colon = text.indexOf(":");
	if (colon === -1) return { session: text, raw: text };
	const session = text.slice(0, colon) || undefined;
	const rest = text.slice(colon + 1);
	if (!rest) return { session, raw: text };
	return { session, window: rest, splitWindowPane: true, raw: text };
}

function unique<T>(items: T[]): T[] {
	return [...new Set(items)];
}

function describeWindows(panes: PaneInfo[]): string {
	const seen = new Map<number, string>();
	for (const p of panes) seen.set(p.windowIndex, p.windowName);
	return [...seen.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([i, n]) => `${i}:${n}`)
		.join(", ");
}

function matchSession(token: string, panes: PaneInfo[]): PaneInfo[] {
	const matched = token.startsWith("$")
		? panes.filter((p) => p.sessionId === token)
		: panes.filter((p) => p.sessionName === token);
	if (matched.length === 0) {
		const names = unique(panes.map((p) => p.sessionName)).sort();
		throw new TargetError(
			`tmux session "${token}" not found` + (names.length ? ` (available: ${names.join(", ")})` : " (no sessions)"),
		);
	}
	return matched;
}

/** Match a window token within one session's panes. Returns undefined when nothing matches. */
function matchWindow(token: string, panes: PaneInfo[]): PaneInfo[] | undefined {
	if (token.startsWith("@")) {
		const byId = panes.filter((p) => p.windowId === token);
		return byId.length ? byId : undefined;
	}
	if (/^\d+$/.test(token)) {
		const byIndex = panes.filter((p) => p.windowIndex === Number(token));
		if (byIndex.length) return byIndex;
	}
	const byName = panes.filter((p) => p.windowName === token);
	if (!byName.length) return undefined;
	const indexes = unique(byName.map((p) => p.windowIndex));
	if (indexes.length > 1) {
		throw new TargetError(
			`window name "${token}" is ambiguous (matches windows ${indexes.join(", ")}); use the window index`,
		);
	}
	return byName;
}

function matchPane(token: string, panes: PaneInfo[]): PaneInfo | undefined {
	if (token.startsWith("%")) return panes.find((p) => p.paneId === token);
	if (/^\d+$/.test(token)) return panes.find((p) => p.paneIndex === Number(token));
	return undefined;
}

/**
 * Resolve a selector to concrete panes.
 * @param currentSession session to use when the selector omits one.
 */
export function resolveTarget(selector: Selector, allPanes: PaneInfo[], currentSession?: string): ResolvedTarget {
	if (allPanes.length === 0) throw new TargetError("no tmux server running (no panes found)");

	// Global pane id: %N
	if (selector.pane?.startsWith("%") && !selector.session && !selector.window) {
		const pane = allPanes.find((p) => p.paneId === selector.pane);
		if (!pane) throw new TargetError(`tmux pane "${selector.pane}" not found`);
		return { scope: "pane", label: paneLabel(pane), panes: [pane] };
	}

	// Global window id: @N
	if (selector.window?.startsWith("@") && !selector.session) {
		const panes = allPanes.filter((p) => p.windowId === selector.window);
		if (!panes.length) throw new TargetError(`tmux window "${selector.window}" not found`);
		return finishWindow(selector, panes);
	}

	const sessionToken = selector.session ?? currentSession;
	if (!sessionToken) {
		throw new TargetError(
			`target "${selector.raw}" has no session and pi is not running inside tmux; use session:window[.pane]`,
		);
	}
	const sessionPanes = matchSession(sessionToken, allPanes);
	const sessionName = sessionPanes[0]!.sessionName;

	if (selector.window === undefined) {
		if (selector.pane === undefined) return { scope: "session", label: sessionName, panes: sessionPanes };
		// Pane ids are unique per server, so a %id needs no window.
		const pane = selector.pane.startsWith("%") ? sessionPanes.find((p) => p.paneId === selector.pane) : undefined;
		if (!pane) throw new TargetError(`target "${selector.raw}": give a window, or a %id pane of session "${sessionName}"`);
		return { scope: "pane", label: paneLabel(pane), panes: [pane] };
	}

	let windowPanes = matchWindow(selector.window, sessionPanes);
	let paneToken = selector.pane;
	if (!windowPanes && selector.splitWindowPane) {
		const dot = selector.window.lastIndexOf(".");
		if (dot > 0) {
			windowPanes = matchWindow(selector.window.slice(0, dot), sessionPanes);
			paneToken = selector.window.slice(dot + 1);
		}
	}
	if (!windowPanes) {
		throw new TargetError(
			`window "${selector.window}" not found in session "${sessionName}" (windows: ${describeWindows(sessionPanes)})`,
		);
	}
	return finishWindow({ ...selector, pane: paneToken }, windowPanes);
}

function finishWindow(selector: Selector, windowPanes: PaneInfo[]): ResolvedTarget {
	const first = windowPanes[0]!;
	if (selector.pane === undefined || selector.pane === "") {
		return { scope: "window", label: `${first.sessionName}:${first.windowIndex}`, panes: windowPanes };
	}
	const pane = matchPane(selector.pane, windowPanes);
	if (!pane) {
		const available = windowPanes.map((p) => `${p.paneIndex} (${p.paneId})`).join(", ");
		throw new TargetError(
			`pane "${selector.pane}" not found in window ${first.sessionName}:${first.windowIndex} (panes: ${available})`,
		);
	}
	return { scope: "pane", label: paneLabel(pane), panes: [pane] };
}
