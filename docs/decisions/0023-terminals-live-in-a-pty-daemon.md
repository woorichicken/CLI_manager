---
description: When changing who owns a terminal's pty (the app or the terminal daemon), what the app does to terminals when it updates or quits, the daemon's socket, token or protocol number, or when tempted to move terminals into tmux, a Rust host, or a launchd job instead
authority: Rationale for running ptys in a separate Node daemon the app reattaches to, the stage-1 compatibility rule (same protocol keeps the old daemon, a new protocol starts its own), and what was measured before building it
status: proposed
owner: maintainer
last-reviewed: 2027-01-01
---

# 0023. Terminals can live in a pty daemon the app reattaches to

**Status: proposed (Preview, off by default).** The person chose the direction on 2026-12-06 («자체 데몬(Node)»,
stages ① then ②, explainer `~/briefs/eli5-update-keep-sessions.html`). This record and a prototype behind
Settings › Terminal «Keep Sessions Across Restarts» (PREVIEW, 0022) were built on `feat/pty-daemon-1206`; it turns
`active` when a person accepts the prototype.

## Context

The person's goal: **updating the app (a restart) must not end the terminal sessions — shells, Claude, Codex.**

Today the outer end of every pty is held by the app's main process (`TerminalManager`, node-pty). When the app goes
away its master fds close and the kernel hangs up every shell (SIGHUP). On top of that, `install-update` calls
`terminalManager.killAll()` before `autoUpdater.quitAndInstall()` (`src/main/index.ts`). Decision
[0008](0008-terminal-history-lives-in-main.md) brings the *history* back from disk after a restart and the agents
resume their conversation, but the processes are new: a running command, a dev server, an agent mid-turn are lost.

Options weighed (explainer rounds 1–3):

| Option | Why not (now) |
|---|---|
| **tmux** as the pty owner (as remote sessions do, 0018) | Puts a second terminal emulator between the program and our xterm: its own redraws, scrollback and key handling. The rendering invariants (1, 2, 6, 7, 8 in `CLAUDE.md`) were tuned against Claude Code's raw output; under tmux the app sees tmux's repaint instead. Remote sessions accept that because there is no other way onto another machine. |
| **Rust daemon** (Orca's current `orca-terminal-host`) | Best long-term (small, no JS heap, fd handover via `SCM_RIGHTS`), but a new language, toolchain and signing path. The person chose Node first: node-pty, the headless xterm mirror, the wipe guard and the resize rule move over as they are. |
| **Update only the renderer** (OTA of the web bundle, no restart) | 19 of the last 20 releases (v1.29.0 → v1.47.0, `git diff --name-only` per tag pair, 2026-12-06) changed `src/main`, `src/preload` or `src/shared`. Only v1.35.1 was renderer-only — a renderer OTA would have spared a restart once in twenty. |
| **launchd job + a signed helper bundle copied out of the app** (Orca on macOS) | Solves things this prototype does not (see «Not known yet»), at the cost of a copied, signed bundle per version and launchd bookkeeping. Kept as the fallback if E2 had failed, and as the likely stage-3 hardening. |

### Measured before building (Mac mini, macOS 15 arm64, 2026-12-06)

Experiments in plain JS, outside the app: a real Electron GUI process (the stand-in for the app) starts a daemon from
a **copy of the installed, signed `CLI Manager.app`** (Electron 39.2.3) with `ELECTRON_RUN_AS_NODE=1`,
`spawn(..., { detached: true })`; the daemon opens two ptys (a ticking `zsh` loop trapping HUP, and an interactive
`zsh`) and keeps a headless xterm per pty.

- **E1 — does the daemon outlive the app, without SIGHUP to the shells?** Yes, both ways the app can go:
  - `app.quit()`: app gone; daemon re-parented to launchd (`ppid 1`, own session `Ss`); both shells alive, children of
    the daemon; the HUP trap file stayed empty; a new client attached, drew the history (marker typed before the quit
    present) and its input ran.
  - `SIGKILL` of the app: same result.
  - Control: killing the *daemon* hangs up both shells at once (`SHELLHUP`, `HUP` written) — the pty owner's death is
    what ends a session, so moving the owner out of the app is the whole fix.
- **E2 — does it survive the bundle being swapped (as ShipIt does), and can a new app reconnect?** Yes. Running
  daemon from `…/Applications/CLI Manager.app`; the bundle renamed to a `ShipIt_parked/` folder, a second copy renamed
  into its place, the parked one `rm -rf`'d (2.9 s for all three). 15 s later the daemon was alive (`codesign --display
  +pid` → «No such file or directory»: its image is unlinked), no HUP, and **the new bundle's executable** (run as Node)
  connected, attached (history ticks 1–99 then live 100–107), typed into the shell, and asked the old daemon for a
  *new* pty, which started (node-pty's `spawn-helper` path now resolves into the new bundle).
  - In the window while no bundle is at the path, attach/input still work and reads from `app.asar` still succeed
    (Electron keeps the archive open), but a **new** pty fails (`posix_spawnp failed` — `spawn-helper` is missing).
    The app is not running during that window, so nothing asks.
  - node-pty must be required **through `app.asar`** (as the app does): it rewrites its helper path
    `app.asar → app.asar.unpacked`; loaded from `app.asar.unpacked` directly the path doubles and every spawn fails.
  - Not a real Squirrel/ShipIt run, and old and new were the same version.
- **E3 — can a pty held by the daemon give a new app the 0008 attach (history first → confirm → live)?** Yes. The
  daemon holds the client's output, serializes its headless xterm inside a write callback, and releases the held
  output on `attached`. Every attach above: 0 gaps, 0 repeats in the tick sequence; T409 checks 400 ticks exactly.
- Prototype numbers (dev Electron 39.8.10): daemon start → socket answers in 73–111 ms (5 + 5 runs); idle daemon RSS
  ≈ 53 MB.

## Decision

- **A daemon owns the pty** when Settings › Terminal «Keep Sessions Across Restarts» is on (default off,
  `settings.keepSessionsAcrossRestarts`). It is `out/main/ptyDaemon.js` (`src/main/ptyDaemon/ptyDaemonEntry.ts`,
  a second electron-vite main entry) run as **the app's own executable** with `ELECTRON_RUN_AS_NODE=1`, detached
  into its own session. No new binary, no new signing step.
- **The app talks to it over a Unix socket**: `<userData>/pty-daemon/` (0700) holds `v<protocol>.sock` (0600),
  `token` (0600, 32 random bytes, written by the daemon once its socket is published — eighth follow-up), `daemon.pid`
  (pid and generation), `daemon.identity`, `daemon.log`. The first
  line from a client is `hello { token, protocol }`; a wrong token or another protocol is answered and closed. A path
  longer than macOS allows (104 bytes) moves to `$TMPDIR/climanager-pty-<hash>/`. JSON lines; protocol in
  `src/main/ptyDaemon/protocol.ts`.
- **The daemon keeps what an app needs to attach later**: per pty a headless xterm with the app mirror's options
  (2000 lines, `scrollOnEraseInDisplay`, `resizeKeepingBottom` on resize — invariants 1 and 7), and **the screen-wipe
  guard** (invariant 8). The guard must stand in front of every reader; while no app is attached the daemon is the only
  reader, so the guard runs there and `TerminalManager` does not run a second one on daemon ptys. Input and resize
  reach the guard in the daemon, so its 1 s windows are timed where the pty is.
- **The app stays the place everything else reads.** `TerminalManager` wraps a daemon pty in `DaemonPty` (pid ·
  write · resize · kill · onData · onExit, like node-pty), so the mirror (0008), the Control API, the phone, Chat,
  ScrollbackStore and the status poller are unchanged. `pid` is the shell's real pid, so every PID walk
  (`ClaudeSessionSync`, `CodexSessionLocator`, `AgySessionSync`, `OpencodeSessionSync`, `agentConversations`,
  `GettingStarted`/`foregroundAgentKinds`, `foregroundProgram`, `pgrep -P`) works as before — they all walk *down*
  from the shell pid; none of them asks for the app as parent.
- **Taking over at startup.** The app asks the daemon once which ptys it holds (`list`; no daemon → nothing, and none
  is started for that). The first view that opens such an id attaches instead of spawning: daemon holds output →
  snapshot → `TerminalMirror.adopt` lays it into a fresh mirror (no «Restored from previous session» marker — the
  program never stopped) → `confirmAttached` releases the held output. The view gets `existed: true`, so the start or
  resume command is **not typed again** (invariant 6). Ptys the daemon kept are taken over even with the switch off;
  the switch only decides where *new* ptys go.
- **What ends daemon ptys and what does not.**
  - `install-update` reads the switch at the moment it calls `killAll`, even if the setting changed while saving
    history or waiting for input. With the switch on, the new version takes over the daemon's ptys. With it off,
    all ptys end as at a quit (QA-05). Ptys in the app always end.
  - The app crashing or being killed: the daemon's ptys keep running (T409).
  - ⌘Q's «Quit, Keep N Sessions Running»: let go of, as in an update («Quitting and keeping sessions» below).
  - «Terminate All & Quit», the tray's Quit, a deleted session, and the test app's quit: end them, then `shutdown`.
  - The daemon exits by itself after 10 s with no pty and no app connected.
- **Stage 1 compatibility rule — the protocol number decides** (herdr's default «keep compatible servers»). The socket
  name carries the protocol (`v1.sock`), and a daemon serves only clients of its own protocol. An update that keeps
  `PTY_DAEMON_PROTOCOL` reuses the running daemon and its sessions. An update that **bumps** it starts a new daemon on
  `v<n>.sock`; the old one keeps its sessions but no app can reach them (stage 2 closes this). A daemon also reports a
  random `generation`; a different value after a reconnect means the earlier daemon and its ptys are gone.
  **Bump the number** whenever a message changes shape or meaning, and say in the release notes that sessions open
  during that update will not come back.
- **Stage 2 (next) — handing live ptys to a new daemon** (Orca's handover): pass the master fds over `SCM_RIGHTS` with
  the mirror state, publish the new endpoint with link-then-rename, then the old daemon exits. Not in this change.

## Consequences

- With the switch on, a terminal costs a second copy of its history (the daemon's mirror) — the same 2.5–8 MB per full
  mirror as 0008 — plus ≈ 53 MB for the daemon process. Off: nothing (one `readFileSync` of a missing token at start).
- The first pty after launch waits for the daemon (~0.1 s on the dev build; a freshly copied signed bundle took ~3 s
  on its first exec here — Gatekeeper's first look). Input typed meanwhile is queued, not dropped
  (`daemonStartInput`), and the daemon is started while the window loads.
- A failed daemon launch or spawn falls back to a pty in the app — the session starts, it just does not survive.
- After an update, an adopted terminal has no «Restored from previous session» line: it never stopped. T29's
  force-quit case expects that line, so it differs by design when run with the daemon (`CLIMANAGER_TEST_PTY_DAEMON=1`).
- `docs/backlog.md` «TUI 에이전트 화면 오류» waits for this change: output now also reaches the guard through the
  daemon, so the term-loss measurements (T364, `screen-saved`) are to be retaken on this path.
- Code: `src/main/ptyDaemon/{protocol,ptyDaemonEntry,PtyDaemonClient}.ts`, `TerminalManager` (`openPty`,
  `adoptFromDaemon`, `createDaemonTerminal`, `registerPty`, `killAll(options)`), `TerminalMirror.adopt`,
  `index.ts` (wiring, `install-update`). Test T409.

## Not known yet

- **A real Squirrel.Mac update.** E2 simulated ShipIt's rename/delete on a copy; a real update between two different
  signed versions has not been run. To do on the next release candidate: turn the switch on, update, check the shells.
  2026-12-06 on two **packaged, unsigned** builds that differ only in version (`electron-builder --mac dir`): app A
  SIGKILLed, bundle parked / B moved in / parked deleted (0.45 s) — daemon and shell alive, no HUP; B's first launch
  reached the Control API in 1.5 s (no freeze), took the same shell (same pid, ticks with no gap) in 0.3 s and started
  a new pty in the old daemon. Signing and the `_dyld_start` hang below are still untested.
- **TCC «responsible process».** Shells started by the daemon may be attributed to the app (or to nothing) for
  privacy prompts (Documents, microphone, Local Network). Orca runs its host from a launchd plist partly for this. Not
  tested.
- **A launch stuck at `_dyld_start`.** In E2, after a copy whose signature seal I had broken (a file added to
  `Resources`) was launched at a path, a later clean copy at **the same path** hung at `_dyld_start` for minutes with
  no dialog on screen. Not reproduced on a fresh path. Never modify the installed bundle; if it shows up in a real
  update, the fallback is Orca's — run the daemon from a copy under Application Support.
- **Endpoint races** (two apps starting daemons at once, a dying daemon unlinking a live one's socket). Since the cross
  review (R5) a daemon binds a private path and publishes it with a hard link; since the fourth review (12-07) a dead
  leftover is replaced, once proven dead, still the same entry and dead again, with one `rename` — never
  unlink-then-link, which left the name missing 125 times in 15 rounds (T398 6a; Orca `src/main/daemon/AGENTS.md`).
  The final probe and the rename are two calls (Orca's residual risk too). A daemon never removes the shared name on
  exit, only its own private one. A connection that says no hello in 10 s is closed (T398 6c), and before hello
  a line may be 64 KiB (Orca's hello cap; 64 MiB after — T399 3). The token is written by the client that finds none,
  once and whole since the fifth review: under a private name, then linked into place (two app processes: read empty
  every round and written twice in some before — T398 5; Orca writes it once, endpoint.rs). The daemon trusts the
  socket folder it is given; only the client checks it (G9). Not fixed — the check in the daemon too needs it in a
  module both use, a person's decision. T414 R5 did not reproduce the race on the old code either. Two **apps** on one userData both take the same pty; resize and
  Cmd+K are not passed to the other (R7, `docs/found-defects.md`).
- **Exited ptys** (fourth review, 12-07): one whose exit a client heard is dropped with its mirror; one that ended
  with no client attached stays — with its last screen, for the app that comes back — at most 8, oldest dropped first
  (Orca keeps up to 1000 tombstones but only the id). 40 exited ptys of 2,500 lines: daemon RSS 199 MB and 1 listed,
  before 339 MB and 41 listed (T398 1a · 1b) — RSS only, not split into mirrors and heap, so not on its own proof that
  nothing else grows; up to 8 tombstone mirrors (2.5–8 MB each) are kept on purpose. The app that finds one is not taking over a running session (fifth review):
  its last screen becomes the restored history under the usual «Restored from previous session» line — newer than the
  disk copy, which it replaces — and the session starts a new shell with its start or resume command typed, as
  without the daemon (T399 1, T400). Since the sixth review that screen leaves out the alternate screen and the modes
  (as the disk copy and Orca's durable history: a program that ended in alt left the new shell there, with no
  scrollback) and is replayed at the size it was taken at, then fitted (invariant 6) — T401 1 · 5, T402.
- **Orphans.** A pty whose session was deleted while no app was connected stays in the daemon until the app kills it;
  the prototype does not reconcile the daemon's list with the sidebar at startup (loop terminals are not in the
  sidebar, so a naive prune would kill them).
- **Backpressure** (Orca's design since 2026-12-07 — stablyai/orca 04039cd, MIT; behaviour moved, no code copied): output
  is queued per (client, pty). One queue past 200 KiB pauses that pty until it is under 32 KiB — a flooding pty never
  pauses its quiet sibling, and an unconfirmed attach queues the same way. A pty a client has kept paused 60 s, with
  nothing taken from its queue for 10 s, goes keep-tail: the oldest queued output is dropped to a 128 KiB tail, the pty
  reads again, and the client gets a `gap` (dropped bytes; the app's terminal event log `output-gap`) before the tail.
  No client is closed and no session ends for being slow (tests shorten the 60 s with `CLIMANAGER_PTY_DAEMON_STALL_MS`,
  read in test mode only). An 8 MB mirror backlog pauses the pty. Before the cross review a stalled client grew the
  daemon to 1.3 GB (T414 R6); the 2026-12-06 fix (4 MB per client, stalled client closed) ended every session of a
  slow app. T416 (10 s `yes` flood beside 41 idle shells, 2026-12-06 build): daemon 115–145 MB, a quiet session echoes
  in 0.26–0.55 s. 42 idle shells: daemon 71 MB, ~0 % CPU.
- **Incarnations** (protocol 2; protocol 3 adds the confirmation, below — Orca `incarnationId`): a spawn carries a `gen` the client picks; every output, exit and
  saved names it, as do input, resize, clear and kill from the client. A late message about a pty that ended or was
  killed never reaches the pty that took its id next, and a late kill never ends it. A spawn whose connection dropped
  is taken over from the daemon (the app asks for the id again), not started a second time in the app. A session
  deleted before any view took it over is killed by the incarnation the startup list gave (T398 7). Since protocol 3
  (fifth review) `attached` names the incarnation it confirms and an attach drops the client's queue on any other
  incarnation of the id (Orca detaches the earlier attach): a client still holding the old one's queue after another
  app restarted the id confirmed that one, and the new one's output stayed held for good (T399 2). Protocol 2 never
  shipped; a daemon of another protocol is left alone (T397 v). `shutdown` is answered once every pty is ended and
  the quit paths wait for it (≤ 5 s — a shutdown still in the app's write buffer went with the app, T399 6b). Since
  the sixth review «ended» means exited: a pty that outlives SIGHUP for 1 s gets SIGKILL to its process group, and the
  answer waits up to 2 s more (Orca disposal + shutdown deadline; a shell ignoring HUP and TERM outlived it — T401 6).
- **A daemon that is there but silent** (sixth review; Orca routes only fresh spawns elsewhere and sends an attach to
  the owner — daemon-pty-router.ts:157): «there» is our daemon — since the seventh review not a live pid alone but the
  pid, protocol and start time `daemon.pid` records, checked against `ps` (start time ±3 s, command line holds our
  entry), and a connect that finds no socket or no listener (ENOENT · ECONNREFUSED) or no token proves it gone (Orca
  daemon-pid-identity.ts:71-100, daemon-endpoint-errors.ts:13-21). Before, a recycled pid or a daemon of an older
  protocol (whose socket is another name) held every start for 30 s (T403 1). An attach to a session it holds is
  retried every second while it runs — never a second shell (before: two 10 s timeouts, then a shell in the app and the daemon's own left
  behind — T401 3a). The startup list is asked again for as long as the daemon is silent (the 30 s cap is gone — eighth
  follow-up #2): after 1.5 s the session's terminal says «Waiting for the terminal host» with «Start a new shell», which
  starts that session alone in the app and gives the host's shell for it up: it is ended once the host answers — in
  this run, or by the next launch (`abandoned`, 0600 in the daemon folder) — never one started for the session since,
  as it is ended by its incarnation (QA-09, qa X17: left running, it ran on out of reach, and the next launch went back
  to it and lost what was done in the new shell; T404 QA-09, T405 2). New terminals: after a failed start or a spawn that timed out, they start in
  the app for 30 s without asking (T399 6a). The same holds for the reattach after a gap or a dropped connection
  (seventh review): a timeout there asks again while our daemon runs; before, one timeout ended the pty as «the program
  ended» (exit -1) while the shell ran on and took keys (T403 2). A daemon that stays alive and never answers leaves
  its sessions waiting (`docs/found-defects.md`).
- **Sizes across a dropped connection**: after a reattach `getSize` is the daemon's size (T399 4) — unless a view
  resized while the connection was down: that size was dropped and is sent once the pty is attached again (T401 2;
  Orca reports the applied size for the renderer instead). A kill or a Cmd+K asked while the connection is down is kept
  too (seventh review): the kill — fenced by its incarnation — goes on the next connection, which is made for it when
  no other pty would reconnect, and a recovery does not attach to a killed pty; the clear goes before the next attach so
  the copy that comes back is clear. Before, the deleted session's shell lived on in the daemon for good and a cleared
  history came back (T403 3 · 3c; Orca fenced termination). Keys typed while the connection is down are refused and the
  terminal says so once (eighth follow-up #10).
  An empty token file is replaced in one rename (T401 4). A
  takeover marks the history for the next disk save (T400).
- **Reattach — how this keeps 0008** (fourth review): main's mirror stays the one history views, the Control API and
  the phone read. When it can no longer be that — a keep-tail `gap` dropped output, or the connection dropped while
  the daemon ran on — the app attaches to the same pty again and main's mirror takes the daemon's snapshot whole
  (`TerminalMirror.adopt`), then the daemon sends what followed. Up to 5 tries reach the same daemon (same
  `generation`); nothing listening (ENOENT / ECONNREFUSED) or another generation is host loss — only then the
  «Terminal host stopped» line (Orca: daemon-endpoint-errors.ts, daemon-pty-daemon-recovery.ts). Since the eighth
  follow-up an open view is drawn again from the refilled mirror (#5) and a dead daemon is started again (#7). T398
  2 · 4 · 4g.
- **Snapshot fidelity** (fourth review #3 — closed in the eighth follow-up): one serializer for the daemon and main's
  mirror, `src/shared/terminalSnapshot.ts` (below). T398 3a · 3b pass.
- **Attach size** (fourth review #3 aside): an attach that is answered while a resize waits for the mirror takes its
  snapshot one turn later, so the size it answers is the pty's (T398 3s).
- **Claude's fullscreen renderer.** Claude Code 2.1.337 may run on the alternate screen (`tui: fullscreen`, a trial it
  turns on by itself): there is no terminal scrollback to keep, with or without the daemon. With `tui: default` the
  real-claude run (T415: 200 lines, app SIGKILLed mid-answer, relaunch at another size) lost and broke nothing.
- **The quit dialog** — decided 2026-12-26, «Quitting and keeping sessions» below.

## Quitting and keeping sessions (2026-12-27)

The person, 2026-12-26: ⌘Q gets «Quit, Keep N Sessions Running». Asked for first in PR #336 (2026-12-08); rebuilt on the
quit paths of 1.64.0. The dialog is `src/main/quitDialog.ts`, the order of a quit is `quitPhase` in `src/main/index.ts`.

| Button | What it does |
| --- | --- |
| **Keep Running in Background** (default, Enter) | As before: the window hides, everything runs on. |
| Quit, Keep N Sessions Running | Histories are saved, the app's own shells end, the host's are let go of. The next start takes them over. |
| Terminate All & Quit | As before: every shell and the host end. |

- **The background one stays the default** (the person, 2026-12-08): the other also stops phone access, Autocron and the
  AI Control API, which the dialog says in one line.
- **N is what the host says it runs**, asked when ⌘Q is pressed: a session no view took over yet counts, one that ended
  does not, another Mac's never does. Shells in the app itself (opened before the switch went on, or «Start a new shell»)
  end at any quit and are named on a line of their own. Nothing in the host, or the switch off: the dialog before, word
  for word.
- **A host that is there and does not answer within a second**: no number, and the dialog says that what runs in it is not
  known and that Terminate All & Quit may not end it — also when the app knows of nothing in it.
- **A quit that keeps sessions ends none of the host's shells, and neither does the start after it.** Whether anybody used
  a shell cannot be told from its processes: a first version opened idle ones anew at the next start, and a line another
  Mac had written into one went with it (review, 2026-12-27).
- **One count, right before the host is let go of** (`notInYet` in `src/main/index.ts`): messages on their way, first
  prompts, words that wait to go in, a phone's line whose Enter comes a moment later, start commands, the connection to
  the host, and what a host — this Mac's or another's — has not read yet (a long paste into one that does not answer is in
  the app's memory only). While any is left the quit looks again; at zero the host is let go of in the same breath, so nothing begins in between, and what comes later finds no terminal.
  No entrance knows of a quit — closing each of them was tried, and every review found one more. **A new way to type into
  a terminal that is neither written at once nor in `inTypingLane` or the Chat's lane has to be added to that count.**
- **A start command is waited for until the app typed it or nothing is left to type it** (its window closed or loaded anew):
  keys typed into that shell before it say nothing about it.
- **What is promised is this Mac's sessions.** A shell in another Mac's terminal host stays there however this app goes, and
  its start command is not waited for. Of words sent there only those still in this app are counted: what ssh took is not known.
- **Fifteen seconds from the choice, whatever else goes on.** Then the app does not quit and says what is left in which
  session. Messages that wait in Chat live in the app's memory only: the dialog says how many are lost, and is drawn again
  when there are more of them by then.
- **An End** pressed while the app waits is carried out at once, without Undo.
- **⌘Q again** while the dialog is up or the histories are saved changes nothing. Before, a second ⌘Q let the app go before
  the shells were ended, so with the switch on «Terminate All & Quit» left them all running.
- **Install** skips the dialog and takes precedence over an answer to a dialog already open. When the daemon keeps
  sessions, `keepAfterInput` uses the same count and disconnects in the same turn as the last check. It also waits
  for the first prompt's initial outcome even after the agent has the file, so the app can record whom to tell when
  the work finishes. It does not wait for a later `landed` check after the opening request returns.
  The 15 seconds start at Install if the switch is on then. Turning it off ends the wait at the next check.
  A timeout or a failed check lets installation proceed without a dialog, using the current switch setting.
  Starts are not stopped for an install (`startsNoMore`): with that, the installer closing the windows would read as a
  quit, and the app would go before it has installed. Install pressed again while one waits does nothing. `before-quit`
  lets a quit or shutdown through meanwhile. If a regular quit was already waiting when Install was pressed, it still
  tells the person that nothing was installed if that quit is called off.
- **With no terminal, nothing to undo and no host** the quit is not held back even for a moment: a log out or shutdown of
  the Mac asks in the same way.
- **The tray's Quit** still ends everything without asking, so the rolling-back steps below hold.
- Test mode quits without asking; `CLIMANAGER_TEST_QUIT_DIALOG=1` brings the dialog back (T1588, T1589).

## A host whose login has ended (2027-01-01)

When the Mac logs the user out, or its window server dies, the app goes and the terminal host stays — bound to a login that
is over. Logged in again, the new app takes it over as always, and nothing in it can look up a name, use ssh or open the
keychain, new shells included. Only ending the host helps. `src/main/terminalHostLogin.ts` notices it and says so.

- **The signal is `id -un`, run as a child of the host and of the app.** A bare uid in the host while the app gets the name,
  twice three seconds apart, is an ended login. Measured with a process whose bootstrap port was made dead
  (`tests/terminal/fixtures/ended-login.py`), which fails as the real case did:

  | Asked | In the ended login | Why not |
  | --- | --- | --- |
  | `os.userInfo()` in the host itself | **still the name**, when it was ever asked before | the process keeps the connection it made then |
  | An address lookup | sometimes works | and fails as well for want of a network |
  | `id -un` in a child | the bare uid, each time; 0 wrong in 200 healthy runs | chosen |

- **Asked whenever the app connects to a host**, which is when it can have changed: a login never ends under a running app.
  It goes through an ordinary `spawn`, so a host from before this release — the one that outlived the update — is asked too.
- **Anything else says nothing**: no answer, another answer, an app that gets no name either.
- **Asking harms no session**: the question is in no list of sessions, is not attached to again after a dropped
  connection, and one that gets no answer does not send new sessions into the app, as a spawn that timed out does.
- **Said in** a band in the main window, the phone's list, `terminalHostLogin` in `GET /v1/health`, and a line in this
  Mac's Inbox, which also brings back a band that was hidden. All of it goes when the host is let go of or replaced. The
  other Macs are not given the line: an app from before this release would offer to open a session that does not exist.
- **«End all and reopen…»** first says how many sessions end, the app's own shells included, how many of them work, and of
  how many that cannot be told (no screen is read here). A host that does not list them: no number. It ends other Macs'
  sessions here too: left running they would keep the broken host.
- **Of words not sent yet only the messages that wait in Chat are counted**, as they stand when the dialog is drawn. An
  answer being written in Work, and what comes in after the button, are lost unsaid. «Terminate All & Quit» counts the
  same way; only a quit that keeps the sessions asks again when more messages wait by then.
- **Then the host is asked once more**, before anything is touched, and nothing ends unless it says again that its login
  has ended. The app says that nothing was ended; no answer leaves the band and the line where they are, to try again.
- **Then the histories are saved and the host is ended at once**: what is printed after the save is in no history, so
  nothing is waited for between the two. The app's own shells go last, once the host is gone: what they print in those
  seconds is lost. Only what is already known is looked at: a host the app came to
  meanwhile is not known to be of an ended login, and is left alone.
- **Another Mac's session that waits for Undo here is counted**: this Mac only lets go of it, so it runs until the host ends.
- **The app opens again only after the host's process is gone.** One that stays is said, and the app stays open: started
  again it would be back in it.
- **An update that is ready** opens the app instead (`quitAndInstall`). Read in electron-updater and not run on an installed
  app: with `autoInstallOnAppQuit` Squirrel waits for the app to go, and `app.relaunch()` would open the old one under it.
- Only on the Mac: the phone says where to press.

T2230.

## Eighth follow-up — the open decisions made (2026-12-07)

The person: «코드적인 부분은 너가 결정하고, 나머지는 … 이번에 작업이 되어야 함». Each below: a failing test first, then
the fix; T404 (unit) · T405 (app). Orca 04039cd (MIT) is the reference unless said otherwise.

- **One snapshot serializer** (`src/shared/terminalSnapshot.ts`, shared by `TerminalMirror` and the daemon): the
  addon's output plus what it leaves out — the scroll region, origin mode, the saved cursor (DECSC) and an absolute
  cursor, a wrap-pending cursor by printing the edge cell again (Orca terminal-serialize-absolute-cursor.ts; our addon
  0.14 does not carry DECSTBM, so the margins are always restored). A disk copy or an ended pty's screen (`excludeModes`)
  gets nothing added: it becomes history above a new program. T398 3a · 3b pass; T404 1 (Orca's seven round trips on
  the shared function, main's mirror and the daemon).
- **The socket folder check is the daemon's too** (`src/main/ptyDaemon/socketFolder.ts`): a daemon started on a folder
  that is not this user's private one exits (3) without listening (T404 1b). A folder this user owns that only lost
  its privacy (no write for others — 0755) is made 0700 again; one others could write in (0775, 0777) is refused (QA-04).
- **daemon.pid is Orca's two lines** (pid, generation); `daemon.identity` (JSON: pid, protocol, start time, 0600,
  written whole) is what a client checks before reading a live pid as our daemon (T404 3; Orca daemon-pid-identity.ts).
- **The daemon makes its token** (Orca daemon-server.ts:108, daemon-endpoint-lifecycle.ts:77,93,
  daemon-client-token.ts): new per daemon, written 0600 once its socket is published, written again if deleted, removed
  when it ends if still its own. The app only reads it and probes with '' when there is none — no socket is no daemon;
  a refused token is a daemon whose token is on the way, retried, not a second launch (T404 4).
- **A view after a gap**: when main's mirror is refilled from the daemon (a gap, a dropped connection), main tells the
  open views to attach again (`terminal-redraw-<id>`): the view drops what arrives meanwhile, asks `terminal-create`
  (existed: true), resets, lays the snapshot down and confirms — snapshot → attached → live, invariant 6. Main's mirror
  stays the one history (0008); the daemon only refills it (T405 5). The phone's terminal view is not redrawn yet
  (backlog).
- **Tombstone time**: an ended pty records `exitedAt` (optional — no protocol bump, daemons before it omit it); the
  restored history is marked «ended <time>» instead of the time it was taken over (T404 9;
  `src/main/restoredHistoryMarker.ts`).
- **A socket name deleted while the daemon runs** (QA-02): the daemon watches its name every second; a missing name is
  listened under again, a name another daemon holds is Orca's «ownership lost» — it ends once its terminals end. Orca
  retires on a missing name too (daemon-endpoint-ownership.ts:212-226); we put it back, as nothing else would and the
  shells would be out of every app's reach (T404 QA-02). An app that launches within that second must not read the
  missing name as «no daemon» (qa rounds 5–8: it started a second daemon and the first retired behind it, its shells
  outside the app): when daemon.pid + daemon.identity name our running daemon of this protocol, the app sends it
  SIGUSR1 (listen again now — identity names the signal, so an older daemon is never sent one it would take as
  «terminate») and waits 3 s for the socket. Not back: it is ended as Orca ends a stale daemon (launch/daemon-stale-kill.ts
  — SIGTERM, identity again before SIGKILL, one that survives keeps its name and no second starts), its terminals'
  process groups with it, and a session started on the new host says «The terminal host was not answering and was
  restarted» (T404 «QA-02 race»). While `ps` does not answer, the daemon is neither signalled nor ended, and
  with its socket missing no second one starts: the pid may be another program's since a restart of the Mac. One told to
  end before `ps` fell silent still loses its shells. A daemon that noted its start up to a minute late reads as there: it
  is waited for, without a signal, and not ended; when it is not back within the 3 s, a new one starts beside it (T2223).
- **A dead daemon is started again** (#7 · QA-03; Orca daemon-respawn-throttle.ts, PR #40095): host loss ends each of
  its sessions with «Terminal host stopped — this shell ended. Press Enter to start a new shell here.», the daemon is
  started again at once (with the switch on), and Enter in such a session starts a shell there under its history.
  Launches are held to five a minute; the sixth says so in `daemon.log` and the session starts in the app (T404 7 ·
  T405 7).
- **The applied size** (#6; Orca getAppliedSize, headless-emulator.ts:239-242): the daemon answers each resize with the
  size it applied (`size`, added to protocol 3 without a bump — an older client ignores it, an older daemon never
  sends it, and a bump would strand every running daemon, QA-01). A different size is asked once more; one written
  into a dying connection is asked again after the reattach (T404 6). Invariants 2 and 7 unchanged: only a visible
  view resizes, and the daemon's mirror resizes with `resizeKeepingBottom`.
- **One app per user data while the switch is on** (#8): `app.requestSingleInstanceLock()` — the second launch hands
  over to the first, which comes forward. Off: as before. The lock is per user data, so test apps on their own run side
  by side (T406).
- **Keys while the connection is down** (#10; Orca PtyWriteUnavailableError, daemon-pty-session-input.ts:21-63): refused,
  not queued — typed against a screen that moved on they could land in another program — and the terminal says so once
  per disconnection; the redraw once it is back clears the line (T404 10).
- **The socket folder removed** (QA-06; Orca daemon-server-lifecycle.ts:47-52, daemon-terminal-admission.ts:83-85): the
  daemon makes it again (private, only when its parent is there) and listens again under its name with the same
  link → EEXIST → probe → rename rule as at start, so it never takes a later daemon's name. A failure there never ends
  the daemon: its terminals go on, new ones are refused, and it tries again every 10 s. Before, the listen error exited
  the daemon and hung up every shell (T404 QA-06).
- **A remote session taken over** (QA-07; Orca daemon-create-or-attach-result.ts): the daemon reads the remote
  launcher's connection markers as they pass and returns the last one with the attach (`remote`, optional — no bump);
  `RemoteSessions` starts from it, or — from a daemon without it — from whether ssh runs under the launcher, and reads
  later markers live. Before, the app took the session for «still connecting»: the Control API refused input with 409
  and drops were not shown (T407).
- **A daemon of an earlier protocol** (QA-01; Orca daemon-legacy-adapters.ts:16-54): before the first daemon of this
  protocol starts — while `token` still holds what the earlier release wrote — each `v<n>.sock` of an earlier protocol
  is asked in its own hello (hello, list and shutdown kept their shape across 1–3). None running → told to end. Some →
  left running (they cannot be taken over — stage 2), counted, and their token kept beside ours (`token.v<n>`, 0600) so
  they can be ended later from Settings (T404 QA-01). The protocol-2 daemon reads `token` again on every hello, so once
  ours rewrote it, the kept one is refused: count, end and the start check try the kept token, then the shared file
  (qa round 9: no Settings button, nothing could end it; T404 «QA-01 (qa round 9)», with the real old-p2 build). Orca
  does not take over a drained legacy daemon either; it retires it.
- **Going back to a release without the daemon** (QA-05): Settings says, while the switch is on, to quit with «Terminate
  All & Quit» or turn it off first. Off, while the host still runs terminals, «End N sessions kept running in the background» ends them and the
  host (each open one offers a new shell in the app), and an update with the switch off ends them as a quit does
  (T408).

- **An empty daemon is let go** (QA-08; Orca daemon-server.ts:256-266 — no sessions and no client is idle): with the
  switch off, the app does not keep a connection to a daemon that runs nothing for it (empty at start, or its last
  terminal here ended), so the daemon ends by itself (T404 QA-08).

### Rolling back (eighth follow-up #11)

1. Settings › Terminal: turn «Keep Sessions Across Restarts» off and Save — new terminals start in the app at once.
2. If the host still runs terminals: «End N sessions kept running in the background» (or quit: «Terminate All & Quit»
   and the tray's Quit end them; with the switch off an update does too). Each open session shows its history and starts
   a new shell on Enter, in the app.
3. Now any earlier release — with or without the daemon — finds nothing left running. Tried in T408 (switch off → end
   → no daemon, no shell, no background job, a new shell in the app).

What the feature adds, and what rolling back leaves:

| | With the switch on | After rolling back |
| --- | --- | --- |
| `settings.keepSessionsAcrossRestarts` | `true` | `false` (the key stays) |
| `<userData>/pty-daemon/` (0700): `v3.sock`, `token`, `token.v<n>`, `abandoned`, `daemon.pid`, `daemon.identity`, `daemon.log` | present | the folder and `daemon.log` stay; the socket and token go with the daemon |
| `$TMPDIR/climanager-pty-<hash>/` (only when the socket path is over 103 bytes) | present | empty folder may stay |
| A second launch on the same user data | hands over to the first | runs beside it, as before |
| Processes | one daemon (`ELECTRON_RUN_AS_NODE`) + its shells | none |
| Env (daemon only): `CLIMANAGER_PTY_DAEMON_DIR` · `_SOCKET` | set by the app for the daemon | — |
| Env (test mode only): `CLIMANAGER_TEST_PTY_DAEMON` · `CLIMANAGER_PTY_DAEMON_STALL_MS` · `_IDLE_MS` · `_HELLO_MS` | read only with `CLIMANGER_TEST_USERDATA` | — |

Independent verification and a person's approval of this follow-up are the MacBook session's (ship-bar record).

## Reversal

- If the daemon causes lost or garbled output that the in-app pty did not, turn the Preview switch off (new ptys go
  back into the app at once) and remove it; nothing else depends on the daemon.
- If E2 fails on a real update (the daemon dies with its bundle, or `_dyld_start` hangs recur), keep the protocol and
  client, but launch the daemon from a copied, signed helper under Application Support (and likely launchd), as Orca
  does — the app side does not change.
- If Node's memory or GC pauses show up in a daemon holding many busy terminals, the protocol is the seam for a Rust
  host (Orca's path); stage 2's handover is what lets one replace the other without ending sessions.
