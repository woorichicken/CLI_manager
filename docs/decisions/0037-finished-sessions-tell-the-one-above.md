---
description: When changing whether a finished session tells the session that gave it the work, what counts as finished or as already told, what is typed there, or when tempted to tell on every turn or on a question
authority: Rationale for the finished-session line — one per piece of work, only up the Tree, only on this Mac, typed like a notice
status: proposed
owner: maintainer
last-reviewed: 2027-01-01
---

# 0037. A finished session tells the one that gave it the work, once

## Context

A lead session gives work to the sessions under it through the Control API and ends its own turn. When a worker ends,
nothing reaches the lead: it learns only if it was sitting in `wait`, or if the worker was told to report and did. The
person saw leads idle over finished workers (feedback 70031d35, 2026-12-17) and on 2026-12-22 took the recommended
answer: the app tells the session above by itself. Built that day, it waited in the backlog until the person took it in on 2026-12-23.

## Decision

`FinishedSessions` (main) keeps one record per pair while work is out, and types one line when it is done.

| | |
|---|---|
| Work is out | The session above typed into the session under it through the Control API, or opened it with a first prompt. Another message of that pair before the line went updates the time of the request: it stays one record |
| Who | Only up the Tree ([0020](0020-reaching-a-session-is-not-a-relation.md)): a shown pair from the typing session to the other when it ends. Not a reply thread. Both on this Mac — a pair with a remote or host-owned session is skipped. The one above must run an agent; the line would be a command in a shell |
| Finished | Its screen shows no turn, no question, no background shell or agent, and no change for 5 s (Claude's seasonal snow is not a change); and it has no queued input or work out of its own. A first prompt given with the start command ([0033](0033-first-prompt-goes-in-with-the-start-command.md)) must have gone in. A program that ended counts and says so. One whose terminal was cut off, as when its terminal host stopped, is told too: the line says that its program did not end by itself. So does a terminal with no agent left in it, only its shell (`agentGone`: the agent ended, or runs on in a tmux the terminal has left); when that cannot be told, the line reads as for one that rests. Antigravity or Codex at rest over a background command is told, and the line says the command still runs: a server may never end. These words hold for the moment the line is made up; what changes after that without a change on the screen is not in it. A question keeps it out: it is the person's, and the dots show it |
| Silent finish | Report “Finished with no reply.” once when the requested turn ends normally without an answer. Ignore silent [notices](0025-session-notices.md) and releases when choosing the result. An outstanding request still gets one line, including after a stop or failure. If no result remains, use “Finished with no reply.” A queued request waits until it runs. A message Claude Code dropped whole for a `/name` it does not have is told as a failed turn, with that name. When its conversation was changed after the work was given (`/clear`, `/resume`) and the open one has no answer since, the line says that instead of an older answer; not known after a restart, nor when the record the app read as the session came to rest was not that of the open one. When the last answer in its conversation is dated before the work, the line says «No answer to this work is in its conversation. Its answer before that: …»: that answer may be one the session above has not heard yet. Turns out of order (the clock was set back) and the record of another conversation are not judged this way |
| A plain terminal | Never at rest: a build that prints nothing looks like a prompt. Only its end is told, and it does not hold up the session above it |
| Already told | Dropped without a line when the finished session typed into the one above since, or the one above read its screen at rest with no work of its own out — which is what a `wait` that saw it settle does. A `wait` that ran out of time did not: the line is still to come. Reading the screen at rest counts even while subagents run: the reader saw that they do, and no line follows |
| The line | `[Session finished · <name> · climanager://session/<id8>] <first line of its last answer> (Sent by CLI Manager, …)`, at most 200 characters of answer, secrets masked. What the app says ahead of an answer is not counted. When the screen shows Claude Code waiting for its subagents, «Its subagents may still run: wait or read it again for the final answer.» goes before the answer. Only the words change: holding the line until they are done would leave the ones above without it when one never ends. A Claude Code that died leaves the same screen, so the words claim no more than «may». A failed turn and an ended program say that instead; it goes before «Idle since CLI Manager restarted». Several finished at once are one line, up to five, with at most 100 characters of each answer |
| How | The notice path ([0025](0025-session-notices.md)): `ConversationService.deliverNotice` — only while the one above rests with an empty input box and no question. Otherwise it stays out and is tried again every 3 s. Never into a shell an ended agent left behind: the look `requireAgent` takes, again before Enter (`requireForeground: 'not-shell'`) |
| What it may hold | The name and the answer are another session's words, and an agent can end between the look and the key press: the characters a shell acts on (`$`, backtick, `;`, quotes, …) go in as their full-width or curly twins (`inertInShell`), so a shell that gets the line finds nothing in it to run |
| Chat | Recorded in `ApiInputLog` as from the finished session, so Chat says «From <name>» and «Mine» hides it. It is not another's input for `close-owned-work`: a worker the app told of its own worker can still be closed by the session that opened it |
| Restart | Records are in config.json (`finishedRequests`). For a minute after a start the sessions are still coming back, so nothing is judged; a session not seen working since says «Idle since CLI Manager restarted» instead of «finished» |
| Switch | Settings › Agents «Tell the session above when one finishes», Preview ([0022](0022-preview-features-are-marked-and-switchable.md)), off by default until two cases are settled (2026-12-24): a worker the person stopped with Esc is told as finished, and a stopped lead gets a new turn from the line; `tellParentWhenDone` through the settings API. Off drops what is out |

It cannot loop: the line goes through the notice path, which records no work, and the app never types into the session
that finished. The line says no reply is needed; a lead that sends new work each time gets a line each time.

## Consequences

- Each line starts a turn in the session above, which costs tokens. A lead that reads its workers' files and never
  uses `wait` gets lines it did not need.
- A worker that sends progress mid-turn counts as having reported; its end is then not told.
- A pair dropped from the Tree before the end is not told.
- Autocron keeps a quiet parent hidden and open while its terminal can still receive a completion notice from a related agent, and while an agent it opened on this Mac is at work or on a question, whatever that one already told it and with notices off too. One shown at work or on a question whose screen stood still for 30 seconds with only its shell left is not waited for. While a completion notice of its work is still due, one left on a question is waited for all the same. Among a job's runs that are still hidden, only the newest waits this way. With the parent's agent or terminal ended, or a session Autocron would show instead of closing, the usual idle rules apply.
- While a session above is busy for hours the line waits, and arrives late. After seven days it is dropped.
- `ControlApiService.readOutput` tells the app who read a screen (`noteSessionRead`). Reading `turns` does not count.

## What would reverse it

- Leads answering the line with nothing to do most of the time: make it off by default, or tell only a session that
  asked for it (a flag on `send_input`).
- If agents get a push channel of their own (a hook that adds context without a turn), use that instead of typing.
