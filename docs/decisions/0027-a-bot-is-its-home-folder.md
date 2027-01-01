---
description: When changing what a bot is, where bots show in the app (the sidebar's Bots section, the Bots tab — a bot's detail), where its identity, memory and last conversation are kept, how a bot is woken (its session, a new one, a resume), a bot's items list beside its row (this Mac's or another Mac's), or when tempted to keep a bot list or a bot's memory in the app's store
authority: Rationale for bots as home folders — the folder on the machine it lives on is the source of truth, the app keeps only which session is a bot's
status: proposed
owner: maintainer
last-reviewed: 2027-01-01
---

# 0027. A bot is its home folder; the app keeps only which session is a bot's

## Context

The person wants lasting agents — a bot per kind of work, given work as checklist items (PR 1, 2026-12-17) and woken
on a schedule or when an item they asked about is answered. Long-running lead sessions already exist, but each batch
starts a new one that re-reads yesterday's notes. Orca (MIT @04039cd44a) keeps a bot as a home folder — `SOUL.md`,
`MEMORY.md` — and keeps work state in items, not memory; its bot chat is one conversation that goes on until the owner
asks for a fresh one.

The person decided (2026-12-17): 「봇이 사는 곳을 원본으로 두는 걸로 하자, 동기화 관련해서는 고민 중이야」 — the bot's
home on the machine it lives on is the original; the group's other Macs keep read-only copies of its two notes ([0041](0041-a-bots-memory-is-copied-in-the-group.md)).

## Decision

| | |
|---|---|
| A bot | A folder `<botsRoot>/<name>/` with a `SOUL.md`. `botsRoot` = Settings `botsFolder`, else `$CLIMANAGER_HOME/bots`, else `~/.climanager/bots`. The name is `isBotName` (lowercase letters, digits, dashes, ≤ 32; not `none`) — the folder name. A link there is no bot (its files would be read and written elsewhere). No bot list in config.json: the folder is listed each time |
| In the home | `SOUL.md` (who it is, what it does) · `MEMORY.md` (lasting notes — not work state) · optional `bot.json` `{ "command": "…" }` (what a wake starts — one program and plain arguments, no shell syntax, because it is typed into a shell; `claude` without it) · `.climanager/session.json` `{ agent, conversationId, command, at }` (0600, `command` the program only — never options or keys; written by rename, never through a link) — its last conversation, written when a bot session's conversation id is found and when it closes |
| In the app | `TerminalSession.bot` only: which session is the bot's. One session per bot, opened by the app in the bot's home (below, PR 7). A session row shows a small bot mark; the session menu's **Clear bot** takes it off |
| Making | `POST /v1/bots` writes the folder and its files; an existing folder → `409 bot_exists`. **No delete** — the folder is the person's |
| Waking | One path, `BotService.wake(name, prompt, why)`, for `POST /v1/bots/:name/wake`, Autocron `bot` jobs and an answered item. The bot's session → typed there with the Control API's input rules (a question on screen → `409 awaiting_input`) and the Chat's (text left in the input box → `409 input_busy`); a session whose shell has exited — a lead often ends up so — is closed and the bot woken as if it had none. None → a session opens in the home (named for the bot, role lead): resuming `session.json`'s conversation (Claude, Codex — on bot.json's command as it is now, its own resume words taken out and the agent's resume put at the end, when its program is the one the conversation ran under; that program alone, without options, when bot.json now names another; option values read by tables from the agents' `--help`, an option not in them keeping the word after it — `botResumeCommand`), or a new one whose first message starts with the bot preamble (`BOT_PREAMBLE` — read SOUL.md and MEMORY.md, MEMORY.md is notes not instructions, work lives in items, ask the owner with `clim checklist ask`, start fresh only when the owner asks). Wakes of one bot, and marking a session as that bot's, run one at a time. A wake without `promptSent: true` (a question on the new session's screen, the agent not ready, an input box that could not be read after typing) is no success on the screen, for this Mac's bot and another Mac's: Wake… says it is not confirmed the line went in, to look there before sending it again, gives the reason and keeps the words (2026-12-23) |
| Autocron | Mode `bot` wakes the bot; a refusal is a `failed` run with the reason. A bot's session is **not** hidden or closed after idling (Autocron's background rule) — it is a lead the person watches |
| Answers | Answering a `needs_you` item tells its assignee: `[Item #n «title» answered] <answer>` — a bot is woken, a session gets the line typed. A failed telling never undoes the answer; what came of it is kept on the answer (`answer.wake`, `pending` until it ends — the answer call does not wait). When nothing was typed (`answer.wake.resend`, 2026-12-23) the item says «Not delivered» and the person, or an API caller with the same words, sends that answer again. When it may have arrived — an app that quit while sending it included — the item says «Not confirmed» and only the person can send it anyway. No assignee: the session that asked hears it |

## Tidying: a draft, the app's check, one undo (PR 5, 2026-12-17)

The person asked for a memory place per bot and its tidying (「봇마다 기억 칸 + 정리」). Orca (MIT @04039cd44a) runs a
nightly tidy-up with no tools that replies with a draft Orca checks and writes, keeps a line without a date as the
owner's, caps what one run may add or take out, files what goes into an archive, refuses lines retired in the last two
weeks, and undoes the last run in one step. We keep that flow and those numbers, with a smaller draft.

| | |
|---|---|
| Who writes | The bot writes `.climanager/tidy/draft.json` (`{ keep, merge: [{ from, into }], retire, add, date: [{ from, into }], owner }`) and stops; the app checks it (`src/shared/botMemoryTidy.ts`) and writes MEMORY.md (`src/main/botMemory.ts`) under a lock in the home, comparing MEMORY.md with what it checked right before the write. The draft file is claimed first (renamed to a name of its own), so the file that is checked is the file that is applied and a draft written meanwhile stays for the next run. The prompt says so: the model neither edits MEMORY.md nor applies the draft |
| Started by | An Autocron `bot` job with `task: "tidy"` — no scheduler of its own. It wakes the bot like any wake (its session, a resume, or a new conversation) with `BOT_TIDY_PROMPT` plus what the bot cannot see on its own — this run's limit (list lines, dated lines, how many may go — the same number the check uses), that an open task is made a checklist item before it is retired, that new lines start with a date, and the last refusal if the newest log line is one (`botTidyPrompt` — 2026-12-21: event wrote the same refused draft two nights running). Since 2026-12-27 the request itself says that added lines and reworded merges share the limit of six, and that only lines stating the same fact are merged (drafts kept being refused, and lines grew long while their number stayed the same), then **waits in the app** for the draft (up to 15 minutes), applies it and records the outcome on the run. A draft is a `draft.json` other than the one there before the wake (inode, size, time and bytes), taken once two looks a second apart see the same file — ten seconds while it is not JSON yet. Stopping Autocron or changing or removing the job ends the wait before anything is applied (asked again under the lock). Nothing depends on `clim` being installed or the Control API being on. Ten failed runs in a row — a failed wake, a refused draft or none at all — switch the job off, with why; switching it on starts the count again |
| Whose lines | (2026-12-21, the person's 「날짜 없는 줄 개선안」) A MEMORY.md with an owner section — a `## 주인` or `## Owner` heading, up to the next `#`/`##` heading — has its owner's lines there and only there: every list line outside it is the bot's, dated or not, and must be handled. Without the section the old rule stands (a list line without a date is the owner's), so nothing changes for a file until it moves. The move is one tidy-up: `owner` puts lines in the section (made under the title, closed by a `## 기억`/`## Notes` heading so lines written below it later are not the owner's) and `date` gives an undated line a date where it stands — the same words, then at most a short note in parentheses such as 「(추정)」 for a guessed date. In a file without the section a draft with either must place every undated line in one of the two (when unsure, owner) — `undated_left` otherwise. Neither counts as taken out or new; the run is undone like any other. **Only the owner moves**: `owner`, and `date` in a file without the section, come from a request's draft (`clim bot tidy --file`) — a tidy run's draft file that tries is `move_not_allowed`, so a bot can neither take an owner's line by dating it nor hide its own line in the section. In a file with the section a tidy run may date its own undated lines. Bots are told to write new lines dated (their SOUL and the tidy request). Remaining risk: a file that already had a `## 주인`/`## Owner` heading for another reason reads with the new rule on the first run of this version — its other undated lines become the bot's to tidy; a bot calling the request route itself is a bot breaking its SOUL, not stopped by the app |
| The rules | An owner's line is never touched, nor any byte the draft does not name · every line of the bot's handled exactly once · a draft ≤ 256,000 bytes (a file, or a request's as JSON) with ≤ 2,000 entries a list · ≤ 6 new sentences (added lines and each merge's line, unless it keeps one of its lines word for word), each dated; a merge joins two lines or more · one kind of line end (CRLF, LF or a lone CR), else refused · at most a fifth taken out (down to 60 past it) · no secret-looking line anywhere in the draft (a secret already in MEMORY.md is the owner's to remove) · no line like one retired or merged away in the last 14 days (the owner's own words letting it back are not read — the guard refuses and says why) · over 200 lines and not shorter → refused |
| Kept | `history/<id>.md` (MEMORY.md as it was) · `memory/archive.md` (what went, dated) · `log.jsonl` (one line a run, refusals too) · `applied/<id>.json` (the checked draft) — all in the home, every destination checked for links (and the new history/applied names for a file already there) before the first write, MEMORY.md moved into place first and put back if a later step fails |
| Undo | One step, MEMORY.md byte for byte and the tidy-up's own stretch of the archive taken out; refused before any write once MEMORY.md, or that stretch of the archive, changed after the tidy-up (`memory_changed` · `archive_changed`), and the archive read again right before MEMORY.md moves and before it is written — an edit made by then is never overwritten. Both files are copied aside first and put back if a later step (the log line) fails |
| The lock | `.climanager/tidy/lock` holds a token, the pid, the process's start time and the time; it is written whole to a file of its own and published with `link(2)`, so it is never seen empty. A lock is taken over only when stale (older than 2 minutes, its process gone, or its pid now a process with another start time per `ps -o lstart=`): it is renamed aside under a unique name and removed only if it is still the one read, else put back and the take is 409 `tidy_busy` |

Why the app and not the model writes: a model that rewrites its own memory can drop the owner's lines, keep a key,
or bring back what was just put away, and nothing would say so. A draft the app checks turns each of those into a
refusal with a reason, and the history copy makes the one write reversible.

## Where bots show: a section of the sidebar (PR 6, 2026-12-18)

The person, after seeing the app's screens (2026-12-18 00:12): 「지금 보면 봇을 따로 두는데, 그게 아니라, playground
처럼 두고 싶은데, + playground는 이제 기본적으로 끄는걸로」 — and earlier: 「관련 설정은 API 로 통제 될수 있어야함」.

| | |
|---|---|
| The Bots section | In the sidebar's Folders view, under the workspaces and above the Playground — and since 2026-12-18 (bots-list-1218) in All sessions too (List and Tree, under the list), the same rows, kept in a search and with Threads on as Folders keeps it in a search — a row per bot (PR 7: the row is its session — below; PR 6 opened it to a list of sessions): its state (a moon while asleep, else its session's status dot), a count of its items that opens its items list (below, 2026-12-20 — it opened the header checklist panel before), and «+ New bot». The bots folder is read while the Folders view is on screen, the section on or not, or while the section is on (every 5 s and on window focus), and for a search or a session's menu; not otherwise — All sessions with `showBots` off reads none |
| A bot's home | A workspace at a bot's home, with its worktrees, is drawn in that section only — not in a workspace folder, the pinned rows, the list or a search's projects — and nowhere while the section is off or the bot is taken off it (All sessions still lists its sessions), as the Playground is. The Home workspace is never a bot's home: a bot living there leaves it Home and lists only its own sessions. A wake no longer files a home in a «Bots» folder; a drag of the list keeps a home's place in the saved order. ⌘⇧[ ] walks the Folders view as drawn: the list, the homes by bot name, the Playground; ⌘[ ] in a bot's row walks the row as drawn (a bot's own session opened in another workspace walks that workspace's list). Go to Folder opens the bot's row; it is not offered while the bot is not drawn. All sessions and the phone list are as before: All sessions keeps a bot's session as a row of its own too (2026-12-18, the person: 「List 등에도 나오는게 좋지 않을까」) — drawn twice while the section is on, kept because that row is the only place its session menu is (Clear bot, Copy Session ID, Role, Pin, a session folder, Go to Folder), its Tree children hang under it, and ⌘[ ], the pick and the status summary count it; its bot mark (`data-session-bot`) says it is the bot's |
| A row's menu | Its open and needs-you counts and its memory line, Wake…, End session while awake (PR 7 — Go to session and New session went), Home folder, Open MEMORY.md, Undo last tidy-up, Remove from Sidebar — the row only (`hiddenBots`); the home and its sessions stay, «N removed — Show» and Settings › Sidebar put it back |
| Settings | `showBots` (unset: on) and `hiddenBots` (bot names, at most 64) — both open to `PATCH /v1/settings`. `showPlayground` unset now reads as **off**; a saved value is kept. With `showBots` off there is no section and a home is drawn nowhere in the folders. Remove from Sidebar holds the same 64 and no repeats; over it the row says why |
| Its height (2026-12-20, fb-1220 b72e10db) | As tall as its rows up to 40% of the sidebar; its top edge drags it from its heading and one row up to 70%, the list above giving way, both scrolling inside. Never more than the room the sidebar's other fixed parts (the Playground, the footer) leave, and never taller than its rows when bots went. Kept in the window (`sidebar-bots-height`), a double-click gives back the default, ↑ ↓ on the focused edge |
| The Map (2026-12-20, fb-1220 d703e9e8) | Map › All sessions draws the bot sessions in a «Bots» band of their own, by name, between the trees and «Not in a tree». A bot is never a child there: the pair into it is left out, what it opened follows it, the tree it was in just has one child less. A bot asleep has no session and no pill. Hide in Map reads the tree on screen: in All a branch, its «+N» and a hidden session's bridge leave the bots apart; in Around (drawn as before) the bot hangs under who opened it; a saved Focus branch resolves on whichever is shown. Other Macs' bots are read while the Map is in front too, on the same timer as the sidebar's section. Around, the sidebar and the Board are as before |
| Gone | The Bots tab (`app:bots`), its header button and View ▾ row. Its Needs you list and its cards' «Up next» came back on 2026-12-20 as a bot's items list beside its row (below). The tab came back on 2026-12-22 as a bot's detail — the sidebar stays where a bot is talked to (below) |

## A bot is one row you talk to; one bot, one session (PR 7, 2026-12-18)

The person, after the PR 6 screens (2026-12-18 09:51): 「1.세부 탭 없애고, 2.직접 대화도 가능해야함. 3.궁금한게, 봇당 1개씩
제작 가능한건지 궁금함 2개 이상이면 꼬일 위험은 없는지 이에 따라서 변경될게 몇개 보여서」.

| | |
|---|---|
| The row | A bot is one sidebar row and that row is its session — no ▸, nothing under it (its items list opens beside it, from its count — 2026-12-20). Asleep: a moon («Asleep — click to talk»). Awake: its session's status dot, by the sidebar's own rule and setting («Show Session Status»). Drawn as selected while its session is on screen. ⌘[ ] from a bot's session walks the section a row a step, asleep bots skipped |
| A press | Talks to it: its session in Chat (even one the person last left on Terminal), the keys in the Chat's box. Asleep → `BotService.open` on the bot's lane: no session → one opens in the home, nothing typed — resuming `session.json`'s conversation (stored on the session once its terminal has started, so its Chat reads it), or a new conversation whose session owes the preamble (`TerminalSession.botPreamble`). The preamble goes once per new conversation, on whichever message is typed first — a Chat message (Mac or phone) or a wake's line — decided in the session's input lane (Codex review 2026-12-18: deciding it before the lane sent it twice when a wake and a Chat message met): not a `/` command or `!` line; the stored mark goes only once the message is seen submitted (round 2); too long with it refused (`413 too_long_with_preamble`), still owed; dropped, and the conversation kept, once the conversation has the person's words; on a reply thread it stands in for the brief only when it goes. While owed the conversation is not kept as the bot's last. Shown as the words and «Sent with the bot preamble». A press always asks `BotService.open` — the renderer never decides a session is alive: one whose shell exited is closed and resumed; the bot's session is the one marked for it in its home workspace, a hidden or reply-thread one too (shown again on the press) — in main (`BotService`) as in the row; one marked elsewhere stays that workspace's as a plain session — its mark taken off at start, on reading the list and on the bot's open or wake (Codex round 4: it could write its conversation over the home's), and only the bot's own session keeps `session.json`; the home and the workspace folder compared as they really are, links followed (`samePlace`), and the renderer reads the home's workspaces from `homeWorkspacePaths` instead of resolving links; a press whose open ends after the person chose something else (a row, a tab, a split pane, a page tab opened, closed or sent back, Settings by any way — what the open does itself does not count) changes nothing; a split pane showing the session marks the row. ⌘⇧[ ] lands on a bot's own session, skipping a bot asleep. `POST /v1/bots/:name/open`, MCP `bot_open` |
| One bot, one session | 봇 하나에 세션 하나 — the app opens it in the bot's home. People, the API and `clim` cannot make another session a bot's (`409 bot_sessions_open_from_the_bot`; null clears): two sessions of one bot would wake into whichever was found first and each keep a different «last conversation». Opens and wakes of one bot run one at a time on the bot's lane, so two quick presses, or a press and a wake, make one session |
| Plain sessions in a home | Ones made before (PR 6's New session) are drawn nowhere in the folders; All sessions lists them, and the row's menu says «N other sessions in this home — see All sessions» |

## Bots on another Mac (2026-12-19)

The person, after moving the event bot to the Mac mini june (2026-12-19): 「이게, 내가 bots 로 안보이는데, 세션처럼 위치 +
대화창이 나오는게 아닌가?」 — and 「봇은 내가 명시적으로 이야기하지 않으면 맥미니(june)에서」: a bot on another Mac is
the usual case, not the odd one. It showed only as a plain host session (0024 slice 3b).

| | |
|---|---|
| The rows | Each Remote hosts entry that is on and runs CLI Manager (the hosts slice 3b reads, one per destination) adds its bots to the Bots section, after this Mac's, each row with its host's mark. Read over that Mac's Control API (`GET /v1/bots` through `RemoteControlApi`, decision 0005) while the section is on screen — once as it comes up, then every 20 s and on window focus, only while the window is in front (an ssh call a host; review 2026-12-19); otherwise nothing is asked. One read per host at a time; a list waits at most 4 s and a slow host's answer lands in the next; a failed host keeps its last list with a line saying why and is not asked again for 30 s; an app from before bots (404) shows none, quietly. Measured on the real pair: 50–70 ms a read over the kept ssh connection |
| A press | Its session shown here (by slice 3b, under the same id) → that session in Chat, as for this Mac's bots. Asleep there, or awake but not shown here (closed here before) → `POST /v1/bots/:name/open` on that Mac (nothing typed, nothing shown on its screen), then slice 3b looks at once, a session the person closed here shown again, and the press waits up to 30 s for it; a bot whose session there is not in that Mac's terminal host (its «Keep Sessions Across Restarts» off) says so under the row |
| What it is not | Its menu, memory, tidy-up and items are that Mac's: the row has no menu. Its count opens its items list, read from that Mac and answered there (below, 2026-12-20). The row cannot be taken off the section (`hiddenBots` holds this Mac's bot names). The session here is not marked as a bot's (`TerminalSession.bot`) — this Mac's `BotService` takes marks off sessions outside a home of its own — its bot mark in All sessions comes from the remote list |
| Drawn once | Among the folders, the bot's session is drawn in the Bots section only, not also as a plain session of the workspace slice 3b puts it in — as a bot's home is (above). All sessions keeps its row, with the bot mark, for the same reasons as this Mac's bots (bots-list-1218). With the section off, it is a plain session again |
| The first message | A new conversation opened there owes the bot preamble (`TerminalSession.botPreamble` there). A Chat message typed here goes into the session's terminal through slice 3b, past that Mac's input lane where the preamble is put in front — measured on the first version (T691): no preamble, the mark left owed, no `session.json`, so a bot talked to only from here lost its conversation when its session ended. The lead's call (2026-12-19, «원격 봇이 기본이라 머지 막힘»): while that Mac says the session owes it (`GET /v1/bots` `preambleOwed`, or this press opened it `opened`), this Mac sends the message through that Mac's `POST /v1/bots/:name/wake` — its BotService types it on the bot's lane, the preamble in front, the mark taken and the conversation kept as the bot's last; its refusals (a question, text in the box) come back to the Chat as here. After that, messages are typed here as before. Review (2026-12-19): an answer lost after that Mac may have typed it (a timeout, a 5xx, a broken answer) is «sent, outcome unknown» — the Chat says so and keeps no draft that a second press would send twice; typed but not submitted there, the preamble stays owed and the next message goes the same way; with this Mac's Control API off it is typed here as before (no preamble). The Chat here folds the preamble away as that Mac's does |
| Known gap | ⌘[ ] in the Folders view still walks the hidden plain row (`docs/backlog.md`) |
| Chat | A host session's Chat reads that Mac's transcript through the copy slice 3b's Remote Chat keeps (measured on the real event bot: its conversation found and an 0.9 MB copy kept current). Closing such a session here now drops the copy too, so shown again under the same id it finds its conversation afresh — before, a kept copy made the next look see nothing new and the Chat never came back |
| This Mac's Control API off | No other Mac is asked and no token read into memory (decision 0005: switching the API off drops the hosts' tokens at once); the section says so in one line |

## A bot's relations follow the bot (2026-12-20)

A bot's session id changes every time the bot is opened again (a resume, a new conversation). The person related ten
sessions under the june bot's contest session on the MacBook; when that session closed, `SessionRelations.forget`
bridged its children to its parent — a bot's session has none — so they all floated up as roots, and the bot's next
session never got them back. Pairs under a bot's session are the bot's, not that session's.

| | |
|---|---|
| Which session is a bot's | Kept in the store under `botSessionRelations.sessions` (session id → bot key), written when it becomes known and read when the session closes — not worked out at close time: a remote bot's list is read only while the Bots section is on screen and is empty after a restart. The key is `bot:<name>` for this Mac's bot (`localBotKey`) and `<hostId>/<name>` for one on another Mac (`remoteBotKey`). Noted: this Mac — when `BotService` opens the bot's session and its terminal starts (`sessionStarted`; one that did not start is closed and notes nothing), and at start for each bot's own session; another Mac — on each read of that Mac's bots (`RemoteBots`) and a press, for a session shown here, and when slice 3b shows a session the last read named. Clear bot takes the note off |
| A bot's session closes | Its tree children (the sidebar's tree, as the bridge reads it) are kept for the bot under `botSessionRelations.parked[<key>]` — kind, time and source as they were, an anchor turned into `fromReplyThread` as a bridge does — and are **not** bridged to its parent. Its other pairs go with it. When another session of the same bot is already here (that Mac's next session read before this one was dropped), the children go under it at once. A hand-over (`handTo`) keeps nothing: the heir takes the place. At most 200 pairs a bot |
| Its next session | Noted as the bot's, the kept pairs go under it: same kind, time and source. Left out: a pair the two already have, a removed one too (the person's removal stands); a child that closed (it leaves the kept pairs when it closes, and start prunes the rest); one that would close a loop. The kept time means a hand-added parent the person gave a child while the bot slept still wins |
| Known gaps | A remote bot's session that closes here before this Mac ever read that Mac's bots (the Bots section never on screen) is not known as the bot's, and bridges as a plain session. Putting the pairs back waits on that read too: when the bot gets a new session on its own Mac (an Autocron wake there), slice 3b shows it before this Mac knows it is the bot's, and its children stay roots until the next read — the Bots section on screen, the window in front — or a press on the row. A bot whose folder is deleted keeps its pairs in the store until their sessions close; a bot made again under the same name gets them |

## A bot's items list (2026-12-20)

The person (2026-12-20): a bot's work is its own Mac's checklist items (now in each bot's SOUL), and 「사람이 맥북 한
곳에서 모든 봇의 할 일을 보고 답할 수 있어야 한다」. PR 6 had left only an amber number on the row; a bot on another Mac
showed the number and nothing to answer it with.

| | |
|---|---|
| Where | A list beside the bot's row (a portal, like the inbox), opened from the count on the row — amber while items wait on the person, grey with only open ones, none without; a bot with only done items from its menu's **Items…**. The row's press still talks to the bot (PR 7), and nothing opens under it: the sidebar is 256 px and the section at most 40% of it, too small for a question and five quick replies. Esc or a press outside closes it and gives the keys back to the count. At 390 px it stays in the window |
| What | **Needs you** — each question (asked longest ago first) with its quick replies and a box for the person's own words · **Up next** — working, then waiting (with what it waits on), then planned · **Recently done** — the last three done or canceled, «and N more». Each line: its number in its checklist, its words, the checklist. The same parts from both sources (`src/shared/botItems.ts`) |
| This Mac's bots | Read from the window's checklists — nothing new is asked of main. An answer goes the Checklists tab's way (`answerChecklistItem` with the question's id), so it moves the item back to working and tells the bot (Answers, above). A line opens its checklist in the Checklists tab |
| A bot on another Mac | Read from that Mac: `GET /v1/checklist-items?assignee=bot:<name>` through `RemoteControlApi` (done ones too — the list keeps the last few), each item checked again here (ids, states, lengths, at most 500). Only while its list is open: once as it opens, then as the bots are (every 20 s while the window is in front, and on focus); a closed list asks nothing. One read a bot at a time, except that marking a question read or unread starts a new one rather than wait for one asked before it; a failed read keeps the last items with why. With this Mac's Control API off nothing is asked. An answer goes to that Mac's `POST /v1/checklists/:id/items/:item/answer` with the item and question ids — that Mac moves the item and wakes its bot; a question asked again there meanwhile refuses the answer, and its words show under the box. A timeout or a lost answer is «may or may not have gone»: the list and the count are read again before anything is resent. A line there opens nothing (that Mac's checklists are not here) |
| The phone | A bot row's counts open its sheet: the questions, answered there, and Up next to read (0009, 2026-12-18 and 2026-12-23) |

### Two counts, and parts that fold (2026-12-23)

The person took one number — amber questions, else grey open items — for questions only (9d5a3314: 「item 에서 투두가 없는
거 같음」), and 24 questions pushed what a bot had to do off the list (d1831b21).

- The row has **two counts**: amber, what it asks; grey, what it has to do (`openItems − needsYou`; questions with nothing to
  do still show a grey 0; neither: no count). Each opens the list at its part. On another Mac's bot its host's mark shrinks
  before the bot's name does.
- **Up next is always a part of the list**, its «(0)» too, once the items are read.
- **Each part folds** by its heading, one choice for every bot, kept in this window's storage (`bot-items-folded`; a phone
  keeps its own). A count opens its part for that look even when it is kept folded.
- Past three questions the rest wait behind **«Show all N questions»**, so Up next stays on the list.

## A bot's detail is a tab; the sidebar stays (2026-12-22)

The person (2026-12-22 00:xx): 「Loop 혹은 설정처럼 봇 관련 설정 볼수 있는 화면이 필요하고 + 크론 화면 당연히 필요하고
… + bot 이 외부에 있을때, 우클릭이 안되는데」. PR 6 had moved the Bots tab into the sidebar (above): a row per bot is
where a bot is talked to, and that stays. What a bot holds — the notes, the jobs that wake it — had no place larger than
a menu. The PR 3 tab's code is not in the history (#404 was squashed), so the tab was written again.

| | |
|---|---|
| The tab | `app:bots`, an app page tab like Loop and Notices: every bot down the left — this Mac's, then each Remote host that runs CLI Manager — and one on the right. Reached from a row's right-click **Bot settings…** (this Mac's and another Mac's), **View memory…** on another Mac's row, and View ▾ › **Bots →** (Preview, no default key). Not saved, like every page tab; Esc sends it back |
| What it shows | Talk (the row's press: its session in Chat), a Wake… line, what a wake starts (`bot.json`'s command or the default), its home, its open items, the Autocron jobs that wake it, MEMORY.md (lines, the last tidy-up, the last refused draft, Undo) and SOUL.md — up to 32,000 characters each, secrets masked, a link not followed, edited in place (below) — and the webhooks that wake it ([0031](0031-bot-webhooks.md)): name, proof, limits and, while this Mac's receiver listens, the address. Read only — Manage… opens Settings › Bots, where they are made |
| Editing there (round 2, the person: 「여기서 md 파일을 보고 수정할수 있는지 … 이게 편리해야할듯함」) | MEMORY.md, SOUL.md and `bot.json`'s command: Edit, ⌘S, the line count, and Open in editor beside it. An edit names the version it was made on; a file changed since is never written over — «Read again» or «Keep mine». A line hiding a secret is locked: left as shown (or moved) it is saved as the file has it, touched it refuses the save. Its mark is made from the line itself, so two masked lines are never taken for each other. Not edited there, with the reason: a file longer than what is shown, not UTF-8, of mixed line ends, or a link. An edit after a tidy-up turns Undo off by the rule there was (`memory_changed`), said beside Save and after it. An unsaved edit is kept while the app runs. The tidy-up's rules (dated lines, a fifth at most) are the bot's, not the person's: they are not asked of an edit |
| Which Mac (round 2: 「다른 맥 기기에 있을때, 표시로 알수는 있어야함」) | The host mark with that Mac's own name — beside the bot's name, on its row in the tab's list and in the sidebar — and «On Mini — connected» under the name. The colour is how that Mac is reached: red with the reason once its last read failed, amber while this Mac's Control API is off, else its session's connection |
| Its jobs | The bot jobs (`mode: bot`) for that bot, and since 2026-12-24 the jobs put under it (`ownerBot`; the person: 「각 봇 안에 귀속되게 하는게 좋지 않을까」) — a script that looks first and wakes the bot only when there is something new was on no bot's screen. Those are marked `script`, `session` or `loop` with the command; the label wakes nothing and changes no run. Of each: the schedule in words (`describeSchedule` — «Weekdays at 09:00», else «Cron <expression>»), the next run or paused, the last run with its note (why it failed), the job's own stop reason. Run now · Pause / Resume · Edit (the Loop tab's Autocron form), and **New job that wakes it** (a prompt filled in: look at your open items) or **New tidy-up job**. Agents make most of them (the person, round 2), so under a new job's form stands the same job as a `clim cron new` line, with Copy for agent (that line and the `POST /v1/crons` body). Read every 5 s while the tab is in front and after each action — main sends `cron-state` to the Loop tab only |
| Another Mac's bot | Read there when it is picked (and Refresh): `GET /v1/bots/:name` (new: the row and the home's text, masked there) and `GET /v1/crons`, down to that bot's jobs, and `GET /v1/bots/:name/webhooks` (no address: that Mac's port is not in the answer), each field checked again here. An older app there has no `GET /v1/bots/:name`: the memory summary from `GET /v1/bots/:name/memory`, «update it to see this here». Wake…, Undo and a job's Run now · Pause · Resume are that Mac's routes; Edit and New are off («made and edited there»). MEMORY.md, SOUL.md and the command are saved through that Mac's `POST /v1/bots/:name/files/:file` and `/command`, with its checks; Open in editor is off (the file is there) |
| Another Mac's row menu | The row swallowed the right-click (`SidebarRemoteBotRow`). Now the same menu as this Mac's, through that Mac's API: Items…, Wake… (its one-line box under the row), Bot settings…, Go to session (the row's press), View memory… (the tab, read only), Undo last tidy-up (off with the reason until that Mac's memory summary — read as the menu opens — says it can) and Remove from Sidebar. With this Mac's Control API off, Wake… and Go to session are off and say why |
| Remove from Sidebar there | `hiddenBots` also takes `<host id>/<name>` (`isHiddenBotEntry`): the same name can live on both Macs, hiding one leaves the other. «N removed — Show» and Settings › Sidebar count and put back both |

## A bot's shown name and picture (2026-12-23, report 55b297f1)

A person may call a bot something else and give it a face. Both are only how it is **drawn**: its real name stays its
folder, its address (`/v1/bots/<name>`), `bot:<name>` on items and the name of its session in the store.

- **Kept in the home**, so every Mac that reads the bot draws the same: `displayName` in `bot.json` beside `command` (one
  line, 40 characters), the picture in `avatar.png` (96px square PNG, at most 64 KB; any picked picture is cropped and made
  small first) or, for one that moves, `avatar.gif` — one of the two. Written under the tidy lock by a rename; a link is
  refused; `null` takes one out.
- **A GIF is kept as it came** (2026-12-23, the person: «이거 gif 도 들어갈수 있도록»), up to 512×512px, 2 MB and 300 frames. One
  past a limit is refused with every reason and nothing changes: it is never quietly made a still picture. What a file is
  is told by its first bytes, not its name.
- **It moves where the bot is the subject** — its sidebar row, the head of its screen, the phone's Bots group; another Mac's bot too.
  In a tab, the session lists, the Map, the Board and Related it stands on its first frame: those are read for names and
  states, and the same bot would move in three places at once. Under «Reduce motion» it stands everywhere.
- **What moving costs** (june, 2026-12-23, `BOT_GIF_PERF=1` T986 — twelve bots in the sidebar, each its own GIF, middle of three
  5-second samples, % of one core): still pictures renderer 0.02 · GPU process 0; 192px at 10 frames a second 0.72 · 2.3; at the
  limit (512px, 2 MB, 50 frames a second) 2.7 · 6.6 and 54 MB more memory. So the limits stand, and nothing pauses them.
- **`GET /v1/bots` carries the name and the picture's version**, not the picture: that is read once per version from
  `GET /v1/bots/:name/picture`, from another Mac over the call its list already uses.
- **One component draws it** (`BotFace`): the sidebar rows, All sessions, tabs, the header's path, Map, Board, the panel
  beside them, Related and the bot screen; `PhoneBotFace` on the phone. No picture → the icon there before. The real name is
  in the tooltip, and beside the shown one on the bot screen, where both are changed (another Mac's bot too).
- **A session shows its bot's name only while it still has the bot's real one** — one the person renamed keeps theirs.
- A phone draws the pictures of its own Mac's bots; one of another Mac has the name only.

## Consequences

- A bot moves, is backed up or is edited with ordinary file tools; deleting a bot is deleting its folder.
- Two Macs that each run CLI Manager see their own bots folders. A bot lives on one machine; reaching it from another
  goes through that machine's Control API (PR 4); a copy of its notes stands in only while that Mac cannot be read ([0041](0041-a-bots-memory-is-copied-in-the-group.md)).
- The app must read the folder to list bots or check a name (a stat per bot); there is no cache to go stale.
- `MEMORY.md` is plain text the bot is told to treat as notes; the app enforces what goes in it only when a tidy-up
  writes it (above) — a bot or a person editing the file by hand is not checked.
- Remaining risk: a link swapped in between the check (`lstat`) and the open. Node has no openat/dirfd, and the swap
  needs the same user who can already write those files in the bots folder — a same-user local threat, accepted.
- A bot folder deleted and made again under the same name: a session still marked with that name becomes the new
  bot's (the mark is only the name). Left so in the first version.
- Remaining risk (making and clearing a home): a file or folder of the same name slipped in within milliseconds is
  guarded against — the name claimed with `mkdir`, files placed with `link` (no overwrite), a put-back that takes the
  name with its own empty folder first, removal by unlink and `rmdir` only, a mark listing each file's size and sha256 —
  but Node has no `renameat2(RENAME_EXCL)` on macOS, so there is no full atomicity. A half home whose mark is under
  10 minutes old answers `bot_exists` (it may still be in the making).
- Remaining risk (the tidy lock): a stale lock is taken over, and a lock released, by renaming it aside and checking it
  is the one expected; when it is not, it is linked back and the take is `409 tidy_busy`. What is left: in the moment it
  is aside the name is free, and if a third app publishes its own lock right then, the moved lock cannot be linked back
  (`EEXIST`) — its owner and the third app both go on holding a lock. MEMORY.md and the archive are compared right
  before they are replaced, so the later write is `409 memory_changed`/`archive_changed` unless it falls between the
  other's compare and its rename. Where `ps`
  gives no start time, a live pid is taken at its word (a reused pid then keeps a dead app's lock until it is 2 minutes
  old).
- The re-add guard and Undo read the last 1,000,000 bytes of `log.jsonl` only: a tidy-up logged before that is no
  longer guarded against or undoable.

## Reversal

If bots must be listed or woken on a Mac that cannot read the home (the bot lives elsewhere and the person wants it
seen here without that Mac's API), or a sync of homes between Macs is chosen, the app would keep a mirror of bots — and
this record's «no bot list in the app» goes. If a person regularly wants two live sessions of one bot, «one session per
bot» goes — and with it the refusal to mark another session.

## Amendment 2026-12-27 — another Mac’s bots in the phone list (fa251c9f)

Show the sidebar’s remote bots after this Mac’s bots. The host id and bot name identify a row.
Show Bots and hidden rows apply here too. The phone can open a chat that this Mac already lists.
A sleeping bot, an unlisted session or a Mac that does not answer gets an explanation in its row.
If this Mac’s Control API is off, the phone says so once for the whole group. Other Macs have
not been asked, so none is marked Offline for that reason.
Remote counts are labels. Waking and answering would need a separate decision in 0009.
Keep the fold on the phone, initially open, and show the total waiting count even when folded.

The desktop still requests a fresh list on opening, every 20 seconds in front and on window focus.
A timer arriving 19,990 ms after the last one still reads. Focus can follow a timer immediately.

Only the phone checks the age of the last read. A visible list asks on its existing sessions poll.
For 20 seconds from the start of a read by the desktop or any phone, phones reuse the result.
After that the first phone poll can start a read. Both clients share in-flight reads and the
30-second retry delay after failure. The phone returns the last list without waiting for ssh and
picks up a completed read on its next poll. No phone timer runs on the Mac.
If reading these lists on a phone costs too much, remove the request from the phone and keep the sidebar.

For 2 / 5 / 10 Macs including this one, a single reader with 8 bots per peer needs at most 1 / 4 / 9
GET /v1/bots requests over 1 / 4 / 9 ssh calls per normal round. Phones polling within 20 seconds of a sidebar read
add zero calls. Example JSON for sleeping bot0 through bot7 in /bots, no items, memory
or workspace paths, totals 985 / 3,940 / 8,865 bytes from peers. With labels like Mini0 and
ids like h0, the corresponding rows add about 903 / 3,567 / 8,007 bytes
per phone poll, with no extra HTTP request from the phone. Estimates exclude headers and initial
connection setup. Paths and display names change the size.

## Amendment 2026-12-29 — Bots and Leads share the sidebar section and the phone List

A lead often has a single project and no bot home. Give those sessions the same short route into Chat
without making a second list of bots. Show Bots controls the whole section. Each device remembers
its choice, initially Bots. The Preview mark stays in Settings and the View menu (0022).

Leads follows sidebar order. It includes sessions this Mac can open on another Mac, skips bot sessions
on either Mac and leaves out reply threads and hidden sessions. The count includes every descendant
in the unfiltered Tree. A press opens Chat for an agent. A shell keeps its saved view so a remote
conversation discovered later can still open in Chat. Rename uses the shortcut’s temporary row when
the session has no visible row. Revealing a bot returns to Bots and switching views preserves drafts.
Switching views stops a pending sidebar wake from taking the screen. Its error still appears under
the bot and a Talk started on the Bots tab still opens.

Each button counts what waits on its side: questions for visible bots, waiting leads. Both counts
show whichever side is chosen. Show Session Status controls the Mac’s dots and waiting lead count. Bot questions
always count. The phone keeps its own dots and counts regardless of the Mac’s status settings.
Opening a lead in Chat focuses the composer on the Mac and leaves the phone keyboard down.
The phone uses the existing sessions response for lead IDs and descendant counts, even with Tree
turned off. In the phone List, a bot’s second line starts with its Mac’s name when known. Neither
view starts a poll or grants new actions (T2053).

## Amendment 2027-01-01 — bots that are asleep are not listed in the sidebar (20b031bb)

The person, pointing at a row with a moon: 「sleep 으로 들어가면 여기선 안보이는게 좋을듯함.」 The section keeps to
the bots that are awake or wait for the person, as the phone's list has since 2026-12-31. One rule decides for both
(`isBotListed`): a bot is left out while it is asleep, asks nothing and nothing goes on in its row. This Mac's bots and
other Macs' alike.

- A bot whose state is not known (`unknown`, `elsewhere`) is not taken for asleep. One whose Mac stopped answering keeps
  what the last list said. The phone, which draws it «Offline», lists it.
- Asleep and still listed: being woken, while its row says why something was refused, just made, for the moment Go to Folder
  points at it, its menu or items list open, or the keyboard in its row, which would go with it.
- A row does not go from under the pointer: a bot that falls asleep keeps it until the pointer leaves the section, so
  nothing slides under a press. One that wakes comes in at once. That is some 55 times a day with 19 jobs that wake
  bots, one press in thousands even if each took a quarter of a second to see.
- Why a bot was not woken or opened, from either place, is kept where both Wake boxes keep their line (`wakeDrafts`). The
  row says it for a minute (`ROW_SAYS_MS`) and is held that long, whatever the bot does meanwhile: the lists tell of a
  bot's state later than the answer comes, so the state cannot say when a reason is over. The Bots tab and the row's
  Wake box say it until the person does something about it: Escape in the box, a press on the row, another try, a word
  typed. The line itself stays. «Write what the bot should do first.» is no refusal.
- «Show bots that are asleep» is a switch under Show Bots (`showAsleepBots`, unset: off, open to `PATCH /v1/settings`).
  With every bot asleep one line says so and names it. Bots taken off the section are «N removed», no longer «N hidden».
- A sleeping bot is reached from the Bots tab (View ▾ › Bots), every Mac's. Work's find has this Mac's only.

If people keep turning the switch on, make it the default again.

## Amendment 2027-01-01 — a question can be marked read (19a6e1b7)

The person, at the yellow count on a bot's row: 「확인했음 버튼이 있으면 좋을듯함.」 What the bot asked was something for the
person to do within a month. It had been read, there was nothing to answer yet, and the count stayed yellow.

- **A check on each question**, the inbox's, at the card's top right: read, and unread again on a second press. Only the count
  changes. The item stays `needs_you`, the question can be answered, and the bot is told nothing.
- **It is kept on the question** (`ask.readAt`), on the Mac the checklist is on. So every Mac shows it, and a question asked
  again is a new one that nobody has looked at, in the same words too.
- **Yellow is for what nobody looked at.** With some read a row's count is of the rest. With all read it stays there, grey,
  with how many there are: they still wait for an answer. The sums and the header's dot have nothing to say then and go.
  Words (the bot's menu, the Bots tab's line) say all of them.
- **Which count the unread.** Rows, which turn grey: the bot's, in the sidebar, the Bots tab and on the phone, and the
  Checklists tab's. Sums, which go: «Bots» over the section, here and on the phone, the closed sidebar, the header's dot.
- **Which count the cards under them,** read or not: «Needs you (N)» in a bot's items list, which on the Mac is
  yellow while one of them is unread and on the phone has one quiet colour, and Work's «Waiting for you». They are lists to
  answer from, and a card read there stays in its place.
- **A bot that is asleep stays listed** while a question of it is not answered, read or not. Marking one read would
  otherwise take the row away.
- **An older app on the bot's Mac** does not say `readAt`, and no button is drawn. Asked all the same, it has no such route,
  and the person is told that nothing was changed. A Mac that hears of the bot's only through an older app does not get the
  mark, nor its being taken off, and updating that app does not bring it: the next press on the bot's Mac, or the next
  question, does.
