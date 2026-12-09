/**
 * Argument completion for `/tmux-reader`.
 *
 * Targets complete one level at a time:
 *   session   -> "session:" when there is more than one pane to choose from
 *   window    -> "session:window." when the window has more than one pane
 *   pane      -> "session:window.pane"
 * A trailing ":" or "." is still a valid target (the whole session / window),
 * so accepting a suggestion and submitting right away reads the same panes.
 *
 * Pi replaces the whole argument text with the chosen item's value, so each
 * value carries the already-typed text before the token being completed.
 */
import { DEFAULT_LINES, splitForCompletion, SUBCOMMANDS } from "./args.ts";
import type { PaneInfo } from "./tmux.ts";

export interface CompletionItem {
	value: string;
	label: string;
	description?: string;
}

/** A completion before quoting: the target text and what to show next to it. */
interface Candidate {
	text: string;
	description: string;
}

const FLAGS: ReadonlyArray<Candidate> = [
	{ text: "--lines", description: `lines per pane (default ${DEFAULT_LINES}, or 'all')` },
	{ text: "--session", description: "session name" },
	{ text: "--window", description: "window index or name" },
	{ text: "--pane", description: "pane index or %id" },
];

const LINE_COUNTS = [String(DEFAULT_LINES), "5000", "10000", "all"];

function quoteIfNeeded(token: string): string {
	return /[\s"'\\]/.test(token) ? `"${token.replace(/(["\\])/g, "\\$1")}"` : token;
}

function plural(n: number, word: string): string {
	return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function groupBy<K>(panes: PaneInfo[], key: (p: PaneInfo) => K): Map<K, PaneInfo[]> {
	const groups = new Map<K, PaneInfo[]>();
	for (const p of panes) groups.set(key(p), [...(groups.get(key(p)) ?? []), p]);
	return groups;
}

function sessionCandidates(panes: PaneInfo[]): Candidate[] {
	return [...groupBy(panes, (p) => p.sessionName).entries()]
		.sort((a, b) => a[0].localeCompare(b[0]))
		.map(([name, sPanes]) => {
			const windows = new Set(sPanes.map((p) => p.windowIndex)).size;
			return {
				text: sPanes.length > 1 ? `${name}:` : name,
				description: `session, ${plural(windows, "window")}, ${plural(sPanes.length, "pane")}`,
			};
		});
}

interface WindowCandidate extends Candidate {
	panes: PaneInfo[];
}

/** Each window by index and, when it resolves to the same window, by name. */
function windowCandidates(session: string, sessionPanes: PaneInfo[]): WindowCandidate[] {
	const windows = [...groupBy(sessionPanes, (p) => p.windowIndex).entries()].sort((a, b) => a[0] - b[0]);
	const indexes = new Set(windows.map(([index]) => index));
	const windowsPerName = new Map<string, number>();
	for (const [, wPanes] of windows) {
		const name = wPanes[0]!.windowName;
		windowsPerName.set(name, (windowsPerName.get(name) ?? 0) + 1);
	}
	const result: WindowCandidate[] = [];
	for (const [index, wPanes] of windows) {
		const name = wPanes[0]!.windowName;
		const suffix = wPanes.length > 1 ? "." : "";
		const panes = plural(wPanes.length, "pane");
		result.push({ text: `${session}:${index}${suffix}`, description: `window "${name}", ${panes}`, panes: wPanes });
		// Offer the name only when it resolves to this window: not a duplicate of
		// the index, not another window's index, not shared with another window.
		const resolvesHere =
			name !== String(index) && !(/^\d+$/.test(name) && indexes.has(Number(name))) && windowsPerName.get(name) === 1;
		if (resolvesHere) result.push({ text: `${session}:${name}${suffix}`, description: `window ${index}, ${panes}`, panes: wPanes });
	}
	return result;
}

/** Target candidates at the level `token` is at, filtered by what is typed. */
function targetLevel(token: string, panes: PaneInfo[]): Candidate[] {
	const colon = token.indexOf(":");
	if (colon === -1) return sessionCandidates(panes).filter((c) => c.text.startsWith(token));
	const session = token.slice(0, colon);
	const windows = windowCandidates(session, panes.filter((p) => p.sessionName === session));
	// Panes of every split window whose "session:window." is already typed.
	const paneLevel = windows
		.filter((w) => w.text.endsWith(".") && token.startsWith(w.text))
		.flatMap((w) =>
			[...w.panes]
				.sort((a, b) => a.paneIndex - b.paneIndex)
				.map((p) => ({ text: `${w.text}${p.paneIndex}`, description: `pane ${p.paneId}, ${p.command}` })),
		);
	// Windows still being typed; one typed out in full has moved on to its panes.
	return [...windows.filter((w) => w.text !== token), ...paneLevel].filter((c) => c.text.startsWith(token));
}

/**
 * Target candidates for `token`. Pi closes the menu once a suggestion is
 * accepted and does not reopen it on ":", so when only one continuation
 * ("session:" or "session:window.") is left, the level below it is listed too.
 */
function targetCandidates(token: string, panes: PaneInfo[]): Candidate[] {
	const level = targetLevel(token, panes);
	const only = level.length === 1 ? level[0]! : undefined;
	if (!only || !/[:.]$/.test(only.text)) return level;
	return [only, ...targetLevel(only.text, panes)];
}

export function completeArgs(argText: string, panes: PaneInfo[]): CompletionItem[] | null {
	const { head, token, previous } = splitForCompletion(argText);
	const prev = previous.at(-1);
	let candidates: Candidate[];
	if (prev === "-n" || prev === "--lines") {
		candidates = LINE_COUNTS.map((n) => ({ text: n, description: "lines per pane" }));
	} else if (token.startsWith("-")) {
		candidates = [...FLAGS];
	} else {
		candidates = targetCandidates(token, panes);
		if (previous.length === 0 && !token.includes(":")) {
			candidates.unshift(...Object.entries(SUBCOMMANDS).map(([text, description]) => ({ text, description })));
		}
	}
	const items = candidates
		.filter((c) => c.text.startsWith(token))
		.map((c) => ({ value: head + quoteIfNeeded(c.text), label: c.text, description: c.description }));
	return items.length ? items : null;
}
