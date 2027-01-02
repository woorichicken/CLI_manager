---
description: Before running, adding, or removing a script in scripts/
authority: What each script does, whether it is safe to run, and where new ones belong
status: active
owner: maintainer
last-reviewed: 2027-01-03
---

# scripts/

Everything here is a development or test utility. **No script in this directory touches production,
publishes anything, or mutates user data** — release side effects live in
[`docs/operations/AGENTS.md`](../docs/operations/AGENTS.md) instead. Keep it that way: a script that
gains an outward-facing effect belongs there, documented, not here.

## Entry points

| Script | Kind | Purpose | Side effects |
|---|---|---|---|
| `github-release.cjs` | shared helper | Reads a published tag or the latest required release, rejects drafts and malformed answers (T2305) | Read-only GitHub requests through `gh api` |
| `release.cjs` | manual | Release orchestrator: preflight, build, artifact verification, publish. `--optional` at publish time sets GitHub prerelease and verifies the previous latest release stayed in place | Commits, tags, pushes, creates a GitHub release |
| `post-release.cjs` | manual | Distribution after a required release: R2 upload, website download links, changelog row. Optional tags skip all three | Uploads to R2, commits and pushes the website repo, writes to the changelog database |
| `update-hosts.cjs` | manual, after `post-release.cjs` | Prints a notice for optional tags and installs the requested version. Updates CLI Manager on the other Macs: every Settings › Remote hosts entry that is on and runs CLI Manager (`runsCliManager`), one per ssh destination. Per host: probe → download the release DMG there, require `spctl` «Notarized Developer ID» and the version → swap the app (old copy moved to `~/.climanager/app-updates/<ver>-<stamp>/old` on the host) → `kill -9` the app's main process only → `open -a` → after 20 s check version, daemon pid, host Check, session count → only when all of that passed and the session count was read both times, removes the folders of past updates there: this update's own folder, any folder a running program has open (`lsof` — the terminal daemon usually runs from an old one) and any whose update may still be under way (no replaced app in `old/`, one moved there within the hour, or an app or DMG still to put in) stay. When `lsof` cannot be trusted or a live daemon's folder is not found, nothing goes if that is at the first look, and only that folder stays if it is at the look taken again before each removal; one line in the result, never a failure. Stops and asks a person when `keepSessionsAcrossRestarts` is off or `PTY_DAEMON_PROTOCOL` differs between the tags or the running daemon — the script has no switch to go on anyway. `--check` probes only. Not this Mac. Tests T680 · T2279 | **Replaces and restarts the app on other Macs**; downloads the DMG there; **deletes past update folders there**. Needs this Mac's app running with the Control API on |
| `build-dictation.cjs` | `build:mac` / `publish:mac` / `build:dictation` | Builds the Chat dictation helper (`native/dictation/main.swift`) into a universal `native/dictation/bin/climanager-dictation`; electron-builder copies it to `Resources/dictation/`. Not macOS: skips, exit 0 | Writes `native/dictation/bin/` (gitignored) |
| `build-resources-helper.cjs` | `build:mac` / `publish:mac` / `build:resources` | Builds the System Monitor's recorder (`native/resources/main.swift`) into a universal `native/resources/bin/climanager-resources`; electron-builder copies it to `Resources/resources/`. Not macOS: skips, exit 0. T1101 builds it when it is missing | Writes `native/resources/bin/` (gitignored) |
| `prepublish-check.cjs` | manual / CI | Repository hygiene gate: committed credentials, personal absolute paths, tracked-but-ignored files, oversized files, unpushed release commits | None (read-only) |
| `design-check.cjs` | via `prepublish-check.cjs` | Compares desktop dialogs, fields, other controls, font sizes and background colors with the counts in `design-baseline.json` for each file | None (read-only) |
| `ci-units.cjs` | CI / manual | `node scripts/ci-units.cjs <part> <parts> [--list]`: splits the unit specs by the times in `tests/ci-units.json` and runs one part. Specs under `skip` there do not run on Ubuntu; a name with no file fails the run. |
| `sync-node-pty-prebuilds.cjs` | automatic | Runs on `postinstall`. Repairs `node-pty` native binaries when an install leaves wrong-arch `pty.node` / non-executable `spawn-helper`. | Rewrites files under `node_modules/node-pty/build/Release` |
| `after-pack.cjs` | electron-builder, once per chip (`afterPack` in `electron-builder.yml`) | Puts node-pty for the app's own chip into the app, before it is signed. `node_modules` holds this Mac's chip only; the other one is compiled from the same patched source in a temporary folder (about 2 s). Then stops the build when any program in the app is for another chip. Test T1410 | Writes in the packed app only; `node_modules` is read |
| `app-chips.cjs` | manual / `after-pack.cjs` / `release.cjs` | `node scripts/app-chips.cjs <path to the .app> x64\|arm64`: names every Mach-O file of the app, in `app.asar` too, that does not hold that chip (exit 1) | None (read-only) |
| `mock-cli/claude-mock.cjs` | manual | Generates Claude-Code-shaped terminal output (fps, history size, full-clear cadence) for the terminal tests | None |
| `mock-cli/loop-mock.cjs` | manual | Emits burst/silence iterations so the Loop Dashboard counter can be exercised | None |
| `mock-cli/chat-mock.cjs` | Chat tests | Interactive chat + transcript; `--quiet-stop` records no interrupt marker on Esc (T202); `--wrap-box` word-wraps the input box over rows and Ctrl+U clears one row, as Claude Code 2.1.332 (T202); `--copy-transcript` copies inherited timestamps/UUIDs into a unique child conversation and appends new turns | With a delayed start and CHAT_MOCK_STARTING_FILE, creates a fresh PID marker for T507. Explicit test transcript files and, with `--copy-transcript`, the supplied isolated `CLAUDE_CONFIG_DIR/sessions` registry; never defaults to the real registry |
| `mock-cli/given-prompt.cjs` | the mocks that stand for `claude` | A first prompt from the redirected stdin, keys from the terminal — as the real CLI does (decision 0033) | None |
| `mock-cli/agent-mock.cjs` | T15 | Interactive agent TUI: bracketed paste, an "esc to interrupt" spinner, an approval question — what the AI Control API reads | None |
| `check-first-prompt.py` | manual, when Claude Code or Codex changes version | Runs the installed CLIs in a pty against a stand-in for the model: do they still take a first prompt with the start command (decision 0033)? No login, no tokens | A temporary folder, removed at the end |
| `bench-control-api.mjs` | manual | Measures what the AI Control API costs: event emit with no listener, mirror parse, wait poll, mirror memory. Takes a recording; falls back to synthetic output | None |
| `mock-cli/record-claude.cjs` | manual | Drives a **real** CLI through a pty and records the byte stream to JSONL | Spends real API tokens; writes to `mock-cli/recordings/` |
| `mock-cli/replay.cjs` | manual | Replays a recording with original timing — the token-free way to reproduce a real session | None |
| `mock-cli/analyze-recording.cjs` | manual | Reports ANSI sequence statistics for a recording | None |
| `subset-phone-font.py` | manual | Cuts Nanum Gothic Coding (OFL) to ASCII + KS X 1001 Hangul as the phone terminal's woff2 (G3). Needs `fonttools` + `brotli` | Writes the output path it is given |

`record-claude.cjs` is the only script here that costs money and the only one that needs an
authenticated CLI. Prefer `replay.cjs` against an existing recording; record again only when you
need a pattern the existing recordings do not contain.

It runs under Electron-as-Node because it needs the repo's `node-pty`:

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/mock-cli/record-claude.cjs
```

For a resize recording (T366): `--cwd <scratch folder> --trust` (answers Claude's folder trust question
with Yes — only on a scratch folder), `--args "--model sonnet"`, `--resize-plan "ms:COLSxROWS,…"` (ms
counted from the first `MARK-0` in the answer), `--after-idle <sec>` or `--focus-away <sec>` (idle
compaction / recap watch). It strips `CLAUDECODE` and `CLAUDE_CODE_*` from the child, so it can run
from inside another Claude Code session. Mask the home name before committing
(`tests/terminal/fixtures/resize-recordings/make-fixtures.cjs`).

## Releasing

`release.cjs` is the only supported way to cut a release. Run the preflight any
time — it changes nothing:

```bash
pnpm release:check                       # preflight only
pnpm release -- --version 1.7.0 --notes /tmp/notes.md
```

The ordering is deliberate. Every cheap, checkable precondition runs before the
build, because the build is where they used to surface: a v1.6.1 attempt spent
minutes signing and then died at notarization on an expired Apple agreement that
one read-only API call reports instantly. Preflight covers branch and push state,
**installed packages matching `pnpm-lock.yaml`** (`node_modules/.pnpm/lock.yaml` is pnpm's copy of
the lockfile it installed from — v1.13.0 nearly shipped simple-git 3 against `^4`), version availability, signing identity, **notarization reachability**, repository
hygiene, typecheck, a fresh `pnpm build` and tests — the tests launch the app in
`out/`, and a leftover `out/` from an older checkout tested the old app five times.

After the build it asks the artifacts — not the build log — whether they are
publishable: for the arm64 app and the x64 app alike, `spctl` must report
`source=Notarized Developer ID` and every program inside must be built for the app's chip
(`app-chips.cjs`), and `latest-mac.yml` must advertise the version being released. electron-builder can
exit 0 with an app Gatekeeper will reject, so the build's own success is not
evidence.

On any failure the version bump is reverted and `release/` is deleted. A
signed-but-unnotarized `.app` left in that directory looks identical to a good
one in a listing, and is the artifact most likely to be uploaded by mistake.

Release notes are written by hand and passed with `--notes`; `--generate-notes`
is the fallback.

## Distributing after a release

`release.cjs` stops at the GitHub release. `post-release.cjs` does the rest:

```bash
node scripts/post-release.cjs --version 1.7.0 --check
DATABASE_URL=... node scripts/post-release.cjs --version 1.7.0 --notes notes.json
```

Order is load-bearing. The R2 upload is verified against the **public** URL —
status 200 *and* a content length matching the local file — before the website
is rewritten to point at it. An upload API call returning success is not the
same fact as a working download, and the site is what users click. If R2
verification fails the website is left untouched, still pointing at the previous
release, which is the safe state.

Preflight also fetches the website repository and fails when its `main` is behind `origin/main`:
a link commit made on a stale tree is rejected at push, after R2 and the site files were already
touched (v1.11.0, `COMPLETED WITH FAILURES`). A fetch that fails stops it too.

A link commit whose push failed is published by the next run. Nothing else ever is: at most one commit may be ahead of
`origin/main`, it must be this version's link commit, and its files must equal the parent's with only the version
changed. It is pushed by its id, never forced. The website checkout is looked at before the upload and again before the
links are written. Whatever else is found there is named and left as it is, for a person to decide.

The site's version strings are found by reading the current version out of the
files rather than assuming it, and a repository-wide grep afterwards fails the
run if any stale reference survives in a file not on the known list.

`DATABASE_URL` is read from the environment. A connection string committed here
would be a credential in a public repository, and `prepublish-check` would
rightly fail on it.

The changelog SQL is fed on **stdin**, not `-c`: psql only interpolates `:'var'`
placeholders for file or stdin input and forwards them verbatim to the server
otherwise, which fails as a syntax error.

## Pre-publish gate

`prepublish-check.cjs` runs in CI on every pull request and on main, and can be run by hand:

```bash
pnpm check:publish                       # every check
node scripts/prepublish-check.cjs --list # check names
node scripts/prepublish-check.cjs --only=secrets
node scripts/prepublish-check.cjs --only=design
```

On pull requests and on main, the CI `checks` job runs `--only=secrets` and `--exclude=design` before installation.
It runs `--only=design` immediately after installation because the scanner needs TypeScript and PostCSS.
Release preflight keeps `--exclude=design` so every other check, including future checks, still runs.

The `design` check follows the [Mac screen rules](../docs/design/README.md). Both increases and decreases
from the recorded count for a file and kind fail the check. For an increase, use the suggested replacement
at the reported lines. For a decrease, lower that entry in `design-baseline.json` to the reported count
or remove it if the count is zero. A class reference such as `style.action` follows the local value
of `action` in `const style = { action }`. The scanner skips tracked files it cannot read as text
(including binary files, files over 2 MiB and files missing from the working tree) and warns once per file.
If Git no longer tracks a file, any remaining positive count for it still fails the check. T1621 covers these cases.

`dialog` counts native `<dialog>` elements, `role="alertdialog"` and elements marked `aria-modal` true.
It also counts fixed layers with `inset-0` and `justify-center` or `place-items-center` when the layer has
no role or has `role="dialog"`. A direct modal child takes the count instead of its layer.
A popover with only `role="dialog"` does not count. Use `Dialog` for a modal window.
`field` counts native inputs, selects and textareas. Search inputs count only under `find`.
Button, checkbox, color, file, hidden, image, radio, range, reset and submit inputs are excluded.
Use `Input`, `Select` or `TextArea` inside `Field` for a labeled control.

The `ignored-but-tracked` check exists because `.gitignore` once listed
`.claude/` while ten files under it were tracked: new rule files were dropped
without appearing in `git status`. That class of mistake is invisible by
inspection, so it is enforced here rather than remembered.

It scans **tracked content only** — local scratch files are not the repository's
problem, and scanning them produces noise that trains people to skip the gate.
Failures block; warnings do not. Its own checks are pinned by
`tests/terminal/t10-prepublish-check.spec.ts`, which plants each problem in a
throwaway repository and asserts the gate fails — a gate nobody verified is
worse than no gate.

## Recordings

`mock-cli/recordings/` holds captured byte streams used as test fixtures. The directory is
**gitignored** (`.gitignore:13`), so a fresh clone has none.

Two terminal tests replay `recordings/claude.jsonl` and fail with a 96-second timeout when it is
absent — see [`docs/found-defects.md`](../docs/found-defects.md). Until that is decided, record
one locally before running the full suite on a new machine:

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/mock-cli/record-claude.cjs
```

## Package commands that call these

| Command | Runs |
|---|---|
| `pnpm check:publish` | `prepublish-check.cjs` — repository hygiene gate |
| `pnpm release:check` | `release.cjs --check` — release preflight, changes nothing |
| `pnpm release` | `release.cjs` — build and publish (pass `--version`) |
| `pnpm release:post` | `post-release.cjs` — R2, website links, changelog |
| `pnpm test:chat` | [Chat regression runner](../tests/chat-regression/README.md). Reads the verification catalog. Explicit watch mode polls CLI versions. App runs write isolated test results. |
| `pnpm test:term` | Playwright terminal + agent suites |
| `pnpm test:perf` | Performance regression checks. Writes synthetic measurements to `tests/terminal/results/<METRICS_LABEL>/`. |
| `pnpm test:term:baseline` | Same suite, writing metrics under a `baseline` label for before/after comparison |

## Adding a script

1. Decide it belongs here — dev/test only, no outward effect.
2. Add a row to the table above in the same change. An undocumented script is reported by the
   structural audit and, more importantly, gets rediscovered by the next person from scratch.
3. If it is invoked from `package.json`, say which command runs it.
4. If it spends money, makes network calls, or writes outside `node_modules/` and `scripts/`, say
   so in the side-effects column explicitly.

## Update triggers

Update when a script is added, removed, or gains a side effect, and when a `package.json` hook
starts or stops calling one.
