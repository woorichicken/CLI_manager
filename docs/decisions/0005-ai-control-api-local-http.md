---
description: When changing how an external AI drives sessions (Control API), or when a local listening port looks like it contradicts decision 0001
authority: Rationale for the AI Control API's transport, access rule, and busy/idle detection
status: active
owner: maintainer
last-reviewed: 2026-12-28
---

# 0005. An AI drives sessions through an opt-in local HTTP API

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
- **Open by default, closed at every other layer** *(2026-12-15 — was «off until enabled»)*. On from the first
  launch; switch it off in Settings > Agents (that also stops Autocron jobs a client made over the API —
  [0006](0006-control-api-reaches-every-session.md)). A saved choice wins: anyone who switched it off, or
  turned it on with their own port, keeps that. Everyone who never touched the switch is now on. Bound to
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
- **Settings are reachable too** *(2026-12-16, person's rule)*. What a person can change in Settings the API can
  read and change (`GET`/`PATCH /v1/settings`), except what lets the API widen its own reach: switching itself off or
  moving its port, the phone server (0009), the agent hook install (0002). One table (`main/settingsApi.ts`) names each
  key's access and reason — [`../architecture/control-api.md`](../architecture/control-api.md#settings).
  *(2026-12-23, person's request)* Quick replies and keyboard shortcuts opened too, with a route per item beside the
  whole patch: a list that can only be sent whole loses one of two edits made at the same time. The rest of Settings ›
  Chat stayed closed, including the dictation log's switches (0012).
  *(2026-12-28, person's request)* Chat visibility and text rules have the same two ways to edit them.
  A rule keeps its id through edits. A script must send the revision it saw before editing or removing
  a rule so that it cannot silently overwrite someone's change. A preview compares literal text locally.
  Scripts call the API from outside the app. The app never runs a script to match a message.
  The remaining Chat fields stay closed.
- **MCP is hand-rolled** (four methods). The official SDK would add an Express stack to the main
  bundle for them. Claude Code 2.1.278's HTTP MCP client was verified against it end to end.

## Consequences

- A listening port exists on every launch unless the person switched the feature off. The wider surface
  is the same one 0005 always had (127.0.0.1, token, Host/Origin); only the opt-in step is gone, so
  an app that was never opened to an AI now answers a caller that holds the token file.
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

## Amendment 2026-12-17 — this API reaches the API of CLI Manager on a listed host

The person: «remote host 에 등록된건 할수 있도록 해야함» — drive another Mac's CLI Manager (fix an Autocron job on the
Mac mini) from this Mac's API. `ANY /v1/hosts/:host/api/<path>` (MCP `host_api`) passes one call on to the Control API
of CLI Manager on that host and returns its status and body. This is the opposite direction of a remote session
calling back into this Mac's API; neither needs the other.

- **Who.** Only an entry in Settings › Remote hosts that is on ([0021](0021-remote-hosts-are-a-list-in-the-app.md)).
  A destination in no entry is `404 unknown_host` and an entry that is off `409 host_disabled` — unlike
  `open_session`'s `host`, a raw destination is not a way in. Turning the entry off is the switch; there is no other.
  Refusals here run no ssh.
- **No new listening port, on either Mac.** Each call is one `ssh -W 127.0.0.1:<port> <destination>` (stdio
  forwarding; `ControlMaster=no` with the kept `ControlPath`, so it rides the connection the app already keeps when
  there is one). Node's HTTP client writes the request into ssh's stdin and reads the answer from its stdout. The host's
  server is unchanged: it sees a local connection, `Host: 127.0.0.1:<its port>`, no `Origin`, its own token.
- **The host's token stays in memory.** It is read over ssh from the host's discovery file
  (`${CLIMANAGER_HOME:-$HOME/.climanager}/control-api.json`, through `/bin/sh` and a sentinel line) and kept in main's
  memory for entries that are on — never written, logged, put in argv or returned. A `401` reads the file once more
  (a regenerated token), so does a refused port (the host app restarted on another one); no file or nothing listening is
  `409 remote_api_off`.
- **Trust is ssh's.** Whoever can ssh to the host as that user already has its shell, its discovery file and so its
  API; this adds no reach beyond what the registered entry's ssh key gives. The caller still needs this Mac's token.
- **Who called, there.** `X-Client-Name` is `<this caller's client>@<this Mac's name>`, so an Autocron job made from
  here is marked with it and stops when the host's API is switched off, like any API-made job. `X-Caller-Session` is
  not passed on: a session id from this Mac means nothing there.
- **One hop, no loops.** Only the host's REST routes (`/v1/…`) are passed on — not `/mcp`, whose `host_api` would
  pass the call on to a host in *that* Mac's list, nor `/v1/hosts/…/api`. Every passed-on call carries
  `X-Climanager-Forwarded`, set by this Mac and not by the caller, and a server that sees it refuses to pass the call on
  again (`403 forwarded_call`, route and MCP alike).
- **A caller that goes away.** One that disconnected while the token was read sends nothing; the read's ssh ends. One
  that disconnects after the call went out gets nothing back — this Mac ends ssh and drops the answer — but the host may
  already have done what it received. A timeout or a disconnect ends ssh's process group with SIGTERM and, after 2 s,
  SIGKILL (a ProxyCommand helper that ignores SIGTERM too). Turning an entry off, removing it or pointing it elsewhere
  drops its token at once; a token read still under way when the list changes is not kept.
- **Nothing in the answer sends the caller elsewhere.** A 3xx from the host is `502 remote_redirect`, and `Location`,
  `Content-Location`, `Refresh` and `Set-Cookie` never come back: a client that follows a redirect re-sends this Mac's
  token, method and body, and a relative `Location` would land on this Mac's own API.
- **Limits.** 1 MB request body (the server's own), 30 s per call (the token read included — a long `wait` on the
  host is cut there), 16 MB answer.

## Reversal

- **Default flipped on 2026-12-15** (person's decision: the author's Macs must always have it on; the
  product followed). Flip `DEFAULT_CONTROL_API.enabled` back to `false` to restore opt-in — a saved
  `enabled: true` then stays on, a saved `false` stays off, so the revert only changes people who never chose.
- If hooks gain an exact pane identity (the Orca pane-key design in 0001's reversal), hook events
  can replace screen parsing for busy/idle — keep the screen for question detection unless hooks
  report those too.
- The access rule was widened on 2026-09-30; see [0006](0006-control-api-reaches-every-session.md).
- Removing the 2026-12-17 amendment: drop the `/v1/hosts/:host/api` route, `host_api` and `RemoteControlApi`. Nothing
  is left on either Mac — no file, no port; a kept ssh connection ends on its own after 120 s.
- If the MCP surface grows past a handful of methods (resources, prompts, server-initiated
  requests), switch to the official SDK instead of extending the hand-rolled handler.
