/**
 * Read-only tmux access.
 *
 * Every tmux invocation goes through {@link assertReadOnly}, which accepts only
 * three inspection calls with an exact set of flags. Anything else (sending
 * keys, creating/killing/renaming objects, paste buffers, format shell
 * commands, command chaining) is rejected before a process is spawned.
 */
import { execFile } from "node:child_process";

/** Runs `tmux <args>` and resolves with stdout. */
export type TmuxRunner = (args: string[], signal?: AbortSignal) => Promise<string>;

/** Thrown when a tmux invocation that is not provably read-only is attempted. */
export class TmuxWriteRefusedError extends Error {
	constructor(reason: string) {
		super(`tmux-reader is read-only: ${reason}`);
		this.name = "TmuxWriteRefusedError";
	}
}

interface Grammar {
	/** Flags without a value. */
	flags: ReadonlySet<string>;
	/** Flags followed by one value. */
	valueFlags: ReadonlySet<string>;
	/** Number of positional arguments allowed after the flags. */
	positionals: number;
	/** Flags that must be present. */
	required: readonly string[];
}

/**
 * The only tmux invocations this extension may make, described flag by flag.
 * `-p` is required where its absence would make tmux write (a paste buffer for
 * capture-pane, a status-line message for display-message).
 */
const GRAMMARS: ReadonlyMap<string, Grammar> = new Map([
	["list-panes", { flags: new Set(["-a"]), valueFlags: new Set(["-F"]), positionals: 0, required: [] }],
	["capture-pane", { flags: new Set(["-p", "-J"]), valueFlags: new Set(["-t", "-S"]), positionals: 0, required: ["-p"] }],
	["display-message", { flags: new Set(["-p"]), valueFlags: new Set(["-t"]), positionals: 1, required: ["-p"] }],
]);

/**
 * Validate that an argument vector is one of the read-only calls in {@link GRAMMARS}.
 *
 * Also refused, in any argument:
 * - a trailing `;`, which tmux treats as a command separator;
 * - `#(`, which makes tmux formats run a shell command.
 */
export function assertReadOnly(args: readonly string[]): void {
	const [sub, ...rest] = args;
	const grammar = sub === undefined ? undefined : GRAMMARS.get(sub);
	if (!grammar) throw new TmuxWriteRefusedError(`subcommand "${sub ?? ""}" is not allowed`);
	for (const arg of rest) {
		if (arg.endsWith(";")) throw new TmuxWriteRefusedError("command chaining is not allowed");
		if (arg.includes("#(")) throw new TmuxWriteRefusedError("shell commands in formats are not allowed");
	}
	const seen = new Set<string>();
	let i = 0;
	for (; i < rest.length && rest[i]!.startsWith("-"); i++) {
		const flag = rest[i]!;
		if (grammar.valueFlags.has(flag)) {
			if (i + 1 >= rest.length) throw new TmuxWriteRefusedError(`${sub} ${flag} needs a value`);
			i++;
		} else if (!grammar.flags.has(flag)) {
			throw new TmuxWriteRefusedError(`${sub} ${flag} is not allowed`);
		}
		seen.add(flag);
	}
	if (rest.length - i > grammar.positionals) throw new TmuxWriteRefusedError(`too many arguments for ${sub}`);
	for (const flag of grammar.required) {
		if (!seen.has(flag)) throw new TmuxWriteRefusedError(`${sub} must be called with ${flag}`);
	}
}

/** Wrap a runner so every call is checked by {@link assertReadOnly} before it runs. */
export function guardRunner(runner: TmuxRunner): TmuxRunner {
	return async (args, signal) => {
		assertReadOnly(args);
		return await runner(args, signal);
	};
}

/** Spawn the tmux binary directly (no shell). Not exported: use {@link createTmuxRunner}. */
const execTmux: TmuxRunner = (args, signal) =>
	new Promise((resolve, reject) => {
		execFile("tmux", args, { maxBuffer: 256 * 1024 * 1024, signal, encoding: "utf8" }, (error, stdout, stderr) => {
			if (!error) {
				resolve(stdout);
			} else if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				reject(new Error("tmux is not installed or not on PATH"));
			} else {
				reject(new Error(`tmux ${args[0]} failed: ${(stderr || error.message).trim()}`));
			}
		});
	});

/** The runner used in production: the tmux binary behind the read-only guard. */
export function createTmuxRunner(): TmuxRunner {
	return guardRunner(execTmux);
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
			height: Number(f[10]),
			width: Number(f[11]),
			historySize: Number(f[12]),
		});
	}
	return panes;
}

/** Canonical "session:window.pane" label. */
export function paneLabel(p: PaneInfo): string {
	return `${p.sessionName}:${p.windowIndex}.${p.paneIndex}`;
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

function isNoServerError(error: unknown): boolean {
	const msg = error instanceof Error ? error.message : String(error);
	return /no server running|error connecting to|failed to connect to server/i.test(msg);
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
