/**
 * Read-only tmux access.
 *
 * Every tmux invocation goes through {@link assertReadOnly}, which only lets
 * through a small allowlist of subcommands that inspect state. Anything that
 * could send keys, create/kill/rename objects or touch paste buffers is
 * rejected before a process is spawned.
 */
import { execFile } from "node:child_process";

/** Runs `tmux <args>` and resolves with stdout. */
export type TmuxRunner = (args: string[], signal?: AbortSignal) => Promise<string>;

/** Subcommands this extension is allowed to run. All of them only read state. */
export const READ_ONLY_SUBCOMMANDS: ReadonlySet<string> = new Set([
	"list-sessions",
	"list-windows",
	"list-panes",
	"capture-pane",
	"display-message",
]);

/** Thrown when a non-read-only tmux invocation is attempted. */
export class TmuxWriteRefusedError extends Error {
	constructor(reason: string) {
		super(`tmux-reader is read-only: ${reason}`);
		this.name = "TmuxWriteRefusedError";
	}
}

/**
 * Validate that an argument vector is a read-only tmux call.
 *
 * - The subcommand must be in {@link READ_ONLY_SUBCOMMANDS}.
 * - `capture-pane` must print to stdout (`-p`); without it tmux writes a paste buffer.
 * - `display-message` must print to stdout (`-p`); without it tmux shows a message on a client.
 * - Command chaining (`;`) is refused so a second command cannot be smuggled in.
 */
export function assertReadOnly(args: readonly string[]): void {
	const [sub, ...rest] = args;
	if (!sub || !READ_ONLY_SUBCOMMANDS.has(sub)) {
		throw new TmuxWriteRefusedError(`subcommand "${sub ?? ""}" is not allowed`);
	}
	if (rest.some((a) => a === ";" || a === "\\;")) {
		throw new TmuxWriteRefusedError("command chaining is not allowed");
	}
	if ((sub === "capture-pane" || sub === "display-message") && !rest.includes("-p")) {
		throw new TmuxWriteRefusedError(`${sub} must be called with -p`);
	}
	if (sub === "capture-pane" && rest.includes("-b")) {
		throw new TmuxWriteRefusedError("capture-pane must not target a paste buffer");
	}
}

export interface RunnerOptions {
	/** tmux binary, defaults to "tmux". */
	binary?: string;
	/** Max stdout size in bytes. */
	maxBuffer?: number;
}

/** Create the default runner that shells out to the tmux binary (no shell involved). */
export function createTmuxRunner(options: RunnerOptions = {}): TmuxRunner {
	const binary = options.binary ?? "tmux";
	const maxBuffer = options.maxBuffer ?? 256 * 1024 * 1024;
	return async (args, signal) => {
		assertReadOnly(args);
		return await new Promise<string>((resolve, reject) => {
			execFile(binary, args, { maxBuffer, signal, encoding: "utf8" }, (error, stdout, stderr) => {
				if (error) {
					const detail = (stderr || error.message).trim();
					reject(new Error(`tmux ${args[0]} failed: ${detail}`));
					return;
				}
				resolve(stdout);
			});
		});
	};
}

/** Wrap any runner so the read-only check is enforced even for injected runners. */
export function guardRunner(runner: TmuxRunner): TmuxRunner {
	return async (args, signal) => {
		assertReadOnly(args);
		return await runner(args, signal);
	};
}

// ---------------------------------------------------------------------------
// Pane inventory
// ---------------------------------------------------------------------------

export interface PaneInfo {
	sessionName: string;
	sessionId: string;
	windowIndex: number;
	windowName: string;
	windowId: string;
	windowActive: boolean;
	paneIndex: number;
	paneId: string;
	paneActive: boolean;
	command: string;
	title: string;
	height: number;
	width: number;
	historySize: number;
}

const SEP = "\x1f";
const PANE_FIELDS = [
	"session_name",
	"session_id",
	"window_index",
	"window_name",
	"window_id",
	"window_active",
	"pane_index",
	"pane_id",
	"pane_active",
	"pane_current_command",
	"pane_title",
	"pane_height",
	"pane_width",
	"history_size",
] as const;

export const PANE_FORMAT = PANE_FIELDS.map((f) => `#{${f}}`).join(SEP);

export function parsePaneList(output: string): PaneInfo[] {
	const panes: PaneInfo[] = [];
	for (const line of output.split("\n")) {
		if (!line) continue;
		const f = line.split(SEP);
		if (f.length < PANE_FIELDS.length) continue;
		panes.push({
			sessionName: f[0]!,
			sessionId: f[1]!,
			windowIndex: Number(f[2]),
			windowName: f[3]!,
			windowId: f[4]!,
			windowActive: f[5] === "1",
			paneIndex: Number(f[6]),
			paneId: f[7]!,
			paneActive: f[8] === "1",
			command: f[9]!,
			title: f[10]!,
			height: Number(f[11]),
			width: Number(f[12]),
			historySize: Number(f[13]),
		});
	}
	return panes;
}

/** List every pane on the tmux server. Returns [] when no server is running. */
export async function listAllPanes(run: TmuxRunner, signal?: AbortSignal): Promise<PaneInfo[]> {
	try {
		return parsePaneList(await run(["list-panes", "-a", "-F", PANE_FORMAT], signal));
	} catch (error) {
		if (isNoServerError(error)) return [];
		throw error;
	}
}

export function isNoServerError(error: unknown): boolean {
	const msg = error instanceof Error ? error.message : String(error);
	return /no server running|error connecting to|failed to connect to server|ENOENT/i.test(msg);
}

/** Name of the session pi itself runs in, when pi runs inside tmux. */
export async function currentSessionName(
	run: TmuxRunner,
	env: NodeJS.ProcessEnv = process.env,
	signal?: AbortSignal,
): Promise<string | undefined> {
	if (!env.TMUX) return undefined;
	const args = ["display-message", "-p"];
	if (env.TMUX_PANE) args.push("-t", env.TMUX_PANE);
	args.push("#{session_name}");
	try {
		const name = (await run(args, signal)).trim();
		return name || undefined;
	} catch {
		return undefined;
	}
}
