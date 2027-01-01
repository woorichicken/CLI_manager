---
description: When changing which other Macs' sessions this Mac lists, what it keeps of another Mac's session list, how a Mac that does not answer is shown, or who may end, rename or relate a session that runs on another Mac
authority: Rationale for each Mac keeping a copy of the other Macs' session lists — no server — and for showing a Mac it cannot reach as of its last answer, read only
status: proposed
owner: maintainer
last-reviewed: 2026-12-23
---

# 0030. Every Mac shows every Mac's sessions; a Mac it cannot reach is shown as of its last answer

**Status: proposed — planned with the person in a talk session on 2026-12-21 (standup note «기획 - 메인서버», v29); slices 1–3 and the Board/Map mark of 4 built on `feat/host-catalog-1222` (2026-12-22); slice 5 (merge by version, passed on) on `feat/host-catalog-upsert-1222` (2026-12-22); not released, not tried on a real pair.** Builds on [0024](0024-host-keeps-serving-what-runs-on-it.md) slice 3b and [0029](0029-host-session-metadata.md).

## Context

The note: «If I run the server on the MacBook and the MacBook goes off, the Mac mini can't be used either … even when a
session can't be used, all of them should be visible on one screen. Watching only the sessions of the Mac mini is odd —
I need to see everything to check on it.»

What one Mac lists of another today (0024 slice 3b):

| Session on the host | Listed on this Mac? |
|---|---|
| The host's own, in its terminal daemon | yes — read from the daemon every 10 s, in a session folder named after the host |
| The host's own, held by its app (the host's «Keep Sessions Across Restarts» off) | no — the daemon does not have it |
| Opened on the host by a third Mac (`meta.from`) | no — the daemon shows a guest only the host's own ptys (T480); backlog 12-19 |
| Any of them while the host does not answer | the rows stay but say nothing; nothing marks the host as gone |

## Options considered

| Option | Why not (or why) |
|---|---|
| A server the Macs report to (a Mac picked as main, or a hosted one) | One more thing to keep on; the note's problem moves to it. Rejected for now — see the relay below |
| A relay on Cloudflare (Orca's way for a phone off the tailnet) | Needed only when every Mac is off or a person has no Tailscale. **Backlog**, with those triggers |
| **Each Mac keeps a copy of the others' lists** (chosen) | No new service: each app already reaches each host's Control API over ssh (0005, 2026-12-17). A Mac that stops answering leaves its last copy behind |

Orca (stablyai/orca, MIT) was read for behaviour, not code: its phone lists the worktrees of every paired host in one
view, marks a host that dropped on its rows, shows that host's last list with «Can't reach {host}» · «As of {time}» ·
Retry, and keeps the paired desktop as the source of truth (`HostOfflineBanner.tsx`, `offline-as-of-time.ts`,
`host-list-snapshot-loader.ts`, `docs/site/content/docs/mobile.mdx`).

## Decided with the person (2026-12-21)

| Question | Answer |
|---|---|
| Server or copies | **Copies.** Each Mac keeps the last session list of each Remote host that runs CLI Manager; no separate server |
| A relay (Cloudflare) | **Backlog.** Trigger: the phone must see sessions while every Mac is off, or someone without Tailscale must connect |
| Other Macs' sessions in one list | **Mixed in, as Orca does:** every connected host's sessions in the one list; each row marks its host, and a host that dropped is visible on its rows |
| A Mac that is off | **View only:** its last list and last screen, «Can't reach <host> · As of <time>» and Retry. No other Mac takes its sessions over |
| Ending, renaming, relating | **Only the Mac that holds the session** (Orca: «the paired desktop remains the source of truth») — 0029 already forwards a rename or a role/tag edit to the host; ending and relations stay there |

## Decision (proposed)

1. **A list copy per host.** For each enabled Remote host that runs CLI Manager, this Mac reads the host's sessions
   through 0005's forwarding (`GET /v1/sessions?scope=all&view=catalog`) every 10 s while a window is visible, and keeps
   `userData/host-catalog/<hostId>.json` (0600, folder 0700): `{ readAt, sessions[] }`. A row holds the id, name, project,
   session folder, role, tags, opener, state, last activity and last line — the last line masked (`maskSecrets`) on the
   host and again here. No token, no memo, no path beyond the project name. A failed read keeps the last copy.
2. **A host that does not answer is shown, not dropped.** When neither the host's daemon nor its Control API answers, the
   host's rows stay, dimmed, with «Can't reach <host> · as of <time>» (Orca's time words: the time alone today, then
   «Yesterday», the weekday within a week, then the date). Opening such a session shows its last screen read only, under
   the same band with Retry; input is refused as for a dropped connection today (`remote_disconnected`).
3. **A session the daemon cannot give is a list row.** A session in the host's copy that is not a session here — held by
   the host's app, or opened there by a third Mac — is a read-only row: name, state, last line; pressing it says to open
   it on that Mac. Attaching to a third Mac's session stays in the backlog (daemon feature `all-sessions`).
4. **Ownership does not move.** A copy never becomes a session here; ending, relations and the session folder stay with
   the host (0029 keeps forwarding name, role and tags).

## Slices

| # | Slice | Proves |
|---|---|---|
| 0 | This record, the relay in the backlog | — |
| 1 ✓ | List copy: the host's `view=catalog`, the reader (`HostCatalog`), the file | T803: read, save (0600, masked), kept on failure, read back at start |
| 2 ✓ | A host that does not answer: dimmed rows, the grey host mark, the band with Retry, input refused | T803: time words, when it counts as unreachable · T804: the Mini frozen (SIGSTOP, as asleep) → rows stay, «Can't reach Mini · as of …», Retry; resumed → cleared, same sessions |
| 3 ✓ | List rows («OTHER MACS») for sessions the daemon cannot give | T804: a Mini session held by its app (its daemon switch off) is a list row, not a session here |
| 4 ½ | The same mark on Board and Map (they draw the sidebar's host mark — T804 checks the Board card); the phone later (backlog) | — |

### Built (2026-12-22)

- **Unreachable** = the host's daemon did not answer (`HostSessions` now tells a throw from a daemon too old to list)
  and its API did not either (or was not asked: no window showing). The Mini's app closed with its daemon running is
  reachable (its sessions work); its daemon switch off with its app running is reachable (the API answers).
- The list is asked only while a window shows (Retry asks anyway); the daemon look keeps its 10 s as before. An
  unchanged list is written again at most once a minute — enough for «as of» after a restart.
- The row mark keeps the host's width (the session name is not squeezed); «as of» is in its title and on the host's
  line in «OTHER MACS». The session band is the same place as the dropped-connection band (0018).
- List rows leave out the host's bots (the Bots section shows them), its hidden Autocron sessions and sessions the
  person closed here.
- Review (2026-12-22): only sessions in the host's daemon are greyed and refused — an ssh + tmux session (0018) to the
  same Mac keeps its own connection marks; a bridge that answers and refuses (no daemon, too old, no app) means the host
  is there; a daemon not looked at yet gives no verdict; a verdict not renewed for three looks is dropped.
- Slice 5 (see «Slice 5» in this record on main): `src/main/hostCatalogStore.ts` (the store: versions, «gone» marks,
  `since`, the floor rule), `HostCatalog` exchanges through `POST /v1/host-catalog` and keeps `store.json` (slice 1's
  per-host files are removed at start). A Mac known only through another shows under «OTHER MACS» with a note that
  this Mac does not reach it itself. Removing a Remote host forgets that Mac here; it comes back only if another Mac
  still passes it on. Load before/after: T802 (in-process) and T804's opt-in window count.
- Slice 5 review (2026-12-22, an independent reviewer; each case is a T800 test that failed before): the «refuse an
  unknown row at or below what this Mac knew of its owner» rule assumed every Mac held all of an owner's rows, which a
  removed-then-relearned host, a lost store at an address or a push-only Mac breaks. Now the owner keeps its live rows
  above `purgedUpTo` (it drops old «gone» marks once a day and gives the live rows newer versions), so the floor is the
  owner's own `purgedUpTo`; a Mac new here that came without all its rows (`whole`) is read whole from the sender (or
  pushed whole: `resend`); another Mac at an address resets both directions. Each side sends the highest pulse it knows
  of the other: a Mac known ahead of its own counter (a restored store, a copied userData) takes a new id and lists the
  old one in `formerIds`. A Mac nobody looks at says so once and checks in every 5 minutes (`resting`), judged after
  11 minutes. An entry dated more than a day ahead is refused; the row cap counts live rows only.

## Not known yet

- Whether the person wants the host's session folder in Folders view to go and its sessions mixed in there too (All
  sessions and Tree already mix them).
- Whether a memo belongs in the copy (left out: memos are the person's notes, and the copy sits on another Mac).

## Slice 5 — copies merge by version and travel on (decided with the person 2026-12-22)

The person, on the eli5 page for this record: «with three or more Macs, doesn't this grow too much?» Today each Mac
asks every other Mac for its whole list every 10 s: N(N−1) reads a round, and each Mac must list the N−1 others as
Remote hosts. The person's answer — «what about an upsert?» — is built as follows.

1. **A row's key is (owner Mac, session id); its version is a number the owner gives it, not a clock.** Each Mac has
   an id (random, kept in `userData/host-catalog/store.json`) and one counter that only goes up (kept by reserving
   blocks of 1000, so a restart never goes back). The owner stamps a row with the counter when the row changes. A Mac
   takes a received row only when its version is higher than the one it has. Only the owner writes its own rows; a row
   about this Mac received from another Mac is ignored.
2. **An ended session leaves a «gone» row (tombstone)** with the owner's next version. The owner drops its tombstones
   after **7 days** and says up to which version it dropped them (`purgedUpTo`). Old rows cannot come back:
   a Mac that knows an owner up to version P has every live row of that owner up to P, so a row it does not have with a
   version ≤ P is refused; a Mac that comes back further behind than `purgedUpTo` reads that owner whole again and
   drops what is not there.
3. **Only what changed travels.** `POST /v1/host-catalog` carries the asking Mac's changes since its last push to that
   Mac and `since` = the last counter it got from that Mac; the answer carries that Mac's changes since then. A Mac
   whose counter went back (new store) is read whole.
4. **A Mac passes on what it received.** Asking one Mac that answers brings every Mac it knows of — an off Mac's last
   list included. One Remote host is enough to see all Macs (pushing in the same call also lets the asked Mac learn the
   asker). «As of» is the owner's own clock when it last answered anyone (`answeredAt`), not the passing Mac's. Whether
   a Mac this Mac does not list is still there is read from its pulse (its counter when it last answered) going up —
   compared on this Mac's clock, so Macs' clocks never decide it: no rise in **60 s** shows «Can't reach». A Mac this Mac
   lists keeps the direct verdict of slice 2 (its daemon and its API).
5. **Ownership does not move** (decision 4 above): ending, renaming and relating stay with the Mac that holds the
   session. A row received through another Mac is read only and says which Mac holds it.

- A Mac is asked only while someone looks: its window shows, or another Mac asked it in the last 30 s.
- A Mac on an older build (no `/v1/host-catalog`) is read whole as in slice 1 and its rows are not passed on.
- A Mac nobody has heard from in **30 days** (by its own `answeredAt`) is forgotten with its rows.
- The load is measured before and after with the same harness (`HOST_CATALOG_PERF=1`): ssh calls, requests and bytes a
  round for 2, 3, 5 and 10 Macs; main time a round for 20, 100 and 500 sessions a Mac; sidebar renders and IPC; how long
  until a stopped Mac is shown and cleared.

## In their places, dark — slice 6 (proposed 2026-12-23)

The person: «When a lead like HQ is on the MacBook, every session under it is missing. Rather than that, show them dark,
as if off — hiding all of them is not good.» Read that evening: the MacBook showed its lead with its workers; June's copy
held the MacBook's 48 sessions, **one** of them with an opener; the phone on June had none; and the MacBook's daemon,
15 days old, refused every other Mac (`daemon-too-old`) while its app was already on a newer version.

1. **A row says what it sits under.** `openedBy` is now the session above it in its own Mac's Tree, from the stored
   relations (a pair taken apart is not one), and the rows come in that Tree's order. Before, it was the opener the app
   remembered since it last started. The field keeps its name: an app in between passes on only the fields it knows, and
   an older app's rows still read. Reply threads are left out, as in every list on their own Mac.
2. **Mixed into the Tree, not in a section of its own.** The table above already said «mixed in»; slice 3 drew them in a
   box of their own because they were a flat list. Now All sessions › Tree puts a row under the session above it,
   whichever Mac runs that one — a session here that the MacBook's lead opened hangs under that lead and still opens. A
   tree that starts on another Mac is drawn under that Mac's name, after this Mac's own. The views that are not a tree
   (List, Folders) and the search have the same groups at the end of the list. The relations are drawn, never stored: a
   parent here wins. If there is none, Tree, Map (All and Around), Work and the phone's Related sheet use the parent
   reported by the Mac running the child, even when both sessions open here. Seeing both sessions does not mean
   this Mac saw one open the other. A pair taken apart here stays apart, and a link that would close a loop is skipped.
   When a person removes a direct link in Around › List, this Mac records that choice even if only the other Mac knew
   the link. The catalog and the offer to end sessions together still use this Mac's own relations.
3. **Dark, with the reason.** A row that does not open is dimmed; a press says its state, its last line, when that was,
   and why — one reason, the one that stands in the way first. Folding a Mac never folds away a session that opens here.
4. **Map as the Tree, Board not.** The Map is the same picture of who opened whom, so it has the rows as dimmed, dashed
   pills. The Board asks what needs a hand here; a card nobody can act on from this Mac only makes its columns longer.
   Work (Tree and Teams) skips those rows on the way to the nearest parent this Mac can open, as Around does.
   A status filter leaves the rows out for the same reason.
5. **The phone has the same trees** (switched on 2026-12-24, after the person saw the screens and said to go ahead). A
   phone paired with one Mac reads the names and masked last lines of the others' sessions, a view-only one too — the
   person was told so. `GET /api/phone/sessions` carries `otherMacs`. A tap opens the session on that Mac's
   own phone page (0024's Mac order): each Mac tells the others its page's address with its catalog entry (`phoneUrl`),
   and the phone is given it only when the person's own Mac order has that address switched on. Otherwise the row says
   why. While a phone looks at the list, this Mac asks its hosts as if a window showed.
6. **An old daemon is named for what it is.** The bridge that refuses is the host's app on disk, so `daemon-too-old`
   means «the app was updated, the part that holds its terminals was not». The row, the Mac's heading, a session that did
   not start and Settings › Remote hosts › Check say that, with the Mac's name and the one thing to do: quit with
   «Terminate All & Quit» once its sessions can end. Nothing restarts a daemon by itself — every session in it would end.

Left out: a session of the MacBook's that runs on this Mac and was moved by hand on the MacBook keeps the place its
opener gives it here (the catalog lists only what runs on its own Mac).

## An app that went away is said once (2027-01-01)

`src/main/stoppedMacs.ts` puts one line in this Mac's Inbox when CLI Manager on a listed Mac stopped without being quit,
and takes it away when that app answers again. Settings › Remote hosts «Tell me when CLI Manager stops on another Mac»
(`tellWhenMacStops`).

- **What counts**: ssh gets through, `control-api.json` is still there, and nothing listens at its port, at every look for
  four minutes. A look that does not get through starts the count anew. Quitting removes that file, so an app somebody
  quit, or whose Control API was turned off, is not reported.
- **Looks come every ten seconds while a window shows or a phone looks at the list, else every five minutes**: then it takes up to ten.
- **Only Macs whose entry says that CLI Manager runs there**, as for the rest of this record.
- **A Mac that is asleep, off or out of the network cannot be told apart** and gets no line: «Can't reach» in the sidebar
  stays all that is said of it.
- **On by default**, because of those: it speaks only of a crash, a kill, a lost login or a restart nobody logged in after.
  Each Mac watches for itself, so the line is not shared (0034), or three Macs would each show it three times.
- **Only of an app that answered since this one started**: one that went before that is not told. Two names for one Mac make one line.
- **The line goes** when that app answers, when no entry leads to that Mac any more, and when this app starts.

T2231.

## Reversal

- Wrong if the person wants another Mac's sessions usable (not only visible) while their Mac is off — that needs the
  session itself elsewhere (the relay, or a move between Macs — backlog «실행 중인 세션을 다른 맥으로 옮기기»).
- Wrong if three or more Macs make ssh reads every 10 s too heavy — slice 5 answers this without a server (changes
  only, passed on); if it still is, one Mac collects for the others (the server option above).
