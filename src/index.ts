/**
 * pi-tmux-reader: read-only tmux access for pi.
 *
 * `/tmux-reader <target>...` captures tmux panes and holds the capture until
 * you send your next prompt; only then is it attached for the model. Nothing
 * is sent to the model when the command runs. tmux is never written to.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ArgsError, parseArgs, USAGE } from "./args.ts";
import { captureTargets, formatForModel, summarize, type TargetCapture } from "./capture.ts";
import { completeArgs } from "./complete.ts";
import { formatInventory } from "./list.ts";
import { registerRenderer, toDetails } from "./render.ts";
import { registerTool } from "./tool.ts";
import { createTmuxRunner, guardRunner, listAllPanes, type PaneInfo, type TmuxRunner } from "./tmux.ts";

export const CUSTOM_TYPE = "tmux-reader";
export const COMMAND = "tmux-reader";

const INTRO = "The user attached read-only captures of tmux panes to this prompt (via /tmux-reader).";

/** How long completion reuses one pane listing. */
const COMPLETION_CACHE_MS = 2000;

export interface TmuxReaderDeps {
	/** tmux runner; wrapped in the read-only guard. Defaults to the tmux binary. */
	run?: TmuxRunner;
	env?: NodeJS.ProcessEnv;
}

export function createTmuxReader(deps: TmuxReaderDeps = {}) {
	return function tmuxReader(pi: ExtensionAPI): void {
		const env = deps.env ?? process.env;
		const run = deps.run ? guardRunner(deps.run) : createTmuxRunner();
		const excludePaneIds = env.TMUX_PANE ? [env.TMUX_PANE] : [];

		/** Captures waiting for the next user prompt. */
		let pending: TargetCapture[] = [];
		/**
		 * Set when a prompt was sent while the agent was busy. That prompt is
		 * queued instead of starting a run, so the first `count` pending captures
		 * (those taken before it was sent) are attached at the turn boundary right
		 * before it is delivered.
		 */
		let queued: { mode: "steer" | "followUp"; count: number } | undefined;

		let completionCache: { at: number; panes: Promise<PaneInfo[]> } | undefined;
		const panesForCompletion = () => {
			const now = Date.now();
			if (!completionCache || now - completionCache.at > COMPLETION_CACHE_MS) {
				completionCache = { at: now, panes: listAllPanes(run).catch(() => []) };
			}
			return completionCache.panes;
		};

		registerRenderer(pi, CUSTOM_TYPE);
		registerTool(pi, run, env);

		const refreshWidget = (ctx: ExtensionContext) => {
			if (!ctx.hasUI) return;
			ctx.ui.setWidget(
				CUSTOM_TYPE,
				pending.length
					? [`📎 tmux-reader: ${pending.map(summarize).join(", ")} → attached to your next prompt (/tmux-reader clear to drop)`]
					: undefined,
			);
		};

		const notify = (ctx: ExtensionContext, message: string, level: "info" | "warning" | "error" = "info") => {
			if (ctx.hasUI) ctx.ui.notify(message, level);
		};

		/** Take the first `count` pending captures as a custom message, or undefined when there are none. */
		const takePending = (ctx: ExtensionContext, count = pending.length) => {
			queued = undefined;
			const captures = pending.splice(0, count);
			if (captures.length === 0) return undefined;
			refreshWidget(ctx);
			return {
				customType: CUSTOM_TYPE,
				content: formatForModel(INTRO, captures),
				display: true,
				details: toDetails(captures),
			};
		};

		const runCommand = async (args: string, ctx: ExtensionContext) => {
			const cmd = parseArgs(args);
			switch (cmd.kind) {
				case "help":
					notify(ctx, USAGE);
					return;
				case "list":
					notify(ctx, formatInventory(await listAllPanes(run, ctx.signal)));
					return;
				case "status":
					notify(ctx, pending.length ? `Pending for next prompt: ${pending.map(summarize).join(", ")}` : "Nothing pending.");
					return;
				case "clear":
					pending = [];
					queued = undefined;
					refreshWidget(ctx);
					notify(ctx, "Cleared pending tmux captures.");
					return;
				case "capture": {
					const captures = await captureTargets(run, cmd.selectors, cmd.lines, {
						env,
						signal: ctx.signal,
						excludePaneIds,
					});
					const nonEmpty = captures.filter((c) => c.panes.length > 0);
					const empty = captures.filter((c) => c.panes.length === 0).map((c) => c.request);
					if (empty.length) {
						notify(ctx, `Nothing new to capture for ${empty.join(", ")} (pi's own pane or already captured).`, "warning");
					}
					if (nonEmpty.length === 0) return;
					pending.push(...nonEmpty);
					refreshWidget(ctx);
					notify(ctx, `Captured ${nonEmpty.map(summarize).join(", ")}. It will be attached to your next prompt.`);
					return;
				}
				default: {
					const unreachable: never = cmd;
					throw new Error(`unhandled command ${JSON.stringify(unreachable)}`);
				}
			}
		};

		pi.registerCommand(COMMAND, {
			description: "Read tmux sessions/windows/panes (read-only) and attach them to your next prompt",
			getArgumentCompletions: async (prefix) => completeArgs(prefix, await panesForCompletion()),
			handler: async (args, ctx) => {
				try {
					await runCommand(args, ctx);
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					notify(ctx, `tmux-reader: ${message}${error instanceof ArgsError ? `\n\n${USAGE}` : ""}`, "error");
				}
			},
		});

		// A prompt sent while idle starts a run: attach the captures to it.
		pi.on("before_agent_start", async (event, ctx) => {
			if (event.messageType !== "user") return undefined;
			const message = takePending(ctx);
			return message ? { message } : undefined;
		});

		// A prompt sent while the agent is busy is queued instead.
		pi.on("input", async (event) => {
			if (event.streamingBehavior && pending.length > 0) {
				queued = { mode: queued?.mode === "steer" ? "steer" : event.streamingBehavior, count: pending.length };
			}
			return { action: "continue" };
		});

		// Steering prompts are delivered after the current turn; follow-ups only
		// after a turn without tool calls. Append the captures at that boundary so
		// they land in the context right before the queued prompt.
		pi.on("turn_end", async (event, ctx) => {
			if (!queued || event.outcome !== "completed") return undefined;
			if (queued.mode === "followUp" && event.toolResults.length > 0) return undefined;
			const message = takePending(ctx, queued.count);
			return message ? { entries: [...event.entries, { type: "custom_message", ...message }] } : undefined;
		});

		// Once the agent is idle, any queued prompt was delivered or dropped (an
		// aborted run puts it back in the editor); the captures then wait for the
		// next prompt that starts a run.
		pi.on("agent_settled", async () => {
			queued = undefined;
		});

		pi.on("session_shutdown", async (_event, ctx) => {
			pending = [];
			queued = undefined;
			refreshWidget(ctx);
		});
	};
}

export default createTmuxReader();
