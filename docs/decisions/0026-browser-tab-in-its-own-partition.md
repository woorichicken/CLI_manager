---
description: When changing the Browser tab (app:browser), its webview gate or partition, who may drive a tab and its CDP endpoint (`/v1/browser`, MCP browser_*), what a pick puts in a session's input box, importing a browser's logins, or how a remote session's Chat opens a file it names
authority: Rationale for a real browser tab beside the sessions, driven by agents and the person, kept apart from the app and from report frames (0013)
status: active
owner: maintainer
last-reviewed: 2026-12-23
---

# 0026. A Browser tab in its own partition, any session drives it one at a time (CDP as Orca), picks go to an input box

## Context

The person kept leaving the app for Chrome to look at what an agent built, and wanted that page next to the sessions — to let
an agent use it, and to send «this part» to a session (standup memo 19b30c3f, 2026-12-15). 0013 draws a report the chat names in
a frame with no network on purpose and says a real tab is decided separately; this is that decision. The planning page compared
Orca (stablyai/orca @04039cd, MIT), Paradev (MIT), cmux, emdash and stagewise: `~/Downloads/_batches/inapp-browser-1215/`.
Unanswered questions took the plan's recommendations (the person checks after 21:00): a tab is labelled with who opened it, its
session and tags; a pick goes into the input box and is not sent; an agent drives only the tabs it opened or was given.
Android mirroring went to the backlog. (0025 is held by the closed draft for moving a session between Macs, PR #364.)

The person's review the same evening (2026-12-15): CDP must be reachable; every session may use every tab, but not while
another agent is using it; Pick stays; the rest follows Orca. This replaced «an agent drives only its own tab, no CDP».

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
  the session it is for, tags, a name, and who is using it now. **Each page is a tab of its own in the main tab row**
  (`app:browser:<id>`, review 12-15 — not a strip inside one Browser tab): it shows the name (else the page title), an «in use»
  badge that takes it back, closes the page on ×/⌘W, and is renamed by a double-click (`POST …/name` for an agent); the toolbar
  says «by <session> · #tag». One host draws every page's webview (a webview that moves reloads) and tells main its
  `webContents` id after attach; main checks it is a webview of the main window in the partition.
- **Any session uses any tab, one at a time.** The first caller to read, act on, open or ask CDP for a tab holds it
  (`inUse`: `session:<id>` or `api:<client>`); another gets 409 `tab_in_use` naming the holder. The hold ends when the holder
  releases it (`DELETE …/claim`), when it has no CDP client and sends nothing for 60 s, when its session closes, or when the
  person clicks the badge. The person is never refused: while an agent holds the tab, a strip under the toolbar names it and
  takes it back, and the address and back/forward wait until then (UX review 12-16 — typing under a running agent collided). A call that waits for the page checks the hold again before it acts or
  hands out a token: whoever took the tab meanwhile keeps it, and the waiting call gets 409. Tagging a tab holds it too.
- **CDP as Orca: a per-tab proxy on 127.0.0.1** (`browser/cdp/` — ported from Orca's `cdp-ws-proxy`, `cdp-target-discovery`,
  `cdp-synthetic-session-registry`, `electron-debugger-lease`, `cdp-loopback-request-guard`, MIT). `POST …/cdp` gives the
  holder `ws://127.0.0.1:<port>/<token>` (a new token per hold; ending the hold closes the client and the token). Requests with
  an Origin or a foreign Host are 403, a wrong token 404, one client at a time. Agents use it as Orca does —
  `AGENT_BROWSER_CDP=<endpoint> agent-browser …` — or Playwright `connectOverCDP`. The proxy answers the Target/Browser
  discovery Playwright needs, routes root events to the attached session id, captures with `capturePage` (a guest's raw
  screenshot can hang), enables focus emulation and inserts text with the editor's `insertText` (a tab in the back has no
  native focus). It refuses what the attach gate refuses — `Page.navigate` to a non-http(s) address — and browser-level
  commands a tab has no business with (new targets, browser contexts, the download folder, closing the browser). Cookie commands
  that read or wipe the partition's cookies are refused — `Network.getCookies` (a navigate would put any site's HttpOnly login in
  it), `Network.getAllCookies`, `Network.clearBrowserCookies`, `Network.deleteCookies`, `Storage.getCookies`, `Storage.clearCookies`
  — and so is `Target.sendMessageToTarget`, which carries a command inside a string past the list. A page's own script still sees
  its own non-HttpOnly cookies (`document.cookie`) and still sends the site's cookies with its requests: an agent acts as the
  person there; it does not carry the cookies off. A page going away drops its client.
- **A tab in use stays drawn.** Chromium composites only a sized, onscreen guest (Orca's paint retention): a held tab in the
  back is visible at opacity 0 with clicks passing through; a tab nobody holds is `visibility: hidden`.
- The REST verbs (snapshot with refs, click, fill, press, screenshot) stay for callers without agent-browser; they run in an
  isolated world (7125) with `sendInputEvent`/`insertText` and take the same hold.
- **Pick goes to an input box, never sent.** The Pick button shows an outline on the page (a closed shadow root, Esc cancels); the
  click returns the element (tag, text, selector, size) and a screenshot of it (`userData/browser-picks`, 0600). A sheet takes a
  comment and a Chat session; «Put in input box» appends the text to that session's draft, switches it to Chat and shows it. The
  person presses Enter. (Orca's «add to chat»; Paradev's session picker.)
- **Logins are copied once, by the person, for named sites.** «Logins» lists Chromium profiles on this Mac (Chrome, Edge, Brave,
  Arc, Chromium); the person names sites; main reads the profile's `Cookies` from a copy, takes the key from the Keychain (`security
  find-generic-password` — macOS asks the person), decrypts (PBKDF2 «saltysalt» 1003 · AES-128-CBC · the schema-24 host hash) and
  sets those cookies in the partition. google.com is never moved (its cookies are bound to the device and break the account).
  The panel says that every agent session can then use those sites as the person. **The cookie file is encrypted**: the shipped
  build flips Electron's `EnableCookieEncryption` fuse (`electron-builder.yml`), so the partition's `Cookies` holds values sealed
  with this Mac's Keychain key («CLI Manager Safe Storage») — a copy read without the Keychain is no easier than Chrome's own.
  «Clear cookies» signs the tab out of everything. No password, no Safari, no syncing (Orca `cookies/` and Paradev `import-login`
  do the same; Orca keeps the same Google exclusion).
- **A remote session's file links copy the file from the host first.** `RemoteFiles` asks over the kept ssh connection (the
  transcripts' ControlPath): only a path the conversation names (written against the host folder, `~` kept), never one on 0010's
  protected list judged on the host's real path and home, a plain file up to 64 MB. The copy resolves the path again and copies only
  if it still lands on the checked file; a host with neither `realpath` nor `readlink -f` keeps its links' targets. The copy lands in
  `userData/remote-files/<session>/` (0700 · 0600), is shown by the same preview, and goes when the session closes. The phone's
  remote Chat keeps words: its transport has no `fetchRemoteFile`.

## Consequences

- A page in the Browser is a real site with network and cookies — unlike a report frame (0013), which stays as it is.
- A web page is an app page tab (`app:browser:<id>`), not saved, opened by the header button (a blank page when there is none)
  or the toolbar's +; an agent's page joins the row in the background. A pick can also be copied as text instead of put in a box.
- A download uses Electron's default save dialog: the person chooses or cancels.
- Copied cookies are the person's sessions: any session can act as them on that site through any tab. That is why import names
  sites, and why each page's tab says who is using it.
- A CDP client can do what DevTools can in that page (read its storage, run script, put a local file in an upload field). The token
  is only on this Mac's loopback and only for the holder — but the holder is named by `X-Caller-Session`, which the Control API
  does not authenticate (0005/0006: whoever has the API token is trusted), and callers without a session share `api:<client>`.
  The hold keeps cooperating agents from colliding; it is not a wall between them.
- Not ported from Orca yet: screencast, the agent pointer overlay, cross-site frame input routing, the person-input guard.
- Imported cookies are a copy: a site that signs out in Chrome stays signed in here until cleared or expired.
- The fuse covers the whole app's cookie store, and it is one-way: an older build without it cannot read the cookies a fused
  build wrote, so going back signs the Browser tab out (the person imports again). Unpackaged dev runs have no fuse.
- What the host file was at the click is what the preview shows; a newer version needs another click.

### A link of a session opened here (2026-12-23, person — report 653bead0)

A click on a web link in Chat or a terminal goes to the Mac's browser, as before. Its right-click menu has «Open in App»: a new
tab of the person's, in front. Only http and https addresses, through the same `browser-open` as the address box. Not in a Grid
window or on a phone, which have no Browser tab.

### Addresses opened before (2026-12-22, person — report c9df3270)

The address box offers pages opened in this tab before and this Mac's listening servers. The app keeps up to 300 addresses with
their titles, a count and the last time in `userData/browser-visits.json` (0600): http(s) only, without a login or a fragment,
and never one that holds something shaped like a secret (`maskSecrets`) or that may sign someone in. In doubt it is not kept: a
query named like a code, token, signature or session, anything after a reset, invite, verify, OAuth, callback or SSO step
whatever it looks like, a `;` parameter in the path, a long random value in the query. A harmless address dropped that way is
only not suggested. A title that may show a sign-in code (a number of six to eight digits on its own, dates aside; a shorter or
mixed one beside a word such as code or step) is left empty and the address stays. A page that came back broken does not rename
a visit. A one-time code in a path that says nothing about signing in cannot be told from an ordinary page. «Clear history»
deletes the file. A page an agent opened counts too. The list stays on this Mac: no Control API route, no phone, no report.

## Reversal

- If agents should be kept to their own tabs again, the hold check (`BrowserService.claim`) is the one place.
- If the loopback port proves a risk, keep the lease and drop the proxy: the REST verbs do not need it.
- If tabs should outlive a restart, save the list (not the cookies: the partition already keeps them).
- If the phone should open remote files, give its transport `fetchRemoteFile` behind 0010's view-only rule.
