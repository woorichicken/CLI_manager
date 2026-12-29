---
description: When writing a plugin for CLI Manager, or changing the plugin contract (manifest fields, the server's JSON lines, the panel bridge, install and update)
authority: The plugin contract — manifest, server protocol, panel bridge, install and update rules
status: active
owner: maintainer
last-reviewed: 2026-12-23
---

# Plugins

Why it is built this way: [decision 0016](../decisions/0016-plugins-run-trusted-beside-the-app.md). Plugins run on the Mac.
The phone can read the app's [Usage list](#usage), and its Chat box has the menus of the Mac it is connected to (0016, amended
2026-12-23). Panels are on the Mac only (backlog 「폰 ↔ Mac 격차 — 플러그인 패널」).

For people writing a plugin: the public guide is [climanager.solhun.com/docs/plugins](https://climanager.solhun.com/docs/plugins), and the
`climanager-plugin` skill (public: `npx skills add woorichicken/skills@climanager-plugin -g`) scaffolds a folder and checks it
with this file's manifest rules. Its `manifest.test.mjs` compares its copy with `src/main/plugins/pluginManifest.ts`.
Track changes to that copy in [release todos](../release-todos.md).

A plugin is a folder with `climanager-plugin.json`. That file is a plain file at the top of the folder (no symbolic link) of at most 256 KB; anything else is refused at install, at preview and at start. It can have four parts, each optional:

| Part | What it does | Runs where |
|---|---|---|
| `server` | answers method calls (the `@` menu, the panel, Usage) | a process beside the app, the app's executable as Node 22 — your account's rights |
| `panel` | a page as a tab in the main tab row (the plugin's own header button — kept or hidden in Settings › Sidebar › Header buttons like the built-in ones; the header 🧩 menu's row; the split pane's tab button) or beside a session in split view (the row's side button). The tab covers the session area — the terminals keep their size underneath; it is not saved across a restart, and closes when the plugin goes off | a sandboxed frame on `climanager-plugin://` — opaque origin, no `window.api` |
| `mentions` | a group in the Chat `@` menu, or in the menu of its own `trigger` character; picking a row puts its `text` in the message box | answered by the server's `mentions.search` |
| `usage` | usage numbers for the Mac status bar and the list on both screens | the server answers `usage.read` and the app draws the results |

The plugin decides which parts it has: leave out `mentions` and it has no `@` group, leave out `panel` and there is no
panel. Nothing runs until Settings › Plugins is on (off by default) and the plugin's own switch is on.

## Manifest

```json
{
  "id": "todoist-todos",
  "name": "Todoist",
  "version": "0.1.0",
  "description": "Today's tasks in the @ menu and a panel.",
  "requires": { "climanager": ">=1.40.0" },
  "server": "dist/server.js",
  "panel": { "title": "Todos", "entry": "panel/index.html" },
  "mentions": { "title": "Todos" },
  "network": ["api.todoist.com"],
  "feedback": true
}
```

| Field | Rule |
|---|---|
| `id` | 2–40 of `a-z 0-9 -`, starting with a letter or digit. Unique among installed plugins |
| `requires.climanager` | `>=x.y.z`, `^x.y.z` or `x.y.z`. Not met: the plugin stays off and Settings says why |
| `server` | `.js` `.mjs` `.cjs` (or type-strippable `.ts`) inside the folder, no dot folders. No `npm install` or build runs — ship bundled output |
| `panel.entry` | an `.html` file inside the folder |
| `mentions` | needs a `server` |
| `mentions.trigger` | one character that opens this plugin's own Chat menu instead of `@`: `&` `%` `+` `=` `^` `;` `\|`. Absent or `@`: the `@` menu. Anything else is refused with the reason — see «Triggers» |
| `usage` | `{ "title": "agent-swap" }` requires a `server` and a nonempty title (up to 40 characters). Set `requires.climanager` to `>=1.65.0` for a usage plugin |
| `network` | where the plugin's data goes: `host` (= https) or `https://host[:port]`, or `http://localhost` / `http://127.0.0.1[:port]`. Shown before install; the panel's `connect-src` |
| `feedback` | `true` or `false` (anything else is refused). Absent: on for a plugin installed from a folder, off for one pinned from GitHub — see «Panel feedback» |

## Server: one JSON object per line

The app writes `{"id":1,"method":"…","params":…}` to stdin; answer on stdout with `{"id":1,"result":…}` or
`{"id":1,"error":{"message":"…"}}`. Anything else on stdout, everything on stderr, app lifecycle notices (`[app] …`),
and errors forwarded from the panel frame (`[panel] …`) share the plugin's log (last 200 lines, 500 chars per line —
shown in Settings and readable over the Control API via `GET /v1/plugins`, `GET /v1/plugins/:id/log`, MCP
`list_plugins` and `plugin_log`, with log lines passed through `maskSecrets`).

| Method the app calls | Params | Answer |
|---|---|---|
| `mentions.search` | `{ query, session: { id, name, cwd } \| null }` | `[{ id?, label, detail?, text? }]` — at most 8 used, one line each, `text` defaults to `label` (300 chars) |
| [`usage.read`](#usage) | `{}` | `{ readAt, services }` within 15 seconds |
| anything else | what the panel sent | what the panel gets |

- A plugin with `"trigger": "&"` is asked only while `&` is typed (at the start or after a space), never for `@`; its menu holds the
  plugins on that character, in install order, and nothing else (no files, no sessions). Several plugins may share one.
- `mentions.search` gets 1.5 s; a late, failing or misshapen answer leaves the group out for that keystroke.
- A panel call gets 15 s.
- Environment: `CLIMANAGER_PLUGIN_ID`, `CLIMANAGER_PLUGIN_DIR` (its folder), `CLIMANAGER_PLUGIN_DATA` (a folder for what it keeps,
  `userData/plugin-data/<id>`), `CLIMANAGER_APP_VERSION`. The working directory is the plugin's folder.
- Exits: restarted after 0.5 s, three times within a minute; the fourth exit turns the plugin off with the reason and the log.
  A server that could not be started at all (its folder is gone) counts as an exit.
- **End when stdin closes.** Turning a plugin off sends SIGTERM (SIGKILL 2 s later); quitting the app sends SIGKILL at once. If the
  app itself is killed, a closed stdin is the only sign — a `readline` loop on stdin ends by itself; a server with timers must exit.
- `.ts`/`.mts` runs as is (Node 22's type stripping, checked with Electron 39); imports of packages need a bundle or a shipped
  `node_modules` (listed by name only in the install dialog, not counted against the 5,000-file cap).

## Usage

The app calls the first enabled plugin that declares `usage`, in install order. A panel is optional.
The visible Mac bar reads at startup and every five minutes. Opening the list on either device or refreshing it
on the phone can also request a reading. Share work across concurrent calls and respect each provider's refresh limits.
The agent-swap plugin runs one `aswap list --json` at a time and reuses a reading for 60 seconds.
If a read fails or takes more than 12 seconds, the plugin returns its last success from the past 30 minutes
with the original `readAt`. Without a recent success it returns an error. A slow command can keep running for
up to 45 seconds from its start and supply the next reading.

Return this shape in `result`. All times are ISO 8601 strings with a time zone.

```json
{
  "readAt": "2026-12-27T01:00:00Z",
  "services": [{
    "name": "Claude Code",
    "agent": "claude",
    "rows": [{
      "label": "team",
      "active": true,
      "status": "ok",
      "windows": [{ "label": "7d", "usedPercent": 62, "resetsAt": "2026-12-29T03:00:00Z" }],
      "runsOutAt": "2026-12-28T08:00:00Z"
    }]
  }]
}
```

- Send one service per name, up to 16 services. A service needs a `name` (64 characters) and up to 32 `rows`.
  Optional `agent` is `claude` or `codex`. The bar shows the active Claude account and Codex.
- Each row can have a `label` (80 characters), `active` (boolean), `status` (40 characters) and `runsOutAt` (projected
  exhaustion). Supply up to 8 `windows` per row. Each needs a `label` (24 characters), a finite nonnegative
  `usedPercent` (values over 100 display as 100), and `resetsAt` (use `null` if unknown).
  Send `"windows": []` when only a status is available. A status such as `token_expired` keeps the account
  visible even after all its windows reset. A missing status or `ok` alone does not.
- Keep text to one line and omit full email addresses. The app checks the fields, drops unreadable entries,
  shortens addresses and masks text sent to the phone. Send `"services": []` for an empty reading. Both lists
  show “No usage yet” when no rows remain.
- On failure, timeout or an invalid reply, the list names the unavailable provider by its manifest title.
  It shows the last good reading with its time. The Mac bar still drops windows as they expire.
  Until a good reading exists the list uses the same fallback as a Mac without a
  usage plugin. The list reads agent-swap directly and fills missing services from the app. If the direct
  Claude accounts have only status messages, the list keeps them and adds the app's current windows as a
  separate row. Without a plugin the bar uses only the app's values. Usage alerts and Control API
  `/v1/usage` always use the app's own tracker.

See `src/main/UsageListReader.ts` and tests T1640 (reading), T1641 (views) and T126 (phone and plugin switching).

## Triggers

Every character the Chat sends reaches an agent CLI, so a plugin's trigger must mean nothing to any of them. The list is the
characters left free at the start of a message and after a space (`PLUGIN_MENTION_TRIGGERS` in `src/shared/plugins.ts`):

| Character | Taken by — refused |
|---|---|
| `/` | commands and skills — Claude Code, Codex, agy (and the app's `/` menu) |
| `@` | file paths — every agent, and the app's `@` menu (the default, not a custom trigger) |
| `!` | shell mode — Claude Code, Codex, agy |
| `?` | the shortcut help on an empty input — Claude Code, Codex, agy |
| `$` | Codex skills |
| `:` | emoji shortcodes — Claude Code |
| `#` `~` `.` `-` `*` `>` `` ` `` `"` `'` `\` | pull request numbers and headings, paths, list items and options, Markdown, quotes |

Measured 2026-12-19 against Claude Code 2.1.353 (docs «Quick commands»), Codex 0.178.0 and agy 1.6.1. When an agent starts
using one of the free characters, take it off the list — a plugin that already declared it is then refused with the reason
and shows as broken in Settings › Plugins. Picking a row replaces the trigger with the row's text, so the character reaches the
agent only when the person sends without picking.

The picked text reads light blue in the box, like a skill or a session picked with `@`, while it stands word for word
(any plugin, any trigger); one edited character and it stops, and typing it back does not paint it again. The app
remembers the picks per session in memory only — after a restart a restored draft shows them uncoloured.

## Panel: `window.climanager.call`

```js
const todos = await window.climanager.call('todos.list', { project: 'inbox' })
```

The bridge is put in front of the page — in the tab and in the split pane alike (the separate plugin window was removed 11-30,
decision 0016). It calls **this plugin's** server only — the app binds the frame to its plugin, the
message cannot name another. It also forwards `console.error`, uncaught exceptions (`error`) and `unhandledrejection`
into **this plugin's** 200-line log prefixed with `[panel] ` (capped at 20 lines/sec with one summary line for suppressed bursts, and stripping the frame's `climanager-plugin://plugin/<token>/`
prefix so the panel token never leaks; sandbox flags and CSP stay unchanged). `localStorage`/`sessionStorage` live in the page (an opaque origin's would throw). Links do not
navigate the frame. Sources are the plugin's own folder; `connect-src` is `network`. A web API answering the `null` origin
works from the page; a call that needs a key belongs in the server.

Keys: while the person types in the page, the app's shortcuts that show something with the page in front still work
(147a14f2) — the keys of the sessions and tabs (⌘[ ⌘] ⌥⌘[ ⌥⌘] ⌘⇧. ⌘⇧, ⌘⇧[ ⌘⇧] Close Tab ⌘⇧W), the views ⌘1–⌘5, the
sidebar ⌘B and its search ⌘⇧S, Settings ⌘,, Related ⌘⇧L, New session ⌘T and its template digit — a person's own bindings for them included (`FRAME_SHORTCUT_ACTIONS` in `src/shared/shortcutKeys.ts`). The
page never sees those. Every other key is the page's: the memo's, the Chat's, the terminal's, Rename, the path keys and
dictation (⌘J ⌘K ⌘F ⌘R ⌘⇧M …) and the next split pane ⌘` — they would act on the session or the panes hidden under
the page — and ⌘A ⌘C ⌘V ⌘X ⌘Z (±⇧), the arrows, Enter and Esc even if a binding names them. With a page tab in
front over a split, ⌘[ ⌘] send the page back and step between the panes on screen; the split stays as it was. ⌘W closes the plugin's tab or pane, never the window.

## Panel feedback: `window.climanager.feedback.open()`

The app gives every panel a way for the person to say «this spot is wrong» to whoever is fixing the plugin (decision 0016,
amended 2026-12-06). The author writes nothing, or one line:

- **On by default for a folder plugin** (one you made, or someone else's you keep editing); **off for a GitHub pin** unless its
  manifest says `"feedback": true` (feedback kept on someone else's plugin has nobody to read it). `"feedback": false` turns it off.
- **The header button** (a speech bubble left of Reload, in the tab and the split pane): with nothing kept it starts picking at
  once; otherwise it opens the list. Its badge counts the items not done yet.
- **From the panel's own button**: `window.climanager.feedback.open()` starts the same pick. It only asks the window — the frame
  cannot save, list or change feedback; with feedback off it does nothing.

Picking: the bridge finds the element under the pointer (nothing is added to the page, so a selector still matches it) and
reports its rectangle; the window draws the box. A click is swallowed (the page never sees it), Esc cancels. The window takes a
picture of the spot before it draws its own box, then shows a one-line sheet under it. Save keeps one item:

| Field | From |
|---|---|
| `text` | the person's line (1,000 chars) |
| `target` | `{ selector, text }` — the picked element's CSS path (an `id` ends the walk up, `:nth-child()` where siblings share a tag) and its first 200 chars |
| `capture` | the picture, `<id>.png` beside the item (best effort — none when the window cannot take one) |
| `log` | the plugin's last 20 log lines at that moment, passed through `maskSecrets` |
| `version` | the manifest's `version` and the source (folder path or pinned commit) |
| `status` | `open` → `working` (an agent took it) → `done` (with the agent's `note`); the person can Reopen |

Kept on this Mac only: `userData/plugin-feedback/<plugin id>/<id>.json` (folders 0700, files 0600) — never in the plugin's folder,
and the panel frame cannot read it. Removing a plugin keeps its feedback folder (a folder plugin is often removed and added again).
The list (right of the panel) shows Open · Agent working · Done newest first; each row has Show spot (the box comes back over the
element), Edit (open and working rows) or Reopen (done rows), and Delete (press twice).

An agent reads and answers through the Control API: `GET /v1/plugins/:id/feedback?open=1` → fix → Restart → `POST
/v1/plugins/:id/feedback/:fid/working` and `…/done` with `{ note }` (MCP `plugin_feedback_list`, `plugin_feedback_working`,
`plugin_feedback_done`). The person's words, the spot's text and the note leave through `maskSecrets`; the list follows without a click.

## Install and update

An agent can ask for an install over the Control API (`POST /v1/plugins/install` with `folder` or `repo`, MCP `plugin_install`):
the app makes the same preview and opens the same approval dialog wherever the person is, saying an agent asked. The person still
presses Install — there is no route that keeps a plugin without that click. `POST /v1/plugins/:id/restart` · `…/enable` ·
`…/disable` (MCP `plugin_restart` · `plugin_set_enabled`) do what the row's Restart and switch do.

| From | How | Kept at | Remove |
|---|---|---|---|
| a folder | Settings › Plugins › From a folder… | where it is (edits apply on Restart) | leaves the folder |
| GitHub | `owner/repo`, `owner/repo@<commit or branch>` or any github.com link (the repository page, `…/tree/<branch>`, `…/commit/<sha>`, `…/releases/tag/<tag>`, the clone address) — cloned with the person's `git`, pinned to one commit | `userData/plugins/<id>/<commit>`, without `.git` | deletes the copy |

The GitHub field previews the link without fetching anything while you type. The approval dialog shows the source,
warnings (server rights, `network`, pin or folder) and files before you install. **Check for update** compares the
default branch with the pin. **Update** moves the pin and keeps the plugin's place and switch. A cancelled or failed
install leaves nothing behind. The app clears `userData/plugin-staging` at startup.

### Installing from a GitHub subfolder

Paste a GitHub folder link such as `https://github.com/example/tools/tree/main/plugins/calendar` into the GitHub field.
Branch names can contain slashes, so the field initially shows the repository and the text after `/tree/`.
When you press **From GitHub**, a branch or tag matching the entire name after `/tree/` selects the repository root.
A branch wins a tie. Use `refs/heads/` or `refs/tags/` to specify which kind to search.
If no name matches the entire text, the app looks for branch or tag names followed by a folder. It tries a commit
hash only when no name matches. The app refuses links that still identify multiple commits or folders. In that case,
replace the ref with the full commit hash. The approval dialog shows the folder and commit.

Put `climanager-plugin.json` directly inside the selected folder. **Keep the plugin self-contained.** Git applies
the repository's `.gitattributes` when checking out the selected folder. The app previews, counts and copies only
those files. It does not follow imports into sibling folders. The path must be relative to the repository root,
with no empty segments, `..` or Git metadata paths. The path to the folder cannot cross a symbolic link. Links
inside must stay within the folder, even through other links. An internal link can point to the folder itself
or to a file that does not yet exist. If part of the target is missing, the remaining path cannot use `..`
to go back up.

The GitHub source keeps `repo` and `commit`. A subfolder install adds `subdir` (here `plugins/calendar`) and `tree`
(the Git tree object id for that folder). The app discards the original ref. **Check for update** compares that same
folder on the default branch, using the pinned commit for comparison if the stored tree id is missing. An unchanged
tree keeps the current pin as long as the clone contains that commit. If the commit is gone, the app offers an
update so you can move the pin even when the folder is unchanged. The diff covers only that folder. Plugins with
distinct ids in the same repository can be installed, updated and removed independently.

### Installing on other Macs in a group

For GitHub installs from the root or a subfolder, **On which Macs** starts at **This Mac only**.
**Choose Macs** adds individual members. **All Macs in group** includes only eligible members that answer now.
The dialog lists exclusions before approval. A Control API or MCP install request accepts only the source.
Only the window supplies the selection. The first install must succeed here before any other Mac can install.

Each destination confirms the approval with the sending Mac and downloads the approved commit with its own Git login.
It verifies the checked-out commit, selected folder, manifest id, app compatibility and file limits before keeping the plugin.
For a subfolder, the dialog marks Macs that only support root installs **Update CLI Manager there — not installed**.
The receiver refuses the install if support is lost after selection. It never substitutes the repository root.
No settings, credentials or `plugin-data` move. If plugins are off there, the install leaves them off unless the person
checks **Turn on plugins** for that Mac. If that could start another plugin, turn them on there instead.

The dialog reports each result separately. A copy at the same commit and path counts as installed. Any other existing
plugin with that id stays intact. **Check again** reads the outcome after a lost reply and never repeats an install.
Once installation finishes here, closing the dialog lets the other Macs continue. **Other Macs…** shows which Macs have the plugin when you open it again.
After the person presses Install in an agent's dialog, only the latest new request waits for that dialog to close, even after a refusal.
Use **Other Macs…** on an installed GitHub plugin to select destinations later. A Mac that joins later or comes back
online gets nothing automatically. Updates, switches after installation and removal remain local.

**Browse** (decision 0019) installs from the repository root only. Use the GitHub field for subfolders.
A public repository with the GitHub topic `climanager-plugin` and `climanager-plugin.json` at its root is
listed in Settings › Plugins › Browse — nobody reviews it. Browse is closed until the person opens it; opening, searching and changing
the order (stars, recently updated) are the only times the app asks `api.github.com/search/repositories` (signed out, no token). Every
row says Not reviewed, a row whose root plugin is installed says Installed, and Install… is the GitHub install above (default
branch, pinned, approval dialog). GitHub's refusal, its rate limit (10 searches a minute signed out) or no connection is one line in the pane.

Code: `src/main/plugins/` (manifest · server · install · browse · panel scheme · manager · feedback store · setup), `src/shared/plugins.ts`, renderer
`components/Plugins/`, `hooks/usePlugins.ts`, `ChatView/pluginChoices.ts`. Tests: T218 (unit), T219 (app), T371 (log API & panel error bridge unit + app E2E), T372 (panel feedback unit — store, API, bridge), T373 (panel feedback app E2E); Browse T257 (unit), T258 (app). Example plugin:
`tests/fixtures/plugins/hello-todos`.
