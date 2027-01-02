---
description: When renaming a host-owned session from another Mac, changing its role, tags or memo, or deciding which Mac supplies its AI mark, folder and parent
authority: Ownership and synchronization of session metadata for the host's own terminals shown on another Mac
status: active
owner: maintainer
last-reviewed: 2026-12-28
---

# 0029. The host app owns the name, role and tags of its own sessions

## Context

[0018](0018-remote-sessions-over-ssh-and-tmux.md) gives the Mac that starts ssh a local session
record. [0024](0024-host-keeps-serving-what-runs-on-it.md) slice 3b gives two apps a view of the
same session ID. The host can keep working when the viewer goes away. Its daemon remembers the
name at spawn, while its app accepts later edits. Reading the daemon again cannot recover those edits.

On two Macs running 1.56.0 a test session had different names, roles and tags after edits on
opposite Macs. The viewer showed a user session even though the host showed an AI session.
Writing both stores independently would leave two answers after a dropped connection.

## Decision

For a row with `remote.hostOwned`, use the owning app's record. Keep ordinary local sessions,
ssh + tmux, and terminals opened here on another Mac (slice 3a) on their existing paths.

- The daemon still decides which rows exist. On its ten-second poll, use one asynchronous Control
  API list per active host with live sessions. Accept only matching local-to-host records by
  destination and ID. Keep the last confirmed name, role and tags when the list is missing
  or incomplete. Ignore a role unknown to this version and still take the other fields. Only changed
  rows reach the store and windows.
- Forward a rename or a role/tag edit through [0005](0005-ai-control-api-local-http.md) to the
  enabled host. Read back the same ID after the host accepts the edit. Display its saved values,
  including normalization and cleared fields. Skip that ID in any list read overlapping the edit.
  Send edits for one session in order, including readback. An earlier failure leaves the next
  edit free to proceed after checking the destination again. Reject a second hop. Explain a failed
  edit in the window and never save it locally. A lost reply may mean the host saved it, so the
  next poll reconciles the row.
- Who sent a message is the owning app's record too (2026-12-23): its API typed it. A viewer asks for that session's
  senders while its Chat is being read (`GET /v1/sessions/:id/api-inputs`) and joins them with its own. The viewer waits up to
  two seconds for the first lookup before showing newly arrived turns. If it is still waiting, the viewer shows the snapshot
  with the sender records it already has. Hashes, times and sender names cross; the words do not.
- The memo is the owning app's too (2026-12-23, report c4dcf724), for every session that runs in a host's daemon, those
  opened from here included. The poll's rows carry it (`sharedMemo`); an edit goes at once to the host's
  `POST /v1/sessions/:id/memo` with the pages it was written from. A memo is words nobody may lose, so unlike a name it is
  saved here first: while the host does not answer it waits, the memo says so, and it goes at the next poll that answers.
  When both Macs wrote, pages changed on one side take that change, and a page changed on both keeps the host's words with
  this Mac's as a page after them. A host too old to share memos leaves this Mac's own memo in place, and the memo says so;
  after its update the two are joined the same way. Words typed as the session is ended here stay with this Mac's copy as not
  sent, also while the end waits (0036): Undo sends them, and else they go when the session shows here again. `HostMemos`
  holds these rules. When the words last changed goes along both ways (2027-01-02, for the Memos tab's Sort): the host's time
  counts, words written while it was away keep the time they were written, and words that changed on a host that does not
  say when have no known time. Words written here keep the time they were written, also when such a host sends them back.
  Three times are not the time of the typing: two memos joined into one get the time they were joined; an edit sent by an
  older app, which does not say when, gets the time the host received it; and between two Macs whose clocks differ, a time
  still to come counts as the time of receipt, while one that is behind is taken as it is. A memo so long that its time
  would take it past what the host reads of one call goes without it, and counts as edited when received.
- Only the app on another Mac may call that route. The person put memo writing by an AI on hold (2026-10-27), so a direct
  call, another client name, and a memo route passed through `/v1/hosts/:host/api` or `host_api` are all refused with
  `403 memo_not_writable`. The client name is self-reported: this keeps the promise to callers that say who they are, and
  the API token remains the boundary. An older app on the calling Mac does not know the route and passes it on.
- [0006](0006-control-api-reaches-every-session.md) makes the AI mark visible to the person.
  Show a mark from either Mac. Keep the host's mark separate so a host release cannot cancel a
  local wait and a local release cannot hide an AI still connected on the host. Keep the time of
  the last confirmation in memory. Clear unconfirmed host marks at startup, when a host is disabled
  or removed, and on the first poll after 30 seconds without confirmation, even if the daemon
  cannot answer. Only a fresh host record restores the mark.

### Relative file links (2026-12-28)

A host-owned session opens on the viewer under a local workspace. Only the owner knows
which project a relative link names. Its metadata poll supplies `fileCwd` for its own sessions.
The viewer accepts a normalized absolute path up to 4096 bytes without control characters.
It keeps the folder in main memory for the matching host and session, solely to resolve Chat
file links. The session shown in windows, feedback and the catalog in [0030](0030-every-mac-shows-every-macs-sessions.md)
stay free of that path. The viewer keeps the last confirmed folder through a failed poll or a
poll that skips the session during an edit. An accepted list replaces the folder or clears it
when the row or a valid folder is absent. Closing the session, removing the host entry or
changing its destination discards the folder. A replacement entry at the same address can
supply a fresh folder on its next poll. The conversation, protected names, real path and
phone roots still decide access under [0010](0010-phone-reads-only-what-the-chat-names.md) and
[0026](0026-browser-tab-in-its-own-partition.md).

No extra requests or SSH calls. With every Mac polling every other Mac and one local session
per Mac, a 40-byte folder without escapes adds 53 bytes per response. At 2, 5 and 10 Macs that
adds 106, 1,060 and 4,770 bytes per round respectively.

## What stays local

| Observed on the pair | Reason |
| --- | --- |
| A custom session folder on the host appeared under the host's name on the viewer. | Folder IDs belong to each sidebar. Slice 3b groups by machine and preserves later local moves. |
| The opener appeared on both Macs. A separate parent added with `--parent` appeared only on the host. | [0020](0020-reaching-a-session-is-not-a-relation.md) and 0024 carry the opener once when both endpoints exist. Copying later edges would undo local dismissals and could create cycles. |
| Closing on the host removed the viewer's row on the next daemon poll. | Closing on the viewer detaches and dismisses the row. The host alone ends its terminal. |

### Session pins (2026-12-28)

A pin orders one Mac’s sidebar and Work list. A host poll cannot change it. When a daemon stops listing
a pinned session, the viewing app remembers its ID and the host’s known names in `awayHostPins`. For a
terminal another Mac opened on this Mac, `awayForeignPins` records its ID and the opening Mac’s name.
Each list holds the last 500 pins because a daemon cannot say which missing sessions have ended for good.
The ordinary adoption rules still decide which sessions to show. A matching row takes back its pin on
opening. Closing a row here leaves no pin to restore. T1920–T1922 exercise these paths.

Keeping pins local adds no host requests, SSH calls or bytes per poll with two, five or ten Macs. Revisit
this if the person asks for one pin order across all Macs.

## Consequences

The viewer needs an enabled CLI Manager host entry and SSH access to the host's Control API.
The viewer's own listener only serves incoming calls. With that listener off, the app can still
read and edit through SSH, but it reads the host credentials afresh for each request.

Each host with live sessions costs one `ssh -W` request every ten seconds even when the window
is in the background or the Bots section is hidden. Each edit costs two requests over SSH,
a memo's save one. The compact list has memos since 2026-12-23 and file folders since 2026-12-28.
Older hosts ignore the view parameter and return full session records. The viewer uses only the
listed fields. No daemon restart or protocol change is needed.

T481 exercises two Electron apps, SSH failures, each API switch and the memo both ways; T973 has the memo's rules. T590 covers stale reads,
sequential edits, unfamiliar roles and host mark expiry. T691 counts bot list requests separately.

## Reversal

Revisit this choice if a host must accept edits while its app is closed. The daemon would need
durable, versioned metadata and an edit protocol that the host app also uses.
