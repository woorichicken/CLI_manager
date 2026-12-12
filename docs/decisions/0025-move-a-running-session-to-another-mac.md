---
description: When adding or changing a way to move a session that is already running (its worktree, uncommitted changes and agent conversation) from this Mac to another Mac, or back
authority: Rationale for moving a running session as a git snapshot plus the agent's transcript, resumed on the other Mac, instead of copying the folder or keeping one pty across Macs
status: proposed
owner: maintainer
last-reviewed: 2026-12-13
---

# 0025. A running session moves to another Mac as a git snapshot and its transcript, then resumes there

**Status: proposed — design only (2026-12-13 night batch). The mechanics were proven outside the app first, in the
person's skill `mac-handoff` (`~/skills/macbook-cc/mac-handoff`); no app code yet.**

## Context

The person (2026-12-13): «Right now it is hard to bring the Mac mini's work over, or to send work there quickly. In the
middle of a task I want to send it to the Mac mini fast and bring it back — hand it over.»

| What exists | What it moves |
|---|---|
| 0018 · `clim open --host` | where a **new** session starts (ssh + tmux on the host) |
| 0024 · «Sessions from other Macs» | a **new** session lives in the host's daemon, survives the opener going off |
| `RemoteTranscripts` (0018 ②) | a read-only copy of a remote conversation for Chat |
| the person's `remote-job-runner` | a long build or render, not the conversation |

None of them moves a session that is **already running**: its worktree with uncommitted files, and the agent
conversation that knows what was being done. Today the person commits half-done work, pushes it, re-explains the task
to a new agent on the other Mac, and does the same in reverse.

### Measured (2026-12-13, MacBook ↔ Mac mini over Tailscale)

- **The homes differ**: `/Users/jeong-gyeonghun` on the MacBook, `/Users/jeong-gyeonghun-mac` on the mini. A path maps
  by being relative to `$HOME`.
- **Claude Code keeps a conversation at `~/.claude/projects/<cwd with every non-alphanumeric character turned into ->/<id>.jsonl`**
  (dot, underscore, space and each Hangul syllable become `-`; checked with `a.b_c 한글`).
- **Copying that file into the other Mac's folder for the mapped cwd is enough for `claude --resume <id>`** there: the
  mini answered a marker the MacBook had been told, and appended to the **same id**. Copying it back and resuming on the
  MacBook, the conversation knew both turns. Rewriting the home prefix in the file (`/Users/jeong-gyeonghun/` ↔
  `/Users/jeong-gyeonghun-mac/`) was not needed for resume, but keeps the file paths in the history true on that Mac.
- **The mini's own Claude login had expired**, and **a session opened in the host's daemon (0024) gets no account
  token**: `ControlApiService` applies `claudeAccount` only when `target.via !== 'daemon'` (`ControlApiService.ts`
  around line 776). A `clim open --host "Mac mini" --command 'echo ${CLAUDE_CODE_OAUTH_TOKEN:+yes}; claude auth status'`
  printed an empty value and `"loggedIn": false`; `claude --resume` there answered «Login expired». The skill works around
  it by prefixing the resume command with `CLAUDE_CODE_OAUTH_TOKEN="$(cat ~/.config/climanager-tokens/token-<account>)"`
  (0021's token file, read on the host, value never on screen); with that, the resumed session on the mini answered the
  marker the MacBook had been told.
- The skill's round-trip table (dirty files, binaries, Hangul names, worktrees, repositories without origin, refused
  dirty or diverged targets, an unreachable host, timings) is `~/skills/macbook-cc/mac-handoff/references/test-results.md`.

## Decision (proposed)

1. **«Move to <host>…» on a session's context menu**, shown when the session's agent is Claude or Codex with a known
   `cliSessionId` (the same condition as `resumeCommandFor`) and the host is a Remote host that runs CLI Manager (0024).
   On a session that came from another Mac, the item is **«Bring back to this Mac»**.
2. **What a move does, in order** — each step refuses rather than overwrites:
   1. The agent must be idle (the status dot); a turn in progress would cut the transcript mid-write.
   2. A snapshot of the worktree as a commit made with a temporary index (`read-tree HEAD`, `add -A`, `write-tree`,
      `commit-tree -p HEAD`) — the source worktree, its index and stash are never touched. The real index's tree is
      kept too, so staged and unstaged come back as they were.
   3. HEAD and the snapshot go to the host as a `git bundle` over the host's existing ssh connection. They are never
      pushed to a git remote.
   4. On the host, at the `$HOME`-relative path: a worktree of the host's checkout of the same repository, or a clone of
      origin, or a clone of the bundle when there is no origin. A target that is dirty, or whose HEAD is not an ancestor
      of what arrives and not what was last moved there, is refused.
   5. The transcript (and its sidecar folder) is copied into the host's project folder for the mapped cwd, with the home
      prefix rewritten. If the host already has a longer copy of that id, the move is refused.
   6. The host opens a session there with `resumeCommandFor(session)` — through 0024, so it lives in the host's daemon,
      **with the session's Claude account** (0021's token on the host). This needs 0024 sessions to carry the account,
      which they do not today (Measured) — a fix worth making on its own, since every daemon session on a host whose own
      login lapsed starts logged out.
   7. The local session ends with a line «Moved to <host> at <time>» kept in its scrollback, and Related carries over as
      0024's `openedBy`.
3. **Not moved**: `node_modules` and other ignored files (the host installs from the lockfile); `.env*` files only when the
   person ticks it in the confirm sheet, which lists their names, never values; Claude's per-project memory folder.
4. **A ledger on both Macs** (direction, path, HEAD, snapshot, conversation id, which Mac holds it) is what tells «moved
   back after work there» from «diverged».
5. Paths outside `$HOME` are refused in the first version.

## What it costs

- A second implementation of the snapshot and transcript steps in the main process (`SessionMover`), next to the skill's
  script. The skill stays the test bed: the same case table must pass against the app before release.
- The transcript layout is Claude Code's, not a public API; a change there breaks resume across Macs. The existing
  `TranscriptReader` and `RemoteTranscripts` already carry this risk.
- Moving needs both Macs awake; an asleep host fails within the ssh connect timeout, and the session stays here.

## What would reverse it

- Claude Code (or Codex) ships its own way to continue a conversation on another machine — then the app moves only the
  worktree and hands the conversation to that.
- 0024 is withdrawn — then step 6 opens the session over 0018 (ssh + tmux) instead; the rest stands.
- The person stops working across two Macs.

## Open for the person

| Question | Recommendation |
|---|---|
| `.env*` by default? | Off, ticked per move — they hold secrets, and a worktree made by the person's tooling on the host usually has them already |
| After a move, close the local session or keep it read-only? | Close it, keeping the scrollback line — two live copies of one conversation fork it |
| 0024 sessions start without the Claude account (Measured) — apply 0021's token there too, or log in on the mini once? | Apply the token: it is the same choice 0021 made for tmux sessions, and a lapsed host login otherwise fails silently |
