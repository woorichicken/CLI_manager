---
description: When changing how notices, Autocron jobs, checklists, loops or the inbox of one Mac show and are edited on another, which Mac runs a job or types a notice, or what an edit does when its owner Mac is off
authority: Rationale for one owner Mac per notice, job, checklist, loop and inbox request — copies for showing, edits asked of the owner — and for sending notices to each Mac directly
status: proposed
owner: maintainer
last-reviewed: 2027-01-01
---

# 0034. Notices, Autocron, checklists, loops and the inbox are seen on every Mac, and each has one owner Mac

**Status: proposed — plan approved by the person on 2026-12-23; slice 1 built on `feat/shared-work-base-1223` (nothing shows in a window yet), not released, not tried on real Macs.** Builds on
[0030](0030-every-mac-shows-every-macs-sessions.md) slice 5 (the exchange) and
[0005](0005-ai-control-api-local-http.md) (calls passed on to a listed host).

## Context

The person, 2026-12-23: notices, scheduled jobs and checklists must be shared between the Macs, and loops and Autocron
the same. The inbox was added on approval. Since 0030 every Mac shows every Mac's sessions, but the work around them
stays on the Mac it was made on: a job on the Mac mini is edited only there, a notice reaches only this Mac's list, a
checklist a lead made on one Mac is not in another's header.

## Options considered

| Option | Why not (or why) |
|---|---|
| Every Mac holds an original and they merge | A job would run on each Mac, and two people checking an item would overwrite each other |
| One Mac (or a server) holds all of it | That Mac off means no jobs and no lists anywhere — the problem 0030 was asked to remove |
| **One owner per item, copies elsewhere** (chosen) | No new service. What the owner says is what is true; an owner that is off is shown as of its last answer |

## Decision

1. **One owner.** The Mac an item was made on (or made for: «on which Mac») holds the original. The others keep a copy
   to show, marked with the owner's name.
2. **Only the owner runs a job.** Folders, logins and tools differ between Macs. No Mac runs another's job because that
   Mac is off, and a copy is never a job: the scheduler reads its own store only.
3. **Copies travel in 0030's exchange**, versioned by their owner, as items of five kinds (`cron`, `checklist`,
   `checklist-item`, `loop`, `inbox`) in a field of their own. A Mac says which kinds it reads; an older app gets
   session rows only, and would ignore the field anyway (1.59 reads any row with an id and a name as a session). A kind
   a Mac learns later is asked for whole once. **Unlike session rows, items are not passed on by everyone to everyone:**
   a Mac reads an owner it reaches from that owner alone, and asks the others only for owners it does not reach, naming
   the version it holds each up to (`src/main/sharedItemStore.ts`). The first build passed them on like session rows;
   measured at ten Macs that was 70 MB at the start and 1.6 MB a busy round.
   A batch says from which version it starts: one that starts after what the receiver holds is left, else what lies
   between would be missed for good. A Mac writes its own items to disk before it tells anyone.
4. **Copies are for showing.** Every text is cut and masked by the owner and again by the receiver. Run history, a
   job's whole prompt and an item's long texts are not in a copy: the detail reads them from the owner when opened, and
   so does a form before it edits a text — a masked text must never be written back over the original.
5. **An edit is asked of the owner, once,** through `/v1/hosts/:host/api/…`. It carries `rev`, a digest of the item's
   editable part as the person saw it; an owner whose item differs refuses with 409. A run finishing or a wake being
   noted does not change `rev`. What the person is told:

   | What happened | Shown |
   |---|---|
   | The owner took it | the owner's row, read back at once |
   | The owner refused it | its words; a 409 on `rev` also reads the row again |
   | It was not sent (the Mac is off, its API is off, ssh did not connect, its app is from before this decision and would not look at `rev`) | «<Mac> can't be reached — nothing was changed» |
   | Sent, and the answer was lost | «It may or may not have been changed on <Mac>», and the row is read again. **Never sent a second time** |

   A Mac known only through another Mac is read only: there is no way to ask it. So is one whose app is closed though its
   terminals still run (0024): the row needs the app, not the daemon (`HostCatalog.otherMacs`).

   `rev` is taken when an edit begins, not when it is sent. A form that was refused says what the other person changed and
   may then be saved over it, by the person who has now been told.
   **The same holds for a job of this Mac** (the person, 2026-12-26): an agent changes jobs over the Control API while their form is
   open. The form sends the job as it was opened on, and main (`CronService.update`) refuses it with the job as it is now, in the
   same words. Judged by what would be saved, not by what the form sends: a job made to wake a bot loses the bot it belonged to,
   and that is asked about; one only paused meanwhile stays paused and is saved at once. What was said stays on the form until the
   person changes a field. What gives no `seen` (Pause on a row, the Control API) is not asked.
   **Reading an inbox request is the one edit that is repeated:** it counts here at once and is told to its Mac until that
   Mac's copy says read (`inboxReadsElsewhere`), with the time the request had when it was seen instead of `rev`. Marking
   twice changes nothing, and a Mac that was off must not ring again for what the person has dealt with.
   The check beside an unread request calls the same `markInboxRead` as Mark as read. The request moves
   straight to Read without changing the selection or draft. Below 150px of usable width the checks disappear
   and the person can open a request and choose Mark as read. On the Mac, Clear read sits to the right of
   Read (n) or wraps below it. The first press shows Click again without moving the button or the rows
   below it. The tooltip and accessible name say Click again to clear. The second click of a double-click
   and repeating Enter do not count. After three seconds a press starts a new confirmation even if the
   timer is late. Confirmation also ends on blur or when this window receives a change to the read list.
   The main process batches updates from other Macs for 50 ms. A separate press within three seconds
   uses the existing Clear read action, which removes every request marked read when the main process
   handles it, including those hidden by a filter or not yet shown as read in this window.
   Like opening a row or checking it on a phone, a click as
   the list shifts acts on the request now under the pointer, and a checked request stays in Read (n).
   A mouse check keeps input focus and only the first click of that double-click counts.
   A keyboard check focuses the list. Pressing Enter again does nothing, even if the save failed.
   Down goes to the row at the checked position or the last visible row if that position is gone.
   Up goes to the last visible row.
6. **Notices are the exception: every Mac delivers, each into its own sessions.**
   - The Mac that makes a notice sends it to each chosen Mac **directly**, under one notice id. It is never passed on by
     a third Mac: a notice is typed into an agent's input, and anyone holding a token can put a row of another owner
     into the exchange (backlog «다른 맥 목록 교환 — 토큰을 가진 누구나 …»).
   - One Mac listed under two names is one Mac: sending goes by the Mac's id, and a Mac that already has the id
     changes it instead of adding one.
   - A session is typed into by one Mac: **the one it runs on**, whoever opened or shows it. (The first build let the
     Mac that opened a session type into it, told by names; an app updated in between, a renamed Mac or a host switched
     off made two Macs type — review, 2026-12-23.) A host that does not list such a session («Sessions from other Macs»
     off) leaves it out, and the making Mac's list says so.
   - An app before this change cannot take a notice. The making Mac then types into that host's sessions as today, and
     keeps doing so until the host is known to take notices; the notice it then sends names the sessions already
     reached, so an updated host does not type it again.
   - A Mac that is off gets the notice when it answers, while the notice lasts. What ended or was removed meanwhile is
     not sent as news — that would need this Mac to remember it for as long as the other is off. On first contact, and
     when something it was told of is gone, a Mac gets the list of the notices it should have and sets the rest aside.
   - Copies are kept apart from a Mac's own notices (`noticeCopies`), so an older app started on the same file does not
     type them.
   - Session folders differ between Macs, so a notice for a folder is for this Mac only.
   - A copy whose own Mac cannot be asked can be ended on this Mac alone; a newer version of it does not start it again
     here.

## Checklist stars across versions

The owner stores `starred`. A star changes only `rev`, so an open title, tag or deadline edit keeps its `headRev`. A star alone needs no revision. A mixed edit still checks `headRev`. An unstarred list keeps its previous revision format. If a relay drops the field, keep the last value with `starPending` until an owner advertising `shared.checklistStars` can restore it at the same version and revision, including `false`. Check support separately from tags and refuse the whole edit on older owners.

## Item deadlines across versions

An item's `due` is in its item revision only when it has one, so items without keep theirs. An older app sends only the
fields it changes, so its edits leave a deadline alone. It drops one it is sent and still answers OK, so the owner's
`checklist-item-due` feature is read before each write of one.

**Between Macs a deadline travels beside its item, not on it.** An older app passes an item on without the field and with
its version, which then counts as held: no later exchange brings the field. Asking the owner again from before the first
gap, as tags and stars do, does not end when that gap is more than one exchange away, and never reaches a Mac behind a
relay. So `shared.dues` is an exchange of its own: `{ kind: 'checklist-item-due', id, due }` for each item that has one,
versioned by the owner's counter, with its own `holds`, pages, «gone» marks and limits — a second `SharedItemStore`.

- An older app neither reads nor sends `dues`, so nothing is ever counted as held through it. Items pass through it as
  before. Once it is updated, what it lacks is asked for and passed on; the owner changes nothing.
- A deadline taken off is a «gone» mark, as a removed item is. One that does not read is left out, never «taken off».
- They are kept in `shared-items.json` under `dues`. An older app that writes that file drops them: they are asked for
  again, and an owner's own start over above its counter, so no old one comes back.
- An owner that went back to an older app says nothing of its deadlines, itself or in its whole answer: they are asked of
  the other Macs, though its items are read from it, and the copy's stay on screen. Only `null` takes one off.
  No deadline is edited on such an answer: pressing one says the owner's app is older and reads the owner again.
- What is shown is the last deadline heard of. Another Mac's item is edited only as its Mac gave it whole, never from the
  copy, so no revision is needed on the deadline.
- On this Mac the field sends the deadline it was opened on, and main refuses when the item has another one by then.

**A question marked read goes the same way** (2027-01-01): `{ kind: 'checklist-item-read', id, ask }` in `shared.dues`, for an
item that asks. `ask` names the question, so a mark that comes with a newer one does not count for it. It is not in the
item's revision: an answer written meanwhile is not refused for it. An app that knows deadlines and not this kind leaves it
out and counts it as held; once updated, its file says it does not hold that kind and everything is asked for again. A Mac
behind such a relay keeps the question unread until the next change of it.

A page can bring new items before the marks of those they replaced. One owner may have twice `SHARED_ITEMS_MAX` live here
until the next page; with the limit itself, the new ones were dropped and counted as held.

## 2026-12-28 · Checklist tags across versions

The owner includes normalized [tags](0015-session-role-and-tags.md) in the title revision and the
removal revision. Empty tags leave the old revisions unchanged. A tag edit does not invalidate an
item edit. Only an explicit `tags` array replaces tags, including on a repeated creation. A client
that knows only title and deadline cannot clear them by saving either.

The owner masks tags in a copy and the reader masks them again. The editor works from the owner's
whole answer. A missing array means support is unknown. Check the owner again before sending any
change that includes tags, even a rename with tags, because an older owner can accept only the rename
and report success. A direct host call checks the owner's `checklist-tags` feature first. The usual
single write and read-back rules apply.

An older relay may forward the right version with the tags missing. Keep the last tags for display
and mark them as pending. When meeting the owner that supports tags (`shared.checklistTags`), request
changes from just before the earliest incomplete row. Accept the owner's tags on that same version
and revision, including a known empty list. A relay cannot replace a complete row at the same version.
The normal exchange uses no additional requests or ssh calls at 2, 5 or 10 Macs. In an otherwise
unchanged round the capability adds 21 JSON bytes each way per directed connection (84, 840 or
3,780 bytes for a fully connected group). A changed checklist carries up to eight 32-character tags.
A tag write needs one extra read of its owner, independent of group size. Revisit the replay if large
groups regularly move through relays that discard tags.

## Slices

| # | Slice | Must be proven |
|---|---|---|
| 1 | Kinds in the exchange, the one way to ask an owner, `rev` | An older app sees sessions only; an edit is sent once whatever happens to its answer; measured load below |
| 2 | Notices | A session visible on both Macs gets a notice exactly once; an off Mac gets it late; release |
| 3 | Autocron: listed, paused, run, edited, made and its runs opened from any Mac | A job runs on one Mac only, with copies of it on the others; «Save & run now» runs it as it was saved or not at all |
| 4 | Checklists: paged, checked, added to, renamed, assigned and answered from any Mac; a Control API or MCP call that names a list only another Mac has goes there (a list here wins; two owners with one title: refused, choose) | Two people changing two items both stay; an edit begun before someone else's is refused; a cut or masked text is never written back |
| 5 | Loops: seen, made, started, restarted and removed from any Mac; main starts a loop's terminal with no Loop page open (`LoopLauncher`) | Never two agents in one loop; a command is typed into a shell only, never into an agent; a removed loop leaves nothing running |
| 6 | Inbox: asked on one Mac, in the bell of every Mac; opened, answered, read and cleared from any | Read on one Mac is read on all, on an off Mac once it answers; one asked again since it was read stays unread |

Not in this: running a job for a Mac that is off, moving a job between Macs, a server, the phone (a backlog line a slice).

## Load, worked out before building (2026-12-23, the three Macs' real data)

| Mac | Jobs · checklists (items) | Copies |
|---|---|---|
| First Mac mini | 15 · 6 (172) | 90 KB |
| MacBook | 6 · 32 (198) | 47 KB |
| Second Mac mini | 1 · 0 | 1.5 KB |

| Macs that all list each other | 2 | 5 | 10 |
|---|---|---|---|
| Once, at the start | 90 KB | 0.9 MB | 4 MB |
| A 10 s round in which each Mac changes 1 KB | 2 KB | 20 KB | 90 KB |
| More requests or ssh | 0 | 0 | 0 — the same exchange |

Measured after slice 1 (T883: Macs in one process that all list each other, with the counts above in turn; items only):

| Macs | 2 | 5 | 10 |
|---|---|---|---|
| Once, at the start | 0.2 MB | 2.1 MB | 12 MB |
| A 10 s round in which each Mac changes about 1 KB | 3 KB | 24 KB | 101 KB |
| A 10 s round in which nothing changes | 0 | 0 | 0 |
| More requests or ssh | 0 | 0 | 0 |
| Main process a round, busy (with 20 sessions a Mac; without items 0.1 · 0.6 · 2.2 ms) | 1.9 ms | 3.8 ms | 7.6 ms |

The rounds are as worked out. The start is two to three times the estimate: in the first two rounds each Mac is also
pushed what it has just read itself. It happens once per pair of Macs and is left so. The first Mac mini's own copies
are 89 KB (15 jobs, 176 items, 15 inbox requests), made in 9 ms after a change, at most once a minute without one.

## Consequences

- A Mac that is off holds its jobs back, and its checklists cannot be checked. That is said on the row.
- A copy holds other Macs' checklist and job texts on this disk (0600, masked), as it already holds session names.
- The exchange still trusts whoever holds a token. A false row can mislead a list; it cannot run a job or type a notice,
  because neither reads copies.

## Reversal

- Wrong if people need an item changed while its owner is off (a checklist on a trip, say): then checks need an
  original on every Mac and a merge rule per field.
- Wrong if jobs must survive an off Mac: then a job needs a list of Macs allowed to run it and an agreement on which one
  does — not a second owner.
