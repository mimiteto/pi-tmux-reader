/**
 * TUI rendering for attached tmux snapshots.
 * Collapsed: one line per target. Expanded: the full text sent to the model.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import type { TmuxReaderDetails } from "./index.ts";

export function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content
			.map((c) => (c && typeof c === "object" && "text" in c && typeof c.text === "string" ? c.text : ""))
			.join("\n");
	}
	return "";
}

export function registerRenderer(pi: ExtensionAPI, customType: string): void {
	pi.registerMessageRenderer<TmuxReaderDetails>(customType, (message, options, theme) => {
		const details = message.details;
		const header = theme.fg("accent", "📎 tmux-reader");
		let text: string;
		if (details) {
			const targets = details.captures
				.map((c) => {
					const panes = c.panes.map((p) => `${p.label} ${p.command} (${p.lineCount} lines)`).join(", ");
					return `  ${theme.fg("accent", c.label)} ${theme.fg("dim", `[${c.scope}, requested ${c.lines} lines/pane]`)} ${panes}`;
				})
				.join("\n");
			text = `${header} ${theme.fg("dim", `${details.totalPanes} pane(s), ${details.totalLines} lines attached`)}\n${targets}`;
		} else {
			text = header;
		}
		if (options.expanded) {
			text += `\n\n${contentText(message.content)}`;
		} else {
			text += `\n${theme.fg("muted", `(${options.keyHint("app.tools.expand", "to show captured output")})`)}`;
		}
		const box = new Box(options.outputPad, 1, (t: string) => theme.bg("customMessageBg", t));
		box.addChild(new Text(text, 0, 0));
		return box;
	});
}
