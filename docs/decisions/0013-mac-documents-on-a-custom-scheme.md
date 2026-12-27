---
description: When changing how the Mac app draws an HTML report (the preview window or a split pane), the `climanager-doc:` scheme, the window's `frame-src`, or what a document's page may reach
authority: Rationale for drawing reports in a sandboxed frame on a custom scheme, with the phone's rules (0011)
status: active
owner: maintainer
last-reviewed: 2026-11-29
---

# 0013. The Mac draws a report in a sandboxed frame on a custom scheme

## Context

A report the Chat names opened in the browser (90043d9d), because the text preview reads 500 KB at most and shows HTML as its
source. Reports are larger (a Fork review page was 925 KB, the phone measured 42.6 MB) and carry scripts. The person asked to see
them in the app — in the preview window first, and beside a session in split view (backlog 「앱 안 브라우저」, decided 2026-11-16).

The window's renderer holds `window.api`: every IPC the app has, terminals included. A report's code on the renderer's origin
could type into any session. The phone met the same problem and answered it with a sandboxed frame (0011); the Mac has no server
to serve the page from.

## Decision

- **A privileged custom scheme, `climanager-doc://doc/<token>/<file>`, answered by `protocol.handle` in main.** Not `file://`
  (the renderer's own origin in a packaged app) and not `srcdoc` (it inherits the window's policy, and a page's pictures and
  scripts beside it would not load). Standard and secure so relative addresses work; CORS-enabled for fonts and modules beside
  the page; **not** `supportFetchAPI`, **not** `bypassCSP`. The token is in the path: a standard scheme lowercases its host.
- **The frame: `sandbox="allow-scripts allow-forms allow-modals"`, and the same flags in a `Content-Security-Policy: sandbox`
  header** — the phone's, never `allow-same-origin`. The page gets an opaque origin, so `parent.api` throws. The preload does not
  run in subframes (`nodeIntegrationInSubFrames` is off).
- **The page's policy is the phone's:** `connect-src 'none'`, `form-action 'none'`, every other source limited to its own token's
  folder. No fetch, beacon, XHR, socket or form leaves the frame.
- **The window's policy gains `frame-src climanager-doc:`** and nothing else (plus `climanager-plugin:` since 0016 — a plugin's
  panel is a frame of the same kind with its own rules: its declared hosts in `connect-src`, a bridge to its own server). It also keeps the frame from navigating to the web;
  main's `will-frame-navigate` holds the same rule where no page can reach it.
- **A token names one document's folder**, minted by `doc-preview-open` when the person opens a page: the document itself, plus the
  file types a page loads (the phone's list — no `.json`, `.env`, dot files), and nothing beside a document kept directly in home,
  `~/Downloads` or a temp folder. 32 tokens in memory, gone on quitting. The renderer is the app, so the token is not kept from the
  person; it is kept from other pages.
- **The phone's 64 MB limit, streamed.** The 500 KB of `read-file-content` stays for reading words (the Source view uses it).
- **A small script in front of the page** (`DOC_PREVIEW_BRIDGE`): storage that lives in the page (an opaque origin's
  `localStorage` throws and stops a kit's script), a press passed up (make a pane active), a link
  to another page of the folder handed to the window — which opens it like any page, so the path shown, Source and Browser
  follow — and other links do nothing. It adds no power: the page could post the same messages, and the window takes only a
  plain relative `.html` path (`docPreviewSibling`). Escape stays the page's — it is not passed up (fb-1117 b6a75106: a review
  page closes its enlarged photo with Escape, and passing it up closed the preview and the comments kept in the page). The
  window's × closes, or Escape with the focus outside the page.
- **A split pane holds a document by a `doc:` id in the split's list.** It takes a place like a session; places that look a
  session up by id find none, and the grid window, the recent list and the Related dialog skip it. Not saved: the split is not.

## In the chat (2026-12-23, report 65d6475e)

An answer that names an HTML document can draw it right there: Settings › Chat «Show documents in the chat»
(`showDocumentsInChat`, Preview, **off** — off, a chat makes no frame at all).

- **Which.** Documents the answer names by their whole path (`/…` or `~/…`, `.html` · `.htm`), in order, each once, under
  the answer when it is done. Not a relative path or a `:line` (sources an answer talks about), not one inside a code
  block. Three at first, the rest behind «Show N more documents».
- **The same frame**, with one flag less: no `allow-modals`, since nobody pressed anything for it to appear. Same scheme,
  policy, bridge and side files; a page still reaches no network. The preview (Open large) is one press away.
- **Folded it is a picture of the page:** 240px, `inert`, under a cover that takes the press — the wheel scrolls the chat,
  and a page asking for the focus does not take it from the message box (`inert` does not reach a page in another process, so
  the bridge drops `focus()` while the window says it is folded). Unfolded (as tall as the chat shows, at most 900px) it is
  a page: scrolled, pressed, typed in. Words typed and not copied keep it up and say that leaving the chat loses them.
- **Heights are fixed before anything is read**, so nothing moves as pages load. A document that cannot be drawn is its header
  line with the reason; that and unfolded are remembered while the app runs, so a chat opened again is as tall as it was left.
- **A page is up only near the screen** (put up 300px before it, after 150ms; taken down 1,500px away). Over 12 MB it waits
  for a press.
- **A session on another machine**: the file is copied as a press on its link would (0026: named paths only, the protected
  list), once per answer, one at a time; over 12 MB nothing is copied until asked. Pictures beside it stay there (0026).
- **Tokens**: a document keeps one token while it is known, and 128 are kept (was 32, one per open), so a long chat's cards
  do not cut off a page open beside it.
- An older answer draws the file as it is **now**: the chat keeps a path, not a copy.
- **The phone keeps the link.** Its frames are limited to 8 tokens a device and a page inside a scrolling chat takes the
  finger's scroll (0011) — `docs/backlog.md`.

## Zoom in the preview and split panes (2026-12-27, report 2a0d05f0)

Opening a drawn HTML report from Chat gives the preview window the focus. The first zoom key reaches the report
and Escape can still close the window. Once the person clicks inside the page, Escape belongs to the page as before.
Closing returns the focus to Chat. Putting a report beside the session keeps the session active.

The header shows the current percentage between minus and plus. Pressing the percentage restores 100%.
Each set of buttons controls its own frame, even when another frame shows the same file. Only a new view reads the
last zoom for that path. Source, images and Markdown have no HTML frame to scale. Revisit this if those viewers
gain zoom of their own.

## Consequences

- A report's web fonts and web pictures do not load, as on the phone. Its links to the web do nothing; the Browser button opens
  the whole page where they work.
- A kit's comments do not reach a session from the Mac frame (the phone's send sheet is not here). Kept comments last as long as
  the frame. So closing asks first (ec4c1682): the bridge tells the window only that the person typed in a field and has not copied
  (`dirty`, from real key or paste events and cleared by a copy or `clipboard.writeText` that has the words in it — never the words), and closing the
  window or a pane, a link to another page, Side by side, Preview → Source, and a sidebar click or a session link that would replace a document pane ask «Keep open / Close anyway» in the app. Source view, the phone
  frame (0011) and a pane that goes because a session ended do not ask.
- The Source view of a page over 500 KB says it is too large; Browser or an editor reads it.
- ⌘+ / ⌘- / ⌘0 with the focus in a document zoom that document only (5c6ddf8f): the window lays the frame element out
  at 1/zoom of its box and scales it back with `transform` — the page's CSS, its policy and the bridge are untouched, and the
  keys still reach the window through main's `before-input-event`. Kept per path in memory, not saved.
- A page can make the preview show another page of its own folder (or below it) without a click — even in `~/Downloads`, where
  its token serves nothing beside it. It is a page the person could open; the new page gets its own token and frame.
- A page can still send itself out over WebRTC, which CSP cannot stop (as 0011). It holds no API answer and no cookie.

## Reversal

- If reports need to send comments to a session from the Mac, add the phone's send sheet and its messages to the bridge (0011).
- If a real browser tab is wanted (any site, login, downloads), that is the backlog's (b): a `WebContentsView` with its own
  session, decided separately — not a loosening of this frame.
- A plugin panel's looser policy (0016) is not a reason to loosen this frame: a report is a file the chat named, a plugin is
  code the person installed and was warned about.
- If web fonts turn out common, add their hosts to `style-src`/`font-src`, knowing each open then tells that host.
