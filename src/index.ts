/**
 * pi-tmux-reader — read-only tmux access for pi.
 *
 * `/tmux-reader <target>...` captures tmux panes and holds the snapshot until
 * the next prompt you send; only then is it attached for the model. Nothing
 * is sent to the model when the command runs. tmux is never written to.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ArgsError, parseArgs, USAGE } from "./args.ts";
import { captureTargets, formatForModel, summarize, totalLines, totalPanes, type TargetCapture } from "./capture.ts";
import { completeArgs } from "./complete.ts";
import { formatInventory } from "./list.ts";
import { registerRenderer } from "./render.ts";
import { registerTool } from "./tool.ts";
import { TargetError } from "./targets.ts";
import { createTmuxRunner, guardRunner, listAllPanes, TmuxWriteRefusedError, type PaneInfo, type TmuxRunner } from "./tmux.ts";

export const CUSTOM_TYPE = "tmux-reader";
export const COMMAND = "tmux-reader";

export interface TmuxReaderDetails {
	captures: Array<{
		request: string;
		label: string;
		scope: TargetCapture["scope"];
		lines: TargetCapture["lines"];
		capturedAt: string;
		panes: Array<{ paneId: string; label: string; command: string; lineCount: number }>;
	}>;
	totalPanes: number;
	totalLines: number;
}

export interface TmuxReaderDeps {
	run?: TmuxRunner;
	env?: NodeJS.ProcessEnv;
}

export function toDetails(captures: TargetCapture[]): TmuxReaderDetails {
	return {
		captures: captures.map((c) => ({
			request: c.request,
			label: c.label,
			scope: c.scope,
			lines: c.lines,
			capturedAt: c.capturedAt,
			panes: c.panes.map((p) => ({
				paneId: p.pane.paneId,
				label: `${p.pane.sessionName}:${p.pane.windowIndex}.${p.pane.paneIndex}`,
				command: p.pane.command,
				lineCount: p.lineCount,
			})),
		})),
		totalPanes: totalPanes(captures),
		totalLines: totalLines(captures),
	};
}

function errorMessage(error: unknown): string {
	if (error instanceof ArgsError) return `${error.message}\n\n${USAGE}`;
	if (error instanceof TargetError || error instanceof TmuxWriteRefusedError) return error.message;
	return error instanceof Error ? error.message : String(error);
}

export function createTmuxReader(deps: TmuxReaderDeps = {}) {
	return function tmuxReader(pi: ExtensionAPI): void {
		const env = deps.env ?? process.env;
		const run = guardRunner(deps.run ?? createTmuxRunner());
		/** Snapshots waiting for the next user prompt. */
		let pending: TargetCapture[] = [];

		/** Short-lived pane inventory cache so completion does not spawn tmux on every keystroke. */
		let inventoryCache: { at: number; panes: Promise<PaneInfo[]> } | undefined;
		const cachedPanes = () => {
			const now = Date.now();
			if (!inventoryCache || now - inventoryCache.at > 2000) {
				inventoryCache = { at: now, panes: listAllPanes(run).catch(() => []) };
			}
			return inventoryCache.panes;
		};

		registerRenderer(pi, CUSTOM_TYPE);
		registerTool(pi, run, env);

		const refreshWidget = (ctx: ExtensionContext) => {
			if (!ctx.hasUI) return;
			if (pending.length === 0) {
				ctx.ui.setWidget(CUSTOM_TYPE, undefined);
				return;
			}
			ctx.ui.setWidget(CUSTOM_TYPE, [
				`📎 tmux-reader: ${pending.map(summarize).join(", ")} → attached to your next prompt (/tmux-reader clear to drop)`,
			]);
		};

		/** Take the pending snapshots as a custom message, or undefined when there are none. */
		const takePending = () => {
			if (pending.length === 0) return undefined;
			const captures = pending;
			pending = [];
			return {
				customType: CUSTOM_TYPE,
				content: formatForModel(captures),
				display: true,
				details: toDetails(captures),
			};
		};

		const notify = (ctx: ExtensionContext, message: string, level: "info" | "warning" | "error" = "info") => {
			if (ctx.hasUI) ctx.ui.notify(message, level);
			else if (level === "error") console.error(message);
			else console.log(message);
		};

		pi.registerCommand(COMMAND, {
			description: "Read tmux sessions/windows/panes (read-only) and attach them to your next prompt",
			getArgumentCompletions: async (prefix) => {
				try {
					return completeArgs(prefix, await cachedPanes());
				} catch {
					return null;
				}
			},
			handler: async (args, ctx) => {
				try {
					const cmd = parseArgs(args);
					switch (cmd.kind) {
						case "help":
							notify(ctx, USAGE);
							return;
						case "list":
							notify(ctx, formatInventory(await listAllPanes(run, ctx.signal)));
							return;
						case "status":
							notify(
								ctx,
								pending.length
									? `Pending for next prompt: ${pending.map(summarize).join(", ")}`
									: "Nothing pending.",
							);
							return;
						case "clear":
							pending = [];
							refreshWidget(ctx);
							notify(ctx, "Cleared pending tmux snapshots.");
							return;
						case "capture": {
							const captures = await captureTargets(run, cmd.selectors, cmd.lines, {
								env,
								signal: ctx.signal,
								excludePaneIds: env.TMUX_PANE ? [env.TMUX_PANE] : [],
							});
							pending.push(...captures);
							refreshWidget(ctx);
							notify(
								ctx,
								`Captured ${captures.map(summarize).join(", ")}. It will be attached to your next prompt.`,
							);
							return;
						}
						default: {
							const unreachable: never = cmd;
							throw new Error(`unhandled command ${JSON.stringify(unreachable)}`);
						}
					}
				} catch (error) {
					notify(ctx, `tmux-reader: ${errorMessage(error)}`, "error");
				}
			},
		});

		// Idle prompt: attach the snapshots to the run the prompt starts.
		pi.on("before_agent_start", async (event, ctx) => {
			if (event.messageType !== "user") return undefined;
			const message = takePending();
			if (!message) return undefined;
			refreshWidget(ctx);
			return { message };
		});

		// A prompt typed while the agent is busy is queued (steer/follow-up) and
		// does not start a new run, so queue the snapshots alongside it.
		pi.on("input", async (event, ctx) => {
			if (event.source === "extension" || !event.streamingBehavior) return { action: "continue" };
			const message = takePending();
			if (message) {
				pi.sendMessage(message, { deliverAs: event.streamingBehavior });
				refreshWidget(ctx);
			}
			return { action: "continue" };
		});

		pi.on("session_shutdown", async (_event, ctx) => {
			pending = [];
			if (ctx.hasUI) ctx.ui.setWidget(CUSTOM_TYPE, undefined);
		});
	};
}

export default createTmuxReader();
