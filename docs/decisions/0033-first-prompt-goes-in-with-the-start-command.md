---
description: When changing how a new session's first prompt reaches its agent, what `promptSent` and `promptPending` mean, or how the app decides an agent is ready for input
authority: Rationale for handing the first prompt to the agent at start instead of typing it into the screen
status: proposed
owner: maintainer
last-reviewed: 2026-12-23
---

# 0033. A new session's first prompt goes in with the start command

## Context

The app typed a first prompt once the screen looked ready: two seconds without output. Every new decoration breaks
that reading (Claude's snow never stops printing), and each one needed an app release. The person asked for the
agents' own way in (2026-12-23). Measured with the real CLIs, empty config folders and a local stand-in for the model:

- `claude < file` stays interactive, submits the file as the first message and still reads the keyboard (2.1.353,
  2.1.356). Its docs do not mention it for interactive use. Nothing shows in `ps`; 1.1 MB went through.
- `claude -- "$(cat file)"` works too, but the text is in `ps`, fails past 1 MB, and the one word `doctor` ran the
  subcommand even after `--`. Without `--`, `--allowedTools Read "<prompt>"` swallowed the prompt.
- `codex -- "$(cat file)"` works, with `resume` and `fork` as well (0.178.0); `codex < file` is refused. The text is in
  `ps`. With a first prompt Codex does not show its update menu (3 of 3; without one it did, 3 of 3).
- The documented `initialUserMessage` of a SessionStart hook (given with `--settings`) is ignored interactively: it
  worked with `-p` only, as the docs say, and is cut at 10,000 characters.
- The prompt waits behind a folder-trust question and goes in once it is answered (3 of 3). Resuming the conversation
  does not say it again (3 of 3).
- A line typed before the shell is ready is cut near 1 KB, so the prompt itself never goes in the typed line.

## Decision

- Main holds the prompt in memory, writes it to a 0600 file in a 0700 folder when the window types the start command,
  and adds only the file's path: `< 'file'` for Claude, `-- "$(cat 'file')"` for Codex. It is handed over once. It is never in `initialCommand`, `cliCommand` or
  `remote.command`, so a restart, a resume or a fork has nothing to repeat.
- The file goes when the agent is seen running (the shell opened it first) or the terminal ends. Nothing seen: it
  stays, because a busy Mac may still be starting the shell; the next app start removes it.
- Only for a command the app reads to its end (`decideAgentCommand`: confident, nothing stripped) and for a fork this
  app built from one. An unknown option, a pipe, a wrapper, a prompt that starts with `/` or `!` (plain words when
  given, the agent's commands when typed), another shell, a bot's wake and a remote session are typed as before.
- `promptSent: true` means the agent took it: the UserPromptSubmit hook, else Claude's registry (`promptedAt`), else
  the conversation file, else a running turn on screen. A startup question answers `promptSent: false` with
  `promptPending: true`: it goes in by itself, and the caller must not send it.
- A caller that sends it anyway is not doubled: after `promptPending`, the same words from the same caller and client
  (both absent counts as the same) are answered `submitted: true` with a note and not typed — once, until two minutes
  after the prompt went in. `clim open --template` in a new folder does exactly this.
- **Neither `promptSent` nor `promptPending` means it certainly did not go in**, because `clim` then types it. Only two ends say
  that: the agent's process is gone, or its terminal ended. Every other end after the hand-over may still turn into a
  turn and answers `promptPending: true`:

  | After the start command was typed | Answer |
  |---|---|
  | seen going in | `promptSent: true` |
  | a startup question, a login or an unknown screen | `promptPending` |
  | no agent seen for a minute (slow shell, `setup && claude`, `ps` unreadable, connection to the terminal lost) | `promptPending` |
  | agent ready for 20 s, or an empty input box after a minute | `promptPending`, `note` says it may not take it this way any more |
  | agent suspended (Ctrl-Z; it goes in after `fg`, measured) | `promptPending` |
  | agent's process gone, terminal ended | neither, `note` why |
  | never handed over (another shell, the window did not type) | typed as before |

  A slow SessionStart hook (26 s measured) keeps Claude's registry at `busy`; the prompt goes in when it ends.
- The app never types the prompt again by itself: that could make the agent do the work twice.
- Where typing remains, Claude is ready at its SessionStart hook or its registry's `idle`; both come only after its
  startup questions. The still screen is the last resort (0003). No hook is added; the installer does not change.
- `/v1/health` lists `first-prompt-in-command:<agent>` for each agent that takes it.

## Consequences

- **A Codex prompt is in `ps` for as long as that Codex runs.** Any process on this Mac can read it, so a prompt must not
  hold a secret; and `pkill -f <word>` from another session ends every Codex whose first prompt has that word — agents
  here have ended each other's work this way before. Claude's prompt is not in `ps`. Taking the `codex` line out of
  `INPUT_FORMS` puts Codex back to typing; it is a commit of its own for that.
- Claude's way in is undocumented and may go. The app then says so instead of hanging; `scripts/check-first-prompt.py`
  asks the installed CLI in 15 seconds ([`../verification/first-prompt.md`](../verification/first-prompt.md)).
- A prompt still waiting behind a question when the app quits is lost with its terminal, unless the terminal daemon
  keeps the session; then it goes in after the answer as usual.
- `clim open --command/--agent` types the prompt itself and gains nothing until the skill asks for the feature.

## Reversal

Claude refuses a redirected stdin interactively: give it as the last argument (`-- "$(cat 'file')"`). An agent gains an
option that reads its first prompt from a file: use that.
