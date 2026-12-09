/**
 * Human-readable inventory of tmux sessions, windows and panes.
 */
import type { PaneInfo } from "./tmux.ts";

export function formatInventory(panes: PaneInfo[]): string {
	if (panes.length === 0) return "No tmux server running (no panes found).";
	const lines: string[] = [];
	const sessions = new Map<string, PaneInfo[]>();
	for (const p of panes) {
		const list = sessions.get(p.sessionName) ?? [];
		list.push(p);
		sessions.set(p.sessionName, list);
	}
	for (const [name, sPanes] of [...sessions.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
		lines.push(`${name} (${sPanes[0]!.sessionId})`);
		const windows = new Map<number, PaneInfo[]>();
		for (const p of sPanes) {
			const list = windows.get(p.windowIndex) ?? [];
			list.push(p);
			windows.set(p.windowIndex, list);
		}
		for (const [index, wPanes] of [...windows.entries()].sort((a, b) => a[0] - b[0])) {
			const w = wPanes[0]!;
			lines.push(`  ${name}:${index}  "${w.windowName}"${w.windowActive ? " *" : ""}`);
			for (const p of wPanes.sort((a, b) => a.paneIndex - b.paneIndex)) {
				lines.push(
					`    .${p.paneIndex}  ${p.paneId}  ${p.command}  ${p.width}x${p.height}  history ${p.historySize}${p.paneActive ? " *" : ""}`,
				);
			}
		}
	}
	return lines.join("\n");
}
