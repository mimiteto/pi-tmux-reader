/**
 * Argument completion for `/tmux-reader`.
 *
 * Pi replaces the whole argument text with the chosen item's value, so each
 * value carries the already-typed tokens before the one being completed.
 */
import { DEFAULT_LINES } from "./args.ts";
import type { PaneInfo } from "./tmux.ts";

export interface CompletionItem {
	value: string;
	label: string;
	description?: string;
}

const SUBCOMMANDS: Array<[string, string]> = [
	["list", "list sessions, windows and panes"],
	["status", "show what is attached to the next prompt"],
	["clear", "drop pending snapshots"],
	["help", "usage"],
];

function quoteIfNeeded(token: string): string {
	return /[\s"'\\]/.test(token) ? `"${token.replace(/(["\\])/g, "\\$1")}"` : token;
}

export function completeArgs(argText: string, panes: PaneInfo[]): CompletionItem[] | null {
	const match = /^(.*\s)?(\S*)$/s.exec(argText);
	const head = match?.[1] ?? "";
	const token = match?.[2] ?? "";
	const prevToken = head.trim().split(/\s+/).at(-1);
	const items: CompletionItem[] = [];
	const add = (completion: string, label: string, description?: string) => {
		if (!completion.startsWith(token)) return;
		items.push({ value: head + quoteIfNeeded(completion), label, ...(description ? { description } : {}) });
	};

	if (prevToken === "-n" || prevToken === "--lines") {
		for (const n of [String(DEFAULT_LINES), "5000", "10000", "all"]) add(n, n, "lines per pane");
		return items.length ? items : null;
	}

	if (token.startsWith("-")) {
		for (const [flag, desc] of [
			["--lines", "lines per pane (default 1000, or 'all')"],
			["--session", "session name"],
			["--window", "window index or name"],
			["--pane", "pane index or %id"],
		] as const)
			add(flag, flag, desc);
		return items.length ? items : null;
	}

	if (head.trim() === "") for (const [name, desc] of SUBCOMMANDS) add(name, name, desc);

	const colon = token.indexOf(":");
	if (colon === -1) {
		const sessions = new Map<string, number>();
		for (const p of panes) sessions.set(p.sessionName, (sessions.get(p.sessionName) ?? 0) + 1);
		for (const [name, count] of [...sessions.entries()].sort()) add(name, name, `session, ${count} pane(s)`);
		return items.length ? items : null;
	}

	const sessionName = token.slice(0, colon);
	const sessionPanes = panes.filter((p) => p.sessionName === sessionName);
	const windows = new Map<number, PaneInfo[]>();
	for (const p of sessionPanes) windows.set(p.windowIndex, [...(windows.get(p.windowIndex) ?? []), p]);
	for (const [index, wPanes] of [...windows.entries()].sort((a, b) => a[0] - b[0])) {
		const w = wPanes[0]!;
		add(`${sessionName}:${index}`, `${sessionName}:${index}`, `window "${w.windowName}", ${wPanes.length} pane(s)`);
		add(`${sessionName}:${w.windowName}`, `${sessionName}:${w.windowName}`, `window ${index}`);
		if (wPanes.length > 1) {
			for (const p of wPanes) {
				add(`${sessionName}:${index}.${p.paneIndex}`, `${sessionName}:${index}.${p.paneIndex}`, `pane ${p.paneId} ${p.command}`);
			}
		}
	}
	return items.length ? items : null;
}
