---
description: When changing what ending a session does in the seconds after it (Settings › Sidebar «Undo After Ending a Session»), which endings wait, or what a session that waits looks like to the Control API, a phone, a bot or another Mac
authority: Rationale for holding the end back instead of resuming the conversation, and for which endings never wait
status: proposed
owner: maintainer
last-reviewed: 2026-12-23
---

# 0036. Ending a session can wait fifteen seconds, and Undo puts it back as it was

## Context

A person asked for a way back after ending a session by a slip of the keyboard (5b9c8949): a small band at the bottom for ten to
twenty seconds, switched on in Settings. ⌘W ends the session on screen without asking.

Ending first and resuming the conversation on Undo would bring back the words only. The shell, a running build, the screen and
the agent's turn would be lost, and a plain shell has no conversation to resume.

## Decision

- **The end is held back.** The session's record leaves the store at once and its terminal lives on for 15 seconds. Then the
  ordinary close runs, the same one every other ending takes. Undo puts the record back in its place.
- **Gone means gone.** Nothing learns a new state: with the record out of the store, the lists, the Board, the Map, the
  Control API (404) and phones see an ended session.
- **Its pairs are set aside**, as those of another Mac's session that is not listed (0020, 2026-12-22): what hung under it hangs
  under what it hung under, and Undo brings back every pair as it was.
- **Off by default**, in Settings › Sidebar.
- **Only a person's single ending in the app waits.** The Control API, MCP and phones end at once: an agent goes on from the
  answer, and a phone asks with its own sheet. End All, removing a workspace and Settings' End N sessions end at once too.
- **Nothing outlives the wait.** Quitting or installing an update ends what waits. After a crash the next start ends it, the
  shell a terminal daemon kept included.
- **An Undo that failed keeps the session**: the settings could not be read or written. Its end is called off and the band says
  so, with Undo to try again. When the fifteen seconds are up it is put back by itself, tried again every fifteen seconds; that
  brings back its row and tab, not the screen, where the person may be typing elsewhere by then. Quitting tries once more instead
  of ending it. An app that dies before any of these worked, or a quit that fails too, leaves nothing on disk that says
  otherwise, and the next start ends it.
  When its workspace went meanwhile, it goes into another one: the parent of a worktree, else Home or the first project folder.
- **What could not be ended is not called ended.** When the settings cannot be read or written as the time is up, nothing is
  ended: the band says that the session goes on, Undo keeps it, and its end is tried again every fifteen seconds.
  When only the second save failed, the session is listed again meanwhile: what is written into it then stays, and one that is
  ended elsewhere then (on a phone) is gone for Undo too.
- **One conversation, one process.** Opening or waking a bot, or opening a starred conversation again, first ends the waiting
  session that holds it.
- **Another Mac's own session** (0024, slice 3b) is let go of after the wait, as before; it runs on there either way.

## Consequences

- For up to 15 seconds a process runs that no list shows. System Monitor counts it.
- A new session may take the name of one that waits. After Undo both carry it.
- The session's place, tab and split pane are the window's to restore; a window reloaded within the 15 seconds restores the place
  in the list only.

## Reversal

People who switch it on report processes that go on after they were ended, or turn it off because the band is in the way. Then
end at once and offer to resume the conversation instead, saying that the shell is new.
