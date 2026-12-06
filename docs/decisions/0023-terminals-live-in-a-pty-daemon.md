---
description: When changing who owns a terminal's pty (the app or the terminal daemon), what the app does to terminals when it updates or quits, the daemon's socket, token or protocol number, or when tempted to move terminals into tmux, a Rust host, or a launchd job instead
authority: Rationale for running ptys in a separate Node daemon the app reattaches to, the stage-1 compatibility rule (same protocol keeps the old daemon, a new protocol starts its own), and what was measured before building it
status: proposed
owner: maintainer
last-reviewed: 2026-12-06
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
  output on `attached`. Every attach above: 0 gaps, 0 repeats in the tick sequence; T374 checks 400 ticks exactly.
- Prototype numbers (dev Electron 39.8.10): daemon start → socket answers in 73–111 ms (5 + 5 runs); idle daemon RSS
  ≈ 53 MB.

## Decision

- **A daemon owns the pty** when Settings › Terminal «Keep Sessions Across Restarts» is on (default off,
  `settings.keepSessionsAcrossRestarts`). It is `out/main/ptyDaemon.js` (`src/main/ptyDaemon/ptyDaemonEntry.ts`,
  a second electron-vite main entry) run as **the app's own executable** with `ELECTRON_RUN_AS_NODE=1`, detached
  into its own session. No new binary, no new signing step.
- **The app talks to it over a Unix socket**: `<userData>/pty-daemon/` (0700) holds `v<protocol>.sock` (0600),
  `token` (0600, 32 random bytes, written by the app before the first launch), `daemon.pid`, `daemon.log`. The first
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
  - `install-update`: `killAll({ keepDaemonPtys: true })` — the daemon's ptys are let go, not ended; ptys in the app
    end as before. The new version takes them over.
  - The app crashing or being killed: the daemon's ptys keep running (T374).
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
  `index.ts` (wiring, `install-update`). Test T374.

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
  review (R5) a daemon binds a private path and publishes it with a hard link, and removes an endpoint only when a
  probe proves it dead and the inode is unchanged; a tiny window between that check and the unlink remains. T379 R5 did
  not reproduce the race on the old code either. Two **apps** on one userData both take the same pty; resize and
  Cmd+K are not passed to the other (R7, `docs/found-defects.md`).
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
  daemon to 1.3 GB (T379 R6); the 2026-12-06 fix (4 MB per client, stalled client closed) ended every session of a
  slow app. T381 (10 s `yes` flood beside 41 idle shells, 2026-12-06 build): daemon 115–145 MB, a quiet session echoes
  in 0.26–0.55 s. 42 idle shells: daemon 71 MB, ~0 % CPU.
- **Incarnations** (protocol 2, Orca `incarnationId`): a spawn carries a `gen` the client picks; every output, exit and
  saved names it, as do input, resize, clear and kill from the client. A late message about a pty that ended or was
  killed never reaches the pty that took its id next, and a late kill never ends it. A spawn whose connection dropped
  is taken over from the daemon (the app asks for the id again), not started a second time in the app.
- **Claude's fullscreen renderer.** Claude Code 2.1.337 may run on the alternate screen (`tui: fullscreen`, a trial it
  turns on by itself): there is no terminal scrollback to keep, with or without the daemon. With `tui: default` the
  real-claude run (T380: 200 lines, app SIGKILLed mid-answer, relaunch at another size) lost and broke nothing.
- **The quit dialog** still offers only «Keep Running in Background» / «Terminate All & Quit». Whether to add «Quit,
  keep sessions» is a person's decision.

## Reversal

- If the daemon causes lost or garbled output that the in-app pty did not, turn the Preview switch off (new ptys go
  back into the app at once) and remove it; nothing else depends on the daemon.
- If E2 fails on a real update (the daemon dies with its bundle, or `_dyld_start` hangs recur), keep the protocol and
  client, but launch the daemon from a copied, signed helper under Application Support (and likely launchd), as Orca
  does — the app side does not change.
- If Node's memory or GC pauses show up in a daemon holding many busy terminals, the protocol is the seam for a Rust
  host (Orca's path); stage 2's handover is what lets one replace the other without ending sessions.
