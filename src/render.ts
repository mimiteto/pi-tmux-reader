/**
 * TUI rendering for attached tmux captures.
 * Collapsed: one line per target. Expanded: the full text sent to the model.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { totalLines, totalPanes, type TargetCapture } from "./capture.ts";
import { paneLabel } from "./tmux.ts";

/** What the renderer needs; stored with the message in the session. */
export interface TmuxReaderDetails {
	captures: Array<{
		label: string;
		scope: TargetCapture["scope"];
		lines: TargetCapture["lines"];
		panes: Array<{ label: string; command: string; lineCount: number }>;
	}>;
	totalPanes: number;
	totalLines: number;
}

export function toDetails(captures: TargetCapture[]): TmuxReaderDetails {
	return {
		captures: captures.map((c) => ({
			label: c.label,
			scope: c.scope,
			lines: c.lines,
			panes: c.panes.map((p) => ({ label: paneLabel(p.pane), command: p.pane.command, lineCount: p.lineCount })),
		})),
		totalPanes: totalPanes(captures),
		totalLines: totalLines(captures),
	};
}

export function registerRenderer(pi: ExtensionAPI, customType: string): void {
	pi.registerMessageRenderer<TmuxReaderDetails>(customType, (message, options, theme) => {
		let text = theme.fg("accent", "📎 tmux-reader");
		const details = message.details;
		if (details) {
			text += ` ${theme.fg("dim", `${details.totalPanes} pane(s), ${details.totalLines} lines attached`)}`;
			for (const c of details.captures) {
				const panes = c.panes.map((p) => `${p.label} ${p.command} (${p.lineCount} lines)`).join(", ");
				text += `\n  ${theme.fg("accent", c.label)} ${theme.fg("dim", `[${c.scope}, requested ${c.lines} lines/pane]`)} ${panes}`;
			}
		}
		if (options.expanded) {
			const body =
				typeof message.content === "string"
					? message.content
					: message.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
			text += `\n\n${body}`;
		} else {
			text += `\n${theme.fg("muted", `(${options.keyHint("app.tools.expand", "to show captured output")})`)}`;
		}
		const box = new Box(options.outputPad, 1, (t: string) => theme.bg("customMessageBg", t));
		box.addChild(new Text(text, 0, 0));
		return box;
	});
}
