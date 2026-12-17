---
description: When a merged change needs work outside this repository that must wait for the release (a skill, a script, another tool), or when finishing a release
authority: The list of work that waits for an app release, and what to do once it ships
status: active
owner: maintainer
last-reviewed: 2026-12-17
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

- **Teach `clim` session notices** (branch `feat/session-notices-1216`, decision 0025)
  - **Waits for**: the release that carries `GET /v1/notices` (answers 200 with `notices`; an older app answers 404 `no_route`).
  - **Do**: in the MacBook skills repo `~/skills/macbook-cc` (the Mac mini only pulls), make the patch again on its latest `main` — the old one (`~/Downloads/_batches/clim-notice-1216/skills-clim-notices.patch`) conflicts in `clim.mjs` and `clim.test.mjs` since `clim settings` (13591cfd). It adds `clim notices` · `clim notice new|list|release|rm|mine` with the minimum app version in its help, and one line to `prompts/session-policy.md`. `SKILL.md` is at 14,925 of 15,000 characters, so shorten another line or move one to `references/app.md` before adding the notice line (`check-skill-size` refuses otherwise). Run `node --test climanager-session/scripts/clim.test.mjs`. The public copy (woorichicken/climanager-session) follows that skill's `references/release.md`.
  - **Not before**: an older app answers 404, and the session-policy line would tell every session to call a route it does not have.

- **Teach `clim --on <host> <command>`** (branch `feat/remote-api-forward-1217`, decision 0005 amended 2026-12-17)
  - **Waits for**: the release that carries `ANY /v1/hosts/:host/api/…` (an older app answers `404 no_route` with `/v1/hosts/` in its message).
  - **Do**: in the skills repo, apply `~/Downloads/_batches/bots-talk-1217/patches/pr4-clim.patch` (made on `530c4dac`; `git apply --check` was clean then — remake it on a newer `main` if not). It adds `--on <host>` (anywhere on the line — Orca's `--on <server>`, never `open … --host`, which opens a tmux session there) that prefixes every call with `/v1/hosts/<host>/api`, its usage line (app 1.53+ — set the real version), hints for `remote_api_off` · `ssh_failed` · `remote_token_rejected` · `remote_timeout` · `forwarded_call`, and four tests (`node --test climanager-session/scripts/clim.test.mjs`). Say in SKILL.md, where `--host` is, that `--on` and `open --host` are different things. Sync the public copy the way that skill says.
  - **Not before**: an older app answers 404 to every `clim --on …`.

- **Teach `clim` the settings API** (branch `feat/settings-api-1216`, rule 2026-12-16)
  - **Waits for**: the release that carries `GET /v1/settings` (answers 200 with `keys`; an older app answers 404 `no_route`).
  - **Do**: in the skills repo `climanager-session/scripts/clim.mjs`, add `clim settings` (GET) and `clim settings set <key>=<json> …` (PATCH), with the minimum app version in its help; mention it in that SKILL.md where `other-macs` and `claude-account` are. Sync the public copy the way that skill says.
  - **Not before**: an older app answers 404 to `/v1/settings`.

- **Publish the `climanager-session` skill's other-Macs commands** (PR #339, decision 0024)
  - **Waits for**: the release that carries `GET /v1/sessions-from-other-macs` (1.49.0).
  - **Do**: push the skills repo commits `ed4bd9b` (`clim other-macs`, `hosts --cli-manager|--tmux`) · `ecdd832` (hosts edit/remove reach the person's hosts) and sync the public copy the way that skill says (`OTHER_MACS_MIN_APP` is `[1, 49, 0]`). Then on the Mac mini: update the app → `clim other-macs on` → on the MacBook `clim hosts edit <mini> --cli-manager` → `clim hosts check` → open a real session and turn the MacBook off (0024 slice 5).
  - **Not before**: an older app answers 404 to `/v1/sessions-from-other-macs`.

- **Publish `clim other-macs` and `clim hosts … --cli-manager|--tmux`** (decision 0024, branch `feat/main-server-1208`)
  - **Waits for**: the release that carries `GET /v1/sessions-from-other-macs` — `GET /v1/hosts` answers with a `runsCliManager` field.
  - **Do**: in the skills repo, check `OTHER_MACS_MIN_APP` in `climanager-session/scripts/clim.mjs` equals the released version (written as
    1.49.0), then push its local commit (clim.mjs + clim.test.mjs) and sync the public copy the way that skill says.
  - **Not before**: an older app drops `runsCliManager` silently, so the gate must name the version that really has it.

- **Publish the `climanager-plugin` skill's panel-feedback section** (PR #324, plugin panel feedback)
  - **Waits for**: the release that carries `GET /v1/plugins/:id/feedback` — `GET /v1/plugins` answers with a `feedback` field on each plugin.
  - **Do**: push the skills repo commits `a1a1e05` · `2c41b07` (「피드백 읽고 처리하는 순서」 + the manifest copy's `feedback` field) and sync its public
    copy the way that skill says; add «Panel feedback» to the website's `/docs/plugins` (button, `"feedback"` field, `feedback.open()`, the three routes).
  - **Not before**: the installed app answers 404 to the feedback routes, and the skill's `manifest.test.mjs` fails against a repo without the field.

- **Check ⌘+ / ⌘- / ⌘0 inside an HTML document with the real keyboard** (fb-1128 5c6ddf8f, branch `fix/fb-1128-composer`)
  - **Waits for**: the release that carries the document zoom.
  - **Do**: in the installed app open a `.html` preview (and a split document pane), click inside the document, press ⌘+
    twice and ⌘0 on the keyboard. The document should grow and come back; the terminal font must not change. T209 sends
    the keys with `webContents.sendInputEvent`, which reaches main whatever has focus, so it does not prove that a key
    pressed while the out-of-process frame holds focus reaches `before-input-event`. If it does not, the bridge script
    has to send the keydown up (one line in decision 0013) — then reopen 5c6ddf8f.
  - **Not before**: an older app has no document zoom at all.

- **Check the cookie encryption fuse on the real package** (PR #390, decision 0026 — `electronFuses.enableCookieEncryption`)
  - **Waits for**: the first release built after #390 (`electron-builder.yml` has `electronFuses`).
  - **Do**: on the signed, notarized `release/mac-arm64/CLI Manager.app`, run `npx @electron/fuses read --app "release/mac-arm64/CLI Manager.app"` and see `EnableCookieEncryption is Enabled` (only that fuse changed — `RunAsNode` stays on, the terminal daemon and plugins use `ELECTRON_RUN_AS_NODE`).
  - **Do**: on the first launch of that build (the real Keychain, not `--use-mock-keychain`), note whether macOS asks about «CLI Manager Safe Storage»; if it asks, say so in the release notes.
  - **Do**: update from the previous release with a signed-in Browser tab and other app cookies in place, and check they still read after the update (an unencrypted cookie stays readable; only going back to an older build loses them).
  - **Not before**: an unpackaged or unsigned build has no fuse, so none of these show anything there.
