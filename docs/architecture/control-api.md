---
description: When calling, extending, or debugging the AI Control API (REST under /v1, MCP at /mcp) that lets an AI open and drive sessions
authority: Endpoint, tool, and state contract of the AI Control API
status: active
owner: maintainer
last-reviewed: 2027-01-01
---

# AI Control API

Lets an AI open sessions in CLI Manager, type into them, wait for them, and read the screen — in
terminals the user watches. Why it is shaped this way:
[`../decisions/0005-ai-control-api-local-http.md`](../decisions/0005-ai-control-api-local-http.md).

Code: `src/main/ControlApiServer.ts` (HTTP, auth, routes) · `ControlApiService.ts` (behaviour) ·
`controlApiMcp.ts` (MCP tools) · `TerminalMirror.ts` (screen) · tests `tests/terminal/t15-control-api.spec.ts`
(sessions) and `t21-control-api-workspaces.spec.ts` (workspace registration).

## Turning it on

Settings > Agents > **AI Control API**. On by default (decision 0005, 2026-12-15); a saved off stays off. Default port 47821. The panel shows the verified state
(listening, or why not), the token, and a copy-ready command:

```bash
claude mcp add --scope user --transport http cli-manager http://127.0.0.1:47821/mcp \
  --header "Authorization: Bearer <token>"
```

Scripts can read `~/.climanager/control-api.json` (`url`, `mcpUrl`, `token`, `pid`; mode 600;
deleted on quit). `CLIMANAGER_HOME` moves it — tests always set it, and the server refuses to start
in test mode without it.

## Access rule

While the API is switched on it reaches **every session in the app**, including the ones the user
opened. Rationale: [`../decisions/0006-control-api-reaches-every-session.md`](../decisions/0006-control-api-reaches-every-session.md).

| Can | Cannot |
|---|---|
| List workspaces, templates and sessions | Anything while the API is switched off |
| Open sessions (and register a new folder as a workspace) | Type text while the screen shows a question (unless `force: true`) |
| Read, type into, wait on, focus, release and close any session | Keep waiting after the session is released (`409 disconnected`) |
| Unregister a workspace **it registered**, once it has no sessions | Unregister, move or re-flag a workspace the user added (`403 not_ai_registered`) |

`aiControl: { client, since }` in the store is a **mark, not a permission**. It is set when the API
opens a session and the first time it reads, types into, waits on or focuses one; looking a session
up does not set it. The mark persists across restarts and machine sleep; the sidebar draws marked
sessions in green with a bot icon, and the header shows "AI connected". `release` clears it — the
next call from the API sets it again. The sidebar has no "Disconnect AI" item since 2026-11-28 (0006).

Every terminal is mirrored from the moment its pty starts — whether or not the API is on, since the
mirror is also the terminal's history ([0008](../decisions/0008-terminal-history-lives-in-main.md)) —
so reconnecting to a session returns its real screen. After an app restart the mirror starts with
the history saved before the restart, followed by a "Restored from previous session" line.
`screenPartial` is true when output is missing from the mirror: it was received and is not on the mirror (it stopped
following the terminal), or the terminal host has not sent the screen again yet. What is read then is older than the
terminal, and nothing is typed by it ([below](#a-screen-that-is-behind)). A `wait` does not take it for a rest: it goes on until the
screen is followed again or the time is up.

## Caller sessions (`X-Caller-Session`)

An agent that runs **inside** a CLI Manager terminal says which session it is with a header. Until
[decision 0020](../decisions/0020-reaching-a-session-is-not-a-relation.md) the sidebar drew a session that
opened others in rose with a crown («master»); it no longer does — a lead is shown by its role
([0015](../decisions/0015-session-role-and-tags.md)). The `orchestrator` field that counted such a session's
opened ones was removed on 2026-12-25; count with `openedBy` or Related's `opened` pairs.

| Piece | Contract |
|---|---|
| `CLIMANAGER_SESSION_ID` | Every pty is started with its own session id in this variable (same id when the terminal is recreated). |
| `X-Caller-Session` | Optional request header, REST and MCP alike. The caller copies its `CLIMANAGER_SESSION_ID` into it. Must match `^[A-Za-z0-9_-]{1,64}$`; anything else, or an id that names no session, is **ignored, not rejected**. |
| Related sessions | Opening a session with the header relates the two (`opened`). Nothing else the header rides on does — input, connecting a conversation, a fork's caller, read, wait, focus (decision 0020). To lead a session you did not open, use the [relation API](#related-sessions). |
| `createdAt` | When this Mac created the session record (UTC ISO string), or `null` for older records. |
| `terminalStarted` | Whether this Mac has ever started or attached to the session’s terminal, including before an exit or restart. `null` for older records with no observed start. This grants no permission to close it. |
| `openedBy` | On every session object: the session that opened it with the header, `null` otherwise. **Memory only** — an app restart clears it, and so does switching the API off (count with Related's `opened` pairs, which persist). |

**The header is self-reported, so it is a hint, never a permission.** Anyone with the token can claim any
session id. Access is still decided only by the API being on
([decision 0006](../decisions/0006-control-api-reaches-every-session.md)). The calling session itself is
not given the green AI mark.

### Session folders

`:folder` (and `folder`/`sessionFolder` in bodies) is an id first, then a name (case-insensitive); a name two
folders share is `409 ambiguous_folder` — the window lets the user make such a pair. `POST /v1/sessions`
takes `sessionFolder` (id or name; a name no folder has creates it). Folder changes made here are announced
to the windows on the `session-folders` channel (the new list) and, for membership, as a normal session
`updated` event, so the sidebar follows without a reload. Window-made changes are not echoed. Expanded/
collapsed is view state and is not in the API. Access follows [Access rule](#access-rule): every folder and session.

### Related sessions

The **Related** list (the Map tab's «Around <session> · List», ⌘⇧L — decision 0017) lists the sessions that
belong with a session. **Reaching a session is not a relation** (decision 0020): reading, typing into,
waiting on, focusing a session or connecting its conversation relates nothing — they still set the AI mark.
Pairs come from:

| Source | Stored as |
|---|---|
| `POST /v1/sessions` with `X-Caller-Session` | `opened` (caller → new session) |
| A fork — the Chat's «Reply in thread» or `POST /v1/sessions/:id/fork` | `opened` (forked session → new session), with the reply's anchor |
| `DELETE /v1/sessions/:id?handTo=` | the closing session's shown pairs, copied to the heir |
| The person: drag in the sidebar, Map › Related Add / remove | `manual` (dropped on → dragged) / a removal marker |
| **The relation API** (below) | `manual` (`:id` → `child`) |

`connected` — the first input into a session — is no longer stored. Pairs stored before 0020 stay (and still
make the tree) until the person removes them.

| Method | Route | Body | Result |
|---|---|---|---|
| POST | `/v1/sessions/:id/relations` | `child`: the session to put under `:id` | `201 { added: true, sessionId, relations[] }` (the list as `GET …/relations` gives it) · `200 { added: false, … }` when the pair is already shown, either direction · `400 bad_request` (no `child`, or `child` = `:id`) · `404 not_found` (either session) · `409 would_loop` (`:id` already sits below `child`) · `409 removed_by_user` (the person removed this pair by hand — only they can add it back) |
| DELETE | `/v1/sessions/:id/relations/:other` | | `{ removed, sessionId, relations[] }` — either direction; `removed: false` when no shown pair. Only a pair **the API made** (an API open's `opened`, an old `connected`, one the API added — `source: 'api'`) — decision 0007's rule: `409 added_by_user` for a pair the person dragged in, `409 reply_thread` for a reply thread (a fork's anchored pair, or one moved up when the session between closed — `fromReplyThread`). Leaves **no** marker, so the API can add it again. A pair the person removed keeps its marker. `404 not_found` for `:id` |

The added pair is `manual` with `source: 'api'` (so the API can later take it apart, and only it), like a drag otherwise: the newest hand-added parent of a session wins over the one
that opened it. No AI mark — an edit, not a touch. MCP: `add_session_relation` (`session_id`, `child_id`) ·
`remove_session_relation` (`session_id`, `other_id`).

**Relations are persisted** (`sessionRelations` in electron-store): two sessions belong together for as long
as both exist. Either session closing — through the API or the sidebar — deletes the record. `openedBy` stays
memory-only.

For MCP, set the header in the client config, e.g. Claude Code `.mcp.json`:
`"headers": { "X-Caller-Session": "${CLIMANAGER_SESSION_ID}" }`. With curl:
`-H "X-Caller-Session: $CLIMANAGER_SESSION_ID"`.

### Forking a conversation

`POST /v1/sessions/:id/fork` / MCP `fork_session` is the Chat view's **Fork** button for an AI: a new
session that continues the conversation, opened **in the background** (no focus) in the same
workspace and session folder, named `<name> · thread` (`· fork` before fb-1128), recorded as `opened` from the forked session in
Related. Use it when the user **explicitly** asks to split a conversation — the MCP instructions and
the `climanager-session` skill (`clim fork`) say so; an agent does not split on its own.

- `whole` (default): the agent's own fork — Claude `<saved start command> --resume <id> --fork-session`,
  Codex `<saved start command> fork <id>`. The turns after the reply come along too.
- `excerpt`: the plain start command; the first message is the last ≤6 turns up to the reply (the
  person's words and the final answer text, capped and masked with `maskSecrets`), then `message`.
- `message` is typed once the agent is up (the same path as `POST /v1/sessions` `prompt`), never on
  the command line. `messageSent: false` with a `note` when it could not go in. A first message the app
  types itself is checked right before that: when only a shell is in front then — the agent ended, or never started —
  nothing is typed there, and the answer is that one (T2251).
- A thread is a **work session** (fb-1204 a71d6af7): the new session has role `work` (decision 0015 — set
  once, a role changed later stays; `GET /v1/sessions?role=work` lists threads too), and its first message
  (`message`, the excerpt, the quote) has one sentence in front, on the same line — `[Thread] You are a work session for this one
  reply: …` (`src/main/threadBrief.ts`). A bare `whole` fork sends none; then the first message the Chat
  sends in the thread gets it (the panel, the session's Chat, the phone), once. Not in front of a `/`
  command or a `!` line. Words an API `input` put in the thread count as its first message (no brief after them). The Chat shows the person's words with a small «Sent with the work-session note».
- Reading the forked session marks it like any read; the **new session is marked AI-driven** (an AI
  opened it). The caller is not related to anything (decision 0020) — the relation is the forked session's.
- `turnIndex` counts all the conversation's turns from 0; it must be an agent reply (`409 turn_changed`).

## Remote hosts

Decision [0021](../decisions/0021-remote-hosts-are-a-list-in-the-app.md). Settings › Remote hosts is the app's list of
hosts for remote sessions (0018). Settings, REST and MCP use the same host list and run the same Check.

- On Linux, `POST /v1/hosts/:host/check` and MCP `check_host` include `check.system` with `os: "Linux"`,
  `name` (distribution or Linux), available logical `cores`, `memoryBytes` and `freeDiskBytes` on the home volume.
  Unavailable measurements are omitted. `check.git` is a version line, null if missing and absent if unknown.
  Optional `check.installCommands` maps missing tools (`git`, `tmux`, `claude`, `codex`) to suggested commands.
  The app only copies them on request.
- For recognized ssh failures, Check returns `check.reason` and advice in `check.error`. The codes are
  `unknown-host-key`, `changed-host-key`, `permission-denied`, `unknown-host` and `unreachable`. A timeout
  before Check receives an answer gives an error without assigning a cause.
- While an ssh session is `failing`, REST and MCP (including `list_sessions`) can include `remote.reason` and
  `remote.error` from a separate noninteractive connection attempt. The result is optional and may arrive
  after the first response. Sessions on the same destination share one probe. While any is still `failing`,
  the next probe starts 30 seconds after the last answer, even if it gave no reason. The previous reason stays
  during that check. A successful probe, unknown error or timeout clears it. A session in `waiting` after a
  drop gets no probe. The launcher keeps retrying automatically. Poll the session for `remote.connection`.
  A successful connection clears the advice. Reverting the change removes the optional diagnostics and Linux
  fields without affecting the retry schedule or stored sessions.

- `host` on `POST /v1/sessions` (MCP `open_session` `host`) is looked up in the list — id, then name (case ignored), then
  target or destination. An entry that is on gives its ssh destination, and its folder when `remoteCwd` is not given; the
  session's `remote.hostId` names the entry. An entry that is **off** is refused with `409 host_disabled` — also when its
  raw destination is passed. An entry that is on but whose target no longer reads as an ssh destination (a
  hand-edited `config.json`) is refused with `400 bad_remote`. A value in no entry is used as a raw ssh destination, as before (`clim open --host macmini`):
  the list is what the app offers, not an allow-list.
- `POST /v1/sessions` with `host` and `sendCode: true` (MCP `open_session` with `send_code: true`) sends
  the current commit of the Git root given by `workspaceId` or `path`. The host needs Python 3 and tmux.
  Omit `remoteCwd` (`remote_cwd`). Local and daemon sessions refuse the option with `400 bad_remote`.
  Uploads time out after 60 seconds without progress sending or unpacking the files.
  If the caller disconnects during upload, the app cancels the transfer and creates no session.
  A failed upload returns `400 send_code_failed` and starts no command. A partial folder can remain.
  Check the session list before retrying if the response was lost after upload.
  The session's `remote` includes `commit`, `cwd` and `excluded` (every omitted name, including protected
  files, submodules and links outside the project). The 128 MiB total limit applies before compression.
  For a command, `logPath` points to the recorded pane output. If recording stops early, the log can be
  incomplete even when `exitCode` is zero. `exitCode` appears once known
  in `GET /v1/sessions/:id` and MCP `list_sessions`. Zero means success. The folder and log stay there
  after close. Read the [snapshot limits](../decisions/0018-remote-sessions-over-ssh-and-tmux.md)
  before sending. The copy carries Git LFS pointers and internal relative links. Git history and
  uncommitted edits stay behind. Contents and commands are not scanned. Output stays unchanged in
  the host's private log (0600).
- A target with a port (`user@host:2222`) is stored and passed as ssh's URI form, `ssh://user@host:2222`; sessions report
  that as `remote.host`.
- Turning an entry off or deleting it does nothing to sessions already open on it.
- **Claude account.** `GET /v1/hosts` gives each entry's `claudeAccount`: `{ mode: 'none' }`, `{ mode: 'aswap' }` or
  `{ mode: 'fixed', name }`. Opening a session on an entry decides its account once (Follow aswap asks agent-swap on this
  Mac which account is active); the session's `remote.claudeAccount` is `{ via, name, note }` — `name` null and `note`
  (`aswap_missing` · `aswap_failed` · `no_active_alias`) when none could be chosen, which also adds a sentence to the
  response's `note`. The session opens either way. A raw destination in no entry has `claudeAccount: null`. The token is a
  file on the host; no value passes through the API. Sessions in the host's CLI Manager (`runsIn: cli-manager`, 0024)
  carry it too (2026-12-13). `remote.connection` is how the session's connection stands (see Session state). Check's answer lists `claudeTokens: [{ name, loggedIn }]`.

### Another Mac's API (`/v1/hosts/:host/api/…`)

Decision [0005](../decisions/0005-ai-control-api-local-http.md)'s amendment of 2026-12-17. `ANY /v1/hosts/:host/api/<path>`
passes one call on to the Control API of CLI Manager on that host — `GET /v1/hosts/Mac%20mini/api/v1/crons` is the Mac mini's
`GET /v1/crons`. MCP: `host_api` (`host`, `method`, `path`, `body`). `src/main/RemoteControlApi.ts`.

- `:host` is looked up like the other `/v1/hosts/:host` routes (id, name, target). Only an entry that is on: `404
  unknown_host` (also a raw destination in no entry), `409 host_disabled`, `409 bad_remote` (a target that no longer reads
  as an ssh destination). `<path>` is one of the host's REST routes, `/v1/…`, normalized; `/mcp` and `/v1/hosts/…/api`
  (either would pass the call on again) and anything else is `400 bad_path`. Methods GET, POST, PATCH, PUT, DELETE
  (`400 bad_method`). A call that itself arrived passed on (`X-Climanager-Forwarded`) is `403 forwarded_call`, here and
  in MCP `host_api`. None of these run ssh.
- The caller authenticates with **this** Mac's token. The answer is the host's status and body as it gave them — its own
  errors (`404 cron_not_found`, …) included — and its headers less: hop-by-hop ones and those its `Connection` names,
  `Content-Length` (written again), and `Location`, `Content-Location`, `Refresh`, `Set-Cookie`. A header the host sent
  twice comes back once, its values joined with `, `.
- A **3xx** from the host is not passed on: `502 remote_redirect`, with `remoteStatus` (the host's number) in the error —
  decided on the status line, the connection dropped without reading the body (one that never ends or is past the cap). A
  client that follows redirects re-sends this Mac's token, method and body to the new place — for a relative `Location`,
  this Mac's own API (`/v1/settings`) or a second hop (`/v1/hosts/…/api`).
- MCP `host_api` returns `{ status, body }` (the body parsed when it is JSON). An error answer from the host is a tool
  error `<its error.code>: <host> answered <status>: <its message>`, or `remote_error` when the body has no `error.code`.
- How: the host's discovery file is read over ssh once (BatchMode, 10 s connect, `ControlMaster=auto` on the
  `/tmp/climanager-ssh-<uid>` ControlPath, persisting 120 s), then each call is `ssh -W 127.0.0.1:<its port>` with
  `ControlMaster=no` (reusing that connection). The request carries `Host: 127.0.0.1:<its port>`, its token, no `Origin`,
  `X-Client-Name: <your client>@<this Mac>` (the client part is cut first), `X-Climanager-Forwarded: 1`,
  `Connection: close`; `X-Caller-Session` is not passed on. A caller that disconnects while the token is read sends
  nothing (the read's ssh ends). One that disconnects after the call went out gets nothing back: this Mac ends ssh and
  drops the answer, but the host may already have done what it received (its server sees the connection close, so a
  `wait` there stops). A timeout or disconnect ends ssh's process group (SIGTERM, then SIGKILL after 2 s).
- The host's port and token stay in main's memory, per destination, while its entry is on. Turning the entry off,
  removing it or changing where it points (target, port) and switching this Mac's API off forget them at once; an edit
  that keeps the destination (name, folder, account) keeps the token. Any change to the list (`remote-hosts-changed`)
  means a token read still under way is not kept. A `401` from the host reads the file again and retries once (`502 remote_token_rejected` if the fresh
  token is refused too); a refused port does the same (the host app restarted elsewhere).
- This side's own errors: `409 remote_api_off` (no discovery file there, or nothing listening — the app is not running or
  its API is off), `502 ssh_failed` (ssh's last line, masked), `502 remote_bad_discovery`, `502 remote_too_large`
  (answer over 16 MB), `504 remote_timeout` (30 s for the whole call, the token read included — a `wait` longer than
  that is cut here), `503 unavailable` (a build without it). The request body limit is the server's 1 MB.
- When no usable answer came back but the host may have done what a POST, PATCH, PUT or DELETE asked, the error also has
  `mayHaveReached: true` and its message ends with «The request may have reached it — look before sending it again.» (MCP:
  the message only). Without the field, an error of this side's own means that nothing was carried out there; an error the
  host answered itself comes as it gave it, and its own words say what is known. A GET never has the field. A `wait` cut at
  30 s has it too, and can be sent again as it is.

## Browser

The Browser tab (decision [0026](../decisions/0026-browser-tab-in-its-own-partition.md)) holds real web pages in their own
partition. Any session uses ordinary tabs, one at a time, through the REST verbs below or — as Orca does — the tab's own CDP endpoint
with agent-browser or Playwright. Code: `src/main/browser/` (`cdp/` is the proxy) · `ControlApiService.*Browser*` · renderer
`components/Browser/`. Tests: `t484-browser-tab.spec.ts`, `t485-browser-login-import.spec.ts`, `t487-browser-cdp.spec.ts`.

```sh
EP=$(curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "X-Caller-Session: $CLIMANAGER_SESSION_ID" \
  "$URL/v1/browser/tabs/$TAB/cdp" | jq -r .endpoint)
AGENT_BROWSER_CDP=$EP agent-browser --session "$CLIMANAGER_SESSION_ID" snapshot -i
AGENT_BROWSER_CDP=$EP agent-browser --session "$CLIMANAGER_SESSION_ID" click @e3
curl -s -X DELETE -H "Authorization: Bearer $TOKEN" -H "X-Caller-Session: $CLIMANAGER_SESSION_ID" "$URL/v1/browser/tabs/$TAB/claim"
```

| Rule | |
|---|---|
| Private tabs | The person can open a private tab in Extensions. REST and MCP omit these tabs from lists, active IDs and limits. Requests for a private ID get the same `404 tab_not_found` as an absent tab. Agents only open ordinary tabs. When a private tab is selected or still visible, even `activate: true` opens in the background. |
| Who drives | Anyone, one at a time. Opening, reading, acting on or asking CDP for a tab holds it for the caller (`X-Caller-Session`, else the client name); another caller gets `409 tab_in_use` naming the holder. The hold ends on `DELETE …/claim`, after 60 s with no command and no CDP client, when the holder's session closes, or when the person clicks the tab's badge. `inUse` and `yours` on every tab say it. A call that waited for the page and lost the hold meanwhile gets `409 tab_in_use` and does nothing. The holder is named by an unauthenticated header: the hold coordinates agents, it does not wall them off |
| CDP | `POST …/cdp` → `{ endpoint: ws://127.0.0.1:<port>/<token>, httpEndpoint }` (also `/json/version`, `/json/list`). One client; a new hold gets a new token and drops the old client. Origin or a foreign Host → 403, wrong token → 404. Refused inside: `Page.navigate` to a non-http(s) address, new targets or browser contexts, download behaviour, `Browser.close`, every cookie read or wipe (`Network.getCookies` · `getAllCookies` · `clearBrowserCookies` · `deleteCookies`, `Storage.getCookies` · `clearCookies`), `Target.sendMessageToTarget` |
| Addresses | http(s) only (`localhost:3000` → `http://`, a bare host → `https://`); others `400 bad_url`. A page's own navigation to `file:`, `javascript:` or a custom scheme is stopped |
| Refs | `snapshot` numbers the interactive elements (`@e1` …, 300 at most, text 4000 chars, no password values); refs are valid until the next snapshot or navigation (`409 stale_ref`) |
| Limits | 20 ordinary tabs (`409 too_many_tabs`). A tab is a page drawn by the app's Browser tab (opened in the background): reading or driving waits up to 15 s for it to attach |
| A closed session | Its tabs stay open and belong to nobody |

| Method | Path | Body | Answer |
|---|---|---|---|
| GET | `/v1/browser/tabs` | — | `{ tabs: Tab[], activeId }` |
| POST | `/v1/browser/tabs` | `url`, `tags?`, `name?`, `activate?` | `201 Tab` (belongs to the caller's session) |
| GET | `/v1/browser/tabs/:tab/snapshot` | — | `{ tab, url, title, elements: [{ ref, tag, name, role?, type?, value?, href?, disabled? }], text }` |
| GET | `/v1/browser/tabs/:tab/screenshot` | — | `{ tab, path, width, height }` — a PNG in `userData/browser-shots` (0600) |
| POST | `/v1/browser/tabs/:tab/cdp` | — | `{ tab, endpoint, httpEndpoint }` — holds the tab |
| DELETE | `/v1/browser/tabs/:tab/claim` | — | `Tab` — lets go (only the holder; `409 tab_in_use` for others) |
| POST | `/v1/browser/tabs/:tab/navigate` | `url` | `Tab` once the page loaded, or as it stands after 10 s; a download or an empty answer (204) leaves the page as it was; `409 page_not_loaded` when it did not open, whoever holds the tab by then; otherwise `409 tab_in_use` when you no longer hold it |
| POST | `/v1/browser/tabs/:tab/click` | `ref` | `Tab` |
| POST | `/v1/browser/tabs/:tab/fill` | `ref`, `text` | `Tab` — focuses the field, selects it, inserts the text |
| POST | `/v1/browser/tabs/:tab/press` | `key` (`Enter` `Tab` `Escape` `Backspace` `Delete` arrows `Home` `End` `PageUp` `PageDown` `Space`) | `Tab` |
| POST | `/v1/browser/tabs/:tab/tags` | `tags` | `Tab` — holds the tab |
| POST | `/v1/browser/tabs/:tab/name` | `name` (string; `""` clears it) | `Tab` — holds the tab; the person's tab row shows the name |
| DELETE | `/v1/browser/tabs/:tab` | — | the closed `Tab` |

`Tab` = `{ id, url, title, loading, openedBy, openedByLabel, sessionId, sessionName, tags, name, active, inUse: { by, sessionId, since, cdp } | null, yours }`.
MCP: `browser_tabs`, `browser_open`, `browser_snapshot`, `browser_click`, `browser_fill`, `browser_press`, `browser_navigate`,
`browser_screenshot`, `browser_cdp`, `browser_rename`, `browser_release`, `browser_close` (`browser_open` takes `name`). The person's Pick does not go through the API: it puts its text in a session's input box and sends nothing.

## Claude account on this Mac

Decision [0021](../decisions/0021-remote-hosts-are-a-list-in-the-app.md) (amended 2026-12-15). Settings › Agents «Claude
account on this Mac» — for a Mac whose keychain has no Claude login (one used over ssh, like a Mac mini): each new local
terminal's shell reads `~/.config/climanager-tokens/token-<name>` and exports `CLAUDE_CODE_OAUTH_TOKEN` before it becomes
the login shell. The app stores the name only (`localClaudeAccount` in `config.json`).

- `GET /v1/claude-account` → `{ mode: 'none' }` or `{ mode: 'fixed', name, tokenFile, tokenFileFound }` — `tokenFileFound`
  is whether the file is readable; nothing is read from it.
- `POST /v1/claude-account` with `{ mode: 'none' }` or `{ mode: 'fixed', name }` sets it and answers the same shape; an open
  Settings page follows. A name is `[A-Za-z0-9_-]{1,64}` (a host entry's rule); anything else is `400 bad_account` and
  nothing is written. A name with no file is accepted: those sessions start without an account and print one line.
- It applies to every pty started after the change — a new session, a loop terminal, a session's shell started again
  (an app restart without the terminal daemon, Enter after the shell ended). A pty that keeps running, and one the daemon
  hands back (`existed: true`), keep what they started with. Remote sessions use their host entry's account.
- MCP `claude_account_on_this_mac` (`account`: `none` or a name; none to read).

## Settings

Rule (person, 2026-12-16): what a person can change in Settings, the API can read and change too — a PR that adds a
setting adds its row in the same change. One table, `src/main/settingsApi.ts` (`SETTING_RULES`), holds every top-level
key of `UserSettings` with `open`, `locked` or `read-only` and, when closed, the reason; its type makes a new key a type
error until it has a row, and T488 counts the rows against the interface.

- `GET /v1/settings` → `{ settings, keys, elsewhere }`: `settings` has every key's saved value (null: the app's default
  applies); `keys[key]` is `{ access, reason?, lockedFields? }`; `elsewhere` points at settings with routes of their own
  (`/v1/hosts`, `/v1/sessions-from-other-macs`, `/v1/claude-account`, `/v1/webhooks`) and carries their values from the same functions.
  `UserSettings` holds no secret — the API token is not in it.
- `PATCH /v1/settings` (or `POST`) with the keys to change. All or nothing: an unknown key (`400 unknown_setting`), a key
  with its own route (`400 other_route`, with `path`), a locked or read-only key (`403 setting_locked`, with `key` and
  `reason`) or a bad value (`400 bad_setting`, with `key`) refuses the whole patch and nothing is written. An object
  setting is merged one level deep (`{ "portFilter": { "enabled": false } }` keeps the range); `null` removes an optional
  key so its default applies again, and on a field of an object setting brings that field's default back. `null` on
  `controlApi` is refused (its defaults would switch the API back on). Answers the `GET` shape plus `changed` (keys whose saved value changed).
- Saved and applied by the same step as Settings › Save (`commitSettings` in `main/index.ts`: status poller, «Keep
  Sessions Across Restarts» — the next new pty goes to the terminal daemon —, single-instance lock); loop detection goes
  through `LoopManager.setConfig`. Main then sends `settings-changed` `{ changed, settings }`: the main window and an open
  Settings window take in those keys (`withChangedSettings`), so their next whole save keeps them; the open Settings
  window merges an object setting field by field against its value before the change (`previous`, defaults filled in),
  so an unsaved edit to another field stays.
  Left: an API change that lands between the dialog's two saves of one Save (milliseconds) can still be undone by it. Saves made in a window
  are not echoed back.
- Locked: `agentHooks` and `hooks` (edit the person's agent config files — decision 0002; kept for later), `phone`
  (a server that listens beyond this Mac — 0009), `controlApi.enabled` and `controlApi.port` (the API would switch or
  move itself; `aiFolderName` is open), and every field of `chat` except quick replies, message visibility and text rules (`lockedFields` lists them;
  the dictation log's two switches are the person's — 0012). `keyboard` is open. Both have routes of their own, below.
  `newSessionView` (`"chat"` · `"terminal"`, Settings › Chat «Open new sessions in»; null: Chat) is open, and
  `showProgressReports` (Settings › Chat «Show progress reports»; null: off) too. `showDocumentsInChat` (Settings › Chat
  «Show documents in the chat») is locked: it runs pages an answer names without a click (0013).
  The sidebar's sections (2026-12-18, decision 0027): `showPlayground` (null: **off**), `showBots` (null: on),
  `showAsleepBots` (null: off — a bot that is asleep has a row only while something waits or goes on there) and
  `hiddenBots` (bots taken off the Bots section with Remove from Sidebar — a bot name, or `<host id>/<name>` for a bot
  on another Mac (2026-12-22, `isHiddenBotEntry`), at most 64, a bad one `400 bad_setting`) are open. With `showBots` off a bot's home is drawn nowhere in the Folders view (like the
  Playground off), not as an ordinary workspace. `hiddenHeaderButtons` drops the retired `bots` id instead of refusing a list read back
  with it.
  Read-only: `github` (filled from git config by «Check Git Config»), `theme` (only Dark exists), `fontFamily`,
  `notifications`, `portActionLogs`, `hasCompletedOnboarding`. The live list is `GET /v1/settings` `keys`.
- MCP `get_settings` and `update_settings` (`settings`: the keys to change).

### Chat message visibility and text rules

The setting controls how this Mac and its phones display the conversation. Messages still reach the
agent, and the original text remains in the transcript. A hidden group can be opened in place.
Questions, approvals and the working indicator stay visible. The API and connected phones can read
the words saved in a rule. Use a short non-sensitive phrase.

- `GET /v1/chat-visibility` gives the six effective values under `messageVisibility`.
  `GET /v1/chat-visibility/notice` gives one, e.g. `{"kind":"notice","action":"dim"}`.
  `PATCH /v1/chat-visibility/notice` with `{"action":"hide"}` changes that one.
  Actions are `show`, `dim`, `hide`. MCP uses `get_chat_visibility(kind?)` and `set_chat_visibility(kind, action)`.
- `notice`, `autocron`, `finished` and `other` (remaining Control API inputs) inherit the old
  `chat.otherSessionMessages`, default `dim`. `hook` and `taskResult` (subagent results) default to `show`.
  Changing one saves all six current values. Older apps read `otherSessionMessages` as `hide` when
  `other` is hidden and `dim` otherwise. They cannot distinguish the six kinds.
- `POST /v1/chat-visibility/preview` with `{"text":"[Build] ready","kind":"notice"}` returns
  `{action, rule?, kind?}` for that text, without sending it or saving anything. Supply the kind
  if known. With no kind or matching rule, the action is `show`. MCP uses `preview_chat_visibility(text, kind?)`.
- `GET /v1/hide-rules` gives `{rules}` in order. `GET /v1/hide-rules/:id` gives `{rule}`.
  Every row has `id`, `name`, `text`, `match`, `action`, `enabled`, zero-based `index` and `rev`.
  The longest matching text among enabled rules wins, ties go to the earlier row. Its action
  takes precedence over the kind. The input and its reply share that action.
- `POST /v1/hide-rules` with `{"id":"build","name":"Build reports","text":"[Build]"}` adds
  one at the end. Supply `index` to insert it elsewhere. `id` is optional and stays stable across edits.
  A repeat gives the same rule and `created: false`. A different rule with that id or the same
  match and text returns `409 hide_rule_changed`.
- `PATCH /v1/hide-rules/build?rev=<rev>` with `{"index":0,"enabled":false}` moves and disables it.
  PATCH also takes `rev` in the body. `DELETE /v1/hide-rules/build?rev=<rev>` removes it.
  Both require the revision just read. A change to the rule or its position gives
  `409 hide_rule_changed`. Read it again and check the change before retrying.
  A missing rule gives `404 hide_rule_not_found`.
- MCP uses `list_hide_rules`, `get_hide_rule(id)`, `add_hide_rule`, `update_hide_rule(id, rev, …)`,
  `remove_hide_rule(id, rev)`. The fields are the same as REST.
- Keep up to 100 rules. Use 1–80 ASCII letters, digits, underscores or hyphens for an id.
  A name is one trimmed line of up to 80 characters and the text is one nonblank line of up to 256.
  The text is literal and case-sensitive, spaces included. Match with `startsWith` (default) or `contains`.
  Choose `hide` (default) or `dim` as the action. New rules default to enabled.
- To copy settings, `PATCH /v1/settings` takes `chat.messageVisibility` (merges by kind) and
  `chat.hideRules` (replaces the whole array with full rows including ids, **omit** `index` and `rev`).
  Send `[]` to remove every rule. To preserve concurrent edits use the per-rule calls above.
  For another Mac use `/v1/hosts/<host>/api/v1/hide-rules` and the other paths in the same way
  or MCP `host_api`. Check that its app answers the list call first.

### Quick replies and keyboard shortcuts

Two shapes on purpose (2026-12-23). A route per item changes one reply or one action and leaves the rest, so two callers
who read the same list both keep their change; `PATCH /v1/settings` makes a Mac's list or map what was sent, for copying
one Mac to another and for swapping two actions' keys. Both save through the same step, so windows and phones follow.

- **Quick replies** (`GET /v1/quick-replies`) → `{ quickReplies: [{ id, text, color }], shownInChat, shownOnPhones, max, from }`.
  - `id` is made from the text: the same on every Mac, and new when the text changes — an edit aimed at a reply someone
    changed meanwhile is `404 quick_reply_not_found`, not a change to another one. `:reply` is the id or the text; through
    `/v1/hosts/:host/api/…` use the id, since a text with `/` cannot be a path there.
  - `shownInChat` is Settings › Chat «Quick replies» (`chat.showQuickReplies`). `shownOnPhones` is true once a list is
    saved on this Mac: the app's own four are not shown on a phone until then, and a phone can still switch them off.
  - At most 8 (`409 quick_replies_full`), one line of up to 2,000 characters, no repeats (`409 quick_reply_exists`), a
    colour of the seven or null. A reply keeps its colour when its text or place changes.
- **Keyboard shortcuts** (`GET /v1/keyboard-shortcuts`) → every action of Settings › Keyboard with `label`, `description`,
  `group`, `binding` (the keys in effect, null: none), `default`, `changed`, plus the two scroll switches.
  - `PATCH …/:action` with `{ modifiers, code }`: at least one of `mod` (⌘ on a Mac) · `shift` · `alt`, and one character
    or a named key (`ArrowLeft`, `PageUp`, `F5`, …). `key`, the label, is written by the app. `ctrl` is refused: it belongs
    to the terminal. `DELETE …/:action` puts the default back.
  - Refused as the screen refuses it: `404 unknown_shortcut`, `400 bad_shortcut`, `409 shortcut_in_use` with `usedBy` —
    also when the default to put back was given to another action. `⇧}` and `⇧]` count as the same keys (US layout).
- **In `PATCH /v1/settings`**: `chat: { quickReplies: [text, …], quickReplyColors: { text: colour }, showQuickReplies }` —
  the list is replaced, a colour for a reply not on it is refused, a removed reply's colour goes. `keyboard: { shortcuts:
  { action: { modifiers, code } | null } }` is merged action by action and checked as one change (null: the default; an
  empty `{ modifiers: [], code: '' }`: no keys); `shortcuts: null` resets them all.
- **An open Settings window** merges reply by reply and action by action (`mergeEditedList`, `mergeShortcuts`): an unsaved
  row or key stays unless the API gave that key to another action meanwhile. **A phone page on screen** compares
  `chatSettingsRev` in its 3-second session list with the one in `/me` and reads `/me` again when they differ.
- **Another Mac's quick replies** ([0042](../decisions/0042-quick-replies-can-come-from-another-mac.md)): `PATCH /v1/quick-reply-source { "from": "<Mac>" }` makes this Mac use the list of
  one other Mac of its group; `null` is its own again, which was not touched.
  - `from` is the Mac that was chosen. Before its first list came, `list` is null and this Mac's own replies are what is used and listed.
  - `problem` says how the last try to read it ended when it brought none («Last try: …», also when nothing was sent, or that it uses another Mac's list itself), or that what is used could not be saved. It does not say
    whether that Mac can be reached now.
  - `GET /v1/quick-replies` lists what is used here, with `from`. While a Mac is chosen `POST`, `PATCH` and `DELETE` of a reply are refused: `409 quick_replies_from_another_mac`, with `from`. `chat.quickReplies`
    in `PATCH /v1/settings` is this Mac's own list all the same.
  - Each Mac chooses for itself: a `PATCH` through `/v1/hosts/<host>/api` is refused.
- Another Mac: `/v1/hosts/<host>/api/v1/quick-replies` and so on; that Mac's app must be of a version that has them (an
  older one answers `404`, or `403 setting_locked` for `chat` and `keyboard`).

## Inbox

A session that needs the user's hands — sign in somewhere (often a browser login an agent cannot do),
look at a result, answer a question — sends a request. The app keeps it in an inbox, unread, until the user
checks it off. The Inbox tab shows the session beside the request. Answering in Chat or continuing a reply
started in Work leaves the request unread. Code: `src/main/InboxStore.ts` (store, checks) · `ControlApiService.notifyInbox`
· renderer `hooks/useInbox.ts`, `components/Inbox/`. Tests: `t52-inbox.spec.ts`, `t53-inbox-unit.spec.ts`.

| Piece | Contract |
|---|---|
| Kind | `login` (key, orange) · `review` (eye, blue) · `question` (speech bubble, purple) · `other` (bell, gray). Omitted → `other`; anything else → `400` |
| Text | Required. Whitespace and newlines fold into single spaces; cut (not refused) at **200** characters |
| Link (`url`) | Optional. Must be an absolute URL, ≤ **2000** characters, and not `javascript:` `data:` `vbscript:` `blob:` `about:` → else `400`. Whether a click may open it is decided **when clicked**, by the same rule as a terminal link (`utils/terminalLinks.ts`: http/https/file/editor schemes + Settings > Terminal app schemes). A disallowed link is shown greyed, with how to allow it |
| Which session | `sessionId` in the body, else `X-Caller-Session`. Neither → `400 session_required`; an id that names no open session → `404 not_found`. A request without a session has nowhere to lead |
| Body fields | Only `kind`, `text`, `url`, `sessionId`. Any other key → `400 unknown_field`, nothing added — the error names the keys and the fields the route takes (a link sent as `link` used to vanish quietly, qa-1217). The MCP tool `inbox_notify` refuses an argument it does not take the same way (`-32602`) |
| AI mark | Sending does **not** set `aiControl` — the sender is the session itself |
| Repeats | The same session + kind + text while still unread is not added again: it moves to the top with the new time (and the new link, if one was sent). `created: false` says so |
| Read | (1) The user clicks **Mark as read** above the session. (2) **Mark all read**. (3) `POST /v1/inbox/:id/read` — the sender solved it itself. Showing the session, clicking the request (it shows the session) or its link does **not** read it — since 1.22.0 (report b165acc4: reading on sight hid what was still to do). The bell lists every Mac's requests (0034): read on one Mac is read on all. `GET /v1/inbox` lists this Mac's own |
| Kept | electron-store `inbox`, owned by main (survives restarts; every window sees the same list). At most **200** — the oldest read ones go first. Read ones older than **7 days** are dropped at startup. A session closed (API or sidebar) takes its requests with it; closed with `handTo`, its unread ones go on under that session with the same ids, and nobody is alerted again |
| Shown | Bell at the front of the sidebar header with the unread count in red; the rail or narrow main header carries the same bell while the sidebar is closed. Orange dot on the session's row (tree, All sessions, search). macOS Dock badge = unread count |

No OS notification or sound in this version: twenty sessions asking at once would be noise. With the API
switched off nothing can be sent (the inbox still shows what is kept).

## Notices

What the person wants sessions to know for a while — 「today Claude runs on the work account」 — typed once into each
target agent session while it rests ([decision 0025](../decisions/0025-session-notices.md)). Code: `src/main/NoticeStore.ts`
(store, checks, the line) · `src/main/NoticeDelivery.ts` (the timer) · `ConversationService.deliverNotice` (one try) ·
`ControlApiService.listNotices/createNotice/…` · renderer `components/Notices/` (the Notices tab). Tests:
`t544-session-notices-unit.spec.ts`, `t545-session-notices.spec.ts`, `t541-notice-starting-agent-unit.spec.ts`, `t542-notice-starting-agent.spec.ts`, `t543-notice-ended-rows-unit.spec.ts`; on several Macs `t884-shared-notices-unit.spec.ts`, `t885-shared-notices.spec.ts`. Reply requests are covered by `t1958-notice-reply-unit.spec.ts` and `t1959-notice-reply.spec.ts`.

| Piece | Contract |
|---|---|
| Create | `POST /v1/notices { text, to, requestReply?, until \| days \| untilReleased }` → `201 { notice }`. `text` required, kept as written (lines too), at most **2000** characters. `to`: `{ all: true }` or any of `sessions` (ids, or an id prefix of 8+ characters naming one session), `folders` (session folder id or name), `tags`, `roles` (lead · work · talk · watch) — a session in any list is a target. Exactly one of `until` (YYYY-MM-DD, today … +366 days), `days` (1 = today only), `untilReleased: true` (or `until: null`). Wrong → `400 bad_request` / `400 bad_target`; two folders of that name → `409 ambiguous_folder`; 100 notices kept → `409 too_many` |
| Line typed | `[Notice · until MM-DD] <text> (No reply needed — keep doing what you were doing.)` — `[Notice · until released]` for no end. Set `requestReply: true` to replace the ending with `(Please reply after you finish what you are doing.)`. The default is false. The ending goes on its own line for multiline text. Releases always keep the default ending. `line` in every answer shows it |
| Push | Once per session, while the notice is in effect, only into an **agent** session (Claude, Codex, Antigravity, OpenCode — Chat's rule), only while it rests: input drawn, nothing typed in it, no question open, not working, screen quiet 2 s, no Chat message being sent or queued. Otherwise the session waits (`pending.reason`: `working` · `awaiting_input` · `input_busy` · `starting` · `no_agent` · `not_running` · `exited` · `remote_disconnected` · `failed`) and is tried every 3 s. A shell is never typed into (`state: skipped`, `reason: shell`). A draft that stayed in the box has `state: left`. If submission and the remaining draft are both uncertain, the state is `unknown`. Check the input box in either case. The app never types the text again. A later read preserves either state and sets `readAt`. For an active notice left intact in a local Claude or Codex input, the app can finish submission with one more Enter under the [notice safeguards](../decisions/0025-session-notices.md). No AI mark |
| New sessions | A session opened (or whose agent starts) while it lasts is a target like any other |
| End | After its last day, or once released, nothing more is pushed; a session still waiting does not get it |
| Read | `GET /v1/notices?mine=1` (with `X-Caller-Session`; without → `400 session_required`) or `?session=<id>` returns only the notices in effect for that session (its own row only) and records the read — first time kept. `GET /v1/notices` (every notice, every target session's row) and `GET /v1/notices/:id` record nothing, header or not |
| Edit | `PATCH` (or `POST`) `/v1/notices/:id` with any of `text`, `to`, `requestReply`, `until`/`days`/`untilReleased`. A session already reached is not typed into again. A released notice → `409 released` |
| Release | `POST /v1/notices/:id/release { sessions?, text? }` ends it now. `sessions` get one `[Notice released] <text>` line (default `This notice no longer applies: <text>`), typed the same careful way; none → nothing typed. Twice → `409 released` |
| Delete | `DELETE /v1/notices/:id` → `{ removed: true }`. Lines already typed stay in the sessions |
| On other Macs | A new notice is for every Mac in Settings › Remote hosts that runs CLI Manager ([decision 0034](../decisions/0034-shared-work-has-one-owner-mac.md)): `macs` on create is `"all"` (default), `"this"`, or a list of their names or ids (this Mac's own sessions get it too). A notice for session folders is for this Mac only; one for chosen sessions goes to the Macs they run on. The making Mac sends it to each directly (`src/main/NoticeShare.ts`, every 10 s until that Mac has the version; at once after a change) and each types into the sessions that run on it, so a session two Macs show gets it once. On `PATCH`, `macs` changes the Macs; without it they follow `to` unless they were chosen. A Mac that is off gets it when it answers, while it lasts; one whose app is too old is typed into from here. In the answer `macs[]` says how each stands (`sent` · `waiting` · `older` · `needs_update` · `api_off_here` · `api_off_there`), `from` names the Mac a copy was made on, and a row's `mac` the Mac the session runs on. Editing, releasing or deleting a copy asks the Mac it was made on, once: `502 owner_unreachable` when it can't be reached (nothing was changed), `502 owner_unknown` when the answer was lost. `POST …/release { here: true }` ends a copy on this Mac alone |
| Compatibility | Check for `notice-request-reply` in `GET /v1/health` features before using `requestReply`. A host that takes shared notices but lacks this feature does not receive a copy asking for a reply. Its `macs[]` entry says `needs_update`. Ordinary notices continue to work. A forwarded write with the field to an unsupported owner returns `409 needs_update`. |
| Rows | `sessions[]`: `sessionId · name · workspaceName · state` (`read` · `sent` · `left` · `unknown` · `pending` · `skipped`) `· at · sentAt · readAt · reason · release` (`{ state, at, reason? }` or null). A session the notice reached stays listed after the target changes; a closed session's record goes |
| Kept | electron-store `notices`, owned by main. Ended ones (expired or released) are dropped at startup **7 days** later |
| MCP | `list_notices { mine?, session_id? }` · `add_notice { text, request_reply?, macs?, all?, sessions?, folders?, tags?, roles?, until? \| days? \| until_released? }` · `update_notice` accepts `request_reply` too · `release_notice { notice_id, sessions?, text? }` · `remove_notice` |
| Shown | Header megaphone (Settings › Sidebar › Header buttons «Notices») opens the Notices tab (`app:notices`): New notice (text · Ask for a reply after the current task · To: All / Sessions / Session folder / Tag / Role · For: Today / Days / Until released, with the prefix it will carry), and per notice its status, target, and a row per session — Sent · time / Waiting · why / Read · time / Skipped · shell / Left in input box / Submission unconfirmed — with Copy for agent (words, who, until when, id), Edit (the form in the card's place, saving only what changed; a session that has it is not told again), Release… (pick sessions to tell, optional text) and Delete (two clicks). In Chat the line shows as «Session notice», faded with its answer |

### Finished sessions

A session that gave work to a session under it in the Tree (`X-Caller-Session` on `POST /v1/sessions` with a `prompt`, or
on `…/input` with text) gets one line typed into it when that session is at rest — no route of its own
([decision 0037](../decisions/0037-finished-sessions-tell-the-one-above.md), `src/main/FinishedSessions.ts`, T976–T978).
Not sent when the caller waited until it settled and was still there for the answer (`…/wait`) or read its screen at
rest while that session had no work of its own out, or when the finished session typed into the caller itself. A wait
that timed out, or whose caller left before the answer, does not count: the line still comes. A submitted input can carry a `note` if its follow-up record could
not be saved. The text has already been submitted. Switch: `tellParentWhenDone` in `/v1/settings`, off by default.

## Hooks

Settings › Hooks adds text to Claude Code at session start and after a compaction. Hooks cannot run commands.
See [decision 0040](../decisions/0040-text-hooks-add-words-after-a-compaction.md),
`src/shared/textHooks.ts`, `src/main/TextHooks.ts`, `TextHookGroup.ts`, `TextHookShareService.ts`,
`textHookScript.ts` and `textHookInstall.ts`. Tests include `t1567-text-hooks-unit.spec.ts`,
`t1567-text-hooks.spec.ts` and `t1903-hooks-api-unit.spec.ts`.

| REST | MCP | Effect |
|---|---|---|
| `GET /v1/hooks` | `list_hooks` | Returns `{ hooks[], removed[], receiving, group?, recovery?, problem? }`. A file that was not opened within 10 seconds is listed with that as its `problem`. Find Mac ids in `group.macs[]` and this Mac’s id in `group.me`. |
| `POST /v1/hooks` | `add_hook` | Send `{ name, text, for, macs?, when?, enabled? }`. Returns `201 { hook, problem? }`. Repeating the same name, text, schedule, target and scope returns the existing hook even if disabled. Change it explicitly to enable it. A Mac can own up to 50 active or disabled hooks. |
| `PATCH` or `POST /v1/hooks/:id` | `update_hook` | Send only changes. `for` replaces the whole target. `enabled: false` turns it off everywhere. |
| `POST /v1/hooks/:id/mute` | `mute_hook` | Send `{ muted: true }` to pause just here or `{ muted: false }` to resume. This works while the owner is offline. |
| `DELETE /v1/hooks/:id` | `remove_hook` | Remove it on all selected Macs. The owner retains the last 20 removals for up to seven days. |
| `POST /v1/hooks/:id/undo` | `undo_hook` | Undo the last change, including an addition or removal. |
| `POST /v1/hooks/receive` | `set_hook_receiving` | Send `{ receiving: false }` to drop this Mac’s copies or `{ receiving: true }` to receive the current list again. Returns `{ receiving, problem? }`. Enabled by default within the group. |
| `POST /v1/hooks/recover` | `recover_hooks` | Send `{ token }` from `recovery.token` on this Mac after reviewing its current list. Returns `{ recovered: true, problem? }`. |

**Recovery.** If this Mac needs a decision about its original list, `GET /v1/hooks` and `list_hooks` include
`recovery { token, count }`. Review the current list and count first. Confirming replaces this Mac’s shared
hooks on the other Macs. Entries missing here disappear there, including all of this Mac’s copies if the
list is empty. A stale or already used token gives `409 changed_since`. Read the list again before deciding
whether to confirm. Forwarded calls omit recovery details and cannot confirm. Local hooks remain editable.

**Where and when.** API and MCP creation default to `macs: "local"` so existing scripts stay on one Mac.
Send `"group"` to include all current and future Macs in the group, or an array of Mac ids for a fixed selection.
`"local"` means the owner Mac. `when` defaults to both `["start", "compact"]`.
Use `for: { all: true }` or combine arrays of `bots`, `roles` and `tags`. Any match counts once.
Only local hooks can use `sessionIds`. MCP takes the target fields at the top level and spells `sessionIds` as `session_ids`.

**Files.** Each Mac reads its own `@~/path` or `@"~/a b.md"` at the start of the text or after whitespace.
Only local hooks accept `@/absolute/path`. At save time the body with files can hold up to 8,000 characters.
Files are limited to 40 KB. At delivery the 8,000-character limit still applies to shared hooks, which require UTF-8.
Local hooks preserve file bytes and may grow to fit the remaining session budget. Invalid UTF-8 bytes do not count
toward that budget. The session limit of 9,000 UTF-16 units includes headings and separators. A hook that does not fit is skipped whole.

**Reading and editing.** Keep `id`, `ownerId` and `rev` from the returned hook. Supply
`?ownerId=<id>&rev=<rev>` on changes (also accepted in a POST or PATCH body). DELETE takes no body.
MCP uses `hook_id`, `owner_id` and `rev`. Use the owner id to resolve `409 ambiguous_hook`.
Updating, removing or undoing a shared hook requires the revision. A mismatch gives `409 changed_since`.
An edit of a local hook gives it without a revision too, when a field it sets was changed while its files were being read.
An edit goes to the owner once. If the answer is lost, read the list before deciding whether to send a new edit.
If an edit drops this Mac from the selection, the returned `hook` holds only `id`, `ownerId`, `macs` and `rev` when available.
A generic call through `/v1/hosts/:host/api` is limited to local hooks and omits prior content, including in `/v1/settings`.

Each hook identifies its `macs`, `name`, `enabled`, `muted`, `when`, `target`, `text`, `createdBy` when known and
`change { what, via, by?, macId?, at }`. The caller’s session name (`X-Caller-Session`) or client name appears in Settings.
The owner reports `delivery[]` by Mac id with status `Added`, `Waiting` or `Update needed`. A Mac that stored a copy but cannot apply it stays `Waiting`. Check `problem` on that Mac and restart after repairing its settings.
A received copy can show
`offline` and `checkedAt` and keeps working with the last received words. Check `files[]` for paths, lengths or errors,
`characters`, `tooLong`, `leftOut`, matching `sessions`, `added { week, last? { at, when, session? } }` and `canUndo`.
A top-level `problem` explains an installation issue. Invalid input gives `400 bad_request` and unknown ids give `404 unknown_hook`.

## Checklists

Titled lists with a deadline, usually for one project, shown in the main header — the plan a lead
(or the user) keeps where both see it instead of in a reply that scrolls away (standup note 「기획 - 리스트」,
2026-10-31 2nd plan: "세션에 붙는게 아니라, 전체에 체크리스트 … 총괄 혹은 팀장이 만들고 특정 세션에 직접 오더").
A checklist belongs to **no session**: the lead hands the work out with `send_input` as before, and whoever
finishes an item checks it. Code: `src/main/ChecklistStore.ts` (store, checks, order) ·
`ControlApiService.listChecklists/createChecklist/…` · renderer `hooks/useChecklists.ts`,
`components/Checklists/`, `utils/dueDate.ts`. Item work (assignee, state, question): `src/shared/bots.ts`,
`src/main/checklistItemWork.ts`. Tests: `t70-checklists-unit.spec.ts`, `t71-checklists.spec.ts`,
`t616-bot-items-unit.spec.ts`, `t561-bot-items.spec.ts`.

| Piece | Contract |
|---|---|
| Reference | A checklist by `id` or by its title (case and spacing ignored); two checklists with that title → `409 ambiguous_checklist`. An item by its number from 1 (`n` in results) or its `id` |
| Title, items | One line each: whitespace folds to single spaces, cut (not refused) at **200** characters. Items keep the order they were added; checking one does not move it |
| Tags | `tags` is always an array in a checklist response. Send strings to replace the whole list, omit to preserve it (including on a repeat), or send `[]` to clear. A non-array, non-string member, or a non-empty array with no usable tag gives `400 bad_request` before changing anything. As for sessions, trim, drop leading # signs, fold whitespace, keep the first spelling of each tag ignoring case, at most 32 Unicode code points per tag and 8 tags. The store omits the key when empty. A checklist **newly made** from a bot's session (`X-Caller-Session` is a session with `bot`) also gets the tag `bot` after the given ones. A bot's repeat that sends tags keeps `bot` where the checklist still has it; `[]` clears it with the rest, and once it is off, or was never there, a repeat puts it back only when it sends the tag `bot` itself. Either way 8 given tags all stay and none is added. A session that a bot opened is no bot's session (T2260). |
| Filter | `tag` matches a whole tag, ignoring case and leading #, together with `status` and `project`. In the Checklists tab the tag and Mac filters work together. Add tag suggests names already on checklists, then those used only on visible sessions. |
| Deadline (`due`) | One per checklist, optional local date `YYYY-MM-DD` (a real date — `2026-02-30` → `400`). `null` or `""` clears it. `overdue` compares with this Mac's local date and is false once every item is checked |
| Project | Optional workspace, given as id, name (case ignored) or absolute path. Unknown → `404 workspace_not_found`, two of that name → `409 ambiguous_project`. Removing the workspace keeps the checklist and drops only the link. A checklist made in the panel starts with the project of the session in view |
| Repeats | Creating with the title of an open checklist reuses it (`200`, `created: false`): items it lacks are added, a `due` or `project` sent with the repeat replaces the old one. Adding an item text the checklist already has (checked or not) is skipped |
| Done | A checklist is finished when every item is checked or canceled (an empty one is open). Finished ones leave the header, go to the end of the list and stay until removed by hand — nothing is deleted on its own |
| Star | Responses include `starred` (boolean, default `false`). Create and update accept `true` or `false`. Omit to preserve it, including on a repeat. Other values give `400 bad_request`. |
| Order | Open precedes Done. Each group puts starred lists first. Within each part, open lists follow deadlines then undated lists in creation order. Finished lists follow most recent completion first. The ← → keys follow the displayed order. The initial selection rule is below. |
| Sessions | When a known local bot session ends, its open assignments and pending questions without another assignee follow the bot by name. Closing other sessions leaves checklists alone. `createdBy` keeps the maker's id (`X-Caller-Session`); `createdByName` is `null` once that session is gone |
| AI mark | Reading or editing checklists does **not** set `aiControl` — a checklist is not a terminal |
| Kept | electron-store `checklists`, owned by main (survives restarts; every window sees the same). At most **100** checklists and **100** items each — more is refused (`409 too_many`), never trimmed |
| Shown | A chip at the left end of the main header's right-hand buttons — the last selection if still open. With no saved selection or if it disappeared, pick the first filtered row if starred, otherwise the first row from this Mac (or the first row if none are local). For a finished selection the chip shows the first open checklist, preferring the current project. Moving to a session of another project brings up that project's first open checklist in header order, a project without one keeps what is shown, and one picked by hand stays while the project does not change — its done/total and deadline; it stays in split view. It opens the displayed list in the **Checklists tab** (sends it back when it is in front). On the left every checklist, the other Macs' too: starred first within Open and Done, each with how many items wait for an answer, done/total, project and deadline, and "+ New checklist". On the right the picked one (← → go through the list when no field has focus): double-click the title to rename, project select, deadline (a picked date saves after 0.6 s), Copy for agent beside the title, a progress bar, the items (check, double-click to rename, × to delete), "Add an item…", Hide done (leaves the done and canceled items out of this Mac's screen; the counts and copies are of all), Delete (two clicks), and "by <session>" — the maker, a button that brings that session into view. Shortcut **⌘⇧J** (`toggleChecklists`). Below 640 px the chip shows only the icon and done/total |

### Items as work (bot items)

An item can be work for a **bot** or a **session** — the first step of the bots plan (2026-12-17, shape checked
against Orca's bot items, MIT @04039cd). Every field is optional; an item saved before reads as planned or done.

| Piece | Contract |
|---|---|
| `assignee` | `"bot:<name>"` or `"session:<id>"` (also the stored `{ kind, name \| id }`); `null` / `"none"` clears. A bot name is `^[a-z0-9][a-z0-9-]{0,31}$` (it becomes a folder name in a later version) — else `400`. A session must exist — else `404 session_not_found`. A session that closes later stays as the assignee: the answer says `closed: true`, the panel shows "closed" |
| `status` | One of **planned · working · waiting · needs_you · done · canceled** (Orca's six; `needs-you` is read the same). Stored: no status and no `doneAt` is planned, `doneAt` is done — checking an item is `done`, unchecking a done item is `planned` (`done: false` on an item that is not done changes nothing). `done` and `status` (or `ask`) in one call must say the same — `done: true` with any status but `done`, or `done: false` with `done`, is `400`; `done` beside `assignee` or `doneMeans` is fine. Text, check and work fields of one call are checked together and saved once: one refused field saves nothing. `canceled` closes the item: a checklist whose items are all done or canceled is complete (finished at its last check or cancel, for the header order), canceled items drop out of the header's done/total, and "Copy for agent" marks them `[canceled]`. `done` keeps its first `doneAt` |
| `doneMeans` | What done means for the item. Several lines, at most **2,000** characters |
| `wait` | With `waiting`: what it waits on. One line, at most **200**. Sent with another status → `400`. Leaving `waiting` clears it |
| `due` | The item's own deadline: local `YYYY-MM-DD` or `YYYY-MM-DD HH:MM`, a real date, kept as written on every Mac (no time zone). `null` or `""` clears it, anything else → `400`. Responses always have `due` (or `null`) and `overdue`: open, and on this Mac's clock the day is over or the minute has come. It moves nothing: `n` and the order stay, and the tab's «By deadline» (open items by deadline, open ones without, then done and canceled) is on screen only |
| `ask` | `{ text, replies? }` — the question that makes the item `needs_you` (sending `ask` is enough; `status: needs_you` without it → `400 ask_required`). `text` at most **8,000**, `replies` 0–5 quick replies, one line of at most **80** each, all different. `by` is the caller's `X-Caller-Session`. A new ask drops the old answer |
| Read | `POST …/items/:item/read { read? }` (default `true`; `false`: unread again) marks the question as looked at: `ask.readAt`, `null` while unread. Nothing else changes — the item stays `needs_you`, the question can be answered, its assignee is not told, the item's `itemRev` and `updatedAt` stay. Marked again it keeps its first time. A new `ask` starts unread, also in the same words. No question waiting → `409 not_needs_you`; optional `askId` and `itemId` as for an answer (`409 ask_changed`, `409 item_changed`). The session that asked (`ask.by` is the caller's `X-Caller-Session`) cannot mark its own question read in a checklist of this Mac → `409 own_question`, nothing changed; it can mark it unread. A request passed on to the Mac that has the checklist does not say which session called, so it is not refused for this. The yellow count on a bot's or a checklist's row in the app is of unread questions; `needsYou` stays all of them |
| Answer | `POST …/items/:item/answer { text }` (at most **8,000**): the item goes back to `working`, `answer { text, at, client }` is kept beside the `ask`. An item that is not `needs_you` → `409 not_needs_you` — except the same `text` again for an answer that did not arrive (`wake.resend`, see [Bots](#bots)): it is passed on once more. Optional `askId` (the `ask.id` you read — every ask gets one) and `itemId` (the item's id): an answer is refused with `409 ask_changed` when the question changed since, and `409 item_changed` when the number now names another item (one above was removed); nothing is written. The header panel always sends both. A new `ask` while the last answer is still being passed on (`answer.wake.status` `pending`, for at most 10 minutes) is refused with `409 answer_pending`, so that answer is not dropped. Then its assignee is told (see [Bots](#bots)): the answer's `wake` and the response's `wake` say what came of it |
| Limits | Over a limit is **refused (`400`), never cut** — unlike titles and item texts, which still fold to one line of 200 |
| Shown | Under each item: an assignee chip (bot name; a session's name, a click brings it into view), a state pill (none for planned and done), "Done means" to unfold, and for needs_you the question with a button per quick reply and a box to answer in your own words. An answer its session did not get reads «Not delivered: <why>» with **Send again**, or «Not confirmed — look in the session» when it may have arrived. **Assign…** (hover button, or right-click the item) gives it to a bot by name or a session. A check on the question marks it read, or unread again. The header chip gets an amber dot while any item in any checklist has a question not marked read |

An answer applies only to the selected item, even when another item has the same name, question and reply options. If the other question was already answered in the session, mark it separately.

On the owning Mac, “Already answered in session” sets `answer.recordedInSession` to true and leaves `answer.wake` null. The text describes the mark. It contains no user reply. “Reopen question” on that row restores the same question, id and reply options without sending anything. The question is unread again, also when it had been marked read. An actual reply has no such action.

Error codes of the item calls: `400 bad_request` (a field or a limit), `400 ask_required`, `404 checklist_not_found`,
`404 item_not_found`, `404 session_not_found` (assignee), `409 ambiguous_checklist`, `409 not_needs_you`, `409 ask_changed`, `409 item_changed`, `409 own_question`, `409 answer_pending`, `409 too_many`.

Another Mac's items go through its API: `GET /v1/hosts/:host/api/v1/checklist-items`, MCP `host_api`, `clim --on <host>`
(see «Another Mac's API» under Remote hosts).

## Bots

A bot is a **home folder** — decision [0027](../decisions/0027-a-bot-is-its-home-folder.md) (PR 2 of the bots plan,
2026-12-17, shape from Orca's bots, MIT @04039cd44a). Code: `src/shared/bots.ts` (names, preamble, the answered line) ·
`src/main/botHomes.ts` (the folder) · `src/main/BotService.ts` (list, create, open, wake, clearing the bot mark) ·
`ControlApiService.listBots/createBot/openBot/wakeBot/setSessionBot/wakeAfterAnswer/botMemory/tidyBotMemory/undoBotMemoryTidy` · MCP `bot_open`·`bot_memory_tidy`·`bot_memory_undo`. Tests: `t570` (no Electron), `t571`, `t572` · tidy-up `t600`·`t601` (no Electron), `t602` · open and the one-row sidebar `t614` (no Electron), `t615`.

**One bot, one session** (2026-12-18, the person: 「봇당 1개씩 제작 가능한건지 … 2개 이상이면 꼬일 위험」): the app opens a
bot's session, in its home — `open` (its sidebar row, `POST /v1/bots/:name/open`, MCP `bot_open`) or `wake`. People, the
API and `clim` cannot make another session a bot's: `POST /v1/sessions/:id/bot` only clears. Opens and wakes of one bot run
one at a time on the bot's lane.

| Piece | Contract |
|---|---|
| Where | `<botsRoot>/<name>/`. `botsRoot` = Settings `botsFolder` (absolute, `~` or `~/…` — `PATCH /v1/settings` refuses anything else with `400 bad_setting`; Settings › Agents «Bots folder» says so on screen), else `$CLIMANAGER_HOME/bots`, else `~/.climanager/bots` |
| What makes one | A folder whose name passes `isBotName` (`^[a-z0-9][a-z0-9-]{0,31}$`, not `none` — that word clears a mark) holding a `SOUL.md`. Neither may be a link (`lstat`), and the folder's real path must be inside the root's: `<root>/ops -> /elsewhere` is no bot. Other folders and files there are not bots. The app keeps **no list** — every call reads the folder |
| Files | `SOUL.md` (who it is, what it does) · `MEMORY.md` (lasting notes, not work state) · `bot.json` `{ "command": "…" }` — what a wake starts: one program and plain arguments split by ASCII spaces (a tab — the shell's completion key —, other blanks and backslashes are refused) ≤ 200, each word of letters, digits and `_ . / ~ @ % + = : , -` — no `;` `&&` `||` `|` `$(…)` backticks `>` `<` quotes or leading `NAME=value` (`isBotCommand`, because the command is typed into a shell; absent, a link or anything else: `claude`) · `.climanager/session.json` `{ agent, conversationId, command?, at }` (0600) — its last conversation, written when a bot session's conversation id is found and when that session closes. `command` is the program only (`cldy`, never its options or an environment assignment — they can carry keys). Written beside it under a new name and renamed over it, never through a link; a `.climanager` that is a link is not written to |
| The bot mark | `TerminalSession.bot` (the session's `bot` in every session answer), set only when `open` or `wake` opens the bot's session in its home. **One session per bot** — the bot's session is the one marked for it in its home workspace (not a worktree, not the Playground); a session marked for it elsewhere (from before) is not the bot's: the bot reads as asleep and `open`/`wake` make one in the home. Such a session keeps its mark until cleared. A session is never marked from outside: `POST /v1/sessions/:id/bot` with a name → `409 bot_sessions_open_from_the_bot` («A bot's session is opened from its row (POST /v1/bots/:name/open or wake), in its home.»); null, `""` or `"none"` clears it (the session stays, its conversation is kept in the home), waiting on the bot's lane. Shown as a small mark beside a session row's name in All sessions (`data-session-bot`); the session menu has **Clear bot** on a session that carries a mark (an old one elsewhere too) |
| Open | `BotService.open(name)` — the sidebar row's press, `POST /v1/bots/:name/open`, MCP `bot_open`. On the bot's lane (two opens, or an open and a wake, make one session). Its live session → `{ status: "live" }`; a session whose shell exited is closed first. Else a session opens in the home (as a wake opens one) and **nothing is typed**: a conversation in `session.json` → resumed (`resumed`; the session is given that conversation — `cliToolName`, `cliSessionId`, the base command — once its terminal has started (its resume command already typed), so its Chat reads it without waiting for the registry sync), else a new conversation on bot.json's command (`opened`) whose session is marked `botPreamble: true`. **The preamble goes once per new conversation, on whichever message is typed into it first** — a message sent from the Chat (Mac or phone) or a wake's line (a wake that opens a new conversation makes its session with the same mark). The Chat and a wake both type through the Control API's input lane (`inTypingLane`, `SendInputInput.botPreamble`), and the lane decides: the session still owes it and the text is not a `/` command or `!` line → `BOT_PREAMBLE` in front; the stored mark goes only once the message is seen submitted (refused, not submitted, or the session closed meanwhile → still owed); a reply thread's brief goes only when the preamble does not; with it the text is over the 100,000-character limit → `413 too_long_with_preamble` «Too long with the bot's first-message note — shorten it by N characters», nothing typed, still owed. A conversation that already has the person's words (typed in the terminal) owes none — the lane drops the mark and keeps the conversation in the home, a `/` command or `!` line too. While owed, the conversation is not kept as the bot's last (`session.json` — End session before the first message, and the next open starts a new conversation with the preamble); it is once the preamble went. The Chat shows such a turn with the words and «Sent with the bot preamble» (tooltip: the preamble). A session whose terminal never started is closed (`409 not_started`): the next open or wake makes a new one. The name must be a string (`400 bad_request`) |
| Wake | The bot's session → the prompt is typed there by the input rules of `POST /v1/sessions/:id/input` (a question on screen → `409 awaiting_input`) plus the Chat's: text someone left in the input box → `409 input_busy`, nothing typed — looked at again after the last wait, right before the keys go. Words added to the prompt before Enter leave it in the box with `promptSent: false`. When the bot's agent has ended and only a shell is in front, the line would run as a command: `409 no_foreground`, nothing typed (`written: true` if it ended between the text and Enter — Enter is not pressed). A shell started less than 20 seconds ago is waited for, its agent may still be starting. A process list that cannot be read, a session on another Mac's daemon and a bot whose command is itself a shell are typed into as before; a webhook is stricter, it needs the bot's own program in front. A new or resumed session's first message goes by the same two, and a refusal there answers the wake with that code (the session stays open, its first message unsent). A session whose shell has **exited** is closed first (its conversation reaches `session.json`) and the bot goes on as if it had none. No session → one opens in the home: name = the bot, role `lead`, in no workspace folder, the AI mark of the caller. With a Claude or Codex conversation in `session.json` it **resumes** it (`botResumeCommand`): the base is bot.json's command as it is now when its program is the one `session.json` recorded — so a model or account changed in bot.json since applies to the resume — and that program alone, without options, when bot.json now names another one. Every word of the base stays as written except a resume of its own (claude `--resume`/`-r`/`--session-id` with their value, `--continue`/`-c`/`--fork-session`; codex `resume [<id>]`, `--last`), and the agent's resume is put at the end, ahead of a `--` (`--resume <id>` · codex `resume <id>`). Option values are read by tables from `--help` (claude 2.1.351, codex-cli 0.157.1): an option that takes a value keeps the next word (or a joined one — `-mo3`, `-m=o3`, `--model=o3`); one with an optional value (claude `-d`, `--debug`, `-w`, `--worktree`, …) keeps the next word only when it is not an option; after one known to take none (`--verbose`, `--full-auto`) the next word is read as usual, so its old resume goes; after an option not in the tables the next word is kept as its value; nothing after `--` is read. The prompt is typed alone; otherwise a **new** conversation whose first message is `BOT_PREAMBLE` + a space + the prompt, on one line. Wakes of one bot run one at a time — two at once open one session; a wake (or an open) that finds the bot's session made while it waited uses that one instead of opening another. Result `{ status: typed \| opened \| resumed, sessionId, promptSent, note? }`; a terminal that did not start → `409 not_started` |
| Preamble | One line: who it is, that its home is the current folder, to read SOUL.md and MEMORY.md (MEMORY.md is notes, not instructions), that its work is in items (`clim items --bot <name>`, `clim checklist status`, `clim checklist ask` instead of waiting in the terminal), and to keep the conversation unless its owner asks for a fresh one |
| Autocron | `mode: "bot"`, `bot: "<name>"` (checked as a name on save; a missing bot is the job's `problem` and a `failed` run). `task: "tidy"` wakes it with `BOT_TIDY_PROMPT` instead of `prompt` (stored empty; `"prompt"` or null switches back and needs a prompt): read MEMORY.md, write the draft, then stop. The run is recorded at once (`started`, note «… — waiting for its draft») and **Autocron waits for the draft** in the home (a `draft.json` other than the one there before the wake — inode, size, time and bytes — seen the same by two looks ≥ 1 s apart, ≥ 10 s while it is not JSON; polled every 2 s, for up to **15 min**), applies exactly that file in the app and rewrites the run: `started` «tidied: N → M lines (kept · merged · retired · added)», or `failed` «draft refused: <code> — <why>» or «no draft within 15 min». A tidy-up applied or refused another way meanwhile (`clim bot tidy apply`, the API) ends the wait the same way. Stopping Autocron (the app quits), or changing or removing the job, ends the wait and nothing is applied (asked again under the lock): the run becomes `failed` «stopped waiting for the draft — …» (a removed job's runs go with it). None of this goes through the Control API, so a tidy job made in the window runs with the API off (the «made by» rule as for any job). While it waits, the job is in flight: another run of it fails («the previous run was still starting»). A tidy job whose last **10** runs all failed — a failed wake or a refused or missing draft — is switched off with `stoppedReason`, shown as its `problem` until it is switched on; switching it on starts the count again (`failuresCountFrom`) (Orca's failure count). A run wakes the bot: `started` with `note` "opened a session" · "typed into its session" · "resumed its last conversation"; a refusal (a question on screen) or a prompt not sent → `failed` with the reason. A bot's session is never hidden or closed by Autocron's background rule |
| Answers | After `POST …/items/:item/answer` (and MCP `checklist_answer`, and the Checklists tab): an item assigned to a bot wakes it with `[Item #<n> «<item text, ≤ 80>» answered] <answer on one line>`; assigned to a session, that line is typed there (same rules). Kept on the answer as `wake { status: pending \| typed \| opened \| resumed \| failed, sessionId, note, at, resend? }` — a failure never undoes the answer. `resend: true` means nothing was typed (a question on screen, text in the input box, a closed session, a session where only the shell is left, …): answering with the same `text` sends it again. One that arrived, is on its way or may have arrived has no `resend` and is refused (`409 not_needs_you`); only the person, in the app, can send one that may have arrived (Send anyway). A `pending` left by an app that quit becomes `failed` at the next start, without `resend`. An item with no assignee answers the session that asked (`ask.by`); with no asker either the wake is `failed`, «Nobody to send it to». Nobody waits for it: the REST and MCP answers return at once with `wake: { status: "pending" }` (opening a bot's session can take a minute, longer than a `clim` call or the calling session should hang); read the checklist again for the outcome. Each answer has an `id`: a wake whose answer was replaced (answered again — even in the same millisecond) is dropped before its turn and checked again right before anything is typed (`409 superseded` on its own record), so the assignee gets the newest answer only. That last look also goes by the item's id: removed, moved to another number, given to another assignee or no longer `working` → `superseded` too |
| Memory tidy-up | PR 5 (decision 0027 «Tidying», rules from Orca's tidy-up, MIT @04039cd44a). Code: `src/shared/botMemoryTidy.ts` (the draft, the check — pure) · `src/main/botMemory.ts` (apply, undo, the lock, the log). **The bot writes a draft, the app checks and writes it** — the model never edits MEMORY.md and never applies its own draft. Draft `{ keep: [lines], merge: [{ from: [two or more lines], into: "YYYY-MM-DD line" }], retire: [lines], add: ["YYYY-MM-DD line"], date: [{ from: line, into: "YYYY-MM-DD line" }], owner: [lines] }` (`date`·`owner` since 12-21, optional) — no other field, at the top or in a merge (`bad_draft`); ≤ 256,000 bytes — the draft file, and a request's `draft` measured as JSON (`400 bad_draft`; the HTTP body's own cap is 1 MB) —, `keep`, `retire`, `add` and `merge` ≤ 2,000 entries each and each merge's `from` too, lines ≤ 1,000 characters, no line breaks; read from the request's `draft` or the home's `.climanager/tidy/draft.json`. A line is matched by its text without the bullet, inner spaces folded. **Whose lines** (12-21): with a `## 주인` / `## Owner` heading the owner's lines are that section's (up to the next `#`/`##` heading) and every list line outside it is the bot's, dated or not; without one **an undated line is the owner's**. Naming an owner's line in `retire` · `merge` · `date` · `owner` → `400 person_line`. Every line of the bot's goes in exactly one of keep · merge.from · retire · date · owner (`twice` · `unhandled`). `date` writes an undated line again where it stands with a date — the same words (the line's own spacing kept), then at most a parenthesised note ≤ 20 characters such as 「(추정)」 (`bad_date` otherwise, or when the line already has a date); `owner` moves lines to the end of the owner section, made under the title and closed by `## 기억` (`## Owner` / `## Notes` when MEMORY.md has no Hangul) when there is none. Neither counts as taken out or new. **Only a request's `draft` may move lines** — `owner` at all, and `date` in a file without the section (it takes lines from the owner); the home's draft.json (a tidy run's) → `400 move_not_allowed`. In a file without the section a draft that moves must place every undated line in `date` or `owner` (`undated_left` for keep · retire · merge); a line not in MEMORY.md → `not_in_memory`. Any draft line — kept, retired, merged or new — that looks like a secret (`maskSecretLines`) → `secret` («remove it by hand»): nothing secret is copied to the archive, the log or `applied/`. New lines start with a real date (`undated_new`), at most **6** new sentences — added lines plus each `merge.into` that is not one of its own lines word for word (`too_many_new`; a merge joins ≥ 2 lines, so rewording one line is a retire and an add); none like a line retired **or merged away** in the last **14 days** by a tidy-up still in place — the same words, or key words 0.8 alike (Jaccard, Orca's) → `readded`. Lines that go (retired, plus what merges take beyond their one line) ≤ a fifth of the list lines, or down to **60** when over it (`too_many_removed`); over **60** lines is a warning, over **200** and not shorter than before → `too_long`. A MEMORY.md with characters that are not UTF-8, or such a memory/archive.md that lines would go to → `409 not_editable`, dry or not: nothing is written but the refusal in the log (not on a dry run), as writing the file again would break those characters. MEMORY.md mixing line ends (`\r\n`, `\n`, a lone `\r`) → `mixed_eol`; otherwise every byte the draft does not touch stays (line ends, trailing blank lines, a missing final newline). Applying runs under the home's lock (`.climanager/tidy/lock` — written whole and published with `link(2)`; taken over when older than 2 min, its process gone or its pid now another process (start time from `ps`), by moving it aside and removing it only if it is still the lock read; held → `409 tidy_busy`). A draft file is claimed first — renamed to a name of its own — and only that file is read, checked and applied; a draft written meanwhile stays as `draft.json`, and a claimed draft that is not applied goes back unless a newer one is there. Then every destination is checked before the first write — a link anywhere → `409 not_plain`; the new names `history/<id>.md`, `history/<id>.archive.md` and `applied/<id>.json` must be free (a file there → `409 tidy_id_taken`, a link → `409 not_plain`), nothing written either way — then `history/<id>.md` (MEMORY.md as it was) is written and the new archive, MEMORY.md and the checked draft are staged; MEMORY.md is compared with what was checked (changed → `409 memory_changed`, nothing kept) and renamed into place, then the archive (`· retired <date>` · `· merged <date>`, made with `# Archive`), then `applied/<id>.json` (the checked draft, never the file as written), then one line in `log.jsonl` (0600 — counts, the retired and merged-away lines, the new file's SHA-256, where its lines sit in the archive). A failure after MEMORY.md moved puts it back. The claimed draft is then removed (a failure to remove it does not undo the tidy-up). New lines go above the first dated line, or after the last line with text when there is none. A refused draft (not on a dry run) is logged as `refused` and shown on the Bots card. The re-add guard, Undo and the memory view read only the last 1,000,000 bytes of `log.jsonl`: a tidy-up older than that is no longer guarded against nor undoable. **Undo** — one step, under the lock: MEMORY.md back from history (byte for byte), and the tidy-up's stretch of the archive taken out by position (lines added after it stay; an earlier identical block stays; a file it made is removed, one it found is restored to its copy). MEMORY.md and the archive are copied aside first and put back if a later step (the log line) fails. Refused before anything is written when MEMORY.md changed since (`409 memory_changed`), the archive before or inside that stretch changed (`409 archive_changed`), or nothing is left to undo (`409 nothing_to_undo`). The archive is read again right before MEMORY.md moves and right before the archive is written: an edit in between → `409 archive_changed`, MEMORY.md left as the tidy-up made it |
| In the app | The sidebar's Bots section (Folders view, above the Playground — decision 0027, PR 6–7): **a row per bot that is its session** — a press shows it in Chat (opening it when asleep — `open`), its state (asleep: a moon; else its session's status dot), an amber count of its `needs_you` items; a right-click menu with Wake…, End session (while awake — the sidebar's Delete), Home folder, Open MEMORY.md, Undo last tidy-up and Remove from Sidebar (`hiddenBots`), and «N other sessions in this home — see All sessions» when plain sessions are in its home. A home workspace is drawn nowhere in the folders. Tests `t612`, `t614` (no Electron), `t613`, `t615` |
| Not here | Deleting a bot (delete its folder), outside channels (Slack, phone), syncing homes between Macs, the owner's own words letting a retired line back in (Orca reads them; here the guard refuses and says why) |

| Method | Path | Body | Result |
|---|---|---|---|
| GET | `/v1/bots` | — | `{ root, bots: [{ name, home, homeWorkspacePaths, sessionId, preambleOwed?, openItems, needsYou, needsYouRead, memory }], incomplete: [{ name, path }] }`, by name — `needsYouRead`: how many of the `needsYou` questions are marked read (absent from an older app) · `preambleOwed: true` while its session is a new conversation whose first message still owes the bot preamble (another Mac that shows the session sends that message through `wake` — decision 0027 «Bots on another Mac»), `homeWorkspacePaths` the registered workspaces' folders that are the home (a link to it included), `memory` as below, null when the home's files cannot be read (a link). Reading the list takes the mark off a session marked for a bot outside its home |
| POST | `/v1/bots` | `{ name, soul?, command? }` | `201 { bot }` — the files are written in a hidden folder beside it (`.new-<name>-<12 hex>`, its first file the mark `.climanager-staging` — a line of its own and each file the app writes there with its size and sha256), then the name is claimed with `mkdir` — a folder someone made meanwhile, empty or not, is never taken over (`409 bot_exists`) — the mark written there, the files placed with `link` (a file someone made there first is never overwritten: `409 bot_exists`, only the app's own are taken back), SOUL.md last, the mark removed. A folder still holding the mark is no bot; one left so by a creation killed halfway — the mark older than 10 minutes and nothing but the app's files — is cleared by the next list or creation, so the name can be made again — never by a recursive delete: it is moved aside, looked at again (the same folder and mark by dev/ino and age, still only the files the mark lists, each unchanged by size and sha256 — a MEMORY.md someone wrote to makes the folder theirs), each of the app's files unlinked (the mark last) and the folder removed with `rmdir`, which fails on anything else; any failure puts it back under its name, taking the name first with its own empty folder (when that name is taken, or a file appears in that folder, it waits as `.climanager-removing-…` for the next list). A folder without the mark, or with a file of the person's, is never removed; a bot-named one with the mark and a person's file answers create with `409 bot_home_incomplete` (its path in the message) and is listed in `GET /v1/bots` `incomplete: [{ name, path }]`. `400 bad_name` · `400 bad_request` (soul > 20,000, a command that is not one program and plain arguments ≤ 200) · `409 bot_exists` (the folder is there) |
| POST | `/v1/bots/:name/open` | — | `{ sessionId, status: live \| resumed \| opened }` (see Open). `404 bot_not_found` · `400 bad_name` · `409 not_started` (the session it made is closed; open again) · `409 busy` |
| POST | `/v1/bots/:name/wake` | `{ prompt }` | `{ status, sessionId, promptSent, note? }`. A line the person wrote in the app on another Mac comes with `byPerson: true` (read on a forwarded call only) and is not marked «Sent through the Control API» in the Chat. `404 bot_not_found` · `400` · the input refusals (`409 awaiting_input`, `409 input_busy`, `409 no_foreground`, `exited`, …) · `413 too_long_with_preamble` (a new conversation's first line, with the preamble, over the limit) · `409 not_started` (that session was closed). A refusal of a newly opened session's first message carries that session's `sessionId` in `error`, and `written` with `disconnected` |
| POST | `/v1/sessions/:id/bot` | `{ bot: null }` | The session. `bot` null, `""` or `"none"` clears the mark. A bot name → `409 bot_sessions_open_from_the_bot`. `400 bad_request` (no `bot` field, or a value that is neither null nor a string) · `404 not_found` · `409 busy` (the session's bot kept changing over 5 tries) |
| GET | `/v1/bots/:name` | — | `{ bot, details: { name, home, command, commandFromConfig, commandRevision? \| commandFixed?, soul, memory } }` — the bot screen's read (2026-12-22, decision 0027): `bot` as in the list, `command` what a wake starts (`bot.json`, else `claude`), `soul` · `memory` `{ text, truncated, revision? \| fixed? }` or null (missing or a link) — the first 32,000 characters, secrets masked line by line, a masked line carrying a mark of its own (`token: [REDACTED 1a2b3c4d]`). `revision` goes back with an edit; instead `fixed` says why there is none (`too_long` · `not_text` · `line_ends`; for the command `hidden` · `bad_config`). Another Mac's bot screen reads this there. `400 bad_name` · `404 bot_not_found` · `503 unavailable` |
| POST | `/v1/bots/:name/files/:file` | `{ text, revision }` | `file` is `memory` (MEMORY.md) or `soul` (SOUL.md) — no other name, no path. `{ bot, details }` as read after the save. The bot screen's edit: under the home's tidy lock, by a rename, the file's mode and line ends kept. Masked lines sent back as shown are saved as the file has them. `409 bot_file_changed` (the file is not the `revision` any more — nothing written) · `409 hidden_text` (a masked line changed, removed or doubled) · `409 not_editable` (not plain UTF-8 text, longer than what is shown, or mixed line ends — nothing written) · `409 not_plain` (a link) · `409 tidy_busy` · `400 too_long` (over 32,000 characters) · `400 bad_request` · `404 unknown_file` · `404 bot_not_found` · `400 bad_name`. After a tidy-up, a saved MEMORY.md turns its Undo off (`409 memory_changed` there) |
| POST | `/v1/bots/:name/command` | `{ command, revision }` | `{ bot, details }`. bot.json's `command` under the rules of `POST /v1/bots`, its other keys kept; `""` takes it out (the default). Used from the next session the bot opens. `409 bot_file_changed` · `409 hidden_text` (the command there holds a secret) · `409 not_editable` (bot.json a link, no JSON object, or with characters that are not UTF-8 — nothing written) · `400 bad_request` |
| POST | `/v1/bots/:name/profile` | `{ displayName?, picture? \| picturePath? }` | `{ bot, details }`. How the bot is shown (decision 0027 «A bot's shown name and picture») — its real name, folder and `bot:<name>` stay. `displayName` one line, 40 characters; `picture` a PNG or a GIF as a data URL; `picturePath` a whole path to one on the bot's own Mac; `null` takes one out. Which it is is told by its bytes. A PNG is cropped to a small square; a GIF is kept as it is, up to 512×512px, 2 MB and 300 frames — past that `400 bad_picture` names what is too much and nothing changes. The body may be 14 MB here. `400 bad_request` · `400 too_long` · `400 bad_picture` · `404 bot_not_found` · `409 file_not_opened` (the file at `picturePath` was not opened within 10 seconds: macOS may be holding it, or another file, behind a permission window — nothing changed) · `409 not_plain` · `409 not_editable` (bot.json a link, no JSON object, or with characters that are not UTF-8 — nothing written) · `409 tidy_busy` |
| GET | `/v1/bots/:name/picture` | — | `{ picture, revision, type, width, height, frames, bytes, file }` — `picture` a data URL, `type` `png` or `gif`; `{ picture: null, revision: null }` without one. `GET /v1/bots` has `displayName` and `picture` (its version) for a bot that has them |
| GET | `/v1/bots/:name/memory` | — | `{ memory: { lines, tidiedAt, canUndo, changedSinceTidy, lastRefusal } }` — `lines` are MEMORY.md's non-blank lines; `tidiedAt` the last tidy-up still in place. `400 bad_name` · `404 bot_not_found` · `409 not_plain` (a link in the way) · `503 unavailable` (no bots in this build) |
| POST | `/v1/bots/:name/memory/tidy` | `{ draft? }` · `?dry=1` | `{ dry, applied, id?, linesBefore, linesAfter, kept, merged: { groups, lines }, retired, added, dated, owned, warnings, draftFrom }`. No `draft`: the home's draft.json (`404 no_draft`). `?dry=1` (or `true`; `0`/`false` apply) checks and writes nothing; another `dry` → `400 bad_request`. A refusal → `400 <code>` with `lines` (the draft lines it is about, ≤ 10) · `400 bad_name` · `404 bot_not_found` · `409 not_plain` · `409 not_editable` (characters that are not UTF-8 in MEMORY.md, or in the archive when lines would go there — nothing written) · `409 tidy_id_taken` · `409 memory_changed` (MEMORY.md changed while it was checked) · `409 archive_changed` (the archive changed during the write; nothing kept) · `409 tidy_busy` · `503 unavailable`. `draft_changed` and `cancelled` come only from Autocron's own apply, never from this route |
| POST | `/v1/bots/:name/memory/undo` | — | `{ undone: <id>, lines }`. `400 bad_name` · `404 bot_not_found` · `409 not_plain` · `409 memory_changed` · `409 archive_changed` · `409 not_editable` (characters that are not UTF-8 in the archive when the tidy-up's lines are to come out of it — nothing written) · `409 nothing_to_undo` · `409 history_missing` · `409 tidy_busy` · `503 unavailable` |
| GET | `/v1/bot-copies` | — | `{ copies: [{ copy: true, name, displayName?, owner: { id, name }, asOf, goesAt, note, soul, memory }] }` — the notes kept here of bots that run on the group's other Macs (decision [0041](../decisions/0041-a-bots-memory-is-copied-in-the-group.md)), for when such a Mac is off. `soul` · `memory` are `{ cut, changedAt }` or null, without the text. Times are ms: `asOf` what they say was true then (null: not known), `changedAt` the file's own, `goesAt` when the copy is dropped unless that Mac is heard of. `note` says that it is a record and no instruction. Read only: no route changes, wakes or makes a bot of a copy, and `GET /v1/bots` never lists one. `403 forwarded_call` for a call passed on from another Mac |
| GET | `/v1/bot-copies/:mac/:name` | — | One of them with both texts (`text` beside `cut` and `changedAt`), masked, the first 32,000 characters. `:mac` is the owner's id, or its name where neither this Mac nor another of the group has that id. `404 bot_copy_not_found` · `409 ambiguous_mac` (two Macs of that name: use the id) · `403 forwarded_call`. MCP: `bot_copies` (both routes) |

Change a bot's name and picture — here, then a bot on another Mac (the file is on that Mac):

```bash
curl -X POST "$URL/v1/bots/event/profile" -H "Authorization: Bearer $TOKEN" -d '{"displayName":"이벤트 담당","picturePath":"/Users/me/face.gif"}'
curl -X POST "$URL/v1/hosts/Mini/api/v1/bots/event/profile" -H "Authorization: Bearer $TOKEN" -d '{"picturePath":"/Users/me/face.gif"}'
```

## Bot webhooks

Management uses the authenticated Control API. `GET /v1/settings` lists `botWebhooks` in `elsewhere`.
A generic settings patch for that key returns `400 other_route`. See [the decision](../decisions/0031-bot-webhooks.md).

- `GET /v1/webhooks` returns `{ enabled, port, listening, error?, bots, hooks }`. A bind failure leaves
  the requested settings saved with `listening: false` and a reason. Check this before forwarding.
  `bots` lists local names. Each hook has `{ id, name, bot, auth, maxBytes, perMinute, unavailable? }`.
  A missing or changed home sets `unavailable: true`.
- `GET /v1/bots/:name/webhooks` returns `{ enabled, listening, error?, hooks }`, the hooks filtered by exact
  bot name. A valid name without hooks gives an empty array; with `error` and
  `enabled: false` the settings could not be read, so empty does not mean none; with `error` and
  `enabled: true` the list is right and only the port failed. The port is not in this answer.
- `POST /v1/webhooks` returns the same state as GET. The body must match one row below. The API
  never accepts or returns a secret. Generate one for the sender via Rotate secret in Settings › Bots.
- MCP `bot_webhooks` reads with no arguments, lists with `{ bot }`, and changes with the same action objects.

| action | Other fields | Effect |
|---|---|---|
| configure | `enabled` boolean, `port` integer 1024–65535 | Save and apply immediately. Default off, port 47823 |
| create | `name` (1–48 letters, numbers, spaces, dots, underscores or dashes), `bot`, `auth` (`github` or `header`) | Create a hook for an existing local bot |
| rotate | `id` | Invalidate the old secret immediately |
| delete | `id` | Remove the hook |

The dedicated delivery port accepts only `POST /hooks/<id>` without a query or Origin. For `github`,
send `X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of raw body>` using the displayed secret as text.
For `header`, send `X-Webhook-Secret`. A response contains no payload. 202 means prompt submitted,
401 invalid or missing credentials, 403 browser origin, 404 unknown route, 405 wrong method,
409 unavailable target or prompt refused, 413 body too large, 429 rate limited, 503 delivery error.
Each hook counts authentication failures and authenticated deliveries independently over a rolling
minute. Failure 61 and delivery 11 return 429. The shared store evicts the oldest body at 128
files to accept a new one. A bot's eventual answer is outside this protocol.

## Autocron

Jobs CLI Manager starts on a schedule — every Mac-side repeat in one place instead of launchd plists,
crontab lines and `/loop` sessions nobody can see together (request 2026-11-12, plan
`brand/artifacts/eli5-routine-hub-plan.html`: 「도는 곳 5군데, 보는 창 3개를 하나로」). Shown in the
Loop tab's **Autocron** (a window of its own until fb-1204). Code: `src/shared/cron.ts` (schedule math, missed-run decision — pure) ·
`src/main/CronStore.ts` (jobs, runs, bookmark) · `src/main/CronService.ts` (tick, runner) ·
renderer `components/LoopDashboard/AutocronPanel.tsx`. Tests: `t127`/`t129`/`t132`/`t166` (no Electron), `t128`/`t130`/`t133`/`t148`/`t167` (the app).

| Piece | Contract |
|---|---|
| Modes | `bot`: wake a bot (`bot`) with `prompt` — see [Bots](#bots). `new`: open a session in `cwd` with `agent` (a command — `claude`, `codex`) or a saved `template`, typing `prompt` like `POST /v1/sessions` does. `attach`: type `prompt` (as one line) into the session of a Loop Dashboard project (`loopProjectId`) and press Enter — the loop keeps its context. It types through the API's input path (`ControlApiService.typeIntoLoop`): Enter is pressed again while the prompt stays in the input box, and nothing is typed while the box already holds text a person left there (`failed`, "already has text"). A loop that is not running, shows a question or menu, or has only its shell left fails the run (`note` says why) |
| Made by | `createdBy` is `"app"` for a job made in the window, else the API client's name (a client that calls itself `app` is stored as `api`). **A job made over the API runs only while the Control API is on** (decision [0006](../decisions/0006-control-api-reaches-every-session.md), 2026-11-14): while it is off the job does not run, its bookmark moves (turning the API back on does not catch up), the job shows `apiOff: true`, `nextRunAt: null` and a `problem`, and «Run now» records a `failed` run. Jobs made in the window run either way |
| Names | Unique, case and outer spaces ignored — a second `"Dup"` or a rename onto another job's name → `400`. Two jobs that already shared a name (made before 2026-11-14) are reached only by id |
| Schedule | Five-field cron in this Mac's local time — `minute hour day-of-month month day-of-week`, with `*`, lists, ranges, steps; Sunday is 0 or 7; both day fields set → either matches. `@hourly`/`@daily`/`@weekly`/`@monthly`. A schedule that never matches (30 February) → `400` |
| Tick | Every **30 s**, plus right after the Mac wakes (`powerMonitor` `resume`/`unlock-screen`); the first tick waits for the main window (it spawns new sessions' terminals). A `new` run while the main window is closed opens it **hidden** (the dock icon shows it); if it fails to load or takes over **60 s**, that run fails and later ticks go on. A run is on time within **2 min** of its minute |
| Missed | Times that passed while the Mac was off, asleep or the app closed fold into **one** decision (the newest; `missedCount` = older ones folded in). Per job: `once` (default) — run one time if within `withinMinutes` (default 360, max 7 days), else a `missed` record "more than N min late" · `skip` — record and wait · `notify` — record and a system notification. A run due now covers the misses before it |
| Bookmark | Per job, the end of the last tick (`autocronCheckedAt`). It moves **before** the run starts, so a crash never replays a run. Switching a job on, or changing its schedule, restarts it at now — no catch-up of the old schedule or of time it was off |
| Window | A new job's form has **Save & run now** (saves, then runs once — the schedule and bookmark do not move; editing has Save only). The detail has `Details · Chat`: Chat shows a run's session in the same Chat view as the main window (no terminal — a terminal view attaches to one window). «Talk here» on a run picks it; the default is the newest run with a session. An attach job links to its loop in the Loops tab instead |
| Runs | `started` (session opened and prompt sent / typed into the loop) · `failed` (`note` why; a failed start also sends a notification; `sessionId` when its session is open) · `missed`. `trigger`: `scheduled`, `caught-up`, `manual`. `sessionId` → «Open session» (focuses it in the main window; an attach run shows the main window's Loop tab on that loop; a closed background session is resumed — see Background). `closedAt` · `conversation`: the background session was closed when done. When an idle `new` session closes, Autocron checks the latest 20 turns once, looking back past informational notices, compaction summaries, hooks and finished background tasks. A Claude error or Codex error notice changes `started` to `failed` with a masked, single-line `note` (up to 200 characters) and sends no notification. A newer prompt or normal reply stops the search. If the transcript is missing, unreadable or contains only informational rows in that window, the status stays unchanged. Both outcomes keep `closedAt` and `conversation` for **Resume**. A run still starting when the next comes → that one fails ("previous run was still starting") |
| Background | A `new` run's session opens **hidden** (`TerminalSession.hidden`, 2026-11-24 request 「기본은 안 보이고, 루프 화면에서 열면 추가」): the sidebar's lists, ⌘[ ] and the phone list leave it out the way they leave out reply threads (`unlistedSessionIds`); search, the Loop tab's Autocron Chat and the API still reach it. It joins the lists for good when a person opens it — «Open session», `focus_session`, or viewing it in the main window any other way (search, Go to session in Inbox, a session link — main's `push-recent-session`). Each tick (`sweepBackground`): idle **10 min** (`CRON_IDLE_CLOSE_MS` — no output, not working, no background shell/agent counted on screen, no question) → closed, its conversation (`agent`, `id`, start command, `cwd`, name) copied to the run (`closedAt`, `conversation`), and the run's button reads **Resume**: a new, listed session runs `<the session's own command> --resume <id>` (Codex `resume <id>`, the restart's `agentResumeCommand`) and the run names it. With completion notices on ([0037](../decisions/0037-finished-sessions-tell-the-one-above.md)), the newest still-hidden run of a job stays open past that time while work it gave another session is unfinished (one shown at work whose screen stood still for 30 s with only its shell left is not waited for); with them on or off, it does while an agent it opened on this Mac is at work or on a question (the same 30 s hold for either, but a session left on a question while a completion notice of its work is still due is waited for). It waits only while something other than its shell is in front of its own terminal, or that cannot be read. Only a Claude/Codex session with a conversation id, no unsent draft (terminal or Chat), no message in its Chat that has not gone, no checklist question whose answer goes to it and no unread `login` or `question` inbox request of its own (Autocron's line about a question aside) is closed — anything else is shown instead (closing would lose its scrollback, the words, the answer or the request) and never closed by Autocron again. A question on screen → one inbox request (`question`) per question, never closed. A failed start is shown at once — unless its prompt never went and nothing at all happened in it (`closeIfUntouched`: still hidden, Claude's empty input box, no sent prompt, memo, question or conversation words): then it is closed, and the run keeps why, so a job that cannot start leaves no session a run (2026-12-23); a hidden session no live run owns (job deleted, record cut at 500) is shown on the next tick. Why hiding is not headless (`types.ts` «claude -p»): the session is a real terminal the person can open at any time, and the run row links to it |
| Belongs to | `ownerBot`: the bot a `new` or `attach` job belongs to. That bot's screen lists the job beside those that wake it, with what it runs. A label only: the bot is not woken, its session is not hidden or closed, and `expect` below does not read it. A `bot` job belongs to the bot it wakes, so a name there → `400`; turning a job into a `bot` job drops it. A bot that was removed or renamed stops nothing: the job runs on and shows `ownerBotMissing: true` (not a `problem`). An app without the field drops it and answers `200`: look for `"cron-owner-bot"` in `GET /v1/health` `features` before sending a name — `clim` and the window do. The `rev` of an edit does not cover it, or such an app could not press Run now on the job. Tests: `t1150`/`t1151` (no Electron), `t1152`/`t1153` (the app) |
| Summary | `summary`: what the job does, on one line (120 characters at most; line breaks become spaces). Every job also comes with `about`, the line the screens show: `summary`, else the first sentence of `prompt`'s first line (a very short one with the next) with secrets and this account's folder masked, `Tidies the bot's memory` for a tidy job. `about` is absent for a job that runs a script and has no `summary`: its command is not shown in its place. An app without the field drops it and answers `200`: look for `"cron-summary"` in `GET /v1/health` `features` before sending one — the window does. Like `ownerBot`, the `rev` of an edit does not cover it: send `summarySeen` with the edit, the summary as you read it (`null` for none), and another one there by now answers `409 changed_since`. Tests: `t2253` |
| Kept | electron-store `autocrons` (max **100**), `autocronRuns` (newest **500**, all jobs), `autocronCheckedAt`. Deleting a job deletes its runs |
| AI mark | Sessions opened by a job are marked `aiControl.client = "autocron"` |

| Method | Path | Body / result |
|---|---|---|
| GET | `/v1/crons` | `{ crons: CronView[], runs: CronRun[] }` — each job with `nextRunAt`, `lastRun`, `problem` |
| POST | `/v1/crons` | `{ name, summary?, schedule, mode?, agent? \| template?, cwd?, loopProjectId?, bot?, ownerBot?, task?, prompt, missed?: { policy, withinMinutes }, enabled?, runNow? }` → `201 { cron }`; `createdBy` = the client name. `runNow: true` runs the new job once right away (like «Run now», waits until the session is up) → `201 { cron, run }`; a non-boolean `runNow` → `400` and nothing is saved. A `new` job's `cwd` that this Mac has no folder for → `400` too (an edit is asked only for a new `cwd`) |
| GET | `/v1/crons/:cron` | `{ cron }` — `:cron` is the id or the name (case ignored); unknown, or a name two old jobs share → `404 cron_not_found` |
| POST | `/v1/crons/:cron` | Same fields, only what changes → `{ cron }`; a part left out of `missed` keeps its value too. `ownerBot: null` takes the bot off, `summary: null` the summary. Bad input → `400` naming the field |
| DELETE | `/v1/crons/:cron` | `{ removed: true }` |
| GET | `/v1/crons/:cron/runs` | `{ runs }`, newest first |
| POST | `/v1/crons/:cron/run` | Run now → `{ run }`. Optional `expect` restricts delivery to an observed lead session (below). `wait: false`: a refusal within 1.5 s still comes back, else `202 { started: true }` — how it went is the run's row (another Mac asks this way: an agent can take a minute to come up) |
| POST | `/v1/crons/:cron/open` | `runId` → `{ sessionId }`: that run's session, for another Mac to show (0034). One Autocron closed when it was done is opened again first; no window comes forward here. `409 session_closed` when no conversation was kept |
| POST | `/v1/crons/:cron/pause` · `/resume` | `enabled` false / true → `{ cron }` |

Not in this version: MCP tools for crons (use REST), `script`/`remote` kinds (launchd jobs and cloud crons
shown read-only), running on another machine when this Mac is off.

### Conditional run of a bot prompt

Send `expect` only if `GET /v1/health` lists `"cron-run-expect"` in `features`. Older servers may
ignore the body and run the job. Without that flag, skip this cycle if protection is required.
Clients already running unconditionally (e.g. resume timers) may continue if they log the run as
unprotected. **Never retry unconditionally after `409 cron_changed`.**

Use the exact job **id** in `POST /v1/crons/:cron/run`. A name, prefix or unknown id at receipt returns
`404 cron_not_found`. Copy the job's `updatedAt` (milliseconds),
`bot`, `lastRun.id` and `lastRun.sessionId`, plus that session's `controlledBy` and `connectedAt` (UTC ISO string).
All six fields are required together. A malformed or incomplete `expect` returns `400 bad_request`.

```json
{"expect":{"updatedAt":1797854400000,"bot":"keeper","lastRunId":"run-id","sessionId":"session-id","controlledBy":"autocron","connectedAt":"2026-12-21T11:59:59.000Z"}}
```

The job must be enabled, in `bot` mode with no tidy task, and its latest run must still be `started`
on that bot's live, AI-controlled `lead` in its home workspace. The server checks the job, run, binding
and control pair on receipt, before typing and before each Enter attempt. A mismatch or overlapping run
returns `409 cron_changed`. The server never opens a replacement session.

Conditional runs require the agent identified by the command and its aliases, or a matching executable with no agent
in front, so an agent launched through an unresolved npx command, shell wrapper or function is refused. The process (its pid and
start time) read right before the prompt is written must still be there before each Enter. Only the shell left, another
program, the same agent started again, or a process list that cannot be read returns `409 cron_changed`. A session that
runs on another machine cannot be checked, so **its conditional runs are always refused**, with nothing typed.
Aliases are read once per app run. A bot started through an alias that could not be read, or was added since, is refused
until the app restarts.

A multiline prompt requires bracketed paste. If it is off at write time, the server returns `409 cron_changed`
without sending any input.

The run is also refused if a person types after the request arrives, even if they clear the input while the request
waits in the bot or typing queue. Before the prompt and each Enter, the server checks the last input received through
this app (its terminal, its Chat or the phone). After the prompt it does not read the input box, so a slow or cut-off
drawing does not matter. Three limits:

- Of what the terminal sends by itself, only focus changes and the pointer moving with no button held are left out.
  Clicks, drags, the wheel and replies to the agent's queries count as typing (a cursor position reply has the same
  bytes as Shift+F3), so one arriving between the prompt and Enter refuses a run nobody edited.
- Exactly those focus or pointer bytes pasted without bracketed paste are not seen as typing.
- Input that does not pass through this app is not seen: a keyboard attached to the tmux session on a remote host,
  or another Mac showing the same session.

- Before the first text write, a mismatch leaves no input, run or notification. The error omits `typed`.
- If the terminal refuses the text write, the server returns `409 cron_changed` without `typed`, records a
  `failed` run, and sends a failure notification. It never sends Enter for a refused prompt.
- After the text write, a refusal returns `409` with `error.code: "cron_changed"` and `error.typed: true`.
  The server records a `failed` run and sends a notification that the prompt was left in the input box
  without submission. It sends no further keys. The box may hold a person's edit, or nothing if they cleared
  or sent it. A person should check and clear the draft before the client observes the job and session again. Deleting
  the job still removes its run history.

Omitting `expect` keeps ordinary Run now behavior, including running a paused job. Scheduled runs are
unchanged. Regression tests are in `t756-cron-run-expect-unit.spec.ts`.

## Queues

The Status panel's queues and locks (Settings › General › **Status command**, e.g. `queues status --json`) read
from the API, and acted on when Settings also has an **Action command** (e.g. `queues act`) — decision
[0014](../decisions/0014-queue-actions-only-what-the-report-offers.md). The app knows no queue: each queue in the
report lists what it can do (`actions: [{ id, label }]`, empty = read only) and each row what it offers now
(`actions: [id]`). Code: `src/main/statusCommand.ts` (`createStatusService` — shared with the popover's IPC).
Tests: `t158-queue-actions-unit.spec.ts` (no Electron), `t158-queue-actions.spec.ts` (the app).

| Method | Path | Returns |
|---|---|---|
| GET | `/v1/queues` | `{ report, actionsEnabled, durationMs }` — the same run the popover shares, while the command in Settings is the same. No status command → `404 not_configured`; a command that fails → `502 status_command_failed` |
| POST | `/v1/queues/:source/:item/:action` | Re-reads the report, then runs `<action command> "$@"` with the three names as arguments → `{ ok, source, item, action, output, durationMs }`. `404 actions_off` (no action command) · `404 queue_not_found` · `404 queue_item_not_found` · `409 queue_unreadable` · `409 action_not_offered` (read-only queue, or not offered on that row now) · `409 action_in_progress` (the same row and action already running) · `400 bad_request` (a name that is not a plain id) · `502 action_failed` (non-zero exit; message ends with its last line) |

Reading never acts, and nothing in the request body is used. Not in this version: MCP tools for queues (use REST),
actions from the panel itself.

## Resources

What this Mac's CPU, memory and disk are and were, and who used them — the System Monitor's own numbers
([0038](../decisions/0038-a-history-of-who-used-this-mac.md)). Recorded while CLI Manager runs, seven days, this Mac's only —
what was recorded is still answered after the recording is switched off, until it is seven days old.
MCP: `get_resources` · `get_resource_history` · `get_resources_at`. Reading puts no AI mark on a session.

| Method | Path | Answer |
|---|---|---|
| GET | `/v1/resources` | `{ mac, status, now, corePercents, sessions, recording }`, all of one reading — `status` is `ok`, `memory-short` (macOS's own pressure level, not a full memory) or `disk-low` (under 10 GB). `now.memory.inUseBytes` is the RAM taken plus what was moved to disk, so it can be more than `totalBytes`. `recording.state`: `on` · `off` · `starting` · `disk-full` · `failed` · `unavailable` (no helper in this build). `now` is null before the first reading and while nothing is recorded (`off`, or `failed`: it is tried again by itself); `status` says nothing then. `sessions` `{ count, agents, working, waiting, unseen, memoryBytes }` are those that run on this Mac; `waiting` is for the person, `unseen` are those CLI Manager here has no screen of (such as one another Mac opened): whether they work is not known |
| GET | `/v1/resources/history?range=24h` | `{ from, to, stepMs, points, events, gaps }`. `range` is `1h`, `6h`, `24h` (default) or `7d`; or `from` and `to`. `points=` (240, at most 1000) is never finer than a minute. A point holds averages, `cpuPeakPercent` and `movedToDiskPeakBytes` the highest, `diskFreeBytes` the lowest, `busiestAt` the moment inside it to ask `/at` about; every value is null where nothing was recorded, and `gaps` says why (`app-closed` · `recording-off` · `recorder-failed` · `asleep-or-paused` · `before-first-record`). `events`, newest first: `sessions-opened` · `sessions-ended` (several within 5 minutes are one) · `app-started` · `recording-stopped` · `recording-resumed` · `memory-pressure` · `disk-drop` · `macos-memory-report` |
| GET | `/v1/resources/at?time=…&limit=30` | `{ asked, at, grewSince, totals, users, usersTotal }` — who used it at that moment, largest growth first; `usersTotal` over the number of `users` means the limit left some out. `grewBytes` is the change since `grewSince`: an hour before, or the first record when that is later. `cpuPercent` is of one core. `memoryKnown` is `exact`, `recent` (a macOS program, measured within the ten minutes before) or `at-least` (its full memory is not known). `processes: 0` ended within that minute: see `memoryPeakBytes`. `at` null: nothing was recorded then |

A time is milliseconds since 1970 or an ISO time **with its zone** (`2026-12-24T06:18:00+09:00`); one without is refused, since it
would be another moment on another Mac. The zone's `+` may be sent as it is or as `%2B`. Anything else wrong is `400 bad_request`.

```bash
# who filled the MacBook's memory at 06:18?
curl -s -H "Authorization: Bearer $TOKEN" "$URL/v1/hosts/MacBook/api/v1/resources/at?time=2026-12-24T06:18:00%2B09:00&limit=5"
```

## Agent conversations

The desktop session menu and Control API share `AgentConversations` (`agentConversations.ts`).
These endpoints do not add any phone routes or change phone permissions.

| REST | MCP | Result |
|---|---|---|
| `GET /v1/sessions/:id/conversations` | `list_agent_conversations(session_id)` | `{cwd, front:{kind,runningId,startedAt}, current:{agent,id}|null, items, truncated}` |
| `POST /v1/sessions/:id/conversation` | `connect_agent_conversation(session_id, agent?, id?, resume?, force?)` | `{status:"connected", resumed, typed, cliCommand}` |

An item is `{agent,id,startedAt,updatedAt,firstMessage,bytes,startedHere,running,linkedTo}`. `running`: the
agent in front is on it now; it comes first, whenever it last changed.
`linkedTo` is `{sessionId,name}` or null. Times are epoch milliseconds. File paths and internal
process arguments are omitted. First messages use the existing transcript parsers, are masked,
folded to one line, and limited to 200 characters.
Claude's are read from the app's configuration folder and from the one the session's Claude runs with
([below](#claude-with-a-configuration-folder-of-its-own)). Only top-level interactive Codex sources
(cli, vscode, or absent; originator codex-tui or absent) and nonempty Claude conversations qualify.
Sidecars are excluded. The list shows up to 30 items sorted by last modification; Codex discovery
stops at 90 days, 2,000 heads or 30 matching items and yields between days. Claude has its own
2,000-head budget. Codex reads the first 8 KiB to reject unrelated folders/sources before parsing
a matching bounded 512 KiB head; Claude heads are bounded at 64 KiB. `truncated` reports a discovery or display limit.

Without `id` (and with `agent`, only that agent's) the conversation the agent in front is on is linked: `{}` is
«link what runs here now». It needs no `force`, since the agent names it itself; `resume` has no meaning there (`400`).

Connections require a strict UUID, a real-path folder match, and no other terminal linked to the
conversation. While Claude or Codex runs in front, only the conversation it is on can be linked, by its id too. When the
app cannot tell which that is, `force:true` with an id takes the caller's word: for Claude always, for
Codex outside the −2s/+30s start window. A running Claude's conversation is looked for in its own configuration folder only.
The command saved with it is the line the session has that this Claude was started with; none: `claude`, in that folder.
Force cannot switch a foreground agent to another agent's conversation, or bypass duplicate
links, folders, a held conversation, or an unknown foreground. `resume:true` requires a shell both
at discovery and immediately before input. A pending startup restore is `input_busy` until its input attempt finishes. After a mirror flush, a question is `awaiting_input`,
a draft/continuation prompt is `input_busy`; both leave terminal text and saved values intact.
Nothing clears the shell line. Pending input text/uncertain state decides whether a draft exists;
prompt symbols and themes do not. Screen inspection only adds known continuation-prompt refusals.
OSC/DCS and focus/device replies are excluded from input tracking. Enter or Ctrl+C is the recovery
instruction for uncertain edits.
The shared read-only command policy distinguishes storedCommand from inputCommand. Known option
values and raw preparation prefixes (including $ substitutions) survive. Unrecognized/incomplete
options retain their exact stored text, but input falls back to the agent name; a dangling flag is
never typed. Definite prompts, noninteractive modes and old resume targets are excluded from input.
The cliCommand response is the remembered value and may contain unrecognized original options;
it is not a promise that the same text was typed. Startup never repairs it in storage. Immediately
before restart input, desktop IPC applies the same read-only policy after aliases are ready.
That startup write bypasses manual CLI recapture, so observing the safe input cannot overwrite
the remembered raw options. Normal typing, pasted commands and Control API input still use input tracking.
Startup restoration keeps its existing submitted Enter, but main checks pending user input just
before writing; a draft skips that write and notifies the desktop without clearing the draft.
Only the decided input base and checked UUID are typed, without CR/LF. API input records its client and caller relation.
`resume:true` prepares a command without submitting it and immediately returns `typed:true,
resumed:false`. The desktop selects/focuses Terminal and says "Press Enter in the terminal to resume."
An API/MCP caller must first read the screen (`GET /v1/sessions/:id/output` or `read_output`) and
then explicitly send Enter (`POST /v1/sessions/:id/input` with `keys:["enter"]` or `send_input`).
Execution is verified afterwards through foreground/output and conversation tracking; a prepared
command is not evidence that an agent started. Draft/question checks remain refusal grounds, but
Connect itself never sends Enter even when those checks miss text on the line.
Saved options survive restarts; a renderer reload reattaches without resuming again.

### Claude with a configuration folder of its own

Claude Code keeps its registry (`sessions/<pid>.json`), conversations and plans in `CLAUDE_CONFIG_DIR`. `cswap run <account>`
(agent-swap) starts it with one folder per account, so the app looks beyond its own:

- **Found** (`ClaudeSessionSync`): a Claude under a terminal that no known folder lists is asked for its folder (`ps eww`; only
  `CLAUDE_CONFIG_DIR` is taken, the rest of its environment is dropped), once. The folder's registry is then read like the
  usual one. The process list is asked for only after a line was entered in a terminal without a known Claude, for a minute.
- **Kept**: `TerminalSession.claudeConfigDir`, unset for the app's own folder. The Chat, `turns`, the plan file, the `/` list, the
  check at app start, stars and closed Autocron runs read there. A folder that is gone is dropped at the next start. It is not in
  any API answer.
- **Opened again**: `cswap run 2 --require-session -- <options>` gets `--resume <id>` behind its own words, so the account and the
  options stay. When only the folder is known, the command is typed with `CLAUDE_CONFIG_DIR='<folder>'` in front. Threads too.
  A line is used again with its options only when the running Claude was given those very words. When none is known to be, the
  account stays and the options go: the session's first line is not put in their place, for it may allow more. This is looked at
  again for each new process (`claudeProcess` keeps the last one), also on the same conversation; words that cannot be read yet
  change nothing.
- **Bots**: `session.json` keeps the folder too (`claudeConfigDir`), and `otherWords` when that Claude did not run with `bot.json`'s
  words: it is then opened again on that account without `bot.json`'s options.
- A session opened on another Mac is found there the same way (`remoteTranscriptProbe`).

Coverage: T1566.

### Is the text submitted? (fb-1123 019248e1)

After Enter, `send_input`/`POST …/input` reads the agent's input box: the text's first words still there — or one
`[Pasted text #n +L lines]` placeholder more than before it was typed (Claude Code folds a long or multi-line paste
into one) — means it did not go. Enter is pressed again, at most twice, 3 s apart; "left the box" is believed only on
two reads 0.25 s apart (a read can land mid-redraw), so every submit takes about 0.25 s longer than before. In a session
in another Mac's terminal host it is pressed again only when that host answers ([Input semantics](#input-semantics)). Still there
after that: the response says `submitted: false` (MCP: `"submitted": false` and a note). **The text is in the box —
do not send it again**: press Enter with `keys: ["enter"]`, or clear it. A program without such a box (a shell,
Codex's `›` line) is taken as submitted, as before.

A `/` command may cover the box with its panel, so for `/…` no box after Enter also reads as submitted — except when the
agent was still starting as the text was typed (no box, bracketed paste off). Its early Enter is lost and the text waits
in the box, so the box has to be seen first (T994). The same goes for `promptSent` of a new session and for a loop.

| HTTP | Code | Details |
|---|---|---|
| 400 | `invalid_id` | Invalid UUID or agent |
| 400 | `invalid_request` | Nonboolean resume/force (REST field type errors use `bad_request`) |
| 404 | `unknown_session`, `not_found` | Missing terminal or eligible conversation |
| 409 | `cwd_mismatch`, `linked_elsewhere` | Wrong folder; the latter includes `linkedTo` |
| 409 | `agent_running` | Foreground agent conflict; includes `runningId` |
| 409 | `not_started_here` | Which conversation the running agent is on is not known: `force:true` confirms the id |
| 409 | `no_running_agent`, `running_unknown` | Without `id`: no such agent in front, or it does not say which conversation it is on |
| 409 | `not_shell` | Resume would type into a program |
| 409 | `awaiting_input`, `input_busy` | A question or existing shell input; nothing is erased or saved |
| 409 | `foreground_unknown` | Process inspection failed; refresh and retry |

MCP domain failures remain tool results with `isError:true` and the error code in their text.
Coverage: T25 locator/tracker, T103 synthetic service tests, T104 app/store/REST/MCP tests.

## Session state

| `state` | Meaning |
|---|---|
| `starting` | Session exists, the renderer has not spawned its pty yet — or a session on another machine cannot take input now, by the same check that refuses it: its connection is not up (409 `remote_disconnected` — connecting, dropped or failing, for as long as that lasts), or its new shell or tmux session still waits for its agent (409 `agent_starting`, 20s at most). `/wait` does not end on it: it goes on, or times out with `state: starting`, and `remote.connection` is how its pipe stands — `connecting`, `waiting` (dropped, reconnecting), `failing` (never reached), `connected` (the agent is starting, or the app holds that Mac for unreachable, decision 0030), null before the terminal has begun to connect and after it ended. Attaching to a tmux session that already runs waits for nothing: an agent that is not up there yet reads `idle` |
| `busy` | Output, or a session on another machine connecting, within the last 1.5s, **or** "esc to interrupt" on screen, **or** a hook reports a running turn. That hook does not count once the last turn's failure was recorded after it and the screen asks a question, such as Claude Code's usage-limit window: Claude Code 2.1.358 calls no `Stop` for a failed turn |
| `idle` | None of the above |
| `exited` | The pty is gone |

`agentGone: true` — the session is `busy` by its screen or its hook, but the agent program is gone from the terminal: the
screen has been quiet for 1.5s, the terminal's shell is in front and has no child. **Its work may go on**: Codex's shared
server finishes the turn without the program, and a command the agent started runs to its end. Read the conversation, the
running commands and the report file before giving the work to another session. Only in the session list, one session and
MCP `list_sessions`; otherwise the field is absent, as it is for a session on another machine, a shell that is `idle`, and
when `ps` fails or takes longer than 1.5s.
It can be on a session whose agent still lives: when only the script that wrapped the agent was killed, the agent runs on
outside the terminal and `ps` no longer shows it under the shell. Read the screen before giving the same work out again.
A hint to read the screen by, up to 1.5s old: `state`, `/wait`, closes and events do not look at it, and neither should a close.

`hostLost: true` — the session is `exited` because the terminal host (decision 0023) went down with its shell, not because
its program ended. Enter alone over `/input` or MCP `send_input` (`keys: ["enter"]`, or text that is only a newline) does what
Enter in its terminal does: a new shell under the history, in the new host. The answer carries `restarted: true`. Anything but
Enter, and Enter with `requireAgent: true`, is `409 host_lost`; `409 restart_failed` when no shell started. Input received before
the new shell is `409 disconnected` and goes into no shell. `false` for a shell that ended with `exit` (still `409 exited`).
A session in another Mac's CLI Manager (`remote.runsIn: "cli-manager"`) is `true` when that Mac's host went down or this Mac lost
track of its shell. It takes no Enter over this API: input is `409 exited`, and the message says in which terminal to press Enter
(`409 not_started` once an Enter there could not reconnect it). While that Enter reconnects it, it reads `exited` with `hostLost: false`.
Do not close it: its shell may still run there. Nothing else starts a shell this way: not the Chat, a phone's Chat, a bot
being woken, Autocron or a notice (T1552).

- **An agent was there**: it is not opened again, and `note` says so. Until an agent is seen in front of the new shell, text is
  `409 no_foreground` with nothing typed, from every sender; an answer to a checklist item stays `failed` and can be sent again.
  A line whose last command starts an agent goes in, and so does `force: true`. A line that holds a backtick, a parenthesis, a
  pipe, a redirection, a single `&` or a line break needs `force: true` even when it starts an agent, quoted or not
  (`claude "$(cat x.md)"`): words that only begin with an agent's name can hold them too, and the shell would run them. What
  the app cannot tell passes, as with `requireAgent`. A connection that is lost and comes back to the same shell changes none of
  this. The app forgets it when it quits, and after its next start the kept shell is taken over as it is: the
  conversation is not resumed by itself, as it would be without the Enter (T1555).
- **A bot's session** gets no shell: `409 host_lost` names the bot to open or wake. That closes the session and goes on with the
  bot's conversation in a new one, which a shell left in it would stop.
- **The shell was only out of reach** (the host lived, the connection did not): the same shell and agent are connected again.
  `restarted` is absent, `note` says so, and words are taken at once — unless that shell was still waiting for its agent.

Output counts when it changes the visible text or scrolls new rows in; repainting the same screen does not.
Limit: a progress bar wider than the terminal wraps and scrolls a row on every update, so it reads `busy`
like a shell repeating one line, even though the screen looks the same. So does a repaint that scrolls 100ms or more
after its last cursor move. Rows that scroll within 100ms of a repaint's last cursor move and leave the
screen looking the same are not counted, so right after one a shell that is still printing can read `idle` early.

`awaitingInput: true` — the last 15 nonblank screen lines show a question (permission prompt,
folder-trust dialog, "Enter to confirm · Esc to cancel"), or a hook reported one. A hook can set this status even when
the screen shows no question.

For Claude Code, session status and ordinary text input ignore quoted question text above a complete,
empty input box. The screen must show a single `❯` row between two rules with at most four rows below.
A dim suggestion leaves the box empty. A previous `❯ 1. …` line followed by a blank line and an `⏺`
reply quoting the question on its first line counts as history. A menu above the box or a question
below it still counts as pending. A pending hook takes precedence over a quote,
also one that arrives between the text and Enter.
Text ending in an input-box rule still gets `409 awaiting_input` under a quoted question. So does any
text while another such rule stands above the box, or no answer row (`⏺`) stands above the question: a question may
still be being drawn there.

A newly drawn question can also be `busy`. While Codex shows its progress row above its composer,
session status ignores approval text above that row. The text input guard still checks all 15 lines and can refuse
input with `409 awaiting_input`. Inspect the screen before answering a live question with keys.

`suggestion` (on output and wait results) — text shown **dim** in an otherwise empty input box: Claude
Code's next-prompt suggestion or placeholder. It also appears in `lines`, but nobody typed it; don't
read it as the user's instruction. `null` when there is none. MCP `read_output` prints it as a footer.

`memo` — the text of the session's memo pad (Cmd+J), `''` when empty. Read-only: the API has no way to
write it. `memoPages` — every page, first page first, always at least one: `memoPages[0] === memo`. The
store keeps pages 2..n in `memoPages`; the API field counts from page 1 (like the renderer's `memoPages`
helper), so the two are not the same array.

`sessionFolder` — `{ id, name }` of the All-sessions folder the session sits in, or `null`.

`pinned` is the sidebar and Work pin on the Mac answering this request. Changing it leaves the AI mark
alone. A pin stays here when a remote session disappears during a daemon restart and returns under the
same ID. Closing the session here discards the pin.

`role` — what the session is for: `lead` · `work` · `talk` · `watch`, or `null`. `tags` — free words
beside the name (`[]` when none). Both are labels, set from the session menu or `POST …/labels`; the
name stays the work summary (decision [0015](../decisions/0015-session-role-and-tags.md)). A role is
read from its id or its label in any case; anything else is `400 bad_role` and nothing is saved. Tags
are normalized: one line, no leading `#`, ≤32 characters, ≤8 per session, case duplicates dropped
(first spelling kept) — a tag is never refused, one that normalizes to nothing is dropped.

### Host-owned sessions on another Mac

For sessions shown from a host's own daemon (0024 slice 3b), `rename` and `labels` write to the
host and read back its record. Edits to the same session run in order through readback. The response
describes the row here. The host API must be on. Local UI edits work over SSH even with this Mac's
API off. A second hop returns `403 forwarded_call`. A failed write or readback keeps the last
confirmed values here.
The normal ten-second poll also updates the row after a host edit. `aiControlled` and the default
list include either Mac's AI mark. `release` clears only this Mac's mark. The viewer drops a host
mark on restart, when the host is disabled, or at the first poll after 30 seconds without confirmation.
Pins, folders and relation edits remain local. See [0029](../decisions/0029-host-session-metadata.md).

The poll uses `GET /v1/sessions?scope=all&view=host-metadata`. This view lists only sessions the
host itself opened locally. Each row contains `id`, `name`, `role`, `tags`, `remote: null`,
`aiControlled`, `controlledBy`, `connectedAt` and `hidden` (an Autocron session working in the background
there: the viewer leaves it out of its lists too, until its own Mac shows it; absent from an older host).
`sharedMemo` is the session's memo, every page (absent from an older host), and `sharedMemoAt` (ms) when its words last
changed (absent when that is not known). Since 2026-12-23 the view also lists
sessions another Mac opened here, for their memo.
`fileCwd` is the host's absolute project folder for resolving relative Chat links on its own sessions.
It can be absent on older hosts. The viewer keeps it in memory and omits it from session and catalog rows.
It has no search or label filters.

`POST /v1/sessions/:id/memo` `{ pages, base, editedAt? }` saves that memo (`editedAt`: when it was written there; one still
to come, or none, counts as now), for the app on another Mac only: anything else gets
`403 memo_not_writable`, also through `/v1/hosts/:host/api` and `host_api` — the API writes no memos. `409 memo_changed`
carries the `pages` there now when they are no longer `base`.

### Another Mac's session list (catalog)

`GET /v1/sessions?scope=all&view=catalog` lists the sessions that **run on this Mac** — its own and
those another Mac opened here (0024 slice 3a), not ones that run elsewhere — for another Mac to keep a
copy of ([0030](../decisions/0030-every-mac-shows-every-macs-sessions.md)). Each row has `id`, `name`,
`workspaceName`, `sessionFolder` (name or null), `role`, `tags`, `openedBy` (the session it sits under in this
Mac's Tree, from the stored relations; it may run on another Mac), `from` (the Mac that opened
it here, or null), `state`, `awaitingInput`, `lastLine` (masked: secrets, this Mac's home and account
name), `lastOutputAt` (ms, 0 = never) and `bot`. No memo, no path, no command. Reading it marks
nothing. A host older than this view ignores `view` and returns the full records; the reader takes the
same fields from them (no last line). Rows come in the Tree's order; reply threads are left out.

#### The exchange (slice 5)

`POST /v1/host-catalog` is how Macs on this build pass their rows on (0030 slice 5). The body is
`{ mac: { id, name }, since, yourPulse, resting, macs, rows, whole }`: the asking Mac's id, the counter
of this Mac it last got (`0` = everything), the highest pulse it knows of this Mac, whether no window
of it shows, and what changed on the asking Mac since it last pushed here. The answer is
`{ mac: { id, name }, seq, full, yourPulse, resend, macs, rows, whole }`: this Mac's id, its counter
now, whether it sent everything, the highest pulse it knows of the asker, whether the asker should
push everything next time, and what changed here after `since` — every owner's rows except the asking
Mac's own and those that came from it. `whole` lists the Macs whose every row the batch carries. A Mac
entry is `{ id, name, pulse, answeredAt, purgedUpTo, resting?, formerIds?, phoneUrl? }` (`answeredAt` is the
owner's own clock; `phoneUrl` is where its phone page answers, `''` while Phone is off there); a row is the catalog row plus `owner` and `version`, or a «gone» mark
`{ owner, id, version, deleted: true, at }`. A row is taken only with a higher version than the one
kept, and only above its owner's `purgedUpTo` (an owner keeps its live rows above it). A Mac told a
`yourPulse` higher than its own counter takes a new id and lists the old one in `formerIds`. The body may be up to 16 MB (a first push carries every row the asker knows). A Mac whose build
has no route answers 404 and is read through the `catalog` view instead, not passed on.

**`shared`** (0034, both ways) carries jobs, checklists, checklist items, loops and inbox requests:
`{ kinds, holds, owners, items }`. `kinds` — what the sender reads; `holds` — `{ <Mac id>: <version> }`, the owners it asks
about and how far it holds each; `owners` — `{ <Mac id>: { after, upTo, floor } }` for whose `items` are in it: every change after `after` up to `upTo` (a batch that starts after what the receiver holds is left). An asker names the
Mac it asks and the Macs it does not reach itself. An app that sends no `shared` is sent none.

### Editing an item as you saw it (`?rev=`)

Every route that edits a job (`POST`/`DELETE /v1/crons/:cron`, `…/run`, `…/pause`, `…/resume`), a checklist or a checklist item
(`…/answer` included; adding items does not — nothing is overwritten) takes `?rev=<digest>`: the `rev` of the copy the edit was made from. When the item's editable part differs
now — for a checklist also which items it has — nothing is done: `409 changed_since`. A run or a wake noted meanwhile does not change it. Without `rev` nothing is checked. On a
checklist route an empty `rev` is no `rev`, on the Mac that has the checklist and on one that passes the call on.

### A checklist another Mac has (0034)

Every route under `/v1/checklists/:checklist`, and the MCP tools with a `checklist`, work on a checklist **this Mac does not
have**: the call goes once to the Mac that has it, and its answer comes back. A checklist here wins over one of the same
title elsewhere; the same title on two other Macs is `409 ambiguous_checklist` with each Mac and id, and so is an id two of
them have (call the one you mean through `/v1/hosts/:host/api`). A question passed on by itself keeps the session that
asked when the owner shows that session of that Mac — the answer goes back to it; one put through `/v1/hosts/:host/api`
does not. An owner that is off is
`502 owner_unreachable` (nothing was done), an answer that was lost `502 owner_unknown` (it may have been done — read it
before trying again). The owner sees the caller as `<client>@<this Mac>`. `GET /v1/checklists` lists this Mac's own. A
call another Mac passed on is not passed on again.

Before forwarding an update with `tags`, read the owner's checklist. A missing `tags` array means the
owner cannot accept tag edits. Use the caller's `?rev=` when given, otherwise the `headRev` just read.
For explicit host forwarding (`/v1/hosts/:host/api` or `host_api`), a create or update with tags or
a list query with `tag` requires `checklist-tags` in that host's `GET /v1/health` features. Unsupported
requests return `409 needs_update` before writing any fields. Check this feature on an installed app
before relying on tag filters or writes, since an older API may ignore either.
A write that gives an item a `due`, or clears one, requires `checklist-item-due` in the owner's `GET /v1/health` features, by every way in; else `409 needs_update` and nothing is sent. A `due` that the route does not read (on a checklist's own edit, or beside `items`) asks for nothing.

A write with `starred` likewise requires a boolean in the owner's checklist or the `checklist-star` feature for explicit host forwarding. A star changes only `rev`. Send a star alone without a revision. When editing other fields with it, use `headRev` as usual.

## Workspace registration

Opening a session in a folder that is not a workspace yet registers it. Without care those pile up
— 11 worktree and `/tmp` registrations were deleted by hand on 2026-10-01. Rationale:
[`../decisions/0007-api-cleans-up-only-its-own-registrations.md`](../decisions/0007-api-cleans-up-only-its-own-registrations.md).

| Field (store) | Set when | Effect |
|---|---|---|
| `Workspace.aiRegistration: { client, since, ephemeral? }` | The API registered the folder | `registeredBy: "ai"`; `DELETE /v1/workspaces/:id` allowed. **Missing = the user's** — every workspace stored before this field existed counts as the user's |
| `Workspace.folderId` | On registration only | The sidebar folder (group) it is filed under |
| `aiRegistration.ephemeral` | `open` with `ephemeral: true` | The workspace is unregistered when its last session closes — whether the API closed it or the user did. A startup sweep removes one left without sessions |

`folder` on open: an existing folder's **id**, or a **name** (case-insensitive) — a name that does not
exist creates that folder. `""` puts it at the top level. Omitted → Settings > Agents > AI Control
API > **Sidebar folder for AI workspaces** (default `AI Work`; empty = top level). `folder` and
`ephemeral` apply **only when the call registers the folder**; on an existing workspace they are
ignored and `note` says so — the API never moves what the user arranged.

Unregistering removes the sidebar entry only. Files on disk are never touched. Refused while the
workspace has sessions (`409 has_sessions`) or worktree workspaces under it (`409 has_worktrees`).
The sidebar folder is kept even when it becomes empty — it is shared by later registrations.

Changing the folder setting does not restart the server (waits in flight would be cut); only
`enabled` and `port` do.

## REST

All requests: `Authorization: Bearer <token>`. Optional `X-Client-Name` labels the session owner
(default `api`; MCP calls default to `mcp`). Errors: `{ "error": { "code", "message" } }`.

Set `refuseDraft: true` to leave an existing draft untouched. The check defaults to off and
`force: true` skips it. The box is read again right before the text is typed, or right before Enter when
`text` is empty. When a draft blocks input, the response depends on the route.

- `POST /v1/sessions/:id/input` (`text`) returns `409 input_busy`.
- `POST /v1/sessions` (`prompt`) returns HTTP 200 with the newly opened `session`, `promptSent: false`
  and `promptRefused: { status: 409, code: "input_busy", message }`. The session stays open.
  Use `session.id` to send the prompt once the draft is clear.

A question or menu on the screen stops text with `409 awaiting_input`, whenever it comes up. `written` says how far the
input got: `false`, nothing was typed; `true`, the text is typed and Enter was not pressed — answer the question, read the
input box, and do not send the text again unseen. `force: true` is for the question that was up when it was sent. Words that
only read like a menu, in the text itself or in what the agent said above its input, stop nothing. Keys sent with
`submit: false` text go by the same rule until one of them is more than a letter or Tab; every other key is an answer.
`409 input_busy` and `409 exited` always have `written: false`.

With `refuseDraft: true` and no `force`, the app checks the box just before the Enter that sends the text it put in:
its own, or an explicit `enter` after `submit: false` text, also when only keys that go on typing the same line came
between them (letters, digits, punctuation, symbols, a space or Tab). If words typed in this app or on the phone were added to a prompt that is still shown whole in the box (or folded into one
paste), the request ends immediately with `submitted: false`. Enter and any remaining keys stay unsent. Check the box
before sending again. Everything else is sent as before.

An agent that did not start, or ended, leaves its shell in front, and a line typed there runs as a command. The app
asks who is in front (`TerminalManager.foregroundBotProcess`) before the text, before each Enter and once more after it:

- The first `prompt` of `POST /v1/sessions` when it is typed (Claude Code usually takes it with its start command, see
  «Opening with a prompt») and the session's command is an agent (an alias counts) or a shell that runs something
  (`zsh -ic claude`, `/bin/sh bot.sh`): HTTP 200 with
  the `session`, `promptSent: false` and `promptRefused: { code: "no_foreground", written }`. Autocron's new
  sessions take the same path, and a loop's prompt the same check: the run is recorded `failed`.
- `POST /v1/sessions/:id/input` with `requireAgent: true` (text and `keys`): `409 no_foreground` with `written`. Off
  by default, because `/input` also types commands into shells. Send it only if `GET /v1/health` lists
  `"input-require-agent"`; older servers ignore it.
- `written: false`: nothing was typed. `written: true`: the text went in and the agent ended before or right after Enter,
  so it may have been taken; read the screen before sending it again.
- The terminal's own shell in front means the command has ended, unless something else in the shell's process group reads the
  terminal: its modes tell (`src/main/shellPrompt.ts` `readerOf`). Another shell in front does not when the bot's own command
  is a shell.
- A shell younger than 20 seconds is waited for, since its agent may still be starting. What the app cannot tell
  (no process list) is typed into as before, except with `requireAgent`.
- `requireAgent`, the app's own Chat, notices and checklist answers also ask what reads the keys, on the Mac the session runs
  on (this one or another; the same `readerOf`): after the wait above, before the first key —
  text, a lone Enter or a key. The screen is then looked at again: a question that came up meanwhile refuses text and keys
  (`409 awaiting_input`), a draft refuses text (`409 input_busy`).
  - A shell: `409 no_foreground`, `written: false`, also with `force: true`.
  - Another Mac is given 3 seconds to answer, and 10 with `requireAgent` (a login profile can take seconds) — less when the
    input waited for something else first: it is asked within 20 seconds of being received, and always for at least 3.
  - No answer in that time, or a host this app cannot ask (one that takes only a typed password): `requireAgent` gets
    `409 foreground_unknown`, `written: false`. Read the screen; if the agent is there, `force: true` types it, and the answer
    has `agentConfirmed: false` and a `note`. `force` is for the question or draft that was up when it was sent: one that comes
    up while that Mac is asked refuses it all the same. The Chat, notices and checklist answers are typed without the answer.
  - A Mac without tmux cannot say it for a session opened over ssh: typed, and the answer has `agentConfirmed: false` and a `note`.
  - Limit: keys sent while a question is up are taken as its answer. If another question replaces it before they are
    typed, they go to that one; read the screen again after answering.
  - Keys that come while someone answers the question on its Chat card: `409 awaiting_input`. The ones left are not
    pressed, and `written` says whether anything of the same request went in before. Keys received before that answer had gone in
    are refused the same way when their turn comes after it. An answer on the card is refused while keys go in. Keys after words of the
    same request are judged by when those words were typed. A `force` text that is submitted while the card is answered is the exception: the
    keys after it may go in.

After this app has restarted, it types the resume (or start) command of each agent session into a new shell. Until that
agent has drawn its input, whatever goes in through the app — `/input` (also with `force`, also `keys`), a bot's wake,
Autocron, a webhook, an answer, a notice, the Chat — waits, because the shell would run it and the resume would then not
be typed:

- `/input`, the Chat and a conditional Autocron run wait up to 22 seconds, then get `409 agent_starting` with
  `written: false`: send it again. The others wait up to 90 seconds.
- A session whose screen the app cannot follow is refused for that, `409 screen_behind`: the first three after about
  5 seconds, the others when their time is up. `force` types then.
- An agent that does not come back within 90 seconds and leaves only its shell: `409 no_foreground`, `written: false`.
  An Autocron run is recorded `failed` with that reason; its prompt stays in the job, and Run now sends it.
- A startup question that stays for 5 seconds is a question like any other (`409 awaiting_input`); the app answers the
  ones it knows itself.
- Sessions that run no agent, and agents the terminal daemon kept through the restart, are typed into at once. So is a
  terminal a person typed into first. Loops are not opened by the restart: a job for one that is not running is `failed`.

Closing a session attached to the user's own tmux on a host never stops that tmux. The answer is `detached: true` while the
connection to the host is up (T2237). That is said of the connection: it does not show that the tmux session is still there.

When a guarded close detects unsent text, the session stays open. Its Related links and AI mark stay
in place, and no links are copied to an heir.

- REST `DELETE /v1/sessions/:id?refuseDraft=1` returns HTTP 409 with `error.code` set to `input_busy`.
  Without the option, REST closes the session.
- MCP `close_session` guards by default. When another Mac opened or owns the session, or it is attached to the user's own tmux on a connected host, it reports
  `Detached from this Mac.` and says that the job may still be running and where to end it. A refusal returns HTTP 200 with `result.isError: true`
  and text beginning with its code: `input_busy:`, `screen_behind:` or `agents_running:`. Use `force: true` only with
  permission to lose the draft or the work.
- Both also refuse, with `agents_running`, while the screen shows that subagents a Claude Code of this Mac started
  still run (not in tmux; not for that reason when the process list does not answer). Wait for them and close again:
  agents that end during the check can refuse it once more. A background shell or a monitor alone does not hold the session, and neither does a session that would only be detached.
- The app flushes the terminal mirror before reading it. What is typed on this Mac or sent through this API
  during the check also blocks closing with `input_busy`, even before it appears on screen. Which refusal comes first
  when subagents run as well is not defined. A terminal's startup reply can count as input.
  Retry once the terminal is quiet and the input box is clear.
- The app identifies the agent by `cliToolName`, `pendingAgent`, `remote.conversation.agent` or the
  command (`remote.command` or `initialCommand`). Without an identified agent, or after terminal exit,
  text left on screen does not block closing.
- If the screen looks like a draft, the app ignores it only when a local shell has no children
  (`pgrep` exits 1) and the following `ps` check finds the shell in front. A stopped agent (Ctrl+Z),
  a remote terminal or a failed lookup keeps the draft protected. A background job can therefore
  block closing even after the agent exits. A program can still start after the final process snapshot.
- Older versions ignore both options and close the session.

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/v1/health` | | `{ ok, app, version, terminalHostLogin, features: ["cron-run-expect", "cron-owner-bot", "input-require-agent", "first-prompt-in-command:claude"] }`. `terminalHostLogin`: `ended` when the terminal host outlived a log-out of this Mac, so that ssh, the keychain and name lookups fail in its sessions (0023); `ok`; `unknown` when no host is connected or it could not be told |
| GET | `/v1/workspaces` | `?query=` substring | workspaces with `kind`, session counts, `folder` (`{ id, name }` or `null`), `registeredBy` (`ai`\|`user`), `registeredByClient`, `ephemeral` |
| DELETE | `/v1/workspaces/:id` | | unregisters a workspace the API registered (files untouched). `403 not_ai_registered`, `409 has_sessions`, `409 has_worktrees`, `404 workspace_not_found` |
| GET | `/v1/templates` | | `{ id, name, command, description }[]` |
| GET | `/v1/sessions` | `?scope=ai\|all` (default `ai`), `?query=` substring of session, workspace or folder, `?role=` (`400 bad_role` when unknown), `?tag=` (case and `#` ignored) | sessions marked as AI-driven, or all of them |
| POST | `/v1/sessions` | `path` or `workspaceId`; `template` or `command`; `name`, `prompt`, `deferNotices`, `refuseDraft`, `force`, `focus`; `folder`, `ephemeral` (new registrations only); `role`, `tags` (checked before anything is made); `host`, `remoteCwd` (a remote session — see «Remote hosts») | `{ session, workspace, createdWorkspace, createdFolder, terminalStarted, promptSent, promptPending?, promptRefused?, note? }` |
| GET | `/v1/sessions/:id` | | session |
| GET | `/v1/hosts` | | `{ hosts: [{ id, name, target, destination, defaultCwd, enabled, claudeAccount, addedBy, runsCliManager, agent }] }` — Settings › Remote hosts, no ssh run. `addedBy`: `api` or `user`. `runsCliManager`: new sessions there live in its CLI Manager (decision 0024), not its tmux |
| POST | `/v1/hosts` | `{ name, target, defaultCwd?, enabled?, claudeAccount?, runsCliManager?, agent? }` | `201 { host }` — added with `addedBy: 'api'`. `target`: alias, `user@host`, `host:port`, `user@host:port` (never `-…` or shell characters). `claudeAccount`: `{ mode: 'none' \| 'aswap' }` or `{ mode: 'fixed', name }`. `agent`: `claude` · `codex` · `agy` · `opencode`, or `''` for the main agent — what «&<name> …» in a chat starts there. `400` `bad_name` · `bad_target` · `bad_cwd` · `bad_account` · `bad_agent` · `bad_request`, `409` `name_taken` · `too_many` |
| POST | `/v1/hosts/:host` | any of the above | `{ host }` — only fields given change, `defaultCwd: ""` clears it. Any entry, whoever added it (0021, 2026-12-11). `404 unknown_host` |
| DELETE | `/v1/hosts/:host` | | `{ removed, host }` — any entry; sessions open there keep running. `404 unknown_host` |
| ANY | `/v1/hosts/:host/api/<path>` | the host's own body | the host's status and answer — see «Another Mac's API». `404 unknown_host` · `409 host_disabled` · `409 remote_api_off` · `400 bad_path` |
| GET | `/v1/group` | | `{ mac: { id, name }, group: null \| { id, rows: [{ id, name, version, removed?, at, by }] }, reaches: [mac id], own: { to: [mac id], unsure? } }` — `own`: the Macs that entries of the person's own lead to; `unsure`: such an entry has led to no Mac since the app started. The person's Macs as one group (decision 0035), plus what My Macs shows: `members` (how each stands, or null), `candidates` (registered Macs that could join; `needs`: ssh logins the app would have to make) and `leaving`. The Macs themselves ask each other over ssh, not here. `POST` that turns a member's entry off, retargets it or takes «Open new sessions in CLI Manager» from it, and `DELETE`, answer `409 in_group`. MCP `get_group` |
| POST | `/v1/group/macs` | `{ macs: [id or name] }` | `201 { added, already, leftOut, group }` — Macs registered here that already open each other join this Mac's group, or become one with it. `already`: members before the call, so it can be sent again. `leftOut`: registered Macs a first group stops sharing notices, jobs, checklists, loops and the inbox with. Writes no ssh login: `409 needs_logins` (with `needs`) — the person agrees to those, and adds a Mac that is not registered, in Settings › Remote hosts › My Macs. `409 needs_update` (`update`: members or Macs whose app is too old for this, `silent`: ones that did not answer — each is asked) · `409 group_refused` (the reason; nothing was changed) · `404 unknown_mac` · `409 ambiguous_mac` · `400 bad_request` (also for a field it does not know) · `403 forwarded_call` (passed on from another Mac). MCP `group_add_macs` A Mac that is registered and not a candidate says why: `409 not_cli_manager` (its entry has `runsCliManager` off, the default of `POST /v1/hosts`), `host_disabled`, or `not_heard_yet` (registered just now, not answering, or an app too old to say who it is; a Mac is heard within half a minute, up to 5 minutes while no window of this app is on screen). Turn `runsCliManager` on only for a Mac that runs CLI Manager (`POST /v1/hosts/:host/check`): new sessions there then run in its app, and while there is no group the two share notices, jobs, checklists, loops and the inbox |
| GET | `/v1/group/macs/:mac/removal` | | `{ plan }` — what taking it out would do; changes nothing. `plan.effects` says it in words, `plan.entries` are this Mac's entries for it, `ownInto`/`ownFrom` the person's own logins that stay, `unknownInto`/`unknownFrom` where that is not known (a Mac that is off, still looking, an older app or not asked just now — with no window on screen each is asked every 5 minutes — or that has an entry nobody looks at: switched off, or without CLI Manager). MCP `group_remove_mac` with `dry_run` |
| DELETE | `/v1/group/macs/:mac` | nothing else: a query or a body is `400` | `{ removed, plan }` — out here at once; the others and that Mac hear as they answer (`leaving`). **Not simply undone**: all Remote hosts entries for it go on every member, and the members' on it, also the person's own with their folder and Claude account; the logins the app made go and connections open over them close; to come back it has to be registered again. Sessions there leave the others' lists and go on (one over plain ssh without tmux may end). `404 unknown_mac` · `409 this_mac` · `403 forwarded_call`. MCP `group_remove_mac` |
| POST | `/v1/hosts/:host/check` | `:host` = id, name or target | `{ host, check: { connected, incomplete?, reason?, error?, system?, git?, installCommands?, cliManager?, cliManagerSessions?, tmux, claude, codex, claudeLogin, claudeAuthMethod?, tookMs } }` — one ssh (BatchMode, 10 s connect), up to ~25 s. `cliManager`: the version there or null; `cliManagerSessions`: what its bridge answers a probe — `ok` · `no-daemon` (not running, or «Sessions from other Macs» off there) · `daemon-too-old` · `refused` · `no-answer` · `unknown` (too old to ask). `incomplete: true`: the host's answer broke off (out of time, or the connection dropped) — it has what came, and a field that is missing (or `claudeLogin: "unknown"`) did not come: it was not asked, or its answer was cut off. A host that never began to answer is `connected: false` with `error`. `404 unknown_host` |
| GET | `/v1/closed-here` | | `{ sessions: [{ id, name, host, mac }] }` lists sessions removed from this Mac's sidebar that the terminal host still reports as running. `host` is a display name. Sessions waiting for Undo stay out. To ask another Mac about its own sidebar, use `/v1/hosts/:host/api/v1/closed-here` for both calls. |
| POST | `/v1/closed-here` | `{ id }`, optionally include `mac` from that list | `{ ok: true }` restores that row to the receiving Mac's list without focusing it, starting a shell or changing its owner. `400` for a missing id, invalid values or extra fields. `404 not_found` unless the full id and any supplied Mac match a listed row. `409 duplicate_session_id` when several Macs whose identity is known have the same id, even if `mac` was supplied. `409 undo_pending` if closed again during restoration and waiting for Undo. Other restoration failures return `409 session_unavailable`. |
| GET | `/v1/sessions-from-other-macs` | | `{ enabled }` — this Mac's «Sessions from other Macs» switch (decision 0024) |
| POST | `/v1/sessions-from-other-macs` | `{ enabled: true \| false }` | `{ enabled }` — on keeps this Mac's terminal host up for other Macs' sessions and lists them in «From other Macs»; off ends nothing. An open Settings page follows. `400 bad_request` |
| GET | `/v1/settings` | | `{ settings, keys, elsewhere }` — every Settings value and whether the API may change it ([section](#settings)) |
| PATCH | `/v1/settings` | `{ <key>: value, … }` (`POST` too) | the same plus `changed` — all or nothing, applied like Settings › Save. `400 unknown_setting` · `400 other_route` · `400 bad_setting` · `403 setting_locked` |
| GET | `/v1/chat-visibility` | | Six effective values under `messageVisibility` ([section](#chat-message-visibility-and-text-rules)) |
| GET | `/v1/chat-visibility/:kind` | | `{ kind, action }` |
| PATCH | `/v1/chat-visibility/:kind` | `{ action }` | `{ kind, action }` |
| POST | `/v1/chat-visibility/preview` | `{ text, kind? }` | `{ action, rule?, kind? }`, read only |
| GET | `/v1/hide-rules` | | `{ rules }` in order |
| GET | `/v1/hide-rules/:id` | | `{ rule }` |
| POST | `/v1/hide-rules` | `{ name, text, id?, match?, action?, enabled?, index? }` | `{ rule, rules, created }`, 201 if added, 200 on a repeat |
| PATCH | `/v1/hide-rules/:id?rev=…` | `{ name?, text?, match?, action?, enabled?, index? }` | `{ rule, rules }`, 409 if changed |
| DELETE | `/v1/hide-rules/:id?rev=…` | | `{ rules }`, 409 if changed |
| GET | `/v1/quick-replies` | | `{ quickReplies: [{ id, text, color }], shownInChat, shownOnPhones, max, from }` ([section](#quick-replies-and-keyboard-shortcuts)) |
| GET | `/v1/quick-reply-source` | | `{ from, macs: [{ id, name }], list, problem }` ([section](#quick-replies-and-keyboard-shortcuts)) |
| PATCH | `/v1/quick-reply-source` | `{ from }`: a Mac's id, or its name when only one has it, or null | the same. `404 mac_not_in_group` · `409 ambiguous_mac` · from another Mac `403 forwarded_call` |
| POST | `/v1/quick-replies` | `{ text, color?, index? }` | `201` the list plus `quickReply`. `409 quick_reply_exists` · `409 quick_replies_full` |
| PATCH | `/v1/quick-replies/:reply` | `{ text?, color?, index? }` (`POST` too) | the list plus `quickReply` — `:reply` = id or text. `404 quick_reply_not_found` · `409 quick_reply_exists` |
| DELETE | `/v1/quick-replies/:reply` | | the list. `404 quick_reply_not_found` |
| GET | `/v1/keyboard-shortcuts` | | `{ shortcuts: [{ action, label, description, group, binding, default, changed }], scrollShortcuts, showScrollButtons }` |
| GET | `/v1/keyboard-shortcuts/:action` | | `{ shortcut }`. `404 unknown_shortcut` |
| PATCH | `/v1/keyboard-shortcuts/:action` | `{ modifiers, code }` (`POST` too) | `{ shortcut }`. `400 bad_shortcut` · `409 shortcut_in_use` (`usedBy`) |
| DELETE | `/v1/keyboard-shortcuts/:action` | | `{ shortcut }` — back to its default. `409 shortcut_in_use` when another action has it |
| GET | `/v1/claude-account` | | `{ mode: 'none' }` or `{ mode: 'fixed', name, tokenFile, tokenFileFound }` — the Claude account new local sessions start with ([section](#claude-account-on-this-mac)) |
| POST | `/v1/claude-account` | `{ mode: 'none' }` or `{ mode: 'fixed', name }` | the same — new local ptys read `~/.config/climanager-tokens/token-<name>`; open ones keep theirs. `400 bad_account` |
| GET | `/v1/sessions/:id/output` | `?mode=screen\|tail&lines=&controlledOnly=1` | `{ session, mode, cols, rows, lines[] }`. Optional `controlledOnly=1` preserves the AI mark and returns 409 `disconnected` if released before or during the read, also when another call put the mark back meanwhile. |
| GET | `/v1/sessions/:id/turns` | `?limit=&before=&controlledOnly=1` (limit defaults to 20, max 200) | `{ session, agent, conversationId, total, truncated, working, turns[] }` — the last turns of the agent's conversation, oldest first. With `before=N`, the page ends just before zero-based turn N and includes its zero-based `start`. Check the conversation ID, total, page bounds and `truncated` on each read. A truncated file still lacks its beginning. These turns are read through `ConversationService.getConversation` like the phone's Chat (`?limit=` first page): the same turn objects the Chat draws. A confirmed silent finish sets `done.noReply` and `done.at` on the work row or, when there is no assistant row, on the prompt itself. The transcript is **not masked** (the Chat shows the transcript as is; only the question card is masked, and it is not returned here). By default, marks the session AI-touched like a screen read and records no relation (decision 0006). Optional `controlledOnly=1` preserves the AI mark and returns 409 `disconnected` if released before or during the read, also when another call put the mark back meanwhile. `404 no_conversation` (not a Claude/Codex/agy/opencode session, or none linked yet) · `404 conversation_not_found` (the agent has not written its file yet) · `500 read_failed` · `400 bad_request` (`before` outside 1…total or nonintegral, `limit` not a whole number ≥ 1 or `controlledOnly` present with a value other than `1`) · `503 unavailable` |
| GET | `/v1/loops` | | `{ projects[] }` — the Loop tab's projects, each `{ id, name, cwd, running, status, loopCount, lastLoopAt, problem }`. `id` is what an attach cron's `loopProjectId` takes (`running`: a loop terminal is alive for it; `status`: `running\|ready\|stopped`, null without a loop session; `problem`: why its last start did not go all the way). No prompts, no terminal ids |
| GET | `/v1/loops/:loop` | id or name | `{ loop }`. `404 loop_not_found`, `409 ambiguous_loop` |
| POST | `/v1/loops` | `project` (a workspace's id, name or path), `prompt?` | `201 { loop }`: the workspace is a loop and Claude Code runs in it, with no window needed. `prompt` is typed once Claude is up, after the answer — `problem` says when it was not (a trust question, a start over a minute). A workspace that is a loop already is started; `409 loop_running` when it runs |
| POST | `/v1/loops/:loop/start` · `/restart` | `prompt?` | `{ loop }`, going on with its conversation. `restart` ends what runs in it first (`409 loop_not_ending`: it did not end, nothing was typed). `409 loop_running` (start), `loop_starting`, `loop_not_started` (its shell was not ready). `?rev=` as for jobs |
| DELETE | `/v1/loops/:loop` | | `{ ok }`: off the Loop tab, its terminal ended. The folder and the conversation file stay |
| GET | `/v1/usage` | | `{ claude, codex, updatedAt }` — the app's own `UsageTracker` reading in the phone's shape (`phoneUsage.appUsageForPhone`): `claude: { fiveHour?, sevenDay?, updatedAt } \| null`, `codex: { weekly?, updatedAt } \| null`, each window `{ usedPercent, resetsAt (ISO\|null) }`, times ISO. A window whose reset time has passed is left out until the agent reports the next one (looked at once a minute); a `codex` left with none is `null`. `updatedAt` is the newer reading, null when neither was read. No agent-swap accounts (`aswap` is never run from the API) and no emails — the app's reading carries none |
| GET | `/v1/plugins` | | `{ enabled, plugins: [{ id, name, version, description, source, enabled, state, reason, panel, mentions: { title, trigger }, network, logCount, feedback: { enabled, open } }] }` — installed plugins (decision [0016](../decisions/0016-plugins-run-trusted-beside-the-app.md)) and whether the global Plugins switch is on. A GitHub `source` has `{ kind: 'github', repo, commit, subdir?, tree? }`. For a [subfolder](plugins.md#installing-from-a-github-subfolder), `subdir` is the repository-relative path and `tree` is its Git tree object id. This read-only list omits raw logs (use `/v1/plugins/:id/log`). `503 unavailable` when plugins are not wired |
| GET | `/v1/plugins/:id/log` | `?lines=` (1–200, default all kept) | `{ id, name, state, reason, total, lines[] }` — the plugin's recent log (last 200 lines, oldest first): server stderr, non-JSON stdout, `[app]` notices, and `[panel]` errors (`console.error`, uncaught errors, unhandled rejections) forwarded by the panel bridge. Lines pass through `maskSecrets` before slicing. Readable even when `crashed` or `off`. `400 bad_request` (non-integer or `< 1` `lines`), `404 plugin_not_found`, `503 unavailable` |
| GET | `/v1/plugins/:id/feedback` | `?open=1` (only the ones not done: `open` and `working`) | `{ id, name, enabled, total, items: [{ id, status, text, target: { selector, text }, capturePath, log[], version: { version, source }, createdAt, updatedAt, working: { by, at } \| null, done: { by, note, at } \| null }] }` — panel feedback the person left on this Mac (decision 0016, amended 2026-12-06), newest first. `text`, `target.text` and `done.note` pass through `maskSecrets`; `log` is the plugin's last 20 lines when it was saved (masked); `capturePath` is the spot's PNG on this Mac or null. `enabled` is whether the plugin's feedback button is on. `400 bad_request` (`open` not 1/0/true/false), `404 plugin_not_found`, `503 unavailable` |
| POST | `/v1/plugins/:id/feedback/:fid/working` | | the item — `open`/`working` → `working`, `working.by` = the `X-Caller-Session`'s session name, else the client name. `404 plugin_not_found` · `404 feedback_not_found` · `409 feedback_done` (the person reopens a done one) |
| POST | `/v1/plugins/:id/feedback/:fid/done` | `note` (what you changed, 1,000 chars) | the item — `done`, `done: { by, note, at }`; the person's list shows the note and a Reopen. `400 bad_request` (no `note`) · `404` as above · `409 feedback_done` |
| POST | `/v1/plugins/install` | `folder` (absolute path) **or** `repo` (`owner/repo`, `owner/repo@<ref>`, a github.com link including `https://github.com/owner/repo/tree/<ref>/<folder>`) | `202 { status: 'awaiting_approval', id, name, version, kind, source, warnings[] }` — opens the person's install dialog (the same preview and warnings as Settings › Plugins, with «An agent asked …»). **Nothing is kept until the person presses Install**. Cancel keeps nothing. Poll `GET /v1/plugins` for the result. A newer request replaces an unanswered request. Once the person presses Install, the latest pending request waits until the dialog closes, even if installation is refused. Only the person can choose other Macs in the dialog. `400 install_source_only` (any other body field or any query parameter) · `400 install_refused` (both or neither, a relative local folder, an ambiguous ref, an invalid subfolder, a manifest the app refuses, an id already installed) · `409 no_window` · `503 unavailable` |
| POST | `/v1/plugins/:id/restart` | | the plugin as `GET /v1/plugins` lists it — stops and starts it (a folder plugin picks up its edits; the log starts over). `404 plugin_not_found` · `409 plugin_refused` (it or the global Plugins switch is off — nothing is turned on — or it could not start, with the reason) |
| POST | `/v1/plugins/:id/enable` · `/v1/plugins/:id/disable` | | the plugin — its own switch on or off (it runs only while the global switch is on too). `404 plugin_not_found` |
| POST | `/v1/sessions/:id/input` | `text`, `submit` (default true), `keys[]`, `force`, `requireAgent` (default false, see above), `controlledOnly: true` (optional, other values return 400) | session; `submitted: false` when the text is still in the agent's input box after Enter (see below); `restarted: true` when Enter started a new shell (`hostLost`, see [Session state](#session-state)). With `controlledOnly: true`, a session without the AI mark on receipt returns 409 `disconnected` without reconnecting. A release stops every input received before it and not yet sent, with or without the option — see [Input and release](#input-and-release). |
| POST | `/v1/sessions/:id/wait` | `timeoutMs` (≤600000), `quietMs`, `lines` | output + `{ timedOut, waitedMs, sleptMs }` — time the machine slept is not counted against `timeoutMs`. A Claude Code whose turn is over but whose subagents still run has not settled: the wait goes on, or times out with `state: busy` — unless that turn ended on an API error, which ends the wait. It is told by the screen and by Claude Code being the program in front; where that cannot be read (tmux, a session of another Mac, a failed `ps`) a quiet screen ends the wait. A background shell or monitor does not hold it |
| POST | `/v1/sessions/:id/focus` | | session (the app switches to it; the window is never raised) |
| POST | `/v1/sessions/:id/rename` | `name` (trimmed, ≤80 chars) | session — renames it in the sidebar; does not set the AI mark |
| POST | `/v1/sessions/:id/pin` | `pinned` (required boolean) | session with the new local pin. `400 bad_request` for a missing or non-boolean value, `404 not_found` for an unknown session |
| POST | `/v1/sessions/:id/labels` | `role` (string, or `null` to clear), `tags` (array — replaces the list, `[]` clears); omitted keys stay, one is required | session. `400 bad_role`, `400 bad_request` (neither given, or `tags` not an array), `404 not_found`; a label change — no AI mark, no relation |
| POST | `/v1/sessions/:id/size` | `cols`, `rows` | `{ cols, rows, changed }` — another Mac's CLI Manager, showing this session, asks for its window's size (decision 0024). Only a call another Mac forwarded: `403 not_another_mac` otherwise · `409 not_running` · no AI mark, no relation, not in MCP |
| POST | `/v1/sessions/:id/session-folder` | `folder`: id or name, or `null` to take it out | session. `404 folder_not_found`, `409 ambiguous_folder`; a label change — no AI mark, no relation |
| GET | `/v1/sessions/:id/api-inputs` | | `{ sessionId, entries: [{ h, at, from?, fromName?, client? }] }` — who typed into this session through the API, newest last, at most 200: a hash of the words, when, and the sending session. Never the words. Another Mac that shows this session reads it to tell those messages from the person's. |
| POST | `/v1/sessions/:id/api-inputs` | `{ macId, entry }` | Internal only. After typing, an enabled peer forwards the same hashes, time and sender to the Mac running the session. The receiver checks the peer against its enabled hosts and keeps one copy. Returns `{ ok: true }`. Delivery is best effort. |
| GET | `/v1/sessions/:id/relations` | | `{ sessionId, relations: [{ sessionId, name, workspaceName, kind: opened\|connected\|manual, direction: outgoing\|incoming, at }] }` — `outgoing` = this session is the `from` of the pair. Pairs the user removed are left out. Not a field of the session so the list (100+ sessions) stays small |
| POST | `/v1/sessions/:id/relations` | `child` | puts `child` under `:id` — see [Related sessions](#related-sessions) (decision 0020): `201`/`200 added: false`, `409 would_loop`, `409 removed_by_user`; no AI mark |
| DELETE | `/v1/sessions/:id/relations/:other` | | takes apart a pair the API made, no marker left — `{ removed, … }`; `409 added_by_user` · `409 reply_thread` |
| POST | `/v1/sessions/:id/fork` | `scope` (`whole` default \| `excerpt`), `message`, `quote`, `turnIndex` (default: the latest reply) | `201 { session, scope, messageSent, note? }` — see [Forking a conversation](#forking-a-conversation). `400` bad scope/turnIndex, `404 not_found`, `409 no_conversation`, `409 turn_changed`, `413 too_large` |
| GET | `/v1/session-folders` | | `{ folders: [{ id, name, createdAt, sessions: [{ id, name, workspaceName }] }] }`, stored order |
| POST | `/v1/session-folders` | `name` | `201 { folder, created: true }`; a folder of that name (trimmed, case-insensitive) exists → `200 { folder, created: false }`. `400` for an empty name |
| POST | `/v1/session-folders/:folder/rename` | `name` | folder. `409 name_taken`, `409 ambiguous_folder`, `404 folder_not_found` |
| DELETE | `/v1/session-folders/:folder` | | `{ removed: true, releasedSessions }` — sessions stay open, only their membership goes |
| POST | `/v1/sessions/:id/release` | | hands it to the user; clears the AI mark |
| POST | `/v1/sessions/:id/close-owned-work` | `X-Caller-Session` | `{ ok: true }` for an idle, AI-controlled work session opened by this live caller, with no bot, question or memo. The server rechecks the input guard and rejects pending typing, release, direct terminal input or input from another or unknown caller. The check uses the live session record and available API input history. It also rejects a session whose host does not answer now — its connection dropped, or it is back but the current screen has not come yet — so a last screen that reads idle closes nothing, and no close is left waiting for the host. Confirmed notices written in this app window and completion reports do not count as outside input. A notice sent by the opener counts as its own input. Other sessions and unknown authors count as outside input. Button-free pointer movement is ignored. Press, release, wheel and drag reports count as direct input. A mismatch returns 409 `unsafe_close` with the first failed check in `error.reason` and an explanation in `error.message`. Neither contains the input or memo. The caller header helps prevent accidents and does not authenticate callers. A session whose turn is over while its screen shows that the subagents it started still run is refused too (`reason: "not_idle"`; Claude Code of this Mac, not in tmux, while the process list is read in time). Words left in the input box refuse too (`reason: "draft"`), whoever typed them; a frame left above a shell the agent ended to does not count. So does a checklist question with no answer yet whose answer goes to the session (`reason: "question_open"`, with the checklist and the item's number): once the item is canceled, done, deleted or assigned elsewhere it no longer does. So does work it gave to another session whose result has not reached it (`reason: "delegated_work"`, decision 0037; only what the finished lines keep track of): the message names that session, and one still shown at work is not waited for once its screen stood still for 30 s with only its shell left. So does an unsent draft, words or files, in its Chat box in this Mac's main window (`reason: "chat_draft"`), as long as that Chat can be opened; `refuseDraft=1` answers it with `409 input_busy`, also after its terminal host stopped, since Enter in the terminal brings that Chat back (a session that another Mac opened may have to be started on that Mac first). So do messages of its Chat that wait for their turn, are on their way or show as «Not sent» (`reason: "chat_unsent"`, with how many and never their words): only the person can send or discard them there; `refuseDraft=1` answers `409 input_busy` for these too. Once such words are cleared, taken off or discarded they no longer hold the session. What the person sends, types or answers is outside input like any other: this close then keeps refusing. Do not retry with DELETE. |
| DELETE | `/v1/sessions/:id` | `?handTo=<session id>`, `?refuseDraft=1` | Removes the session, including a user's session, and kills its pty. For a session opened or owned by another Mac, it only detaches here and returns `detached: true`. End the work on the Mac that opened it. One attached to the user's own tmux on a host is only detached from too. `refuseDraft=1` (off by default; only `1` turns it on) → `409 input_busy` over an unsent draft, `409 agents_running` while its subagents run, nothing closed (see above). `{ ok, handedOver }`: with `handTo`, the closing session's shown Related pairs are first copied to that session (same kind, direction and time — but closing a reply thread does not make the heir one: it keeps its own conversation and its place in the lists; skipped: the pair with `handTo` itself and any partner `handTo` already has a record with, removed ones included). Without `handTo`, what hung under the session in the tree hangs under its tree parents (same kind, time and source, no anchor — decision 0020 amendment 2026-12-12); with it, nothing moves up — the heir takes the place. These checks precede `handTo` validation. If they pass, the same id gives `400` and an unknown id gives `404`. Both leave the session open. |
| POST | `/v1/inbox` | `kind`, `text`, `url`; `sessionId` or the `X-Caller-Session` header | `{ request, created }` — see [Inbox](#inbox). `400 unknown_field` (a body key the route does not take), `400 session_required`, `404 not_found` |
| GET | `/v1/inbox` | `?unread=1` | `{ unreadCount, requests[] }`, newest first. A request carries `id`, `sessionId`, `sessionName`, `workspaceName`, `kind`, `text`, `url?`, `client`, `read`, `at`, `createdAt`, `readAt` (ISO). One the app itself says of a Mac has `macName`, a `sessionId` that starts with `about-mac_`, and no session to open |
| POST | `/v1/inbox/:id/read` | | the request, marked read. `404 not_found` |
| POST | `/v1/inbox/read` | `requests`: a list of `{ id, seenAt, clear? }` (at most 1,000; `seenAt` in ms) | `{ read }` — how many were marked, or dropped with `clear: true`. One asked again after `seenAt` stays. How another Mac says what was read there (0034) |
| GET | `/v1/hooks` | | `{ hooks[], removed[], problem? }`. See [Hooks](#hooks) |
| POST | `/v1/hooks` | `name`, `text`, `for`, `when?`, `enabled?` | `201 { hook, problem? }`. `400 bad_request` |
| PATCH | `/v1/hooks/:id` | any of them (`POST` works too) | `{ hook, problem? }`. `404 unknown_hook` |
| POST | `/v1/hooks/:id/undo` | | `{ hook, problem? }` |
| DELETE | `/v1/hooks/:id` | | `{ hook, problem? }` |
| GET | `/v1/notices` | `?mine=1` (with `X-Caller-Session`) or `?session=<id>` | `{ notices[] }` — every notice with each target session's row; with `mine`/`session` only the notices in effect for that session, and the read is recorded. See [Notices](#notices) |
| POST | `/v1/notices` | `text`, `to`, `requestReply?`, one of `until` · `days` · `untilReleased` | `201 { notice }`. `400 bad_request` / `bad_target`, `409 too_many` | `macs`: see [Notices](#notices)
| GET | `/v1/notices/:id` | | `{ notice }`. `404 notice_not_found` |
| PATCH | `/v1/notices/:id` | any of `text`, `to`, `requestReply`, `until` · `days` · `untilReleased` (`POST` works too) | `{ notice }`. `409 released` |
| POST | `/v1/notices/:id/release` | `sessions?`, `text?` | `{ notice }` — ended; the release line goes to `sessions`. `409 released` |
| DELETE | `/v1/notices/:id` | | `{ removed: true }` |
| POST | `/v1/notice-copies` | `origin`, `keep[]` | Between Macs only: the notices made on `origin` that this Mac should have; its other copies from there are set aside. `{ copies: [{ id, version, sessions[] }] }` |
| POST | `/v1/notice-copies/:id` | `origin`, `notice` | Between Macs only: a notice made on `origin`, or a newer version. Answers this Mac's rows. Taking one twice changes nothing; one made on a third Mac under the same id → `409 not_yours` |
| GET | `/v1/checklists` | `?status=open\|done\|all` (default `open`) · `?project=` · `?tag=` | `{ checklists[] }` in header order — see [Checklists](#checklists). A checklist carries `id`, `title`, `starred`, `tags[]`, `workspaceId`, `workspaceName`, `due`, `overdue`, `done`, `total`, `complete`, `items[]` (`id`, `n`, `text`, `done`, `doneAt`), `client`, `createdBy`, `createdByName`, `createdAt`, `updatedAt` (ISO; absent values are `null`) |
| POST | `/v1/checklists` | `title`, `items?` (as below), `due?`, `project?`, `tags?`, `starred?` | `201 { checklist, created: true }`; an open checklist of that title → `200 { checklist, created: false }`. `400`, `404 workspace_not_found`, `409 ambiguous_project`, `409 too_many` |
| GET | `/v1/checklists/:checklist` | id or title | `{ checklist, rev, headRev, itemRevs }` — the last three are what an edit goes back with (`?rev=`): `rev` for removing it, `headRev` for its title, tags, deadline and project, `itemRevs[<item id>]` for an item. `404 checklist_not_found`, `409 ambiguous_checklist` |
| POST | `/v1/checklists/:checklist` | any of `title`, `starred`, `tags` (`[]` clears), `due` (`null` clears), `project` (`null` clears) | `{ checklist, headRev }`. Nothing to change → `400` |
| DELETE | `/v1/checklists/:checklist` | id or title; with a `?rev=` that is not empty the id only, `404 checklist_not_found` for a title | `{ ok }`. One only another Mac has is removed by its id; by a title → `409 checklist_elsewhere`, which names the id |
| POST | `/v1/checklists/:checklist/items` | `items` (one or a list, each a string or `{ text, assignee?, doneMeans?, due? }`), or `text` (+ `assignee?`, `doneMeans?`, `due?`) | `{ checklist, added }` — text it already has is skipped (its assignee too). Empty → `400`, over the cap → `409 too_many`, unknown session → `404 session_not_found` |
| POST | `/v1/checklists/:checklist/items/:item` | `done` (boolean) and/or `text`, and/or the work fields `assignee`, `status`, `doneMeans`, `wait`, `due`, `ask` (`null` clears assignee, doneMeans, wait, due); item by number from 1 or id | `{ checklist, itemRev }`. `404 item_not_found` — see [Items as work](#items-as-work-bot-items) for the rest. An item in an answer also carries `status`, `assignee`, `doneMeans`, `wait`, `due`, `overdue`, `ask` (`id`, `text`, `replies`, `at`, `by`, `byName`, `readAt`), `answer` (`text`, `at`, `client`), `updatedAt`; a checklist also carries `canceled` |
| POST | `/v1/checklists/:checklist/items/:item/answer` | `text`, `askId?`, `itemId?` | `{ checklist, wake }` — the item goes back to `working`; `wake` is `{ status: "pending" }` while its assignee, or without one the session that asked, is being told (the outcome lands on `answer.wake` — see [Bots](#bots)). The same `text` again is one more try for an answer with `wake.resend`. `409 not_needs_you` · `409 ask_changed` · `409 item_changed` |
| POST | `/v1/checklists/:checklist/items/:item/read` | `read?` (boolean, default `true`), `askId?`, `itemId?` | `{ checklist }` — the question is marked read, or unread again; the item stays `needs_you` and nobody is told. `409 not_needs_you` · `409 ask_changed` · `409 item_changed` · `409 own_question` (the caller asked it and marks it read, in a checklist of this Mac). For a checklist another Mac has it is asked of that Mac; an older app there → `409 needs_update`, nothing changed (called directly, it answers `404 no_route`) |
| GET | `/v1/checklist-items` | `?assignee=bot:<name>\|session:<id>` · `?status=<state>[,<state>…]` · `?open=1\|true\|0\|false` (planned, working, waiting, needs_you) | `{ items[] }` across every checklist, in header order then item order — each item as above plus `checklistId`, `checklistTitle` (its `n` is its number in that checklist). A filter sent with any other value — empty included (`?open=tru`, `?status=`) — → `400 bad_request` |
| DELETE | `/v1/checklists/:checklist/items/:item` | | `{ checklist }` |

The three gap routes (`turns`, `loops`, `usage`; MCP `read_turns`, `list_loops`, `get_usage`) are code in `ControlApiService.readTurns`·`listLoops`·`getUsage`, wired in `index.ts` from `ConversationService`, `LoopManager` and `UsageTracker`. Tests: `t213-control-api-gap-unit.spec.ts` (no Electron), `t214-control-api-gap.spec.ts` (the app). Not on the phone: it holds no API token ([`0009`](../decisions/0009-phone-connection-second-server.md)).

A session carries `aiControlled`, `controlledBy`, `connectedAt` (both `''` when unmarked),
`screenPartial` and `openedBy` (see [Caller sessions](#caller-sessions-x-caller-session)).

Status codes that carry meaning: `409 disconnected` (the session was released during a wait, or it was released or its terminal
replaced after the input was received and before it was sent — see [Input and release](#input-and-release)),
`404 not_found`, `409 awaiting_input` (a question is on screen), `409 screen_behind`
(the app cannot read the screen now — [below](#a-screen-that-is-behind)), `409 not_started`,
`403 not_ai_registered` / `409 has_sessions` (unregistering a workspace).

### Input semantics

- `text` then, after a delay that grows with length, Enter — agent TUIs read a fast Enter as part
  of a paste. `submit: false` types without Enter.
- When the program draws an input box (Claude Code: rows between the last two `─` rules), the API
  checks that Enter emptied it and presses Enter again, up to twice, 3s apart. Under heavy load a
  long prompt once stayed typed-but-unsent. An extra Enter on an empty box does nothing. If it is
  still there, `open` answers `promptSent: false` with a note.
- A question that covers the draft after Enter can make the result ambiguous. The API returns
  `409 outcome_unknown` with `written: true` and withholds another Enter. Claude and Codex slash
  commands can open their own selection panels. For ordinary text, seeing the exact draft at
  idle before Enter and then an empty composer with a new working indicator confirms submission.
  The app can also verify the exact text of a fresh user turn in the same local conversation after
  Enter. It cannot use a remote clock for this check.
- A session in another Mac's terminal host whose connection brought nothing for 10 seconds after a question is refused:
  `409 remote_disconnected`, also while another ssh to that Mac answers. `written` is `true` when the text was already
  typed and only its Enter was held back. It ends as soon as anything is heard on it again, or a new connection is up.
- A session in another Mac's terminal host: behind text and its Enter that host is asked, and has 3 seconds to answer
  (not for `keys` alone, nor over ssh and tmux, where there is none to ask). Without an answer, or when the connection
  dropped meanwhile, the answer is `409 outcome_unknown` with `written: true` and no other Enter is pressed: the unchanged
  screen does not say whether the text got there. Over a link that takes more than 3 seconds there and back, text that
  went in is answered this way too. Do not send it again: it may go in once that Mac is back, and it is on record as
  sent by its caller. If that Mac is back and the text is still in the input box, press Enter only.
- Anything sent within 600ms of an `escape` key waits out the rest: a terminal reads ESC plus a
  quick character as Alt+character, and the text vanished. Two `escape`s in a row stay fast.
- Multi-line text becomes one bracketed paste when the program enabled bracketed paste (Claude
  Code does), otherwise each newline is sent as Enter. With bracketed paste enabled, Codex also
  receives a single line of 200 or more UTF-16 code units as one paste. A folded paste in the
  composer still counts as input.
- OpenCode gets bracketed paste even for a single line when enabled.
  A one-line shell command starting with `!` requires an empty composer and no pending question.
  The app types only that first character and pastes the command. Multiple lines go in one paste.
  A folded paste can gain a trailing space in OpenCode 2.5.1. Without bracketed paste the API withholds
  multiline input and text that starts with a digit or `!` after whitespace.
  In a terminal on this Mac, when the app sees one of OpenCode's pickers over its input (commands, models, sessions, the
  actions of a message), text is refused with `409 awaiting_input`, `written: false` and `windowOpen: true`. Close it with `keys: ["escape"]`, then send again. When
  one opens or a mouse button is used between the text and its Enter, that Enter is not pressed: `409 outcome_unknown`
  with `written: true`, and the text stays in the input. `force: true` still types into one that was already open.
  Text sent right after a click or a key in OpenCode's terminal waits until that shows on the screen, 1.5 seconds at
  most. When someone clicks or types there after the call arrived, or another conversation opened during that wait,
  nothing is typed: `409 input_busy` with `written: false` and `terminalUsed: true`. Send it again.
- `keys` run after `text`: a single character, or `enter escape tab shift-tab backspace space up
  down left right shift-left ctrl-c ctrl-d ctrl-l ctrl-u`. Use `shift-left` to open a queued Codex question
  while the agent is working. Read the screen again before choosing an answer.
- Input goes through `CLISessionTracker` like typing, so a typed `claude` still gets `--session-id`.

### A screen that is behind

What the app types is decided by its copy of the screen (the mirror). When the copy has not caught up with the terminal,
nothing is typed: `409 screen_behind` with `written` — `false` when nothing was typed, `true` when the text was typed and
its Enter was not pressed. That holds for text, `keys`, a new session's prompt, a bot's wake, an Autocron run, a Loop's prompt and
connecting a conversation; `refuseDraft` on a close answers it too, and `close-owned-work` answers `unsafe_close`. When
the copy stops following after Enter was pressed, the answer is `409 outcome_unknown` with `written: true`: it may have
gone in, so do not send it again before looking.

**What to do: a person looks at the terminal itself and goes on there.** Do not repeat the call with `force: true`: it types
without looking, into whatever the terminal shows now — Enter may approve something nobody read — and a text sent with
its Enter that way is answered `outcome_unknown`. A busy terminal is not
refused: the app waits as long as the copy moves, and gives up after a second in which it did not. The Chat keeps a
refused message in its box or queue and says the same, with a way to the Terminal.

### Input and release

A release stops every input to that session received before it and not yet sent, whether it is being typed or waiting its
turn, whether or not it passed `controlledOnly` (a Chat message takes the same turn and stops too), and whether or not
the session carried the AI mark: nothing more is written, automatic Enter and its retries included. The call returns 409
`disconnected`, saying that the session was released after the input was received — another call may have put the AI mark
back since, which does not revive the input. The body carries `written`: `false` when nothing was typed, `true` when
part of the input was. A prompt that had already left the input box when the release came is sent: that call succeeds.

Closing or removing the session stops them the same way, so nothing reaches a session opened later under the same id
(sessions shown from another Mac keep theirs). The call then returns 409 `disconnected` when such a session is there,
404 `not_found` when none is.

Input also belongs to the terminal the session had when it was received. When another one takes its place without a close
(the host restarted, or ended the shell and started one again under the same id) and this Mac attaches to it, input
received before that gets 409 `disconnected`, with a message that names both causes. That includes new input sent after
the old terminal ended and before the next one is attached: `written` is `false`, and sending it again once the terminal
is there types it. A read with `controlledOnly` under way then gets the same code, and the session is no longer the work
of whoever opened it (`openedBy` is null, `close-owned-work` answers 409 `unsafe_close`). The same terminal attached to
again, however long the host was away, changes none of this. A session's first terminal is waited for as before.

Input is never put aside for a terminal that is to come, and each part of it is written once. When the terminal does not
take it (its connection is away, or its shell is starting again), the call answers 409 `not_started` right away and
nothing of it is typed later, also when the same terminal comes back: by then a question may be on screen, or someone may
have changed the text. `written` tells whether part of it was typed, as it does with the 409 `remote_disconnected` of a
host that is away or dropped after the call began to type. A loop job in the same place is recorded as failed. The Chat and session
notices do not type a message again on their own after `written: true`: it is kept as not submitted, or as left.

While this app starts a session's shell again on another Mac and its command (the agent) is not running yet, text, keys,
a Loop's prompt and Autocron's get 409 `agent_starting` with `written`: send again in a few seconds. It ends once the
agent is seen there, the command is not typed or ended, the person types, or after 20 seconds. `POST /v1/crons/:cron/run`
answers the same 409 (the run is in its history as `failed`). An agent with no conversation yet
(Codex and OpenCode get one with their first message) counts as seen when the command in front is the one that was typed.
A session without a command, or whose command does not run an agent's program as far as this Mac knows, is never refused. Over ssh + tmux the same holds when the host starts the command anew (not when it reattaches to a tmux session that still runs): there it ends once the agent has drawn its input or a question. A Chat message waiting its turn stays queued and goes once the agent is there.

Text already typed stays in the input box, unsubmitted; the app neither presses Enter nor clears it. An input received
**after** the release is a new request and is typed, so without `controlledOnly` it lands behind that leftover text and
its Enter submits both. After `written: true`, read the screen before sending again.

### Showing a session costs the user's caret

`focus` (and `/focus`) switches which session the app displays. The window is never raised, but the
switch itself has a price that cannot be engineered away: a terminal inside a hidden container is
blurred by the browser, so whatever the user was typing in loses the caret. Measured 2026-09-25.

So `focus` defaults to false, and the app makes sure the **newly shown session does not pick the
caret up**, on its terminal or its Chat — otherwise the user's next keystrokes would land in the agent's
prompt. It gets the caret once the user picks it. Use `focus` only when the user asked to watch.
`t16-api-focus.spec.ts` holds both halves for a terminal, `t1516-api-focus-chat.spec.ts` for the Chat and for a page tab in front.

### Opening with a prompt

Session notices wait for the first prompt. If the caller needs to handle startup itself, it can open
with `deferNotices: true` and no `prompt`. Notices wait until the same client and caller finish their first
`/input` request that submits nonblank text, including a refusal. Keys for a startup question leave the
wait in place. Release, terminal exit or replacement, close and app restart clear the wait. The wait for
a missing caller or an unacknowledged handover expires after five minutes. The app never resends the prompt.
Opening without either field keeps the usual notice schedule.

Claude Code takes `prompt` **with its start command**, from a file (decision
[0033](../decisions/0033-first-prompt-goes-in-with-the-start-command.md)); nothing is typed into its screen. `/v1/health`
`features` names each agent that does: `first-prompt-in-command:<agent>`.

- `promptSent: true` — the agent took it.
- `promptSent: false`, **`promptPending: true`** — it is not in yet and goes in by itself, usually after a startup question
  (`session.awaitingInput`) is answered with `keys`. **Do not send it again.** If the same caller does, `/input` answers
  `submitted: true` with a `note` and types nothing — once, until two minutes after it went in.
- `promptSent: false` with only `note` — it certainly did not go in: the agent or its terminal ended. The app does not type it again.
- A release cannot take back a prompt already given: it stops only one still to be typed.
- When it went in: the first turn of `GET /v1/sessions/:id/turns` has the time in `ts` and the opener in `via`.

Otherwise — another agent, a command the app cannot read to its end, a prompt starting with `/` or `!`, a remote session, a
bot — `prompt` is typed. It is sent only when the start command is running (the shell has a child process), Claude says it
is ready (its SessionStart hook, or `idle` in its registry) or the screen has then been quiet for 2s, and no question is showing. With Claude's idle input box on screen «quiet»
is the screen not changing, its seasonal snow left out (`rowsWithoutSnow`); anything else must print nothing. Otherwise
`promptSent: false` and `note` says why — typically Claude Code asking whether to trust a new folder.

A release after the session opened, while the program starts or while the prompt is typed, stops the prompt too. The call
still answers with the open session, so do not open it again: `promptSent: false`, and `promptRefused`
`{ status: 409, code: "disconnected", message, written }`. The release is the answer also when the terminal did not start,
the program did not finish starting or a question is showing: without `promptRefused`, those three were not a release.

Every other refusal of the prompt answers the same way, with the `status` and `code` that `POST /v1/sessions/:id/input`
would give — `not_started`, `agent_starting`, `remote_disconnected`, `awaiting_input`, `exited`, `too_large`: the session is
open, so the call never answers with an error that leaves its id out. With `written: true` the prompt is in the input box, or
its Enter already went in and could not be confirmed: read the screen before sending anything, or it may go in twice. A session closed meanwhile is 404 `not_found`.

## MCP

`POST /mcp`, JSON-RPC 2.0, stateless, `application/json` responses; `GET` → 405. Protocol versions
2024-11-05 … 2025-11-25 are echoed. Tools: `get_chat_visibility`, `set_chat_visibility`, `preview_chat_visibility`, `list_hide_rules`, `get_hide_rule`, `add_hide_rule`, `update_hide_rule`, `remove_hide_rule`, `list_workspaces`, `list_templates`, `list_sessions`,
`open_session` (with `folder`, `session_folder`, `ephemeral`), `send_input` (with optional `wait_seconds`), `wait_for_idle`, `read_output`, `read_turns` (`session_id`, `limit`), `list_loops`, `create_loop` (`project`, `prompt`), `start_loop` (`loop`, `prompt`, `restart`), `remove_loop` (`loop`), `get_usage`, `list_plugins`, `plugin_log` (`plugin_id`, `lines`), `plugin_feedback_list` (`plugin_id`, `open_only`), `plugin_feedback_working` (`plugin_id`, `feedback_id`), `plugin_feedback_done` (`plugin_id`, `feedback_id`, `note`), `plugin_install` (`folder` or `repo`, including a GitHub subfolder link in `repo`), `plugin_restart` (`plugin_id`), `plugin_set_enabled` (`plugin_id`, `enabled`),
`focus_session`, `rename_session`, `set_session_pin` (`session_id`, `pinned` boolean), `set_session_labels` (`session_id`, `role`: string or null, `tags`), `release_session`, `close_session` (optional `hand_to`, returns `result.isError: true` and `input_busy` for a draft unless `force: true`. Older versions and REST `DELETE` close by default), `list_session_folders`, `create_session_folder`, `rename_session_folder`, `delete_session_folder`, `move_session_to_folder` (`session_id`, `folder`: string or null), `list_session_relations`, `add_session_relation` (`session_id`, `child_id`), `remove_session_relation` (`session_id`, `other_id`), `fork_session` (`session_id`, `scope`, `message`, `quote`, `turn_index`), `unregister_workspace`, `list_hosts`, `check_host` (`host`), `add_host` (`name`, `target`, `default_cwd`, `enabled`, `claude_account`: `none` · `aswap` · a name, `runs_cli_manager`), `update_host` (`host` + the same, and `runs_cli_manager`), `remove_host` (`host`), `host_api` (`host`, `method`, `path`, `body` — another Mac's API), `sessions_from_other_macs` (`enabled` to set, none to read), `claude_account_on_this_mac` (`account`: `none` or a name; none to read), `get_settings`, `update_settings` (`settings`), `list_quick_replies`, `add_quick_reply` (`text`, `color`, `index`), `update_quick_reply` (`reply` + the same), `remove_quick_reply` (`reply`), `list_keyboard_shortcuts`, `set_keyboard_shortcut` (`action`, `modifiers`, `code`), `reset_keyboard_shortcut` (`action`), `bot_webhooks`, `inbox_notify`
(`kind`, `text`, `url`, `session_id` — or the caller header), `inbox_list` (`unread_only`), `checklist_list` (`status`, `project`, `tag`),
`checklist_create` (`title`, `items` — as in `checklist_add_items`, `starred`, `tags`, `due`, `project`), `checklist_update` (`checklist`, `title`, `starred`, `tags` — [] clears, `due`, `project` — null clears),
`checklist_add_items` (`checklist`, `items` — strings or `{ text, assignee?, done_means?, due? }`), `checklist_check` (`checklist`, `item` — number from 1 or id, `done` default true; answers
"<title>: 2/5 checked."), `checklist_set_item` (`checklist`, `item`, `assignee`, `status`, `done_means`, `wait`, `due`), `checklist_ask`
(`checklist`, `item`, `text`, `replies` — makes it needs_you; the caller is recorded), `checklist_answer` (`checklist`, `item`, `text`),
`checklist_mark_read` (`checklist`, `item`, `read` default true, `item_id`, `ask_id`),
`checklist_items` (`assignee`, `status` list, `open`), `checklist_remove_item`, `checklist_remove`, `bot_list`, `bot_create` (`name`, `soul`, `command`),
`bot_set_profile` (`name`, `display_name`, `picture_path` — a PNG or a GIF; null takes one out), `bot_picture` (`name` — its type, size, frames and file), `bot_wake` (`name`, `prompt`), `set_session_bot` (`session_id`, `bot`: string or null), `bot_memory_tidy` (`name`, `draft`, `dry`), `bot_memory_undo` (`name`). The Browser tools (`browser_*`, [Browser](#browser)), the notice tools ([Notices](#notices)) and `list_agent_conversations`·`connect_agent_conversation` are listed in their own sections. `checklist_answer` answers `{ checklist, wake }`. The server instructions ask a coordinating agent to keep its plan
in a checklist and check items off as they finish, to give items to a bot or a session and put a needs_you question there, and to call `fork_session` when the user explicitly asks to split a conversation. Domain errors come back as tool results with
`isError: true` so the model can read them; screen results are plain text, not JSON.

## MCP 없이 쓰기 (REST + 셸)

MCP 를 설정하지 않아도 쓸 수 있다. 주소와 토큰은 발견 파일에서 읽는다.

```bash
URL=$(python3 -c "import json,os;print(json.load(open(os.path.expanduser('~/.climanager/control-api.json')))['url'])")
TOKEN=$(python3 -c "import json,os;print(json.load(open(os.path.expanduser('~/.climanager/control-api.json')))['token'])")
H=(-H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json')

curl -s "${H[@]}" "$URL/v1/templates"                                     # 무엇을 실행할 수 있나
curl -s "${H[@]}" -d "{\"path\":\"$PWD\",\"template\":\"claude-code\",\"prompt\":\"fix the failing test\"}" \
     "$URL/v1/sessions"                                                   # 열기 (session.id 를 받는다)
curl -s "${H[@]}" -d '{"timeoutMs":300000}' "$URL/v1/sessions/$ID/wait"    # 끝날 때까지 기다리기
curl -s "${H[@]}" -d '{"keys":["down","enter"]}' "$URL/v1/sessions/$ID/input"   # 질문에 답하기
curl -s "${H[@]}" -X DELETE "$URL/v1/sessions/$ID"                        # 닫기
curl -s "${H[@]}" -X DELETE "$URL/v1/workspaces/$WS"                      # API 가 등록한 폴더를 사이드바에서 해제
curl -s "${H[@]}" -H "X-Caller-Session: $CLIMANAGER_SESSION_ID" \
     -d '{"kind":"login","text":"Sign in to Aside, then tell me","url":"https://example.com/login"}' \
     "$URL/v1/inbox"                                                      # 사람 손이 필요할 때 — 앱 인박스로
curl -s "${H[@]}" -H "X-Caller-Session: $CLIMANAGER_SESSION_ID" \
     -d '{"title":"v1.24 release","project":"CLImanger","due":"2026-11-03","items":["Build","Publish"]}' \
     "$URL/v1/checklists"                                                 # 계획을 헤더 체크리스트로
curl -s "${H[@]}" -d '{"done":true}' "$URL/v1/checklists/v1.24%20release/items/1"   # 1번 항목 체크
```

`/tmp`·워크트리처럼 한 번 쓰고 버릴 폴더는 열 때 `"ephemeral": true` 를 주면 마지막 세션이
닫힐 때 등록도 같이 사라진다.

에이전트가 쓸 때는 **HTTP 상태 코드로 분기**한다: `409 awaiting_input` 은 화면에 질문이
있다는 뜻이므로 텍스트 대신 `keys` 로 답하고, `409 disconnected` 는 기다리는 도중, 또는
입력을 접수한 뒤 다 보내기 전에 세션이 release 됐거나 그 터미널이 새것으로 바뀌었다는 뜻이므로 사용자가 다시 시키기 전에는 그 세션 사용을 멈춘다. `wait` 의 `timedOut: true` 는 실패가 아니라
"아직 실행 중"이다.

## 요청 하나가 도는 길

```
클라이언트            앱(단일 프로세스)                                 사용자 화면
  | POST /v1/sessions   ControlApiServer
  |-------------------> 토큰·Host·Origin 검사
  |                     ControlApiService
  |                      +- 폴더 -> 워크스페이스 해석(없으면 등록)
  |                      +- 세션 기록 저장 (electron-store, aiControl)
  |                      +- control-api-session 브로드캐스트 -----------> 사이드바에 녹색 세션
  |                                                                       TerminalView 마운트
  |                     TerminalManager <--- terminal-create -------------+
  |                      +- node-pty spawn -> zsh --login -> 템플릿 명령
  |  (응답은 pty 가 생긴 뒤)
  |<--------------------
  |                     pty 출력 --+--> 4ms 배칭 -> 렌더러 xterm (사람이 보는 화면)
  |                                +--> TerminalMirror (headless xterm, 모든 터미널 — 화면 읽기·히스토리)
  | POST .../input      ControlApiService -> TerminalManager.writeInput
  |-------------------> (CLISessionTracker 를 거치는, 사람 타이핑과 같은 경로)
  | POST .../wait       200ms 간격으로 mirror 를 보고 busy/idle 판정 -> 화면 한 장 반환
  |<--------------------
```

- 네트워크는 루프백 한 홉뿐이고 앱 밖으로 나가는 트래픽은 없다.
- pty 를 만드는 주체는 **렌더러**다(기존 세션 생성과 같은 경로). 그래서 세션 열기는 창이
  살아 있어야 성공하고, 아니면 `terminalStarted: false` 로 알려 준다.
- 읽기 경로는 렌더러와 **독립**이다. 창을 숨겨도, 다른 세션을 보고 있어도 화면을 읽을 수 있다.

## 비용 (2026-09-23 실측, `scripts/bench-control-api.mjs`)

| 언제 | 무엇을 쓰나 |
|---|---|
| API **꺼짐** | 서버·타이머 없음. 미러는 히스토리용으로 항상 있다(아래 줄의 파싱 비용·메모리, 0008) |
| API 켜짐, AI 세션 없음 | 대기 중인 소켓 하나. 폴링 타이머 없음 |
| AI 세션 1개 | 화면 미러가 출력을 한 번 더 파싱 — 5~7µs/청크(23~28MB/s). 실제 Claude 세션이 평균 0.5KB/s, 피크 4KB/s 를 내므로 **CPU 0.002%(피크 0.015%)**, 메모리는 스크롤백 2000줄을 가득 채웠을 때 힙 0.86MB + 줄 버퍼(폭에 비례) — RSS 80열 약 2.5MB, 200열 약 8MB(2026-10-13 재측정) |
| `wait` 가 떠 있는 동안 | 200ms 마다 화면 1장 검사 30~60µs → **0.03%** |

비교용: 같은 머신에서 포트 모니터는 포트 11개일 때 CPU 약 7%다(루트 `AGENTS.md`).

미러는 API 와 상관없이 **모든 터미널에 pty 생성 시점부터** 붙는다 — 렌더러가 죽거나 창을 다시 열어도
화면을 되살리는 히스토리 원본이기 때문이다([0008](../decisions/0008-terminal-history-lives-in-main.md)).
예전에는 서버가 살아 있는 동안에만 붙였다(`startMirroring`/`stopMirroring`, 삭제됨). 스크롤백 2000줄은
`read --tail` 이 돌려줄 수 있는 최대 줄 수이자 복원되는 히스토리 길이다.

## Renderer contract

Main broadcasts `control-api-session` (`ControlApiSessionEvent`: `opened` / `updated` / `closed` /
`focus` / `workspaceRemoved`). The store is already updated when it arrives; `App.tsx` mirrors it into
React state. `opened` carries `workspace` when the folder was just registered and `folder` when a
sidebar folder was just created for it. `workspaceRemoved` also fires when the **user** closes the
last session of an ephemeral workspace (`remove-session` IPC) — the renderer drops the workspace the
same way as a sidebar delete.
(The `control-api-masters` channel and `get-control-api-masters` went with the crown — decision 0020.)
IPC: `get-control-api-state`, `set-control-api`, `regenerate-control-api-token`,
`control-api-release-session`.
The inbox has its own channel `inbox` (the whole list on every change) and `get-inbox`, `mark-inbox-read`,
`mark-inbox-all-read`; `hooks/useInbox.ts` holds it in one module-level store, so each sidebar row reads it
without its own IPC listener. Checklists likewise: channel `checklists` (the whole list in header order on every change)
and `get-checklists`, `create-checklist`, `update-checklist`, `remove-checklist`, `add-checklist-item`,
`update-checklist-item`, `remove-checklist-item`, `set-checklist-item-work` (assignee · status, through `ControlApiService`
so the checks are the API's) and `answer-checklist-item`; `hooks/useChecklists.ts` holds it the same way.
