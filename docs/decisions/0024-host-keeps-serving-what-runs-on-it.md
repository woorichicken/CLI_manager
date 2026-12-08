---
description: When changing where a session another Mac opened on this Mac runs (the host's terminal daemon instead of ssh + tmux), how a Mac reaches another Mac's daemon, what the host's own app does with those sessions, or the order a phone tries Macs in
authority: Rationale for running a remote session in the host's own terminal daemon — so both Macs' apps hold the same pty — and for letting the phone try the Macs in an order set in Settings
status: proposed
owner: maintainer
last-reviewed: 2026-12-08
---

# 0024. A remote session lives in the host's terminal daemon; the phone tries Macs in order

**Status: proposed — plan only.** Planned with the person in a talk session on 2026-12-07/08 (standup note «기획 - 메인서버»).
A first slice built on 0018's tmux (the host's app adopting `clim-*` tmux sessions) is on `feat/main-server-1208`
(commits cd5c09a–97b4926); the person replaced its direction on 12-08 — «맥미니에도 CLI manager 를 설치하고 연결 가능하게, 해서
둘다 데몬에서 관리하는게 베스트» · «평소엔 맥북이고 맥미니인데, 이 순서는 설정에서». That slice is superseded by this plan.

## Context

The note: «If I run the server on the MacBook and the MacBook goes off, the Mac mini can't be used either.»

| Session | Held by today | When the MacBook goes off |
|---|---|---|
| A MacBook terminal | the MacBook app, or its daemon (0023, Preview, off by default) | ends — the daemon survives an app restart, not power |
| A session the MacBook opened on the Mac mini | tmux on the mini (0018) | keeps running, but only the MacBook knew about it |
| A Mac mini terminal | the mini's app | keeps running |

0023 chose a daemon over tmux for local terminals (tmux puts a second terminal emulator between Claude Code and
our xterm). Remote sessions kept tmux only because «there is no other way onto another machine» (0023 Context table).
With CLI Manager on both Macs — the person's baseline — there is another way: the host's own daemon.

### Measured (2026-12-08)

- **The daemon protocol works through a plain byte pipe, unchanged.** Spike (`_batches/mainserver-1207/spike-daemon-pipe.cjs`,
  built `out/main/ptyDaemon.js`): client B reached the daemon through `sh -c "nc -U <socket>"` (what `ssh host nc -U <socket>`
  gives), spawned a shell; client A (the host app, local socket) listed it, attached, typed — both saw the output; B went
  away and A kept working. Both hellos were accepted.
- Both Macs have OpenSSH 9+ (Unix-socket forwarding since 6.7) and `/usr/bin/nc`.
- **The mini runs CLI Manager 1.6.0** — no daemon. It needs the release that carries this.

### Code review — what the daemon assumes today

| Assumption | Where | What remote use needs |
|---|---|---|
| The socket is local | `PtyDaemonClient.greet` · `askLegacyDaemon`: `net.connect(paths.socket)` | a stream factory: local socket, or an ssh child's stdin/stdout |
| The client starts the daemon | `connectOrLaunch` runs the app executable with `ELECTRON_RUN_AS_NODE` | on a host, its own bundle must start it — a bridge entry run over ssh |
| The client sends the token | `hello { token }` | the bridge reads the host's token and says hello itself; the token never leaves the host |
| `spawn` carries the client's `env` | `ptyDaemonEntry` `pty.spawn(…, env: m.env)` | a MacBook's PATH/HOME are wrong on the host: the host's login environment, as 0018's launcher gets it |
| No names in the daemon | `PtyDaemonTerminalInfo` = id · pid · size · gen | `meta { name, from }` on spawn and list (protocol 4) — replaces 0018/0024's label file |
| Any client resizes | `ptyDaemonEntry` `case 'resize'` applies whoever sends it; last wins | the opener's size wins while it is attached; the host's adopted view and phones do not resize (0009); once the opener leaves, the host's view sizes it |
| Quitting ends every pty | `shutdown` = «Kill every pty and exit» (Terminate All & Quit, tray Quit; an update with the switch off) | the host's app ends only its own sessions; a session another Mac opened stays until that Mac or a person ends it |
| Two clients on one pty are rare and known to drift | `docs/found-defects.md` (12-06, narrowed 12-08): one app's resize folds the other's screen, Cmd+K does not reach the other | the size rule above, and a `clear` the daemon tells every attached client about |
| Same protocol on both ends | socket name `v<protocol>.sock` | both Macs on one release; a mismatch says so in the session instead of falling back |
| Off by default | Settings › Terminal «Keep Sessions Across Restarts» | the host's daemon runs for remote sessions whatever that switch says (it governs this Mac's own terminals) |

## Decision (proposed)

1. **A session a Mac opens on another Mac that runs CLI Manager lives in that Mac's terminal daemon.** The opener reaches it
   with `ssh <host> <bridge>`, where the bridge is a small entry in the host's own app bundle: it starts the host's daemon if
   none answers, says hello with the host's token, and passes bytes. The opener's `PtyDaemonClient` talks the same protocol
   over that pipe. No tmux on the host for these sessions.
2. **The host's app shows them as its own.** It lists its daemon; a pty with another Mac's `meta.from` and no session in its
   store is adopted into «From other Macs» (the adopter from the first slice, reading the daemon instead of `tmux ls`). Because
   the pty's pid is the real shell on the host, Chat, status dots and the Control API work there with no ssh.
3. **The opener reconnects; nothing is killed by a dropped ssh.** Ending the session from either app kills the pty (one pty,
   two views). Ending it only closes this app's view of it is not offered — that is tmux's «detach», which the daemon does by
   disconnecting.
4. **Hosts without CLI Manager keep 0018** (ssh + tmux). Attaching to a person's own tmux session (0018 ④) stays tmux.
5. **The phone tries Macs in an order set in Settings › Phone** — default: this Mac, then the others found in Tailscale (peer
   DNS names from `tailscale status --json`). The phone page keeps the list from `/me`; when its Mac does not answer, it
   offers the next. Opening a page that is already gone needs an offline page in the service worker — that amends 0009
   (`sw.js` keeps no cache today).

## Slices

| # | Slice | Proves |
|---|---|---|
| 1 | Stream factory in `PtyDaemonClient` + bridge entry + `meta` (protocol 4); test with a fake ssh (`sh -c`) like T236 | a second client spawns, both see it, the opener leaving ends nothing |
| 2 | New session › Where: a host with CLI Manager → daemon session; reconnect; size rule | the MacBook flow, with the T237 fake host |
| 3 | Host adopter reads the daemon; Chat on the host | the mini app shows and drives it |
| 4 | Settings › Phone order + phone banner; then the offline page (0009 amendment) | the phone reaches the mini when the MacBook is off |
| 5 | Real pair: MacBook ↔ macmini-company on the new release | the whole note |

## Consequences

- Reverses 0018 for hosts with CLI Manager, and 0018 ①–② (markers through tmux, `RemoteTranscripts` finding Claude under the
  tmux pane) become the host app's own Chat — the transcript is local there.
- The daemon gains callers from other machines, always through ssh: the socket stays local (0700/0600) and the token stays
  on the host. Anyone who can ssh in as that user could already run the shell.
- Both Macs must be on the same protocol; an update on one side shows «host runs an older CLI Manager» until the other updates.
- The first slice's tmux adopter, label file and `ignore-size` attach are replaced; its measured tmux facts (two clients fight over size, `attach -f ignore-size` does not, the ignore-size view is cropped) are in commit 258782a and stay true for 0018 hosts.
- Rests on 0023, still proposed and off by default (Preview): this plan makes the host's daemon required for remote sessions, whatever that switch says for the host's own terminals.
- The spike ran on one Mac through `nc -U`, not over a real ssh to the mini, and drove the protocol by hand — it shows the transport, not two apps sharing a pty.

## Not known yet

- Whether the bridge should start the host's daemon when the host's app is not running (it can — the daemon outlives the app),
  or refuse so a host always has its app.
- How the size handover feels with a real Claude when the MacBook sleeps (no longer tmux — the daemon resizes one pty).
- Whether the phone list should come from each Mac's Settings or be shared through Remote hosts.

## Reversal

- Wrong if the person drops «CLI Manager on both Macs» — then 0018's tmux stays the only way, and the first slice's tmux adopter
  (commits cd5c09a–97b4926, kept in history) is the way back.
- Wrong if two views on one pty misbehave in a way tmux did not (input interleaving, size fights) and cannot be fenced in the daemon.
