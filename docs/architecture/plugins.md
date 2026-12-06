---
description: When writing a plugin for CLI Manager, or changing the plugin contract (manifest fields, the server's JSON lines, the panel bridge, install and update)
authority: The plugin contract — manifest, server protocol, panel bridge, install and update rules
status: active
owner: maintainer
last-reviewed: 2026-12-06
---

# Plugins

Why it is built this way: [decision 0016](../decisions/0016-plugins-run-trusted-beside-the-app.md). Mac only for now; the phone does
not show plugins (backlog 「폰 ↔ Mac 격차 — 플러그인」).

For people writing a plugin: the public guide is [climanager.solhun.com/docs/plugins](https://climanager.solhun.com/docs/plugins), and the
`climanager-plugin` skill (public: `npx skills add woorichicken/climanager-session@climanager-plugin -g`) scaffolds a folder and checks it
with this file's manifest rules (its `manifest.test.mjs` compares its copy with `src/main/plugins/pluginManifest.ts` — change both together).

A plugin is a folder with `climanager-plugin.json`. It can have three parts, each optional:

| Part | What it does | Runs where |
|---|---|---|
| `server` | answers method calls (the `@` menu, the panel) | a process beside the app, the app's executable as Node 22 — your account's rights |
| `panel` | a page as a tab in the main tab row (the plugin's own header button — kept or hidden in Settings › Sidebar › Header buttons like the built-in ones; the header 🧩 menu's row; the split pane's tab button) or beside a session in split view (the row's side button). The tab covers the session area — the terminals keep their size underneath; it is not saved across a restart, and closes when the plugin goes off | a sandboxed frame on `climanager-plugin://` — opaque origin, no `window.api` |
| `mentions` | a group in the Chat `@` menu; picking a row puts its `text` in the message box | answered by the server's `mentions.search` |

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
  "network": ["api.todoist.com"]
}
```

| Field | Rule |
|---|---|
| `id` | 2–40 of `a-z 0-9 -`, starting with a letter or digit. Unique among installed plugins |
| `requires.climanager` | `>=x.y.z`, `^x.y.z` or `x.y.z`. Not met: the plugin stays off and Settings says why |
| `server` | `.js` `.mjs` `.cjs` (or type-strippable `.ts`) inside the folder, no dot folders. No `npm install` or build runs — ship bundled output |
| `panel.entry` | an `.html` file inside the folder |
| `mentions` | needs a `server` |
| `network` | where the plugin's data goes: `host` (= https) or `https://host[:port]`, or `http://localhost` / `http://127.0.0.1[:port]`. Shown before install; the panel's `connect-src` |

## Server: one JSON object per line

The app writes `{"id":1,"method":"…","params":…}` to stdin; answer on stdout with `{"id":1,"result":…}` or
`{"id":1,"error":{"message":"…"}}`. Anything else on stdout, everything on stderr, app lifecycle notices (`[app] …`),
and errors forwarded from the panel frame (`[panel] …`) share the plugin's log (last 200 lines, 500 chars per line —
shown in Settings and readable over the Control API via `GET /v1/plugins`, `GET /v1/plugins/:id/log`, MCP
`list_plugins` and `plugin_log`, with log lines passed through `maskSecrets`).

| Method the app calls | Params | Answer |
|---|---|---|
| `mentions.search` | `{ query, session: { id, name, cwd } \| null }` | `[{ id?, label, detail?, text? }]` — at most 8 used, one line each, `text` defaults to `label` (300 chars) |
| anything else | what the panel sent | what the panel gets |

- `mentions.search` gets 1.5 s; a late, failing or misshapen answer leaves the group out for that keystroke.
- A panel call gets 15 s.
- Environment: `CLIMANAGER_PLUGIN_ID`, `CLIMANAGER_PLUGIN_DIR` (its folder), `CLIMANAGER_PLUGIN_DATA` (a folder for what it keeps,
  `userData/plugin-data/<id>`), `CLIMANAGER_APP_VERSION`. The working directory is the plugin's folder.
- Exits: restarted after 0.5 s, three times within a minute; the fourth exit turns the plugin off with the reason and the log.
- **End when stdin closes.** Turning a plugin off sends SIGTERM (SIGKILL 2 s later); quitting the app sends SIGKILL at once. If the
  app itself is killed, a closed stdin is the only sign — a `readline` loop on stdin ends by itself; a server with timers must exit.
- `.ts`/`.mts` runs as is (Node 22's type stripping, checked with Electron 39); imports of packages need a bundle or a shipped
  `node_modules` (listed by name only in the install dialog, not counted against the 5,000-file cap).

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

## Install and update

| From | How | Kept at | Remove |
|---|---|---|---|
| a folder | Settings › Plugins › From a folder… | where it is (edits apply on Restart) | leaves the folder |
| GitHub | `owner/repo`, `owner/repo@<commit or branch>` or any github.com link (the repository page, `…/tree/<branch>`, `…/commit/<sha>`, `…/releases/tag/<tag>`, the clone address) — cloned with the person's `git`, pinned to one commit | `userData/plugins/<id>/<commit>`, without `.git` | deletes the copy |

The GitHub field says under itself what the text would install (`github.com/<repo> · <ref or default branch>`, or the refusal) —
read by the install's own parser, nothing fetched while typing. Before anything is kept the approval dialog shows the warnings (the server's rights, `network`, the pin or the folder —
folded under one line that counts them) and the file list. Check for update compares the default branch's head with the pin and shows the diff; Update moves the pin and keeps
the plugin's place and switch. A cancelled or failed install leaves nothing (`userData/plugin-staging` is cleared at start).

**Browse** (decision 0019): a public repository with the GitHub topic `climanager-plugin` and `climanager-plugin.json` at its root is
listed in Settings › Plugins › Browse — nobody reviews it. Browse is closed until the person opens it; opening, searching and changing
the order (stars, recently updated) are the only times the app asks `api.github.com/search/repositories` (signed out, no token). Every
row says Not reviewed, a row whose repository is installed from GitHub says Installed, and Install… is the GitHub install above (default
branch, pinned, approval dialog). GitHub's refusal, its rate limit (10 searches a minute signed out) or no connection is one line in the pane.

Code: `src/main/plugins/` (manifest · server · install · browse · panel scheme · manager · setup), `src/shared/plugins.ts`, renderer
`components/Plugins/`, `hooks/usePlugins.ts`, `ChatView/pluginChoices.ts`. Tests: T218 (unit), T219 (app), T371 (log API & panel error bridge unit + app E2E); Browse T257 (unit), T258 (app). Example plugin:
`tests/fixtures/plugins/hello-todos`.
