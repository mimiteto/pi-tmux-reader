/**
 * Parsing of `/tmux-reader ...` arguments.
 *
 *   /tmux-reader <target> [<target> ...] [-n|--lines N|all]
 *   /tmux-reader -s <session> [-w <window>] [-p <pane>] [-n N]
 *   /tmux-reader list | status | clear | help
 */
import { parseTarget, type Selector } from "./targets.ts";

export const DEFAULT_LINES = 1000;

export type LineCount = number | "all";

export type ParsedCommand =
	| { kind: "help" }
	| { kind: "list" }
	| { kind: "status" }
	| { kind: "clear" }
	| { kind: "capture"; selectors: Selector[]; lines: LineCount };

export class ArgsError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ArgsError";
	}
}

/** Shell-like tokenizer: whitespace separated, supports '...' and "..." quoting and backslash escapes. */
export function tokenize(input: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let inToken = false;
	let quote: '"' | "'" | undefined;
	for (let i = 0; i < input.length; i++) {
		const ch = input[i]!;
		if (quote) {
			if (ch === quote) {
				quote = undefined;
			} else if (ch === "\\" && quote === '"' && i + 1 < input.length) {
				current += input[++i];
			} else {
				current += ch;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			inToken = true;
		} else if (ch === "\\" && i + 1 < input.length) {
			current += input[++i];
			inToken = true;
		} else if (/\s/.test(ch)) {
			if (inToken) tokens.push(current);
			current = "";
			inToken = false;
		} else {
			current += ch;
			inToken = true;
		}
	}
	if (quote) throw new ArgsError(`unterminated ${quote} quote`);
	if (inToken) tokens.push(current);
	return tokens;
}

export function parseLineCount(value: string | undefined): LineCount {
	if (value === undefined || value === "") throw new ArgsError("--lines needs a value (a positive number or 'all')");
	if (value.toLowerCase() === "all") return "all";
	if (!/^\d+$/.test(value) || Number(value) <= 0) {
		throw new ArgsError(`invalid line count "${value}" (expected a positive number or 'all')`);
	}
	return Number(value);
}

const SUBCOMMANDS: Record<string, ParsedCommand["kind"]> = {
	help: "help",
	"--help": "help",
	"-h": "help",
	list: "list",
	ls: "list",
	status: "status",
	clear: "clear",
};

export function parseArgs(input: string): ParsedCommand {
	const tokens = tokenize(input);
	if (tokens.length === 0) return { kind: "help" };
	if (tokens.length === 1 && SUBCOMMANDS[tokens[0]!]) {
		return { kind: SUBCOMMANDS[tokens[0]!]! } as ParsedCommand;
	}

	let lines: LineCount = DEFAULT_LINES;
	const selectors: Selector[] = [];
	const explicit: { session?: string; window?: string; pane?: string } = {};
	let positionalOnly = false;

	const takeValue = (flag: string, inline: string | undefined, i: number): [string, number] => {
		if (inline !== undefined) return [inline, i];
		const next = tokens[i + 1];
		if (next === undefined) throw new ArgsError(`${flag} needs a value`);
		return [next, i + 1];
	};

	for (let i = 0; i < tokens.length; i++) {
		const tok = tokens[i]!;
		if (positionalOnly || !tok.startsWith("-") || tok === "-") {
			selectors.push(parseTarget(tok));
			continue;
		}
		if (tok === "--") {
			positionalOnly = true;
			continue;
		}
		let flag = tok;
		let inline: string | undefined;
		const eq = tok.indexOf("=");
		if (tok.startsWith("--") && eq !== -1) {
			flag = tok.slice(0, eq);
			inline = tok.slice(eq + 1);
		} else if (/^-[nswp].+/.test(tok)) {
			flag = tok.slice(0, 2);
			inline = tok.slice(2);
		}
		let value: string;
		switch (flag) {
			case "-n":
			case "--lines":
				[value, i] = takeValue(flag, inline, i);
				lines = parseLineCount(value);
				break;
			case "-s":
			case "--session":
				[value, i] = takeValue(flag, inline, i);
				explicit.session = value;
				break;
			case "-w":
			case "--window":
				[value, i] = takeValue(flag, inline, i);
				explicit.window = value;
				break;
			case "-p":
			case "--pane":
				[value, i] = takeValue(flag, inline, i);
				explicit.pane = value;
				break;
			case "-h":
			case "--help":
				return { kind: "help" };
			default:
				throw new ArgsError(`unknown option "${tok}"`);
		}
	}

	if (explicit.session !== undefined || explicit.window !== undefined || explicit.pane !== undefined) {
		const raw = [
			explicit.session !== undefined ? `-s ${explicit.session}` : "",
			explicit.window !== undefined ? `-w ${explicit.window}` : "",
			explicit.pane !== undefined ? `-p ${explicit.pane}` : "",
		]
			.filter(Boolean)
			.join(" ");
		if (explicit.pane !== undefined && explicit.window === undefined && !explicit.pane.startsWith("%")) {
			throw new ArgsError("--pane needs --window unless it is a %id");
		}
		selectors.push({ ...explicit, raw });
	}

	if (selectors.length === 0) throw new ArgsError("no tmux target given");
	return { kind: "capture", selectors, lines };
}

export const USAGE = `Usage: /tmux-reader <target>... [-n N|all]
       /tmux-reader -s <session> [-w <window>] [-p <pane>] [-n N|all]
       /tmux-reader list | status | clear | help

Targets:
  session               all panes of all windows in the session
  session:window        all panes of a window (window = index or name)
  session:window.pane   one pane (pane = index or %id)
  :window[.pane]        window/pane in the session pi runs in
  %id  @id  $id         tmux pane / window / session id

Options:
  -n, --lines N|all     lines per pane (default ${DEFAULT_LINES})
  -s, --session NAME    session (explicit form, no parsing of ':' or '.')
  -w, --window NAME|IDX window
  -p, --pane IDX|%id    pane

The captured text is NOT sent now: it is attached to your next prompt.
Read-only: nothing is ever typed into or changed in tmux.`;
