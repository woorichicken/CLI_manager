---
description: When adding or removing a Preview mark, deciding whether a new feature ships as Preview, or when tempted to add a separate Preview settings group or a beta build instead
authority: Rationale for marking little-used features «Preview» inside the one app with a small mark above their names — no separate group, no beta channel — and which features carry it
status: review-needed
owner: maintainer
last-reviewed: 2026-12-05
---

# 0022. Little-used features carry a small Preview mark above their names — no separate group

**Draft — mark and feature list agreed in review 2026-12-05 (round 5), not built yet.** Whether each feature also
gets an on/off switch, and where, is **open — asked 12-05**. The marks exist only as mockups
(`_batches/talk-preview-1203/review`). Turn this `active` in the change that builds them.

## Context

v1.43–v1.46 shipped several features that only their author has used: remote sessions (0018 · 0021), Board and Map
tabs (0017), Antigravity and OpenCode Chat, plugin Browse (0019) and the phone's new write paths (memo, pin, folder —
0009 amendments). Nothing in the app told a person that these are newer and may still change: the app had no
preview, beta or experimental notion (`grep` 2026-12-03 — only Codex's own `/experimental` command name).

The person asked (2026-12-03): «별개로 preview 가 있어야할거 같아. 우리가 많이 사용 안해본 부분들 필요하다고 생각해».
A separate beta build was considered and set aside: it splits users across two builds, and the release pipeline
(`docs/operations/CLAUDE.md`) has one channel.

## Decision

- **One mark, one place per entry point.** A small `PREVIEW` word (7.5px, violet, upper case) sits **above** the
  name, left-aligned with it. The row's height, arrow and trailing text do not change. Chosen over a pill beside the
  name (too big), a dot, a flask, a trailing word or tag (each cut «Antigravity» / «OpenCode» in the 220px + menu or
  wrapped «Remote hosts» — review round 3).
- **No separate Preview group in Settings.** A first draft had its own «Preview features» pane at the bottom of the
  list; the review (2026-12-05, round 5) rejected it: «preview 를 따로 둔다기보다는 목차 이름 위에만 붙으면 된다». In
  the Settings list only a feature that has its own name there carries the mark (Remote hosts, Plugins). A long-standing
  category (Sidebar, Agents, Phone) is not marked, because the mark would read as «this whole category is new».
- **Which features carry the mark** (all five agreed 2026-12-05 — «다 좋고, 이대로 진행»). The «if switched off»
  column applies only if switches are kept — open:

  | Feature | Mark shows on | If switched off, hides | Never touched |
  |---|---|---|---|
  | Remote sessions | Settings list › Remote hosts | Settings › Remote hosts; New session › Where (This Mac only) | Saved hosts; open remote sessions (they reconnect and end as before — 0021's «off stops only new»); Control API `host` |
  | Board and Map tabs | View ▾ › Board →, Map → | Those two View ▾ rows | ⌘4 · ⌘5 · ⌘⇧L and the header Related icon keep working — Related has no other home (0017), and Header buttons already set «hidden, shortcut still works»; tabs already open |
  | Antigravity and OpenCode | Folder + menu › their two rows | Those two rows | Open agy / OpenCode sessions and their Chat; templates that run them; Control API |
  | Plugin Browse | Settings › Plugins › Find plugins | The Browse button — so no GitHub search request | Installed plugins and their own switch (0016) |
  | Phone: memo writing, pin, folders | Settings › Phone pane, above that part — not the list name (Phone is long-standing) | **A permission, not an entry point:** the phone server answers those three POSTs like a view-only device (403) and the phone drops the items | Reading on the phone; the same actions on the Mac |

  Plugins keeps its own global switch (0016) and gets only the mark (Settings list › Plugins) — no second switch.
- **If switches are kept: default on, for new and existing people.** A feature someone already uses must not vanish
  after an update. Only an «off» is stored (`previewFeatures: { <id>: false }` in `config.json`); a missing key means on. The key is named
  apart from `previewSessionTabs` (temporary tabs).
- **The phone shows no marks.** It is one narrow screen; the mark is a Mac menu affordance. Its only change, if switches
  are kept, is the write permission above. (Phone parity line for the building PR: `폰: 함 (쓰기 권한만) — 표시는 안 함`.)
- **Entering and leaving Preview.** A feature enters when it shipped in the last two releases or has no usage trace,
  *and* it reaches outside this Mac or still has a known gap. It leaves by a person's decision, in one change that
  removes its mark (and switch, if any); a stored `false` for it is then ignored — say so in that release's notes, because it
  turns the feature back on for whoever turned it off.

## Consequences

- «Preview» now means three things in the app: temporary tabs (Settings › Sidebar «Open Sessions as Preview Tabs»),
  file / HTML preview, and these features. Settings search for «preview» should find the marked categories as well as the tab setting.
- If switches are kept, every hidden entry point is a branch to test: each switch needs one E2E that turns it off and
  sees the way in gone and the data kept.
- Hiding entry points while sessions stay (remote, agy, OpenCode) means a person can still meet the feature they
  turned off, in a session opened before. That is deliberate.

## Reversal

- If people turn a feature off and then report it «missing», the switch is hiding too much — show the mark only.
- If the list passes about eight features, or a feature needs to ship to a few people before everyone, the single
  build is not enough — revisit a beta channel.
- If marks stay on a feature for more than three releases without a decision, the entry rule is wrong; tighten it.
