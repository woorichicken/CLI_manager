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

- **Teach `clim` the relation API, stop reading `orchestrator`, and give the crowned leads their role** (decision 0020, branch `feat/relations-1204-session-rel`)
  - **Waits for**: the release after v1.44 that carries 0020 — `POST /v1/sessions/<id>/relations` with no body answers
    `400 bad_request` instead of `404 no_route`.
  - **Do**:
    - `~/skills/macbook-cc/climanager-session/scripts/clim.mjs`: `clim relate <부모> <자식>` (POST `…/relations {child}`) and
      `clim unrelate <세션> <다른 세션>` (DELETE `…/relations/<other>`), with `앱 1.45+` in its help and the `no_route` hint;
      the KIND table (line ~1928) — `connected` reads 「처음 다룬 세션(0020 전)」; `conducting.md`·`team-lead.md`: a lead that
      takes over a session it did not open calls `clim relate`, typing into it no longer makes it the child.
    - Stop reading `orchestrator` in the skill (it counts with `openedBy` and Related's `opened` pairs already), then remove
      the field from `ControlApiService.describe`/`ApiSession` and from `docs/architecture/control-api.md` in the next app PR.
    - Give `role: lead` to the sessions that wore the crown without a role on 2026-12-04 — 엠금융 팀장, 본부 팀장, 이벤트 팀장 —
      with `clim label <id> --role lead` after checking each id with `clim sessions --all --json` (they are the person's sessions).
  - **Not before**: an older app answers the new routes `404 no_route`; labelling early starts `--role lead` watchers on them
    while the crown still shows.
- **`clim hosts` and `clim open --host <name>` with Settings › Remote hosts** (decision 0021, branch `feat/remote-hosts-1203`)
  - **Waits for**: the release that carries Settings › Remote hosts — `GET /v1/hosts` answers 200 (an older app 404s).
  - **Do**: in `~/skills/macbook-cc/climanager-session/scripts/clim.mjs` add `clim hosts` (`GET /v1/hosts`: name · target ·
    on/off) and `clim hosts check <name>` (`POST /v1/hosts/:host/check`, one line per field), marked `앱 1.45+`. `--host`
    already passes through; say in its help that a Settings host name works and gives its folder, and that a host that is
    off answers 409 `host_disabled`. Mention both in the skill's SKILL.md. Also print each host's Claude account
    (`none` · `follows aswap` · `<name>`), Check's `claudeTokens` (name ✓/✗), and a session's `remote.claudeAccount`
    after `clim open --host` (with the API's `note` when it started without one).
  - **Not before**: an older app answers 404 to `/v1/hosts`, and treats a host *name* (`--host "Mac mini"`) as an ssh
    alias — the session would try to ssh to `Mac` and fail.

- **Check ⌘+ / ⌘- / ⌘0 inside an HTML document with the real keyboard** (fb-1128 5c6ddf8f, branch `fix/fb-1128-composer`)
  - **Waits for**: the release that carries the document zoom.
  - **Do**: in the installed app open a `.html` preview (and a split document pane), click inside the document, press ⌘+
    twice and ⌘0 on the keyboard. The document should grow and come back; the terminal font must not change. T209 sends
    the keys with `webContents.sendInputEvent`, which reaches main whatever has focus, so it does not prove that a key
    pressed while the out-of-process frame holds focus reaches `before-input-event`. If it does not, the bridge script
    has to send the keydown up (one line in decision 0013) — then reopen 5c6ddf8f.
  - **Not before**: an older app has no document zoom at all.
