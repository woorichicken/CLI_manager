# Deploy Workflow

Deployment runs only when the user explicitly asks for it — "배포", "deploy", "release too",
"publish". A commit request alone never triggers it.

One standing exception (the person, 2026-12-22): the nightly Autocron run «cli 새벽 릴리즈» (03:05, june) may release what is
already on `main` without asking, after the full suite. Any other run or session still needs the words above.

Everything below is scripted. Do not perform these steps by hand: the scripts carry preconditions
and verifications that are easy to skip and expensive to miss.

## The commands

```bash
# 1. Build and publish the GitHub release
node scripts/release.cjs --check                                  # preflight only, changes nothing
node scripts/release.cjs --version X.Y.Z --build                  # ~10 min
node scripts/release.cjs --version X.Y.Z --publish --notes notes.md

# 2. Distribute: R2, website links, changelog
node scripts/post-release.cjs --version X.Y.Z --check
DATABASE_URL=... node scripts/post-release.cjs --version X.Y.Z --notes changelog.json

# 3. Connected Macs (Remote hosts that run CLI Manager) — decision 2026-12-19
node scripts/update-hosts.cjs --version X.Y.Z --check
node scripts/update-hosts.cjs --version X.Y.Z
```

Step 3 updates the other Macs from here and restarts their app with `kill -9`, never Quit, so their
sessions survive in the terminal daemon. When it prints «ask a person» (sessions would end), stop and
ask. This Mac is not a target — the person updates it from the app.

Version bump policy: patch by default. Use minor when the release adds user-facing features.

## Why build and publish are separate

The build takes about ten minutes; publishing takes seconds. When they shared one process, an
interruption threw away completed notarization. Two releases were lost that way. Run `--build`
detached (`nohup … &` then `disown`) so a session timeout cannot kill it, and confirm it finished by
reading the exit line rather than a wrapper's status — a background wrapper reports its own exit
code, not the build's.

If the build fails, `release/` is moved to `release-failed-<timestamp>/`, the version bump is
reverted, and nothing is published. Inspect it, then delete it.

## Order is a safety property

`post-release.cjs` verifies the **public** R2 URL — status 200 and a content length matching the
local file — before rewriting the website. An upload API call returning success is not the same
fact as a working download, and the website is what users click. If R2 verification fails the site
is left pointing at the previous release, which is the safe state.

If only the website push failed, run `post-release.cjs` again: it publishes the link commit that is waiting. If it stops
because the website repository holds something else — another commit, an edit someone is making, more than the version in
the link commit — do not push by hand to get past it. That work belongs to another session; tell the person.

## Credentials

| Secret | Where it lives |
|---|---|
| Signing / notarization (`CSC_*`, `APPLE_*`) | Shell environment |
| R2 (`R2_*`) | `.env.release` in the repo root — **gitignored**, loaded automatically |
| `DATABASE_URL` (changelog) | Passed on the command line — the value lives in `~/Downloads/solhun-web-page/.env.local`, never in this repo |

On the Mac minis the same values come from the 1Password `Agents` vault at run time through
`clim-release-env` (items `CLI Manager release`, `CLI Manager release - DeveloperID.p12`,
`CLI Manager - Apple 공증 앱 전용 암호`) — see `.claude/commands/release.md` "원격(맥미니)에서 돌릴 때".
A new app-specific password goes into that item; the Mac minis read it on the next run.

Nothing here belongs in a tracked file. `pnpm check:publish` fails the run if a credential-shaped
string is ever committed.

## Before you tag

Two hazards have bitten this repository; both are gated now, and both are described in
[`../../docs/operations/AGENTS.md`](../../docs/operations/AGENTS.md):

- The DMG step needs a working Python. Preflight proves one and pins `PYTHON_PATH`; a broken
  interpreter otherwise surfaces as an unrelated `hdiutil` failure ten minutes into a build.
- A `v*` tag triggers no workflow any more: the tag-triggered publish job was deleted after v1.9.0
  because it had no signing secrets and would have replaced the notarized assets. Do not re-add one
  without the secrets.

## Release notes

Two separate artifacts, both written by hand:

- **GitHub release notes** — Markdown, passed to `release.cjs --notes`.
- **Changelog row** — JSON `{ title, description, improvements[], fixes[] }`, passed to
  `post-release.cjs --notes`. Lands in the `changelogs` table that solhun.com reads.

## What the scripts do not do

Nothing after the connected Macs. There is no Slack or social announcement step; if one is wanted, it is
manual and happens after `update-hosts.cjs` reports DONE.
