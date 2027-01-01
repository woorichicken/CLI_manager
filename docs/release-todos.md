---
description: When a merged change needs work outside this repository that must wait for the release (a skill, a script, another tool), or when finishing a release
authority: The list of work that waits for an app release, and what to do once it ships
status: active
owner: maintainer
last-reviewed: 2026-12-29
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

- **`clim cron new|edit --summary`** (the `climanager-session` skill)
  - **Waits for**: the release that carries it: `GET /v1/health` `features` has `cron-summary`.
  - **Do**: add `--summary "<one line>"` to `clim cron new` and `clim cron edit` (empty takes it off), check the feature first as `--owner-bot` does, and print `about` in `clim cron`. Then let `climCronNew` in `src/renderer/src/utils/cronForAgent.ts` write the option: until then «Copy for agent» gives only the API call for a job that has a summary.
  - **Do**: give the jobs that run a script a summary, since their row says nothing until someone writes one.
  - **Not before**: an older app drops the field and answers `200`.

- **`clim checklist` and a question marked read** (decision 0027 — the `climanager-session` skill)
  - **Waits for**: the release that carries it: an item of `GET /v1/checklist-items` that asks has `ask.readAt` (`null` while unread).
  - **Do**: show «read» beside a question that was read, in the lists that show `needs_you`. Say in the bots' instructions that
    asking again makes it unread, so a bot does not ask again only to be seen.
  - **Not before**: an older app leaves the field out, which says nothing either way.

- **`clim doctor` and a terminal host of an ended login** (decision 0023 — the `climanager-session` skill)
  - **Waits for**: the release that carries it: `GET /v1/health` answers with `terminalHostLogin`.
  - **Do**: have `clim doctor` warn when it is `ended`, and say that «End all and reopen» in the app on that Mac fixes it.
  - **Not before**: an older app leaves the field out, which says nothing either way.

- **GitHub subfolders (T2057)** — Once the installed app shows a subfolder and commit in the approval dialog for a GitHub folder link, replace the root-only installer guidance in `climanager-plugin/SKILL.md` with the link format and the first supported app version. Older apps require a root manifest.

- **`clim quick-replies` with another Mac's list** (decision 0042 — the `climanager-session` skill)
  - **Waits for**: the release that carries it: `GET /v1/quick-replies` answers with `from`.
  - **Do**: add `clim quick-replies from [<Mac>|this]` over `/v1/quick-reply-source`, and print `from` in the list.
  - **Not before**: an older app answers `404`.

- **Finish the other-Macs move on the Mac mini** (PR #339, decision 0024 slice 5 — the skill side shipped with 1.53)
  - **Waits for**: the Mac mini's CLI Manager updated to 1.53.0 (`clim --on "Mac mini" doctor` answered 1.52.0 on 2026-12-18).
  - **Do**: on the Mac mini update the app; `other-macs` is already on there and the MacBook's `Mac mini` host already has `--cli-manager` (`clim hosts check "Mac mini"` → «ready to take this Mac's sessions»). Then open a real session for that host from the MacBook and turn the MacBook off — the session must keep running on the Mac mini.
  - **Not before**: the person is at both Macs; turning the MacBook off is theirs.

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

- **`clim checklist due` · `add --due` · `show --by-due`, and `items` by deadline, finished ones last** (T2061, decision 0034 «Item deadlines across versions» — the `climanager-session` skill)
  - **Waits for**: the release that carries the `checklist-item-due` feature, on the Mac the skill is used from.
  - **Do**: merge the branch `feat/checklist-item-due` of the skills repository, and put that release's version where the branch says 1.70.0 if it is another one. Its own tests: `node --test clim.test.mjs`.
  - **Not before**: it would only ever say that the app does not know item deadlines yet.
