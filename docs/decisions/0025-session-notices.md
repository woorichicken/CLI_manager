---
description: When changing how a session notice reaches sessions (what is typed, when, into which sessions), what counts as «read», what a release sends, or when tempted to add a hook that prepends notices to every turn
authority: Rationale for session notices — pushed once into resting agent sessions, never into shells, read recorded by the API, hooks deferred
status: active
owner: maintainer
last-reviewed: 2026-12-28
---

# 0025. A session notice is pushed once into each resting agent session; reading is what the API records

## Context

The person wants to tell their sessions something for a while — 「오늘은 클로드 work 계정을 써야 한다」 — every
session or some of them, for today, N days or until they say otherwise (2026-12-16, talk session 785305ac). Nothing
did this: `clim open --prompt` adds the session policy to a **new** session's first prompt only, the inbox goes the
other way (session → person), and a checklist is a plan, not a message. A session that is already running never hears
anything unless someone types into it.

Three shapes were weighed: (a) the app keeps the notice and pushes it, (b) a file plus an agent hook that prepends it
to every turn, (c) both. The person chose (a) with the decisions in the table below; (b) stays in the backlog.

## Decision

| | |
|---|---|
| Source of truth | The app (`NoticeStore`, config.json `notices`): text · target · how long (today / N days / a date / until released) |
| Target | All sessions · chosen sessions · session folders · tags · roles; a session in any list is a target |
| Push | Typed **once** into each target agent session, **only while it rests**: its input is drawn, nothing is typed in it, no question is open, it is not working, its screen has been quiet 2 s (the first-prompt rule, Control API invariant 4), nothing of the Chat's own is being typed or queued. Otherwise the reason is recorded and the next tick (3 s) tries again. Four sessions are begun at a time, a second try of a left line included. When one is done, the next is chosen from the sessions and notices as they are then, the one that has waited longest first. One that takes more than 15 s is no longer counted. In the last five minutes of a day there is no such limit, or a notice whose last day it is could be over before its turn: all that is left goes at once, and the next go when those have ended; one begun before those minutes holds up only its own session. A session that comes to rest only in the last seconds of the day may be looked at too late. While the app quits, nothing new begins. Typed through the Chat's own send (`ConversationService.deliverNotice` → `ControlApiService.typeForChat`: same lane, same refusals); never the Chat queue — a queued message that does not go is never typed again, and a notice must be |
| Never | A shell session (no agent: `chatAgentOf(cliToolName)` is null) — the line would run as a command. Listed as skipped. A session whose agent left (shell in front) waits with `no_agent`. An agy or OpenCode the app started with its command counts as that agent before its conversation is found (`cliToolName` is stored only then — 2026-12-17): it waits with `starting` until its input is drawn. Between that check and the typing (tens of ms) an agent that exits leaves the line to the shell — the same gap as the Chat's send (backlog) |
| Line | `[Notice · until MM-DD]` / `[Notice · until released]` + the person's text + `(No reply needed — keep doing what you were doing.)`. When the author checks “Ask for a reply after the current task” (`requestReply: true`), the ending is `(Please reply after you finish what you are doing.)` instead. Releases keep the original ending. Both endings live in `NOTICE_WORDS` |
| New sessions | A session opened while the notice lasts gets it once its first prompt is settled and its agent rests. A caller that sends that prompt separately can [defer notices](../architecture/control-api.md#opening-with-a-prompt) during startup — the delivery's timer runs while any notice is in effect, because no event says «a session became a target» |
| End | When its last day passes nothing more is pushed (a session still waiting does not get it). Nothing is sent on its own when it ends. An ended notice lists only the sessions open while it lasted: the delivery notes each target session it sees (`seenAt`, shells too — sessions keep no creation time), and a session opened later gets no row (2026-12-17 person's decision) |
| Release | Ends it now. The person may pick sessions that get one `[Notice released] …` line (their text, or «This notice no longer applies: <text>»), typed the same careful way. None picked → nothing typed |
| Once | After typing a notice or release, store `sentAt` if submitted, `leftAt` if the draft remains, or `leftAt` with `unconfirmed: true` if the outcome is unknown. Older apps recognize `leftAt` and will not type a second copy. Only sessions still waiting before the first write may receive the text |
| First Enter | On Claude and Codex, start with a known empty box. Press Enter only while a program is in front, no question is open and the person has typed nothing since the attempt began. Terminal responses and mouse reports do not count as typing. Codex may take up to 3 s to fold the paste. Press Enter even if wrapping, folding or scrolling hides some of the text |
| Confirming delivery | A working turn or two consecutive empty readings after a visible draft confirm submission while the program is still in front. The looks last 3 s; when the app itself ran so late that it missed one, up to two more follow, and a delay over 3.05 s adds none. Only a continuously visible, complete and unchanged line allows another Enter. A folded paste alone cannot prove ownership. If the result is unclear, show “Submission unconfirmed” even after an API read. A visible line that stayed in the box shows “Left in input box” |
| Left in the box | A fresh matching user turn in the same local conversation confirms the line without another key. If only the exact notice stayed visible throughout the attempt, the app can try Enter once more when the agent rests. The notice must still apply, with the same words, terminal, foreground program, conversation and input history. The app remembers this opportunity in memory only. A restart, intervening input or a folded or obscured draft rules it out. Confirmation updates only that attempt’s delivery record |
| Read | A session reads its notices with `GET /v1/notices?mine=1` (`X-Caller-Session`) or `?session=<id>`, and that read is recorded (first time kept). The plain list records nothing even when a caller header is sent — `clim` sends the header from every app terminal, and a lead listing notices must not mark itself read. «Sent» says the line went in; only «Read» says the agent asked |
| Chat | The typed line is marked like an API message (`ApiInputLog`, client `notice`) — Chat marks it «Session notice». Since 2026-12-28 its display setting applies to both the message and the answer. Showing a hidden group leaves delivery and read status unchanged. Match the prompt from the start of the delivery attempt so that a slow confirmation does not change who sent it. Rejoin the pieces of a single-line notice that Claude Code split across paste wrappers |
| Silent finish | Mac and phone Chat show “Notice received · No reply” with the time when the agent records a normal finish without an answer. Other prompts show “Finished · No reply”. A partial transcript, a stop or an error cannot establish a silent finish. Only a silent turn matched to a notice or its release (`via.client === 'notice'`) creates no new green dot or completion alert. An earlier unseen result keeps its original time on Mac and phone unless the person viewed it in the meantime. The notice leaves any pending [completion report](0037-finished-sessions-tell-the-one-above.md) intact. Unknown senders keep the usual alerts. Only the API read sets `readAt` |
| Several Macs | Decided in [0034](0034-shared-work-has-one-owner-mac.md) (2026-12-23): a notice goes to every connected Mac unless told otherwise, from the Mac it was made on to each directly, and each Mac types into the sessions that run on it. One made elsewhere can be ended on one Mac alone, for when its own Mac can't be reached — it is typed into agents here, so it must be stoppable here |

An older app would silently tell the recipient not to reply. Before sending a new version that asks for a reply,
check for `notice-request-reply` in that Mac’s health response. Withhold the copy if support is missing, including
an earlier version waiting there. Ordinary notices still go through. An edit on another Mac also checks the owner.

One new reply request from one Mac to a group of 2, 5 or 10 adds 1, 4 or 9 health requests over SSH respectively.
With the 1.66.0 feature list including this flag, the extra JSON is 213, 852 or 1,917 bytes (193 per health response
and 20 per notice body, excluding headers). Several notices going to the same Mac in one round share the check.

## Consequences

- An agent that is never idle (a loop, a 3-hour run) gets the notice late. The list shows why («agent is working»).
- The app checks the foreground process when the screen looks ready, before Enter and when confirming submission.
- A notice does not survive the session being cleared (`/clear`) or compacted: the agent may forget it. `clim notices`
  (and MCP `list_notices mine`) is how an agent reads it again — the session policy asks for it at start and after a
  compaction. That gap is what the deferred hook would close.
- The phone shows notices in Chat. Managing the notice list on the phone remains in the backlog.

## What would reverse it

- **Hooks**: if per-turn injection (`UserPromptSubmit`) is confirmed for Codex and agy as it is for Claude, prepending
  active notices to every turn would make «read» certain and survive `/clear` — then pushing becomes the fallback for
  agents without hooks, not the main path. Order to examine: Claude → Codex → agy.
- If notices are wanted in shells (e.g. as a banner `echo`), that is a different line with its own quoting rules — not
  this one typed as a command.
