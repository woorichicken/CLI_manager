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

- **Teach `clim` to add, edit and remove remote hosts, then register the hosts** (branch `feat/remote-hosts-api-1205`, decision 0021 amended 2026-12-05)
  - **Waits for**: the release with the host edit API — `GET /v1/hosts` answers each host with an `addedBy` field.
  - **Do**: `climanager-session` — `clim hosts add <name> <target> [--folder] [--account none|aswap|<name>]`,
    `clim hosts edit <name> …`, `clim hosts remove <name>` over `POST /v1/hosts`, `POST|DELETE /v1/hosts/:host`
    (help `앱 1.47+` or whichever version ships it; `403 added_by_user` as a one-line hint: «only the user edits it in
    Settings»), SKILL.md feature map, `references/app.md`. Public release copy follows `references/release.md` (no
    overwrite). Then register this Mac's hosts with it — the host names and accounts live only in the private skill.
    Website: `solhun-web-page` `app/docs/remote-hosts/content.ts` 「Control API」 still says «Adding, editing and
    deleting hosts stay in Settings» — change it (EN/KO) to the API rule (adds, edits and deletes only what it added)
    by PR; a human merges (main is production).
  - **Not before**: an older app answers `POST /v1/hosts` with 404, and `clim` would report a host as added that is not.

- **Check ⌘+ / ⌘- / ⌘0 inside an HTML document with the real keyboard** (fb-1128 5c6ddf8f, branch `fix/fb-1128-composer`)
  - **Waits for**: the release that carries the document zoom.
  - **Do**: in the installed app open a `.html` preview (and a split document pane), click inside the document, press ⌘+
    twice and ⌘0 on the keyboard. The document should grow and come back; the terminal font must not change. T209 sends
    the keys with `webContents.sendInputEvent`, which reaches main whatever has focus, so it does not prove that a key
    pressed while the out-of-process frame holds focus reaches `before-input-event`. If it does not, the bridge script
    has to send the keydown up (one line in decision 0013) — then reopen 5c6ddf8f.
  - **Not before**: an older app has no document zoom at all.
