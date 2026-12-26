---
description: When changing what a starred message keeps, where, how a star finds its message again, or when tempted to send stars to a phone, the Control API or a report
authority: Rationale for one star, the kept copy of its words, and refusing to go to a message that does not fit
status: active
owner: maintainer
last-reviewed: 2026-12-27
---

# 0032. A starred message keeps its words on this Mac, and never leads to another message

## Context

People asked to mark an answer or one of their own messages and find it later, also after its session is closed (2f128ff1,
c899d111). The conversation belongs to the agent: its file can be deleted, rewound, or grow past the last 16 MB the Chat
reads. A thread copies its parent's turns with their times. Turns have no id of their own.

A person decided on 2026-12-22 (mockup review): one star, no «saved» against «to do»; the list in the sidebar; the words
kept in the app; the Mac first, the phone in a later change.

## Decision

- **One star.** Done with it: take the star off.
- **The words are kept with the star**, masked by the feedback report's rules (`maskSecrets.ts`) before they are written, cut
  at 20,000 characters. `userData/starred-messages.json`, 0600, 1,000 stars; past that a new one is refused, none is dropped.
- **A line of the person's own** (2026-12-23, e76ea1a2) can go on a star, when it is made or later in the list: one line, 200
  characters, masked before it is cut, in the same file. The star is made by the one press as before; the line beside it asks
  for nothing and goes away untouched. It is not searched for a message and goes where the kept words go, no further.
- **A star can be moved** (2026-12-26, c7efb557) to its conversation's last answer from the list: the same star, with its place in
  the list and its note, and the kept words are the new message's. Main reads the conversation again and names the message by
  the same rules, so a move never ends on one that could be another. It is one write of the file: refused or failed, the star is
  where it was, and the row says why — the session is closed, the message has a star of its own, the record cannot be read,
  or it is a copy of another Mac's that may be behind (the last answer is then not known; a message picked is). Undo
  goes to the message it was on before the first of the moves its row still shows: the list left, the next move begins anew.
- **Or to a message picked in the Chat itself**, not in a list of messages (the person, 2026-12-26): the session's Chat waits for
  one press, and nothing in a message can be pressed meanwhile. Only messages on screen can be picked, the person's own too, so
  one a filter hides cannot. Esc, Cancel, another session or pane, Terminal, or leaving the list end it with the star where it was.
- **This Mac's windows only.** No phone route, no Control API, no feedback report. A phone's snapshot does not carry the
  conversation id either.
- **A star belongs to a conversation, not to a session**: the agent's conversation id, the machine it ran on, the turn's time and
  role, and a 32-bit fingerprint of its words (too short to try words against). All must be the same; only an
  answer starred while it was the conversation's last may have gone on. When several turns fit, only its own place decides. Nothing fits: the window shows the kept words. It
  never goes to the nearest message, nor to a copy of the conversation on another machine.
- **A closed session is asked about.** «Open again» resumes the conversation in a new session through the restart's resume
  command. A session that ran on another Mac is not reopened; its kept words are shown.
- **A damaged file never stops the app.** What can be read is used and the file is copied beside itself first; one that cannot be
  read at all is not written over.

## Consequences

- A copy of the message outlives the agent's own record until the star is taken off. That is the point, and why it is masked.
- A secret whose shape the masking rules do not know is kept as written.
- Words changed by a later parser of the agent's record make a star unfindable; its kept words still show.

## Reversal

Stars that people report as «not found» for messages that are plainly there: the fingerprint is too strict for how agents
rewrite their records. Or people want stars on a phone: then the phone's access rules (0009, 0010) decide what it is given.
