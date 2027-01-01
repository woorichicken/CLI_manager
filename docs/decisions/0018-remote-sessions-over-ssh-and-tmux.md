---
description: When changing how a session runs on another machine (the New session dialog's Where, `TerminalSession.remote`, the Control API's `host`), its ssh launcher, the remote tmux session, or when tempted to put a daemon on the hosts instead
authority: Rationale for running remote sessions as ssh + tmux typed into an ordinary terminal, marked with the host, instead of a CLI Manager daemon on each host
status: active
owner: maintainer
last-reviewed: 2026-12-30
---

# 0018. Remote sessions are an ordinary terminal running ssh + tmux, marked with the host

## Context

The person runs Claude Code on this MacBook, on a Mac mini and on a Linux box (spark), and wants all of them in one place:
open a terminal on another machine, run an agent there, and see it in the same lists — "not a separate section, the same
sessions, only marked" (memo 418ffce2, 2026-12-02).

Two open-source tools were read for this (see the talk session for the full comparison):

- **Paseo** (Apache-2.0): a daemon on each machine owns the agents; clients connect over a WebSocket (ssh `-W`, Tailscale or
  a relay). The sidebar merges several hosts and badges each row. Terminals started by hand only report busy/idle.
- **Orca** (MIT): the desktop installs its own daemon (`orcad`) on the host over ssh, binds it to 127.0.0.1 and tunnels to it.
  Ptys, hooks and transcripts all live on the host.

Both put a program of theirs on the host. For us that is the daemon split (`docs/backlog.md` 「데몬을 앱과 분리」): it moves
terminal history (0008) and the phone server (0009) out of main, and it has to be installed and updated on every host.

A measurement on the Mac mini (2026-12-02, no code change): a session whose command was `ssh -t macmini … tmux new -A …
claude` took the first prompt from the Control API, showed the remote screen, kept running when the app's session was
closed, and reattached with its screen when the same command ran again. The transcript stays on the host
(`~/.claude/projects/…`) and can be read over ssh.

## Decision

A remote session is an ordinary session whose terminal runs an ssh launcher. Nothing of ours is installed on the host; it
needs ssh access and, to survive a dropped connection, tmux.

- **Stored:** `TerminalSession.remote = { host, cwd?, command? }`. `initialCommand` stays unset. The launcher is rebuilt from
  this each time the terminal starts (`src/shared/remoteSession.ts`, written by `src/main/RemoteSessions.ts` to
  `$CLIMANAGER_HOME/remote/<id>.sh`, 0700), so a fix reaches sessions made before it, and the typed line is short.
- **Launcher:** `exec /bin/sh <file>` replaces the local shell. It runs `ssh -t <host> 'exec "$SHELL" -lc <script>'` in a
  loop. A failed connection waits for a retry as described below. A normal exit ends the launcher and terminal. It never
  falls back to a shell on this Mac that still carries the host's mark — input meant for the host must not run here.
- **On the host:** `cd` to the folder (a missing folder ends it, rather than starting somewhere else), then tmux on a socket
  of our own (`-L climanager -f /dev/null`, so the person's tmux and its config stay out): `new-session -A -s clim-<id8>`
  with the command followed by a login shell, as it would be locally. Options, ours only: `escape-time 0` (Esc for Stop),
  `terminal-overrides …smcup@:rmcup@` (no alternate screen, so lines reach the app's scrollback), `status off` (nothing below
  the agent's input box), and — set after `new-session`, on this session only — `mouse off` and `prefix None`, then a pane
  left in copy-mode is let go of (2026-12-04, T291). We name every option we rely on: tmux's defaults move between
  versions — 3.8 turned `mouse` on (the macmini), so a wheel over a pane that had not asked for the mouse opened copy-mode
  and the agent stopped getting keys with nothing in the app saying why; Ctrl-B `[` did the same, and Ctrl-B `d` detached,
  which ended the session. Ctrl-B is the agent's (Claude Code's «run in background»). When ssh ends, the launcher turns the
  app terminal's mouse and focus reports off: a wheel during the wait was echoed as `^[[<64;…M` and sent on the next
  connect. Without tmux it says so in one line and runs the command directly.
- **Ending:** every way a session is ended passes `onSessionForgotten` while the session is still stored (sidebar, tab,
  ⌘W, the Control API, the phone's End, a workspace removed, Autocron's sweep). There, ssh runs `tmux kill-session` for it in
  the background. A dropped connection or the app quitting stops nothing on the host — that is what tmux is for.
- **First prompt:** the Control API's `prompt` on a remote open waits for the agent's input box (or a question) on the
  screen, not for the local «child running, 2 s quiet» rule: the child is ssh from the first moment and the host can be
  silent for seconds, and an early Enter answers whatever the agent shows first (T237: `sleep 4; agent --claude-trust`).
- **Host names:** an ssh destination — letters, digits, `. _ - @`, not starting with `-` (a leading
  `-` would be an ssh option such as `-oProxyCommand`). Keys belong in `~/.ssh/config`. *Amended by
  [0021](0021-remote-hosts-are-a-list-in-the-app.md) (2026-12-03):* hosts come from Settings › Remote hosts, not
  `~/.ssh/config`, and a port is passed as ssh's URI form `ssh://user@host:port` — the only other form accepted.
- **Connection (2nd stage ①):** the launcher prints `connecting` before ssh and `waiting` after a 255, the host's
  script prints `connected` first thing — as an OSC (`6973;climanager-remote;…`) xterm does not draw, so the state
  arrives with the output and needs no second channel. Main reads it from live pty output only (`RemoteSessions`), never
  from restored scrollback. ssh gets `ServerAliveInterval=15 ServerAliveCountMax=3`: a dead network ends ssh in ~45 s
  and the launcher reconnects. `waiting` before any successful connect is `failing` — a wrong alias or a refused key
  is also 255 and must not sit as 대기. The Control API's `state` asks the same check as that refusal: `starting`, never
  `idle`, while not `connected` and until an agent whose command the host just started has drawn its input (20 s at most; 2026-12-23).
  While not `connected`, the Control API, Chat and phone typing path refuses
  text and keys (409 `remote_disconnected`): what the launcher's shell or `sleep` would read is this Mac's. A stored
  remote session with no launcher yet (its terminal's first half second, or a failed launch) counts as not connected,
  and the check is made again before every write of a send — its text, its Enter, each key, Stop's Esc, a question
  card's keys, a draft moved into the box (independent review, 2026-12-02). Keys a person presses in a terminal view —
  the Mac's or a phone's Terminal tab — are not checked: they are that person's, as in any terminal.
- **Network changes (2nd stage, after a study of mosh, Eternal Terminal, VS Code, Zed, WezTerm, Blink, Paseo and
  Orca — 2026-12-02):** no host daemon, so no roaming like mosh's; instead the ssh loop reacts faster.
  - **SSH failures (T2054).** The launcher leaves ssh diagnostics, banners and prompts in the terminal. The
    person's ssh configuration governs host keys for the launcher, Check, the tmux list and cleanup. The app
    supplies no answer to a host key prompt. A login that eventually succeeds can print earlier failures, and
    a Mac without a network can report a name lookup failure. Neither should stop a later reconnect.
    While a session is `failing` (no connection yet), main asks separately with `ssh -o BatchMode=yes <host> true`.
    The probe uses [Check](0021-remote-hosts-are-a-list-in-the-app.md)'s messages and allows 90 seconds overall
    so ssh can report the macOS TCP timeout (about 75 seconds) when a host silently drops packets. It keeps
    the person's connect timeout for slow jump hosts. Check still allows 10 seconds to connect and 25 overall.
    Approval-based keys (1Password, `ssh-add -c`, FIDO) can prompt for approval on this separate attempt too.
    Sessions share one request per destination. Main asks again 30 seconds after each answer, including an
    unknown answer, even if the launcher is still at a prompt. The last advice stays until the answer arrives.
    Success, an unrecognized failure or a timeout clears it. The last failing session to leave cancels the
    request and timer. Automatic retries continue independently. A dropped connection (`waiting`) gets no probe.
    On normal quit, main cancels all probes and their timers. After a force quit, a probe's ssh process
    may stay alive until the host or the operating system closes the connection.
    A connection, a person's Retry now or the terminal ending clears the advice and invalidates late replies.
    On reattachment, a daemon's existing markers suffice to diagnose a failed start again. Reverting removes
    the diagnostic and advice. The launcher, retry markers and saved sessions stay compatible in both directions.
  - The tries come on a ladder — 1, 2, 5, 5, 10, 10, 10, then every 30 s (Orca's) — and start again after an ssh
    that ran 20 s or more. No `ConnectTimeout` of ours: on the command line it would beat the person's own in ssh
    config (a slow bastion). The launcher's `waiting:<s>` marker carries the seconds to the next try.
  - Main asks for a retry now with a file beside the launcher (`<script>.retry`). It only ends the launcher's wait
    between tries (checked every second); whether to reconnect is ssh's exit code alone — a flag that also decided
    that raced with main's later view of the launcher (two reviews). Asked on `powerMonitor` `resume`/`unlock-screen`,
    the main window's `online` event, and the person's Retry now — only while the launcher waits between tries; during
    a try (`connecting`) it is left alone because ssh may be asking for a password or host key confirmation.
  - After a sleep longer than ssh's keepalive window (45 s), a connection that still reads as up is dead: the state
    goes to `waiting` first (nothing typed lands in the launcher), then ssh and what it started get SIGINT (one `ps`
    per wake; only the ssh whose pid the launcher wrote beside its script (`<script>.ssh`, checked to still be the
    launcher's child) — not by name, which misses a wrapper that execs ssh, and never another job the login shell left under it) and it redials at once — not after the keepalive runs out. Measured on macOS: SIGINT ends a connected
    ssh with 255 and a still-connecting one with 130, silently; SIGTERM gives 143 and `/bin/sh` prints «Terminated»
    with the whole command. The launcher reconnects on 255 and 130. Once per session in 5 s; no marker within 3 s
    (the ssh did not end) puts the state back to up. The Chat sync's ssh masters are closed too (`ssh -O exit`). A
    shorter sleep leaves a live connection alone (Orca, Paseo do the same). A person's own `ControlMaster` for the
    host is not ours to close: the next ssh may reuse a dead master until ssh's keepalive ends it (backlog).
  - The host's script says `fresh` before `connected` when this session's tmux session was not running there. After
    a connection held in this run, that means the host lost it (a restart): a notice says a new one started.
  - Over the terminal and the Chat, `RemoteConnectionBar` shows since when, the next try and Retry now (mosh's
    «Last contact», VS Code's countdown); its seconds tick in that component alone. The phone keeps its host tag's
    colour only — Retry now there is in the backlog.
- **Chat (2nd stage ②)** polls each connected host every 1.5 s and fetches changed OpenCode
  snapshots separately over the same connection (`ControlMaster`, socket under
  `/tmp/climanager-ssh-<uid>`). [0028](0028-remote-chat-transcripts.md)
  describes how the active tmux pane or daemon shell identifies a conversation. For Claude,
  `RemoteTranscripts` still reads the PID registry (`~/.claude/sessions/<pid>.json`, measured 2.1.334)
  and appends new bytes from `~/.claude/projects/*/<id>.jsonl` to a copy in `userData/remote-transcripts`
  (0600, removed with the session) that `TranscriptReader` reads through `pinnedFile`. The answer is framed after a
  sentinel line, because a login profile may print first. The conversation is stored as `remote.conversation`, never
  `cliSessionId` — that field switches on local-only paths (startup validation, resume, Reply in thread, Connect to agent
  conversation). In a remote Chat, Reply in thread, attachments, `@` files, this Mac's skills in `/` and the
  phone's file reads (0010) are off: each would act on this Mac or read a same-named file here.
- **First view on this Mac (2026-12-27, T1768, T1769).** The launch command may be unknown and
  the local foreground process may be ssh. Use the conversation found on the host. The template's
  Open in setting takes precedence over the app setting, which defaults to Chat. The local 10 s and
  20 s shell checks do not apply.
  - For Claude Code or Codex started on the host from this app during this run, the conversation id
    is enough to write the first message. Even a visible terminal can switch to Chat. Move the keyboard
    only if that terminal held it. Wait until the person leaves if they typed or a question is showing.
  - For other sessions, including an existing tmux session or one opened on the host, wait for a readable,
    nonempty copy, including copies already here on upgrade. This works for Claude Code, Codex, agy and
    OpenCode. Leave a visible terminal in place until the person leaves. Shells stay on Terminal.
  - Keep the selected tab and split intact. When the conversation returns, show the chosen Chat again
    with its draft. Restore focus to its message box only if it had focus and the person did not move it.
    A key, paste or composition in the terminal during the gap keeps Terminal visible until the person leaves.
    Automatic switches change only the view. A shared input line
    may contain another person's words, so only a manual switch carries a draft. A Chat send with words
    left in the terminal still stops and shows the warning.
  - Keep both `chat` and `terminal` in this Mac's `session-view-modes`, keyed by session id even across
    removal and rediscovery. Earlier builds rewrote that key with Chat entries only. Preserve Terminal
    choices in `session-terminal-view-ids` too. A missing entry from before this change gets the default
    once. Merge other windows' choices only on disk. Batch each host reply and retry an unsuccessful save.
- **Host skills in `/` (2026-12-04, T300):** `/` lists the host's own skills and command files instead — this Mac's are not
  the host's (the macmini had 256 skills to the Mac's 260, a different set). `RemoteCommands` reads them there with the
  Mac's rules (`chatCommands.ts`: `<config>/skills/<name>/SKILL.md` one level, `<config>/commands` three levels,
  regular files only, the first 16 KB, `user-invocable: false` out; the host's `CLAUDE_CONFIG_DIR`); the host sends
  each file's frontmatter and first body line, one awk for all of them. One ssh over the Chat's kept connection
  (ControlPath), when a menu first asks, kept 10 minutes (30 s after a failure); the ssh is given up after 15 s (macmini:
  0.8–1.5 s warm, 5.7 s cold — its login shell takes 4 s). The menu waits 1.5 s for it, then shows the built-ins (and the
  list read before) with «Reading skills on <host>…» while the read goes on. Host text is not trusted: names with a space
  or control character are dropped, descriptions are one printable line of 300 characters with keys and both home folders
  masked. A host that is not connected or does not answer leaves the built-ins and one line, «Host skills unavailable: …»
  (the host named as the sidebar names it, `remoteHostLabel`). While a notice line shows, the open menu asks again every
  2 s — main answers a disconnected host without an ssh — so it fills in on reconnect. The phone's `/` is the
  same list (`ConversationService.commandsFor`). Project skills (`.claude/skills` in the host folder) and plugins are not
  read yet.
- **Codex skills in `$` (2026-12-29, T1980–T1986):** a remote Codex session lists the host's Codex skills, project folders
  included. The host only finds the files and sends their heads, with Python; this Mac's rules read them. A second look
  written in sh gave other answers for long descriptions and odd paths, so there is none: without Python on the host its
  Codex conversations are not found either ([0028](0028-remote-chat-transcripts.md)). The look ends at 5,000 entries, 2,000 skills,
  4 MB or 6 seconds. A list cut there, or by a file that may not be read, says so and is asked for again after 30 s.
  The folder comes from the copied log on every ask, and `CODEX_HOME` from where the open log is. The snapshot's
  `commandsKey` changes with either, and the open menu asks again. macOS answers `python3` with an install dialog when
  Apple's developer tools are missing, so neither this nor the Chat's sync calls it there.
- **Phone (2nd stage ③):** `GET /api/phone/sessions` carries `host` (its name in Settings › Remote hosts, or else the alias without `user@`) and `hostState`; the
  phone's row and session header show the same tag in the same colours. The phone's Chat is the same ChatView over the
  same ConversationService, so it reads and sends a remote conversation with the same things off (T238).
- **Attach (2nd stage ④):** New session › Where › a host › Session lists the host's tmux sessions — ours no stored
  session holds (left by another Mac, or a reset) and the person's own (default socket) — minus any a stored session
  shows (two windows on one tmux session fight over its size; main refuses it too). The target keeps `tmux: { socket,
  name }`; the host's script only attaches (`has-session` then `attach-session -t =name`), never sets our options, and
  the end kills only a session on our socket — the person's own is detached from and keeps running. Names that are
  not plain words are left out: they go into a script. Not in the Control API yet.
- **Shown:** the host as a small mark on the sidebar row and the tab (`RemoteHostMark`) — teal connected, amber with a
  pulsing dot while it waits to reconnect (대기, the session keeps running there), red when ssh never got through. The Control API takes `host` /
  `remoteCwd` on open (MCP `host` / `remote_cwd`) and reports `remote` on every session.

### Send this project's code (2026-12-30)

For a **new ssh + tmux session** the person can send the Git workspace's current commit. New session
shows the commit, the number of uncommitted files left behind, the destination and the exclusions
before Create. The full exclusion list scrolls by keyboard. After a failed transfer a fresh
preview names a new folder. A different HEAD requires the person to select the commit again. The sender streams the original Git blobs
over ssh. The host needs Python 3 and tmux. It needs no repository account.
Cancel closes the dialog and stops only its upload. A disconnected REST or MCP caller
also cancels its pending transfer. Neither cancellation nor failure creates a
session. The sender stops after 60 seconds without progress. Compressed writes and the host's
progress reports while unpacking both restart the clock.

This copy has **no Git history**. The host receives the committed bytes and executable flags,
including archives, media and Git LFS pointer files. The app creates relative links that stay in
the project after writing all files. Submodules, absolute links and links leaving the tree stay behind.
Only the file's own name is checked. The app excludes `.env` and `.env.*` except names ending in
`.example`, `.sample` or `.template`. It also excludes `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`,
`*.pem`, `*.p12`, `*.pfx` and `*.key`. Above 128 MiB in total before compression the switch shows
the size and refuses the transfer. There is no individual file limit.

Content checks silently dropped working source files. Review the commit and command before sending
them to a trusted host. The app does not scan their contents for secrets.

The host resolves its home directory once and creates `~/.climanager/work/<id>/project`
exclusively. It refuses links in the directory chain under home. After all links are present
it checks their resolved destinations on the host file system. A name collision or a link out of
the project stops the transfer and the app names the entry. The owner marker is written last.
A failed transfer may leave a folder but starts no command.

The launcher checks the marker before entering tmux and again in the pane. It claims the
command once and runs it directly on the pane's terminal so job control, window size and
input handling work like other remote sessions. `tmux pipe-pane` copies the output into a
new `run.log` (0600) beside `project`. The writer checks the file identity before appending.
The launcher records the exit code and prints `Finished`. It waits up to ten seconds for
that line in the log before closing the pipe and leaving a shell. The app never fetches the log.
If a new pane finds a previous start, it reports the result or says there is none and leaves
a shell. The command never runs again. A plain shell has no command log or exit code.

Sending to 2, 5 or 10 hosts takes 2, 5 or 10 uploads of the compressed snapshot, one per creation.
Pending results add the folder and marker ids to the existing transcript poll and at most
` exit=255` per reply row, with zero extra ssh calls per round. The Mac saves the first result in
`remote.code` and stops asking. Ordinary sessions omit this field.

Closing ends tmux as usual and **leaves the folder and log**. A clean Git status would miss ignored
test results and render output. Revisit deletion only with an explicit choice and a way to verify
ownership and preserve work. To disable transfers, remove the creation option and keep the marker
check for existing sessions so reconnecting cannot run their commands again.

## Consequences

- Works today against any machine the person can ssh to, Mac or Linux, with no install of ours. The Mac mini needed only
  `brew install tmux`.
- Everything that reads the screen works unchanged — the host's screen passes through this Mac: the mirror, status dots,
  Control API read/wait/input (T237 lights the working and waiting dots for agents on a fake host). The phone's terminal reads the same mirror; not tested yet.
- Chat reaches the host for Claude (2nd stage ②; T237 runs it against real Claude on the Mac mini with
  `REAL_REMOTE_CLAUDE`) and for Codex, agy and OpenCode (T760 and T761, [0028](0028-remote-chat-transcripts.md)).
  A lost tmux session still cannot resume the agent. Host files follow [0026](0026-browser-tab-in-its-own-partition.md).
- Output that tmux redraws instead of scrolling (a fast burst) reaches the app's scrollback only as the final screen; tmux
  keeps the full history on the host.
- The daemon split stays deferred. It becomes worth it when hooks, Chat and resume on hosts are all wanted at once, or for
  hosts where a terminal-only view is not enough.

## Reversal

Reverting the merge removes the feature; nothing outside this machine's app data needs undoing. What stays behind:

- `config.json` sessions keep their `remote` field. An app without this feature ignores it and opens a plain local
  shell in its workspace's folder: no `initialCommand` and no `cliSessionId` are stored for a remote session, so nothing
  is typed or resumed on this Mac. Deleting those sessions clears them.
- `$CLIMANAGER_HOME/remote/*.sh` (launchers, 0700), `userData/remote-transcripts/*.jsonl` (copies of remote
  conversations, 0600) and `/tmp/climanager-ssh-<uid>/` (ssh control sockets, gone within 120 s) — safe to delete.
- On each host, tmux sessions on the `climanager` socket keep running until ended there
  (`tmux -L climanager kill-server`). Sessions attached on the default socket are the person's own and are never
  touched, before or after a reversal.

## Verification

- `tests/terminal/t2055-*.spec.ts` covers the dialog, committed files, interrupted transfers, ownership,
  reconnecting, full output, exit codes and keeping results through REST and MCP.
- `tests/terminal/t238-remote-session-phone.spec.ts` — a phone (CDP 390, touch): the host tag on the row and header,
  the remote conversation in the phone's Chat (sent, answered), and the tag turning to waiting when the connection drops.

- `tests/terminal/t236-remote-session-unit.spec.ts` — the launcher run through real shells with a fake ssh/tmux: quotes,
  `$( )`, spaces and Korean reach the host unchanged; tmux gets our socket and options; no tmux → direct; exit 255
  reconnects; a missing folder ends it; the kill; host and target validation; ssh config parsing; the launcher file's mode.
- `tests/terminal/t237-remote-session.spec.ts` — the app with a fake host: the dialog's Where, the stored target, the marks,
  input and output on the host, the API's `host` / `bad_remote` / `remote`, status dots, and the kill on the API's close and
  the sidebar's Delete. `REAL_REMOTE_HOST=<alias>` runs it against a real machine, including a reattach after the app is
  killed (passed against the Mac mini, 2026-12-02).
