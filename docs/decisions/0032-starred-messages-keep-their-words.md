---
description: When changing what a starred message keeps, where, how a star finds its message again, which stars a phone reads, or when tempted to let a phone change one or to send stars to the Control API or a report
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
- **Made and changed in this Mac's windows only.** A phone reads them (amendment below). No Control API, no feedback report. No
  phone gets a conversation's id, neither here nor in a Chat's snapshot.
- **A star belongs to a conversation, not to a session**: the agent's conversation id, the machine it ran on, the turn's time and
  role, and a 32-bit fingerprint of its words (too short to try words against). All must be the same; only an
  answer starred while it was the conversation's last may have gone on. When several turns fit, only its own place decides. Nothing fits: the window shows the kept words. It
  never goes to the nearest message, nor to a copy of the conversation on another machine.
- **A closed session is asked about.** «Open again» resumes the conversation in a new session through the restart's resume
  command. A session that ran on another Mac is not reopened; its kept words are shown.
- **A damaged file never stops the app.** What can be read is used and the file is copied beside itself first; one that cannot be
  read at all is not written over.
- **Two apps on the same data do not write over each other's stars.** Every change is made on what the file holds then; one that
  was changed since and cannot be read or understood is left as it is, and the change is refused. A note of a close (below)
  is not taken over from the file while the app runs, so a session closed in the other app can be missing on this one's phones.
  There is no lock: two writes within the same few milliseconds can still lose one.

## Amendment 2026-12-26 — every phone that may look reads the stars; none changes one

The person, 2026-12-26, on the question whether a view-only phone may see the ★ list and the kept words: yes, reading only. Until
then no phone saw a star. `GET /api/phone/stars` is the list and `GET /api/phone/stars/<id>` one star's kept words
(`src/main/phone/phoneStars.ts`), the same for a device that can type and one that only watches. Any other method is 403
`read_only` for both.

**What a phone may read now that it could not before.** Judged against [0009](0009-phone-connection-second-server.md) (a phone
reaches what the Mac's lists show) and [0010](0010-phone-reads-only-what-the-chat-names.md) (what it was not given, it is not told
exists). What is not plainly covered is not given; the list only says how many there are.

| The star's conversation | Given | Why |
|---|---|---|
| A session holds it that the phone's list has (this Mac's, or another Mac's shown here) | yes | The phone reads that whole Chat already |
| No session holds it; the one that did was in that list when it closed, in the star's own workspace, which the list still draws | yes | **New.** The phone could have read it while it was open, and the person chose to keep these words. They are masked, and no file is read for them |
| Anything else | no | Not shown to the phone, or nobody can tell any more: it is only counted |

- **Why a closed star may be missing on the phone.** The note that a conversation closed as a listed one (`listedWhenClosed`) is made as
  its session closes and goes when it is opened again. Where an end can be undone ([0036](0036-ending-a-session-can-wait.md)), the
  list as the person pressed End is what counts, kept with the session that waits: when the wait is over the lists may show what they
  did not show then. A star from before the app kept its workspace has no note, nor has one whose session went on to another
  conversation or ran on another Mac or was listed again because its end failed at first, nor one that was moved, or taken off and
  put back, since. Nothing is guessed. When the disk refuses a change of a note, it holds at once and is written with the next save;
  only an app that dies before that starts with the old one.
- **Refused while it is on screen.** The open words are asked for again every few seconds and leave the screen once the Mac refuses
  them. A star that is gone and one that is not given get the same answer.
- **What leaves the Mac.** The beginning of the message, the note, who said it, session and workspace name, when, and the listed
  session's id. Not the conversation's id, the folder or the host. All of it is masked once more on its way, each text whole before
  it is cut or put on one line, and a view-only device gets no address that may sign it in (`maskFor`, as in the inbox).
- **Limits.** The newest 200 stars an answer, and 20,100 characters of one message.
- **Who is refused.** A device that is not paired or was disconnected (401), and another site's page (403).
- **Left on the Mac:** starring and taking a star off, its note, moving it, going to the message inside the Chat, and opening a
  closed conversation again (0009: a phone makes no session).

## Amendment 2026-12-28 — show a folded message in place

When a star or reply quote has an exact match inside a group folded by Chat settings, Chat opens that group and
highlights the message. The group can be collapsed again. This leaves display rules and the Agents filter unchanged.
If that filter still excludes the match, Chat keeps the existing hidden-message notice or the star's saved words.

## Consequences

- A copy of the message outlives the agent's own record until the star is taken off. That is the point, and why it is masked.
- A secret whose shape the masking rules do not know is kept as written.
- Words changed by a later parser of the agent's record make a star unfindable; its kept words still show.

## Reversal

Stars that people report as «not found» for messages that are plainly there: the fingerprint is too strict for how agents
rewrite their records.
