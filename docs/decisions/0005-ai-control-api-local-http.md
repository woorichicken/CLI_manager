---
description: When changing how an external AI drives sessions (Control API), or when a local listening port looks like it contradicts decision 0001
authority: Rationale for the AI Control API's transport, access rule, and busy/idle detection
status: active
owner: maintainer
last-reviewed: 2026-12-06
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
- **Closed by default at every layer.** Off until enabled in Settings > Agents (switching it off also
  stops Autocron jobs a client made over the API — [0006](0006-control-api-reaches-every-session.md)); bound to
  `127.0.0.1`; bearer token on every request; `Host` must be `127.0.0.1`/`localhost` (DNS
  rebinding) and any foreign `Origin` is rejected (a web page cannot drive it). Since 2026-12-06 the same port also
  reaches the remote hosts this app has a live session on — see the amendment below; the server itself is unchanged.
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

## Amendment 2026-12-06 — remote hosts reach the API too

The person, after asking whether a session on the Mac mini can use the Control API: «맥북과 똑같이 전부로 하자. 일단
맥미니가 뚫릴일이 없을거 같고 확장을 생각했을때 이게 맞는득함» (make it the same as the MacBook, all of it).

- **How.** While the API is on and a remote session ([0018](0018-remote-sessions-over-ssh-and-tmux.md)) is connected,
  `RemoteApiBridge` asks the ssh master the app already keeps for that host (`RemoteTranscripts`) to add a reverse
  forward: `ssh -O forward -R 127.0.0.1:P:127.0.0.1:P`. The same port number on both ends, so the server's `Host`
  check passes unchanged. Nothing listens on the host's other interfaces; nothing new listens on this Mac.
- **Discovery on the host.** The bridge writes the host's `~/.climanager/control-api.json` (folder 0700, file 0600)
  with the same fields as this Mac's, plus `remoteFrom` (this app run). The token goes over ssh's stdin, never argv.
  A file without `remoteFrom` belongs to an app on that host and is left alone (the bridge logs it and stops).
- **Who is calling.** The remote launcher exports `CLIMANAGER_SESSION_ID` inside the host's tmux pane, so `clim` and
  any `X-Caller-Session` caller there are the session itself — relations, inbox and replies work as on this Mac.
- **Off.** Switching the API off, changing its port, losing the connection or quitting cancels the forward
  (`-O cancel`) and removes only a file carrying this run's `remoteFrom`.
- **Trust.** The token now also sits on each such host, readable by processes running as that user there. The person
  accepted that boundary for hosts they register themselves (0021); a host they do not trust should not run a remote
  session. Still unverified against a real host's ssh mux (T373 runs a fake host on this Mac); `REAL_REMOTE_HOST`
  from a machine with a key to the host is the check to run.

## Reversal

- If hooks gain an exact pane identity (the Orca pane-key design in 0001's reversal), hook events
  can replace screen parsing for busy/idle — keep the screen for question detection unless hooks
  report those too.
- The access rule was widened on 2026-09-30; see [0006](0006-control-api-reaches-every-session.md).
- Removing the 2026-12-06 amendment: delete `RemoteApiBridge` and its two hooks in `RemoteTranscripts`; the
  forwards end with the ssh masters (120 s) and the hosts keep a stale `~/.climanager/control-api.json` carrying
  `remoteFrom`, safe to delete.
- If the MCP surface grows past a handful of methods (resources, prompts, server-initiated
  requests), switch to the official SDK instead of extending the hand-rolled handler.
