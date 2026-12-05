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

- **climanager-session onboarding: the API may already be on** (api-default-on-1205, branch `feat/api-default-on-1205`)
  - **Waits for**: the release that carries `src/main/controlApiFirstStart.ts` (decision 0005, 2026-12-05 amendment).
    A new install of that version has `settings.controlApi.enabled: true` in `config.json` and `clim doctor` finds the
    discovery file without the person touching Settings.
  - **Do**: in `~/skills/macbook-cc/climanager-session` (`SKILL.md` onboarding row, `references/onboarding.md`) make
    「사람이 API 켜기」 conditional: run `clim doctor` first; only when it finds no server ask the person to turn the
    API on (Settings › Agents) — an existing install keeps «off», so the step stays for them. Mark it `앱 1.47+`
    (or the shipped version) and run the skill's tests; publish per its own 「공개 배포본」 rule.
  - **Not before**: on an older app a new install is still off; a skill that skips the step leaves the person with
    an onboarding that never connects.

- **Check ⌘+ / ⌘- / ⌘0 inside an HTML document with the real keyboard** (fb-1128 5c6ddf8f, branch `fix/fb-1128-composer`)
  - **Waits for**: the release that carries the document zoom.
  - **Do**: in the installed app open a `.html` preview (and a split document pane), click inside the document, press ⌘+
    twice and ⌘0 on the keyboard. The document should grow and come back; the terminal font must not change. T209 sends
    the keys with `webContents.sendInputEvent`, which reaches main whatever has focus, so it does not prove that a key
    pressed while the out-of-process frame holds focus reaches `before-input-event`. If it does not, the bridge script
    has to send the keydown up (one line in decision 0013) — then reopen 5c6ddf8f.
  - **Not before**: an older app has no document zoom at all.
