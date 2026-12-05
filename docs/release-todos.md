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

- **Remote hosts edit API — the two pieces left after 1.47.0** (PR #298, decision 0021 amended 2026-12-05)
  - Done 2026-12-05 on 1.47.0: `clim hosts add|edit|remove` in the private `climanager-session` (help `앱 1.47+`, `403
    added_by_user` hint), this Mac's two hosts added with it (Check passes on both, an `--host` session got its account),
    website guide change opened as `solhun-web-page` PR #36.
  - **Waits for**: a person merging `solhun-web-page` PR #36 (main is production).
  - **Do**: the public `woorichicken/climanager-session` copy (`references/release.md`, no overwrite). It is still on the
    1.36 feature set — it has no `hosts`, `hosts check`, `relate` or `open --host` at all — so port the remote-host
    commands (1.43–1.47) together, in English, without this Mac's host names; adding only `hosts add` would point at
    commands the public copy does not have.
  - **Not before**: nothing — 1.47.0 is out. Delete this row when both are done.

- **Check ⌘+ / ⌘- / ⌘0 inside an HTML document with the real keyboard** (fb-1128 5c6ddf8f, branch `fix/fb-1128-composer`)
  - **Waits for**: the release that carries the document zoom.
  - **Do**: in the installed app open a `.html` preview (and a split document pane), click inside the document, press ⌘+
    twice and ⌘0 on the keyboard. The document should grow and come back; the terminal font must not change. T209 sends
    the keys with `webContents.sendInputEvent`, which reaches main whatever has focus, so it does not prove that a key
    pressed while the out-of-process frame holds focus reaches `before-input-event`. If it does not, the bridge script
    has to send the keydown up (one line in decision 0013) — then reopen 5c6ddf8f.
  - **Not before**: an older app has no document zoom at all.
