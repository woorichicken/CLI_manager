---
description: When changing where a session another Mac opened on this Mac runs (the host's terminal daemon instead of ssh + tmux), how a Mac reaches another Mac's daemon, what the host's own app does with those sessions, whose size a session shown on two Macs has, or the order a phone tries Macs in
authority: Rationale for running a remote session in the host's own terminal daemon — so both Macs' apps hold the same pty — and for letting the phone try the Macs in an order set in Settings
status: proposed
owner: maintainer
last-reviewed: 2026-12-23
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
3. **The opener reconnects; nothing is killed by a dropped ssh.** Under slices 3a and 3b below, closing a view on a Mac that did not open
   the session only removes that view. The API reports `detached: true` so the caller knows the job continues.
   End the session on the Mac that opened it.
   Ending a session on purpose while the link is silent is sent again, for that shell only, on the next connection to that
   Mac.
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
| 2026-12-15: a session running on the Mini opened sessions there; the MacBook did not list them («싱크되는 거 아니었어?») | **Slice 3b now, this direction too** («1번 등 가능한 부분 진행» — way (다) of three — (가) a reverse tunnel with the MacBook token in the Mini pty env was rejected: the token would cross Macs and the session would fail when the MacBook is off; PR #370): each app reads the daemon of each Remote host that runs CLI Manager and shows that Mac's own sessions; a `clim` inside such a session keeps opening its children on the host |
| 2026-12-23: the Mini's hourly Autocron runs filled the other Macs' lists (report 65c5e5ad) | **A session its own Mac keeps out of its lists is kept out of the others' too:** the ten-second metadata read carries `hidden`, stored on the row here as `hostHidden`. It shows once its own Mac shows it; search finds it meanwhile. An older host does not say, and its rows show as before. T892 |
| 2026-12-18: a lead the MacBook ran on the Mini opened workers through the Mini's API; on the MacBook they sat only in the «Mini» folder, not under the lead («내 이야기는 너가, 연 세션이 안보인다는거야») | **The opener is drawn, not only carried:** when a pty from another Mac (3a or 3b) carries `meta.openedBy` and that id is a session on this Mac too, this Mac records an `opened` pair (opener → session, `source: 'other-mac'`) of its own — once per pair, never over a pair the person removed here, never one that would close a loop in the tree, nothing when the opener is not here or is the session itself. A pair the API took apart (`DELETE …/relations`) does not come back, after a restart either; the API may add it again. The folder stays the host's. Editing that pair on this Mac changes only this Mac's relations; the host's are still edited only there. T670 · T481 ⑤b |

### What 0018's tmux launcher carried, on the daemon path

| Today (tmux launcher) | Daemon path |
|---|---|
| 0021 Claude account: the token file exported inside the tmux command | **carried (2026-12-13, the person: «a daemon session and an ssh + tmux session should not differ»)**: the spawn names `/bin/sh -c '<0021's token lines>; exec "${SHELL:-/bin/zsh}" -l'` — the host's pty reads the token, then becomes the login shell (same pid). Only the account's name crosses; the value is in no daemon message, argv or log. No account: the login shell as before (the host's own login). T471 · T472 |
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
| 3b ✓ | The other way: an app lists the own sessions of each Remote host that runs CLI Manager («Open new sessions in CLI Manager» on its entry) — same id, in a session folder named after the entry; read and type, closing lets go. The host needs sshd, its daemon switch («Keep Sessions Across Restarts») on, and this release on both sides (feature `host-sessions` — an older host daemon shows nothing, quietly). Relations are carried (`openedBy` on the host's own ptys too) and, since 2026-12-18, drawn when the opener is a session here | T480 (daemon rules: list · attach · input · refused kill/resize/clear/shutdown/id · tombstone kept) · T481 (two apps: the Mini's API-opened session on the MacBook, typed both ways, let go, ended on the Mini, 3a unchanged) |
| 4 ✓ | Settings › Phone «Mac order» + live banner + SW offline fallback (0009 amendment) | T469 (unit) · T470 (two apps + 390 CDP phone): live banner and cold-open SW offline page reach the next Mac when the first is off |
| 5 | Real pair: MacBook ↔ macmini-company on the new release | the whole note |

### Another Mac and this Mac's own sessions (slice 3b, 2026-12-15)

What a client on another Mac — anyone who can run the bridge over ssh as this user — may do with a session **this Mac's
own app opened** (no `meta.from`):

| May | May not |
|---|---|
| list it (`hostOwn` in its list, with the name and opener this app put in `meta`) · attach and read its screen · type into it · detach | end it (`kill`) · resize it (this Mac's app does, when asked — below) · clear its history · end the daemon (`shutdown`) · spawn under its id (running, or ended and kept as this Mac's last screen) · attach to it once ended |

- **Typing is inside the ssh boundary already:** the same person can `ssh` in and run a shell as this user. The bridge adds
  no power over the Mac, only a view of a shell that is running anyway — the same reason the bridge exists at all.
- **Ending, sizing and clearing stay with this Mac** — the rule «relations are edited only on the Mac that holds them»
  applied to the session itself. Closing it on the other Mac (or quitting there) lets go of it; it runs on here. The
  daemon refuses these and writes one line in `daemon.log`; a refused resize is answered with the size the pty has, never
  with an `exit` (which would read as the session ending).
- **Its size is whoever looked last** (2026-12-23, below). Until then this Mac's view kept it, and the other Mac drew
  that grid (fb-1222, 5653fe95): a smaller window shrank the text, a larger one left room beside it. That stays the way
  when this Mac's app cannot be asked.
- An ended own pty heard only by the other Mac stays this Mac's tombstone (its last screen for this app's next run).

### Whose size a session has (2026-12-23)

The person hardly looks at the Mini's own screen, and on the MacBook its sessions sat in a 103-column grid with room
beside them (361e4b77). Decided: seen from the MacBook, they take the MacBook's window.

**The rule, for two Macs or more: a session has the size of the Mac where a person last brought its terminal on screen.**
A Mac nobody sits at (`atDesk.ts`, two minutes without input) changes no size. The other Macs draw that grid, as before.

- **The host's app changes the size, not its daemon.** The other Mac asks its Control API over the existing ssh
  (`POST /v1/sessions/:id/size`, forwarded calls only); the app resizes its own pty as a local client of its daemon.
  The daemon still refuses another Mac's `resize`. Why: a daemon outlives app updates — the Mini's was started by 1.58.0
  and still runs under 1.60.0 — so a change there would cost every session on it. Updating both apps is enough.
- **When it is asked:** the terminal comes on screen (not under Chat, Board, Map or another page; not in the grid window;
  still there 300 ms later), its box changes while on screen (once, 300 ms after the last change), or the window comes to
  the front with the session at another size. Hidden tabs, status reads and reconnects ask for nothing.
- **When the host takes it back:** its own app brings the terminal on screen with a person there, or «Fit here» on the
  note is pressed. Not when the other Mac leaves, switches sessions or quits: every change of width makes Claude
  redraw and leaves a copy at the old width in the scrollback.
- **Where the new size starts in the output:** a daemon from 1.59.0 says it in its place (`size`). An older one says
  nothing, so when no `size` came with the answer (500 ms), the view attaches again and is drawn from the daemon's copy.
  The size is also compared with the daemon's list at each look (10 s), for a change nobody told this Mac about.
- **Measured** (T911 — T366's recordings of a real Claude 2.1.337, 200 numbered lines): 6–16 changes while it answered
  lose no line on the other Mac, with a daemon of 1.58.0 too; the copies left at an old width are as many as on one Mac
  alone. Attaching again brings the daemon's last 2,000 lines, so with an older daemon 130–150 changes in a row push the
  first lines out — as they do for the host's own app after a restart.
- **No answer** (an older app there, its API off, ssh down): the host's grid with the note, as before.
- The phone still changes no size (0009). A session the other Mac itself opened (3a) is unchanged: `heldSize`.
- Not kept: who has the size is in the host app's memory. After its restart the session on its screen is sized by it
  once; the others keep the size they have.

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

### A slow host is not an ended session (2026-12-18)

The MacBook showed three sessions on macmini-company as exited while their shells ran on: a reattach over a slow ssh pipe
that answered after the 10 s request timeout was read as «ended» — the remote client has no daemon.pid to check. Now only
an answer ends a remote session (its exit, an unknown id, another incarnation, a refusing bridge); slowness asks again.
And whatever ends a remote pty without an exit code (-1), the app asks the host: still running → it attaches to the same
shell again; gone or no answer → «Lost track … Press Enter to reconnect», and Enter attaches first. Keys typed meanwhile
are not sent. T548.

The pipe being back is not the session being back (2026-12-24): a look at the host's list may open it while the recovery
sleeps, and a daemon that started again drops what names the old shell. So a session reads as connected, and takes input,
only once that Mac said its shell runs (its list, asked before the screens, or the attach); the new connection wakes the
recovery. T1643.

### When the host's terminal host restarts (2026-12-22)

A session this Mac started there loses its shell; Enter, or starting this app again, opens a new one. What is typed
into it is `remoteStartCommand`: the session's own command, on the conversation found in it before (`remote.conversation`)
when that conversation has anything in it. The conversation's own agent opens it — the person may have changed agents
since — and the environment written before the command stays (`CLAUDE_CONFIG_DIR=… claude`). It is typed only once the
shell alone is in front on that Mac (asked over ssh; by name too, a program run with `exec` has the shell's pid), quiet for two looks half a second apart, with the same pty and saved
conversation and nothing typed by the person; when that cannot be read, nothing is typed. It used to be nothing after Enter (a bare shell, and the saved id
cleared) and the bare command when the app started again (an empty conversation, whose id then replaced the saved one). For the first 20 seconds of a new shell «no agent found» — or the agent found, its file not yet — does not clear the saved id or this Mac's copy of it: the agent is still
starting. Relations across the same restart: decision 0020, amendment 2026-12-22. T837 · T838.

### Set from the command line (2026-12-11)

Every switch this needs is in the Control API, so `clim` sets it up without Settings: the entry's `runsCliManager`
(`POST /v1/hosts`, `/v1/hosts/:host` · MCP `runs_cli_manager`), the host's «Sessions from other Macs»
(`GET|POST /v1/sessions-from-other-macs` · MCP `sessions_from_other_macs`) and the Check above. The API still edits only
the hosts it added (0021): a person's own entry is changed in Settings, or the API adds its own entry for that Mac.

### Slice 4 — the phone tries Macs in order (2026-12-13)

When the MacBook is off or its CLI Manager is closed, the phone moves to the next Mac (for example `https://macmini-1.taile83671.ts.net/`).

- **List source — Settings › Phone «Mac order» (Preview, 0022).** Stored per Mac in `settings.phone.macOrder` (`{ url, name, enabled }[]`, validated to `https://*.ts.net/` or loopback origins — a tailnet IP is refused because the page's `img-src` cannot allow it, so it could never be probed). Default with zero manual setup: this Mac first, then other `macOS` peers from `tailscale status --json` that belong to the same Tailscale user (`Self.UserID`, kept as a string past 2^53), have no `Tags`, are not `ShareeNode`, and have a `DNSName` (sorted by URL). Filtering to same-user untagged `macOS` peers keeps teammates' Macs and phones out of the default list on a shared tailnet. Settings › Phone lets the person reorder (Up/Down) or turn entries off; changes save immediately via IPC (`phone-set-mac-order`) without clobbering on Settings Cancel. `GET /api/phone/me` returns `macName` and enabled `macs: { name, url, self? }[]` only when `access === 'full'` — an unauthenticated caller learns nothing about other Macs.
- **Liveness probe — `<img>` ping to `/phone/icon-192.png?t=<ts>`, not `fetch(no-cors)` or a new public `/api/` route.**
  - `fetch(url, { mode: 'no-cors' })` resolves with an opaque `status: 0` response even when `tailscale serve` returns **HTTP 502 Bad Gateway** (Mac is on, `tailscale serve` is up, CLI Manager is quit or Settings › Phone is off) — it would falsely send the phone to a dead page.
  - A new public CORS route under `/api/phone/` would punch a hole in 0009's `/api/` gate and require widening `connect-src`.
  - Probing `/phone/icon-192.png?t=<ts>` with `new Image()` (3 s timeout) needs zero new routes and leaks zero information (the app icon is already served statically without auth): `onload` (`naturalWidth > 0`) fires only when CLI Manager's phone server actually answers `200 OK` with the PNG; `onerror` fires on 502/404/refused, and timeout covers a powered-off Mac. Because `serveStatic` does not call `accessFor()`, probing never marks the phone as «Connected now» on the other Mac. `connect-src 'self'` stays closed; only `img-src` widens to `https://*.ts.net` (and loopback hosts when the page itself is served on loopback).
  - Probes run in parallel with a 3 s timeout and pick the **first reachable Mac in the configured order** (returning as soon as the highest-priority Mac answers, without waiting for lower-priority timeouts).
- **Live-page banner.** While the phone page is open on Mac A and API calls fail (`offline`), the page reads the remembered Mac list (from `/me` or `localStorage['climanager-phone-macs']`), probes the other Macs in order, and shows `<Mac A> doesn't answer — Open <Mac B>` across the list view, open session screen, and unreachable screen. It offers a link (a full navigation to the other origin — under a Home Screen PWA it opens outside the app) rather than moving by itself, so an unsent draft or a brief server restart is not interrupted. Entries marked `self` are never offered (a page opened over USB has a loopback origin, not its `ts.net` one).
- **Cold open when Mac A is already off — Service Worker offline page (0009 amendment).** `sw.js` pre-caches `/phone/offline.html`, `/phone/offline.js` and `/phone/icon-192.png` on install (versioned cache `climanager-phone-v1`, old caches pruned on activate) and keeps `push`/`notificationclick` unchanged. For same-origin `GET` navigations to `/`, `/index.html` or `/phone.html` (never `/doc/` frames or `/api/`), `sw.js` tries the network (with a 5 s timeout so a powered-off Mac does not hang) and serves cached `/phone/offline.html` on network failure or HTTP `502`/`503`/`504`. `/phone/offline.html` and `/phone/offline.js` are served network-first (1.5 s timeout, refreshing the cache via `cache.put` on 200 OK so updates are picked up even when `sw.js` bytes do not change, and falling back to cache on error/502/timeout). `offline.js` reads same-origin `localStorage['climanager-phone-macs']` and probes **every saved Mac in configured order — including this Mac itself, given 7 s (longer than the worker's 5 s navigation wait)** — so a slow LTE/DERP timeout while Mac A is still alive reopens Mac A rather than jumping to Mac mini; a one-time `sessionStorage` guard prevents reload loops if Mac A answers the ping but fails to serve the page (showing the manual Mac list on a second attempt). When another Mac answers first, it redirects (`window.location.replace`) with a `hop=1` mark — a page reached by a hop does not hop again (two slow Macs listing each other first would bounce); the phone page drops the mark once it loads — preserving safe `?session=`/`view=` params so a shared daemon session id from slice 3a opens directly, while unknown ids fall back to the session list. If no Mac answers, it lists the tried Macs and a «Try again» button.
- **Home Screen icon (PWA `start_url: "/"`).** Tapping the Home Screen icon installed from Mac A navigates to Mac A's `/` — the exact same navigation path `sw.js` intercepts — so it reaches `/phone/offline.html` and forwards to Mac B. Because Mac B is another origin outside Mac A's PWA `scope: "/"`, mobile browsers open Mac B in an in-app browser sheet / Custom Tab (with a URL bar) rather than fullscreen standalone; Mac B remains usable there, or can be added to the Home Screen on its own.
- **Per-origin cookies and Web Push subscriptions (0009).** Pairing cookies (`climanager_phone`, `SameSite=Strict`) and `devices.json` are per Mac: a phone entering with the owner's Tailscale headers (`Tailscale-User-Login` + tailnet `X-Forwarded-For`) gets in on Mac B without pairing, while a paired-code device has no cookie on Mac B and sees the pairing screen there. Web Push subscriptions (`pushManager.getSubscription()`) and VAPID keys (`vapid.json`) are also per origin: alerts turned on for Mac A do not cover Mac B — alerts on Mac B must be turned on once from Mac B's page.
- **Measured (2026-12-13, T470 — two Electron apps on distinct loopback hosts `http://127.0.0.1:<portA>/` vs `http://localhost:<portB>/`, 390×844 touch CDP):**
  - **Pairing cookie:** a device paired via 6-digit code on App A had `climanager_phone` in `session.cookies.get({ url: urlA })`, `[]` (0 cookies) in `session.cookies.get({ url: urlB })`, and received `401`/`{ access: 'none', reason: 'pairing_required' }` with the pairing screen on App B. An owner phone carrying `Tailscale-User-Login` + tailnet `X-Forwarded-For` entered App B directly (`via: 'tailscale'`) with no pairing.
  - **Push & Service Worker:** App A and App B exposed distinct VAPID `push.publicKey` values (`vapid.json` per Mac), separate Service Worker registrations (`scope === urlA` vs `scope === urlB`), and `pushManager.getSubscription()` returned `null` on both origins before subscribing. What was measured is that the two Macs hand out different VAPID keys and that neither had a subscription before one was made — that alone does not prove a subscription stays with its origin; that part rests on how Web Push works. Delivery through Apple/Google push services was not measured.
  - **SW offline failover:** after verifying `reg.active.state === 'activated'`, `navigator.serviceWorker.controller !== null`, and `/phone/offline.html` + `/phone/offline.js` in Cache Storage (`climanager-phone-v1`), App A was shut down completely (connection refused — not `tailscale serve`'s 502, which T469's worker test covers; a fetch to `urlA` confirms the refusal), with no banner shown while App A answered; live session screen showed `MacBook Pro doesn't answer — Open Mac mini` (skipping an unreachable Mac ahead of it) and CDP touch opened App B, and a subsequent cold navigation to dead `urlA` automatically redirected to `urlB` via the cached offline page.
  - **Not yet measured on a real pair:** `https://<host>.ts.net/` TLS + `tailscale serve` 502 handling on real iOS/Android Home Screen PWA (tested on `http://127.0.0.1` ↔ `http://localhost`, and 502 fallback tested in T469's SW unit test).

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
- Per-Mac Settings › Phone list (seeded from Tailscale peers) was chosen for slice 4 rather than syncing a single list through Remote hosts; revisit if people maintain three or more Macs and want one shared order.

## Reversal

- Wrong if the person drops «CLI Manager on both Macs» — then 0018's tmux stays the only way, and the first slice's tmux adopter
  (commits cd5c09a–97b4926, kept in history) is the way back.
- Wrong if two views on one pty misbehave in a way tmux did not (input interleaving, size fights) and cannot be fenced in the daemon.
