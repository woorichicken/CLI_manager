---
description: When changing whose quick replies a Mac uses («Quick replies from»), how another Mac's list is read or shown, what an edit does meanwhile, or when tempted to let several Macs edit one list
authority: Rationale for one Mac owning a list of quick replies and the others only reading it
status: active
owner: maintainer
last-reviewed: 2026-12-29
---

# 0042. A Mac can use the quick replies of another Mac of its group

**Built 2026-12-29 (`QuickReplySource.ts`), not released.** The person (2026-12-29): quick replies too should be shared in the group.
Builds on [0035](0035-macs-in-one-group.md) (who is in the group) and follows [0034](0034-shared-work-has-one-owner-mac.md) (one owner Mac).

## Context

Quick replies (Settings › Chat) were each Mac's own. To have the same ones, one Mac's list was written over another's, again after every change.

## Decision

1. **A list has one owner, the Mac it was made on.** Settings › Chat › «Quick replies from» is This Mac, or one other Mac of the group. Another Mac's list is only read here; it is
   changed on that Mac.
2. **This Mac's own list is never touched.** It stays in `settings.chat`. The choice and what was read are beside it, in `quickReplySource` of `config.json`. Back on This Mac the own
   list is there as it was, and an app from before this shows that one.
3. **Each Mac chooses for itself.** Nothing in the app changes what another Mac uses.
4. **A Mac that uses another one's list is not followed.** It says whose list it uses, and that is shown. So two Macs that choose each other do not go round in a circle.

### How it is read

- `GET /v1/quick-replies` (1.61 and later) of the chosen Mac, at the address the group knows it by (`HostCatalog.groupHostOf`), through `OwnerCalls` as for other Macs' items. The
  exchange of 0030 has no new field.
- When a Mac is chosen, and then with each answer of it to that exchange: about 10 s with a window in view, up to 5 minutes at rest. One question at a time.
- No answer, or one that does not read: the last list stays in use. Before the first answer this Mac's own is used.
- An answer counts only for the choice it was asked for.
- A choice is one Mac, by its id. Its list is used while that Mac is in the group that `MacGroup` holds, looked at on each use. While it is not, or the group cannot be read or is refused (a
  disk moved to another Mac), this Mac's own list is used. Nothing is written for that: **a Mac that is taken in again, or met in another group, is the choice again**, and Settings shows whose
  list is used. When it came in, by which clock, and what became of its logins do not matter.
- What Settings says of reading is how the last try of this feature to read that Mac's list ended: «Last try: …» with the reason, also when it ended before anything was sent (that Mac is known
  to be off, or this Mac's Control API is). It is gone with the next one that works, or once another Mac is chosen. Choosing the same one again, or turning its entry of Remote hosts off or
  changing it, leaves it. Before the first try since the app started, and while there is none because that Mac does not answer the exchange, nothing new is said and the list received last is used.
- Met again in another group, that Mac's list as last received can show first, until it is read again.
- What cannot be saved is used until the app quits, and that is shown. It is saved with a later look.
- An id is looked for before a name. Two Macs of one name: the API asks for the id. In the window every line reads differently: a name that is not the only one, or is «This
  Mac», has the start of its id beside it, or all of it. Names are compared, and shown there, with spaces made one and in Unicode NFC. Letters of other scripts that look alike (Latin a, Cyrillic а) are not told apart.

### What uses it

The chips of every Chat, the quick replies of «Send to agent…», the phone page this Mac serves, and `GET /v1/quick-replies` (with `from`). Whether chips show stays with each Mac and
phone. Adding, changing or removing one through the API is refused with `409 quick_replies_from_another_mac`, which names the Mac. Settings' Save and `PATCH /v1/settings` are about
this Mac's own list, as before.

## Options considered

| Option | Why not |
|---|---|
| End a choice for good when its Mac leaves the group | Built and dropped. Telling one membership from the next needs a mark that neither a clock nor a repair of logins changes, for a list that is always shown with its owner |
| Say whether that Mac can be reached now | Built and dropped. It has to be guessed from looks made for another purpose, whose entries and addresses change in between, and each guess was wrong in some order |
| One list that every Mac edits | Built twice and dropped. Which change wins needs versions, starts, a kept copy and a switch per group, for eight short texts |
| Write the list into the other Macs' settings | Their own list is lost, and each change has to be sent again |
| A button that makes the other Macs use this list | Built and dropped. A Mac would change what another one uses, and what came of it cannot be told for certain. Choosing once on each Mac is enough |
| A field in the exchange of 0030 | The list can be read already |

## Proof

T2026 (mixed orders, saving the group and saving the choice failing apart) · T2027 (each case; with the real group and catalog: taken in again, also with the clock set back, new logins, an address listed anew, started while that Mac is off, a moved disk) · T2028 (REST and MCP between Macs, 1.67.0 made up as the owner) · T2029 (Chat and phone) · T2030 (the Settings window,
350–1280) · T2031 (real apps; with `T2031_OLD_APP_ROOT` one of an older build).

## Consequences

- While the owner is off, the list cannot be changed.
- A Mac that lost its Mac id is another Mac: its list is chosen again.
- Keyboard shortcuts are not covered.

## Reversal

Wrong if people often want to change the list from a Mac that only reads it: then send that edit to the owner, as 0034 does for jobs, before letting several Macs own it.
