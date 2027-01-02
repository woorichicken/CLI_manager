---
description: When changing which Control API calls relate two sessions, the relation edit API (POST/DELETE /v1/sessions/:id/relations), or how a lead or a session that opened others is shown
authority: Rationale for relations coming only from creating and editing — not from reaching a session — and for the crown leaving the sidebar and the phone; amends 0006's relation side
status: active
owner: maintainer
last-reviewed: 2026-12-12
---

# 0020. Reaching a session is not a relation

> Decided 2026-12-04 with the maintainer (batch `session-relations-1204`, eli5 page
> `~/Downloads/_batches/session-relations-1204/eli5-relations.html`, the four recommendations taken as
> written). Amends [0006](0006-control-api-reaches-every-session.md): access stays as 0006 has it; what
> changes is what a call *means* for Related.

## Context

[0006](0006-control-api-reaches-every-session.md) let the API reach every session. Related grew on top of
it: opening a session with `X-Caller-Session` stored an `opened` pair, and the **first input** into
another session — `input`, connecting a conversation, a fork's caller — stored a `connected` pair. Reads,
waits and focus had already stopped relating anything (fb-1117: a lead that only looked at a session
became its parent).

The maintainer's words (2026-12-04): «마스터 세션이라는 개념이 애매하다 … 내가 특정 세션을 보는게 관리라고
생각되어지지는 않는데» and «에이전트는 각 세션에 접근 가능해야하는데, 그게 관계를 의미하는건 아니라고 생각해.
세션을 만들고 edit 하는 등의 특정 API 에서 업데이트 하는게 맞지 않을까». On the store that day, 25 of 64
pairs were `connected` — a chief that had typed into a lead once became its parent in the Tree, the Board's
lanes and the Map, and 10 sessions had two parents (one opened, one typed).

The crown (rose row + crown, the phone's crown) marked a session that had opened others in the last 30
minutes. It answered "who is directing" by a side effect of the API, while the role (lead · work · talk ·
watch, [0015](0015-session-role-and-tags.md)) already says it on purpose.

## Decision

- **Relations come from creating and editing, not from reaching.** They are stored by: opening a session
  with `X-Caller-Session` (`opened`), a fork — the Chat's or the API's — from the parent to the new session
  (`opened`), `DELETE /v1/sessions/:id?handTo=` (the pairs move), the person's hand (drag, Map › Related
  Add / remove), and **the relation edit API** below. Input, connecting a conversation, a fork's caller,
  read, wait and focus relate nothing. They still set the AI mark — access is 0006's.
- **The relation edit API.** `POST /v1/sessions/:id/relations` `{ "child": "<id>" }` puts `child` under
  `:id`; `DELETE /v1/sessions/:id/relations/:other` takes a pair apart; MCP `add_session_relation` /
  `remove_session_relation`. It is how an agent says it now leads a session it did not open — the job
  typing into it used to do by accident. An added pair is stored as `manual` (parent first), the same as a
  drag, so the tree treats both alike (the newest hand-added parent wins). No AI mark: an edit, not a touch.
  - A pair already shown, in either direction, is left alone (`200 added: false`).
  - A loop is refused (`409 would_loop`), the same check as a drop in the sidebar.
  - **A pair the person removed by hand is refused (`409 removed_by_user`)** — only their hand brings it
    back. Not in the four points shown on 2026-12-04; the lead confirmed it the same day.
  - **The API takes apart only what the API made** — the rule of [0007](0007-api-cleans-up-only-its-own-registrations.md):
    an `opened` pair from an API open, an old `connected` pair, a pair the API added (stored with
    `source: 'api'`, since a dragged pair is stored the same way). A pair the person dragged in is
    `409 added_by_user`; a reply thread (a fork's anchored pair) is `409 reply_thread`. What it takes apart
    leaves no marker, so the API can add it again. (The lead's call on 2026-12-04, after the first draft let
    the API take apart any shown pair.)
- **No crown.** The sidebar row and the phone row no longer draw a session that opened others apart. A lead
  is shown by its role icon. On the phone the row's icon slot follows the Mac's order: role > template
  logo > AI robot. The renderer's master store and its IPC (`control-api-masters`) are gone.
- **The API fields stay one more release.** `openedBy` stays (the `climanager-session` skill counts with
  it). `orchestrator` is deprecated: still filled, documented as such, removed once the skill stops reading
  it (`docs/release-todos.md`). **Removed on 2026-12-25**: the skill had stopped reading it by v1.45.0.
- **Old `connected` pairs stay.** They are not created any more and are not deleted: 6 leads hung under the
  chief only through one. The person removes any by hand.

## Consequences

- A chief or lead that types into a session it did not open no longer becomes its parent. To be its parent
  it calls the relation API (the skill's `clim` gains a command — `docs/release-todos.md`).
- Before this, a fork or input that was refused had already stored its `connected` pair (backlog item,
  2026-11-17); that path is gone with the pair.
- On the day of the change three crowned sessions had no role; they get `lead` once, by the person's batch,
  when this ships.
- An old app answers the relation API with `404 no_route`.

## Reversal

- If agents keep forgetting to call the relation API and the Tree goes flat, make `POST /v1/sessions` and
  the fork carry the relation (they already do) and have the skill call the API when it adopts a session —
  do not bring back "first input relates": it is what made reaching look like managing.
- If a "who is directing now" mark is wanted again, derive it from the role and the tree, not from API
  traffic.

## Amendment 2026-12-12 — a closed session's children move up to its parents (fb-1212 39d95d19)

The maintainer's report: «세션을 닫았을때, 지금 보면 1->2->3일때, 2를 지우면 1->3이 되어야하는데, 그게 아니라, 부모 세션이
없어짐». Closing a session used to delete every pair it was in, so 3 fell out to «Not in a tree». The tree is a record of
who leads whom; taking the middle out must not cut the rest off.

- **When a session closes, what hung under it in the tree hangs under what it hung under.** The tree is the sidebar's
  (`splitTreeRelations`: a hand-added parent beats the opener, removed pairs left out, only sessions that still exist).
  **Every tree parent takes every tree child**, the rule the Map already uses to bridge a hidden session
  (`bridgedRelations`). A closed root leaves its children as roots, as before.
- **The new pair is the child pair moved up**: the same kind, **the same time** (`at` — so a hand-added parent still wins
  and children keep their order) and the same `source`. **Its anchor is dropped**: a reply thread of the closed session
  is an ordinary session under the parent now. The API still did not make that pair: it is stored with
  `fromReplyThread` and `DELETE …/relations/:other` refuses it with `409 reply_thread`, as it refused the thread (the
  rule of 0007; a dragged pair moves up as `manual` without `source` and stays `409 added_by_user`).
- A pair the two sessions already have — either direction, a removed one included — is left as it is: the person's
  removal stands, and no loop or second pair appears.
- **A hand-over (`DELETE /v1/sessions/:id?handTo=`) does not bridge**: the heir takes the closed session's place above
  and below, as before. Being a reply thread is not part of the place (2026-12-22, #464 review): the heir has a conversation of its
  own, so its pair with the session above goes without the anchor.
- **A bot's session does not bridge either** (decision 0027 «A bot's relations follow the bot», 2026-12-20): what hung
  under it is kept for the bot and put back under the bot's next session.
- Every way of closing goes through the same `SessionRelations.forget` (the sidebar, ⌘W, a tab's End Session, the
  Board's and the Map's menus, End All, the API, the phone's End session, deleting a workspace), so all of them do this.
  Turning off Home or removing a worktree outside the app keeps sessions and their pairs until the sessions close.
  The lead confirmed the four choices above (every parent, time kept, anchor dropped, no bridge on a hand-over) on
  2026-12-12.

## Amendment 2026-12-22 — another Mac's session that left the list keeps its place (fb-1222)

A session another Mac owns is closed here when that Mac stops listing it, and this Mac cannot tell an ended session
from a terminal host that restarted. It was treated as ended: its pairs were bridged away, and nothing brought them
back when the same session was listed again seconds later (15 pairs were put back by hand on 2026-12-22).

- It still leaves the tree as a closed session does, so what hung under it stays reachable meanwhile: each child goes
  under the nearest session above that is here. Such a pair is a stand-in (`standIn`), worked out again from the pairs as
  they were made whenever a session leaves or comes back — so two in a row may come back in any order. Nothing goes above
  a bot (decision 0027).
- Every pair it is in, the ones a person removed included, waits in `awaySessionRelations` for 14 days, at most 500 pairs
  (the sessions away the longest go first). After that the session counts as closed: what hung under it goes to what it
  hung under for good, also when that one is itself still away.
- When both sessions of a pair are here again it returns as it was — kind, time, who made it — and the stand-in goes. A
  pair a person or the API makes meanwhile is no stand-in and stays, and no loop is closed.
- Since 2027-01-03, removing another Mac’s session from this list also sets its pairs aside. The same session can
  return through a link or the sidebar while its terminal keeps running. An explicit hand-over still transfers
  its pairs to the chosen session. Ending a local session still drops its pairs.
- A session kept for a sleeping bot (decision 0027) waits the same 14 days: it is not «closed» for being missing, the
  bot's next session gets the pair even while it is away — waiting in `awaySessionRelations` — and after 14 days the
  kept pair goes (2026-12-24, T1131).
