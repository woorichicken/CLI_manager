---
description: When a merged change needs work outside this repository that must wait for the release (a skill, a script, another tool), or when finishing a release
authority: The list of work that waits for an app release, and what to do once it ships
status: active
owner: maintainer
last-reviewed: 2026-12-28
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

- **Group hooks in `clim`** (582300ff, decision 0040, `feat/hooks-in-group-1228`)
  - **Waits for** the installed app’s own `GET /v1/hooks` to return a boolean `receiving` on each Mac.
  - **Do** add hook commands to `climanager-session/scripts/clim.mjs`, document them in `references/app.md` and mark the minimum installed app version in help. Follow the [hook routes](architecture/control-api.md#hooks) for list and per-Mac delivery, add with optional `macs`, edit, global enable/disable, local mute, remove, undo and receive. Offer recovery only when the local list includes `recovery`. Show the current list and count before confirming `POST /v1/hooks/recover` with the matching token. Preserve `ownerId` and `rev` and read again after a lost response.
  - **Not before** the app accepts these routes. Older versions reject `macs` and can silently ignore a revision on delete.

- **Checklist tags in clim** (dddee8a8, `feat/checklist-tags-1228`)
  - **Waits for** the installed app and the target Mac to include `checklist-tags` in `GET /v1/health` → `features`.
  - **Do** in `climanager-session/scripts/clim.mjs`, its help and `SKILL.md`. Add `clim checklist tag <id> feedback email`. Read `GET /v1/checklists/<id>`, then replace via `POST /v1/checklists/<id>?rev=<headRev>` with `{"tags":["feedback","email"]}`. Use `{"tags":[]}` for an explicit clear. On 409 read again and show the change. Support `GET /v1/checklists?tag=feedback&status=all` and `POST /v1/checklists` with `{"title":"Review","tags":["feedback"]}`. Mark the first supported app release in help.
  - **Not before** the feature appears on both ends. An older API silently ignores tags and could return the whole list or apply only the title.

- **Finish the other-Macs move on the Mac mini** (PR #339, decision 0024 slice 5 — the skill side shipped with 1.53)
  - **Waits for**: the Mac mini's CLI Manager updated to 1.53.0 (`clim --on "Mac mini" doctor` answered 1.52.0 on 2026-12-18).
  - **Do**: on the Mac mini update the app; `other-macs` is already on there and the MacBook's `Mac mini` host already has `--cli-manager` (`clim hosts check "Mac mini"` → «ready to take this Mac's sessions»). Then open a real session for that host from the MacBook and turn the MacBook off — the session must keep running on the Mac mini.
  - **Not before**: the person is at both Macs; turning the MacBook off is theirs.

- **Add `clim hide` for Chat visibility and rules** (5a5280ef, 2026-12-28)
  - **Waits for** the installed app to answer `GET /v1/chat-visibility` with six `messageVisibility` entries and `GET /v1/hide-rules` with a `rules` array. Check the destination app too for `--on`.
  - **Do** update `~/.claude/skills/climanager-session/scripts/clim.mjs`, its tests and help with the first supported version. Map `clim hide notice hide` to `PATCH /v1/chat-visibility/notice` with `{"action":"hide"}` and use GET to read it. List and inspect with `GET /v1/hide-rules` and `GET /v1/hide-rules/build`. Add with `POST /v1/hide-rules` and `{"id":"build","name":"Build reports","text":"[Build]","match":"contains","action":"dim"}`. Edit, disable or move with `PATCH /v1/hide-rules/build?rev=<rev>` and `{"name":"Build","enabled":false,"index":0}`. Remove with `DELETE /v1/hide-rules/build?rev=<rev>`. Read the current revision before changing a rule and report a 409 without retrying. Preview with `POST /v1/chat-visibility/preview` and `{"kind":"notice","text":"[Build] ready"}`.
  - **Not before** the installed app supports the routes. Older apps return 404 for these paths. Do not fall back to replacing the list or changing the old shared switch.

- **Check ⌘+ / ⌘- / ⌘0 inside an HTML document with the real keyboard** (fb-1128 5c6ddf8f, branch `fix/fb-1128-composer`)
  - **Waits for**: the release that carries the document zoom.
  - **Do**: in the installed app open a `.html` preview (and a split document pane), click inside the document, press ⌘+
    twice and ⌘0 on the keyboard. The document should grow and come back; the terminal font must not change. T209 sends
    the keys with `webContents.sendInputEvent`, which reaches main whatever has focus, so it does not prove that a key
    pressed while the out-of-process frame holds focus reaches `before-input-event`. If it does not, the bridge script
    has to send the keydown up (one line in decision 0013) — then reopen 5c6ddf8f.
  - **Not before**: an older app has no document zoom at all.

- **Check the cookie encryption fuse on the real package** (PR #390, decision 0026 — `electronFuses.enableCookieEncryption`)
  - **Waits for**: done for the fuse itself — the installed 1.53.0 reads `EnableCookieEncryption is Enabled`, `RunAsNode` Enabled (2026-12-18). Two checks need a person.
  - **Do**: on the first launch of that build (the real Keychain, not `--use-mock-keychain`), note whether macOS asks about «CLI Manager Safe Storage»; if it asks, say so in the release notes.
  - **Do**: update from the previous release with a signed-in Browser tab and other app cookies in place, and check they still read after the update (an unencrypted cookie stays readable; only going back to an older build loses them).
  - **Not before**: an unpackaged or unsigned build has no fuse, so none of these show anything there.

- **`clim checklist` for a list on another Mac** (decision 0034 slice 4 — the `climanager-session` skill)
  - **Waits for**: the release that carries slice 4, on every Mac the skill is used from.
  - **Do**: nothing in `clim.mjs` — the app passes the call on by itself. In the skill, drop «on june without `--on macmini-june`» for lists on other Macs, and say what `409 ambiguous_checklist` names.
  - **Do**: on the real Macs, check one item of the «CLI Manager 개선 제보» list from a Mac that does not have it, and uncheck it.
