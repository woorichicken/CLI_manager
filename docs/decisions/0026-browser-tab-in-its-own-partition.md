---
description: When changing the Browser tab (app:browser), its webview gate or partition, who may drive a tab and its CDP endpoint (`/v1/browser`, MCP browser_*), what a pick puts in a session's input box, importing a browser's logins, or how a remote session's Chat opens a file it names
authority: Rationale for a real browser tab beside the sessions, driven by agents and the person, kept apart from the app and from report frames (0013)
status: active
owner: maintainer
last-reviewed: 2027-01-01
---

# 0026. A Browser tab in its own partition, any session drives ordinary tabs one at a time (CDP as Orca), picks go to an input box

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
  accepts only the ordinary and private partitions below, rejects any address that is not http(s) or `about:blank`, deletes a preload and forces sandbox, context
  isolation and no Node. The page is another process: it has no `window.api` (Orca `browser-page-attach.ts` · emdash do the same).
  Not a `WebContentsView` (Paradev): a view sits above the page and would not follow tab bars, splits or the page-tab rules.
- **Ordinary tabs share one persistent partition, `persist:climanager-browser`.** Its cookies are not the app's and not a report frame's. Only
  `clipboard-sanitized-write` and `fullscreen` are granted; camera, notifications, location and the rest are refused. Pop-ups open
  as a new tab; a navigation to `file:`, `javascript:` or a custom scheme is stopped in main.
- **Main holds the tab list** (`BrowserService`, 20 per partition at most, not saved): url, title, who opened it (`person` · `session` · `api`),
  the session it is for, tags, a name, and who is using it now. **Each page is a tab of its own in the main tab row**
  (`app:browser:<id>`, review 12-15 — not a strip inside one Browser tab): it shows the name (else the page title), an «in use»
  badge that takes it back, closes the page on ×/⌘W, and is renamed by a double-click (`POST …/name` for an agent); the toolbar
  says «by <session> · #tag». One host draws every page's webview (a webview that moves reloads) and tells main its
  `webContents` id after attach; main checks it is a webview of the main window in the partition.
- **Any session uses ordinary tabs, one at a time.** The first caller to read, act on, open or ask CDP for a tab holds it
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
  Arc, Chromium); the person names sites; main takes the key from the Keychain (`security find-generic-password` — macOS asks
  the person), reads the selected rows of a private snapshot of the profile's `Cookies`, decrypts
  (PBKDF2 «saltysalt» 1003 · AES-128-CBC · the schema-24 host hash) and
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
  `userData/remote-files/<session>/` (0700 · 0600), is shown by the same preview, and goes when the session closes. The phone has its own
  single-file route under [0010](0010-phone-reads-only-what-the-chat-names.md) (2026-12-27).
  Both routes use the same protected list.

**A file on this Mac (2026-12-28, `~/` since 2027-01-01).** When the person clicks an absolute or `~/` path written in
the conversation and the host confirms it is missing, the desktop offers **Open** if this Mac can preview the same path;
for `~/` that is the same place in this Mac's own home. It was left out at first because homes differ, but files for the
person to read are in fact copied to the same place on their Mac and named with `~/`. The files may differ, so only a
press opens the local preview, after checking the host, the conversation and this Mac's file again. The offer names a
`~/` path as the chat wrote it, and a file with an absolute path by its name. Both the requested and real paths must pass the protected list, and the file must
be regular and within the preview's type and size limits. For every file that this Mac does not open, one that is not
there included, the notice says the same: this Mac has nothing to show there either. A refusal, a timeout or a failed
connection gives no offer. A relative path, or one with `..`, does not identify a file here. Inline documents and phones
skip the lookup. No other Mac is asked.

## Consequences

- A page in the Browser is a real site with network and cookies — unlike a report frame (0013), which stays as it is.
- A web page is an app page tab (`app:browser:<id>`), not saved, opened by the header button (a blank page when there is none)
  or the toolbar's +; an agent's page joins the row in the background. A pick can also be copied as text instead of put in a box.
- A download uses Electron's default save dialog: the person chooses or cancels.
- Copied cookies are the person's sessions: any session can act as them on that site through an ordinary tab. That is why import names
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

A click on a web link in Chat or a terminal goes to the system browser. ⌘+click (Ctrl+click on other systems) and the right-click
menu's «Open in App» both open a new Browser tab of the person's in front, through the address box's `browser-open`. The shortcut
applies to HTTP and HTTPS links in desktop windows that have the Browser tab and is explained on hover. A drag selects text and a
modified double-click opens one tab. File links retain their own modifiers. Grid and phone keep their existing link behavior.

Esc and the header's Browser button leave the web tab open in the background. After a link opens in Browser
(⌘-click or Open in App), both return to the page tab that was in front. A link from a session or a closed source
page returns to the session. Choosing another tab clears the return page. Pressing the current tab again, renaming
it or having an agent bring another web tab forward keeps it. Selecting the current tab still counts as a
choice, so a bot that finishes opening later stays in the background. As before, when the session on screen changes
or ends, the foreground page moves to the background. This also clears the return page. The toolbar's Back
follows web history only.

Once Esc brings the page back to the foreground, the app window starts filtering repeated Esc events.
From then on, filtering stops if the window loses focus, receives an Esc key release or a fresh Esc press,
or the page leaves the foreground. The header button never starts filtering. A fresh Esc follows the page's
usual rules. A page with a search query clears it first.

The source page is inactive while Browser covers it. Work and Map used to leave the side panel closed.
They now keep its session ID and reopen the panel on return. Chat behaves as it does when switching away
from a session and back. It restores draft text and the scroll position in pixels. If older turns drop out
of the list while Browser is in front, that position may show a different message. The pending message
bubble, send rejection reason, attachments, search and unsubmitted answer choices are lost.

Other pages resume as on an ordinary tab switch. Inbox keeps the selected request and reopens its chat.
Focus returns to the last element focused inside the page, or to the page itself if the element is gone.

The address suggestions, Logins, a focused login card, and Pick handle their own Esc first. The main document's isolated world
reports an eligible key after the page has handled it. Main checks for a recent Escape input on the same active, unclaimed
guest and accepts the private marker only from its main frame. While an agent holds the tab, the host window also leaves Escape
alone because CDP input can reach its keyboard handler. Page-cancelled keys, repeats, composition, dialogs, native
pickers and fullscreen keep Esc. An editing field can lose focus on the first Esc. Keys inside frames, including cross-origin
frames, stay there because their events do not reach the isolated listener on the main document.
Visible ARIA modal or dialog layers, open popovers, menus and listboxes get the first Esc. If the same layers remain visible
after the page handles that key, a second unhandled Esc can leave Browser. Hidden and off-screen layers do not count.

### Chrome sign-in suggestions (2026-12-27, report 22b356af)

- The toolbar suggests a Chrome login on the active, unclaimed tab if its main document returns 401, has a sign-in route, or
  shows a usable password input. At least one Chrome profile must have an eligible, unexpired HttpOnly cookie for that URL.
  Common CSRF cookie names do not count as login evidence. For a session cookie, the browser session is its lifetime. The
  most recently active Chrome profile is selected first.
- Automatic lookup and import both open a private SQLite snapshot. They clone the DB and any WAL using copy-on-write where
  available. The source files stay closed to SQLite so Chromium can save its cookies. A snapshot is used only when both
  file revisions match before and after copying. After three changed snapshots, lookup skips the profile and import reports
  that the browser is saving cookies. The lookup worker caches metadata by the DB and WAL revisions and reuses it without
  copying unchanged files. It queries metadata without asking the Keychain and sends only the applicable profile and sharing
  scope to the toolbar.
- Copied files are 0600 in a 0700 directory. A read removes its copy in its cleanup path. Cancellation, a worker exit and app
  quit discard the corresponding private directories. Startup removes matching directories of processes that are gone.
- Use that login asks for the key, checks the same page and the selected profile, then copies the cookies applicable to the
  current top-level URL. Rules cover the host, domain, path, scheme, cookie prefixes and lifetime. Public suffixes, including
  private suffixes, partitioned cookies and known bot-challenge cookies are skipped. Cookie scope explains that a matching domain cookie can also go to
  other subdomains. SameSite is preserved. A cookie's source port is not a scope boundary. Google sign-in remains excluded.
- The Browser reloads after copying. A page that still asks for sign-in reports that result and suppresses future offers for
  that hostname, as does «Not for this site». Turning suggestions off and back on in «Logins» clears the skipped sites.
  These preferences stay in `userData/browser-login-hints.json` (0600). «Clear cookies» clears the Browser's stored site data
  and keeps the suggestion preferences.
- The controls are in the desktop toolbar, through main-frame IPC. The phone, Control API, MCP, guest CDP and feedback receive
  no recommendation. Desktop feedback omits the login controls from captures and drops picked elements that include them.
  Copied cookies are in the shared Browser partition and all agent sessions can use the copied login.
- The suggestion and its result share a non-modal card in the upper-right of the page area. It overlays the page without
  moving it or taking focus. The close button and an Esc on the focused card hide it until the tab visits another host.
  Logins hides the card while its panel is open. A successful copy message closes after four seconds.
- The signals are heuristics. An iframe, passkey, device-bound session, localStorage login or application-level auth check
  can require the person to sign in here. The «Logins» switch can turn the suggestion off independently of manual import.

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

### Extensions and private tabs (2026-12-27, report d13fd9c9)

Electron loads an extension for a whole persistent session. A claim cannot suspend an injected script, popup or worker.
Unloading the extension leaves the page and any form entries intact. The first trial blocked all Browser automation
until quit. That prevented a person and an agent using different tabs at the same time.

- **Separate from creation.** Enable opens a new blank private tab when there is room. Reaching the 20-tab limit leaves the extension enabled. Extensions → New private tab also works without
  an extension. Private guests and their popups stay in `persist:climanager-browser-private`, including links opened in
  a new window. No existing tab changes partition. Both gates force the sandbox, remove any supplied preload and check the address.
  Main checks the guest's session against the tab at attach. The application, documents and plugins never load extensions.
- **Invisible to agents.** Private IDs are absent from the agent list, active ID and ordinary quota. A lookup, claim,
  release, close or CDP request for one gets the same error as an unknown ID. REST and MCP only create ordinary tabs.
  Active ordinary leases survive enabling, disabling and removing an extension. While a private tab is selected or still on screen, agent opens and popups from ordinary pages stay in the background. The private field keeps keyboard focus.
- **Main owns the selected Browser tab (2026-12-28).** The app window draws the row and visible guest from the latest numbered snapshot.
  A person can select a tab while an extension is loading. The extension still opens its private tab, in the background when
  a newer selection has already taken effect. Registering a guest with the extension bridge and reporting which guest is
  visible update the bridge without changing main's selection.
- **Private means separate from agents.** Both tab and toolbar show a lock. The tab row keeps a generic name.
  Pick, Chrome login import and suggestions, new visit records and feedback capture are off on private pages.
  Stored site data persists across restarts within this partition. The site and any extensions granted access can
  read the page. This boundary does not protect against other programs on this Mac or operating system capture.
- **Review a copy.** Choose a Manifest V3 folder or the latest installed version under Chrome's Default profile.
  Main stages the code in `userData/browser-extension-review`. The person reviews source, extension ID, version, permissions, optional
  access and site matches. Enable checks that the copy still matches the review, moves it into
  `userData/browser-extensions`, and loads it with file access off. The approvals in
  `userData/browser-extensions-enabled.json` bind a copy to its extension ID, source and SHA-256 digest. Only an unchanged approved copy
  loads on restart. Changes to version, permissions or code require review again. Updates from Chrome are manual.
  Disable unloads the extension and keeps its data. Reload pages to clear injected changes.
- **Chrome compatibility is confined to the private partition.** The app bundles the patched ESM entry of
  `electron-chrome-extensions` 4.10.0 (MIT) and emits its matching preload beside the main entry. The session
  preload adds APIs only to extension documents and extension service workers. The other partitions and ordinary
  web pages, including web workers on private sites, receive no bridge. Only private guests are tracked as site tabs.
  Extension documents and action popups use sandboxed child windows without the application preload. Web links,
  tabs and window requests from extensions open private tabs. The app does not launch external handlers for them.
- **No native hosts.** A request for native messaging is shown before enable. The bridge denies native connections
  and messages even when declared. Debugger permission prevents enable. Browser notifications, extension download
  calls, changes to privacy settings and sync and managed storage are unavailable. Only local extension storage
  works. The package patch removes argument logging and prevents these other storage areas aliasing local data.
  An unsupported request rejects a Promise or calls the supplied callback with a temporary `runtime.lastError`.
  A rejected Promise alone left an extension waiting for its managed-storage callback at startup (T1765).
- **1Password is a preview.** Open 1Password leads to the extension's own welcome page. An isolated test with
  8.12.50.20 reached the Sign in button without a Mac app connection. Only the person signs in. Inline filling
  after login is unverified. A copy of the profile is accessible to programs running under the same Mac account.

#### Enforcing the review and deleting data (2026-12-28)

- **Each caller gets its own view.** The patched router checks the extension frame or worker origin and the loaded ID in
  the private session. `extensionPolicy.ts` allows named handlers and events only. It filters tab queries before testing
  URL and title, then filters replies and events per recipient, including window tabs, change records and frames.
  The bridge requires `tabs` or matching required host access for the URL, pending URL, title or favicon. Frame calls and
  events also require `webNavigation`. Optional grants and content script matches confer no bridge access.
  `tabs.getAllInWindow` uses the same filtered view. The bridge provides no legacy CSS or script injection.
  Optional permission requests and removals return false.
- **Private tabs show up to three extension icons (2026-12-28).** Enabled extensions with a declared popup are ordered by
  name. Each icon comes from the reviewed copy, with a generic icon when no supported image is present. Further
  popups are available in Extensions. The icon opens the existing sandboxed child window directly below it.
  The window follows the document's preferred width and height up to Chrome's 800 × 600 content limit and the app
  window's edges. Layout is measured in document coordinates so viewport overflow and scrolling do not feed back
  into the window's size. The toolbar refreshes after the enabled set changes and ignores superseded replies.
  The popup grows leftward from its anchor. An outside click, Escape, loss of focus or a tab change closes
  the popup. Separate windows opened by the extension have their own lifetime. `action.getUserSettings` reports toolbar
  membership while a private tab is shown. Action setters and context menu calls finish locally, including callbacks.
  The toolbar uses the reviewed icon and does not display runtime icon or badge changes.
- **Changes have an owner.** The bridge allows tab updates, reloads, history traversal and removals only for tracked
  private tabs and the caller’s
  own extension windows. It checks the whole removal list before closing anything. Navigation accepts HTTP(S),
  about:blank and the caller’s extension origin, opening a separate surface when crossing between a site and an
  extension document. Window updates and removals are limited to child windows belonging to that extension.
  A private tab never gives its extension control of the containing app window.
- **Every enabled extension can see the URLs and titles of all private tabs.** Electron’s native `chrome.tabs.query` in extension subframes runs outside the bridge, even without `tabs` or matching host access.
- **Cookie scope includes the top-level site.** The caller needs `cookies` and host access. A domain cookie needs a
  wildcard covering the domain. A partitioned cookie also needs access to its partition site. Opaque keys are excluded.
  Extensions with `cookies` can list the private store and its tab IDs.
  Electron 39's Cookies API omits the partition key. Main uses a blank sandboxed WebContentsView in the private
  session with just two fixed internal debugger commands to read and set keyed cookies. Removal expires the precise
  cookie. The view is outside the bridge tab list. It exposes no debugger endpoint, closes on navigation and closes
  after the last outstanding command. A later command replaces a navigated view. Electron change notifications
  trigger a comparison of scoped snapshots while a cookies extension is loaded. Rapid changes may coalesce.
  Prefer Electron's Cookies API once it can identify and modify individual partitions and report their keys on changes.
- **Remove and Disable have different lifetimes.** `extensionStorage.ts` remembers the Chrome profile or canonical
  folder even while disabled. A different source or an old copy without a known source requires removal first.
  If approvals are malformed the app retains the damaged file alongside the settings, discards all approvals and
  treats remaining data as untrusted. A failed read or backup blocks changes. The ID alone proves no authorship. Remove records pending deletion before unloading, closes extension windows,
  clears origin storage (including IndexedDB, Cache Storage and workers), and removes the code. At startup before
  opening the partition, main deletes only the named ID's extension settings directories. It retries clearing the
  origin before restoring any approvals. A failed cleanup keeps the ID blocked. Only 32 lowercase letters a through p
  qualify as an extension ID. Session storage expires with the session. Sync and managed access remain unavailable.
- **Site sign-ins are separate.** Extensions → Clear private site data clears cookies, local storage, IndexedDB,
  service workers and HTTP authentication in the private partition, excluding extension origins from site data removal.
  Existing pages may need a reload. Ordinary tab storage stays intact.

#### Risk of outdated extensions

The app never updates an approved extension automatically. A password manager can keep running an older copy without security fixes even after Chrome updates it. Review the latest copy manually before relying on it.

## Reversal

- Keep the two cookie stores separate even if extension support is withdrawn. Require a person to confirm
  successful filling before describing it as supported. Keep native messaging off without a separate trust decision.

- If agents should be kept to their own tabs again, the hold check (`BrowserService.claim`) is the one place.
- If the loopback port proves a risk, keep the lease and drop the proxy: the REST verbs do not need it.
- If tabs should outlive a restart, save the list (not the cookies: the partition already keeps them).
