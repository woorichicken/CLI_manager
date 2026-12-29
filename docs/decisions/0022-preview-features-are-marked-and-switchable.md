---
description: When adding or removing a Preview mark, deciding whether a new feature ships as Preview, or when tempted to add a separate Preview settings group or a beta build instead
authority: Rationale for marking little-used features «Preview» inside the one app with a small mark above their names — no switch, no separate group, no beta channel — and which features carry it
status: active
owner: maintainer
last-reviewed: 2026-12-27
---

# 0022. Little-used features carry a small Preview mark above their names — no switch, no separate group

Agreed in review 2026-12-05 (talk-preview-1203, five rounds); built in the same change as this text
(`components/PreviewMark.tsx`, `src/shared/preview.ts`, T362). The person: «스위치 없이 표시만 … 이게 프리뷰상태라는것만 전달되면
되는거여서».

## Context

v1.43–v1.46 shipped several features that only their author has used: remote sessions (0018 · 0021), Board and Map
tabs (0017), Antigravity and OpenCode Chat, plugin Browse (0019) and the phone's new write paths (memo, pin, folder —
0009 amendments). Nothing in the app told a person that these are newer and may still change: the app had no
preview, beta or experimental notion (`grep` 2026-12-03 — only Codex's own `/experimental` command name).

The person asked (2026-12-03): «별개로 preview 가 있어야할거 같아. 우리가 많이 사용 안해본 부분들 필요하다고 생각해».
A separate beta build was considered and set aside: it splits users across two builds, and the release pipeline
(`docs/operations/CLAUDE.md`) has one channel.

## Decision

- **A mark, not a switch.** The point is to tell a person «this is new and may still change», nothing more. No
  feature is turned off, hidden or gated; no setting stores anything. A Settings pane with a switch per feature was
  drawn (rounds 1–4) and dropped: «preview 를 따로 둔다기보다는 목차 이름 위에만 붙으면 된다» and then «스위치 없이 표시만».
- **One look everywhere.** A small `PREVIEW` word (7.5px, weight 600, violet `#a78bfa`, upper case) sits **above**
  the name, left-aligned with it (`PreviewMark`). The row grows by that one line; its icon, arrow, shortcut and
  trailing text stay. Chosen over a pill beside the name (too big), a dot, a flask, a trailing word or tag — each cut
  «Antigravity» / «OpenCode» in the narrow + menu or wrapped «Remote hosts» (review round 3). The word is CSS
  `::before` with empty alternative text, so a row's text, its accessible name and search stay the name. It adds no
  tooltip — a title on the name would replace the row's own (the + menu's install hint). Plain CSS, so the phone page draws the same mark.
- **Where it shows** — the list is `src/shared/preview.ts` plus the phone menu:

  | Feature | Mark shows on |
  |---|---|
  | Browser extensions (0026) | Browser toolbar and Extensions panel (`PREVIEW_BROWSER_EXTENSIONS`) |
  | Remote sessions (0018 · 0021) | Settings list › Remote hosts |
  | Plugins, Browse (0016 · 0019) | Settings list › Plugins; Settings › Plugins › the Browse heading |
  | Board and Map tabs (0017) | View ▾ › Board →, Map → |
  | Memos tab (2026-12-23) | View ▾ › Memos → |
  | [Bot webhooks](0031-bot-webhooks.md) | Settings list › Bots |
  | Text hooks ([0040](0040-text-hooks-add-words-after-a-compaction.md)) | Settings list › Hooks |
  | Bots (0027) | The sidebar's «BOTS» heading (`PREVIEW_SIDEBAR_SECTIONS`), Settings › Sidebar «Show Bots», and View ▾ › Bots → (the bot detail tab, back on 2026-12-22 — `PREVIEW_TAB_PAGES`) |
  | Antigravity and OpenCode | Folder + menu › their two rows |
  | Phone writes (memo, pin, folders — 0009 amendments) | Phone row ⋯ › Pin to Top · Move to Folder · Memo |
  | Terminal daemon (0023) | Settings › Terminal › the «Keep Sessions Across Restarts» heading (`PREVIEW_SETTINGS`) — the switch is the feature's own on/off, not a Preview switch |
  | Finished-session line (0037) | Settings › Agents › the «Tell the session above when one finishes» heading (`PREVIEW_SETTINGS`) — the switch is the feature's own on/off |
  | Phone Mac order (0024 slice 4) | Settings › Phone › the «Mac order» heading (`PREVIEW_SETTINGS`) — Settings › Phone itself stays unmarked |
  | Documents in the chat (0013) | Settings › Chat › «Show documents in the chat» (`PREVIEW_SETTINGS`) — the switch is the feature's own on/off |
  | Another Mac's quick replies (0042) | Settings › Chat › Quick replies › «Quick replies from» (`PREVIEW_SETTINGS`) — off while it is This Mac |

  The What's new card (`components/WhatsNew/`, onboarding 12-07) marks a page's title when its feature is in this
  list — read from `preview.ts`, not a list of its own.

  Only a name that belongs to the feature carries it. A long-standing name (Settings › Sidebar, Agents, Phone) is not
  marked, because the mark would read as «this whole category is new». The phone's ⋯ «Memo» is the exception: the
  item is older, but from it the phone now writes the memo (0009 amendment 12-02), and the menu has no other name for
  that. The phone's ☰ Board row stays unmarked — the phone Board is a read-only list, not the Mac's Board tab.
- **Entering and leaving Preview.** A feature enters when it shipped in the last two releases or has no usage trace,
  *and* it reaches outside this Mac or still has a known gap. It leaves by a person's decision, in one change that
  removes it from `preview.ts` (or the phone menu) and from this table.

## Consequences

- «Preview» now means three things in the app: temporary tabs (Settings › Sidebar «Open Sessions as Preview Tabs»),
  file / HTML preview, and this mark. The mark's word is not searchable text, so Settings search for «preview» still
  finds only the tab setting.
- A marked row is 9px taller than its neighbours (View ▾, + menu, Settings list, phone ⋯). Tests that measured «one
  line» rows allow that (T326).
- A mark carries no state: there is nothing to migrate when a feature leaves Preview.

## Reversal

- If people still meet a Preview feature by surprise («I didn't know it was new»), a mark is too quiet — revisit a
  switch per feature (the dropped round-4 pane, `_batches/talk-preview-1203/review`).
- If the list passes about eight features, or a feature needs to ship to a few people before everyone, one build is not
  enough — revisit a beta channel.
- If marks stay on a feature for more than three releases without a decision, the entry rule is wrong; tighten it.
