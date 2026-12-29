---
description: When adding a way to find plugins (Settings › Plugins › Browse), changing what the app asks GitHub for, or when tempted to add a reviewed plugin list, ratings or a verified mark
authority: Rationale for finding plugins by a self-published GitHub topic, unreviewed, before any reviewed index
status: active
owner: maintainer
last-reviewed: 2026-12-03
---

# 0019. Plugins are found by a GitHub topic — self-published, not reviewed

**Code status: built 2026-12-03** — `src/main/plugins/pluginBrowse.ts` (the search, signed out) and
`src/renderer/src/components/Plugins/PluginBrowse.tsx` (the pane, closed until opened). Tests T257 (unit) · T258 (app; `REAL_GITHUB=1`
runs it once against GitHub).

Replaces the first line of [0016](0016-plugins-run-trusted-beside-the-app.md)'s Reversal ("a reviewed index before anything that
installs from a search"). Everything else in 0016 — the process beside the app, the isolated frame, the commit pin, the approval
dialog — stays.

## Context

The person (2026-12-02): "I don't know which plugins exist, so I can't use them." Settings › Plugins installs from a folder or a
GitHub address the person already knows (`PluginSettings.tsx`); nothing lists what is out there, and the public guide
(climanager.solhun.com/docs/plugins) teaches writing one, not finding one.

0016 said that once plugins are common, a reviewed index (Paseo's registry: a repository, human review without running the code,
a pinned commit) must come before installing from a search. Two facts weighed against starting there:

- **There is almost nothing to list.** A GitHub code search for `climanager-plugin.json` finds no public plugin (2026-12-02; the
  same search finds `getpaseo/paseo` for `paseo-plugin.json`, so the search works). The one real plugin (auth-queue) lives in a
  private repository. A review process would be built for zero submissions.
- **The topic name is free.** `topic:climanager-plugin` and `topic:climanager` both return 0 repositories (2026-12-02), though
  several unrelated projects are named CLIManager — the longer topic keeps their repositories out unless they opt in.
- **Review is a standing job.** Paseo's `REVIEW.md` (getpaseo/plugins, read 2026-12-02) asks a reviewer to read every artifact and
  every bump without running it, write the listing, and answer the author. That is work for a team, not for one maintainer before
  there are authors.

The person compared the stores (Paseo, Raycast, Obsidian, VS Code, Claude Code's directory) and chose VS Code's model: authors
publish themselves; verification comes later.

## Decision

- **Publishing is a GitHub topic.** A plugin is listed when its public repository has the topic `climanager-plugin` and
  `climanager-plugin.json` at the repository root (where the installer reads it). Nobody approves it; removing the topic delists
  it. The app keeps no list of its own and there is no server of ours in the path.
- **Browse asks GitHub only when the person opens it.** Settings › Plugins gets a Browse pane that calls
  `api.github.com/search/repositories?q=topic:climanager-plugin` (plus the words typed in its box) when the pane opens or the
  person searches — never at start-up, never on a timer. No token is sent:
  the search works signed out (10 requests a minute, measured 2026-12-02 — `topic:paseo-plugin` returned 239). Repositories
  with a newer push or more stars are not ranked as trusted; the default order is stars, with "Recently updated" as the other
  choice.
- **Every row says "Not reviewed".** A row shows the repository name, owner, description, stars and last push — GitHub's own
  fields, shown as text, never as HTML. The description is the author's words, not ours.
- **Install from a row is the install that already exists.** The row hands `owner/repo` (default branch) to
  `PluginInstaller.previewGithub`: clone into staging, pin one commit, read the manifest, show the warnings (server rights,
  `network`, the pin) and the file list, keep nothing unless the person approves. Browse adds no one-press install, no automatic
  update, no new trust. What 0016 promised about an installed plugin is unchanged.
- **The manifest is checked after the clone, not from the search.** A repository with the topic but no valid manifest is refused
  by the installer with its usual reason; the Browse list does not pre-fetch manifests.

## Consequences

- Anyone can appear in Browse, including a plugin that lies about what it does or copies another's name. The guard is the same as
  installing a pasted address today: the person reads the warning and the files. Nothing in the list means safe.
- Browse depends on GitHub's search API. Signed out it allows 10 searches a minute; when GitHub refuses or the Mac is offline,
  the pane says so and the folder/GitHub fields above it still work.
- Opening Browse sends the person's IP and the typed words to GitHub — the first request the app makes about plugins without
  being given an address. It happens only on the person's action and the pane states where the request goes.
- Browse lists repositories. Its Install button and Installed label apply only to the root plugin. To install a plugin in a
  subfolder, paste its [GitHub folder link](../architecture/plugins.md#installing-from-a-github-subfolder). The
  first listed plugin, `woorichicken/auth-queue` (2026-12-03), keeps its manifest at the root and points at `plugin/…` paths.
- Stars and recency are GitHub's numbers, not install counts; the app does not count installs.

## Reversal

- **A malicious or deceptive plugin found in Browse**, or people installing from Browse without reading the dialog: add a
  blocklist the app reads (repositories it hides and refuses), then the reviewed index 0016 described (a repository with
  `index.json`, PR review, pinned commits, a review card) and show reviewed plugins first.
- **Enough plugins that stars no longer sort them usefully**: add categories (more GitHub topics) or the reviewed index's
  featured list.
- **GitHub's search API changes or the signed-out limit stops being enough**: use the person's `gh` login when present, or move
  the list into a repository of ours.
