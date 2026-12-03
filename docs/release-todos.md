---
description: When a merged change needs work outside this repository that must wait for the release (a skill, a script, another tool), or when finishing a release
authority: The list of work that waits for an app release, and what to do once it ships
status: active
owner: maintainer
last-reviewed: 2026-11-25
---

# Release todos — work that waits for the release

A change merged into `main` is not on anyone's machine until it is released. Tools outside this repository
— the `climanager-session` skill (`clim`, `watch-sessions.sh`), the HQ role files, other people's
scripts — talk to the **installed** app. Teach them a feature before it ships and they call an API the
running app does not have; worse, an older app **ignores** fields and query parameters it does not know,
so the call "works" and does the wrong thing (`GET /v1/sessions?role=work` on an old app returns every
session).

So: the change that needs such work adds a row here **in the same PR**. The release reads this file
(`.claude/commands/release.md` 「릴리즈 뒤 할 일」) and, once the new version is installed, does the rows
whose version has shipped, then deletes them in a commit that says what was done.

## How to write a row

- **Waits for**: the commit or PR, and how to tell the installed app has it (a field in an API answer,
  `GET /v1/health` version). A check, not a guess.
- **Do**: the concrete edits, with paths. Mark the app version they need (`앱 1.38+`) in the tool's own
  help, as `clim` already does.
- **Not before**: what breaks if it is done early.

## Open

- **`clim open --host` for remote sessions** (decision 0018, branch `feat/remote-sessions-1202`)
  - **Waits for**: the release with `host` / `remoteCwd` on `POST /v1/sessions` — check: a session in `GET /v1/sessions`
    has a `remote` field (null for local ones).
  - **Do**: `climanager-session` — `scripts/clim.mjs` `open` passes `--host <ssh alias>` and `--remote-cwd <folder>` as
    `host` / `remoteCwd`, shows `remote.host` in `sessions`, and `--help` / `SKILL.md` / `references/app.md` say which
    app version (`앱 1.42+` or whatever ships it), that the host's tmux keeps it alive, and that Chat is not there yet.
  - **Not before**: an older app ignores `host` and opens the session **on this Mac** — the command would run locally.
- **The web guide should say how a plugin gets listed in Browse** (branch `feat/plugin-browse-1203`, decision 0019)
  - **Waits for**: the release that carries Settings › Plugins › Browse — check: the installed app's Settings › Plugins has a
    Browse section with 「Find plugins」.
  - **Do**: solhun-web-page `app/docs/plugins/content.ts` — a 「Share it」 part: a public repository, `climanager-plugin.json` at the
    root (subfolder files by path, e.g. `plugin/server.mjs`), the GitHub topic `climanager-plugin`; nobody reviews it, people
    install it through the approval dialog. Same words as `docs/architecture/plugins.md` 「Browse」.
  - **Not before**: an older app has no Browse; the page would tell authors their plugin shows up somewhere it does not.

- **`clim turns` · `loops` · `usage` need the release to be 1.40.0 or later** (PR #224 282b2bc, cli-gap-1129)
  - **Waits for**: the release with `GET /v1/sessions/:id/turns`, `GET /v1/loops`, `GET /v1/usage` — check: `clim loops`
    prints projects instead of 「CLI Manager 1.40.0+ 에서 됩니다」.
  - **Do**: release it as a **minor** (1.40.0) — `clim` (skill 959f52e) refuses those three commands below 1.40.0 by
    `GET /v1/health`. If it ships as a patch, change `TURNS_MIN_APP` in `climanager-session/scripts/clim.mjs` to that
    version and the 「앱 1.40+」 notes in its `--help`, `SKILL.md` and `references/app.md`.
  - **Not before**: an older app has no such routes (404 `no_route`).
- **The sidebar has no "Disconnect AI" item any more** (fb-1128 2ea599ad, branch `fix/fb-1128-sidebar`).
  - **Waits for**: the release that carries it — the installed app's session right-click menu has no
    "Disconnect AI" (Control API answers do not change: `409 disconnected` still comes from `release`).
  - **Do**: `climanager-session` — `SKILL.md` (exit code 4 row and safety rule 4) and `scripts/clim.mjs`
    (the `disconnected` comment) say the user clicked Disconnect AI; say instead that the session was
    released (`POST /v1/sessions/:id/release`) during the wait, and keep "stop using that session".
  - **Not before**: on an older app the menu item still exists and the current wording is still right.
- **Thread names end in « · thread»** (fb-1128 8d1fe130, branch `fix/fb-1128-chat`)
  - **Waits for**: the release with that commit — check: `clim fork` on a test session, the new session's name ends
    in ` · thread` (`GET /v1/sessions/:id` → `name`).
  - **Do**: `~/skills/macbook-cc/climanager-session/references/app.md` 「fork」 line — `<이름> · fork` → `<이름> · thread`
    (the release after 1.38.0; older apps still name it ` · fork`). Nothing in `clim.mjs` reads the tail.
  - **Not before**: the installed app still writes ` · fork`, and the skill would describe a name the person does not see.
- **Check ⌘+ / ⌘- / ⌘0 inside an HTML document with the real keyboard** (fb-1128 5c6ddf8f, branch `fix/fb-1128-composer`)
  - **Waits for**: the release that carries the document zoom.
  - **Do**: in the installed app open a `.html` preview (and a split document pane), click inside the document, press ⌘+
    twice and ⌘0 on the keyboard. The document should grow and come back; the terminal font must not change. T209 sends
    the keys with `webContents.sendInputEvent`, which reaches main whatever has focus, so it does not prove that a key
    pressed while the out-of-process frame holds focus reaches `before-input-event`. If it does not, the bridge script
    has to send the keydown up (one line in decision 0013) — then reopen 5c6ddf8f.
  - **Not before**: an older app has no document zoom at all.
