# pi-tmux-reader

A [pi](https://pi.dev) extension that reads tmux sessions, windows and panes. It cannot write to tmux.

- `/tmux-reader <target>` captures tmux output and holds it for your next prompt. The command sends nothing to the model. The capture is attached when you send your next prompt.
- `tmux_read` is a tool the model can call when you ask it to look at tmux ("check what's in the `build` window").

## Install

```bash
pi install git:github.com/mimiteto/pi-tmux-reader
# or try it for one run
pi -e git:github.com/mimiteto/pi-tmux-reader
```

## `/tmux-reader`

```text
/tmux-reader <target>... [-n N|all]
/tmux-reader -s <session> [-w <window>] [-p <pane>] [-n N|all]
/tmux-reader list | status | clear | help
```

| Target                | Reads                                                    |
|-----------------------|----------------------------------------------------------|
| `session`             | every pane of every window in the session                |
| `session:window`      | every pane of one window; the window is an index or name |
| `session:window.pane` | one pane; the pane is an index or a `%id`                |
| `:window[.pane]`      | a window or pane in the session pi runs in               |
| `%id` / `@id` / `$id` | a tmux pane, window or session id                        |

| Option                    | Meaning                                                                   |
|---------------------------|---------------------------------------------------------------------------|
| `-n`, `--lines N\|all`    | lines per pane, counted from the bottom. Default **1000**. `all` reads the whole scrollback |
| `-s`, `--session NAME`    | session, given explicitly so `:` and `.` in names are not parsed          |
| `-w`, `--window NAME\|IDX` | window                                                                   |
| `-p`, `--pane IDX\|%id`    | pane; a `%id` needs no `--window`                                        |

| Subcommand | Effect                                                          |
|------------|-----------------------------------------------------------------|
| `list`     | shows sessions, windows and panes (only to you, not the model)  |
| `status`   | shows what is pending for the next prompt                       |
| `clear`    | drops the pending captures                                      |
| `help`     | shows usage                                                     |

Examples:

```text
/tmux-reader dev                       # all panes in session "dev"
/tmux-reader dev:server                # window named "server"
/tmux-reader dev:2 -n 5000             # window 2, last 5000 lines per pane
/tmux-reader dev:server.1 ops:logs     # one pane, plus a whole window
/tmux-reader "dev:build log"           # quote names that contain spaces
/tmux-reader -s dev -w v1.2            # window whose name contains a dot
/tmux-reader :1 -n all                 # window 1 of pi's own session, full scrollback
```

Completion works one level at a time, as you type:

- A session with more than one pane is suggested as `session:`. A session with a single pane is suggested as its plain name.
- After `session:`, the windows are suggested, by index and by name. A window with more than one pane is suggested as `session:window.`.
- After `session:window.`, the pane numbers are suggested.
- When only one session or split window matches what you've typed, the level below it is listed too. For example, `/tmux-reader stag` shows `staging:` and its windows.
- Subcommands, flags and `-n` values are suggested as well.

Accepting a suggestion closes the menu. Type the next character to see the next level. Typing `:` or `.` yourself keeps the menu open. A trailing `:` or `.` is still a valid target: `dev:` reads the whole session and `dev:1.` reads the whole window.

### Behaviour

- **Preload only.** The command captures the panes immediately and holds the snapshot. Nothing goes to the model and no turn starts. A widget above the editor shows what is pending.
- **Attached to the next prompt.** When you send your next prompt, the captures go with it as a separate message. Each pane is wrapped in a `<tmux_pane …>` block that carries its target, pane id, window name, current command and line counts. The transcript shows a one-line summary. Expand the message to see the full captured text.
- If the agent is still running when you send that prompt, your prompt is queued. The capture is then added at the turn boundary right before the queued prompt is delivered, so the model gets both in the same turn. Captures you take after sending the queued prompt wait for the prompt after it.
- Prompts that other extensions send for you, such as a chat bridge, count as your next prompt.
- Calling the command several times adds to the pending captures. The next prompt takes all of them, and they are sent once.
- The captures stay in memory. They are dropped on `/reload`, `/new`, `/resume` and on exit.
- If pi runs inside tmux, reading a whole session or window skips pi's own pane. Name that pane directly if you want it.
- A target with nothing new to capture (only pi's own pane, or panes already captured by an earlier target in the same command) is reported and not queued.

### How windows and panes are matched

- A number such as `dev:2` matches a window index first and falls back to a window name.
- If two windows share a name, you get an error that lists their indexes.
- `session:window.pane` first tries the whole `window.pane` part as a window name, so names like `v1.2` still work. You can also use `-s`, `-w` and `-p`.
- Captures use `tmux capture-pane -J`, so a long line that wrapped on screen counts as one line. Trailing blank lines are removed before the line count is applied. If joining wrapped lines leaves fewer lines than requested, the whole scrollback is read and the last N lines are kept.

## `tmux_read` tool

The model can call `tmux_read` with `{ target?, lines? }`. With no target, it lists sessions, windows and panes. A target reads like the command does, with the same default of 1000 lines per pane.

A tool result shown inline is capped at about 4000 lines or 200 KB in total. If a capture is larger, each pane keeps its most recent lines and the full capture is saved to a temporary file whose path is returned.

## Read-only guarantee

All tmux calls go through one guard, which accepts exactly three calls and the flags listed:

| Call              | Allowed flags                 | Used for                     |
|-------------------|-------------------------------|------------------------------|
| `list-panes`      | `-a`, `-F <format>`           | finding sessions, windows and panes |
| `capture-pane`    | `-p` (required), `-J`, `-t`, `-S` | reading pane contents     |
| `display-message` | `-p` (required), `-t`, one format | finding pi's own session  |

Everything else is refused before tmux is started, including:

- other subcommands, such as `send-keys`, `kill-*`, `new-*`, `rename-*` or `set-*`
- other flags, such as `capture-pane -b` (writes a paste buffer) or `display-message -I` (writes to a pane)
- `capture-pane` or `display-message` without `-p`, because both write without it
- any argument that ends in `;`, which tmux treats as a command separator
- any argument that contains `#(`, which makes a tmux format run a shell command

Your target text never reaches tmux. Targets are resolved against the pane list, and only pane ids such as `%3` are passed to `-t`. The command and the tool have no parameter that could send input to tmux.

## Development

```bash
npm install
npm run check        # tsc --noEmit + node --test
```

Tests use Node's built-in test runner, which strips TypeScript types. The integration tests start a separate tmux server in a temporary `TMUX_TMPDIR`, so your own sessions are not touched. They are skipped when tmux is not installed.

Layout:

| File               | Purpose                                                      |
|--------------------|--------------------------------------------------------------|
| `src/index.ts`     | extension entry: command, pending captures, prompt injection |
| `src/tmux.ts`      | read-only tmux runner and pane inventory                     |
| `src/targets.ts`   | target parsing and resolution                                |
| `src/args.ts`      | `/tmux-reader` argument parsing and usage text               |
| `src/capture.ts`   | pane capture and the text sent to the model                  |
| `src/tool.ts`      | `tmux_read` tool                                             |
| `src/render.ts`    | TUI renderer for attached captures                           |
| `src/complete.ts`  | argument completion                                          |
| `src/list.ts`      | `list` output                                                |
