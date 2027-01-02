---
description: Before building, publishing, or distributing a release — anything with an effect outside this machine
authority: Release and distribution procedures, including their side effects and prerequisites
status: active
owner: maintainer
last-reviewed: 2027-01-03
---

# Operations

Commands here reach outside the working copy: they sign binaries, create public GitHub releases,
and overwrite objects users download. Day-to-day development commands live in the root
[`AGENTS.md`](../../AGENTS.md); this file covers only the ones with consequences.

## Command map

| Command | Effect | Prerequisites | Safe to re-run |
|---|---|---|---|
| `pnpm build:mac` / `build:win` / `build:linux` | Builds an installer into `release/`. Local only. | — | Yes |
| `pnpm publish:mac` | Builds **and creates/updates a public GitHub Release** for macOS | `GH_TOKEN`, signing identity | No — see below |
| `pnpm publish:win` | Same, Windows target | `GH_TOKEN` | No |
| `pnpm publish:all` | Same, all three targets in one run | `GH_TOKEN`, signing identity | No |

`--publish always` uploads on every invocation. Re-running against an unchanged version replaces
the assets of an existing release rather than failing, so a mistaken run is visible to users
immediately. Bump the version first; do not re-publish to "fix" an upload.

There is no dry-run flag. To rehearse, use the matching `build:*` command and inspect `release/`.

## Release sequence

Run the three scripts in order. These commands publish a required release by default.

```bash
node scripts/release.cjs --version X.Y.Z --build      # ~10 min, run detached
node scripts/release.cjs --version X.Y.Z --publish --notes notes.md
DATABASE_URL=... node scripts/post-release.cjs --version X.Y.Z --notes changelog.json
node scripts/update-hosts.cjs --version X.Y.Z    # connected Macs (runsCliManager); --check first
```

The last line is the person's decision of 2026-12-19: the Macs this one drives as remote hosts are
updated by us, not left to their own Install button. It restarts each host's app with `kill -9`
(never Quit — Quit ends the daemon's terminals) so the sessions survive, and stops before touching a
host whose sessions would not (`keepSessionsAcrossRestarts` off, daemon protocol changed).

Procedure and rationale live in
[`.claude/rules/deploy-workflow.md`](../../.claude/rules/deploy-workflow.md); the scripts themselves
are documented in [`scripts/AGENTS.md`](../../scripts/AGENTS.md). Deployment only runs when the user
explicitly asks for it — never inferred from a commit request.

Before any publish:

1. Working tree clean and the release commit **pushed**. An unpushed release is unreproducible.
2. `pnpm typecheck` and `pnpm build` pass.
3. `pnpm test:term` green — the terminal pipeline has no runtime guard, so a regression here ships.

### Optional releases

Never publish a required release with a lower version number than an earlier optional release.
Write the post-release changelog and the nightly notes starting from the previous required tag.

Ship the app's opt-in switch in a required release first. Keep a plain `X.Y.Z` version for every
release. A required release is offered to everyone. The person still chooses whether to download it.

- Add `--optional` to the **publishing** invocation of `release.cjs` (full run or `--publish`).
  For a split run, `--build --optional` includes it in the suggested next command. The binary
  carries no flag. Omitting it at publish time creates a required release.
- Before committing, the script reads GitHub's `/releases/latest`. After creating the prerelease it
  checks the requested tag and `download/vX.Y.Z/latest-mac.yml`, then checks that both the latest
  tag and `latest/download/latest-mac.yml` still name the previous required release. If these checks
  fail after publication, inspect the live release before doing anything else. Do not republish.
- `post-release.cjs` and `update-hosts.cjs` use `gh api` to check the requested tag. If the tag cannot
  be confirmed, distribution stops. The post-release preflight (`--check`) can still check prerequisites
  before a tag exists. For an optional release the distribution run skips R2, website links and the
  featured changelog entry. If the same tag later becomes required, rerun distribution with its original
  DMGs and notes only after verifying that it is the latest required release.
- `update-hosts.cjs` still installs the requested version, including optional versions. Pass
  `--version X.Y.Z` explicitly and look for the optional release line in `--check`. Without a version,
  the script uses the local package version. It does not consult the other Macs' app preferences.

**Notes for the next required release.** Before writing the GitHub notes and website changelog,
look for `Previous required tag for release notes` in the `release.cjs` toolchain checks (including `--check`, `--build` and `--publish`).
Review `git log <previous-required-tag>..HEAD`, including work from intervening optional releases
that is still in this build. Those releases skipped the website changelog. If the tag lookup failed,
confirm the previous required tag on GitHub before writing either text.

**Urgent required fix while an optional release is out.** The supported path is one fix on
`main`, then a required release numbered above **all** published versions. This also ships the
optional work to everyone. The 03:05 nightly release has the same effect when it publishes from
`main`. Coordinate that run before merging work that must stay optional.

There is no supported way to ship only a patch from the last required tag while keeping other
changes on `main` out. Both `--build` and `--publish` require a synchronized `main` and the publisher
pushes that branch. A lower patch version would also miss people already on the higher optional
version. If the optional changes cannot ship, first agree on a safe revert or disable them on
`main`, check compatibility with saved data from the optional version, and release a higher version.

## Release hazards (measured 2026-09-23, v1.9.0)

Three things cost two build slots and nearly shipped an unsigned app. All three are now gated or
disabled; this section exists so the next release does not rediscover them.

### The DMG step runs Python, and a broken one lies about itself

`electron-builder` builds the DMG window layout with a vendored Python script. It tries `python3`
from `PATH` and falls back to `python`, which macOS no longer ships — so a broken `python3` surfaces
as `Command failed: which python`, and the retry loop then reports `unable to execute hdiutil`
against a temp directory it has already cleaned up. **The visible error names the wrong tool.**

Measured: Homebrew python 3.14.7 cannot `import plistlib` — its `pyexpat` links
`_XML_SetAllocTrackerActivationThreshold`, which the system libexpat does not export. Apple's
`/usr/bin/python3` works.

`release.cjs` now proves a python by importing `plistlib` before the build and pins it through
`PYTHON_PATH`. If preflight says "no python can build the DMG layout", fix the interpreter — do not
start a ten-minute build.

### A tag no longer triggers anything — keep it that way

`.github/workflows/release.yml` ("Build and Release") used to run on every `v*` tag. This repository
has **no signing secrets**, so that job built unsigned artifacts and uploaded them under the same
filenames — including `latest-mac.yml`, the auto-update feed. Nothing broke only by accident: the
run always died at dependency install before it could upload.

It was deleted after v1.9.0 (owner decision, 2026-09-23). Releases run from this machine through
`release.cjs`, which is the documented path. **Do not re-add a tag-triggered publish workflow
without putting the signing and notarization secrets in the repository first** — otherwise the first
green run replaces a notarized release with an unsigned one.

### One build Mac, two chips

`node_modules` holds native code for the build Mac's chip only, and `npmRebuild` is off so that a build never changes
the folder the development app and the tests run on. `scripts/after-pack.cjs` puts node-pty for the right chip into each
app before signing, and `release.cjs` reads every program inside both finished apps: signing and notarization say
nothing about which chip those are for.

A new native file must hold both chips (as `scripts/build-dictation.cjs` makes) or be put in per chip by the hook. To look at any app:

```bash
node scripts/app-chips.cjs "release/mac/CLI Manager.app" x64
```

### Verify the distribution from outside, not from the script's own report

`post-release.cjs` checks its own steps; these are the user-facing facts:

```bash
curl -sI "https://pub-dc249db286af4c1991fedf690157891d.r2.dev/cli-manager-<version>-arm64.dmg" | head -1
curl -sL https://climanager.solhun.com | grep -o "cli-manager-[0-9.]*-arm64.dmg" | head -1
curl -sL https://github.com/woorichicken/CLI_manager/releases/latest/download/latest-mac.yml | head -1
```

Use **`climanager.solhun.com`**: since 2026-09-30 `solhun.com` is a personal portfolio, so grepping it finds
no version and reads like a failed deploy.

Test failures inside the gate now leave their full output at `/tmp/release-tests-<ts>.log`, named in
the failure message.

## Releasing from june (macmini-june, measured 2026-12-19~20)

The 1.55.0 release ran on june over ssh. Four things differ from the MacBook path:

- **Secrets come from a wrapper.** `~/.local/bin/clim-release-env` reads every value from the 1Password
  `Agents` vault (`--vault Agents`) through the service account and unlocks a temp signing keychain.
  Run the build, publish **and `post-release.cjs`** through it — `post-release` without the wrapper fails
  with R2 and `DATABASE_URL` missing.
- **june's default pnpm is 9.** Install with `npx pnpm@10 install --frozen-lockfile`.
- **Never put a second pnpm shim in front of `~/.local/bin/pnpm`.** That one is the remote-job-runner
  `pnpm-shim` and finds the real pnpm by scanning `PATH`; a shim ahead of it is found again and the two
  exec each other forever (a build hung 1h17m). The electron-builder shim `/tmp/clim-pnpm-shim/pnpm`
  (unsets `CSC_LINK`, which fails `set-key-partition-list` over ssh) drops its own folder from `PATH`
  before `exec` — keep it that way and reuse it.
- **Read the `EXIT` line in the log**, not the exit code of a detached wrapper.

## Feedback widget

The packaged app shows the feedback-kit widget only on a Mac where someone entered the password
in Settings > Feedback (attach type `dev+url`; development builds always show it). Reports go to
Lasso Run through main — see the root [`AGENTS.md`](../../AGENTS.md) "Feedback Widget".

| What | Where / how |
|---|---|
| Lasso Run source | project `3fa1c5e0-971e-45df-a514-675b18af0085`, source `climanager-app` (`2103be24-4fc0-44f6-9ef8-b47a9f167f8a`), host pattern `desktop.climanager.solhun.com` |
| URL and key | `.env.local` in the checkout you release from: `VITE_DP_FEEDBACK_URL`, `VITE_DP_FEEDBACK_KEY`. Inlined at build time |
| Password | `~/.config/climanager-app-feedback-password` (0600) on the maintainer's Mac only. Hand it over through 1Password, never chat or commit |
| Hash matches password | `url-gate.mjs check . --app climanager-app --gate src/renderer/src/utils/feedbackGate.ts` (feedback-ui-bootstrap skill) |
| New password | `url-gate.mjs rotate` with the same arguments, then release. Every unlocked Mac locks again |
| End-to-end check | `pnpm build && FEEDBACK_LIVE=1 pnpm test:term tests/terminal/t31-feedback-gate.spec.ts -g live` sends one `[bootstrap-qa:…]` report |

A build without the URL and key looks healthy and simply has no widget — Settings says "Not
available in this build". That is why `release.cjs` fails its preflight when either value is
missing, and its artifact verification counts the ingest path in `out/renderer/assets`.

Do not rotate the ingest key to check it: rotation kills the key inside every shipped build until
users update. The key is publishable; checking it is a `POST <url>/verify` with the key.

## Cloudflare R2

DMG distribution runs inside `post-release.cjs`, which wraps the
[`upload-to-r2`](../../.claude/skills/upload-to-r2/SKILL.md) skill and then verifies the public URL
before the website is repointed at it.

Credentials come from the environment, loaded from `.env.release` at the repository root — a
gitignored file. **Never commit R2 keys**, and never paste them into a document under `docs/`:
this directory is public in the published repository.

## Codex prompt setup

[`codex-prompts.md`](codex-prompts.md) maps this repository's `.claude/commands` onto
`~/.codex/prompts` for contributors driving the repo with Codex. It is contributor setup, not a
release step.

## Dependency security

This is a public repository shipping a signed desktop app, so the question that matters is what
reaches users — not what is installed on a developer's machine.

- CI runs `pnpm audit --prod --audit-level critical` on every pull request and on main.
- Dependabot (`.github/dependabot.yml`) opens weekly PRs and separate, immediate ones for
  security fixes.

**Why the gate sits at `critical` rather than `high`:** Electron publishes high-severity advisories
continuously and their fixes usually land in a later major. A `high` gate would be red permanently,
and a permanently red gate gets switched off — which is the state that lets a real finding through.
The high/moderate stream is handled as reviewable Dependabot PRs instead.

Check the shipped surface directly when in doubt:

```bash
pnpm audit --prod          # what users get
pnpm audit                 # includes the dev tree
```

Keep `@types/*` in `devDependencies`. In `dependencies` they inflate both the shipped tree and this
report — `@types/uuid` was pulling a second `uuid` into the production audit until 2026-08-18.

## Update triggers

Update when a `package.json` script gains or loses a side effect, when a distribution target
changes, or when credentials move. A new operational command is not done until it has a row in the
table above.
