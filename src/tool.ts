/**
 * `tmux_read` — a read-only tool the model can call when the user asks it to
 * look at a tmux session, window or pane. It can list and capture; it has no
 * parameter that could send input to tmux.
 */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { DEFAULT_LINES, parseLineCount, type LineCount } from "./args.ts";
import { captureTargets, formatForModel, summarize, type TargetCapture } from "./capture.ts";
import { formatInventory } from "./list.ts";
import { parseTarget } from "./targets.ts";
import { listAllPanes, type TmuxRunner } from "./tmux.ts";

export const TOOL_NAME = "tmux_read";

/** Budget for what the tool returns inline (the full capture is saved to a file). */
export const TOOL_MAX_LINES = 4000;
export const TOOL_MAX_BYTES = 200 * 1024;

export const TmuxReadParams = Type.Object({
	target: Type.Optional(
		Type.String({
			description:
				"What to read: 'session' (all panes of all windows), 'session:window' (window by index or name), " +
				"'session:window.pane' (pane by index or %id), ':window[.pane]' (pi's own session) or a '%id' pane id. " +
				"Omit to list sessions, windows and panes.",
		}),
	),
	lines: Type.Optional(
		Type.Union([Type.Integer({ minimum: 1 }), Type.Literal("all")], {
			description: `Lines per pane, counted from the bottom (default ${DEFAULT_LINES}); 'all' for the full scrollback.`,
		}),
	),
});

export interface TmuxReadDetails {
	target?: string;
	summaries: string[];
	truncated: boolean;
	fullOutputPath?: string;
}

/** Keep the last lines of `text` that fit both budgets. */
export function tailWithin(text: string, maxLines: number, maxBytes: number): { text: string; dropped: number } {
	const lines = text.split("\n");
	const kept: string[] = [];
	let bytes = 0;
	for (let i = lines.length - 1; i >= 0 && kept.length < maxLines; i--) {
		const size = Buffer.byteLength(lines[i]!, "utf8") + 1;
		if (bytes + size > maxBytes) break;
		bytes += size;
		kept.push(lines[i]!);
	}
	kept.reverse();
	return { text: kept.join("\n"), dropped: lines.length - kept.length };
}

/** Split the inline budget between panes so every pane keeps its most recent output. */
export function fitCaptures(captures: TargetCapture[], maxLines: number, maxBytes: number): { captures: TargetCapture[]; truncated: boolean } {
	const paneCount = Math.max(1, captures.reduce((n, c) => n + c.panes.length, 0));
	const perLines = Math.max(1, Math.floor(maxLines / paneCount));
	const perBytes = Math.max(256, Math.floor(maxBytes / paneCount));
	let truncated = false;
	const fitted = captures.map((c) => ({
		...c,
		panes: c.panes.map((p) => {
			const { text, dropped } = tailWithin(p.text, perLines, perBytes);
			if (dropped === 0) return p;
			truncated = true;
			const note = `[tmux-reader: ${dropped} earlier line(s) of this pane omitted; see full output file]`;
			return { ...p, text: `${note}\n${text}`, lineCount: p.lineCount - dropped };
		}),
	}));
	return { captures: fitted, truncated };
}

export function registerTool(pi: ExtensionAPI, run: TmuxRunner, env: NodeJS.ProcessEnv): void {
	pi.registerTool({
		name: TOOL_NAME,
		label: "tmux read",
		description:
			"Read-only access to tmux. Lists sessions/windows/panes, or captures the recent output of a session, " +
			`window or pane (default last ${DEFAULT_LINES} lines per pane). Cannot type into, create, rename or kill anything. ` +
			`Inline output is limited to about ${TOOL_MAX_LINES} lines / ${TOOL_MAX_BYTES / 1024}KB in total; when exceeded, ` +
			"each pane keeps its most recent lines and the full capture is saved to a file whose path is returned.",
		promptSnippet: "Read (never write) tmux sessions, windows and panes",
		promptGuidelines: [
			"Use tmux_read when the user asks you to look at a tmux session, window or pane. Call it without a target first if you do not know the names.",
			"tmux_read is read-only: it cannot send keys, run commands, or change tmux in any way.",
		],
		parameters: TmuxReadParams,
		async execute(_toolCallId, params, signal) {
			if (!params.target) {
				const text = formatInventory(await listAllPanes(run, signal));
				return { content: [{ type: "text", text }], details: { summaries: [], truncated: false } satisfies TmuxReadDetails };
			}
			const lines: LineCount = params.lines === undefined ? DEFAULT_LINES : parseLineCount(String(params.lines));
			const captures = await captureTargets(run, [parseTarget(params.target)], lines, {
				env,
				signal,
				excludePaneIds: env.TMUX_PANE ? [env.TMUX_PANE] : [],
			});
			const full = formatForModel(captures);
			const fitted = fitCaptures(captures, TOOL_MAX_LINES, TOOL_MAX_BYTES);
			const details: TmuxReadDetails = {
				target: params.target,
				summaries: captures.map(summarize),
				truncated: fitted.truncated,
			};
			let text = fitted.truncated ? formatForModel(fitted.captures) : full;
			if (fitted.truncated) {
				const dir = await mkdtemp(join(tmpdir(), "pi-tmux-reader-"));
				details.fullOutputPath = join(dir, "capture.txt");
				await writeFile(details.fullOutputPath, full, "utf8");
				text += `\n\n[tmux-reader: output truncated to fit; full capture saved to ${details.fullOutputPath}]`;
			}
			return { content: [{ type: "text", text }], details };
		},
	});
}
