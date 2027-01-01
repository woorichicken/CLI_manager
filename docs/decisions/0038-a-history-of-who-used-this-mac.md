---
description: When changing what the System Monitor records of this Mac (programs, memory, disk, events), how often, where and for how long it is kept, how memory is counted, or when tempted to use another monitor, `os.freemem()` or rss instead
authority: Rationale for recording inside the app, for counting footprint and not rss, and for what a macOS memory report may be said to mean
status: proposed
owner: maintainer
last-reviewed: 2026-12-25
---

# 0038. A week of who used this Mac, recorded by the app, kept on this Mac

## Context

Two reports (daddd097 · 88df2b7c) asked for the same thing in the person's words: to know **at what time something went wrong,
and how** — on any Mac of the group, and from the API. The System Monitor read the Mac once, when it was opened. It kept
nothing, knew no sessions, and drew `os.freemem()`: a healthy Mac was red.

Measured on 2026-12-24 (read only): on a 32 GB MacBook programs held 47.5 GB by footprint and 26.0 GB by rss. What is compressed
or moved to disk is not in rss, so counting rss loses half of a Mac in trouble — the half that matters.

## Decision

- **The app records, all the time it runs**, on by default, with a switch (Settings › General «Keep a Resource History»).
- **A small helper reads** (`native/resources/main.swift`, built like the dictation helper): this user's processes with
  `proc_pid_rusage`, the Mac's totals from the kernel. macOS gives another user's numbers to setuid tools only, so `ps` tells their
  CPU and rss, and `top` their footprint. Between two looks of `top` its number is shown as recent (`~7.5 GB`); a program it has not told of, or
  that has more in RAM than it told, as «at least» (`1.8 GB+`).

  | On june (12 cores, 1,000 processes) | CPU each time | How often | Of one core |
  |---|---|---|---|
  | Own processes and totals (helper) | 3–4 ms | 15 s | 0.02% |
  | Others' CPU and rss (`ps`) | about 20 ms | 1 min | 0.03% |
  | Others' footprint (`top`) | about 340 ms | 10 min | 0.06% |

  Measured together, a ten-minute cycle takes the helper and the tools it calls 0.95 s of CPU: 0.16% of a core. The app itself used
  0.04% more over 64 minutes than one that did not record.

  `top` for everything, once a minute, would be 0.6% here and 3.3% on the MacBook (2.0 s a run there).
- **A process counts once.** It belongs to the session whose terminal it descends from, else to its program. It stays with that
  session when its parent ends or the session does. Programs that come and go between two looks are counted through the time
  their parent reaped, less what was already counted of them. One seen in a minute it did not live to the end of is in that
  minute with no processes left and its highest memory.
- **Kept: names and numbers.** A session's name and workspace as they were then, a program's name, CPU, memory. No path, no
  arguments: keys travel in arguments. `userData/resource-history/history.sqlite`, 0600 in a 0700 folder.
- **Seven days**, also after recording is switched off: a row a minute for the last day, then one per five minutes with the highest values beside the averages. A week of 85
  sessions and programs at a time takes 13 MB; past 60 MB the oldest go first. Under 2 GB of free disk no
  minute is added: only when the recording began or stopped is written, and the hourly tidying goes on, which makes room.
- **Nothing is made up.** Asleep or closed is an empty stretch, not a line drawn across, and rows with a hole between them are
  not thinned into one. Why it is empty is written down when it happens: the recording switched off, the helper that kept ending,
  CLI Manager quit, and each time the recording went on. An empty stretch is cut at those marks, and one table (`WHY_EMPTY` in
  `src/main/resources/history.ts`: what began it × what came next) gives each piece its reason. A mark that could not be written
  waits for the next reading. What no mark explains is «asleep, or recording paused».
- **Not told apart**, and left so:
  - An app that is killed (a power cut, an update of the connected Macs) writes no mark. Killed within a minute of waking, or while
    the disk was full, the stretch is «closed» from its last written minute on; killed after the helper gave up, the time closed is
    «stopped».
  - After a helper gave up, recording has gone on once the new one has read something; what comes before that is «stopped» too.
  - While nothing at all can be written (a completely full disk, a locked file), a stretch is explained by the marks written before
    it: a switch made then is told once it can be written, and not at all when CLI Manager ends first.
  - Asked through the API for a stretch that ends while CLI Manager was closed after being killed, the answer is «asleep, or
    recording paused»: only the start that comes later tells it was closed.
  - After the clock is set back, a sleep that spans the time CLI Manager was quit by the old clock is «closed».
- **What a program used is counted once, also when it ran as another user.** macOS adds the time of a child that ended to its
  parent whoever the child ran as: measured on 2026-12-25 with the setuid `/usr/bin/top` (it runs as root) under a process of this
  user, directly and with a shell between, about 1,015 ms each. Not measured with `sudo` itself, which asks for a password. Another
  user's program is looked at once a minute, so until the next look as much of its parent's time as was counted of it is held back.
  One that was not there at the last look has spent all its time since, and is told with it. No stretch is told to have used more
  than all cores, but for the minute after a look that failed.
  - A look that failed leaves another user's program «not known» for that minute, and the next look brings its time too: that
    minute says more than was used in it, also more than all cores. The session it ran in says what the rest of it used, not «not
    known». Five minutes made one say what was used, but in two cases: the failed look is the last of the five, then the next five
    hold its time; or the program ended before the next look, then the minute not known counts as nothing used.
  - Left as they are, all rare: a shell that ends between two looks while a program as root runs under it (what it had reaped goes to
    the app or terminal host that reaps the shell, not to the session, and nowhere when that is launchd); a script that ends before
    the program it ran as root, when that ends before the next look too (as much of what is above the script is not counted for up to
    a minute); a program that becomes root's in place (`exec sudo`), whose time until then counts twice when it runs on for more than
    a minute, and in a session's own shell is told as that session ended and opened; a program as root that used more than three
    cores and ended before the next look (12 cores for 45 seconds are told as 180 seconds of CPU, not 540: what its parent reaped is
    held to 15 seconds of all cores); a child as root reaped more than a minute after it ended (its first part counts twice); a day
    recorded before this was counted so, whose five minutes with a failed look can say more than was used.
- **Which session a program belongs to is not kept over a start of CLI Manager.** One that its session left behind has a row of its
  own from then on. Its growth is «not known» until it grows past its first record there: it is not told as new.
- **A session counts while its shell runs.** What it left behind stays its own in «who used it», and is no session in the count.
- **A helper that ends four times in ten minutes** is left alone for half an hour, then tried again. Until then there is no «now»:
  its last numbers are not shown as such.
- **«Now» is one reading**: CPU, cores, memory, and the sessions of this Mac that run, work or wait come from the same tick.
  A session another Mac opened here and this one does not show is counted as not known, never as idle.
- **Memory in use is the RAM taken plus what was moved to disk.** The first build used the kernel's count of pages before
  they were compressed; on that MacBook it said 78 GB where programs held 47.5 and macOS 5.5. RAM and swap give 55.
- **Memory is short when macOS says so** (`kern.memorystatus_vm_pressure_level`), not when it is full.
- **A macOS memory report (JetsamEvent) says what its reason says.** `per-process-limit` is one program over the limit set for that
  program, not the Mac running out. Both reports seen on 2026-12-23 and 24 were that. Only a shortage reason is worded as one.
- **Another Mac is asked, not copied**: `GET /v1/resources…` over the road of 0005, only by a page in front. It asks each listed
  Mac once a minute how it is and which version it runs (under 1 KB each, `/v1/health` for the version) and the chosen one for its history and users too (about 65 KB). With 2, 5 and 10 Macs
  that is 4, 10 and 20 calls a minute at most, and none when no page is open.

SQLite over a file of lines: finding one moment in a week took 0.02 ms against 4.3 ms, and dropping old rows does not rewrite
the file.

## Why not one of the open-source monitors

READMEs and licences were read on 2026-12-24; none was installed.

| | Taken from it | Why not itself |
|---|---|---|
| Zesty0wl/mac-performance-monitor (MIT) | Pick a time, see that time's processes; growth over size; ended ones stay | A Swift app that knows neither sessions nor other Macs |
| zxu756/ChronoMac (MIT) | Thinning that keeps the peaks, a size limit | New, hardly used; the same two gaps |
| Gerrux/claude-load (MIT) | Sums per session | Six minutes of history |
| mbackschat/agent-monitor (MIT) | Session → programs | macOS 27 and later, no history |
| henrygd/beszel (MIT) | Several machines on one page | Counts servers and containers, not processes or sessions |

What the person asked for — which session, by its name — is known only here.

## Consequences

- One more binary to sign and notarize. Without it (Windows, Linux, a dev run before `pnpm build:resources`) the page shows the
  moment only and says so.
- While CLI Manager is closed nothing is recorded.
- Free disk is what `df` says; space macOS would free by itself is not in it.
- **Switching it off deletes nothing**: what was recorded stays, and is answered, until it is seven days old.
- **Who can read the week**: whoever holds the Control API's token on this Mac — every agent on it — and every Mac
  that has this one in its Remote hosts or its group and gets in over ssh. They see which apps and sessions ran, when, and
  what they took. No path, no command, no text of a session.
- Session names are readable by whoever reads this person's files, as they are in `config.json`.
- Phones do not show it.

## Reversal

If the helper's cost goes past 1% of a core on a Mac in use, read less often before reading less. If macOS stops telling
footprints through `top`, those rows go back to «at least». If nobody looks at a moment older than a day, keep one day.
