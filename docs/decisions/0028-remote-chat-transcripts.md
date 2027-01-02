---
description: When finding a remote Chat conversation, copying a Codex or agy log, or reading OpenCode on another host
authority: How a terminal on a host selects one conversation and what its Chat may copy
status: active
owner: maintainer
last-reviewed: 2027-01-01
---

# 0028. Copy one conversation from the host

## Context

[0018](0018-remote-sessions-over-ssh-and-tmux.md) used Claude's PID registry.
Codex can hold several rollouts open in one process, including its subagents.
An agy lock can outlive the process. OpenCode keeps unrelated projects in one
SQLite database, and a running answer may change in place in the WAL.

## Decision

Poll each connected host with one shared SSH request. Start at the active tmux pane PID or the
[host daemon](0024-host-keeps-serving-what-runs-on-it.md) shell PID. Walk its
children in breadth-first order, staying in the foreground group when known.
Use Claude's registry, a Codex process's open
rollout with matching interactive session metadata, or an agy process's single
open presence lock. Never pick the newest file in a shared directory.

For OpenCode, match the terminal title and process directory to one top-level
session. Without a title use an explicit session argument. Ambiguity leaves
Chat unbound. Read that session in one read-only transaction on the host.
Apply undo and order the messages and parts there. Send a bounded JSON snapshot
when its rows change. The receiving Mac uses the same v1 and v2 turn adapters
as local Chat. Copying the database would disclose other conversations and
copying its main file alone could omit the latest committed rows.

The frame starts with `@@ <terminal> <agent> <conversation> <size> <offset> <count> [version] [home] [cwd=<folder>] [tail]`
and carries exactly `count` bytes. The home is the `CODEX_HOME` a Codex log is in and the folder the one its session
began in, both in hex. `tail`: the host began anew at `offset`, and what is before it stays there. The version is a file inode for logs and a
signature of row counts, update times and undo state for OpenCode. JSONL logs
travel in 4 MiB chunks. OpenCode snapshots are limited to 10,000 rows and 64 MiB.
A frame without a conversation carries the command lines in front instead (at most 16, of 1,024 characters each). This
Mac takes the agent as started only when one is the command it typed into that shell: another may be a helper (`codex
app-server` under an editor). Lists of subcommands and options were tried and missed cases. The lines are not stored or logged.
An answer counts only while the session is attached to the terminal it was asked about.

One request brings a bounded number of log bytes for all sessions of a host together (2026-12-24). Forty-eight sessions
asked from the start came to 186 MB; at 1.2 MB/s the ssh was ended after 20 seconds, everything it had brought was
thrown away, and the next request asked for the same. The bound follows the measured speed of the line so that a
transfer lasts about a second (256 KiB to 16 MiB, first 1 MiB). Sessions whose Chat is open come first, then those with an
end to compare (below), which is of use only whole, then the others, each from the shortest backlog to the longest. An ssh is given up
after 20 seconds of silence, not of work, and the frames that arrived whole before it ended are kept.

On 2026-12-25, 30 polls in 45 seconds exited with SSH status 255 and no stdout. The cause is unknown.
After two consecutive empty failures on a host's usual connection, send the **next** request once with
`ControlMaster=no` and `ControlPath=none`. Both routes start with the same [group options](0035-macs-in-one-group.md).
Allow one fresh request per host at a time across polls and snapshots. If it also fails without a byte, wait
15 seconds before polling that host again. Resume on the usual route. Any stdout breaks the empty streak.
Start over after sleep or disconnect. Foreground checks use the usual route and their own deadlines throughout.

On 2026-12-31 every copy from one host stood still for nine minutes. A request had been given up, but the kept
connection's process still held the output pipe that the ended ssh had handed to it, so the request never finished and
no other was sent. Giving a request up now closes this Mac's ends of its pipes as well, after reading what is already in
them. An ssh that ends by itself and leaves its pipes held is given up at the same limit, and its answer still counts.

For 2, 5 or 10 connected hosts, a poll round still makes 2, 5 or 10 SSH calls respectively, with up to
32, 80 or 160 MiB of log payload at the maximum budget. A fresh login replaces one call and adds only the
connection setup traffic. Changed OpenCode snapshots remain separate. Revisit the pause if it delays recovery
more than it saves in failed logins.

The Chat says «Catching up with <Mac>…» while its copy is behind (2026-12-24: the copies stood still for an hour and
the Chat looked as if nobody had answered). Behind means bytes left to bring for 4 seconds, or 8 seconds without any
answer from the host. The second is longer because a healthy request over a slow line takes up to about 4 seconds with
the tick before it. A host that answers but cannot tell of a session (no `lsof` for Codex) is not slow with it. Nothing
is said while it is not known: in the first seconds of a connection and right after this Mac slept. A dropped
connection has its own bar, so the line gives way to it. The line shows no amount, moves nothing, and stays at least a
second. A phone reads the same snapshot and shows the same line.

After a restart a log's copy is taken up at its end. The last 4 KiB are asked for again and compared with the copy, so
the host needs no hashing tool. If they differ, the host's file was written anew and the copy starts over. An OpenCode
snapshot is fetched whole after a restart.

On 2027-01-01 a host restarted, and eight copies then stood still for two hours while 12 MB a second came for them. While
it started, its plain shell had answered instead of Python and could not tell a file's version. Python's next answers
did tell it, were taken for another file's and dropped, and were asked for again in the same way. Four such copies used up
every request, so the others got nothing. A copy now keeps the version Python last told and whether its last bytes came
from the shell. When the shell and Python take turns, the first answer with something new is left unused and asked for
again with the copy's end, which is compared as after a restart. The end counts only when all of it comes in one answer.
Those to compare are asked for first, after an open Chat; where that Chat leaves about 4 KiB of a request or less time
after time, which takes answers of almost the size of the request each time, the copies behind it may wait longer
than before. An answer with nothing new changes nothing. Two
known versions that differ are two files even if their ends are the same. A file that got the inode number of one
deleted before, as Linux gives them out again, has its version, and is told from it by the end alone, as before. Bytes
that do not go on from a copy, or would leave a hole in the file on disk, make it start over.

While only the shell answers, a log replaced by a longer one is not noticed, and old and new words stand in one copy. A
copy Python had told the version of comes anew once Python answers. One the shell began stays so, as before. In one case
this is worse than before: a copy Python began, mixed by the shell in this way, stays so if this app is restarted before
Python answers again, for the version is only held in memory. Before, the shell's words were not added to such a copy and
it came anew. Claude only appends to its logs, so this is rare. Comparing the end at every request would show it, but was
measured and left out: with 80 sessions at 200 KB/s the ends alone filled every request.

The same restart had emptied every copy, because for a moment the host said that no conversation ran there. That answer,
or a missing file, still empties what the Chat shows, but the bytes are set aside in a file beside the copy. When the
same conversation comes back they are compared in the same way: gone on from if the whole end comes in one answer and is
the same, and anew if it differs or if two known versions do. Another conversation or the end of the
session removes them, and so does the next start of this app. An OpenCode snapshot comes anew, and so does a copy whose
last bytes came from the shell: it may hold two files, which coming anew puts right.

A copy holds the end of a long conversation, not all of it (2027-01-02: the copies had grown to 11 GB on each of two Macs,
the largest 1 GB, and one of those disks had 8 GB left). A Chat reads the last 16 MB of a log when it opens, so that is
what a copy keeps and what comes from the host at first. Until then a Chat opened while a new long conversation was
still being copied from its beginning showed all of it until it was let go (below); now it shows what opening it again
after that would.
The log itself stays whole on its Mac.

The bytes before stay out as a hole at the front of the file. An offset in the copy is then still one in the host's log,
so going on and comparing the end work as they did. APFS frees the disk only under a hole of 16 MB or more (measured on
macOS 15.6 and 26.2), so a copy of up to 32 MB stays whole. A longer one is cut to its last 16 MB each time that frees
8 MB, one copy per poll, also for sessions whose Mac is not connected. The shorter file is written beside the copy and
takes its place by a rename once it is on the disk (about 12 ms; the first version emptied the copy before it wrote the
end again, which left none when the disk was full or the app was killed and the host was off). If it cannot be written,
the copy stays as it is, and is tried again when something new comes for it or at the next start of the app, not when
the disk has room again. What a killed app left of the shorter file goes at the next start.

That is about 32 MB for a session, not a hard limit. A copy is more for a moment when much comes at once (up to 4 MB a
request), while its bytes are set aside because nothing runs there, and for as long as the Chat's reader holds it. The
reader goes on from its place in the file and reads pictures and whole outputs there again. It is let go 30 seconds after
the last look at a conversation that is idle: no Chat open on the Mac or a phone, no message waiting in the queue, none
being sent (`ConversationService.idle` · `dropIfIdle`). Each look starts the 30 seconds over, so Work asking again within
them keeps it held too. There is no limit for all copies together: less than 16 MB each would take turns
away from Work and the Chat. The copies of that day come to 1.8 GB and 1.6 GB once cut.

Work reads a copy in pieces; if another file took its place meanwhile, it reads again, at most twice, and then gives what
it has: whole turns, perhaps without the first of them. The next ask sees another file and reads anew. The background list tells by
the bytes before its place, not by the inode, that it can go on. A search for one record stops at the hole.

An OpenCode snapshot is one value of at most 64 MB and is not cut. A Codex log's first line names the session's folder,
which the `$` menu needs, so the host tells it with every answer; after a restart of the app the session's saved folder
stands in until the first one. The size in Finder stays the full length; `du` shows what the disk holds. On a disk that
keeps no holes (HFS+, tried once at the start) copies come and stay whole, as before.

An earlier version of the app reads such a copy too, with two differences, both only where the front is a hole. Its `$`
menu takes the saved folder, for it looks for the other in the first line; a Codex copy of up to 32 MB that came whole
still has that line. And a record that is no longer in the copy is looked for through the whole hole, all of it put
together in one buffer: 1.5 seconds and 11 GB of memory for a conversation of 330 MB. Its limit of 64 MB for one record
does not end that: it counts only while no line break was seen, and the first line after the hole has one (measured: a
buffer of 330 MB for a hole of 330 MB). That happens only for an old turn still on the screen after its Chat was let go.

An OpenCode frame with zero size signals a changed snapshot. Fetch these snapshots
in one separate SSH request per host at a time so a slow transfer or timeout
cannot hold up the next poll for Claude, Codex or agy. Keep the previous copy until the transfer succeeds.
Changing agent, conversation or rollout file starts a fresh copy. The reader
uses the terminal's own copy even if a local conversation has the same ID.
Keep the link under `remote.conversation` so local resume stays off.

## Consequences

The additional probes need Python 3.6+ and open-file information (`lsof` or Linux `/proc`) on the host.
Claude retains its shell script on hosts without Python. OpenCode costs a
session-sized transfer on change. A split Codex rollout shows the active
segment only. A history pointer in a host file must never load this Mac's files.

## Reversal

Use a host service if it can supply authoritative process-to-session links
and bounded per-session updates for both tmux and daemon terminals, or if
measurements show that copying an active session delays other terminals.
