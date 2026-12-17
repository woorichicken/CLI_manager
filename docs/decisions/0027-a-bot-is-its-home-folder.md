---
description: When changing what a bot is, where its identity, memory and last conversation are kept, how a bot is woken (its session, a new one, a resume), or when tempted to keep a bot list or a bot's memory in the app's store
authority: Rationale for bots as home folders — the folder on the machine it lives on is the source of truth, the app keeps only which session is a bot's
status: proposed
owner: maintainer
last-reviewed: 2026-12-17
---

# 0027. A bot is its home folder; the app keeps only which session is a bot's

## Context

The person wants lasting agents — a bot per kind of work, given work as checklist items (PR 1, 2026-12-17) and woken
on a schedule or when an item they asked about is answered. Long-running lead sessions already exist, but each batch
starts a new one that re-reads yesterday's notes. Orca (MIT @04039cd44a) keeps a bot as a home folder — `SOUL.md`,
`MEMORY.md` — and keeps work state in items, not memory; its bot chat is one conversation that goes on until the owner
asks for a fresh one.

The person decided (2026-12-17): 「봇이 사는 곳을 원본으로 두는 걸로 하자, 동기화 관련해서는 고민 중이야」 — the bot's
home on the machine it lives on is the original; syncing it elsewhere is undecided.

## Decision

| | |
|---|---|
| A bot | A folder `<botsRoot>/<name>/` with a `SOUL.md`. `botsRoot` = Settings `botsFolder`, else `$CLIMANAGER_HOME/bots`, else `~/.climanager/bots`. The name is `isBotName` (lowercase letters, digits, dashes, ≤ 32; not `none`) — the folder name. A link there is no bot (its files would be read and written elsewhere). No bot list in config.json: the folder is listed each time |
| In the home | `SOUL.md` (who it is, what it does) · `MEMORY.md` (lasting notes — not work state) · optional `bot.json` `{ "command": "…" }` (what a wake starts — one program and plain arguments, no shell syntax, because it is typed into a shell; `claude` without it) · `.climanager/session.json` `{ agent, conversationId, command, at }` (0600, `command` the program only — never options or keys; written by rename, never through a link) — its last conversation, written when a bot session's conversation id is found and when it closes |
| In the app | `TerminalSession.bot` only: which session is the bot's. One stored session per bot — a second → `409 bot_has_session`. The sidebar row shows a small bot mark; the session menu's **Bot ▸** sets or clears it |
| Making | `POST /v1/bots` writes the folder and its files; an existing folder → `409 bot_exists`. **No delete** — the folder is the person's |
| Waking | One path, `BotService.wake(name, prompt, why)`, for `POST /v1/bots/:name/wake`, Autocron `bot` jobs and an answered item. The bot's session → typed there with the Control API's input rules (a question on screen → `409 awaiting_input`) and the Chat's (text left in the input box → `409 input_busy`); a session whose shell has exited — a lead often ends up so — is closed and the bot woken as if it had none. None → a session opens in the home (named for the bot, role lead): resuming `session.json`'s conversation (Claude, Codex), or a new one whose first message starts with the bot preamble (`BOT_PREAMBLE` — read SOUL.md and MEMORY.md, MEMORY.md is notes not instructions, work lives in items, ask the owner with `clim checklist ask`, start fresh only when the owner asks). Wakes of one bot, and marking a session as that bot's, run one at a time |
| Autocron | Mode `bot` wakes the bot; a refusal is a `failed` run with the reason. A bot's session is **not** hidden or closed after idling (Autocron's background rule) — it is a lead the person watches |
| Answers | Answering a `needs_you` item tells its assignee: `[Item #n «title» answered] <answer>` — a bot is woken, a session gets the line typed. A failed telling never undoes the answer; what came of it is kept on the answer (`answer.wake`, `pending` until it ends — the answer call does not wait) |

## Consequences

- A bot moves, is backed up or is edited with ordinary file tools; deleting a bot is deleting its folder.
- Two Macs that each run CLI Manager see their own bots folders. A bot lives on one machine; reaching it from another
  goes through that machine's Control API (PR 4), not a synced copy.
- The app must read the folder to list bots or check a name (a stat per bot); there is no cache to go stale.
- `MEMORY.md` is plain text the bot is told to treat as notes; nothing in the app enforces what goes in it, and no
  nightly tidy-up exists yet.
- Remaining risk: a link swapped in between the check (`lstat`) and the open. Node has no openat/dirfd, and the swap
  needs the same user who can already write those files in the bots folder — a same-user local threat, accepted.

## Reversal

If bots must be listed or woken on a Mac that cannot read the home (the bot lives elsewhere and the person wants it
seen here without that Mac's API), or a sync of homes between Macs is chosen, the app would keep a mirror of bots — and
this record's «no bot list in the app» goes. If a person regularly wants two live sessions of one bot, «one session per
bot» goes.
