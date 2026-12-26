---
description: When a merged change needs work outside this repository that must wait for the release (a skill, a script, another tool), or when finishing a release
authority: The list of work that waits for an app release, and what to do once it ships
status: active
owner: maintainer
last-reviewed: 2026-12-18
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

- **Teach `clim hosts check` and `onboard` an answer that broke off** (T1537)
  - **Waits for**: the release that carries it — `check_host`'s MCP description names `incomplete`. An older app says
    `connected: false` there.
  - **Do**: in `~/skills/macbook-cc/climanager-session/scripts/clim.mjs` (`hosts check`) print «not asked» for what is missing when
    `check.incomplete` is true, not «none»; in `scripts/hosts-onboard.mjs` do not plan an install or a login from a missing field.
    Both can go first: an older app never sends the field.
  - **Not before**: nothing breaks.
- **Usage plugins** (`feat/usage-list-plugin-1227`) — Once the release with `usage.read` is installed (`GET /v1/health` version ≥1.65.0), sync `~/skills/macbook-cc/climanager-plugin/scripts/manifest.mjs` with `src/main/plugins/pluginManifest.ts`, run `manifest.test.mjs` and document the version floor. Earlier apps ignore `usage`.

- **Teach `clim` to start a session whose shell was lost** (branch `fix/lost-shell-enter-1225`)
  - **Waits for**: the release that carries it — `GET /v1/sessions/:id` has `hostLost` (an older app has no such field).
  - **Do**: in `~/skills/macbook-cc/climanager-session/scripts/clim.mjs`, where an `exited` session says «close it and open a new one»:
    with `hostLost: true` offer `clim send <id> --keys enter` instead (a bot's session: open or wake the bot). Print `restarted` and
    `note` from the answer, and the message of a 409 `host_lost` and of the 409 `no_foreground` that words get until the agent is
    back. The same in that SKILL.md. Drop the click on the person's screen that stood in for it. Printing them can go first: an
    older app has none of these fields.
  - **Not before**: an older app answers that Enter with 409 `exited`.
- **Put june's script jobs under their bots** (branch `feat/cron-owner-bot-1224`)
  - **Waits for**: the release that carries it on june — `GET /v1/health` lists `cron-owner-bot` in `features`.
  - **Do**: land `--owner-bot` of `clim cron new|edit` (the `climanager-session` skill, branch `feat/cron-owner-bot-1224`), then
    `clim cron edit <job> --owner-bot <bot>`: «contest 수신함» → contest · «event 수신함» → event · «content 수신함» → content ·
    «inbox 낮» and «inbox 밤» → inbox. Schedules and commands stay as they are; look at each bot's screen after.
  - **Not before**: an older app drops the field and answers 200; `clim` refuses there and sends nothing.
- **`clim send` says why input waits after a restart** (branch `fix/restore-input-1224`)
  - **Waits for**: the release that carries it. No API field marks it; compare the `version` of `GET /v1/health`.
  - **Do**: in `~/skills/macbook-cc/climanager-session/scripts/clim.mjs` `send`, the `agent_starting` line says a remote agent is
    starting. Since this change a session on this Mac answers it too, while its agent opens again: drop 「원격」.
  - **Not before**: an older app sends the code only for a session on another Mac, so the line is right there.
- **Try the Mac group on the person's three Macs** (decision 0035 — #518, #522, #523)
  - **Waits for**: all three Macs on the release that carries it — `GET /v1/group` answers there (an older app: 404 `no_route`).
  - **Do**: the person presses «Make a group of 3 Macs» once, on the MacBook (Settings › Remote hosts › My Macs). Then look: each row
    says «Registered both ways»; the Mac mini under two names is one row; the Spark stays under «Other servers»; a notice from one Mac
    comes once to each session; `~/.ssh/authorized_keys` is unchanged on all three, as they had logins of their own already.
  - **Not before**: a Mac with an older app knows no group and shares with every Mac it lists.

- **`clim open` gives the first prompt to the app** (branch `feat/native-first-prompt-1223`, decision 0033 — orch-lab has the skill side)
  - **Waits for**: `GET /v1/health` `features` holds `first-prompt-in-command:<agent>` for the command's agent. Ask per agent.
  - **Do**: in `~/skills/macbook-cc/climanager-session/scripts/clim.mjs` `open`, keep `prompt` in the body for that agent (today it is taken
    out for a local `--command`/`--agent` and typed), and after `promptPending: true` answer the trust question but do not send the prompt.
  - **Not before**: an older app has no `promptPending` and waits for a still screen, which is what clim's own typing avoids.

- **Teach the plugin tools `mentions.trigger`** (branch `feat/plugin-mention-trigger-1219`)
  - **Waits for**: the release that carries it — `GET /v1/plugins` answers `mentions: { title, trigger }` (an older app answers `{ title }` only).
  - **Do**: `~/skills/macbook-cc/climanager-plugin/scripts/manifest.mjs` copies the new `mentions.trigger` rule and its refusals (its
    `manifest.test.mjs` compares against `src/main/plugins/pluginManifest.ts`); the skill's SKILL.md table names `trigger` (앱 1.55+);
    the public page `climanager.solhun.com/docs/plugins` gets the «Triggers» table from `docs/architecture/plugins.md`.
  - **Not before**: an older app ignores `trigger` and puts the plugin in the `@` menu — a plugin written for `&` would look broken.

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

- **`clim` commands for quick replies and shortcuts** (skill `climanager-session`, `scripts/clim.mjs`)
  - **Waits for**: the release with `GET /v1/quick-replies` — an app without it answers `404`.
  - **Do**: `clim quick-replies [list | add "<text>" [--color c] [--at n] | edit <id|text> [--text t] [--color c|none] [--at n] | rm <id|text>]`, `clim shortcuts [list | set <action> <mod+shift+u> | reset <action>]`, both with `--on <host>`, and `clim quick-replies copy --to <host>` · `clim shortcuts copy --to <host>` (one `PATCH /v1/settings` on the other Mac).
  - **Not before**: every Mac named in `--on` or `--to` needs the release too.

- **`clim checklist` for a list on another Mac** (decision 0034 slice 4 — the `climanager-session` skill)
  - **Waits for**: the release that carries slice 4, on every Mac the skill is used from.
  - **Do**: nothing in `clim.mjs` — the app passes the call on by itself. In the skill, drop «on june without `--on macmini-june`» for lists on other Macs, and say what `409 ambiguous_checklist` names.
  - **Do**: on the real Macs, check one item of the «CLI Manager 개선 제보» list from a Mac that does not have it, and uncheck it.

- **`clim notices` on several Macs** (decision 0034 slice 2 — the `climanager-session` skill, `scripts/clim.mjs`)
  - **Waits for**: the release that carries slice 2, on every Mac the skill is used from.
  - **Do**: `clim notices add` — say that a notice now goes to every connected Mac, and add `--on this` / `--on <Mac>` (`macs` in `POST /v1/notices`); `clim notices` — show `from` and each Mac's state (`macs[]`).
  - **Do**: on the three real Macs, one notice from june: once in one session of each, and none in a shell.
  - **Not before**: an older app ignores `macs` and keeps the notice to itself.
