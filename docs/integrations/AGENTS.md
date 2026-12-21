---
description: When adding or debugging an integration with an external AI CLI (hooks, status line, usage data)
authority: Observed behaviour of external CLIs that CLI Manager depends on and cannot control
status: active
owner: maintainer
last-reviewed: 2026-11-26
---

# External CLI Integrations

What belongs here: behaviour of **someone else's** CLI that we depend on — event names, payload
shapes, config file formats, and the limits of what each tool will tell us. These facts are what
break when a vendor ships an update, so they are worth stating once with the date they were checked.

What does not belong here: how CLI Manager reacts to those events. That lives in code, next to the
implementation (`src/main/AgentHookBridge.ts`, `AgentStatusResolver.ts`, `UsageTracker.ts`), and the
invariants live in the root [`AGENTS.md`](../../AGENTS.md).

## Current integrations

| Tool | Status signal | Usage signal | Config file we edit |
|---|---|---|---|
| Claude Code | 6 lifecycle hooks | `statusLine` stdin payload | `~/.claude/settings.json` |
| Codex | `notify` → `agent-turn-complete` only | `~/.codex/sessions/**/rollout-*.jsonl` | `~/.codex/config.toml` |
| Antigravity (`agy`) | screen only (spinner + footer) | not integrated | none — read only |
| OpenCode (`opencode`) | screen only (progress bar + `esc interrupt`) | not integrated | none — read only |
| Gemini CLI | not integrated | not integrated | — |

### Claude Code (verified 2026-08-15)

- Hook events used: `SessionStart`, `UserPromptSubmit`, `Stop`, `PermissionRequest`,
  `Notification`, `SessionEnd`.
- Payload arrives on **stdin** as JSON. Key fields: `session_id`, `cwd`, `hook_event_name`,
  `tool_name` (permission events), `transcript_path`.
- `session_id` is the reliable join key because CLI Manager injects `--session-id` itself
  (`src/main/CLISessionTracker.ts`).
- **Rate limits are exposed only through the status line**, not through hooks: the statusLine
  command receives `rate_limits.five_hour.{used_percentage,resets_at}` and `.seven_day.*` plus
  `context_window.used_percentage`. They appear only for subscription plans, and only after the
  session's first API response.
- Configuring any status line suppresses most of Claude Code's built-in footer hints. That is a
  visible side effect of enabling usage tracking and is stated in the Settings copy.

### Codex (verified 2026-08-15)

- Only one event exists: `agent-turn-complete`. There is no turn-*start* signal — see
  [`../backlog.md`](../backlog.md).
- The payload is passed as **argv[1]**, not stdin. Fields: `type`, `thread-id`, `turn-id`, `cwd`,
  `last-assistant-message`.
- `notify` is a **root key** in `config.toml`, so it must stay above the first `[table]` header.
- `thread-id` is not something CLI Manager can set, so Codex events are matched by `cwd` and tool
  name instead.
- Rate limits need no hook: they are written into the session rollout file as a `rate_limits`
  object. `primary`/`secondary` slots are **not stable across plans** — on a Pro account the weekly
  window was observed in `primary` with `secondary: null`. Identify a window by `window_minutes`
  (10080 = weekly), never by slot position.
- Rollout files are appended to when a session is resumed, so the newest limits are regularly in a
  file whose **name** is days old. Select by modification time.

### Antigravity CLI `agy` (verified 2026-11-25, v1.5.16)

- No hooks, no status line. Status comes from the screen alone: working = a braille spinner row
  plus a bottom line `esc to cancel`. Dialogs (question, permission, folder trust) end with
  `↑/↓ Navigate · enter Select · esc Skip` (or `tab Amend` / `enter Confirm`). The working footer
  contains "Esc to cancel", which an older question pattern matched — agy looked like it was
  waiting for an answer while it worked. Rules: herdr `manifests/antigravity.toml` (Apache-2.0).
- The conversation id is not printed. A running agy holds `<data dir>/presence/<id>.lock`; find it
  with `lsof`. Old lock files stay in the folder after exit, so a file alone is not evidence.
  `lsof` prints real paths (`/private/var/…`), so compare both the path and its `realpath`.
- Ledger: `<data dir>/brain/<id>/.system_generated/logs/transcript_full.jsonl`, one step per line
  (`step_index`, `type` USER_INPUT · PLANNER_RESPONSE · GENERIC · SYSTEM_MESSAGE · ERROR_MESSAGE,
  `status`, `model` like `gemini-3.8-flash-low`). A step index that goes backwards is a rewind.
  Data dir: `ANTIGRAVITY_APP_DATA_DIR` or `~/.gemini/antigravity-cli`. Resume: `agy --conversation <id>`.
- The empty input box shows a grey hint in palette colour 8 (SGR 90), not dim. Read as typed
  text, it blocked every Chat send on the real tool while the mock passed.
- `agy --conversation <id>` clears its own resume command from the scrollback.
- Re-verify with `REAL_AGY=1 REAL_AGY_CWD=<trusted folder>` (T179) whenever agy updates.

### OpenCode `opencode` (v1.18.15, 2026-11-27 and v2.4.3, 2026-12-01)

- No hooks are installed: herdr learns the session from plugins it adds to the person's OpenCode config,
  which decision 0002 rules out. Status comes from the screen: working = the row under the composer
  starting with a progress bar (`⬝■■■■■■⬝`) and ending `esc interrupt` (`esc again to interrupt` after
  one Esc; a retried request puts its reason in between). Not «esc **to** interrupt». Question panel:
  `↑↓ select  enter submit  esc dismiss`; permission: `△ Permission required` (herdr
  `manifests/opencode.toml`, Apache-2.0 — the permission screen was not recorded here).
- Stop takes **two** Esc: the first only changes the row to `esc again to interrupt`. The step ends with
  `error.name` `MessageAbortedError` in 1.x. In 2.4.3 an early stop restored the draft and set
  `session_v2.idle_outcome` to `interrupted` without keeping the prompt or printing an interruption line.
- The composer is rows behind `┃` closed by `╹▀▀▀…`; its last row is the agent · model row. An empty one
  shows `Ask anything... "…"` in 1.x and `Ask anything… "…"` in 2.x. In 2.4.3 the model row's muted
  colour can animate independently of the hint. A toast is boxed in `┃` too, but has no `╹▀` edge.
- Store: one SQLite file for every session of every project — `OPENCODE_DB` (relative to the data folder)
  or `<XDG_DATA_HOME or ~/.local/share>/opencode/opencode.db`, also on macOS. 1.x tables `session` ·
  `message` · `part`. In 2.x, `session_v2` · `session_message` (`type` and `seq`). Assistant blocks are
  inline in older rows and in `session_part` by `ordinal` in fresh 2.4.3 rows. The schemas can coexist
  with the same session IDs. Rows can change in place while a step streams.
- No file per session (lsof: only the store, its WAL and SHM). The session is named by `--session <id>` on
  the command line, else by the terminal title OpenCode sets, `OC | <session title>` (cut to 40), within the
  process's folder (`session.directory`, a realpath). The title appears with the first answer; the home
  screen and an unnamed session are titled `OpenCode`. In 2.4.3 the TUI uses a shared service by
  default. With `--standalone`, a direct child (`opencode serve --stdio --port 0`) holds the SQLite handle.
- `text` parts with `synthetic: true` are OpenCode's own (an @file's read, «Continue if you have next steps»
  after a compaction); a compaction is a user message with a `compaction` part and an assistant step with
  `summary: true`.
- Recording without touching the person's store: `XDG_DATA_HOME`/`XDG_STATE_HOME` → a temp folder, with
  `auth.json` copied in (0600, removed after). The v2 full-screen TUI accepts `--session` and
  `--standalone`. Set its model with `OPENCODE_CONFIG_CONTENT`; the v1 TUI takes `-m <model>`.
- 2.5.1 (2026-12-17): when a turn ends before any answer (a provider limit — «You've used today's free messages», turns of 281–329ms), the TUI puts the prompt back into the input about 300ms after Enter. A lost-Enter check that looks every 250ms misses the empty input and reads the returned prompt as a lost Enter — each extra Enter sent it again (QA e901c83a: one notice submitted three times). The app's check for OpenCode is `confirmOpencodeSubmitted` (T305 · T545 · T546). The returned line stays in the input, so the next notice waits with `input_busy`. 2.5.1 also rejects `-m` on the root command (`Unrecognized flag: -m in command opencode`).
- Re-verify with `REAL_OPENCODE=1 [REAL_OPENCODE_MODEL=opencode/<free model>]` (T196) whenever OpenCode updates.

### Claude Code as a driven TUI — AI Control API (verified 2026-09-22, v2.1.278)

The Control API reads Claude Code's **screen** (`src/main/TerminalMirror.ts`), so these UI strings
are load-bearing. Checked by driving a real session through the API:

- While a turn runs, the status line contains `esc to interrupt`; when idle it does not.
- A folder Claude Code has not seen shows a trust dialog **even with
  `--dangerously-skip-permissions`**: "Quick safety check … Is this a project you created or one you
  trust?", options `❯ No, exit` / `Yes, I trust this folder` (unnumbered, **No is highlighted**),
  footer `Enter to confirm · Esc to cancel`. Enter chooses No and Claude Code exits. `down`, `enter`
  trusts it.
- Replies render as `⏺ <text>`; a finished turn leaves `✻ <verb> for Ns`.
- Claude Code enables bracketed paste (`ESC[?2004h`), so a multi-line prompt sent as one paste stays
  one prompt.
- Its HTTP MCP client works against a stateless server that answers every POST with
  `application/json` and returns 405 on GET, configured by
  `claude mcp add --transport http <name> <url> --header "Authorization: Bearer …"`.
- `@xterm/headless` 6.0.0 (not a CLI, but the same kind of external fact): its `module` field names
  `lib/xterm.mjs`, which the package does not ship. Import `lib-headless/xterm-headless.js`.

### Claude Code's question screens change between versions (verified 2026-12-16, v2.1.348)

The Chat's question card reads AskUserQuestion off the screen (`src/main/promptScreen.ts`), and Claude Code redraws it
in new ways without notice. 2.1.348 (fb-1216 4611b9d2 — the card named the key hint as its question):

- tabs: `Ask  회신 방향 ✔   직접 수정   Submit` — no `←`/`→`, no tick boxes; an answered tab carries `✔` after its name,
  the current one is only inverted. One question: `Ask · 색깔` over it.
- the hint is lowercase (`↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel`); the typed answer is
  `Type something else` (↓ to it, type, Enter); a multiple choice still ticks with Enter, the hint says `space to toggle`.
- the review has no heading or question: `Header:  answer` lines under the tab bar, then `1. Submit answers · 2. Cancel`.
- the folder-trust dialog highlights `❯ No, exit` — a scratch folder must be trusted once (↓ Enter) before recording.

When a report says a card looks wrong, **record the real screen** of the installed version instead of modelling it from
the report's capture: drive `claude --model haiku` in a node-pty (`ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron`),
prompt it to call AskUserQuestion, press the menu keys one at a time, and dump the `@xterm/headless` screen at each step
into `tests/terminal/fixtures/prompts/claude-<version>-*.txt` (prompt line down; no banner or status line — they carry
the account). `scripts/mock-cli/record-claude.cjs` cannot step through a menu: it types each step as a prompt and sends
Enter twice.

### Claude Code redraws only the screen (verified 2026-10-23, v2.1.309)

Recorded with a real `claude` in a pty and replayed into `@xterm/headless` (reports f77530f2,
982d348d — "the table is cut"):

- On SIGWINCH it moves home and rewrites the **visible rows only** (`ESC[H`, then `ESC[2K` per row —
  no `ESC[2J`, no `ESC[3J`) with the last N rows of the conversation laid out for the new size.
  The rows already in the scrollback keep the old layout, so a resize leaves an old-width copy above
  the redraw and a seam where rows drop out or repeat. Every terminal shows this; the app's part is to
  not resize a pty for nothing (Terminal Rendering Invariant 2 in the root `AGENTS.md`).
- It redraws `rows - 1` rows and leaves the last one blank (after streaming a reply there can be two).
  For a **height-only** change the seam is avoidable, and the app avoids it since 2026-11-05: the
  terminal resizes as if the cursor sat on the last content row, so rows leave from the top and come
  back from the scrollback exactly as the redraw expects (`src/shared/terminalResize.ts`, renderer and
  mirror alike — Rendering Invariant 7; T86 replays these recordings, T87 runs it in the app).
  Width changes still leave the old-width copy.
- The same seam appears **without any resize**: while a reply taller than the screen streams, a
  markdown table re-measures its columns as rows arrive, and Claude Code redraws the visible part
  with the new widths. The rows that scrolled off keep the old ones (recording: first column 10 → 11
  wide halfway down the table). Nothing on our side can rewrite those rows.
- It never moves the cursor above the screen: across the recordings, 0 cursor-up moves asked for
  more rows than the cursor had above it. The seams are what it writes, not something a terminal
  clamped.

### Artifact Dock — the phone's document list (verified 2026-11-07, extension 0.7.0)

Not an AI CLI, but the same kind of outside program: a Chrome extension, a Python native host and a unix
socket at `~/Library/Application Support/ArtifactDock/dock.sock` (`ARTIFACT_DOCK_SOCKET` replaces it). The
phone server reads one line from it (`src/main/phone/phoneDock.ts`):

```jsonc
{"cmd":"list","v":1}
{"id":"…","ok":true,"protocol":1,"extVersion":"0.7.0","missingSupported":true,
 "open":[{"key":"file:/…/a.html","url":"file:///…/a.html","title":"…","sub":"~/…","at":1793000000000,"pinned":true,"missing":false,"sessionId":"…"}],
 "closed":[…]}
```

- The rows are in the side panel's order: both call `src/lib/dockList.js` in the extension. Do not sort them here.
- Never send `open` from the phone path. It reloads the tab and updates `at`, which moves the row. The two reverted
  extension releases (0.6.1, 0.6.2 — artifact-dock `e943f80`) came from reading "show it" as "move it".
- An extension older than 0.7.0 ignores `list`; its host answers `ok:false` after 8,012 ms (measured), so main cuts at 2.5 s.
- The top level of a reply must not have `cmd`: the host would take it for a command (`host:172`).
- `artifact-open` adds `sessionId` from `CLIMANAGER_SESSION_ID` (`TerminalManager` sets it in every terminal). The last open that
  carried one wins, and opening again without one keeps it.
- Real round trip through Chromium, extension and host: median 0.9–2.7 ms for 6 rows (`tests/dock-list.e2e.mjs`).

## Adding an agent CLI — where it has to be named

Found while adding `agy` (PR #195): the reader worked and the renderer still could not resume it,
because one list did not know the new name. Check each of these, and grep the new name in `src/`
before calling it done.

| Place | What it decides |
|---|---|
| `src/shared/conversation.ts` | `ChatAgent` (read) vs `ConversationAgent` (driven). Read-only first; `drivesChat()` keeps fork, `/` commands and question cards off |
| `src/main/TranscriptReader.ts` · `transcript/` | Finding and parsing the transcript, `toolOutput` for long results |
| `src/main/transcript/metadata.ts` | Model and effort chips |
| `src/main/ConversationService.ts` | `agentOf` / `drivenAgentOf`: which features apply |
| `src/main/screenLines.ts` · `TerminalMirror.ts` | Working, question and input-box rules — check them against a recorded real screen |
| `src/main/index.ts` | Saving the detected id, keeping it on start, `get-session-resume-command` |
| A session sync (`ClaudeSessionSync`, `CodexSessionLocator`, `AgySessionSync`, `OpencodeSessionSync`) | How a hand-started session gets its conversation id |
| `src/renderer/src/utils/agentSession.ts` · `resumeCommand.ts` | Whether the UI treats the session as an agent, and what it types to resume |
| `src/renderer/src/components/ChatView/` | Display name, read-only chips, hidden actions |
| `src/shared/gettingStarted.ts` `BUILTIN_AGENT_TEMPLATES` · `Sidebar/AgentLogo.tsx` | The folder "+" menu row, its install check and logo (take marks from simple-icons, else a permissively licensed set such as lobe-icons, and name the source in the file) |

Tests: a unit spec with masked real-screen fixtures, an app spec on a mock, and an opt-in spec on
the real tool. The mock is drawn from what we expected to see; only the real tool caught the
grey hint. Take the test number from `origin/main`, not from your branch (root `AGENTS.md`).

## Research notes

Background material gathered before the integration was built. Kept because it records what was
checked and when, but it is **not** authoritative — the tables above are.

- [`hooks-codex-research.md`](hooks-codex-research.md) — hook/notification systems across Claude
  Code, Gemini CLI, and Codex CLI.
- [`hooks-gemini-research.md`](hooks-gemini-research.md),
  [`hooks-gemini-research-2.md`](hooks-gemini-research-2.md) — Gemini CLI specifics, for the
  integration that has not been built yet.

## Update triggers

Update this file when a vendor changes an event name or payload shape, when a new CLI is
integrated, or when a verification date is more than a release cycle old. Re-verify by reading the
vendor's current docs **and** by observing a real payload — the two have disagreed before.
