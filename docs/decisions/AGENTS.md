---
description: When a design choice looks arbitrary and you are about to change it
authority: Rationale for non-obvious architectural choices, and what would reverse them
status: active
owner: maintainer
last-reviewed: 2026-08-18
---

# Decisions

One file per decision, named `NNNN-short-slug.md`. A decision belongs here when the choice is not
self-evident from the code and a future reader could reasonably undo it — especially when the
obvious-looking alternative was tried and rejected.

Record what was decided, what it costs, and **what would reverse it**. A decision without a
reversal condition is dogma; the reversal condition is what makes it safe to revisit.

When the design makes machines or sessions talk to each other, put the traffic at 2, 5 and 10 of them (requests,
bytes and ssh calls per round) in the record **before building**. The first slices of 0030 were built sending whole lists;
the person, not the design, asked what happens past three Macs, and the follow-up took a ten-Mac round from 601 KB to 77 KB.

Do not record: routine choices, anything already enforced by a lint rule, or "we used X because we
know X".

## Records

| # | Decision | Status |
|---|---|---|
| [0001](0001-hook-delivery-via-file-spool.md) | Agent hook events are delivered by file spool, not HTTP | active |
| [0002](0002-wrap-not-replace-user-config.md) | Third-party hook config is wrapped, never replaced | active |
| [0003](0003-keep-heuristic-as-fallback.md) | The screen heuristic stays alongside official hooks | active |
| [0004](0004-periodic-update-check.md) | Update checks repeat on a timer, not only at startup | active |
| [0005](0005-ai-control-api-local-http.md) | An AI drives sessions through a local HTTP API — on by default since 2026-12-15, switchable | active (access rule superseded by 0006) |
| [0006](0006-control-api-reaches-every-session.md) | While the Control API is on, it reaches every session | active (mirror lifetime superseded by 0008; what a call means for Related amended by 0020) |
| [0007](0007-api-cleans-up-only-its-own-registrations.md) | The API cleans up only the workspaces it registered | active |
| [0008](0008-terminal-history-lives-in-main.md) | Terminal history lives in the main process; views attach to it | active |
| [0009](0009-phone-connection-second-server.md) | A phone reaches the app through a second, opt-in server — never the Control API | active |
| [0010](0010-phone-reads-only-what-the-chat-names.md) | A phone reads only the files its chat names | active |
| [0011](0011-phone-documents-in-a-sandboxed-frame.md) | A phone opens a report in a sandboxed frame; only the person's press sends its comments | active |
| [0012](0012-dictation-log-stays-on-this-mac.md) | The dictation log stays on this Mac, off by default, and expires | active |
| [0013](0013-mac-documents-on-a-custom-scheme.md) | The Mac draws a report in a sandboxed frame on a custom scheme | active |
| [0014](0014-queue-actions-only-what-the-report-offers.md) | A queue action runs only what the report offers, with the names as arguments | active |
| [0015](0015-session-role-and-tags.md) | A session's role and tags live beside its name, not in it | active |
| [0016](0016-plugins-run-trusted-beside-the-app.md) | Plugins run trusted beside the app, drawn in an isolated frame, pinned to a commit | active (finding plugins superseded by 0019) |
| [0017](0017-related-moves-into-the-map-tab.md) | A session's related sessions live in the Map tab, not a modal | active |
| [0018](0018-remote-sessions-over-ssh-and-tmux.md) | Remote sessions are an ordinary terminal running ssh + tmux, marked with the host | active (host list and ports superseded by 0021) |
| [0019](0019-plugins-found-by-a-github-topic.md) | Plugins are found by a GitHub topic — self-published, not reviewed | active |
| [0020](0020-reaching-a-session-is-not-a-relation.md) | Reaching a session is not a relation — relations come from creating and editing; no crown | active (amended 2026-12-12: a closed session's children move up to its parents) |
| [0021](0021-remote-hosts-are-a-list-in-the-app.md) | Remote hosts are a list the app keeps; turning one off stops only new sessions | active |
| [0022](0022-preview-features-are-marked-and-switchable.md) | Little-used features carry a small Preview mark above their names — no switch, no separate group | active |
| [0023](0023-terminals-live-in-a-pty-daemon.md) | Terminals can live in a pty daemon the app reattaches to — same protocol keeps the old daemon (stage 1); handover is stage 2 | proposed |
| [0024](0024-host-keeps-serving-what-runs-on-it.md) | A remote session lives in the host's terminal daemon (both Macs' apps hold one pty); the phone tries Macs in an order set in Settings | proposed — plan; the tmux-adopter slice is superseded |
| [0025](0025-session-notices.md) | A session notice is pushed once into each resting agent session; reading is what the API records | active |
| [0026](0026-browser-tab-in-its-own-partition.md) | A Browser tab in its own partition; any session drives any tab one at a time, over REST or the tab's own CDP endpoint (Orca's proxy); a pick goes to an input box, unsent; logins copied once for named sites; a remote chat's file links copy from the host | active |
| [0027](0027-a-bot-is-its-home-folder.md) | A bot is its home folder (SOUL.md, MEMORY.md, its last conversation); the app keeps only which session is a bot's; one wake path — its session, a resume, or a new conversation with the preamble | proposed |
| [0028](0028-remote-chat-transcripts.md) | Remote Chat copies one conversation from the active terminal, including a session-only snapshot for OpenCode | active |
| [0029](0029-host-session-metadata.md) | The host app owns the name, role and tags of its own sessions | active |
| [0030](0030-every-mac-shows-every-macs-sessions.md) | Every Mac keeps a copy of the other Macs' session lists (no server); a Mac it cannot reach is shown as of its last answer, read only; only the holding Mac ends, renames or relates | proposed |
| [0031](0031-bot-webhooks.md) | An opt-in loopback listener delivers authenticated data to one chosen local bot per webhook | proposed |
| [0032](0032-starred-messages-keep-their-words.md) | A star belongs to a conversation and keeps the message's words, masked, on this Mac only; a message that does not fit is never replaced by another | active |
| [0033](0033-first-prompt-goes-in-with-the-start-command.md) | A new session's first prompt goes in with the start command, from a private file; it is stored nowhere else and never typed again by the app | proposed |
| [0034](0034-shared-work-has-one-owner-mac.md) | Notices, Autocron jobs, checklists, loops and the inbox are seen on every Mac; one owner Mac holds and runs each, edits are asked of it once; notices go to each Mac directly | proposed |
| [0035](0035-macs-in-one-group.md) | The person's Macs are one group: confirmed once on one Mac, told to each directly, a key of its own per Mac; what 0034 shares stays within it | active |
| [0036](0036-ending-a-session-can-wait.md) | Ending a session can wait 15 seconds: gone from every list at once, its terminal alive until then, Undo puts it back as it was | proposed |
| [0037](0037-finished-sessions-tell-the-one-above.md) | A finished session tells the one that gave it the work, once — up the Tree, typed like a notice, not when it already knows | proposed |
| [0038](0038-a-history-of-who-used-this-mac.md) | The app records a week of who used this Mac (footprint, not rss; names and numbers only), kept on this Mac and answered over the API | proposed |
| [0039](0039-app-log-says-what-happened-not-what-was-said.md) | The app's own log: on by default, this Mac only, and only events, codes, numbers and places in the code — words have no way in | active |
| [0041](0041-a-bots-memory-is-copied-in-the-group.md) | A bot's memory is copied to the Macs of the group, read only; the original stays on one | active |
| [0042](0042-quick-replies-can-come-from-another-mac.md) | A Mac can use the quick replies of another Mac of its group, which stays their only owner | active |

## Template

```markdown
---
description: When <the situation where this choice matters>
authority: Rationale for <the choice>
status: active
owner: maintainer
last-reviewed: YYYY-MM-DD
---

# NNNN. Title

## Context
What forced a choice.

## Decision
What we do.

## Consequences
What this costs, including what becomes harder.

## Reversal
The observation that would make this wrong.
```
