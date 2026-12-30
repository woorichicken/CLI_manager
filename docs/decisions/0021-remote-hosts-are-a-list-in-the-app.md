---
description: When changing Settings › Remote hosts, where the New session dialog's Where gets its hosts, what turning a host off or deleting it does to sessions, how a host's port and user reach ssh, a host's Claude account (setup-token files, Follow aswap), this Mac's own sessions' Claude account (Settings › Agents, `/v1/claude-account`), the Control API's `/v1/hosts`, or the host Check
authority: Rationale for keeping remote hosts as the app's own list (not ~/.ssh/config), for turning off and deleting stopping only new sessions, and for a host's Claude account being a token file the host reads, chosen once per new session
status: active
owner: maintainer
last-reviewed: 2026-12-30
---

# 0021. Remote hosts are a list the app keeps; turning one off stops only new sessions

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
  `loggedIn: false`, `authMethod: none`). An answer that broke off keeps what came and says
  `incomplete`, in Settings and in the API (2026-12-26).
  - **Linux (T2054).** The same ssh asks for the distribution, available processors, total memory, free space
    on the home volume and git version. Check reads the OS name as text. It never sources the file or runs
    an installer. This Mac offers copyable commands only for confirmed missing tools. For git and tmux the
    package manager must match a known command. For Claude Code and Codex the commands come from their
    [Claude Code](https://code.claude.com/docs/en/setup) and [Codex](https://github.com/openai/codex#quickstart)
    installation instructions. Minimal images such as Alpine may need curl, bash or sudo before using the commands.
    The results stay out of storage and shared work. Each click uses one ssh connection and adds no background polling.
  - Check follows the person's ssh configuration. Batch mode suppresses interactive prompts. For exit 255,
    Check and the separate connection probe in [0018](0018-remote-sessions-over-ssh-and-tmux.md) recognize
    an unknown or changed host key, a failed key login, a name lookup failure and an unreachable host.
    A failed key login still allows an interactive password login. A name lookup failure can mean the Mac is offline.
    Check masks the last line of other errors. If time runs out before an answer starts, the elapsed limit is all
    we know. Reverting removes the Linux rows and advice without changing stored hosts or ssh configuration.
- **The API edits only what it added (amended 2026-12-05, the person: «there has to be an API for this»).** Until then the
  Control API and MCP only read the list and ran Check, so an agent that set up a machine could not register it — the
  person had to click through Settings. Now `POST /v1/hosts` (MCP `add_host`) adds an entry, `POST /v1/hosts/:host`
  (`update_host`) changes the fields it is given, and `DELETE /v1/hosts/:host` (`remove_host`) takes one off the list.
  - **Same store, same checks.** The API calls the `RemoteHostStore` Settings uses: `checkRemoteHostInput` refuses a
    target that starts with `-` or holds shell characters (`isValidRemoteHost`, the `-oProxyCommand` guard), a bad
    port, folder or account name, a taken name (409) and the 51st entry (409); every window hears `remote-hosts-changed`.
  - **Marked, like 0007's workspaces.** An entry the API adds is stored with `addedBy: 'api'` — set by the route, never
    read from the body. The mark stays when the person edits the entry in Settings, and Settings shows «Added by API»
    on the row. ~~The API edits and deletes only those; the person's entries answer `403 added_by_user` (0007's rule).~~
    **Amended 2026-12-11** (the person, setting up two Macs from the CLI: «this setting isn't needed»): the API edits and
    deletes every entry, whoever added it — the mark only says who added it. A host entry is a line in a list: deleting
    it ends no session and removes nothing from the host, and the person adds it back in seconds, so 0007's reason
    (an AI removing what the person made) does not carry the cost here that it does for workspaces.
  - **What it widens, and why that is acceptable.** `open_session` already reaches any raw ssh destination not in the
    list (the list is what the app offers, not an allow-list), so adding an entry gives an agent no machine it could not
    reach. What it adds is the entry's Claude account choice for sessions there — a name, never a token; the token file
    has to be on the host already.
- **Claude account (2026-12-03, the person: «automatic switching has to be connected»).** An entry chooses
  `claudeAccount`: none (unset — the host's own login), `{ mode: 'aswap' }` or `{ mode: 'fixed', name }`. Over ssh a
  Mac's keychain is locked, so Claude there logs in only through `CLAUDE_CODE_OAUTH_TOKEN` (Mac mini, measured).
  - **The token stays on the host** as `~/.config/climanager-tokens/token-<name>` (0600, from `claude setup-token`;
    the README says how). The app stores the name only. Names are `[A-Za-z0-9_-]{1,64}`, checked on save, when a
    stored session is read, and again before a name is put in a script — a name is the only thing of the account
    that reaches a shell line.
  - **Read inside the pane.** The tmux session's command starts with
    `if [ -r "$HOME"/…/token-<name> ]; then export CLAUDE_CODE_OAUTH_TOKEN="$(cat …)"; else printf <a line>; fi`.
    Not in the script before tmux: there the value would be in tmux's argv, and for a tmux server that starts then,
    in the server's environment every later session on our socket inherits. Not `tmux -e`/`set-environment` (argv
    again). `export`, not a `VAR=… cmd` prefix: a template like `glm-on && cldy`, and the shell left when the agent
    exits, keep it. The cost: that pane's shell holds the token for the session's life. Without tmux the same line
    runs before the command, and again on every reconnect. **Amended 2026-12-13** — a session in the host's CLI Manager
    (0024, no tmux) runs the same lines in its pty before it `exec`s the login shell; every new shell there (a restart
    of the host, Enter after the shell ended) reads the file again by the stored name.
  - **Decided once, when the session is made** (the dialog's `add-session` and the API's `open_session` share one
    function): a fixed name as is; «Follow aswap» runs `aswap status --json` in this Mac's login shell (the phone's
    path and 10 s limit) and takes `active.alias` — nothing else of the answer is read or kept. The session stores
    `remote.claudeAccount = { via, name }`; a relaunch, a reconnect and an app restart read that, never aswap again.
    tmux's `new-session -A` runs no command when the session is there, so a reattach keeps the account it started
    with. **Switching accounts in agent-swap changes new sessions only**; an open one keeps its account until it
    ends. Editing the entry changes nothing that is open (as for the rest of the entry).
  - **Never blocks a session.** No aswap on this Mac (exit 127), no answer, or no named active account: the session
    opens without one and keeps the reason (`note`) — the API's `note`, and a line in the pane. A name with no file on
    the host is known only there: the pane says so and the agent starts logged out.
  - **Check** also lists the host's `token-*` by name with whether each logs in (`claude auth status` run with it,
    `loggedIn` only — at most 12; three took under a second on the Mac mini). The Control API shows an entry's
    choice and a session's `{ via, name, note }` — a name is not a secret; no value exists in the app to show.
  - Attaching to a tmux session that already runs (0018 ④) runs nothing of ours, so it takes no account.
- **This Mac's own sessions (amended 2026-12-15, the person: «go ahead with what can be done»).** A Mac whose keychain has
  no Claude login (the Mac mini — measured 12-14) ran its own sessions logged out: the token reached only sessions another
  Mac opened there. Settings › Agents «Claude account on this Mac» chooses none (unset — the keychain, as before) or one
  name, stored as `localClaudeAccount: { mode: 'fixed', name }`; the Control API reads and sets it (`/v1/claude-account`,
  MCP `claude_account_on_this_mac`). Same file (`~/.config/climanager-tokens/token-<name>` on this Mac), same name rule,
  same lines: a new local pty — in the app or in the terminal daemon (0023) — runs `/bin/sh -c '<the lines>; exec <the shell>
  --login'`, so the pid is the login shell it would have been and the value is read in the pty, never by the app. The
  wrapper turns off an inherited `xtrace` first (the `export` would print the value) and unsets a variable the app itself
  inherited, so a missing file is a line in the terminal and no variable — never another account's. Unlike a remote session it is **not stored on the session**: the current
  name is read when a shell starts, so a session's shell started again (an app restart without the daemon, Enter after the
  shell ended) takes the current one — a Mac with an empty keychain wants that. A running pty, and one the daemon hands back
  (`existed: true`), keep what they started with. Remote sessions keep their entry's account (their local pty only runs
  the ssh launcher); sessions another Mac runs here are never spawned by this app. No aswap here yet (backlog).

- **An entry is also the door to that Mac's Control API (2026-12-17, [0005](0005-ai-control-api-local-http.md)'s
  amendment).** `ANY /v1/hosts/:host/api/<path>` (MCP `host_api`) reaches CLI Manager's API on an entry that is on, over
  ssh; off or not listed is refused. Turning the entry off closes that door too.

The **Send this project's code** switch applies to one new ssh session. It overrides the entry's
default folder for that session alone. Check, saved hosts and daemon sessions are unchanged.
[Decision 0018](0018-remote-sessions-over-ssh-and-tmux.md) describes the snapshot and retention rules.

## Consequences

- A port or user no longer needs an ssh config edit. Keys, `ProxyJump` and the like still do.
- The list can disagree with ssh config (an alias renamed there). Check shows it; nothing syncs.
- A host turned off still runs its sessions — turning it off is «don't offer it», not «disconnect».
- The phone makes no sessions (0009), so it needs no list and chooses no account; its host tag reads the destination's host name.
- A token on the host is as safe as that user's home there: anyone who can read `~/.config/climanager-tokens` or the
  pane's environment as that user has it. Rotating one is replacing the file; sessions started after it use the new one.

## Reversal

Reverting removes the Settings tab and `/v1/hosts`; the dialog would read ssh config again. Left behind: the
`remoteHosts` key (ignored), and sessions whose `remote.host` is an `ssh://…:port` URI — an older app's
`isValidRemoteHost` refuses it, so those sessions cannot start their launcher until deleted or the feature returns.
An older app drops a stored `remote.claudeAccount` when it reads the session: tmux sessions already running keep their
token, a host restart or a new launch starts without one. The token files on hosts stay where the person put them.

## A chat message can open a session on a host (2026-12-23, report 63b0b7c9)

`&Mini fix the login test` in a chat's message box starts a session on the host named Mini with the rest as its first
message. Nothing goes to the chat it was written in.

- Only a message that **opens** with the symbol and the name of a host that is on. Names may hold spaces; the longest
  name that fits wins. Anything else is an ordinary message, and the box says so when a name looks meant.
- The box says what will open before it is sent: agent, host, folder, account. «Send here instead» sends it as written.
- Folder and account are the entry's. The entry gets one more field, `agent` (unset: the person's main agent), in
  Settings, `/v1/hosts` and MCP. It is read by this only; the New session dialog still asks.
- It is the person's own act: no AI mark, no «From …» label. The new session is drawn under the chat's session
  (decision 0020) but is not that session's to close (`openedBy` stays empty).
- Not opened: the words come back to the box. Opened, but the agent there asked something first: they wait in the new
  session's box. Typed but not seen to go in: they are not offered again, so nothing is said twice.
- A plugin may open its own menu with the same symbol (decision 0016). Both then share one menu, «Macs» first. Settings ›
  Chat «Send to a Mac» changes the symbol — one of those a plugin may take, free in every agent — or turns it off.
- Not on the phone: it opens no sessions (decision 0009).

## Verification

- `tests/terminal/t980-decided3-unit.spec.ts` · `t983-send-to-mac.spec.ts` — reading the message, the menu, the host's
  agent, what is kept when a message does not go in; in the app with a fake host: menu, preview, sent, unknown and
  turned-off names, «Send here instead», a host that asks first, and the setting.

- `tests/terminal/t276-remote-hosts-unit.spec.ts` — target parsing (forms, each part's guard, ports), the store
  (add, rename, unique names, off, delete, 50), lookups, the Check script against a fake host (versions, login,
  nothing but `loggedIn`/`authMethod` leaving the host, ssh failure line), and a port reaching the launcher, the kill
  and the tmux list.
- `tests/terminal/t277-remote-hosts.spec.ts` — Settings: import, add, edit, Check, turn off, delete; the dialog's
  Where lists enabled entries and prefills the folder; a session from an entry that is turned off and deleted keeps
  running; `/v1/hosts`, `host_disabled`, and an unlisted alias still opening.
- `tests/terminal/t330-remote-hosts-api-unit.spec.ts` — the API's add, edit and delete through the store: the
  target guards (an ssh option, shell characters, ports), 400/409 codes, the `addedBy` mark set by the route and kept
  through a Settings edit, the person's entry edited and deleted too (2026-12-11), `host_disabled` for an API entry turned off, MCP
  `add_host` · `update_host` · `remove_host`.
- `tests/terminal/t331-remote-hosts-api.spec.ts` — in the app with Settings › Remote hosts open: an add over REST
  appears with «Added by API», an edit and a delete follow without reopening, the person's seeded entry answers 403 and
  stays, and a `-oProxyCommand` target never reaches config.json.
- `tests/terminal/t278-remote-claude-account-unit.spec.ts` — the account choice and its checks, `aswap status` read
  for the alias only, the choice decided once; on a fake host the token reaches the pane (a compound command and the
  shell after it) and is in no launcher, argv or log; a missing file or aswap starts without one; Check's token list.
  `REAL_REMOTE_HOST=<alias>`: each token logs in when read on the host, plain and in a real tmux whose server
  environment keeps none (Mac mini, 2026-12-03: three tokens).
- `tests/terminal/t471-daemon-claude-account-unit.spec.ts` · `t472-daemon-claude-account.spec.ts` — a daemon session
  (0024): the token hashes the same in the daemon shell as in a tmux session, the pane lines and an unset variable
  when there is none, and the value in no pipe byte, daemon.log, argv, config.json, API answer or screen.
- `tests/terminal/t279-remote-claude-account.spec.ts` — Settings (Follow aswap, one account, a bad name), Check's
  tokens, a new session following aswap and the open one keeping its token after a switch, aswap missing and a
  missing file, a forged account from the renderer ignored, a session made while agent-swap is asked not saved over, and no token value in config.json, the launchers,
  argv, the API or the screen.
