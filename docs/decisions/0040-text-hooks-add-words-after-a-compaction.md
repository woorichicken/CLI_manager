---
description: When changing what Settings › Hooks adds to a conversation, when it is added and to whom, the SessionStart entries in the person's ~/.claude/settings.json, who may change a hook, or when tempted to let a hook run a command
authority: Rationale for text hooks — words only, added by Claude Code's own SessionStart hook, set by the person and by any agent
status: active
owner: maintainer
last-reviewed: 2026-12-28
---

# 0040. A hook adds words to a conversation, at its start and after a compaction

## Context

A long session is compacted many times a day (a bot's lead: 63 times in three days, about every 75 minutes), and what stays of rules said earlier
is up to the summary. A rule in a guide is read once. The person asked for the guide to be put in again, as a feature of the app,
and that **every agent can set it** (2026-12-26).

Autocron acts at a time and a notice is typed once into each session. Nothing acted when something *happens* in a session.

## Decision

**A hook is when · for whom · words.** `src/shared/textHooks.ts` holds the rules, `src/main/TextHooks.ts` the store (`config.json` `textHooks`).

- **Words only, never a command.** An agent can write one, so it may not be a way to run something in every session.
- **When**: `start` (Claude Code's `startup`, `clear`) and `compact`. Not `resume`: that conversation already holds the words. Measured on 2.1.358: what a
  SessionStart hook prints is in the conversation right after `/compact`.
- **For**: all, bots, roles, tags, sessions — this Mac's own sessions. A session on another Mac is under that Mac's hooks.
- **`@~/file` is read when the words are added**, not when the hook is saved, so editing the file is enough. When saving, a missing, binary,
  protected (0010's list) or over-long file is refused; one that breaks later leaves a line saying so, and the rest is added.
- **8,000 characters per hook at save time, files included, and 9,000 per session at delivery**: Claude Code keeps only a preview from 10,000 on (2.1.358: 9,900 whole, 10,100 cut; an emoji counts as two). The script counts as it prints: a hook that
  no longer fits — a file grew, or others came before it — is left out whole and not counted as added; one line at the end names the first three left out. Settings › Hooks says so beforehand.

**How it gets there.** While a hook is on, two entries stand under `SessionStart` in `~/.claude/settings.json`. They run
`~/.climanager/hooks/climanager-text-hooks.sh`, which prints what the app wrote for the session named by `CLIMANAGER_SESSION_ID`
(`~/.climanager/text-hooks/`). It needs neither the app nor node, has 5 seconds, and ends with 0 whatever happens. It says nothing in a Claude
outside the app, nor in a `claude -p` an agent runs inside a session (`CLAUDE_CODE_ENTRYPOINT` is `sdk-cli` there).

**The person's file** (0002) is edited apart from the event bridge of Settings › Agents, which can stay off: `src/main/textHookInstall.ts` keeps every other entry in its place,
keeps a copy from before the first time, writes a new file and renames it — only while the old one still holds what was read — and leaves a file it cannot read alone,
saying so in Settings › Hooks. A linked file stays a link. With no hook on, both entries go.

**Who may change a hook**: the person, and every agent through the Control API and MCP, the person's hooks included. In return each hook shows who changed it last
and when, one Undo takes it back, and a removed hook can be brought back for a week (the last 20). A call another Mac passes on counts as an agent and is named `client@Mac`:
its caller can already type into this Mac's shells. The phone has no route to it.

**Looking at another Mac’s local hooks** (the person, 2026-12-27). A hook belongs to the Mac its sessions run on, so on a MacBook the hooks of a Mac mini
could not be seen. Settings › Hooks lists each other Mac's under its own, and the screen of a bot on another Mac shows that bot's: when, for whom, the whole text and when it was last added.
They are read from that Mac's `GET /v1/hooks` while they are on screen (`src/main/otherMacTextHooks.ts`) and nothing is saved here. The answer comes over ssh as written, as an agent that edits a hook needs it; every word of it is masked before the window gets it, and what a hook said before its last change is left out. A Mac that does not answer says so.
A bot's screen names the hooks that name the bot or go to every session, and counts those that go by role, tag or session: the answer does not say which sessions these reach.
Changing these local hooks stays on their Mac: `@~/file` and the sessions to pick from are that Mac's.

## Consequences

- Claude Code only. Codex 0.178 has hooks of its own, which the person must approve once in Codex; not tried.
- A Claude with a settings file of its own (`CLAUDE_CONFIG_DIR`) does not read the entries. agent-swap's account folders link to `~/.claude/settings.json`, so those do.
- A session another Mac opens on this one can start before this Mac knows it (or never, with «Sessions from other Macs» off): it then misses the words of its start, and gets
  those after a compaction once it is known.
- An older app leaves the entries and what they print as they were last written. An app that is deleted with `~/.climanager` leaves two lines that do nothing.
- An agent can weaken a rule meant for it. That is seen (the name, Undo), not prevented.
- The words take room in the conversation after every compaction.
- Right after a Remote hosts entry is given another address, the screen of the bot behind it can show the first Mac's hooks until the new one has answered.

## Reversal

If agents turn out to rewrite the person's hooks, lock those (`settingsApi`'s rule: the API may not widen its own hand). If the words do not change what agents
do, take the feature out rather than adding more hooks.

## Group hooks · 2026-12-28

One original, on the Mac that made it. As in 0034 for notices, each Mac delivers to the sessions it runs.
Only confirmed members of the same 0035 group take part. A Mac that has no group shares no hooks.
An older app gets no hook payload. The new form defaults to the whole group, including future members.
An existing hook stays local until widened. A session id belongs to one Mac and cannot be shared.

### Setting a rule from a script

The form sends its choice explicitly. Without `macs`, a REST or MCP creation stays local so existing scripts
do not silently send their text to other Macs. An update keeps the current scope. Responses say where the rule applies.
Repeating an API creation with the same normalized name, text, triggers, targets and scope returns the existing hook,
even after someone disabled it. Use an update to turn it back on. A different audience or schedule can be intentional. Use the id to change a rule.

A shared edit, global switch, removal or Undo uses the revision the caller saw. The owner compares it at commit time,
including for its own window. The losing writer gets a conflict and can compare the current version with the draft.
A lost reply prompts a read only. Each revision records who asked and from which Mac, separately from the creator.
Keep one step of Undo at the owner. For seven days and at most 20 removed rules, peers get a name, revision,
scope and removal record for Undo. They get no removed text or prior revision. A local mute is independent of the
owner’s enabled flag. It follows the pair of owner and hook ids through updates and Undo.

### Direct exchange

A direct member checks the peer id, group, reception and last accepted revision. Check the destination
against the address registered for that member by 0035 (`isAt`) before every call and again on return.
For hooks, filter by this address before choosing the best of several names for the same Mac.
Only a verified direct answer or accepted copy counts as contact. An incoming hello alone never does. For changes
the peer fetches a single-use offer over its own connection to the sender. The offer expires when the call ends
or the group changes. Only the owner can supply a list. Generic forwarded hook and settings requests show local
rules only. They cannot retrieve copies, an edit history or a group rule, or call the private exchange route through
the host proxy. The Control API must be on at both ends. There is no relay or fallback to typing into a session.

`textHooks` holds local originals. Keep shared originals in `textGroupHooks` and their fingerprint, generation
and sequence in `textHookOwner`. Save changes to both scopes in one write. After narrowing to local, store
the prior shared scope and words separately in `textHookGroupUndo` for that revision only. This keeps
shared rules out of the 1.66 loader and its Undo even if the person edits local hooks on that version.
`textHookCopies` keeps recipient lists and local preferences apart from originals, so older apps cannot adopt
copies. Validate each complete list before replacing the previous one, including the recipient, revision and
content digest. The digest detects an incomplete list, not the identity of the sender. The usual group connection
establishes the peer. Never use a missing group as permission to share. A member leaving can only be cleaned up
once its own app learns of the removal.

### Traffic after review · 2026-12-28

Use the existing direct catalog answers (0030). Each member reports whether it accepts hooks and the
generation, sequence and fingerprint it has from that owner. Report application separately from storage.
A stored copy that cannot run stays Waiting until a successful install. A settings error on the receiver
does not trigger a repeated transfer. Each peer reports completion independently. An edit invalidates
earlier delivery results, including a reply that is still on its way. Ignore marks from a push or another group.
A missing mark on an older version means Update needed. Only a difference calls for a direct check,
an offer and a fetch. An edit uses the last direct mark immediately. Turning reception back on asks each
reachable member once for its current list. Rejoining or restoring a disk is noticed at the next exchange.
The catalog usually checks every ten seconds and may wait five minutes with all windows hidden.
There is no hook timer or SessionStart traffic.

T1904 counts request and reply JSON with one 4 KiB ASCII rule per Mac and 36-character identifiers.
One direct request costs one SSH command on a warm connection. Mark bytes travel inside existing
catalog answers. In 30 empty and 30 settled rounds the hook service makes no requests and reads no
settings files. It checks the stored fingerprint at startup and again before saving an edit or recovery.

| Macs | First delivery requests / bytes | Additional requests when settled | Mark bytes, first / settled |
|---|---|---|---|
| 2 | 6 / 12,086 | 0 | 214 / 492 |
| 5 | 60 / 120,860 | 0 | 2,140 / 4,920 |
| 10 | 270 / 543,870 | 0 | 9,630 / 22,140 |

### Restoring an owner · 2026-12-28

Local hooks remain editable during recovery. Leave damaged shared rows untouched until confirmation.
Check fingerprints even for identical sequence numbers. Keep the previous 128 fingerprints on the owner
to detect a divergent edit after rollback even when its counter has advanced past a recipient's. Include
them in complete lists so recipients check the same history on delivery, read and edit replies.
For a larger gap the older fingerprint is unavailable and normal catch-up relies on generation and sequence.
If a list was lost, is damaged, or a peer has a newer or different revision, keep its copies in use
and pause edits to shared rules. A peer that disables reception or downgrades to a version without
sharing ceases to block those edits. On the owner, **Use the list on this Mac** confirms the readable shared
rules, including an empty list. The local REST and MCP calls require the same token tied to the list, group members and known receipts.

Start a new generation only on confirmation. A recipient with an existing copy accepts a different
generation only from its owner and only when the replacement names its exact previous generation,
sequence and fingerprint. For an offline member bind that permission to its first direct receipt. Clear it after
acceptance or when that Mac confirms it has no copy. Follow 0035 identity moves for pending replacements,
selected Macs, Undo and local mute keys. Never transfer a choice by host name.

### When the owner goes away

A laptop lid closes often. The last complete copy keeps working even with both apps closed. An edit, pause or
deletion made during a partition can therefore leave older words in a conversation until the next successful sync.
Reconcile the complete current list on reconnect. A missing or damaged original is reported and copies keep working.
Never promote a copy or send it back. An explicit deletion or confirmed recovery can clear copies.
A local pause survives owner edits, including Undo. Removing a Mac or disabling reception removes the copies and
rebuilds the local session lists. Only the local app edits its own settings file. Keep the two common entries while
another hook still needs them and preserve the person's entries.

Group members can already reach each other's shells and send notices. Receiving starts on inside the group. Keep
the creator and Mac visible and allow the person to turn off reception. Send words and home-relative references
only. Each Mac reads its own files under 0010 with no additional prompt. If a file cannot be read, add the usual
line and the rest of the words. Apply the limits across local and shared hooks together, local first, then by
owner and hook id. Keep one row per original across received hooks and the older read-only view.
A remote bot's page includes rules known here for that Mac and bot. The other Mac may have additional
rules and its own local mute choices. Keep those private to that Mac. For shared hooks, reject invalid UTF-8 at save time and report unreadable files at SessionStart.
Revisit offline application if immediate revocation becomes more important than running without the owner.

The session list is ordered independently of arrival. An individual session id can only be chosen for a local
hook. A bot matches its local name, a role its local value and a tag its case-insensitive value. A session matching
several clauses gets the hook once. Shared file references stay under the receiving home. The shell entry runs
the system Perl with a clean environment and literal data files. Keep its file-name checks in step with 0010.
Perl lets one process check an open file descriptor and count UTF-16 units even while the app is closed.
At startup the app checks the interpreter and required modules by compiling the script once. If the check
fails, Settings and the API report the problem. Without Perl the hook adds nothing and the CLI continues. Turning off reception or leaving the group removes received words from the local disk
and future session lists. It cannot remove words already present in a conversation.


### Local file compatibility · 2026-12-28

At delivery a shared hook must still fit in 8,000 UTF-16 units. A local hook whose file grew after saving
can use the remaining session allowance of 9,000 units including headings and separators. Preserve the
1.66.0 behavior for local text files. Print their bytes, count UTF-16 units as the old `iconv -c` did
and strip trailing line feeds from the assembled words. A literal U+FFFD still counts. macOS also counts one
substitution for a complete four- to six-byte sequence above U+10FFFF. Both scopes
check protected paths, symlink targets, file size and NUL bytes on every read.
