---
description: When changing what Settings › Hooks adds to a conversation, when it is added and to whom, the SessionStart entries in the person's ~/.claude/settings.json, who may change a hook, or when tempted to let a hook run a command
authority: Rationale for text hooks — words only, added by Claude Code's own SessionStart hook, set by the person and by any agent
status: active
owner: maintainer
last-reviewed: 2026-12-26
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
- **8,000 characters a hook, files included, and 9,000 a session at once**: Claude Code keeps only a preview from 10,000 on (2.1.358: 9,900 whole, 10,100 cut; an emoji counts as two). The script counts as it prints: a hook that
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

**Other Macs' hooks are looked at, not kept** (the person, 2026-12-27). A hook belongs to the Mac its sessions run on, so on a MacBook the hooks of a Mac mini
could not be seen. Settings › Hooks lists each other Mac's under its own, and the screen of a bot on another Mac shows that bot's: when, for whom, the whole text and when it was last added.
They are read from that Mac's `GET /v1/hooks` while they are on screen (`src/main/otherMacTextHooks.ts`) and nothing is saved here. The answer comes over ssh as written, as an agent that edits a hook needs it; every word of it is masked before the window gets it, and what a hook said before its last change is left out. A Mac that does not answer says so.
A bot's screen names the hooks that name the bot or go to every session, and counts those that go by role, tag or session: the answer does not say which sessions these reach.
Changing them stays on that Mac: `@~/file` and the sessions to pick from are that Mac's.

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
