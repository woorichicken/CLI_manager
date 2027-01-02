---
description: When changing how a phone reaches the app (Settings › Phone), who it lets in, whether a phone may resize a terminal, or what a phone may do with bots, the inbox, Autocron jobs, Work or starred messages
authority: Rationale for the phone connection's separate server, its access rule, and the Mac-size terminal
status: active
owner: maintainer
last-reviewed: 2027-01-01
---

# 0009. A phone reaches the app through a second, opt-in server — never the Control API

## Context

The request: see the sessions running on this Mac from a phone (the Mac's own sessions, not new
ones), read their chat, answer a question card, type a few keys, and be told when an agent needs
you. Tailscale already runs on the Mac and the phone. The person's worry, in their words: "the Mac
becomes a server — is that all right?"

Everything a phone needs already lives in main: the ptys, their history (the screen mirror,
[0008](0008-terminal-history-lives-in-main.md)), status, and the Chat view's data
(`ConversationService`). What is missing is a door and a page.

## Decision

- **A second HTTP server, not the Control API.** `src/main/phone/PhoneServer.ts`, off by default
  (Settings › Phone), bound to `127.0.0.1` on its own port (47830). It knows a fixed set of routes —
  the session list, one session's chat, one session's terminal socket, alerts, pairing, the files a
  chat names ([0010](0010-phone-reads-only-what-the-chat-names.md)), a document's sandboxed frame
  ([0011](0011-phone-documents-in-a-sandboxed-frame.md)), the Artifact Dock's list (read only; the
  extension's order, untouched), and (when
  the Mac shows the feedback widget, `drive` devices only) the feedback relay — and
  nothing that creates a session or resizes a pty. `drive` devices may rename a session (0a4bdfff),
  end one (f683eafe) and write its memo (see the amendments below) through the Control API service's
  own rename, close and memo write, nothing of their own. The Control API port is never forwarded:
  its token opens every session and a phone would have to carry it. The phone server calls the same
  `ConversationService` functions the Electron IPC handlers call, in the same process.
- **Reached through `tailscale serve`, which the person runs.** Settings shows the command and the
  one that undoes it; the app never runs either, nor `tailscale funnel`. A Funnel request (the
  public internet) is refused whatever it carries.
- **Who gets in.** A request whose `Tailscale-User-Login` equals this Mac's own login (read from
  `tailscale status --json`) and whose `X-Forwarded-For` is a tailnet address — serve writes both
  and strips any copy the device sent. Everyone else pairs: a six-digit code shown on the Mac,
  ten minutes, five tries, a token in an HttpOnly cookie, only its hash on disk (0600). A paired
  device can type or only watch; the list is in Settings with a disconnect per device. The rules
  follow ovis `server/access.ts` / `devices.ts` (MIT), without its shared token, open mode or relay.
- **The phone's terminal is the Mac's size.** It draws the mirror's snapshot at the pty's size and
  shrinks it to the phone's width (zoom and pan to read). The server takes only `input` messages on
  that socket — a resize is answered with an error — so a phone never makes the agent repaint at 40
  columns. That width change is the cut-off case the engine test could not fix
  (`plan-ovis-1103/engine-test/report.md`); ovis, which resizes to the phone, would have hit it.
- **The phone attaches like a view, without making the Mac wait for it.**
  `TerminalManager.attachRemote` follows invariant 6 (flush, hold, snapshot, then later output only),
  but the server confirms at once and keeps the order itself — a phone on a slow network never holds
  the Mac's own output.
- **One page, two entries.** The phone page is a second Vite entry of the renderer (`phone.html`)
  and renders the desktop `ChatView` with a fetch + WebSocket `ChatTransport`. The server serves
  phone.html and only the chunks Vite's manifest says it loads.

## Amendment 2026-11-23 — the phone may end a session (f683eafe round 2)

The person, asked whether the row's ⋯ menu should end a session: 「나는 넣었으면 좋겠고」
(«I'd like it in»). The phone's row menu has «End session»: a sheet names the session and says the
terminal closes and the session leaves the list, Cancel focused, End in red. End sends
`POST /api/phone/end/<id>`; main calls `ControlApiService.closeSession` — the same close the Control
API's `DELETE /v1/sessions/:id` uses, so the pty is killed and the sidebar row, the store, the
relations, the inbox entries and the phone's alert memory for it (`PhonePush.forgetSession`) go the
same way; nothing is handed over. `drive` devices only (a view-only device has no menu, and the route
answers 403), the Host/Origin checks as every POST, and a device disconnected while the request was on
its way is refused (401). Creating a session from the phone stays out.

The open sheet follows the latest list row. For every session it sends `confirmedLoss`: `null` first, then the loss kinds already shown. The Mac decides which sessions to check: not a bot's, one that runs on another Mac, one another Mac opened here, or one whose terminal has ended. For the rest it answers 409 before discarding queued Chat messages or a terminal draft, and the sheet asks again. A second tap covers the loss kinds already shown. The draft check skips a confirmed shell and reports when the Mac could not check the terminal screen within 2.5 seconds. Older pages omit this field and keep their original End behavior.

Two differences from the Mac's own close, on purpose:

- The Mac asks «Terminate running processes?» when the pty has child processes. The phone cannot see
  the process list; it has the list's state instead, and the sheet adds one line when the session is
  at work («Claude is still working — it will be stopped.») or waiting for an answer («… is waiting
  for your answer — ending drops the question.»). An idle shell with a background job ends without
  that line. While the session's host is not connected, both lines say «it may keep running on <host>»
  instead, and so does the Mac's own question (T2243): the end may never reach the host.
- The row leaves the Mac's sidebar with no click at the Mac, so the sidebar shows a line at its
  bottom, «Ended from phone (<device>): <session>» — the paired device's name, or the Tailscale login
  it came in with. It says «Closed from phone» of a session that only left this Mac's list and goes on, not of one whose program had ended. With the sidebar closed there is no line (the session is gone either way).

## Amendment 2026-12-02 — the phone may write the memo

The person, 2026-12-02: 「메모 적기 등 안되는 부분들이 있어서 불편한 부분들이 있음」 («writing a memo and the
like don't work, and that is inconvenient»). The memo panel (📝 on the session screen, ⋯ → Memo in the list)
writes as well as reads, on a `drive` device: tap the page to type; it saves itself after a pause, and when
the page turns or the phone locks (sent with `keepalive`). Closing with text not yet on the Mac sends it
first and closes once it is there; if that save fails the panel stays open with «Not saved», and × then
closes. New page and Delete work as on the Mac (a page with text asks twice).
📝 and ⋯ → Memo are there on every session for a `drive` device, so a first memo can start on the phone; a
view-only device keeps the read-only panel and sees 📝 only where a memo exists.

- **The route.** `POST /api/phone/memo/<id>` `{ pages, revision }` — every page, first page first. `drive`
  only (403 `view_only`), the Host/Origin checks as every POST, bounds (100 pages × 100,000 characters,
  2 MiB body → 413), and the device asked again after the body arrived (401). Main stores it through
  `ControlApiService.setSessionMemo` — `memo` is page 1, `memoPages` the rest, as the Mac's own pad stores
  it — and the session's `updated` event carries `memoWritten`, so a pad open on the Mac shows the new
  pages without a click. The event log records `phone-input` «edited the memo», never the text. No AI mark.
  The Mac's own IPC (`update-session-memo`) is unchanged.
- **Conflicts.** `GET` returns a `revision` of the stored pages — a hash keyed with a random secret held in
  main for the run, so a phone holding masked pages and their hash cannot test short secrets against it.
  A write on an older revision is refused (409 `memo_changed`) with the pad as it is now; the phone shows
  «Changed on the Mac» with Load Mac's and Keep mine (the same pages again on the new revision). One gap
  stays: the Mac's pad sends a typing pause later (500ms) without a revision, so while the person types on
  the Mac the Mac's save lands over the phone's — **in that window the Mac wins**, and a pad that is about
  to save does not take the phone's pages either. The phone is told: see «Both ways, live».
- **Both ways, live** (2026-12-03, the person: 「서로 메모는 동기화가 가능해야지」). Phone → Mac is the
  `memoWritten` event above. Mac → phone: the open panel reads `GET` again every 2 seconds while the page
  is in front (and at once when it comes back); closed or in the background it asks nothing. A read never
  replaces text the Mac does not have — unsent text brings «Changed on the Mac», as a refused save does;
  the page being typed in (focused) or a composition waits until it is left; a read that left before a save
  came back is dropped, so it cannot put the old revision back. When the Mac's own save lands over what the
  phone just saved (the window above), the phone keeps its text on screen with «The Mac saved over your
  last change» — Keep mine puts it back, Load Mac's takes the Mac's (`judgeMemoPull` in `PhoneMemoPanel.tsx`).
- **Masked text is never written back over the Mac's.** Lines leave the Mac through `maskSecrets`, so the
  phone holds `[REDACTED]` where a secret was and `~` where the home folder was. A write is rebuilt against
  the pad it was made on (`src/main/phone/phoneMemo.ts`): a page sent back exactly as shown is the Mac's
  page again (by place, then by order — so deleting or adding another page does not lose it). A page
  where masking hid a secret (`hidden` in the GET) is read-only on the phone — «This page hides a secret —
  edit it on the Mac» — and cannot be deleted there; a page is masked whole, so a private key's body goes
  with its BEGIN line. On a page the phone changed, only lines masked for the home folder or the account
  name come back: one left as shown is the Mac's line again (`~/…` back to the full path, preferring the
  line at the same place on that page), one the phone edited is stored as typed, `~` and all. No secret is
  ever put back line by line, and a changed line that still carries the mask is refused (409
  `hidden_text`, nothing written) — so `token=[REDACTED]` typed on another page is not swapped for a key.
- **A lost answer.** A write that reached the Mac but whose answer the phone never got comes back next time
  as 409 `memo_changed` carrying the phone's own text; the phone takes that as saved, not as a conflict.
  So does a read that finds the phone's own text on the Mac (r2) — it takes the version, no band.
- **Words left behind** (2026-12-26). The phone keeps what was typed in a memo until a save of it is answered, a read finds the
  same words on the Mac, or the person loads the Mac's. When the pad goes off the screen before that, the next time that memo is
  open and nothing is being typed in it, the band asks, with the phone's words on screen: «The Mac does not have your last change»
  when the Mac's pages are still the ones the phone last knew (compared as text: the revision changes when the app restarts), else
  «Changed on the Mac». Opening the memo sends nothing; words that Keep mine could not save are sent once more as the memo is put
  away, like any other unsaved words. Each of these settles only words typed before it, so the same words typed later are asked
  about. Not kept: words the Mac had taken and then lost, and words whose twin the phone saw on the Mac. In the page's memory, not
  in the phone's storage: a memo is the Mac's, and a phone that is lost or disconnected should not hold one. So reloading the page
  loses them. A device that may only watch is not asked.

## Amendment 2026-12-03 — the phone may pin a session and move it between session folders

The person, 2026-12-03, on the phone gaps: 「나머지는 맥북이랑 동기화 된다고 보면 되고, 추천대로 — 이렇게 진행해줘」
(«the rest: take it that it syncs with the MacBook; as recommended») — item ② of that batch was Pin and the
session folders, `drive` devices only. The row's ⋯ menu has «Pin to Top» / «Unpin» and «Move to Folder ▸», which
opens the Mac's session folders in place (a phone has no hover): every folder, empty ones too (`allSessionFolders`
in the list), the one it is in ticked, and «No folder» when it is in one.

- **Routes.** `POST /api/phone/pin/<id>` `{ pinned: boolean }` and `POST /api/phone/folder/<id>` `{ folderId:
  string | null }`. Like rename and end: `drive` only (403 `view_only`), the Host/Origin checks as every POST, the
  device asked again after the body (401), an unknown or broken id 404. Pin is a set, never a toggle — the phone
  acts on a polled row, so a stale row or a double tap keeps its intent.
- **The Mac follows without a click.** Pin goes through `ControlApiService.setSessionPinned` (`isPinned`, gone
  when unpinned — what the sidebar's own toggle stores) and the session's `updated` event; the folder through the
  Control API's `moveSessionToFolder`. The event log records `phone-input` «pinned the session», «moved the session
  to a folder» and the like. No AI mark, no relation.
- **Folders by id, never made.** The phone names a folder by the id it was given; one the Mac does not have is
  404 `unknown_folder` — main checks the id itself, because the Control API's move also takes a name (and can
  find two of them). Making, renaming and deleting folders, moving a session to another workspace, and dragging
  stay on the Mac. Copy Path stays out: it would send the Mac's absolute path to the phone.

## Amendment 2026-12-18 — the phone may wake a bot and answer its questions

The person, 2026-12-18: 「모바일에서 bot 사용이 어려운데 관련 개선」 and, asked how far, «B: 보기 + 깨우기 + 답하기»
(see, wake, answer). The phone may wake **the bot's own session in its home** and answer **a bot's** questions —
`drive` devices only. It still makes no other session: what it wakes is what the Mac sidebar's bot row opens
([0027](0027-a-bot-is-its-home-folder.md) «A bot is one row you talk to»), never a session of the phone's choosing.

- **Seeing.** `GET /api/phone/sessions` carries `bots`: the bots the Mac sidebar's Bots section draws, by name
  (`sidebarBots` — the ones taken off the sidebar left out; none while «Show Bots» is off), each with its own session
  (`botOwnSession`, the row's rule), that session's state, and its `needs_you` count. The phone draws them as a
  «Bots» group above the list. A bot's session stays in the list too, as the Mac's All sessions keeps it.
- **Waking.** `POST /api/phone/bots/<name>/open` runs the Mac row's press (`BotService.open` on the bot's lane —
  its live session, else one opened in its home resuming `session.json` or a new conversation, nothing typed) and
  answers the session id; the phone shows it in Chat. `drive` only (403 `view_only`), the Host/Origin checks as every
  POST, the device asked again after the body (401), no such bot 404. The event log records «opened the bot <name>».
- **Answering.** `GET /api/phone/bots/<name>/questions` lists the bot's `needs_you` items, oldest asked first (the
  Checklists tab's ask box: the question, its quick replies), masked like the chat's lines — read by watch and drive
  alike, as the count is, and only from the phone page itself (another site's `Origin` or `Sec-Fetch-Site` 403, as the
  other phone reads). `POST /api/phone/checklist-items/answer` `{ checklistId, itemId, askId?, text }` is the
  tab's answer (`ControlApiService.answerChecklistItem`, then its assignee told — `startWakeAfterAnswer`), `drive`
  only; an item not assigned to a bot the phone shows is 404 `not_a_bot_question`; a question answered or changed
  meanwhile is the service's 409, shown on the sheet in a line. The event log records «answered <bot>'s question» on
  the bot's session. The sheet is a history entry: Back closes it.
- **Marking a question read (2027-01-01, 19a6e1b7).** `POST /api/phone/checklist-items/read`
  `{ checklistId, itemId, askId?, read }` is the Mac's «Mark as read» (0027): only what counts as waiting for a look changes,
  nothing is typed anywhere. `drive` only, for the same bots, with an answer's checks. The questions say `read`, the rows
  `needsYouRead`; both device roles see them. Other Macs' bots have their count here, and are marked on a Mac.
- **What it has to do (2026-12-23, 9d5a3314).** The row carries a second count, `todo`, and the same `questions` answer an
  `upNext` list — the items' words, checklist, state and what they wait on, masked line by line. Read only, for the same
  bots and devices as the questions.
- **Only the bots the Mac sidebar shows.** A bot taken off the sidebar (`hiddenBots`), or every bot while «Show
  Bots» is off, is 404 `unknown_bot` to the questions and open routes and its items 404 to the answer route — the phone
  reaches what the Mac person can see in the Bots section, no more.
- **Still on the Mac.** Making a bot, Wake… with words, End session, the memory and its tidy-up, Remove from Sidebar,
  and any checklist that is not a bot's.

## Amendment 2026-12-27 — see bots from other Macs (fa251c9f)

A phone looking at the list asks for `GET /api/phone/sessions?remoteBots=1` from the page.
Both watch and drive may read this part. Regular session reads, including notifications and
document pickers, do not ask for it. When Show Bots is off, omit the group and skip the lookup.
A hidden `<host id>/<bot name>` excludes just that row.

The Mac adds the host id and label, bot name and optional display name, counts and availability.
A chat link requires a listed, visible, chat-capable session owned by that host with the same id.
The phone opens that existing Chat. A missing session, sleeping bot or unavailable host gets a
reason instead. A host that does not answer is marked Offline by name. If the connected Mac’s
Control API is off, the response carries a single `remoteBotsApiOff: true` flag instead of host
errors. The phone gets no remote picture, command, raw error or host address from these
rows. The local open, questions and answer routes still take local bots only. See
[0027](0027-a-bot-is-its-home-folder.md) for the shared read interval.

## Amendment 2026-12-24 — the phone sees Autocron jobs, pauses them and runs one now

The person, 2026-12-24, asked for the Mac's work to be reachable from the phone, and set how far for Autocron: see the
jobs, pause or resume one, run one now. Making, editing and deleting a job stay on the Mac.

- **What «Run now» is.** It starts a job the Mac already has, with the prompt, folder and command kept there: the phone
  sends which job and nothing else. The run may open a session, as the schedule would have at its time. The phone still
  makes no job and no session of its own, and nothing it sends becomes a prompt, a folder or a command.
- **Seeing.** `GET /api/phone/jobs` lists this Mac's jobs and the other Macs' copies
  ([0034](0034-shared-work-has-one-owner-mac.md)); `GET /api/phone/jobs/<mac|here>/<job>` is one job with its prompt and
  its last 50 runs, read from the Mac that has it. Watch and drive devices read both, only from the phone page itself.
  Names, commands, notes and prompts are masked; a job's folder is not sent. While its Mac does not give the job, the
  answer is the copy kept here and why (`copyOnly`), and the page offers no action. Looking makes no session list, and
  another Mac's job is read again every 30 seconds while nothing goes on (each read is two ssh connections), every 3
  while a run is followed.
- **Acting.** `POST /api/phone/jobs/<mac|here>/<job>/<run|pause|resume>` `{ rev, press }`: `drive` only (403
  `view_only`), the Host/Origin checks as every POST, the device asked again after the body (401). A job is found by its
  id, never by a name (404). `rev` is the job as the phone read it: changed since, 409 `changed` and nothing is done.
  Pause and resume are what the Control API's do; another Mac's job is asked of that Mac, once.
- **Never twice, never called done when it is not known.** `press` names one press: the same one arriving again (a
  browser resends a POST when a kept connection dies) gets the first answer. A lost answer is 504 `unknown`, or none at
  all: the page says it may or may not have started, sends nothing again, and keeps the button off while it watches the
  runs, which say what happened. «Run now» takes two taps.
- **The log.** On this Mac, the job's last session gets a `phone-input` line («ran its Autocron job now», «paused …»)
  when it still exists.
- **A run's background session.** Autocron closes one after ten quiet minutes. Words sent into it from the phone, in the Chat or the
  terminal, bring it into the lists as opening it on the Mac does, and it is no longer closed (T1044). Reading it changes nothing.
  One that runs on another Mac is hidden there, not here: that Mac is asked to open the run (`POST /v1/crons/:id/open`, what
  opening a run from the Loop tab asks), once a session, not once a key (`HostSessionKeeper`, T1043). The words go in either
  way; when that Mac is older or does not answer, the log and the session's events say it was not told (once, when it is not known to be a run's session), and the next message asks again.

## Amendment 2026-12-24 — the phone reads the inbox and marks it read, and sends an undelivered answer again

The person, 2026-12-24, asked for the phone to be of use while away from the Mac («연결적으로 쓸수 있도록»): what sessions ask for
has to be seen there, and an answer given there must not be lost without a word.

- **Seeing.** `GET /api/phone/inbox` is the Mac's bell — this Mac's requests and the other Macs' copies
  ([0034](0034-shared-work-has-one-owner-mac.md) slice 6) — and the answers to bots' questions that never reached the bot
  (`canSendAnswerAgain`; only the bots the phone shows). Watch and drive read it, from the phone page only (another site 403). Every
  text is masked. A link goes along only when it is a web address the mask leaves alone and is not the Mac itself (`localhost`,
  `127.*`, `[::1]`, `0.0.0.0`, `*.local`); a view-only device gets none that may sign it in (`visitUrl`: codes,
  invites, resets; and any address with a login in it or something after `#`, which that check does not see), nor one written in the
  words of a request, of an answer or of a bot's question sheet (`maskFor`). Else the row says that there is one. The list's
  poll carries `needs`, the count on the bell in the list's head: the number the Mac's bell last counted and the checklists that
  poll has read, no read of its own. The same button holds the alerts switch now.
- **Marking.** `POST /api/phone/inbox/read` `{ requests: [{ id, seenAt, clear? }] }`, `drive` only, asked again after the
  body. The phone names what it showed: «Mark all read» and «Clear read» leave a request that came, or was asked again, since.
  A request of another Mac is told to that Mac by `SharedInbox`. Opening a session reads nothing, as on the Mac (b165acc4).
- **Opening.** A row opens its session's Chat. One of another Mac that is no session here opens on that Mac's own phone page, by the
  rule of its list rows: only an address the person's Mac order has switched on, else a line says why not. So does one of this Mac's
  that its lists leave out (Show Worktrees or Show Playground off).
- **Sending again.** `POST /api/phone/inbox/send-again` `{ checklistId, itemId, answerId? }`, `drive` only. The phone names the
  answer, the Mac has its words, and it goes the way of the Checklists tab's Send again: an answer on its way, one that arrived, or
  one that may have arrived is refused (409). A bot's question sheet shows what became of an answer the same way.
- **Alerts.** A session's new request (never a repeat of an unread one) is a push: «<session> asks you», the masked text cut at 120
  characters without addresses. The first goes out at once, whatever that session's last alert was, and not while someone uses the
  Mac; its others within the minute are one «N more requests» at the end of it, dropped with the session or the phone switched off.
  In that minute the end of the session's turn is not told on top; a question on its screen is. The other Macs'
  requests are told by those Macs. «A session finished» to its lead (0037) stays off the phone.
- **Still on the Mac.** Replying in the row, links of other apps, and Send anyway for an answer that may have arrived.

## Amendment 2026-12-26 — the phone reads the starred messages

`GET /api/phone/stars` and `/api/phone/stars/<id>`, for watch and drive devices alike, from the phone page only; nothing is
written there. With it a phone reads words of a closed session for the first time: which ones, and why the others are only counted,
is the table in [0032](0032-starred-messages-keep-their-words.md).

## Amendment 2026-12-13 — offline fallback page in `sw.js` for switching Macs (0024 slice 4)

`sw.js` previously kept no cache. To let a phone reach another Mac when this Mac is already off (or its app is closed behind `tailscale serve`), `sw.js` now pre-caches a small offline fallback page (`/phone/offline.html`, `/phone/offline.js`, `/phone/icon-192.png`) and serves it on failed main-page navigations (network error or 502–504, never `/doc/` frames or `/api/`). The offline page reads the Mac order saved in same-origin `localStorage` from `/api/phone/me` and probes each other Mac via `/phone/icon-192.png` (`img-src` allows `https://*.ts.net`, while `connect-src 'self'` and every `/api/phone/` access rule stay unchanged). Pairing cookies and Web Push subscriptions remain per origin. See [0024](0024-host-keeps-serving-what-runs-on-it.md) «Slice 4».

## Amendment 2026-12-27 — Usage stays read only

`GET /api/phone/usage` serves the Mac's [Usage list](0016-plugins-run-trusted-beside-the-app.md) to both drive and
watch devices. Main validates the provider's numbers, shortens email addresses and masks text before sending it.
The phone draws the list itself. It cannot open a plugin panel or choose a plugin method. What it can ask of a plugin is
the rows of its Chat menu, through the two reads of
[0016](0016-plugins-run-trusted-beside-the-app.md) «Amended 2026-12-23 — the Chat menus on the phone».

## Consequences

- While on, a port listens on loopback and the Mac answers phones on the tailnet. The sidebar shows
  «Phone on · n connected» with a one-click off, so it is not forgotten. Quitting turns it off.
- Screen words the phone shows (a question line, a card's text) go through `maskSecrets`; the raw
  terminal stream does not — the phone sees the terminal as the Mac does.
- Alerts (Web Push, `web-push`, MPL-2.0) carry the session name and the question or request line to Apple's or
  Google's push service, encrypted for the device. Never while someone uses the app at the Mac; once a
  minute per session, and a session's inbox requests apart from that: the first, then one line for the rest of the minute.
- Text the phone types goes in like typed keys; the session's event log records `phone-input` with
  what happened (never the text). Two people typing at once is not arbitrated — no more than today.
- An iPhone needs the Home Screen app and iOS 16.4+ for alerts.

## Reversal

- If the width-change cut-off is fixed (engine test e1 shows 0), add a «fit to phone» button that
  resizes while the phone types and shows «phone is using this» on the Mac — still never by default.
- If people without Tailscale need it, a relay (ovis `server/relay/`) is the next step; that brings a
  third party into the path and needs its own decision.
- If the Control API grows per-session scoped tokens, the phone could ride it instead of a second
  server — only if Funnel and the Control API's full reach stay unreachable from the phone.

## Amendment 2026-12-27 — End session in the open session (c55d8836)

Drive devices also get End session last in the session’s ⋯ menu. Both menus open the same sheet
with Cancel focused. A session owned by another Mac (`hostOwned`, decision 0030) leaves this
Mac’s list and keeps running there. The sheet says Close and names the host. For a remote session
started and owned here the usual End and interruption warnings still apply.

The phone replaces the current session’s history entry with the list on success or when the
session is already gone. A refusal leaves the sheet open with a reason. A late list response
from before the close cannot put the row back.

## Amendment 2026-12-29 — Work on the phone

The phone's Board becomes the Mac's Work: List, Tree and Teams, with the questions and «Your turn» on top.

- **What it reads.** With Work open the session list is asked for with `?work=1` and carries the turns that wait for the
  person, the Finished ones, and the last line each ended with, masked as the inbox is. A view-only phone reads them, without
  a link that could sign it in. Another site's page gets neither.
- **Which sessions.** The ones that are rows of the phone's list (`phoneListed`), for what it reads and for what a Done
  reaches. An answer the Chat hides by a rule comes without its words.
- **What it changes.** Done and Clear (`POST /api/phone/work/done`), drive only, answered with success once the disk has
  them; otherwise with why, and the row stays. A reply is the phone's Chat send, an answer its question card: the same routes,
  the same refusals. Nothing here lets a phone do what it could not do before, other than checking off a turn.
- **Words go only to what they were begun for.** A reply or an answer being written keeps the name of the turn (in its
  conversation) or of the question that was on the screen. For another one, or a question that went and came back, it stays
  and takes one press, «Use it here». It keeps none of the row it was for, and a phone that may only watch is shown none of it.
- **Another Mac's turns are opened, not replied to.** Its copy can be whole and still end with the turn before, so nothing
  here can say that the words shown are the ones being answered. The same where the conversation is not known. Questions are
  answered as before: they are read off the screen.
- **A press counts only on what stood still.** Done, an option and a send are dropped when their row moved or came to stand
  for something else under the finger or in the half second before it, and as the second of a double tap. The keyboard is not.
- **What is shown goes by the rules of now.** When the hide rules change, words read under the old ones are blank until read
  again. The eye menu of the Mac's Work chooses what that window draws; it hides nothing and the phone does not follow it.
- **The record is main's.** «Your turn» was kept in the window's localStorage, where a phone cannot reach it. Main keeps it
  now (`userData/your-turn.json`). A window's copy is taken once ever, and dropped there once main wrote it to the disk: a
  copy left by a crash is not taken again. An older build started afterwards has none of the marks, and what it marks itself is
  not taken when the app is updated again. A file that cannot be read is kept beside a new one.
- **One reader of the screens.** The phone's list, its alerts and «Your turn» go by the sidebar's status reader, which runs
  while the phone server is on even with the sidebar's dots off. Two readers each missed turns the other saw.
- **An older Mac.** Its list says neither `worksHere` nor `work`: the phone draws the turns from the sessions that are done or
  failed, and offers neither Done nor Reply.
