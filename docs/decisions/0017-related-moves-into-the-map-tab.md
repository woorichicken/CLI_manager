---
description: When changing where a session's related sessions are shown, ⌘⇧L, the Map tab, the header's Related button, or when tempted to bring back the Related modal
authority: Rationale for a session's related sessions living in the Map tab (Around → List) instead of a modal
status: active
owner: maintainer
last-reviewed: 2026-12-04
---

# 0017. A session's related sessions live in the Map tab, not a modal

> Decided 2026-12-02 with the author for agent visualisation ④ (mock `review-agent-viz/mock.html` — the Map tab
> `#maptab`, the forest `#graph`, around one session `#focus` and its list `#rellist`; captures r2-graphAll ·
> r5-graphFocus · r5-relList). Built 2026-12-02 in `feat/agent-viz-map`.
>
> Amended 2026-12-02 after the author reviewed ④ (item 3, «header Related · ⌘⇧L → Around · List»): «헤더에 related 가
> 없어지는거 아니야? 옆에, view 에 tab으로 남고» — the header button goes too; the Map tab is the way in. Built in
> `feat/agent-viz-no-header-related`.
>
> Amended again 2026-12-04 (the author, through the fb-1203 lead): «related 다시 추가하고 + 설정에서 끄고 킬수 있게끔
> + 아이콘 하나였으면 좋겠음» — the main header gets the button back, as one icon behind its Header buttons switch;
> the Map tab stays the place it opens. Built in `fix/related-header-btn`.

## Context

Two screens answered «who is around this session»: the Related modal (header button, ⌘⇧L — Above · Beside ·
Below lists, Sort, name filter, New session, Copy for agent, Open side by side) and, new in ④, a Map tab that
draws every session in layers by who opened whom. Keeping both meant two copies of the same relation rules
(groups, filter, Also related, hand-added pairs) drawn two ways, and two places to look.

The mock put the modal's list inside the Map tab: «Around <session>» shows the same relations either as the old
list (List) or as a small map (Map), with the relation filter shared.

## Decision

- **The Related modal is gone.** Its list (`RelatedList.tsx`, moved from `RelatedSessionsModal.tsx`) is the Map
  tab's «Around <session> · List» view, with every tool it had: name filter, Sort, (i) help, New session, Copy for
  agent, Open side by side, Add by hand, ×.
- **The main header has a Related button, one icon** (`Waypoints`, no word, no count — 2026-12-04; it was gone
  2026-12-02 to 12-04). It is the same toggle as ⌘⇧L: Map › Around the session on screen › List, and pressed again
  while that is in front, back to the session. It sits in the main header only — not in a split pane header (wide
  or compact), not in the grid window; in split view the main header keeps it (smaller, like the checklist and
  plugin buttons there) and it acts on the active pane, as ⌘⇧L does. Settings › Sidebar › Header buttons has its
  switch, on by default, saved as `hiddenHeaderButtons` `'related'` — the id the old button used, so a person who
  turned it off before 2026-12-02 finds it still off. Below 640px wide the main header hides it (the row is full there
  and the icon would push Settings off the window); ⌘⇧L still works.
- **The ways in:** the header's Related button; the sidebar's View ▾ › Map → (every session) then Around ▾ to put one in the middle; a
  double-click on a pill (centre the map there); and **⌘⇧L**, which opens the tab around the session on screen (the
  focused split pane, else the active tab), List first. ⌘⇧L again on the same session sends the tab behind (back to
  the session). The action id `toggleRelated` is kept so a person's rebinding still works; its label is
  «Map — Around This Session».
- **List and Map share one filter** (All · Above · Beside · Below, `climanager.related.filter`) and one Sort
  (`climanager.related.order`).
- The session Rename shortcut applies when a session is on screen. If the Map or Board is in front, the key leaves the
  session name alone until a session tab is shown again.
- **The Map tab is an app page tab** like Board: not saved, ⌘W closes only the tab, a session coming on screen
  sends it behind. While it is open in the main window the status poller runs (reason `map`, IPC
  `app-page-tab-open` — the same reason set as Board, `src/main/statusPollerReasons.ts`).
- **The grid window has no Related button, as before** (it never had one): it has no tab bar to open the Map in,
  and ⌘⇧L does nothing there.

## Consequences

- **The count is gone from the header.** The old button showed how many sessions were related to the one on
  screen (kept pairs, both ends still open); the icon that came back on 2026-12-04 shows none («아이콘 하나»). The
  Around list's filter shows counts per part of the tree, which is a different number (Beside counts siblings,
  which are not stored pairs).
- **2026-12-02 to 12-04 the header had no way in** — only View ▾ › Map → and ⌘⇧L. The author asked for it back
  within two days; the icon is the visible way in again, and turning it off leaves ⌘⇧L.
- A quick glance costs a tab switch: the modal sat over the session and closed with a backdrop click; now the
  tab covers the session area and Esc / ⌘⇧L / a click on a session tab goes back.
- At a narrow window with the sidebar open, the tab gets only the session area (about 110px at 390 wide); the
  modal covered the whole window. Tests that judged the 390 layout now close the sidebar first.
- A mouse click on a map pill acts 260ms late (`MAP_CLICK_DELAY_MS`) so the first half of a double-click
  («center the map here») does not open the session. ⌥ click and the keyboard act at once.
- **2026-12-03 (reports b943c54c · cd60f1da):** a mouse click on a map pill — and on a Board card — no longer leaves for
  the session. It opens the session in a panel beside the page, the card Chat's reply threads use (resize, ✕, Esc),
  with «Go to session» for the old move; an agent session's Chat can be read and sent from there, a shell's panel shows
  its last lines only (a terminal there would resize the session's pty while its view is hidden — Terminal Rendering
  Invariant 2). Enter on a pill or a card still goes to the session; ⌥ click and double-click are unchanged.
  In the panel Esc closes the panel, even with the focus in its message box while the agent works: Stop there is the
  panel's Stop button only — a glance at another session must not interrupt it (the session's own Chat still stops
  on Esc). Reading a session in the panel is not «seeing» it: a finished turn keeps its green dot until the session
  itself is on screen (as in a reply-thread panel).
- On the Map, a pair the Control API made by first input (`connected` — stored only before
  [0020](0020-reaching-a-session-is-not-a-relation.md)) is drawn like `opened` (solid), and a pair
  that lost its place in the tree is a grey dashed line across the layers — the mock's legend shows only opened and
  added by hand.
- The phone's session header has its own Related sheet (agent visualisation ④'s phone pair, T247). Its Map view came later
  (`phone/PhoneMapPanel.tsx`, T499 · T500) and does its own layout, search and list of leads for a 344 px screen (T1050–T1054).

## Reversal

Bring a quick overlay back (keeping the Map tab) if two or more reports say the tab switch is too slow for a
glance, or that people want the related list over another tab (a plugin, Board) without leaving it.

Put the count back on the header icon if two or more reports ask for the number without opening the Map. Take the
icon away again only if the author asks — it was taken away once (2026-12-02) and asked back two days later.
