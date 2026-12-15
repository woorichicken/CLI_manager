---
description: When changing the Browser tab (app:browser), its webview gate or partition, which tabs an agent may drive (`/v1/browser`, MCP browser_*), what a pick puts in a session's input box, importing a browser's logins, or how a remote session's Chat opens a file it names
authority: Rationale for a real browser tab beside the sessions, driven by agents and the person, kept apart from the app and from report frames (0013)
status: proposed
owner: maintainer
last-reviewed: 2026-12-15
---

# 0026. A Browser tab in its own partition, driven by its owner, picks go to an input box

## Context

The person kept leaving the app for Chrome to look at what an agent built, and wanted that page next to the sessions — to let
an agent use it, and to send «this part» to a session (standup memo 19b30c3f, 2026-12-15). 0013 draws a report the chat names in
a frame with no network on purpose and says a real tab is decided separately; this is that decision. The planning page compared
Orca (stablyai/orca @04039cd, MIT), Paradev (MIT), cmux, emdash and stagewise: `~/Downloads/_batches/inapp-browser-1215/`.
Unanswered questions took the plan's recommendations (the person checks after 21:00): a tab is labelled with who opened it, its
session and tags; a pick goes into the input box and is not sent; an agent drives only the tabs it opened or was given.
Android mirroring went to the backlog. (0025 is held by the closed draft for moving a session between Macs, PR #364.)

The same day the person asked that a remote session's Chat open the files it names (0018 turned those links into words).

## Decision

- **A `<webview>` on the main window only, admitted by main.** `webviewTag` is on for the main window; `will-attach-webview`
  rejects any other partition, any address that is not http(s) or `about:blank`, deletes a preload and forces sandbox, context
  isolation and no Node. The page is another process: it has no `window.api` (Orca `browser-page-attach.ts` · emdash do the same).
  Not a `WebContentsView` (Paradev): a view sits above the page and would not follow tab bars, splits or the page-tab rules.
- **Its own persistent partition, `persist:climanager-browser`.** Its cookies are not the app's and not a report frame's. Only
  `clipboard-sanitized-write` and `fullscreen` are granted; camera, notifications, location and the rest are refused. Pop-ups open
  as a new tab; a navigation to `file:`, `javascript:` or a custom scheme is stopped in main.
- **Main holds the tab list** (`BrowserService`, 20 at most, not saved): url, title, who opened it (`person` · `session` · `api`),
  the session it belongs to, and tags. The tab strip shows «by <session> · #tag» on every tab. The renderer draws one webview per
  tab and tells main its `webContents` id after attach; main checks it is a webview of the main window in the partition.
- **An agent drives only its own tab.** `/v1/browser/tabs` and MCP `browser_*` open, read (snapshot with refs, screenshot),
  click, fill, press and navigate. A caller with `X-Caller-Session` drives tabs whose session is that one — the tabs it opened, or
  one the person gave it with the session picker; others get 409 `not_your_tab`. A caller without a session drives only tabs the
  API opened without one. Input is `sendInputEvent` / `insertText` with a script in an isolated world (7125) — the page's scripts
  do not see the ref map. Not CDP (Orca's `webContents.debugger`): no debugger lease to manage, and nothing listens on a port.
  When a session closes, its tabs stay open and belong to nobody.
- **Pick goes to an input box, never sent.** The Pick button shows an outline on the page (a closed shadow root, Esc cancels); the
  click returns the element (tag, text, selector, size) and a screenshot of it (`userData/browser-picks`, 0600). A sheet takes a
  comment and a Chat session; «Put in input box» appends the text to that session's draft, switches it to Chat and shows it. The
  person presses Enter. (Orca's «add to chat»; Paradev's session picker.)
- **Logins are copied once, by the person, for named sites.** «Logins» lists Chromium profiles on this Mac (Chrome, Edge, Brave,
  Arc, Chromium); the person names sites; main reads the profile's `Cookies` from a copy, takes the key from the Keychain (`security
  find-generic-password` — macOS asks the person), decrypts (PBKDF2 «saltysalt» 1003 · AES-128-CBC · the schema-24 host hash) and
  sets those cookies in the partition. google.com is never moved (its cookies are bound to the device and break the account).
  «Clear cookies» signs the tab out of everything. No password, no Safari, no syncing (Orca `cookies/` and Paradev `import-login`
  do the same; Orca keeps the same Google exclusion).
- **A remote session's file links copy the file from the host first.** `RemoteFiles` asks over the kept ssh connection (the
  transcripts' ControlPath): only a path the conversation names (written against the host folder, `~` kept), never one on 0010's
  protected list judged on the host's real path and home, a plain file up to 64 MB. The copy lands in
  `userData/remote-files/<session>/` (0700 · 0600), is shown by the same preview, and goes when the session closes. The phone's
  remote Chat keeps words: its transport has no `fetchRemoteFile`.

## Consequences

- A page in the Browser is a real site with network and cookies — unlike a report frame (0013), which stays as it is.
- The Browser tab is an app page tab (`app:browser`): one, not saved, opened by the header button or when an agent opens a tab.
  An agent's tab opens it in the background.
- A download uses Electron's default save dialog: the person chooses or cancels.
- Copied cookies are the person's sessions: anything that can drive a tab can act as them on that site. That is why agents drive
  only their own tabs, and why import names sites.
- Imported cookies are a copy: a site that signs out in Chrome stays signed in here until cleared or expired.
- What the host file was at the click is what the preview shows; a newer version needs another click.

## Reversal

- If an agent needs another session's tab, the person assigns it (the picker) — not a looser `canDrive`.
- If CDP is needed (network log, console), add a debugger lease per tab in main, not a listening port.
- If tabs should outlive a restart, save the list (not the cookies: the partition already keeps them).
- If the phone should open remote files, give its transport `fetchRemoteFile` behind 0010's view-only rule.
