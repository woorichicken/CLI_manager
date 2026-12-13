---
description: When changing where a session another Mac opened on this Mac runs (the host's terminal daemon instead of ssh + tmux), how a Mac reaches another Mac's daemon, what the host's own app does with those sessions, or the order a phone tries Macs in
authority: Rationale for running a remote session in the host's own terminal daemon — so both Macs' apps hold the same pty — and for letting the phone try the Macs in an order set in Settings
status: proposed
owner: maintainer
last-reviewed: 2026-12-13
---

# 0024. A remote session lives in the host's terminal daemon; the phone tries Macs in order

**Status: proposed — slices 1–3a built on `feat/main-server-1208` (2026-12-09), not released, not tried on a real pair.** Planned with the person in a talk session on 2026-12-07/08 (standup note «기획 - 메인서버»).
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
- **A process started over ssh cannot use the host's keychain:** on the mini, an ssh shell is in the `Background` session and
  `security show-keychain-info login.keychain` answers «User interaction is not allowed» — why Claude under 0018's tmux is not
  logged in without 0021's token files. A daemon the host's app starts is in the person's GUI session.

### Code review — what the daemon assumes today

| Assumption | Where | What remote use needs |
|---|---|---|
| The socket is local | `PtyDaemonClient.greet` · `askLegacyDaemon`: `net.connect(paths.socket)` | a stream factory: local socket, or an ssh child's stdin/stdout |
| The client starts the daemon | `connectOrLaunch` runs the app executable with `ELECTRON_RUN_AS_NODE` | the host's app starts its daemon; the bridge only connects (a daemon started over ssh could not reach the keychain) and says «open CLI Manager on <host>» when none answers |
| The client sends the token | `hello { token }` | the bridge reads the host's token and says hello itself; the token never leaves the host |
| `spawn` carries the client's `env` | `ptyDaemonEntry` `pty.spawn(…, env: m.env)` | a MacBook's PATH/HOME are wrong on the host: the host's login environment, as 0018's launcher gets it |
| No names in the daemon | `PtyDaemonTerminalInfo` = id · pid · size · gen | `meta { name, from }` on spawn and list (protocol 4) — replaces 0018/0024's label file |
| Any client resizes | `ptyDaemonEntry` `case 'resize'` applies whoever sends it; last wins | the opener's size wins while it is attached; the host's adopted view and phones do not resize (0009); once the opener leaves, the host's view sizes it |
| Quitting ends every pty | `shutdown` = «Kill every pty and exit» (Terminate All & Quit, tray Quit; an update with the switch off) | the host's app ends only its own sessions; a session another Mac opened stays until that Mac or a person ends it |
| Two clients on one pty are rare and known to drift | `docs/found-defects.md` (12-06, narrowed 12-08): one app's resize folds the other's screen, Cmd+K does not reach the other | the size rule above, and a `clear` the daemon tells every attached client about |
| Same protocol on both ends | socket name `v<protocol>.sock`; a daemon of the same protocol outlives an app update | the new meanings (meta, foreign ptys kept on quit, size by opener) are announced as `features` in the daemon's hello — no protocol bump; the bridge refuses a daemon without them («update CLI Manager on <host>») |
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

## Decided with the person (2026-12-09)

| Question | Answer |
|---|---|
| The phone opens the mini while the MacBook is on — the MacBook's own sessions? | **Macs bridge both ways:** every app lists its own daemon and the daemon of each Remote host that runs CLI Manager, grouped by Mac. Needs, on the MacBook side, Remote Login (sshd) and its daemon switch on — a terminal held in the app process is not visible to another Mac |
| Relations (Tree · Map · Related) across Macs | **Carried as origin, read-only:** `meta { from, openedBy { id, name } }` rides with the pty; the other Mac shows B under «MacBook › A»; relations are edited only on the Mac that holds them |
| What goes in the release before the mini updates | **Slices 1–3, marked Preview (0022)**; the phone order (4) in the next release |
| The tmux-adopter slice on the branch | **Reverted**; the «From other Macs» folder and close rules are rewritten for the daemon in slice 3 |

### What 0018's tmux launcher carried, on the daemon path

| Today (tmux launcher) | Daemon path |
|---|---|
| 0021 Claude account: the token file exported inside the tmux command | **carried (2026-12-13, the person: «a daemon session and an ssh + tmux session should not differ»)**: the spawn names `/bin/sh -c '<0021's token lines>; exec "${SHELL:-/bin/zsh}" -l'` — the host's pty reads the token, then becomes the login shell (same pid). Only the account's name crosses; the value is in no daemon message, argv or log. No account: the login shell as before (the host's own login). T469 · T470 |
| Connection markers (OSC 6973) · `remote_disconnected` 409 · retry ladder | built: the client's pipe reports connected / waiting (`RemoteSessions.noteDaemonConnection`), the same 409 refuses input while it is down, the client retries 1·2·4…30 s; Retry now does nothing for these (no launcher) |
| `RemoteTranscripts` finds Claude under the tmux pane | built: under the pty's pid on the host (the shell the daemon started), over the same ssh. Not tried with a real Claude |
| `RemoteCommands` (host skills) · phone host mark · Control API `host` | unchanged; `host` opens a daemon session when its entry says «Open new sessions in CLI Manager». The API's `remote.runsIn` says which (`cli-manager` · `tmux`) |
| Attaching to a person's own tmux (0018 ④) | stays tmux (the New session dialog still offers it for such a host) |

## Slices

| # | Slice | Proves |
|---|---|---|
| 1 ✓ | Stream factory in `PtyDaemonClient` + bridge entry + `meta` (protocol 3, announced in the hello's `features`); fake ssh (`sh -c`) | T420: a second client spawns, both see it, the opener leaving ends nothing |
| 2 ✓ | Remote hosts entry «Open new sessions in CLI Manager» → `remote.via = 'daemon'`; open, take over after a restart, reconnect, end, refuse with a line | T421: two real apps, the bridge through `sh -c` |
| 3a ✓ | «Sessions from other Macs» on the host: daemon kept up, other Macs' ptys shown (same id, «From other Macs»), closing detaches, quitting keeps them, the opener's size wins while it watches | T420 (daemon rules) · T421 (the Mini app reads and types into the MacBook's session, each side quits) |
| 3b | The other way: the Mini lists the MacBook's own sessions (MacBook needs sshd and its daemon switch) · relations shown read-only (`openedBy` is carried, not drawn) | not built — the person chose it (12-09); next |
| 4 | Settings › Phone order + phone banner; then the offline page (0009 amendment) | the phone reaches the mini when the MacBook is off |
| 5 | Real pair: MacBook ↔ macmini-company on the new release | the whole note |

### When a remote session does not start (2026-12-11)

Three places to look, so a failure on the real pair can be read later without reproducing it:

- **The session's terminal** — the refusal line names the reason: not installed · not running or «Sessions from other Macs»
  off · older version · or ssh's own last stderr line (`could not reach mini (Permission denied (publickey).)`), masked like
  the Check's.
- **The host's `pty-daemon/daemon.log`** — another Mac connecting and leaving, its spawns (`from MacBook`), what the daemon
  refused it (a session of the host's own, shutdown), and the bridge's refusals (`bridge: another Mac refused: no-daemon`).
  The bridge writes only into a folder that exists; it makes none.
- **Settings › Remote hosts › Check** — «CLI Manager»: the version on the host and what its bridge answers a probe
  (`--probe`: the same hello a session sends, then one word — `ok`, `no-daemon`, `daemon-too-old`, `refused`, `no-answer`).

No crash or error service is added; these stay on the two Macs.

### Set from the command line (2026-12-11)

Every switch this needs is in the Control API, so `clim` sets it up without Settings: the entry's `runsCliManager`
(`POST /v1/hosts`, `/v1/hosts/:host` · MCP `runs_cli_manager`), the host's «Sessions from other Macs»
(`GET|POST /v1/sessions-from-other-macs` · MCP `sessions_from_other_macs`) and the Check above. The API still edits only
the hosts it added (0021): a person's own entry is changed in Settings, or the API adds its own entry for that Mac.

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

- How the size handover feels with a real Claude when the MacBook sleeps. While the MacBook watches, the Mini's view keeps
  the MacBook's size (its own resize waits) — its xterm can differ from the pty until the MacBook leaves.
- A real ssh to the mini (the tests run the bridge through `sh -c` on one Mac), and the keychain premise for Claude there.
- The packaged path: `bridgeRemoteCommand` was checked against the installed 1.48.0 layout (`Contents/MacOS/CLI Manager`,
  `app.asar/out/main/`), but no released build carries the bridge yet.
- Whether the phone list should come from each Mac's Settings or be shared through Remote hosts.

## Reversal

- Wrong if the person drops «CLI Manager on both Macs» — then 0018's tmux stays the only way, and the first slice's tmux adopter
  (commits cd5c09a–97b4926, kept in history) is the way back.
- Wrong if two views on one pty misbehave in a way tmux did not (input interleaving, size fights) and cannot be fenced in the daemon.
