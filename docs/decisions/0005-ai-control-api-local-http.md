---
description: When changing how an external AI drives sessions (Control API) or whether it is on by default, or when a local listening port looks like it contradicts decision 0001
authority: Rationale for the AI Control API's transport, access rule, and busy/idle detection
status: active
owner: maintainer
last-reviewed: 2026-12-05
---

# 0005. An AI drives sessions through a local HTTP API (opt-in until 2026-12-05)

## Context

The request: "open a folder, start my Claude Code template, type the task, wait" is manual work,
and `claude -p` removes the manual part only by removing the terminal — the user can no longer see
or step into what the agent does. The goal is an AI (usually another Claude Code session) that opens
sessions **inside CLI Manager**, drives them, and reads the result, while the user watches.

That needs something a local process can call. [0001](0001-hook-delivery-via-file-spool.md) chose a
file spool over HTTP for hook events, so a listening port needs a reason.

## Decision

A local HTTP server in the main process: REST under `/v1`, and MCP (Streamable HTTP, stateless,
JSON-only responses) at `/mcp` so Claude Code can use it as a tool server with one
`claude mcp add` command. Reference: [`../architecture/control-api.md`](../architecture/control-api.md).

- **Why HTTP here but not in 0001.** 0001 rejected HTTP because a hook fires in *every* agent
  session on the machine and would block on a dead server. Here the caller is an AI that explicitly
  asked to talk to the app; if the app is closed the call fails fast (connection refused), and
  nothing else on the machine is affected. MCP clients also need a transport — a spool cannot
  answer a tool call.
- **Closed at every layer but the switch.** ~~Off until enabled in Settings > Agents~~ — on by default
  for a new install since 2026-12-05 (amendment below); Settings > Agents turns it off (switching it off also
  stops Autocron jobs a client made over the API — [0006](0006-control-api-reaches-every-session.md)); bound to
  `127.0.0.1`; bearer token on every request; `Host` must be `127.0.0.1`/`localhost` (DNS
  rebinding) and any foreign `Origin` is rejected (a web page cannot drive it).
- ~~**The API reaches only sessions it opened.**~~ Superseded by
  [0006](0006-control-api-reaches-every-session.md): while the API is on it reaches every session,
  and `aiControl` is a visible mark rather than a permission.
- **Text is refused while the screen shows a question.** Enter on a selection dialog picks the
  highlighted option. Verified against Claude Code 2.1.278: a prompt typed into the folder-trust
  dialog selected "No, exit" and closed the agent. Keys are always allowed; `force: true` overrides.
- **Screen, not bytes.** A headless xterm (`TerminalMirror`) replays each API session's output so
  reads return the rendered screen. Busy = output in the last 1.5s, "esc to interrupt" on screen,
  or a hook reporting a running turn. Hooks alone are not enough: a template that starts the agent
  through a shell alias bypasses `--session-id` injection, so its hook events can only match by
  directory — and hooks are opt-in.
- **A started command is a child process.** Before the first prompt, the shell must have a child
  and the screen must then be quiet for 2s. Silence alone was measured wrong: this machine's zsh
  profile took over 2s to print a prompt, and a silence-only check typed the prompt ahead into the
  shell.
- **MCP is hand-rolled** (four methods). The official SDK would add an Express stack to the main
  bundle for them. Claude Code 2.1.278's HTTP MCP client was verified against it end to end.

## Consequences

- A listening port exists while the feature is on. It shows up in the Port Monitor if the user
  picks a port inside its filter range (the default 47821 is outside 3000–9000).
- The token sits in `config.json` (userData) and in `~/.climanager/control-api.json` (mode 600,
  removed on quit). Any process running as the user can read both — the same trust boundary as the
  user's shell history. Regenerate invalidates every client. A plugin's server (0016) is such a process: the
  app does not hand it the token, but it runs as the user and could read the discovery file. The API keeps one way in.
- Busy/idle and question detection read English UI strings of external CLIs. A vendor UI change
  can make `wait_for_idle` return early or miss a dialog; `integrations/CLAUDE.md` records the
  strings and the date they were checked.
- Each mirrored session costs one extra terminal emulator in the main process. Since 0006 that is
  every terminal while the API is on.

## Reversal

- If hooks gain an exact pane identity (the Orca pane-key design in 0001's reversal), hook events
  can replace screen parsing for busy/idle — keep the screen for question detection unless hooks
  report those too.
- The access rule was widened on 2026-09-30; see [0006](0006-control-api-reaches-every-session.md).
- If the MCP surface grows past a handful of methods (resources, prompts, server-initiated
  requests), switch to the official SDK instead of extending the hand-rolled handler.
- The default was turned around on 2026-12-05 (amendment below). Going back to off means writing nothing at
  the first start (`controlApiToSeed` returns null); installs that were already switched on keep their saved
  value either way.

## Amendment 2026-12-05 — on by default for a new install

The person, 2026-12-05, reading a Show HN draft that said «off by default»: 「내 생각에, 이건 기본으로 켜져
있어야할거 같아」 («I think this should be on by default»). The reason the app exists for many users is an
agent driving sessions; with the switch off, the first thing every new user had to do was find it.

- **A new install only.** At the first start — no `config.json` in userData before the store is created —
  main saves `controlApi: { enabled: true, port: 47821, aiFolderName: 'AI Work' }`
  (`src/main/controlApiFirstStart.ts`). It is saved as the person's own value, before any window reads the
  settings, so the welcome screen's whole-settings save keeps it. Only a packaged app: a dev build (`pnpm dev`)
  reads its own, often never-made userData and would otherwise take 47821 from the installed app. Settings › Save
  keeps the stored `controlApi` like it keeps `phone` — a window copy that predates or lacks it cannot turn it back off.
- **An existing install keeps what it had.** A saved `controlApi` (on or off) is never touched.
  `DEFAULT_CONTROL_API.enabled` stays `false`: it is what an install without a saved value reads, and every
  install from before this change has none unless the person touched Settings > Agents — flipping the
  constant would switch the API on for them on update, unannounced.
  *Measured (2026-12-05):* `settings.controlApi` is written only by `set-control-api` (the Settings > Agents
  panel and the Getting started card's «Turn on»); the store defaults and Settings › Save never create it.
  So «no key» means the person never touched it. Whether to switch those installs on as well is left to the
  person; a saved `enabled: false` cannot be told apart from «changed only the port or folder name».
- **Test mode stays off.** Every spec starts with a new userData folder; turning them on would make every app
  test listen on 47821 next to the CLI Manager the person is using. A spec opts in with
  `CLIMANAGER_TEST_FIRST_RUN_API=1` (read only in test mode) and gets port 0. `CLIMANAGER_HOME` isolation is
  unchanged.
- **No safety layer goes.** `127.0.0.1` only, a bearer token on every request (24 random bytes, discovery file
  mode 600), `Host`/`Origin` checks, text refused while a question is on screen. Only the switch moved.
- **It says so.** The Getting started card's «Connect an AI agent» step shows, while the server runs: on, this
  Mac only (127.0.0.1), every call needs the token, turned off in Settings › Agents — and the step is left
  with installing the skill. The line follows the server's real state, not the setting: a port already in use
  shows «Turn on» again.

The server starts before the welcome screen's «Accept and Continue» — the first-run card that says it is on comes
after it. Accepted with the decision: the welcome screen does not ask about it, and Settings › Agents turns it off.
A userData folder that loses its `config.json` (deleted, restored from a backup without it) reads as a new install
and comes back on.

What this opens that «off» did not: any process running as the user can read the token (the trust boundary in
Consequences above) and drive every session from the first start, before the person has heard of the API.
That boundary is the same one as the person's shell; the switch no longer adds a second one by default.
