---
description: When changing what a host's own CLI Manager does with the sessions another Mac started on it (Settings › Remote hosts «Sessions other Macs started here»), the label file the remote launcher writes on the host, or when planning a «main server» or fallback across machines
authority: Rationale for letting the machine a session runs on serve it too — its own app adopts the tmux sessions another Mac left there, so its phone server and Control API still reach them when that Mac is off
status: proposed
owner: maintainer
last-reviewed: 2026-12-08
---

# 0024. A host keeps serving what runs on it

**Status: proposed (Preview, off by default).** Planned with the person in a talk session on 2026-12-07/08 (standup note
«기획 - 메인서버»). The first slice is on `feat/main-server-1208`; it turns `active` when a person accepts it.

## Context

The note: «If I run the server on the MacBook and the MacBook goes off, the Mac mini can't be used either. I want a way
to deal with this per host — several servers, with a relay or a fallback.»

What the MacBook going off stops today (remote sessions are 0018 — ssh + tmux on the host):

| | When the MacBook is off |
|---|---|
| A session the MacBook opened on the Mac mini | Keeps running in tmux on the mini (`-L climanager`). Nothing of ours was installed there, so nothing else knows it. |
| The phone (0009), the Control API (0005), the inbox, Autocron | Gone: all live in the MacBook app's main process. |
| Remote Chat copy, status dots, reconnect | Stop: the MacBook pulled them over ssh. |
| The MacBook's local sessions | End: their pty owner was the MacBook. Decision 0023's pty daemon keeps them across an app *restart*, not a powered-off machine. |

Talked through with the person (rounds in the talk session, explainer
`~/Downloads/_batches/mainserver-1207/eli5-mainserver.html`):

- A page server gives the phone **the page and the data from one address** (`connect-src 'self'`, a cookie per
  address), so «attach to two servers at once» means one thing for the Mac app (it has the page already; it can take
  data from two places) and another for the phone (it has to open one address). The person: fix the address that
  serves, and add a fallback.
- The person asked to assume **CLI Manager is installed on both machines**. The fallback machine then needs to know
  the sessions that run on it — they are its own tmux sessions — and their names.
- **0023's daemon does not change this.** It is a pty holder on a local Unix socket, for the app's restarts; the phone
  server, Control API, names and inbox stay in the app. (An earlier answer in the talk said the mini would «only need a
  daemon» after the split — that was wrong.)

### Measured before building (Mac mini, 2026-12-08)

- **The mini already runs CLI Manager** (1.6.0, `/Applications/CLI Manager.app`, running) and has three `clim-*`
  sessions on the `climanager` socket that the MacBook opened (tmux 3.8). The talk had said «no app on the mini» — wrong;
  an earlier ssh timeout was a wrong ssh alias.
- **Two clients on one tmux session fight over its size.** A second client (80×24) attached to a session held at 120×40
  shrinks the window to 80×23; the last client to type wins it back (tmux 3.8 `window-size latest`). With
  `attach-session -f ignore-size` (tmux 3.2 and later) the second client never changes the size, and **once it is the only
  client left the window takes its size** (80×23, then 100×29 after a resize).
- **What the `ignore-size` client shows meanwhile is cropped.** A pane printing lines `L01`–`L39` of 110 characters at
  120×40, viewed by an 80×24 `ignore-size` client: it showed `L17`–`L39` (the bottom, where the cursor is) and nothing
  past column 80. So while the MacBook is attached, the host's mirror — its phone terminal, status dots, the Control
  API's read — sees part of the screen.
- **The mini is not set up for the phone yet:** Tailscale is installed but `tailscale serve` has no config, and its app
  (1.6.0) has the phone connection off. Step 4 of the use case needs both, and an app with this change.

## Decision

- **The machine a session runs on can serve it too.** Settings › Remote hosts on the *host's* app gets a switch,
  «Sessions other Macs started here» (off by default, `config.json` `hostSessions.enabled`). While on, `HostSessions`
  (main) looks every 10 s at this Mac's own `tmux -L climanager ls` and **adopts** each `clim-*` session another Mac left:
  a local session in the session folder «From other Macs», whose shell runs
  `exec tmux -L climanager attach-session -f ignore-size -t =<name>`. It is an ordinary local session, so the host's
  phone server, Control API, mirror and status dots reach it with no new path.
- **Names come from a label file the remote launcher writes on the host.** On every (re)connect the host's script (0018)
  writes `${CLIMANAGER_HOME:-~/.climanager}/host-sessions/<tmux name>.json` (folder 0700, file 0600):
  `{ v, sessionId, name, from, at }` (`at` = when the launcher was written) — the session's name and the Mac's name, no
  token, no transcript. A label that cannot be written never stops the session from starting. **This amends 0018's «nothing
  of ours on the host»:** the label is written on every host, by every remote session, whether or not that host runs CLI
  Manager or has the switch on — the switch is on the host and the MacBook cannot see it. A session that ends without the
  end kill (the MacBook wiped, the host's ssh refused at that moment) leaves its label behind; a label with no tmux session
  is never read.
  The end kill removes it. A session with no label file is adopted under its tmux name.
- **The adopter only ever removes what it adopted.** An adopted session is marked (`TerminalSession.hostTmux`); when its
  tmux session is gone, it is closed. When a person ends one by hand while the tmux session still runs, its name is
  remembered (`hostSessions.dismissed`) and not adopted again until that tmux session is gone. Ending an adopted session
  never kills the tmux session — it belongs to the Mac that started it.
- **The phone's fixed address is the always-on machine; a fallback is the next slice.** With the mini's app serving its
  own sessions, the phone opens the mini. A banner that points to the other Mac when this one does not answer
  (an already-open page) — and, if wanted, an offline page in the service worker — is the next step; the latter amends
  0009 (`sw.js` keeps no cache today).

## Use cases (the first slice)

| Which machine is off | On the phone (mini's address) | On the Mac that stays on |
|---|---|---|
| None | The mini's own sessions + the MacBook's sessions on the mini (adopted). Typing reaches tmux; the adopted view is cropped to the MacBook's size (bottom-left part). | The MacBook sees its remote sessions as today; its pane keeps its size. |
| MacBook | Same list; the adopted sessions keep working and resize to the mini app's view (one repaint). | Mini app: same. |
| Mac mini | Nothing (its address does not answer). Fallback banner: next slice. | MacBook: remote sessions wait to reconnect (0018). |

## Consequences

- The host needs CLI Manager running and logged in (a GUI app) — the person's chosen baseline. A headless server is
  not part of this; 0023's daemon would have to grow the phone server and API first.
- **Chat is not there yet on the host's view.** Its process tree is `shell → tmux attach`; the agent runs under the tmux
  server, so `ClaudeSessionSync` (which walks down from the shell) finds nothing. The terminal view, the phone's terminal,
  status dots and the Control API's read/input work. Next: find the agent through the pane (`#{pane_pid}`), as
  `RemoteTranscripts` does on the host over ssh.
- **A new resize on the MacBook's agents.** Before, a MacBook going to sleep resized nothing. With the switch on, the
  host's client becomes the only one when the MacBook leaves, so tmux resizes the window to the host app's terminal box —
  and back when the MacBook returns. Each adopted agent repaints twice per sleep/wake, at the host's box size even when
  nobody looks there. That is the repaint rendering invariant 2 avoids for hidden terminals; not measured with an agent
  that is redrawing.
- **The host's view is cropped while the MacBook is attached** (measured above). Reading such a session from the host
  (phone, API) is reliable only once the MacBook has left.
- A rename on the MacBook reaches the host's label at that session's next terminal start (the label is baked into the
  launcher when it is written), not at a reconnect.
- Two apps now look at one tmux session. Keys from both go to the same agent — as two people at one tmux.

## Not known yet

- How the adopted view behaves while the MacBook's client is detached mid-redraw (the size handover) with real Claude.
- Whether the host's Control API should refuse to *start* a turn in an adopted session the other Mac is driving.
- Renames, Chat on the host, the fallback banner, and «the other Mac's sessions in my sidebar» (the Mac app reading the
  other machine's data — the Mac half of «attach to two servers»).

## Reversal

- Turning the switch off stops adopting; sessions already adopted stay until closed (they are ordinary sessions).
  Reverting the change leaves `hostSessions` in `config.json` (ignored) and the label files on hosts (safe to delete:
  `rm -rf ~/.climanager/host-sessions`).
- Wrong if the person drops «CLI Manager on both machines» as the baseline — then the host has no app to adopt with, and
  a server of ours on the host (the daemon split) is the way.

## Verification

- `tests/terminal/t420-host-sessions-unit.spec.ts` — the label lines run through a real shell on a fake host (quotes,
  Korean, mode 0600), the end kill removes the file, parsing `tmux ls`, and the adopt/drop plan (own sessions, dismissed,
  gone, no label).
- `tests/terminal/t421-host-sessions.spec.ts` — the app with a real tmux on a private socket folder: the switch adopts a
  labelled and an unlabelled `clim-*` session into «From other Macs» (no AI mark), the Control API lists both, typing
  reaches the tmux pane, a tmux session that ends takes its adopted session with it, and one ended by hand leaves tmux
  running, is not adopted again, and is forgotten once its tmux session ends. Skipped without tmux (CI).
- Not run: the phone page itself (its list is the same store the Control API read), and a real MacBook → mini pair.
