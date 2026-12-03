---
description: When changing Settings › Remote hosts, where the New session dialog's Where gets its hosts, what turning a host off or deleting it does to sessions, how a host's port and user reach ssh, the Control API's `/v1/hosts`, or the host Check
authority: Rationale for keeping remote hosts as the app's own list (not ~/.ssh/config), and for turning off and deleting stopping only new sessions
status: active
owner: maintainer
last-reviewed: 2026-12-03
---

# 0020. Remote hosts are a list the app keeps; turning one off stops only new sessions

Amends [0018](0018-remote-sessions-over-ssh-and-tmux.md): its «Host names» rule (ports and users only in
`~/.ssh/config`) and the New session dialog's Where reading `~/.ssh/config`.

## Context

Remote sessions (0018, v1.43.0) listed hosts from `~/.ssh/config` aliases. Nothing could be added, renamed or put aside in
the app: a host needed a hand edit of the person's ssh config, every alias there showed (cloud VMs, gateways, a game
studio's SFTP), and a host that was down looked the same as one that worked until a session failed on it.

Paseo's saved connections (`host add/ls/inspect/update/disable/rm`, public-docs/cli.md «Connected hosts») keep their own
list: a host that is off stays listed, and `inspect` reports the provider on it. The person asked for the same
(2026-12-03): «Settings › Remote hosts: add, edit, turn off, delete. Where in New session picks from this list.»

## Decision

- **The list is the app's** (`config.json` key `remoteHosts`, main `RemoteHostStore`, at most 50). An entry is `id ·
  name · target · defaultCwd? · enabled`. `~/.ssh/config` is never written (0002); its aliases are offered under
  «Import from ssh config» and become entries only when the person adds them. The list starts empty — v1.43.0 sessions
  keep working (below), and the dialog points to Settings when nothing is listed.
- **Target:** an ssh alias, `user@host`, `host:port` or `user@host:port`. A port turns it into ssh's own URI form,
  `ssh://[user@]host:port`, and that string is what a session stores as `remote.host`. Every ssh this app runs (the
  launcher, the kill on end, the tmux list, the Chat sync and its `-O exit`, the Check) passes `remote.host` as the
  destination, so a port reaches all of them without a second field — measured against the Mac mini 2026-12-03
  (`-t` with a command, `ControlMaster` and `-O exit`). Each part is checked on its own: user and host are letters,
  digits, `. _ -`, not starting with `-`; the port is 1–65535. `isValidRemoteHost` accepts that URI form and nothing
  else new, so 0018's guard against `-oProxyCommand` and shell characters stands. Keys and jump hosts stay in ssh config.
- **A session keeps its destination, not a reference.** `remote.host` stays the value ssh is given; `remote.hostId`
  (optional) only remembers which entry it came from. Editing, turning off or deleting an entry never touches a
  session that exists: it keeps running, reconnects after a drop and after an app restart, and ends as before.
  Sessions from v1.43.0 (`host` an alias, no `hostId`) run unchanged.
- **Off and deleted stop new sessions only.** The New session dialog lists enabled entries. The Control API's `host`
  is looked up in the list (id, name, target or destination): an enabled entry gives its destination and default
  folder; an entry that is off is refused (409 `host_disabled`), also when the raw destination of an entry that is
  off is passed. A destination that is in no entry is still accepted, as in v1.43.0 (`clim open --host macmini` is
  released) — the list is what the app offers, not an allow-list. Deleting an entry removes it from the list and
  nothing else.
- **Check** (Settings, `POST /v1/hosts/:host/check`, MCP `check_host`) runs only when asked: one ssh with
  `BatchMode=yes` (a password prompt fails instead of hanging) and `ConnectTimeout=10`, the host's login shell, output
  after a sentinel line; a timeout ends ssh's whole process group (a ProxyCommand helper too). It reports connection, tmux, `claude` and `codex` versions, and Claude's login — the host
  prints only `loggedIn` and `authMethod` from `claude auth status`; the email and org stay there. Over ssh the
  keychain is locked, so a Mac host reads «Not logged in» unless a setup token is in place (Mac mini, 2026-12-03:
  `loggedIn: false`, `authMethod: none`). A failed connection shows ssh's last line, masked.
- **Editing is the person's.** The Control API and MCP read the list and run Check; adding, editing and deleting are
  Settings only (0007's rule: an AI does not remove what the person added).
- **Later, not now:** a per-host Claude account (a setup-token file on the host the launcher passes as
  `CLAUDE_CODE_OAUTH_TOKEN`) belongs on the entry; the schema has room for it.

## Consequences

- A port or user no longer needs an ssh config edit. Keys, `ProxyJump` and the like still do.
- The list can disagree with ssh config (an alias renamed there). Check shows it; nothing syncs.
- A host turned off still runs its sessions — turning it off is «don't offer it», not «disconnect».
- The phone makes no sessions (0009), so it needs no list; its host tag reads the destination's host name.

## Reversal

Reverting removes the Settings tab and `/v1/hosts`; the dialog would read ssh config again. Left behind: the
`remoteHosts` key (ignored), and sessions whose `remote.host` is an `ssh://…:port` URI — an older app's
`isValidRemoteHost` refuses it, so those sessions cannot start their launcher until deleted or the feature returns.

## Verification

- `tests/terminal/t273-remote-hosts-unit.spec.ts` — target parsing (forms, each part's guard, ports), the store
  (add, rename, unique names, off, delete, 50), lookups, the Check script against a fake host (versions, login,
  nothing but `loggedIn`/`authMethod` leaving the host, ssh failure line), and a port reaching the launcher, the kill
  and the tmux list.
- `tests/terminal/t274-remote-hosts.spec.ts` — Settings: import, add, edit, Check, turn off, delete; the dialog's
  Where lists enabled entries and prefills the folder; a session from an entry that is turned off and deleted keeps
  running; `/v1/hosts`, `host_disabled`, and an unlisted alias still opening.
