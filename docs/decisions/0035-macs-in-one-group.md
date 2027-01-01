---
description: When changing which Macs are in a group, how adding one on a Mac registers it on the others, the ssh keys and authorized_keys lines the app writes, what removing a Mac takes away, or which Macs notices, jobs, checklists, loops and the inbox are shared with
authority: Rationale for one group of Macs confirmed by the person, told to each Mac directly instead of through the exchange, with a key of its own per Mac
status: active
owner: maintainer
last-reviewed: 2026-12-24
---

# 0035. The person's Macs are one group: added on one, registered on all

Status: **active**. The person decided the aim on 2026-12-23 and had it merged on 2026-12-24, after adding and removing was
tried on two real Macs (#518, #522, #523). Builds on [0021](0021-remote-hosts-are-a-list-in-the-app.md) (the list),
[0030](0030-every-mac-shows-every-macs-sessions.md) (the exchange) and
[0034](0034-shared-work-has-one-owner-mac.md) (what is shared).

## Context

The person: «when I connect on one side, they should register each other by themselves» · «the Spark stays registered on its
own, as now» · «notices, loops and so on within a group — there should be such a thing as a group».

Today a Remote host is one direction: with three Macs six entries are typed by hand, and six logins set up in a terminal.
What 0034 shares goes to whichever Macs happen to be listed with «Open new sessions in CLI Manager» on. A server that is not
a Mac sits in the same list.

Orca (stablyai/orca `80be1660`, MIT, read 2026-12-23) has neither a group nor mutual registration: a server makes a link
that a client pastes, one way (`docs/site/content/docs/remote-servers.mdx`). Taken from it: a key per connection that can be
taken back alone, and a list of who holds one.

## Decision

1. **One group.** A Mac is in one group or in none. Settings › Remote hosts has two parts: **My Macs** (the group) and
   **Other servers** (everything else, as today). Asking a Mac that is in another group is refused, naming that group's Macs.
2. **Added on one Mac, registered on all.** The person confirms once, on the Mac they sit at. That Mac tells every member
   about the new one, and the new one about every member.
3. **The group is what 0034 shares with.** Notices («Whole group»), Autocron, checklists, loops and the inbox go to members
   only, and rows of an owner that is not a member are not taken from the exchange. Sessions, bots and Chat of an entry
   outside the group stay as they are. Until the person has confirmed a group, 0034's range stands: every listed Mac
   that runs CLI Manager.
4. **Told directly, never through the exchange.** Whoever holds a Control API token can put a row of another owner into
   the exchange (backlog «다른 맥 목록 교환 — 토큰을 가진 누구나 …»), so membership is not a row. The confirming Mac tells
   each Mac over its own ssh. A Mac that is off is told when it answers; until then its row says so.
5. **The group is changed on purpose, never in passing.** Amended 2026-12-25 (the person: «of course it is needed, it has to
   be manageable»); until then only the window could. The Control API and MCP make a group of Macs that already open each
   other, add such a Mac and take one out (`/v1/group/macs`), through the same functions as the window. Three things stay
   out of it. **No ssh login is written for a caller**: where one is missing the call is refused and the person agrees in
   My Macs, so registering a Mac by the API and then grouping it is no way around the window. **Only a caller on the Mac
   itself**: a call passed on from another Mac is refused. **`DELETE /v1/hosts/:host` on a member** still answers
   `409 in_group`. A row that joined this way says so (`noLogins`): when another member adds a Mac at the same moment, no
   login is made between the two until the person asks for it in My Macs. 1.62.0 drops that mark and makes the login, so a
   call is taken only when every Mac of the group, asked at that moment, says its build keeps it (`mac.features`:
   `no-logins`); one that is too old or does not answer is named. A gap stays: a 1.62.0 Mac that another member's window adds
   while the call asks, or a member put back to 1.62.0 later, does not know the mark. The window adds Macs as before. What
   the person agrees to there is the list they were looking at: when it is another one by the time it is written, nothing
   is, and they are asked again; Cancel counts until then. None of this is a wall: who may open a session on a Mac can call
   it from there.
6. **«Remote Login» is not turned on by the app.** When it is off, the row says where the switch is (System Settings ›
   General › Sharing), and what is left goes on once it is on.

### The Macs already registered

Entries that already reach each other become the group after one confirmation, **with no new key and no write to any
`~/.ssh`**: each entry keeps its target and the login the person set up.

- One Mac under two names is one member. It is told apart by the id its own app gives when asked **directly** through that
  entry (`OwnerMac.hostIds`), never by a passed-on row. Both names stay, each with its Claude account and folder.
- Where one direction is missing, the confirmation says so and that direction is set up as for a new Mac.

### A new Mac

| Step | What happens | Where |
|---|---|---|
| Sign in once | ssh runs in a terminal in the window: ssh itself shows the fingerprint and asks for the password. The app stores neither; My Macs on the new Mac shows its fingerprint to compare. Skipped when a key already lets this Mac in; the app makes its own logins all the same | this Mac |
| Look | CLI Manager's version, Remote Login, the user name, the Mac's names, its ssh **host** key (`/etc/ssh/ssh_host_ed25519_key.pub`, readable by any user), its group | the new Mac, over that login |
| Confirm | A window names the Macs that will be able to open each other's terminals, and the file that gets a line on each. Nothing was changed before this | the person |
| Write | An ssh key made there if it has none, one marked line per member in `~/.ssh/authorized_keys`, and a file its app reads to register the others | each Mac |
| Try | Every new direction is used by the Mac it is for, by its normal exchange; the row counts the ones that answered | each Mac |

- **Keys.** Each Mac has one key made by the app, `~/.climanager/group/id_ed25519` (0600). The private half never leaves it.
  The other Macs get a line that starts with `restrict,pty,command="<gate> <mac>"` and ends in
  `climanager-group:<group>:<mac>`: a shell and a terminal, and no forwarding of any kind. Lines the person wrote are not
  touched ([0002](0002-wrap-not-replace-user-config.md)); a file that cannot be read whole is left alone and said so.
- **Account names.** A login names the account there, in ssh's own config: letters without accents, digits, `.`, `_`, `-`.
  With any other one nothing is made or added, and the reason is said before anything is changed or typed. Macs that
  already open each other with the person's own logins can be a group all the same.
- **The gate.** A small sh script in `~/.climanager/group/` on the Mac that is reached. sshd runs it for **every** command,
  also a later one on a connection that is already open. It asks whether that Mac is still a member, writes down the
  connection's process and its start time, and hands over to the command or to the login shell. If the script is gone, the
  line lets nobody in.
- **The Control API** of a member goes through a command (`/usr/bin/nc 127.0.0.1 <port>`) in place of `ssh -W`. A forward
  never passes the gate, so it could be neither counted nor stopped; that is why the line allows none. Entries the
  person's own login serves keep `ssh -W`.
- **Host keys.** The new Mac's host key is read over the login the person just made, must be the one ssh was told yes to for
  that machine, and is handed to the members by the
  confirming Mac over connections they already trust. Each keeps them in `~/.climanager/group/known_hosts`, under the
  Mac's own name (`HostKeyAlias`), with `StrictHostKeyChecking yes`. No Mac has to accept a key it has not seen, and
  another machine that takes over an address is refused.
- **Addresses.** An alias in `~/.ssh/config` means nothing on another Mac, so it is never passed on. A Mac gives its own
  names: its Tailscale name, then `<LocalHostName>.local`, then the address the adding Mac used (as its own ssh reads it, `ssh -G`), with
  its user name and port. The Mac that will use them takes the first, and when it does not answer, the first that shows
  the right host key. A Mac reached only by `.local` or an address is marked «same network only».
- **ssh options.** Members reached with our key are `Host climanager-<mac id>` blocks in our own file. ssh gets it with `-F`
  only for such a destination (`groupSshArgs`), so it needs no `Include`, and every other destination goes through the
  person's config untouched. `~/.ssh/config` is not written. **Every place that runs ssh has to pass it** — seven modules
  in main and the session launcher.
- **What an entry made this way holds:** the Mac's name, «Open new sessions in CLI Manager» on, and the confirming Mac's
  folder and fixed Claude account for it (the token is a file on that Mac, so the name is right from anywhere).
  «Follow aswap» is not copied: it means the aswap of the Mac that follows.

- **A login found missing later** (a Mac was off, or too old to say, when the group was made) is offered in that Mac's row,
  with what would be written; it is made when the person presses the button.
- **«Sessions from other Macs»** is turned on once for each new login. Turned off afterwards, it stays off.
- **Whose word counts.** A member's card (names, host key, key) comes from that Mac alone; from another member only the first
  word counts, which is how a new Mac learns of the others. What a Mac says is read over ssh from a file only its user can
  write, never from its Control API: while the app is closed any program there can answer on that port.
- **The connection made for signing in** ends when the new Mac answers under its new login, after ten minutes, or when the
  app closes.

### Removing a Mac

Every Mac drops it: the entry and, where we wrote one, our line, known host and its connections. The removed Mac's own
side is cleaned last, by the Mac that removed it, and when it is off, once it answers. One that nothing reached (its
address changed) still says it is in the group: «Add a Mac» takes it in again when that group is this one, or holds nobody
that is not in this one. Its old group may have another id than this one and counted its versions by itself; the two are
merged under the lower id. So the row of **every** member is written above what any old word says of it, not only the new
one's: a member left at its version would be thrown out by the older word. Each Mac keeps every id its
group went by (`aliases`): a member that was off through the merge still has the other one. A Mac that is taken out is told
again under the id it says. One that says it left under any of them is out, unless the group it says it is in now holds
this Mac too, by a row from after this Mac last left one: it was added again since, under an id not heard here yet. An
older row is of a group this Mac is out of, and does not bring the two together. «Done» is said only when it is out, also when it is
in a group of its own with others that were taken out.
A Mac whose own id changed (its list was lost or put back) is the same member. What the person did to it under an old id,
on a Mac that had not heard of the new one, is done to the one it has now: taken out, it stays out, and added again since,
it is in. Its versions count on under the new id. An id that another Mac has by now (a copied disk) is told apart (`again`).
The same Macs confirmed on two of them become one group, also when the id of one changed since. An address never tells who
is there: what a Mac says of itself is taken for the id it gives. Ids it had before (`had`) only end the waiting for it
in My Macs of the Mac that took it out.
An entry whose address the person changed leads to nobody known until somebody answers there: it stays when the old Mac is
taken out, whoever answers there is first asked as a Mac never seen, and what waits for it (requests read here) is kept.

- **Taking the line out does not end a connection that is open** (measured below). Each member also takes the Mac off the
  gate's list, so the next command on such a connection is refused, and ends the connections the gate wrote down for it: only
  a process whose start time still matches, so a number used again is never hit. A connection that never ran a command
  is not on that list and can do nothing. The removing Mac tells the person which Macs have done so.
- **A key the person set up themselves stays.** The confirmation says it: «Office mini can still sign in here with a key
  you added yourself», with the file's name. Each Mac says itself where entries of the person's own lead; where that is
  not known, the window says so, and it follows the answers that come while it is open.
- Sessions that run on it go on there, and leave the other Macs' lists.

### When something fails on the way

The confirming Mac sees from what each Mac says what is left to do there. Every step can be done twice without
harm, so it goes on by itself when a Mac answers, also after this app was closed. The rows show how far each Mac is; there
is no «all or nothing» across machines that can be off. If the confirming Mac itself goes away in between, the rest waits
for it.

Two changes on two Macs at once: each member has its own counter in the group; the higher one counts, and on a tie the
removal does.

A Mac whose app is from before this decision is registered as today and marked «Update needed». It is told once it is updated.

## Options considered

| Option | Why not (or why) |
|---|---|
| Membership as rows in the 0030 exchange | No new channel, and wrong: any token holder could add a Mac, and with it a login |
| One key shared by the group | One line per Mac; a lost Mac means a new key everywhere |
| Write `~/.ssh/config` and `~/.ssh/known_hosts` | ssh in the person's own terminal would know the Macs too. It is their file (0002) |
| Accept unknown host keys the first time (`accept-new`) | N² first times nobody looks at. The keys can be carried over a login that was checked |
| A pairing code shown on the new Mac, as Orca's link | Needs no password, but a listener on a port of its own that takes strangers. **Later**, if the one sign-in proves to be the hard part |
| Tailscale's own ssh | Tailscale is not required today, and its ssh server would have to be on at every Mac |

## Measured (2026-12-23, macOS 26, OpenSSH 10.5, three throwaway sshd on loopback; no real `~/.ssh` used)

| Question | Result |
|---|---|
| Our line lets the Mac in; without it | in · `Permission denied (publickey)` |
| The first draft's line (`port-forwarding,permitopen=…`), since replaced by the gate | a terminal and `ssh -W 127.0.0.1:<port>` work; `-W` to another machine: `administratively prohibited` |
| Another machine at a known address, by `HostKeyAlias` | refused: `REMOTE HOST IDENTIFICATION HAS CHANGED` |
| `-F` with our file | the person's alias resolves with its options — **only when `Include` stands after `Match all`**; under the last `Host` block it is read for that host alone and the alias is lost |
| Our line taken out, the person's left as it was | a new login is refused; **a connection already open went on**, until it was closed |

The same day, how to tell a removed Mac's open connections from the person's own (same address, same user, two keys):

| Way | Result |
|---|---|
| The address | the same for both; tells nothing |
| `command=` beside `port-forwarding` | a connection that only forwards (`-N`, `-W`) never runs it, so it is missed |
| The key's fingerprint in the system log | right for logins minutes old, and **no line at all** for the two real connections open on a Mac for 9 hours and 4 days (why was not looked into); reading it may also need an admin account |
| **`command=` as a gate, no forwarding (chosen)** | after removal a new command on the open connection and on a bare `-N` one is refused; ending what the gate wrote down closed the group's session and left the person's own open |
| What the gate costs | quoting and a terminal come through as before; `ssh -W` is refused (`administratively prohibited`); the API through `nc` answers, 22 ms a call over an open connection on loopback |

### «Only these users» in Remote Login

**The Mac itself can tell, before anyone tries.** Whether the one signing in can is not known (below). The setting is the local group
`com.apple.access_ssh`, which sshd's PAM file asks for (`pam_sacl.so sacl_service=ssh`). Any user can read it: on a real Mac
`dsmemberutil checkmembership -U <user> -G com.apple.access_ssh` said member for the person and not a member for `nobody`.
So My Macs on the new Mac says «Remote Login is on, but not for this user» in its own row, next to the fingerprint. The
Mac that signs in shows ssh's words and points there.

Set to «All users» there is no such group: so it was on a real Mac (macOS 15.6), and the app read it as no problem.

### On two real Macs (2026-12-24, macOS 26.7 and 15.6, the system's own sshd)

| Question | Result |
|---|---|
| The gate's parent process | an `sshd-session` that belongs to the user, so the app may end it |
| A Mac taken out: a command, a terminal and a shared connection that were open | ended |
| A bare `-N` connection, which the gate never saw | stays open, and a new command on it is refused |
| A connection made with the person's own key | goes on |
| Added and taken out twice | the other Mac was clean within 2 s each time; the person's login still worked and both `authorized_keys` were the same bytes as before |

## Load at 2, 5 and 10 Macs (worked out before building)

| | 2 | 5 | 10 |
|---|---|---|---|
| Entries over all Macs, N(N−1) — typed by hand today | 2 | 20 | 90 |
| Our lines, at most | 2 | 20 | 90 |
| Adding the last Mac: connections from the confirming one + tries, 3(N−1) | 3 | 12 | 27 |
| Adding the last Mac: bytes told, about 0.5 KB a Mac each way | 1 KB | 4 KB | 9 KB |
| Added to every 10 s round by the group | 0 | 0 | 0 |

A group is a full mesh, and that has a price the group makes easy to run into: at ten Macs a round is 90 requests, 180 ssh
and 77 KB (0030, measured), where nine Macs listing one hub cost 9, 18 and 8 KB. Up to ten Macs is measured; **an eleventh is
refused** until more is. A Mac's other names are tried one after
another, at most four Macs at a time, and nothing waits for it.

## Slices

| # | Slice | Must be proven |
|---|---|---|
| 1 | The group of Macs already registered (two names, one Mac), told directly; 0034 shared within it; the two parts of Settings | A forged row adds nobody; a Mac that is off is told later; an entry keeps its Claude account; an older app beside it; nothing under `~/.ssh` is written |
| 2 | A new Mac: sign in, look, confirm, write, try | The person's lines are byte for byte the same; a wrong host key, Remote Login off, and a failure at every step leave it saying where it stopped, and it goes on |
| 3 | Removing, with open connections ended | No login, and no connection of the group that can still do anything; the person's own still open; an off Mac cleaned up later; the person's own key named |

Tests use separate apps and throwaway sshd or a fake ssh, never the three real Macs' `authorized_keys`, `~/.ssh` or lists.

## Consequences

- Whoever controls one Mac of the group can open a terminal on each of the others. That is what a group is; the
  confirmation says it in those words.
- The app writes a file under `~/.ssh` for the first time (`authorized_keys`, slice 2).
- Rows of owners outside the group are refused, which narrows the backlog item on the exchange; a member's token can still
  make up rows of another member.

## Not in this

More than one group · someone else's Mac · a server such as the Spark in the group · a new server · the phone.

## Not known yet

- What ssh prints for a user whom Remote Login leaves out. It needs the setting changed on a Mac, so it waits for one that
  may be changed.

## Reversal

Before slice 2 reverting only forgets the group: the entries stay and 0034 shares with every listed Mac again. After it, an
older app leaves our lines in `authorized_keys`; they can be taken out by the marker:
`grep -v 'climanager-group:' ~/.ssh/authorized_keys`. Entries with our names stop working there, since only our `-F` file knows them.
