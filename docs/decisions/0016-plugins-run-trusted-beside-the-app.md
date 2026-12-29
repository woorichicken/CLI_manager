---
description: When adding, installing, running or drawing a plugin (Settings › Plugins), changing what a plugin's server process or panel may reach, the `climanager-plugin:` scheme, or how a plugin is shared and updated
authority: Rationale for running a person's chosen plugins as trusted code in a process beside the app, drawn in an isolated frame, shared from a pinned Git commit
status: active
owner: maintainer
last-reviewed: 2026-12-23
---

# 0016. Plugins run trusted beside the app, drawn in an isolated frame, pinned to a commit

## Context

The person asked for plugins the way Paseo has them (paseo.sh/docs/plugins, read 2026-11-24 and 11-29): someone else's code that
adds a screen or an `@` menu group, shared like a skill. Paseo runs a plugin's server code as a child of its daemon with the
user's rights — "trusted, unsandboxed" in its own words — and leans on a global switch (off by default), a reviewed registry
pinned to a commit, and a "where your data goes" note.

The first recommendation here was a wall: commands that print JSON, a frame with no network, a token scoped to some sessions.
The person's answer: *the code runs on my own computer anyway*. That holds. A skill's scripts, `statusCommand` (a login shell,
`statusCommand.ts`), brew and npm packages already run with the same rights, and nobody walls them. What a plugin adds that
those do not is three accidents, not a new trust boundary:

1. The terminals live in the main process (`TerminalManager`). Code loaded into main shares a crash and an event loop with
   every PTY — a plugin's busy loop would freeze typing.
2. A plugin that updates itself changes under the person without them seeing it.
3. The window's renderer holds `window.api`, which types into any terminal. A panel drawn there could type into a session by
   mistake (or by a bug), not only by intent.

## Decision

- **Trusted code, chosen by the person.** A plugin is a folder with `climanager-plugin.json`. Nothing installs itself; nothing
  runs until the person turns on the global switch (Settings › Plugins, off by default) and the plugin's own switch. With the
  global switch off there is no process, timer or listener for plugins.
- **The server runs in its own process, never in main.** `server` in the manifest is a JavaScript (or type-strippable
  TypeScript) file. The app starts it with its own executable as Node (`ELECTRON_RUN_AS_NODE=1`) — no `node` on `PATH` is
  needed, which a Finder launch would not have. It has the user's rights, like Paseo's: files, processes, network. It does not
  get the Control API token; it may read the discovery file like any other process the person runs. It talks to the app over
  stdin/stdout, one JSON object per line (`id` + `method` + `params` → `id` + `result` | `error`).
- **A crash restarts it, three times a minute.** The fourth exit inside 60 seconds turns the plugin off, and Settings › Plugins
  shows why and the last lines it printed. Turning it on again starts the count over.
- **The panel is drawn in an isolated frame on a custom scheme**, `climanager-plugin://plugin/<token>/<file>` — the same kind of
  frame as a report (0013): `sandbox="allow-scripts allow-forms allow-modals"` without `allow-same-origin`, the same flags in a
  `Content-Security-Policy: sandbox` header, so the page has an opaque origin and `parent.api` throws. Its sources are its own
  folder. It reaches the app only through a bridge the frame's host keeps: a message from that frame's window may call **its own
  plugin's** server methods, nothing else. The plugin id comes from the frame the host made, never from the message. No terminal
  input, no session list, no `window.api`.
  The same frame may also fill the session area as a tab in the main tab row (review 11-30: "a header button and a tab
  screen" — the person is taking Loop and the other separate windows into tabs, so a plugin gets no window of its own; the
  window tried on 11-29 was removed). It stays in the main window, under its frame guard; the tab closes when the plugin can
  no longer show a panel.
- **Network is warned, not walled.** A manifest lists where its data goes (`network`: origins). The install and update screens
  show them first, in a warning the person must accept; the panel's `connect-src` allows exactly those (https, or http on
  `localhost`/`127.0.0.1`). The server is not limited — it is a Node process — so the list is a disclosure the person reads, as in
  Paseo's registry.
- **Shared like a skill: a folder, or `owner/repo@commit`.** A folder is used where it is and never deleted on remove. A GitHub
  plugin is cloned with the person's own `git`, checked out at one commit, and copied without `.git` into the app's data folder.
  Before it is kept the person sees the manifest, the warnings, and the files (on an update, the diff from the commit they have);
  nothing is kept unless they approve, and a failed install throws the candidate away and leaves the old commit. No
  `npm install`, no build, no lifecycle script runs on install — a plugin ships what it runs.
- **Overlap is decided as Paseo does.** Ids are unique (a second install of the same id is refused). Rows never compete for a
  name, so the `@` menu's order is about sight: the app's Sessions first, then plugins' groups in install order, then Files (a
  folder search lists up to 30, which would push a plugin's rows out of view). A plugin's answer that takes longer than 1.5 s, throws,
  or is not the documented shape is skipped for that keystroke; the menu never waits for it. A `requires.climanager` range the
  app does not meet keeps the plugin off, with the reason shown.
- **Plugin panels stay on the Mac.** The phone's Chat box has the menus of the Mac it is connected to (2026-12-23 amendment
  below), and the phone can read the app's Usage list (2026-12-27 amendment below).

## Amended 2026-12-06 — Plugin log API and panel error forwarding

During plugin development an agent could not read a plugin's server log or panel errors without the person copying them out of Settings › Plugins.

- **Panel errors go to the same 200-line log (`[panel] …`).** The panel bridge (`pluginPanel.ts`) listens for `console.error`, uncaught exceptions (`error`) and `unhandledrejection` and posts a `clim-plugin-log` message to the host window (rate-limited to 20 lines/sec, with a single summary line for suppressed bursts), stripping the `climanager-plugin://plugin/<token>/` prefix so the ephemeral frame token never enters the log. The host binds the message to the frame's own `pluginId` (never from message data). Sandbox flags (`allow-scripts allow-forms allow-modals`, no `allow-same-origin`) and CSP stay unchanged; the panel still cannot call another plugin, read logs, or touch `window.api`.
- **Read-only Control API for logs.** `GET /v1/plugins` lists installed plugins with their state, reason and buffered line count (no raw logs); `GET /v1/plugins/:id/log` (and MCP `list_plugins` · `plugin_log`) returns the unified server + `[panel]` log passed through `maskSecrets` (`maskSecretLines`, `joinLines: false`, masking before any `?lines=` slice). It follows the same Control API bearer-token, Host and Origin gates (0005), works while a plugin is crashed or off, and adds no phone route (0009).

## Amended 2026-12-06 — Panel feedback: the bridge gains `feedback.open`

People making a plugin had no way to point at a spot in its panel and leave a line for the agent fixing it: the app's feedback
widget cannot reach into the frame (another origin), and its reports go to CLI Manager's own collector, not to the plugin's author.

- **The app owns the whole flow** — the header button, picking, the one-line sheet, storage and the API. An author writes nothing
  (or `"feedback": true` / `false` in the manifest, or `window.climanager.feedback.open()` on its own button).
- **The bridge grows by one call, `feedback.open()`, and one message name (`clim-plugin-feedback`).** The frame may ask the window
  to open feedback and, while the window asks it to pick, report the element under the pointer (rectangle, CSS path, text). It
  cannot save, list or change feedback; the window binds every message to the frame's own plugin and caps what it reads. Nothing is
  added to the page while picking (the window draws the boxes), so the selector matches what the author sees.
- **Kept on this Mac, outside the plugin's folder**: `userData/plugin-feedback/<id>/` (0700 folders, 0600 files). The frame cannot
  read it; the plugin's server is not told. The person's line is kept as written; the log snapshot is masked when saved and the
  words are masked again on the way out of the Control API.
- **On by default only for a folder plugin** (one I make or keep editing). A GitHub pin is off unless its manifest turns it on —
  feedback on someone else's plugin has nobody to read it.
- **Agents read and answer over the Control API** (`GET /v1/plugins/:id/feedback`, `POST …/:fid/working`, `POST …/:fid/done`
  with a note; MCP `plugin_feedback_list` · `plugin_feedback_working` · `plugin_feedback_done`), with the same token, Host and Origin
  gates (0005) and no phone route (0009 — the phone has no plugins yet). Done stays done until the person reopens it.
- Sandbox flags and CSP do not change.

### Amended 2026-12-21 — agents ask for installs, people approve them

An agent making a plugin could not install it or restart it without the person working Settings › Plugins (requested by the person).
`POST /v1/plugins/install` (`folder` or `repo`) opens the existing approval dialog with «An agent asked …» and answers `202
awaiting_approval`; the install still happens only on the person's Install. A route that installs without the dialog was rejected:
a plugin's server runs with the person's rights, so the Control API token alone must not be enough to run new code.
`POST /v1/plugins/:id/restart` · `enable` · `disable` act on plugins already approved. MCP `plugin_install` · `plugin_restart` ·
`plugin_set_enabled`. Same token, Host and Origin gates (0005); no phone route (0009).

## Amended 2026-12-27 — One Usage list on the Mac and phone (0a08f325)

The phone showed Codex twice when both the app and agent-swap had a reading. The Mac bar could miss the active
Claude account altogether. A plugin can now supply [usage numbers](../architecture/plugins.md#usage) for both views.
The app checks the reply and draws the list. The phone still reads only the app's numbers and their labels through
[0009](0009-phone-connection-second-server.md). It gets no plugin page, bridge or choice of method.

Main asks the first enabled provider in install order. Using one whole answer avoids mixing accounts from different
providers. If it fails, keep its last answer in memory and show its age and the failure. Until the first good answer,
or without a provider, keep the direct `aswap list --json` reader and fill missing services from `UsageTracker`.
This keeps the accounts visible on a Mac where the app was updated before the plugin was installed.
When the direct Claude rows show only status messages, append the tracker's windows in their own row.
The tracker cannot tell which account those numbers belong to.
An account that needs attention can have no current numbers. Keep its name and non-`ok` status in both lists
and on the bar for the active account. During an outage the lists retain the last reading with its timestamp.
The bar has no timestamp, so it drops expired windows to avoid showing an old limit as current.

Only an enabled provider warrants a periodic read for the visible bar. Without one, the bar follows the tracker and
only opening or refreshing a list can start the login shell. Alerts, `/v1/usage` and remote sessions' Follow aswap
keep their own inputs. Revisit the direct reader when people who rely on its account list have a replacement on every Mac.

The bar asks every five minutes. A slow agent-swap reading can finish after the reply deadline and leave the
one-minute cache before the next request. On a failure or deadline the plugin can return a successful reading
up to 30 minutes old with its original timestamp. The app's last-answer notice still applies when the plugin
returns an error.

## Consequences

- A plugin can do anything the person's account can. The switch, the commit pin and the warnings are what keep that a choice;
  the frame keeps the panel from typing into a terminal by accident, not from a determined plugin (its server can open the
  Control API's discovery file).
- A plugin's panel calling a web API directly depends on that API answering the `null` origin (CORS). Calls that need a key
  belong in the server, which holds the key where the panel cannot read it.
- Each enabled plugin with a server is one more process (an Electron binary as Node: 56 MB resident for the test plugin, T219).
  Quitting kills them at once (SIGKILL); a server must also end when its stdin closes, which is what it sees if the app dies.
- A plugin needs no build step from the app, so a TypeScript plugin with imports must ship its bundled output in the commit.
- Updates are by hand: Check for update compares the default branch's head with the pinned commit and shows the diff.

## Amended 2026-12-23 — the Chat menus on the phone

The person, 2026-12-23: 「플러그인들 보면 핸드폰에는 적용안된거 같은데」 and, offered the menus first and the panels later, 「일단 폰 june
둘다 원함」. The phone's Chat box opens the plugins of **the Mac it is connected to**: their groups in `@`, and a menu of
their own on `mentions.trigger`.

- **Two reads, no more.** `GET /api/phone/chat/<id>/plugin-mentions?q=&trigger=` is `PluginManager.mentions` with the stored
  session's name and folder (never the request's), and `GET /api/phone/plugin-triggers` the characters. The phone cannot
  call any other method of a plugin, list, install, restart or turn one on, and it has no panel.
- **The `@` names' doors** ([0010](0010-phone-reads-only-what-the-chat-names.md)): from the phone page only (403), a device
  that can type; a view-only device gets empty lists and no plugin is asked; a device disconnected while a plugin answers
  gets 401, and a session closed meanwhile 404, as one that is not there. A character no plugin may take asks nobody. The query is cut at 200 characters.
- **Masked.** The group's title, and each row's label, detail and the text a pick puts in the box, go through the phone's mask.
  A row's fields are masked as the plugin wrote them, before they are put on one line and cut. A row that holds something that
  looks like a secret is therefore sent with that part hidden, unlike on the Mac. A field over
  8,000 characters is only checked for being blank: it is sent hidden whole, or as empty when it is blank, and neither masked nor
  sent as written. The phone gets row ids made here from the plugin's, not the plugin's: the same row keeps its id when the rows
  come in another order, as long as the plugin gives each row an id of its own.
- **The set of characters is read again when the page is shown**, so a plugin turned on at the Mac needs no reload. If
  that read fails, what was known stays.

## Amended 2026-12-30 — one approval for the Macs the person selects

A person who trusts a GitHub plugin can approve the same commit on several Macs in [one group](0035-macs-in-one-group.md).
This Mac only remains the default, including when an agent opens the dialog. The person can also use Other Macs on a
GitHub plugin they already have. A new install must succeed here first. Folder plugins stay here.

The receiver calls the approving Mac back at its own registered destination. Only a live approval for this member can
answer once. Each member gets a separate number. The approving app keeps it in memory for at most 15 minutes and drops
it when the group changes or the app quits. The receiving Mac clones the repository itself, checks the full commit and
manifest id, and applies the usual file limits. Sign-ins, settings and plugin data stay on each Mac. A separate,
initially clear checkbox can turn plugins on there only when no other enabled plugin would start.

This keeps a Control API request alone from distributing new code to the group. Group members can already open terminals
on one another. This decision cannot prevent programs running with the person's rights from using ssh directly.
Revisit group approval if membership ever includes machines under different people's control.

For a group of 2, 5 or 10 Macs, opening a GitHub preview asks 1, 4 or 9 peers. Installing on every peer adds three
calls per peer if the first status read is final. With cached connections that totals 4, 16 or 36 ssh calls.
Before subfolder support, example combined JSON bodies were 1,419, 5,676 or 12,771 bytes respectively for 36-character ids, a 40-character commit,
`example/plugin` with id `sample`, app 1.0.0 and switches off. This excludes headers, discovery and Git traffic.
A pending install adds one call per further status read on that Mac. There is no background distribution.

## Amended 2026-12-30 — a GitHub plugin can occupy one subfolder

Several plugins can share a repository. A commit alone identifies the whole repository, so the approval also names
the folder containing the manifest. Each Mac checks the same folder, commit and plugin id and keeps only that folder.
An app that understands group installs but cannot confirm the folder is ineligible, even if the repository also has
a root manifest. Root installs still work between those versions.

Authors must keep the plugin self-contained. Copying shared files from a parent folder would extend the install
beyond the files the person approved. Check for update compares that folder's Git tree on the default branch with
the installed tree. Changes to a sibling plugin leave the pin alone while the pinned commit is available in the clone.

The folder travels in the existing approval. For groups of 2, 5 and 10 Macs, the call counts above stay the same.
For a new install on every Mac, `,"subfolders":true` adds 18 bytes to each hello request and 18 to its reply.
The two subfolder request names add 14 bytes together and `,"subdir":"plugins/calendar"` adds 28 bytes to the
approval. That adds 78, 312 or 702 bytes to the examples above.
Each Mac still clones the repository with its own Git login.

[Browse](0019-plugins-found-by-a-github-topic.md) continues to list repositories and install from the root.
Revisit discovery if authors need separate listings for several plugins in one repository.

## Reversal

- After a downgrade, 1.68.0 and the build from #757 ignore the saved subfolder when checking for updates. Both read
  the repository root, as does **Other Macs…** in #757. A root plugin with the same id can then replace the subfolder on update.
- ~~If plugins become common enough that people install ones they have not read, add a reviewed index (a repository with
  `index.json` and PR review, as Paseo's registry) before anything that installs from a search.~~ Superseded by
  [0019](0019-plugins-found-by-a-github-topic.md) (2026-12-02): plugins are found first by a self-published GitHub topic, unreviewed;
  the reviewed index moved to 0019's Reversal.
- If the phone should draw panels, decide it with 0009 — the phone's server would have to carry the bridge.
- If a plugin needs to change what a session sends or opens (Paseo's `before` hooks), that is a new decision: it would put a
  plugin's answer in the path of the AI Control API's input (0005), which this record deliberately does not.
