---
description: When changing which files a phone may read, the protected list, what a view-only device may open, which file names the phone's `@` menu lists, or how the phone's file panel opens and closes
authority: Rationale for the phone's file routes — the chat's links as the grant, the eight steps, the protected list and who is left out
status: active
owner: maintainer
last-reviewed: 2026-12-04
---

# 0010. A phone reads only the files its chat names

## Context

Agents answer with paths: a capture, a report, the line of code they changed. On the phone those paths were words
(`openFile` did nothing), so a person away from the Mac could not see what the agent made. A phone that can type
can already run `cat` in the terminal; a door for reading files adds no power to that device, but it is a door that
answers with bytes, it stays open while the phone connection is on, and what it answers is what a prompt injection
would ask for. So the question is not «can this be done» but «which path is it allowed to name».

Measured on this Mac (220 sessions, 11-07): the chats named about 3,456 paths; 1,418 of those files exist, 1,302 in
home, 116 in the temp folder, none elsewhere. 2,037 (59%) no longer exist. 6 of the 1,418 (0.4%) hit the protected list.

## Decision

- **The grant is the chat's own links.** `mentionedPaths` (`ChatView/chatMentions.ts`) walks the parts the screen draws
  with the functions that draw them. A link the phone shows cannot be refused for not being named, and a path the
  person never saw as a link is not a way in. Worked out afresh for each request (median 0.14 ms a session): there is
  no list to keep in step.
- **A Dock row grants its own file, and the phone names it by key.** `dock=<key>` (`dockFileSource`): the list gave the phone an
  opaque key, main alone turns it into a path, and step 4 allows that one path. The other seven steps run on it as on any other.
  A deleted row, a link row or a key that is not in the list opens nothing. A row's session lends its folder to step 6.
- **Eight steps, the first refusal ends it** (`phone/phoneFiles.ts` `openGrantedFile`): role → `Sec-Fetch-Site` →
  well-formed absolute path, `..` gone → the source grants it → `realpath` → inside home, temp or the session's folder →
  not on the protected list (both the asked path and the real one) → opened non-blocking and a regular file.
  Step 4 comes before the disk, so nothing tells a phone what exists that it was not given.
- **Native `realpath`, comparing in lower case and composed form.** `~/.SSH` is `~/.ssh` on a Mac disk; the JavaScript
  `realpathSync` hands `~/.SSH` back unchanged and it would slip past a case-sensitive list.
- **Symlinks are not refused; they are judged by where they lead.** Ordinary links exist (`~/.claude/skills → ~/skills/…`).
  `report.png → ~/.ssh/id_rsa` fails at step 7.
- **Devices that can only watch get no files**, no links either: a tool's file is already in the chat, but a file only
  mentioned in words would become newly readable. Lifting this is one line.
- **The bytes cannot act as the page.** `CSP: sandbox`, `CORP: same-origin`, `no-store`, `nosniff`. Only pictures are
  `inline`; everything else, HTML included, is `attachment`. Owner devices come in with no cookie (serve's headers), so
  `SameSite` protects nothing here — `Sec-Fetch-Site` and CORP do. A document in a sandboxed frame cannot reach this route
  for the same reason.
- **Asynchronous, all of it.** Main draws every terminal's output; a slow disk must not stop it.
- **The panel lies over the chat.** It does not replace it: scroll and draft stay. Opening adds a history entry with the
  **same address**, so the phone's Back closes it, a file's path never lands in the browser's history, and `PhoneApp`,
  which reads its route from the address, sees nothing change.

## Consequences

- A protected name costs a trip to the Mac even when it was harmless: a Keynote `.key`, a `credentials.md`.
- The masking on text (`maskSecretLines`, `joinLines: false` so line numbers stay true) is a courtesy, not a boundary:
  pictures and downloads are not masked, and a downloaded file stays on the phone.
- A link stays even when its file is gone (59% today). Tapping says which path was looked for. Checking ahead would
  mean asking the disk for every link drawn.
- Not covered: the typing device itself (it has a terminal), a link swapped between `realpath` and `open` (only a process on
  this Mac can, and it can read the file directly), hard links, a secret file whose name is not on the list.
- A tool output read whole (`Show all`) holds links the turns do not: `ConversationService` remembers those paths per
  output, in memory, and counts them only while that tool is in the chat (a `/resume` or a rewind takes it away). After a
  restart, a page still showing such a link is refused until the output is read again.

## Reversal

- If people want to browse their files from a phone: drop step 4 for a folder picker. That reads everything off the list
  in home, so it needs its own decision.
- If a watching device needs files: the role check at step 1, and `canOpenFiles` in `SessionScreen`.
- If a video should play in place: range requests on the raw route (there are none; `<video>` needs them).

## Amendment 2026-12-03 — the `@` menu lists file names

The person, 2026-12-03, on the phone gap list: 「나머지는 맥북이랑 동기화 된다고 보면 되고, 추천대로」 — the
recommendation being: `@` finds files by **name only**, the protected list left out. Until now the phone's `@`
listed nothing (`searchFiles` was an empty array from the first day).

- **Names, not bytes.** `GET /api/phone/chat/<id>/files?q=` (`phone/phoneMentions.ts` `phoneFileNames`) answers the
  relative paths under the session's folder whose name or path holds the query — the Mac's `@` search, the same
  folders skipped (`.git`, `node_modules`, `dist`, … and every folder starting with a dot), the same 30 results.
  Nothing reads what a file holds. The folder is the stored session's (`cwd`, else its workspace's), never the request's.
- **The protected list applies to the list too**, on the name as the folder names it and as the disk does: `.env`
  (not `.env.example`), keys, credentials, a secrets folder, `.git/config`, the home folder's key stores, this app's
  data folder. A link is listed only when it leads to a file inside the session's folder that is not on the list; a
  linked folder is never walked. Not every dot file is on the list (`.gitignore` is not): the list is step 7's, unchanged.
- **Bounded**: 20,000 entries looked at and 2 seconds per keystroke at most (the Mac's search has no bound); past
  either the menu shows what was found so far. Names come back composed (NFC).
- **A view-only device gets an empty list**, as it gets no files. Another site's page gets 403 (`Origin`,
  `Sec-Fetch-Site` — the file routes' rule; the server checks the origin of writes only).
- **Putting a name in the box grants nothing.** Opening it is still step 4: the conversation must show the path as a
  link. A message the person sends with `@path` in it is a user turn, and if the chat draws that path as a link it is
  then named — what a typing device could already do by typing the path.
- The `@` «Sessions» group (`…/mentions?q=`) is the Mac's (`sessionMentionsFor` over the stored workspaces,
  relations and recently viewed ids): every stored session, as the Mac's menu lists them — names and short ids,
  not files.

## Amendment 2026-12-04 — a picture the person attached is drawn in their bubble

fb-1204 1c521ddd: the Chat draws a picture the person attached (`@<the app's attachments folder>/….png`) as a
thumbnail instead of the «Attached image» chip. On the phone that picture is a file of the Mac, so it takes this
decision's road and no other: `/api/phone/chat/<id>/image?ref=attachment:<path>` goes through `openGrantedFile`
(`phoneAttachmentImage` — the conversation names it, drive only, from the page as the file routes check it), must lie
in the attachments folder (as on the Mac — any other picture the chat names stays a chip) and be a picture, and is held to the phone's picture limit (`PHONE_IMAGE_PREVIEW_BYTES`, 10 MB) — over it, or refused at any
step, the answer is `{ image: null }` and the bubble keeps its chip. A view-only device keeps the chip. Nothing new is
granted: it is the same file a tap on the chip already opens in the file panel.

## Amendment 2026-12-27 — a file named by a session on another Mac

A tap in a remote chat asks for one file. When a phone connected to one Mac reads a session on another,
the same path on the first Mac can point at somebody else's work. The phone never gets the desktop
preview's copy or permission to read its folder.

- A device that can type sends `POST /api/phone/remote-file` with the session, the link and whether
  to open a document. The existing phone access, origin and page checks apply on open and on raw reads.
  Frame navigation uses the grant saved at open, as in [0011](0011-phone-documents-in-a-sandboxed-frame.md).
  A watching device sees plain text. Remote `@` search stays empty.
- `RemoteFiles.fetchPhone` gets the destination and folder from the session. It checks
  `ConversationService.remoteMentionedPaths` before any file SSH request. An unmentioned path gives the
  same refusal whether it exists or not. SSH with tmux, daemon sessions and host-owned sessions use
  this same route. Without a recorded remote folder only absolute and `~/` paths can be resolved.
  A failure never falls back to a local path.
- `phoneHostRead` uses Python 3 on the host. The probe reports the host's home and real home, the
  resolved file, moved protected locations, matching home, temp or session roots, and file identity.
  On macOS it checks for developer tools before running the system Python to avoid an install prompt.
  The host also returns the spelling on disk from `F_GETPATH` on macOS. Other hosts use the resolved
  spelling. Older versions of Python on macOS use command 50 when the constant is missing.
  Only a missing or unexecutable Python, including missing developer tools for the system Python,
  triggers the Python notice. Other abnormal exits give a read error.
  The phone checks roots first, then protection on requested, resolved and stored names,
  then regular file type and the 64 MiB limit. If permission to get the stored name is denied,
  the available names still decide folder and protection refusals before the read error. No copy starts.
  A second SSH request checks the probe again, walks the resolved path without
  following new links, opens nonblocking, and verifies the descriptor and the path before and after
  the bounded read. Changed results are discarded. A host without the helper runtime cannot serve a file.
- `PhoneRemoteFiles` holds the bytes in memory for at most 30 minutes, eight files or 128 MiB across
  the server. Each random address grants one file for the paired device ID or the Tailscale owner's
  login. The owner's address can change between IPv4 and IPv6. Owner API calls still require a valid
  tailnet address. Every request checks the session and host and resolves the link again. The link
  must still point to the path recorded at open, even after a folder update. Opens and raw reads
  check the conversation each time. Frame GETs for one address can share one conversation check
  for three seconds from its start. A negative answer removes the address.
  Disconnect, session removal and switching the phone server off cancel transfers and discard grants.
  The server accepts two concurrent fetches, one per owner. Previews (frames and inline images)
  and downloads each have four slots, two per owner, sharing the same snapshot store. Removing
  a snapshot stops its previews. A stalled response gets ten seconds to make progress. A busy
  open or picture offers Retry.
  File events contain kind and size on success. Refusals for protected, outside or unmentioned paths
  record the reason alone. Text previews use the same masking and preview limits as local ones.
- HTML uses [0011](0011-phone-documents-in-a-sandboxed-frame.md)'s sandbox, bridge and Send sheet.
  Only the document itself loads. A note warns that pictures may be missing. A line link shows source.
  The phone displays the Mac label it already has. Both panels leave the chat and its draft mounted.

The protected list is one for this Mac's files, another Mac's files on the desktop and the phone's remote files. Names are
compared more widely for a refusal than for an allowed root, so the wider comparison can only refuse.

The cost is two SSH requests per successful tap and bounded memory on the connected Mac. A report
that needs adjacent assets must embed them or be opened on its Mac. Reverting this change restores
plain text links on the phone. No saved settings or host installation need to change.
