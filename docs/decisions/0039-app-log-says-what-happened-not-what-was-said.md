---
description: When adding a line to the app's own log, changing what it may hold, where it is kept or for how long, or when tempted to put an error's message in it or send it anywhere (a report, a phone, the Control API, a server)
authority: Rationale for the app log — on by default, this Mac only, and built so that words have no way in
status: active
owner: maintainer
last-reviewed: 2026-12-26
---

# 0039. The app log says what happened, not what was said

## Context

Started from Finder, the app's stdout and stderr are `/dev/null`: some 200 `console.warn` / `console.error` lines in main were lost,
and a bug left nothing to read. Of three bugs of 2026-12-23/24, remote Chat standing still (#524) failed without printing at all,
a scheduled message run by a shell (#529) was recorded as sent, and only the terminal daemon's log told when an app had died.

What passes through this app is people's conversations, code and keys. A mask finds the shape of a key; it does not
recognise a conversation. The person chose on 2026-12-24: a log on this Mac, on by default, nothing sent.

## Decision

`src/main/appLog.ts`, written from the first moments of main.

- **Words have no way in.** A line is an event's name, the first 8 characters of a session id, numbers, yes/no, and single plain
  words (`agent_starting`, `ENOENT`). `AppLog.event` drops every other string, so a caller cannot put a sentence, a path or a command in by mistake —
  but a single word passes, so never hand it one that came from a person or names a host. No error
  message, typed text, path, command or host name; a plain word also passes the mask of feedback reports (`maskSecrets.ts`).
- **A console line is reduced**: its `[tag]`, the error's kind and code, and the place in the app's code (`line`, `from`:
  function@file:line of that version's `out/main/index.js`). The place stands in for the message. A promise nobody caught is such a
  line, tagged `unhandled-rejection`.
- **On by default**, Settings › General › App Log (`appLog`, open in the Control API). Unlike dictation (0012) it holds nothing a
  person said, and a log switched on after the bug is no use.
- **This Mac only.** `userData/app-log/YYYY-MM-DD.jsonl`, 0600 in a 0700 folder. The app never reads it back or sends it.
- **Bounded.** 2 MB a file, 20 MB in all, 14 days. The same line again is counted and told after 1 minute, 10, then hourly
  (`again`). Under 500 MB of free disk, or after a failed write, it rests for a minute and then says how many lines are missing (`left`).
- **Reasons use the codes the app already has** (`ControlApiError.code`), so the log and an answer to a caller say the same.
- **Remote Chat** records `remote-chat-cut` once per route during a run of failures. On the usual route (`kept`),
  record the third failure or the second consecutive empty failure, whichever comes first. This preserves the
  reason even if the [fresh request](0028-remote-chat-transcripts.md) succeeds. Record a failed `fresh` request
  separately. The next answer produces one `remote-chat-answers`.
  Keep the exit or timeout code in `why`. The `route` field describes the SSH options used. With logging on,
  classify at most the first 4 KiB of stderr in memory and discard the text. Only a fixed `reason` can reach
  the log (`mux`, `dns`, `host-key`, `denied`, `refused`, `timeout`, `unreachable`, `reset`, `closed`, or `other`
  for unknown or absent text). The label describes a diagnostic and cannot establish the underlying cause.
- `remote-session-removed` records a session leaving this Mac's list. It holds the first eight characters of the
  session id and a fixed source (`window`, `api`, `phone` or `cleanup`). A removal that waits for Undo is logged
  only when it takes effect.
- **Other changes** include `remote-chat-behind` after a minute behind and `remote-chat-caught-up` once, `input-refused`, `input-not-submitted` and
  `input-into-shell` — input that went in is not logged. `not-tidied-at-start` names what could
  not be saved before the first window (`step`), once a start. `notice-poll-late` carries only `lateMs`, how late a look
  at a notice's input box ran, from 250 ms.
  `workspace-read-late` says a workspace folder has not answered in 4 seconds: what was asked of it (`kind`), whether git was still
  being asked if the folder answers at all (`probing`), and how many folders are late (`late`). No folder is named.
  `dictation-recognition-error` records a Speech error that triggers a retry or ends recognition. It carries `domain`
  (`kAFAssistantErrorDomain`, `kLSRErrorDomain`, or `other`), the numeric `code`, and `restarts` already started in the run.
  Repeats are grouped by domain and number. Silence and an ordinary stop produce no event. The error message,
  transcript, and microphone name stay out of this log. [Apple’s Speech error table](https://developer.apple.com/documentation/speech/sfspeechrecognitiontask/error)

`app-start` with no `app-exit` of the same `pid` before the next one: the app was killed, or the Mac went down. A second launch that
hands over to the first writes both lines too. `input-into-shell` says a shell was in front right after: sending an agent `/exit` does that as well.

## Consequences

- To know what a line means one looks up the place in that version's build. A message would be easier to read; it is the price.
- A new kind of trouble needs its own event. #524 would still have been silent: nothing had been printed there.
- The window's own console and the terminal daemon (`pty-daemon/daemon.log`) are not in it.

## Reversal

- Bugs keep needing the message → give that one failure an event with its own numbers and codes; do not open the log to text.
- People want to send it → an explicit export they see first, or a part of a feedback report, decided on its own.
