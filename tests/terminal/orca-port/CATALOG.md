# Orca daemon tests → our pty daemon (decision 0023): catalogue

- **Source A:** stablyai/orca, commit `04039cd`, MIT. `src/main/daemon/**/*.test.ts` (53 files) and
  `native/orca-terminal-host/tests/daemon_integration.rs` (4 tests).
- **Source B:** herdr docs `session-state.mdx`, `persistence-remote.mdx`, Apache-2.0 — rules turned into cases.
- **Target:** `src/main/ptyDaemon/{protocol,ptyDaemonEntry,PtyDaemonClient}.ts`, `TerminalManager.ts`, decision 0023.
- **Date:** 2026-12-06. Ported in T389 (`../t389-orca-port-unit.spec.ts`, group files in this folder — see
  [`SOURCE.md`](SOURCE.md)); the per-row tables below are as first catalogued, the summary is after the review fixes.
- **Our code as read:** commit `384feb17` (and `out/main/ptyDaemon.js` built from it). Every `file:line` below and
  every «today» / probe result refers to that commit. While this catalogue was written, uncommitted changes appeared
  in the working tree (`ptyDaemonEntry.ts`, `PtyDaemonClient.ts`, `protocol.ts` — «cross review R1/R5/R6/S1/S2»);
  see the status table at the top of «Gaps» for which gaps they touch. Re-check line numbers after they land.

How to read a row:

- **port** — the behaviour applies to us. The last column restates the original's inputs and expected values
  against *our* messages (`hello` · `spawn` · `attach` · `attached` · `input` · `resize` · `clear` · `kill` · `list`
  · `shutdown` → `hello` · `reply` · `output` · `exit` · `saved`). «Today» says what our code does now, where it was
  run (probe scripts against the built `out/main/ptyDaemon.js`, run as `ELECTRON_RUN_AS_NODE=1 electron`, temp dir,
  2026-12-06 — the scripts were scratch files, not committed). A «today: FAIL» port row is a bug to port as
  `test.fail(true, 'orca-port bug: …')`, as `ovis-port` does.
- **fixme** — applies, but needs a subsystem we do not have yet (stage-2 handover, backpressure, a patched
  serializer, daemon discovery). Port as `test.fixme` with the values given.
- **n/a** — a design difference makes it meaningless here (named in the reason).

Counting: one row per `it(`/`test(` call site in the source; an `it.each` is one row and its row count is noted;
the snapshot file's `for` loop is one call site (5 generated cases, listed inside the row).

## Summary

**Current — the Orca-design pass (2026-12-07, protocol 2; protocol 3 since the fifth review changed only the contract
row's shapes, no row moved) — `~/briefs/pty-daemon-orca-dev-1206.md`.** The counts further down are earlier states,
kept as a record; this table and the «T389 runs 81 tests» line below it are the ones that hold.

| Source | Original cases | port | fixme | n/a |
| --- | ---: | ---: | ---: | ---: |
| Orca TS tests (53 files) | 276 | 26 | 24 | 226 |
| Orca Rust integration (`daemon_integration.rs`) | 4 | 2 | 1 | 1 |
| herdr docs rules | 13 | 9 | 2 | 2 |
| **Total** | **293** | **37** | **27** | **229** |

- n/a → port (4), all `daemon-stream-backpressure` (`stream.ts`): «a respawn under the same id starts clean after its
  predecessor exited while paused» and «a respawn does not inherit keep-tail dropping …» (one test), «a viewerless
  producer is skipped until a client attaches, then pauses again», «closing one connection drops only that
  connection's delivery credit». They were n/a because we had no per-session queues; the daemon now has them.
- port, restated: «pauses a flooding session on its own backlog and never pauses its quiet sibling» (per session now,
  the quiet sibling is no longer paused with it) and «sheds a stalled consumer at 60 s …» (keep-tail + `gap`: the
  client is not disconnected — the 12-06 restatement «is disconnected» was the old design).
- `test.fail` → plain test: G13 (`lifecycle.ts`, host loss carries `hostLost`).
- Fenced kill / incarnations: the design-difference row below changed (we now have `gen` on every message and a
  fenced `kill`), but the `daemon-fenced-termination` rows stay n/a — they test idle-guarded ends, agent owners and
  process inspection, which we still do not have.
- T389 runs 81 tests: 50 pass, 0 `test.fail`, 31 `test.fixme`. T397 (`../t397-pty-daemon-orca-design-unit.spec.ts`)
  holds the cases this pass found by design rather than by a ported Orca test (incarnation exit, dropped-connection
  spawn adopted, token race, protocol-1 daemon left alone).

### Earlier counts (record — superseded by the table above)

After the cross-review fixes (working tree on top of `384feb17`: R1, R4, R5, R6, S1, S2), as ported in T389:

| Source | Original cases | port | fixme | n/a |
| --- | ---: | ---: | ---: | ---: |
| Orca TS tests (53 files) | 276 | 22 | 24 | 230 |
| Orca Rust integration (`daemon_integration.rs`) | 4 | 2 | 1 | 1 |
| herdr docs rules | 13 | 9 | 2 | 2 |
| **Total** | **293** | **33** | **27** | **233** |

As first catalogued (against `384feb17` alone): 23 / 23 / 230, 2 / 1 / 1, 9 / 2 / 2 — total 34 / 26 / 233.

**After the review fixes — what moved:**

- fixme → port (2): both `daemon-stream-backpressure` rows («pauses a flooding session …», «sheds a stalled consumer
  at 60 s …»). R6 added a per-client 4 MB high water that pauses the ptys sending to a client, and a stall rule
  (`CLIMANAGER_PTY_DAEMON_STALL_MS`, default 60 s). Ours pauses the quiet sibling too when it sends to the same
  client — the test asserts the catalogue's restatement (bounded memory; both flow again once the client reads).
- port → fixme (3): ndjson «recovers after malformed JSON …», «drops oversized complete lines …», «discards oversized
  partial lines …». S2 made it deliberate that a line that is not a JSON object with a string `t`, or one past
  PTY_DAEMON_MAX_LINE_BYTES, closes that connection only (Orca drops the line and keeps reading). «recovers …» passed
  before S2 and is a fixme now for that reason.
- today FAIL → PASS, still port: ndjson «measures multibyte payloads in UTF-8 bytes» (S2 counts bytes; the at-the-cap
  half is not run — 64 MiB fixed cap); frame validation `null` rows pre-auth and authed (G1 — S2 drops a non-message
  line and no longer re-handles the buffer; pre-auth junk now closes **without** a hello reply, asserted as ours).
- Still gaps, ported as `test.fail(true, 'orca-port bug: …')`: G13 (host loss is a bare
  `exitCode: -1` — the «one exit each» half of that row passes and is a plain test). G9, G2, G11 and G12 were fixed afterwards
  and are plain tests.
- The 65535×65535 half of the Rust torture row stays a fixme: run as-is it would make the daemon allocate ~51 GB.

Then (superseded): T389 ran 77 tests: 40 pass, 5 `test.fail`, 32 `test.fixme` (the snapshot loop row generates 5
fixme tests; each `it.each` row is one test).

**Known gap in both the daemon and main's mirror (not a ported row):** G14 — the attach snapshot is the stock
serializer, and so is `TerminalMirror.snapshot`, which a reopened window and a reloaded renderer draw from. A
wrap-pending cursor and a scroll region are lost on either path; through the daemon it is T398 3a · 3b (`test.fail`).
The fix is one serializer both use — waiting on a person (a shared module).

Design differences that decide most n/a rows (from 0023 and the code):

| Orca has | We have |
| --- | --- |
| control + stream sockets, `binary-v1` frames negotiated per stream | one socket per client, JSON lines only (`protocol.ts` `takeLines`) |
| provider relay, tool relay front, agent ownership claims | none — the daemon only hosts ptys |
| Windows executable host copied out of the bundle, ConPTY | macOS/Unix, daemon = the app's own executable with `ELECTRON_RUN_AS_NODE=1` |
| daemon-side history (`checkpoint.json`, `output.log`, `meta.json`) | none in the daemon; the app's `ScrollbackStore` keeps disk history |
| shell-readiness markers, typeahead barrier, startup command injection | none; the app types start commands itself (Control API invariant 4) |
| fenced / idle-guarded kill with incarnation ids, process inspection | since protocol 2: `gen` incarnation on every message and a fenced `kill { id, gen }`; no idle guard and no process inspection — the app does PID walks itself |
| several protocols attachable at once, router, legacy retirement, handover | one protocol per socket (`v<n>.sock`); a new protocol starts its own daemon; no handover (stage 2) |
| producer pause, per-session backlog caps, stall shedding | since protocol 2: per (client, pty) queues 200/32 KiB, keep-tail + `gap` after 60 s (no client is shed) |

---

## A. Orca TypeScript tests

### emulation/testing/terminal-snapshot-serialize-roundtrip.test.ts (13)

Why it matters: an adopted program keeps running and keeps emitting *relative* cursor motion into the terminal
rebuilt from the daemon's snapshot (`ptyDaemonEntry.ts:194` → `TerminalMirror.adopt` → the renderer). Orca patched
`@xterm/addon-serialize` and added `serializeWithAbsoluteCursor`; we call the stock `serialize({ scrollback })`.

Harness to port (no pty needed): source terminal with the daemon's options
`new Terminal({ cols, rows, scrollback, scrollOnEraseInDisplay: true, allowProposedApi: true })` + `SerializeAddon`,
write the source and wait for the write callback, take `serialize({ scrollback: 2000 })` (exactly what `attach`
sends), write that into a fresh terminal of the same size, then write the suffix. Defaults: cols 10, rows 5,
scrollback 100 unless the row says otherwise. `visible` = `translateToString(true)` of rows `baseY..baseY+rows-1`;
`trimmed` = visible with `trimEnd()`. `HEADER` = `'HEADER1\r\nHEADER2\r\nHEADER3'`.

«Today» = run 2026-12-06 with our `@xterm/headless` 6.0.0 + `@xterm/addon-serialize` 0.14.0 and those options:
4 of 17 generated cases pass.

| Case (verbatim) | Class | Reason | Input → expected (our harness) · today |
| --- | --- | --- | --- |
| restores bold set immediately after dim is cleared (minimized repro) | fixme | needs Orca's addon patch (SGR 22 then 1 ordering) | src `\x1b[2mA\x1b[22m\x1b[1mB` → cell (0,1) chars `B`, bold true, dim false · today FAIL: bold 0, dim 0 |
| HeadlessEmulator snapshot restores the exact cursor (minimized repro) | fixme | needs absolute-cursor serialize (wrap-pending) | 10×5, src `0123456789\x1b[3;5H` → cursorX 4, cursorY 2, visible[0] `0123456789` · today FAIL: cursor (3,2) |
| fixes the wrap-pending off-by-one inside the alt screen too | fixme | same | 10×5, src `\x1b[?1049h0123456789\x1b[3;5H` → buffer type `alternate`, cursor (4,2) · today FAIL: (3,2) |
| restores scrolled-back buffers with the cursor at its base-relative spot | port | stock serialize already does it | 10×3, scrollback 50; write `line${i}\r\n` for i=0..7, then `\x1b[2;3H` → restored cursorX/Y = source's, visible equal, `buffer.active.length` equal · today PASS |
| continues burst output below the header from a headless snapshot inside a scroll region | fixme | needs DECSTBM + wrap-pending in the snapshot | 10×8, src `${HEADER}\x1b[4;8r\x1b[8;1H0123456789` → after restore cursor [10,7]; then write `\r\nburst1\r\nburst2` → trimmed `['HEADER1','HEADER2','HEADER3','','','0123456789','burst1','burst2']` · today FAIL: `['HEADER3','','','','','0123456789','burst1','burst2']` (scroll region lost, header scrolled away) |
| continues output where the source would ${name} (loop, 5 cases, 10×8, saved cursor passed) | fixme | needs DECSTBM, DECOM, DECSC, wrap-pending in the snapshot | **with origin mode**: src `${HEADER}\x1b[4;8r\x1b[?6h\x1b[5;1H0123456789`, suffix `X\r\nburst1` → `['HEADER1','HEADER2','HEADER3','','','0123456789','X','burst1']`, cursor [6,7] · today FAIL `['XEADER1','burst12','HEADER3',…]` [6,1]. **with a saved cursor**: src `${HEADER}\x1b[6;3H\x1b7\x1b[8;1H0123456789`, suffix `\x1b8burst1` → `['HEADER1','HEADER2','HEADER3','','','  burst1','','0123456789']`, [8,5] · today FAIL [6,0]. **on a row above the last written row**: src `\x1b[3;1Hzzz\x1b[1;1Habcdefghij`, suffix `X` → `['abcdefghij','X','zzz','','','','','']`, [1,1] · today FAIL `['abcdefghiX',…]` [10,0]. **after a styled wide edge cell**: src `${HEADER}\x1b[4;8r\x1b[8;1H01234567\x1b[1;31m界\x1b[0;32m`, suffix `X` → `['HEADER1','HEADER2','HEADER3','','','','01234567界','X']`, [1,7] · today FAIL (rows shifted up by one). **after the edge was erased, keeping the saved cursor**: src `${HEADER}\x1b[6;3H\x1b7\x1b[4;8r\x1b[8;1H0123456789\x1b[44m\x1b[2K`, suffix `X\x1b8Y` → `['HEADER1','HEADER2','HEADER3','','','  Y','','X']`, [3,5] · today FAIL `['YEADER1',…,'         X']` [1,0] |
| keeps the wrap pending on the alternate screen inside a scroll region | fixme | same | 10×8, src `\x1b[?1049h${HEADER}\x1b[4;8r\x1b[8;1H0123456789` → type `alternate`; write `\r\nburst1` → `['HEADER1','HEADER2','HEADER3','','','','0123456789','burst1']` · today FAIL (header scrolled) |
| keeps the edge cell style and the live pen | port | passes with stock serialize | 10×8, src `${HEADER}\x1b[4;8r\x1b[8;1H012345678\x1b[1;31mZ\x1b[0;32m`, suffix `X` → cell (6,9) `Z` bold fg 1; cell (7,0) `X` not bold fg 2 · today PASS |
| keeps an erased wrap-pending row empty for copy | fixme | wrap-pending cursor | 10×8, src `0123456789\x1b[2K` → visible[0] `''`, cursorX 10 · today FAIL: cursorX 9 |
| keeps the colors of an inverse blank edge | fixme | wrap-pending cursor | 10×8, src `\x1b[31;44;7m123456789界\x1b[?47h\x1b[1;1H0123456789\x1b[?47l` → cursorX 10; cell (0,9) inverse, fg 1, bg 4 · today FAIL: cursorX 9 (colours kept) |
| lets a combining mark that arrives after replay join the edge cell | port | passes | 10×8, src `${HEADER}\x1b[4;8r\x1b[8;1H012345678e`, suffix `́X` → visible.slice(6) `['012345678é','X']` · today PASS |
| does not link reprinted cells to a link left open for later output | fixme | stock serialize drops OSC 8 | 10×8: source writes ``0123456789\x1b]8;;https://example.com/live\x1b\\`` (link left open); restore, write `X\x1b]8;;\x1b\\`; re-serialize the restored terminal → starts with `0123456789` and contains ``\x1b]8;;https://example.com/live\x1b\\X`` · today FAIL: `"0123456789\x1b[4mX"` (no OSC 8 at all) |
| does not repaint another row when origin mode cannot address the cursor row | port | passes | 10×8, src `\x1b[2;4r\x1b[4;1HKEEP\x1b[8;1H0123456789\x1b[?47h\x1b[?6h\x1b[8;1Habcdefghij\x1b[?47l` → trimmed `['','','','KEEP','','','','0123456789']` · today PASS |

### endpoint/publication/testing/daemon-socket-endpoint-path.test.ts (2)

| Case | Class | Reason | Input → expected · today |
| --- | --- | --- | --- |
| creates a private dir the over-long data root can bind its socket in | port | we relocate long socket paths too (`PtyDaemonClient.ts:43-46`, `354`) | userData = `mkdtemp(tmpdir,'orca-long-')/` + `'x'.repeat(130)` → `ptyDaemonPaths(userData).socket` does **not** start with the data dir; it is `${os.tmpdir()}/climanager-pty-<sha256(dir).slice(0,12)>/v1.sock`; after `startDaemon` (or `ensure`) that folder's `mode & 0o777` is `0o700`; a `net.createServer().listen(socket)` succeeds · today: expected PASS for a fresh folder (not run) |
| never connects to a listener planted in a shared relocated dir | port | same relocation; the hello carries the token | same long data root; write the token; pre-create the relocated folder and `chmod 0o777`; plant a server there that answers every chunk with `{"t":"hello","ok":true,...}\n` → `new PtyDaemonClient(paths, launch).ensure()` rejects (Orca message: `not a private directory`), the planted server accepted **0** connections and received nothing · today FAIL by reading: `mkdirSync(..., { mode: 0o700 })` does not change an existing folder and nothing checks owner/mode before `net.connect` + hello with the token (`PtyDaemonClient.ts:272`, `317`) — gap G9 |

### executable-host/windows/daemon-host-manifest.test.ts (1) · testing/daemon-host-prune.test.ts (1) · testing/daemon-host-relocation.test.ts (34)

All **n/a**: Orca copies a signed daemon host out of the install on Windows and prunes old copies by pid records.
We run the daemon from the app's own executable (0023 «Decision»; the copied helper is only the stage-3 fallback).

| Case | Class | Reason |
| --- | --- | --- |
| copies a filtered folder on Windows without opendir and fails cleanly on a missing subfolder | n/a | Windows host copy |
| runs one staging walk for overlapping callers and a fresh one after it settles | n/a | host staging prune |
| reuses a cold copy fingerprinted from its own bytes instead of copying again | n/a | host copy |
| leaves the lookup no source code to reread after a cold copy | n/a | host copy |
| finds a published host on a fresh start without synchronous reads | n/a | host copy |
| hashes each file once when the hook lookup and the launch start together | n/a | host copy |
| rematerializes a host whose copied addon went missing | n/a | host copy |
| refuses to copy anything when the install lost the process-tree binary | n/a | host copy |
| refuses a cold copy when the install lost the registry addon | n/a | host copy |
| copies only daemon-entry.js and its reachable chunk closure, skipping unrelated chunks | n/a | host copy (we bundle `out/main/ptyDaemon.js` as a second main entry) |
| refuses a cold copy when a chunk required by daemon-entry.js is missing | n/a | host copy |
| fails open on a missing required input, leaving no dest or staging dir | n/a | host copy |
| rejects a copy whose code no longer matches the fingerprint | n/a | host copy |
| rejects a fresh copy when a code file it already copied changes mid-copy | n/a | host copy |
| rejects a fresh copy when a code file appears after listing | n/a | host copy |
| rejects a fresh copy when an absent optional code folder appears mid-copy | n/a | host copy |
| rejects a cold copy when a daemon closure chunk changes mid-copy | n/a | host copy |
| does not retain deleted staging trees in the closure cache across failed publications | n/a | host copy |
| rejects a staged process-host copy missing an export the install declares | n/a | host copy |
| rejects a missing required folder and skips a missing optional one | n/a | host copy |
| removes a copy without following a junction out of it | n/a | host copy removal |
| removes a copy holding a read-only file | n/a | Windows only |
| removes a copy without following a file link out of it | n/a | host copy removal |
| removes unpinned non-current version dirs, keeping current and pinned | n/a | per-version host dirs |
| keeps a version pinned after the snapshot when the removal-time recheck sees it live | n/a | per-version host dirs |
| keeps a host when its pid liveness query is permission denied | n/a | per-version host dirs (pid-record rules: see unlisted-session) |
| keeps a host when its pid liveness query is unavailable | n/a | same |
| skips pruning when the runtime directory cannot be read | n/a | same |
| keeps a version live when any of its pid records is live | n/a | same |
| quarantines a record torn inside the pid digits | n/a | same |
| never quarantines a corrupt record that was just written | n/a | same |
| vetoes pruning while a pid salvaged from a corrupt record still answers | n/a | same |
| quarantines a corrupt record naming no live pid so pruning resumes next launch | n/a | same |
| vetoes pruning without quarantine when a pid record cannot be read | n/a | same |
| reclaims nothing for a packaged host with no asar root (orcad on win32) | n/a | same |
| pins the app version of a live daemon pid file and skips dead ones | n/a | same |

### history/** (5 files, 37) — all n/a: the daemon keeps no history files

Our daemon holds history only in memory (its mirror); disk history is the app's `ScrollbackStore` (0008). The one
analogue worth keeping — file modes of what the daemon *does* write — is listed under gap G10.

| File · case | Class | Reason |
| --- | --- | --- |
| history-reader · classifies structurally invalid metadata as unreadable: %s (`it.each`, 6 rows) | n/a | no `meta.json` |
| history-reader · classifies structurally invalid checkpoint JSON as unreadable: %s (`it.each`, 3 rows) | n/a | no `checkpoint.json` |
| history-reader · classifies unsafe checkpoint fields as unreadable (`it.each`, 5 rows) | n/a | same |
| history-reader · falls back to scrollback.bin when checkpoint.json is corrupt | n/a | same |
| history-reader · restores from scrollback.bin when checkpoint.json is absent | n/a | same |
| history-reader · classifies a sole corrupt incremental log as unreadable | n/a | no incremental log |
| history-reader · classifies an unsafe sole-log resize as unreadable | n/a | same |
| history-reader · flags a malformed current-generation log when checkpoint fallback restores | n/a | same |
| history-reader · flags a torn current-generation log while restoring its complete prefix | n/a | same |
| history-reader · truncates alt-screen from scrollback.bin fallback | n/a | cold restore from raw bytes; our seed `history` is already a serialized mirror |
| history-reader · returns decoded session ids for encoded on-disk directories | n/a | no per-session dirs |
| history-reader · does not enumerate quarantined bundle metadata as live sessions | n/a | same |
| terminal-history-metadata · never corrupts meta.json or loses reopen fields when async resize-model stamping overlaps sync updates | n/a | no meta.json |
| terminal-history-metadata · keeps meta.json valid and preserves sync close fields when probed cwd update overlaps sync close | n/a | same |
| terminal-history-metadata · bounds interrupted writes to a single meta.json.tmp file and replaces it on the next write | n/a | same |
| history-manager · quarantines the complete unreadable generation before opening a replacement | n/a | no history generations |
| history-manager · fails closed when the frozen recovery generation changes | n/a | same |
| history-manager · leaves persistent protection when the quarantine rename cannot start | n/a | same |
| history-manager · rejects a freeze-verified writer for a protected recovery generation | n/a | same |
| history-manager · rejects a consumed recovery freeze token | n/a | same |
| history-manager · writes endedAt for open sessions to prevent false cold-restore | n/a | same |
| history-manager · deletes quarantined recovery owned by the session | n/a | same |
| history-manager · disables writes after fs error and does not throw | n/a | same (the daemon's only write paths are `daemon.pid` and the log, both try/caught or at start) |
| history-manager · tombstones a session tree and finishes teardown before reclamation | n/a | same |
| history-manager · reclaims tombstones left by a quit mid-removal on the next construction | n/a | same |
| history-manager · restores last probed cwd without OSC 7 across incremental logs, checkpoints, and cd back to spawn | n/a | no cwd tracking in the daemon |
| history-manager · preserves endedAt and exitCode when probed cwd updates race closeSession | n/a | same |
| terminal-history-log · rejects bad magic and unknown format versions | n/a | no log codec |
| terminal-history-log · rejects the whole log on a batch sequence gap | n/a | same |
| terminal-history-log · truncates a torn final frame and keeps the complete prefix | n/a | same |
| terminal-history-log · treats a record frame before any batch frame as unreadable | n/a | same |
| terminal-history-permissions · pins 0o700 on the session directory and 0o600 on meta.json | n/a | no session dirs (analogue: `pty-daemon/` 0700 — T386 checks socket and token) |
| terminal-history-permissions · pins 0o600 on checkpoint.json, which holds verbatim scrollback | n/a | same |
| terminal-history-permissions · pins 0o600 on output.log | n/a | same (analogue: `daemon.log` — G10) |
| terminal-history-permissions · tightens a checkpoint tmp left behind by an older daemon before renaming it | n/a | no tmp files (analogue G10: pre-existing files are not tightened) |
| terminal-history-permissions · leaves a session under an open recovery freeze alone | n/a | no recovery freeze |
| terminal-history-permissions · still writes history when chmod itself throws | n/a | no history (our `chmodSync` on the socket is already try/caught, `ptyDaemonEntry.ts:350-352`) |

### protocol/daemon-protocol-bump.test.ts (5)

| Case | Class | Reason | Input → expected · today |
| --- | --- | --- | --- |
| a relay capability ships only with a daemon protocol bump | port | the same guard applies to our message set — 0023 says «bump whenever a message changes shape or meaning» | a frozen table of what protocol 1 shipped, compared with `protocol.ts`: `1 → client: hello{token,protocol} · spawn{rid,id,file,args,cwd,cols,rows,env,history?} · attach{rid,id} · attached{id} · input{id,data} · resize{id,cols,rows} · clear{id} · kill{id} · list{rid} · shutdown{}`; `daemon: hello{ok,protocol,pid,generation,error?} · reply{rid,ok,pid?,terminals?,attach?,error?} · output{id,data} · exit{id,exitCode,signal?} · saved{id,rows}`. Test: the set in `protocol.ts` equals the row for `PTY_DAEMON_PROTOCOL`; adding a kind or field without a new row fails. Also `socketFileName()` === `` `v${PTY_DAEMON_PROTOCOL}.sock` `` · today: no such test |
| a relay needing the tool front is reattached only where the front is served | n/a | no relay / tool front |
| the build compatibility contract follows the daemon protocol | n/a | no build compatibility contract file; one protocol per socket |
| the parser accepts our own build's compatibility metadata | n/a | same |
| native/orca-terminal-host matches PROTOCOL_VERSION | n/a | one source of the number (`protocol.ts`) shared by daemon and client |

### provider-relay/** (11 files, 55) — all n/a: no provider relay

Each row: **n/a** — the daemon relays no agent chats (0023 hosts ptys only). Titles verbatim:

| File | Cases |
| --- | --- |
| provider-relay-attachment.performance | wait on a backed-up stream without polling, and ask again once it drains |
| provider-relay-chat-index | lists only the named chats' live relays, and asks for every relay past the key limit |
| provider-relay-cut (2) | reports the named items with where the client saved through, replaced by each naming ack, and none past a spool drop · moves exactly the named items to continuation rows, and guesses only without names |
| testing/daemon-live-session-count | counts live relays with live PTYs, so no stop or replace decision ends a running chat |
| testing/provider-relay-detached-cap (5) | is never idle-stopped while that output is unread · caps an agent whose turn is only waiting on an approval, never one running a command or an unblocked turn · is stopped 24 h after its detach once idle with unread output or with work unknown, on one timer; busy work never · reports a cap stop whose work had all ended as finished, so its chat gets no restart offer · ends a spawned agent no app attached soon after, its spawn reply lost |
| testing/provider-relay-idle-stop (7) | is idle exactly when no turn, approval or agent-reported background command is open · counts lines the app had not acked at detach, and never stops without an open set · counts an app request named as work (an ACP turn) until the agent answers it · still counts a background command from before the first restart at the second quit · names a background command that ended while detached, once only, so the next app settles it · an app killed after it saw handed work end never leaves the next app that work open · work a detach could not account for holds that window only, never the next app |
| testing/provider-relay-line-reader (4) | stitches a line spilled to disk back whole, in order with the lines around it · delivers a line whole from memory when the spill file cannot be created · never lets a leftover spill file prefix the next spilled line · ends at a line past the max size, spilled or not, and delivers nothing after it (note: Orca *ends* a relay stream at an oversized line — the same policy our socket has, but for agent lines, not the control socket) |
| testing/provider-relay-pending-requests.performance (2) | parses no tool output that only quotes an answer key · re-parses no held request when the app lets go and no fixed reply can match |
| testing/provider-relay-pending-requests (18) | keeps an unanswered agent request through a spool ack and reattach, until the client answers it · tells the next attach its replay starts inside a cut item only when an ack gave one up · asks a paused relay's client again until it acks, so one short answer never stalls the agent · never replays a request the client already answered, while an unanswered one is still asked · pauses an agent owed 256 answers, and still drains its tail once it exits · pauses the agent once a megabyte sits unacked, and resumes once acked · detects a held request whose line spilled to disk once it is stitched back · stops a superseded attach from sending once another client takes the relay over · sends a line the agent prints during a takeover to the new client exactly once · keeps the latest start answer and state line, and lists unanswered work requests · keeps nothing for a malformed spec, and drops a kept line its too-large successor replaced · answers a housekeeping request itself only while no app is attached, and never replays it · answers a held housekeeping request once the app lets go, unless its answer is being written · never answers a request that asks the person, whatever the spec names · never keeps a tool's output that quotes a kept update kind in place of the real update · keeps an accepted request whose answer says nothing, at its answer · preserves a note-only keep spec as launchNote on attach and ignores an empty note · marks only a whole-item approval as not started, until it is answered |
| testing/provider-relay-spool (11) | replays every unacked line once, in seq order, across detach and reattach, then frees the file · replays a detached line longer than a read chunk intact, multibyte characters included · keeps detached lines in memory when the spool file cannot be written, losing none · pauses the agent at the detached cap and resumes once a client attaches, never dropping a line · replays the whole memory tail even when an ack compacts memory mid-replay · keeps a held replay from keepFrom on for a later attach even when the ack passes it, past the memory cap · a detach while lines are kept can still read the ones the client never acked · round-trips raw spool rows of any content through the file and its compaction, and never replays a torn last row · keeps an attached client's kept span in memory, writing nothing to disk until it outgrows memory · releases a live keep as a cut at the memory cap, writing nothing to disk · keeps a held replay past the file cap up to its held cap, then names what it dropped, and a later attach replays only what is left |
| testing/provider-relay-work-markers.performance (3) | parses no streamed update whose escapes cannot spell a marker value · still reads a call end whose status is spelled with escapes · reads no line for carried work that no marker can end |

### providers/lifecycle/daemon-provider-restart.test.ts (1)

| Case | Class | Reason | Input → expected · today |
| --- | --- | --- | --- |
| ends its sessions as host loss, not as a stop that was never confirmed | port | when our daemon goes, every pty on the client is ended (`PtyDaemonClient.ts:302-315`) | client with two spawned `DaemonPty` (`/bin/sh`, 80×24) and one request in flight; SIGKILL the daemon (pid from `daemon.pid`) → each `DaemonPty` emits **exactly one** exit `{ exitCode: -1 }`, the in-flight request resolves `{ ok: false, error: 'disconnected' }`, `onLost` fires once. Orca also requires the exit to say *why* («Agent process lost; its terminal host or session is gone») — ours cannot (G13) · today: the one-exit part expected PASS (not run); the cause part FAIL |

### providers/routing/daemon-newer-protocol-relay-clients.test.ts (1)

| Case | Class | Reason | Input → expected · today |
| --- | --- | --- | --- |
| only ever carries relay requests, and never a spawn or a notify | port | restated as «a client of another protocol never drives this daemon» (we have no relays: nothing is carried) | daemon protocol 1 with a `survivor` pty; a raw client sends `{t:'hello',token,protocol:2}` then, in the same write, `spawn`/`kill`/`shutdown`/`list` lines → exactly one reply `{t:'hello',ok:false,protocol:1,error:'protocol'}`, the connection closes, no reply to the rest, `survivor` still listed `exited: null` from another client, daemon alive · today PASS (probe: `protocol 2 hello` → `error:'protocol'`, closed) |

### providers/routing/daemon-router-drained-legacy.performance.test.ts (6)

| Case | Class | Reason | Input → expected · today |
| --- | --- | --- | --- |
| retires empty legacy generations after discovery while keeping generations with live PTYs or relays untouched | fixme | the app does not discover older-protocol daemons (stage 2) | when stage 2 lands: an app that finds `v1.sock` with 0 ptys asks it to exit; one with live ptys is left alone |
| retires a legacy generation once its last PTY exits and no relays remain | port | our daemon is meant to exit by itself when nothing is left (idle exit) | `CLIMANAGER_PTY_DAEMON_IDLE_MS=1500`; spawn `/bin/sh -c 'exit 3'`, wait for `{t:'exit',exitCode:3}`, close the client → daemon pid gone within 1.5 s + 1 s check · today **FAIL** (probe: alive 4 s later — the exited entry still counts, `ptyDaemonEntry.ts:361`) — G11 |
| retries legacy retirement after an overlapping spawn completes | n/a | nothing ever spawns into an older daemon (stage 1) |
| keeps rescheduling relay-only rechecks across closed admission and transient inventory errors until retired | n/a | no relays |
| backs relay-only rechecks off to a 30 min cap while a relay stays live | n/a | no relays |
| drops a legacy generation whose in-flight retirement completes across restart handoff | fixme | handoff (stage 2) |

### providers/routing/daemon-router-retired-legacy-attach.test.ts (1)

| Case | Class | Reason |
| --- | --- | --- |
| skips a legacy daemon that already accepted idle retirement and lands on the current daemon | fixme | needs the stage-2 router (attach-only reattach across generations); today an id held by an old-protocol daemon is simply unreachable |

### providers/routing/daemon-unlisted-session.test.ts (9) — fixme, but note gap G10 first

Orca asks: «could a daemon nobody asked still run sessions?» by reading `daemon-v<n>.pid` records of other protocols.
We have nothing that reads other daemons' records, and our record is **one** file `daemon.pid` for every protocol
(`ptyDaemonEntry.ts:353`), so a v2 daemon overwrites a living v1 daemon's record. Port these when the record becomes
per-protocol (e.g. `daemon-v<protocol>.pid`, content `<pid>\n<generation>\n` as today). Function under test (to be
written): `mayUnaskedDaemonRunSessions(dir, askedProtocols)`.

| Case | Class | Input → expected |
| --- | --- | --- |
| counts an older daemon that is still alive and no adapter asked | fixme | `daemon-v5.pid` = `{"pid": process.pid}` (ours: `${process.pid}\n<gen>\n`), asked `{}` → true; asked `{5}` → false |
| ignores pid files that name no live process or no older protocol | fixme | empty dir → false; `daemon-vx.pid` = live pid → false |
| reads a pid file naming a process that has exited as no daemon | fixme | pid of `spawnSync(process.execPath,['-e',''])` → false |
| treats an unparsable or unreadable pid file as a daemon that may still run | fixme | `daemon-v5.pid` = `not a pid record` → true; `daemon-v5.pid` is a directory (EISDIR) → true |
| never probes a record whose pid is not a positive integer, and counts it as possibly running | fixme | pid −1, 0, 1.5 → true each, `process.kill` never called (signal 0 to ≤0 targets a group) |
| never lets a torn record name a process by its integer prefix | fixme | `{"pid": N.5`, `{"pid": Ne3,`, `{"pid": N` (N = an exited pid) → true each, no `process.kill` |
| reads a bare record as a pid only when it is plain digits | fixme | `1e3`, `0x10`, `0N`, `N.0` → true, no kill; `N\n` (N exited) → false |
| ignores a live pid file for the current protocol, which the inventory already asks | fixme | `daemon-v9999.pid` (= current) live → false |
| treats an unreadable runtime directory as possibly owned | fixme | missing dir → true; `null` → true |

### pty-subprocess/** (3 files, 6)

| Case | Class | Reason | Input → expected · today |
| --- | --- | --- | --- |
| conpty-startup-input-reader · keeps a system-ConPTY pane that never sends the bundled announcement | n/a | Windows ConPTY |
| conpty-startup-input-reader · keeps a respawn that landed on the system ConPTY | n/a | Windows ConPTY |
| conpty-startup-input-reader · still respawns a bundled pane without an input reader | n/a | Windows ConPTY |
| native-pty-spawn · retries on the system ConPTY when the bundled one cannot launch (#47506) | n/a | Windows ConPTY |
| spawn-environment · drops the inherited Chromium crashpad pipe but keeps an explicit one (#19792) | port | restated: the pty's environment is exactly what the app sent — nothing of the daemon's own process environment leaks in | spawn `/usr/bin/env` (cols 200) with `env: { PATH: '/usr/bin:/bin', ONLY: '1' }` → output variable names are exactly `PATH, ONLY, PWD, TERM` (TERM = `xterm-256color` from node-pty's `name`); none of `ELECTRON_RUN_AS_NODE`, `CLIMANAGER_PTY_DAEMON_DIR`, `CLIMANAGER_PTY_DAEMON_SOCKET`. App side: `TerminalManager.spawnSpec` env passes through unchanged · today PASS (probe) |
| spawn-environment · exports the pane handle from a daemon PowerShell PTY (#49580) | n/a | Windows / WSLENV |

### server/** (5 files, 11)

| Case | Class | Reason | Input → expected · today |
| --- | --- | --- | --- |
| daemon-request-router · a write to a session the host lost reads as host loss, not an unconfirmed stop | port | `input` to an id the daemon no longer has | after hello, `{t:'input',id:'gone',data:'x'}` → expected (Orca contract restated): the client learns the terminal is gone — an `{t:'exit',id:'gone',exitCode:-1}` (or an error reply) marked as host loss; daemon still serves · today **FAIL**: silently dropped (`ptyDaemonEntry.ts:211-213`) — G12 |
| daemon-request-router · a bare -1 with no producer cause still reads as an unconfirmed stop | n/a | no exit-cause taxonomy (see G13) |
| daemon-client-frame-validation · refuses the pre-auth frame %s on that connection only (`it.each`, 6 rows: `null`, `42`, `"hello"`, `[]`, `{}`, `{"type":"hello","version":"x"}`) | port | same pre-auth hello gate (`ptyDaemonEntry.ts:272-289`) | setup: a client spawns `survivor` (`/bin/sh`, 80×24). For each frame (ours for the last row: `{"t":"hello","protocol":"x"}`) a raw connection writes `<frame>\n` → gets a `{t:'hello',ok:false,…}` reply (Orca text: `Expected hello`) and is **closed within 5 s**; then the setup client's `list` still shows `survivor` with `exited: null` · today: `42`, `"hello"`, `[]`, `{}` PASS (`error:'token'`, closed), protocol row PASS (`error:'protocol'`); **`null` FAIL** — no reply, connection left open, `uncaught: TypeError: Cannot read properties of null (reading 't')` in the log — G1 |
| daemon-client-frame-validation · drops the authenticated connection that sends %s (`it.each`, 4 rows: `null`, `{}`, `{"type":"ping"}`, `{"id":123,"type":"ping"}`) | port | same; ours restated with `t` (`{"t":"ping"}`, `{"t":"ping","rid":123}`) | one write: hello, `{t:'list',rid:1}`, `<frame>`; a later write: `{t:'list',rid:2}` → Orca: hello ok then connection dropped, daemon still serving. Ours must at least: answer rid 1 once, then either close or answer rid 2 once — never wedge — and `survivor` still alive for another client · today: `{}` / ping rows PASS (ignored, rid 2 answered); **`null` FAIL**: replies were `hello, reply:1, reply:1` and rid 2 never answered — the connection is wedged for good (G1) |
| daemon-fenced-termination · advertises idle protection separately from manual fenced termination for older owners | n/a | no fenced kill, no legacy owners |
| daemon-fenced-termination · keeps the terminal open if work starts before an automatic workspace end | n/a | no idle-guarded kill (we never end a terminal automatically) |
| daemon-fenced-termination · refuses a listed agent owner before inspecting for running work | n/a | no agent ownership |
| daemon-fenced-termination · requires confirmation for extra processes in an otherwise idle shell launch chain | n/a | no process inspection in the daemon |
| daemon-fenced-termination · drops an abandoned process inspection before it can start a new capture | n/a | same |
| daemon-spawn-host-terminal-usage · counts each new spawn against the cap, and a reattach reports none | n/a | no host terminal cap |
| daemon-startup-notice · writes the notice of a fresh startup command into the pane | n/a | the app writes any notice itself; the daemon takes no startup command |

Exit paths worth recording even though the fenced rows are n/a: Orca's plain close signals the root and its
explicit end escalates to `forceKill` (SIGKILL) with a wait. Ours: `kill` → `dispose` → `pty.kill()` (node-pty
default **SIGHUP**), no wait, no escalation, and **no `exit` message** because the entry is deleted before `onExit`
runs (`ptyDaemonEntry.ts:145`, `153-164`). See G5.

### sessions/session-shell-ready-barrier.test.ts (2) · sessions/session-termination-controller.test.ts (2)

| Case | Class | Reason |
| --- | --- | --- |
| never sends Ctrl-U on shell-ready timeout when an rc-file reader may own stdin | n/a | no shell-ready barrier: the daemon injects nothing; start commands are typed by the app (Control API invariant 4) and queued input waits in `daemonStartInput` |
| clears unsubmitted typeahead on ready, but not after a submitted line (e.g. answered rc question) | n/a | same (ready marker `\x1b]777;orca-shell-ready\x07`, expected writes `[' \x15','claude\n']` — nothing like it in our daemon) |
| lets the producer pause again once every force-kill attempt is refused | n/a | no producer pause, no force kill (G5) |
| lets the producer pause again when a guarded teardown is cancelled before force-kill | n/a | same |

### shell-readiness/testing/bash-prompt-command-composition.test.ts (20) — all n/a

No PROMPT_COMMAND / DEBUG-trap / OSC 133 injection in our shells. Titles: normalizes trailing separators with errexit
enabled · finishes lifecycle after a top-level return in an inherited hook · composes an unset PROMPT_COMMAND with
nounset enabled · passes the foreground status to every array element · keeps a scalar ending in an odd backslash
isolated from Orca hooks · preserves an escaped trailing %s (`each`, 2 rows) · preserves BASH_REMATCH while
normalizing a scalar hook · preserves DEBUG visibility for inherited prompt commands without functrace · does not emit
command lifecycle for an empty prompt · forwards a DEBUG trap replaced after startup · does not resurrect a removed
DEBUG trap with functrace enabled · starts each command once, after its prompt, under functrace (%s) (`each`, 2 rows)
· does not treat a DEBUG trap query as a mutation · does not recurse when a user trap installs Orca preexec · hides
legacy dispatcher commands from a chained DEBUG trap · finishes a pending bash-preexec install (%s dispatch, %s,
profile `%s`) (`each`, 6 rows on macOS) · leaves the bash-preexec install to the first prompt after `%s` (`each`, 3
rows) · leaves the bash-preexec install to the first prompt for a multi-element legacy PROMPT_COMMAND (%s) (`each`, 2
rows on macOS) · starts the next command after its prompt when `%s` runs at a legacy prompt (%s) (`each`, 4 rows on
macOS) · does not suppress lifecycle for an exact foreground %s (`each`, 3 rows).

### terminal-host/** (5 files, 18) — all n/a: no process inspection or teardown guard in the daemon

| Case | Class | Reason |
| --- | --- | --- |
| foreground-agent-identity-check · accepts the agent the lookup found, whatever image hosts it | n/a | the app walks PIDs down from the shell pid; the daemon inspects nothing |
| foreground-agent-identity-check · rejects a process that took the pid after the agent was identified, even with the same name | n/a | same |
| foreground-agent-identity-check · rejects a replacement created before the lookup when the lookup recorded the agent creation time | n/a | same |
| foreground-agent-identity-check · rejects when creation time is unknown | n/a | same |
| terminal-host-idle-shell-proof · proves a macOS shell idle under its login wrapper, which keeps its own group on the terminal | n/a | same |
| terminal-host-idle-shell-proof · does not prove a shell idle from a capture older than the pane's latest input or output | n/a | same |
| terminal-host-idle-shell-proof · does not prove a shell idle while it has any child, even one detached from the terminal | n/a | same |
| terminal-host-process-inspection.performance · keeps a resting agent from per-pid reads alone, and captures once it exits | n/a | same |
| terminal-host-process-inspection.performance · confirms N resting agents polled together with one native read | n/a | same |
| terminal-host-agent-exit-watch · reports a silent agent exit once and keeps no watch afterwards | n/a | same |
| terminal-host-agent-exit-watch · keeps the watch through a read that could not see the foreground | n/a | same |
| terminal-host-agent-exit-watch · reports an agent that exited before its watch was armed | n/a | same |
| terminal-host-agent-exit-watch · releases the watch when the foreground is no longer an agent, when the pane exits, and on dispose | n/a | same |
| terminal-host-agent-exit-watch · answers a Windows read with the agent a lookup finds after the shell name was returned | n/a | Windows |
| terminal-host-agent-exit-watch · reads a Windows shell’s escaped children even when the pane asked for job membership only | n/a | Windows |
| terminal-session-teardown · releases a guarded teardown when its existing ancestry scan finds detached work | n/a | no idle-guarded teardown (descendant snapshot `{root 4242, descendants [4243]}` → refuse `running_work`) |
| terminal-session-teardown · keeps owning the shell and its detached work when shutdown joins a guarded teardown | n/a | no descendant sweep: our `shutdown`/SIGTERM disposes each pty with SIGHUP and exits at once — detached work (`setsid`, `trap '' HUP`) survives (G5) |
| terminal-session-teardown · ends the terminal the plain way when a tab close joins a guarded teardown that then refuses | n/a | plain close = signal the root, never force-kill — that is all our `kill` does (SIGHUP to the pty's process), but there is no joined/guarded path to test |

### tool-relay-front/** (5 files, 12) — all n/a: no tool relay front

refuses to retire while a front pipe is open, and retires once it closes · stop queueing past the unread bound,
however many relay ends follow · a tool call's daemon connection closing runs no idle check · never holds more
descriptors than its budget, however many connections arrive · holds at most 64 connections, answers the rest 503 at
once, and frees each on splice and close · counts connections it is answering, caps them, and closes them on dispose ·
answers a connection no app takes within the hold, and frees it · keeps live pipes at the cap however many connections
arrive · splices an agent connection only into one the app opened and authenticated · an older daemon offers no front,
so its chats stay app-bound · lives exactly as long as its relay, and a revoke takes only that owner · keeps nothing
from a malformed or oversized hand-over.

(The connection-budget idea — at most N accepted connections, the rest refused — would also cover our pre-auth gap
G6, but the cases are about HTTP splicing.)

### transport/framing/testing/daemon-stream-binary-negotiation.test.ts (1)

| Case | Class | Reason | Input → expected · today |
| --- | --- | --- | --- |
| falls back to NDJSON against a v%i daemon and keeps an event that shares the hello read (`it.each`, 1 row: 39) | port | the binary negotiation is n/a, but «a message that arrives in the same read as the handshake must not be lost» applies to our client | `TERMINAL_TEXT` = `'\x1b[1;32m✔\x1b[0m done ┌──┐ \u{1F680} "q" \\\r\n'`. Fake daemon (net server on a temp socket, token file written): (a) answers `hello` with `{t:'hello',ok:true,protocol:1,pid,generation}` **and** `{t:'output',id:'x',data:TERMINAL_TEXT}` in one `socket.write` → `ensure()` resolves, client `connected`, no throw (line is dispatched; dropped because `x` is not registered); (b) answers `attach {rid,id:'s1'}` with the `reply` (attach snapshot `''`, 80×24) **and** `{t:'output',id:'s1',data:TERMINAL_TEXT}` in one write → `attach('s1')` resolves and `pty.onData` delivers exactly `TERMINAL_TEXT` (held in `early`) · today: expected PASS by reading `PtyDaemonClient.ts:279-300`, `185-187`, `67-71` (not run) |

### transport/framing/testing/daemon-stream-binary-unicode.test.ts (5)

| Case | Class | Reason | Input → expected · today |
| --- | --- | --- | --- |
| preserves exact code units for %j (`it.each`, 3 rows: `'\ud83d'`, `'\ude00'`, `'😀�'`) | port | our frames are JSON lines; the code units must survive them | protocol unit: `takeLines(JSON.stringify({t:'output',id:'session',data})+'\n')` → `JSON.parse` gives `data` `===` the input (lengths 1, 1, 3). Note: these can only originate client→daemon (`input`); at the pty Node encodes a lone surrogate as U+FFFD (probe: `L\ud83dR` echoed as `L�R`) — that is the tty, not the protocol · today: expected PASS (well-formed `JSON.stringify` escapes lone surrogates) |
| keeps JSON fallback frames inside the byte cap and preserves sequence positions | port (half) | no per-frame byte cap or `seq` in our protocol; the round trip applies | `data = '\ud83d\x1b[32m"quoted"\n'.repeat(1000)` (15 000 code units) as one `output` line → parsed back identical. The `≤ 1024 bytes per frame` and `seq`/`rawLength` assertions are n/a · today: expected PASS |
| preserves Unicode split by the real shell recovery barrier | port (analogue) | no barrier, but pty reads split UTF-8 the same way | pty prints `\x1b[?1049hTUI\x1b]133;D;😀` + `'x'.repeat(4094)` + `\x07prompt` (e.g. `/bin/sh -c` with `printf`); concatenated `output` data for the id equals that string, contains no U+FFFD; the screen-wipe guard passes it unchanged · today: not run (node-pty decodes with `encoding: 'utf8'`, `ptyDaemonEntry.ts:108`) |
| carries an agent line as raw bytes and restores it exactly, split across socket chunks | port (analogue) | a client→daemon JSON line split mid-character across socket reads | line text `{"method":"item/delta","params":{"text":"é漢\\"quote\\" 😀 ` + `'x'.repeat(70_000)` + `"}}`; send `spawn` with `env: { PATH:'/usr/bin:/bin', BIG: <that text> }`, `file:'/bin/sh'`, `args:['-c','printf %s "$BIG" \| wc -c']`, written to the socket in **4093-byte** slices → reply ok and the pty prints `Buffer.byteLength(text)` · today: PASS for a smaller version (probe: `input` `A한😀B` split inside `한` and inside `😀` across three writes echoed intact — `client.setEncoding('utf8')`, `ptyDaemonEntry.ts:257`) |
| refuses a line UTF-8 cannot carry, so the caller sends it as JSON | n/a | JSON escapes lone surrogates; we never send raw bytes |

### transport/framing/testing/ndjson.test.ts (9)

Our framer: `takeLines` (`protocol.ts:84-93`) + the cap check in `serve` (`ptyDaemonEntry.ts:258-264`). To port the
size rows the cap must be injectable (it is a constant today) — e.g. an env override like
`CLIMANAGER_PTY_DAEMON_IDLE_MS`, then test with cap 24.

| Case | Class | Reason | Input → expected · today |
| --- | --- | --- | --- |
| measures multibyte payloads in UTF-8 bytes, not characters | port | our constant is named and documented in bytes | Orca: `{"data":"🐙"}\n` is 15 bytes → cap 15 passes, cap 14 throws. Ours: with cap N bytes, a pending line of N+1 UTF-8 bytes made of 3-byte characters (`'한'.repeat(k)`) is refused even though its `.length` is ≈ N/3 · today **FAIL**: the check counts UTF-16 code units (`buffer.length`, `ptyDaemonEntry.ts:260`) — at the real cap a line of `한` reaches ~192 MB before it trips — G7 |
| recovers after malformed JSON and parses next line | port | — | after hello, one write `bad\n{"t":"list","rid":1}\n` → reply rid 1, connection open, no `uncaught` in the log. (Orca also reports one error; we ignore silently — fine) · today PASS (`ptyDaemonEntry.ts:267-271`) |
| drops oversized complete lines and parses following messages | port | — | cap 24: `'x'.repeat(25)+'\n{"t":"list","rid":1}\n'` → Orca: one error mentioning `exceeds max 24 bytes`, rid 1 answered, connection kept · today **FAIL** by design: the whole connection is destroyed (`ptyDaemonEntry.ts:260-263`); for the app that is its only socket, so every pty gets `exit -1` (G7) |
| discards oversized partial lines until the next delimiter | port | — | cap 24: writes `{"too":`, then `"` + `'x'.repeat(24)` + `"}`, then `\n{"t":"list","rid":2}\n` → one error, rid 2 answered · today **FAIL** (connection destroyed once the buffer passes the cap) |
| retains a valid suffix when paused input overflows after an oversized partial line | n/a | our framer has no paused mode (we never stop reading a client) |
| does not drop data fed after queued records when the consumer resumes | n/a | same |
| does not dispatch a pending suffix ahead of queued records after re-pause | n/a | same |
| discards only the paused oversized tail after delivering older records across re-pauses | n/a | same |
| caps an actually incomplete paused suffix and recovers at the next delimiter | n/a | same |

### transport/stream/daemon-stream-backpressure.test.ts (17) · .performance.test.ts (7)

Orca's numbers, for whoever builds ours: per-session backlog **≥ 200 KiB → pause the producer**, **≤ 32 KiB →
resume**, global cap **4 MB**, a stalled consumer (no completed write) is **shed at 60 s** (+0.5–1.5 s) even while the
user types; typed input resumes a *draining* consumer without shedding. Our daemon has none of it (G4).

| Case | Class | Reason / restated expectation |
| --- | --- | --- |
| pauses a flooding session on its own backlog and never pauses its quiet sibling | fixme | needs per-client bounded queues. Restated: a client that stops reading while `flood` (`yes` / `cat words` loop) and `tui` (quiet `/bin/sh`) are attached → daemon RSS stays bounded; once the client reads again, `tui`'s output arrives and `flood` resumes. Today: RSS 82 MB → 703 MB in 10 s; 589 MB arrived in the 3 s after resume |
| sheds a stalled consumer at 60 s even while the user keeps typing | port (2026-12-07: keep-tail) | restated: a client that completes no read for 60 s while `input` keeps arriving every 1 s gets its queue trimmed to a tail; the pty runs again, the client stays connected and gets a `gap` when it reads |
| treats a client with no completed write as stalled, even one just created | n/a | internal to the producer-pause state machine |
| resumes a draining consumer on typed input without shedding | n/a | same |
| sheds a held session at 60 s even while a sibling's writes keep completing | n/a | same |
| pauses afresh after a detach released the pause, and still sheds at 60 s | n/a | same |
| a respawn under the same id starts clean after its predecessor exited while paused | port (2026-12-07) | killed and spawned again under the same id while the client does not read: the new pty runs (`stream.ts`) |
| pauses a respawn whose id earlier answered exited | n/a | same |
| a respawn does not inherit keep-tail dropping from its stalled predecessor | port (2026-12-07) | same test as the row above: a new incarnation gets a new queue |
| a termination that fails leaves the session pausable again | n/a | same |
| a viewerless producer is skipped until a client attaches, then pauses again | port (2026-12-07) | no client: it runs; a viewer attaches and stops reading: paused on that viewer's queue (`stream.ts`) |
| a release keeps keep-tail until the stalled backlog drains, then pauses normally | n/a | same |
| keep-tail and unpausable both clear once a stalled, then terminating, session drains | n/a | same |
| clearing every client leaves no record that later output must look up | n/a | same |
| does not count an empty refill frame as the held session delivering | n/a | same |
| closing one connection drops only that connection's delivery credit | port (2026-12-07) | a stalled viewer closes: the pty runs at the reading client's pace (`stream.ts`) |
| forgets a disconnected client's deliveries | n/a | same |
| an unrelated update makes no pause calls with %i quiet sessions and 10 paused floods (`each`: 300, 3000) | n/a | perf of that state machine |
| exited sessions with queued final output get no pause calls on unrelated updates (%i exited) (`each`: 10, 100) | n/a | same |
| terminating sessions get no pause calls across refreshes (%i terminating) (`each`: 10, 100) | n/a | same |
| unrelated output makes no incarnation lookups with %i paused producers (`each`: 10, 100) | n/a | same |
| detached producers with queued output get no pause calls or lookups on unrelated output (%i detached) (`each`: 10, 100) | n/a | same |
| a detach and reattach rescan no backlogs with %i queued sessions, and the producer re-pauses (`each`: 300, 3000) | n/a | same |
| a control frame completing while paused earns no lossless resume on the %s flush path (`each`: timer, echo) | n/a | same |

---

## B. Orca Rust integration tests (`native/orca-terminal-host/tests/daemon_integration.rs`)

| Test | Class | Restated against our daemon (inputs · expected · today) |
| --- | --- | --- |
| `daemon_protocol_v66_pty_lifecycle_binary_v1_and_occupied_exit_20` | port (parts) | **a.** Start a second daemon on the same socket while the first serves → it exits (Orca: code 20; ours: code 0 with log `another daemon serves this socket`) and the first still answers `list` · today PASS (probe 4: even a SIGSTOPped first daemon made the second exit 0 — see G8). **b.** `daemon.pid` = `<pid>\n<generation>\n`, generation equals `hello.generation` · PASS by reading. Since 2026-12-07 ours adds `<protocol>\n<startedAtMs>\n` (seventh review #1: a client reads a live pid as our daemon only when the protocol, the start time and the command line match — Orca daemon-pid-identity.ts:71-100); the first two lines are unchanged. **c.** `spawn {id:'s1', file:'/bin/sh', cols:80, rows:24, cwd:<tmp>, history:'SEEDED_LINE\r\n'}` → reply ok with numeric `pid`. **d.** `input` `printf '\033]7;file://localhost/tmp/rust-pty\007\033[32m%s%s 🐳\033[0m\n' ORCA_RUST _OK\n` → `output` contains `ORCA_RUST_OK` and `🐳` within 5 s (Orca's `rawLength == UTF-16 length` and `seq` monotonic: n/a). **e.** A second client `attach {id:'s1'}` → `attach.snapshot` contains `SEEDED_LINE` and `ORCA_RUST_OK` (Orca's `cwd == /tmp/rust-pty` from OSC 7: n/a — no cwd tracking). **f.** `resize {s1,100,30}` → `list` shows `cols 100, rows 30`; `list` has 1 terminal. **g.** n/a: visibleProjection, confirmShellForeground, getForegroundProcess, inspectProcess, cancelProcessInspection, closeStartupQueryAuthority, takePendingOutput, fenced kill (unsupported/attached/replaced/ended/already_exited), agentSessionEnsure. **h.** Orca auto-prunes a naturally exited session from `listSessions`. Ours kept it with `exited` until `kill`; since the fourth review (2026-12-07) ours prunes it too once a client heard the exit (one with no client stays as a bounded tombstone — T398 1b): `spawn {id:'ephemeral', …, 'echo BYE && exit 0'}` → `exit {exitCode:0}` → `list` is `['s1']`. **i.** `shutdown` → daemon process exits 0. Today: c–f, h, i expected PASS (not run as one test; T386 covers parts) |
| `torture_concurrent_spawn_stalled_client_bg_jobs_and_dos_guards` | port (parts) | **a.** A pre-auth connection writes 80 KiB of `x` with no newline → daemon does not crash · today PASS, but the connection stays open with no deadline (G6). **b.** One client stops reading (control + data on one socket for us) while a healthy client connects → healthy `hello` ok and `list` answered within 8 s · today PASS (22 ms) — but the stalled client's queue grows without bound (G4). **c.** Six concurrent connections, each `hello` then `spawn {id:'race', file:'/bin/sh', cols:80, rows:24}` → exactly **one** `ok:true` with a pid, five `ok:false` `terminal race is already running` (Orca: all ok, one `isNew`, one pid) · today expected PASS (`ptyDaemonEntry.ts:92-93`, single-threaded). **d.** `spawn` with `cols 65535, rows 65535` → `ok:false` · today **FAIL** — no bounds in the daemon; do **not** run as-is (an xterm buffer of that size is ~51 GB). Probe with small bad values: `0×0` and `-1×5` were **accepted** (`ok:true`, listed with those sizes); `1.5×2.5` and `'abc'` → `ok:false Invalid array length` (G2). **e.** background-job detection: n/a. **f.** `kill {race}` then `shutdown` → exit 0 |
| `live_pty_handover_across_three_daemons_preserves_pids_env_cwd_and_io` | fixme | stage 2 (handover). Values for later: 10 shells `/bin/sh` 80×24 in one dir, each fed `export HANDOVER_TOKEN=SECRET_i; printf '\033]7;file://localhost/tmp/ho-i\007BEFORE_i\n'\n`; wait until each snapshot contains `BEFORE_i`; hand d1 → d2, d1 exits 0; d2 → d3, d2 exits 0; on d3 `list` has 10; each attach: same pid, snapshot contains `BEFORE_i`; `resize 100×30`; `input` `echo AFTER_${HANDOVER_TOKEN}_PID=$$\n` → snapshot contains `AFTER_SECRET_i_PID=<original pid>` within 5 s; `shutdown` kills all, exit 0 |
| `windows_named_pipe_conpty_and_binary_v1_stream_no_deadlock` | n/a | Windows named pipe / ConPTY |

---

## C. herdr docs (Apache-2.0) — rules as cases

| Rule (source) | Class | Restated case for us · today |
| --- | --- | --- |
| H1 «Plain update installs the new client and keeps endpoint-generation-1 servers running» (session-state, Live handoff) | port | app SIGKILL + restart with the same `PTY_DAEMON_PROTOCOL` → the same daemon pid (`daemon.pid`) and `hello.generation`; the shell's `echo $$` unchanged · T386 «outlives a killed app» covers it |
| H2 «A version difference alone does not replace or restart a running remote server» (persistence-remote) | port | an app build with a different version but the same protocol reuses the running daemon (same pid/generation); nothing sends `shutdown` · today PASS by design (socket name carries only the protocol); not tested across builds — 0023 «Not known yet: a real Squirrel.Mac update» |
| H3 «A stop is required only for the one-time upgrade from a pre-generation-1 server» (session-state) | port | protocol bump: a client with protocol N+1 gets `error:'protocol'` and the v1 daemon keeps its ptys; the new app starts `v<N+1>.sock` beside it · today PASS for the refusal (probe); the new-socket part by reading (`socketFileName`) |
| H4 «On Linux and macOS, the server ignores SIGHUP … use `server stop` or SIGTERM; shutdown logs record the reason» (persistence-remote) | port | SIGHUP to the daemon → alive, log `SIGHUP ignored`; SIGTERM → every pty ended, log `SIGTERM: ending every terminal`, exit 0 · today PASS (probe 3) — but «every pty ended» is SIGHUP-only (G5) |
| H5 «Handoff … transfers live panes … in-flight requests, waits, subscription streams, client sockets … may be interrupted; clients should reconnect» | fixme | stage 2 |
| H6 «Updated Unix servers can send more than 64 panes in one handoff by transferring them in batches» | fixme | stage 2 (fd passing over `SCM_RIGHTS` has per-message fd limits — batch) |
| H7 «Remote attach asks before stopping a server … The default answer is No; stopping the server ends its pane processes» | port | a newer-protocol app never sends `shutdown`/`kill` to an older daemon (it cannot even greet it) · today PASS by design |
| H8 «Removing a saved machine only disconnects the client; it does not stop that machine's sessions» | port | `PtyDaemonClient.disconnect()` (the `install-update` path, `killAll({ keepDaemonPtys: true })`) → daemon ptys keep running, no `kill` sent; the next client's `list` shows them `exited: null` · T386 covers the kill path; the clean-disconnect path by reading (`TerminalManager.killAll`) |
| H9 «Only one writable direct attach client owns input and resize for a terminal. Use --takeover» | n/a | one app per userData (single-instance lock) is the only client; phone and Control API go through the app. (Two clients today both write and resize; last resize wins) |
| H10 «Multiple observers can watch the same terminal without taking input, resize …» | n/a | no observer role |
| H11 «Detach and reattach … recent screen returns from the live terminal; processes keep running» | port | T386 «second client attaching mid-stream gets history then live output with no gap and no repeat» (400 ticks) |
| H12 «If a saved directory is unavailable or the shell cannot start, the pane stays … with an error instead of disappearing» | port | `spawn` with `cwd:'/nonexistent/dir'` → daemon keeps serving and the client is told: today the reply is `ok:true` with a pid, then `exit {exitCode:1}` arrives (probe 3) — the app shows an exited session rather than falling back to an in-app pty. Assert: one `exit`, daemon alive |
| H13 «Endpoint generation» (stable endpoint across versions) | port | `hello.generation` is random per daemon start: same across reconnects to one daemon, different after the daemon is killed and restarted · today PASS by reading (`ptyDaemonEntry.ts:43`); note nothing in the app reads it (G13) |

---

## Gaps found by reading (and probing)

Status against the uncommitted working tree seen at the end of this cataloguing (read from `git diff`, not run):

| Gap | Working tree |
| --- | --- |
| G8 hello hang | addressed: `HELLO_TIMEOUT_MS` 2 s in `greet` (R1) |
| G1 wedge on `null` | addressed: `isMessage` drops non-messages, `handle` wrapped in try/catch. Pre-auth junk now closes without a `hello` reply (Orca replies `Expected hello` first) |
| G4 backpressure | addressed: per (client, pty) queues 200 / 32 KiB, keep-tail + `gap` after 60 s stalled, mirror watermarks 8 MB / 1 MB (Orca design, 2026-12-07 — replaced R6's 4 MB per client and closing a stalled client) |
| G5 kill | partly: other attached clients now get `exit` after a kill (S1); still SIGHUP only, no escalation or wait |
| G7 line cap | partly: counted in bytes now (S2); an over-long line still closes the connection |
| endpoint race (smaller notes) | addressed: listen on a private name + `link()` to the shared one (R5) |
| G13 | fixed 2026-12-07: a lost connection ends each pty `{ exitCode: -1, hostLost: true }`; the app writes «Terminal host stopped …» on its screen and logs `exited { by: 'host' }` |
| G6 | fixed 2026-12-07: a connection with no hello in 10 s is closed (T398 6c) |
| G3, G10, G14 | not touched (G14: T398 3a · 3b) |
| G2, G11, G12 | fixed 2026-12-06: `isPtySize` bounds spawn/resize; idle exit counts live ptys only; unknown-id input/resize/clear get an exit -1 |
| G9 | fixed 2026-12-06: `checkSocketFolder` (lstat — a directory, this uid, no group/other bits) before connecting and before starting a daemon |

Behaviours the Orca tests check that our daemon visibly does not do. «Probe» = run 2026-12-06 against the built
`out/main/ptyDaemon.js` in a temp dir (scratch scripts, not committed). Ordered by how much they can hurt.

**G8 — a daemon that accepts the connection but never says hello hangs every terminal, with the switch on or off.**
`PtyDaemonClient.greet` (`PtyDaemonClient.ts:265-318`) has no timeout; `connectExisting` (`255-263`) awaits it, so
`connectOrLaunch`'s 8 s loop (`238-249`) never runs. `TerminalManager.setPtyDaemon` is always wired
(`src/main/index.ts:464-468`) and calls `daemon.list()` at start (`TerminalManager.ts:371`); `openPty` awaits that
promise for **every** terminal (`TerminalManager.ts:606`). Probe 4: SIGSTOP the daemon → `net.connect` still fires
`connect` (the kernel backlog accepts) and no hello comes back in 3 s; a second daemon started then sees the socket as
occupied and exits 0 (`occupied()`, `ptyDaemonEntry.ts:312-323`). Needed: a hello deadline (Orca's raw-frame tests use
5 s) and a fallback to in-app ptys.

**G1 — one non-object JSON line wedges the connection forever (and kills the hello gate on `null`).**
`serve` does `buffer = takeLines(buffer, …)` (`ptyDaemonEntry.ts:265`); when the callback throws, the assignment never
happens, so the already-handled lines stay in `buffer` and are handled again on every later chunk, then the same line
throws again. `JSON.parse('null')` → `m.t` throws at `274` (pre-auth) or `167` (`switch (m.t)`, authed); the
`uncaughtException` handler (`345`) only logs. Probe: pre-auth `null` → no reply, connection left open; authed
`hello, list(1), null` then `list(2)` → replies `hello, reply:1, reply:1`, rid 2 never answered. Any later `input`,
`resize`, `kill` on that connection is lost — for the app, that is every terminal. Only `null` triggers it among valid
JSON (`42`, `[]`, strings survive: property access on them does not throw), but any handler that throws on a bad field
would do the same, because the buffer is reassigned only after the whole loop.

**G4 — no backpressure: a client that stops reading makes the daemon buffer without limit.**
`send()` ignores `client.write()`'s return (`ptyDaemonEntry.ts:70-77`), `deliver` writes every chunk to every client
(`79-85`). Probe 2: one client paused, a `cat /usr/share/dict/words` loop attached → daemon RSS 82 MB → 250 → 410 →
570 → **703 MB** at 2.5 s steps; 589 MB were delivered in the 3 s after resuming. Held output during `attach` is also
unbounded (`82`, `185`, `203-209`): after a client sent `attach` but not `attached`, RSS kept rising ~45 MB/s (1.59 →
1.82 GB in 5 s). The app's main process blocking (debugger, a long sync task) is enough to trigger it. Orca: pause at
200 KiB per session, resume at 32 KiB, 4 MB global, shed after 60 s. 0023 lists it under «Not known yet».

**G5 — `kill` is SIGHUP once: no escalation, no wait, no `exit` message.**
`dispose` → `h.pty.kill()` (node-pty default SIGHUP) and deletes the entry at once (`ptyDaemonEntry.ts:153-164`); the
later `onExit` sees `hosted.get(h.id) !== h` and sends nothing (`145`). Probe 3: `/bin/sh -c 'trap "" HUP; exec sleep
1000'` was still alive 1.5 s after `kill`, and still alive after the daemon's own SIGTERM (`339-343` disposes the same
way) — orphaned, reparented to launchd. `shutdown` (`247-250`) does the same, then `process.exit(0)` immediately.
Orca's teardown signals the root, then `forceKill` (SIGKILL) and waits (`session-termination-controller`,
`daemon-fenced-termination`). App side `DaemonPty.kill` forgets the id first (`PtyDaemonClient.ts:86-89`), so even a
sent `exit` would be ignored — fine for the UI, but nothing confirms the process ended.

**G7 — the line cap counts UTF-16 units, and hitting it drops the whole connection, which ends every terminal in the app.**
`PTY_DAEMON_MAX_LINE_BYTES` says bytes (`protocol.ts:15-16`); the check is `buffer.length` (`ptyDaemonEntry.ts:260`).
On overflow the daemon destroys the client (`261-262`) instead of dropping the line (Orca's ndjson tests). The app has
one socket, so its `close` handler emits `exit -1` for every daemon pty (`PtyDaemonClient.ts:302-315`) and
`TerminalManager` marks them exited (`TerminalManager.ts:996-1000`) while the shells keep running in the daemon —
unreachable until the next app start, because the adoptable list is read once (`TerminalManager.ts:371`). The likeliest
oversized line is a `spawn` with a large `history` seed (`TerminalManager.ts:662-663`). The client has no cap at all on
lines from the daemon (`PtyDaemonClient.ts:279-280`).

**G6 — pre-auth connections have no deadline and may each buffer up to the line cap.**
`serve` (`ptyDaemonEntry.ts:254-264`) waits forever for the first line. Probe: a silent connection was still open after
3 s; 80 KiB without a newline did not close it. The socket is 0600, so only this user can do it — a robustness rather
than a security gap. Orca's torture test checks the 80 KiB case and its tool front caps accepted connections.

**G2 — the daemon trusts every field.**
No checks on `cols`/`rows` (`ptyDaemonEntry.ts:95-108`, `222-236`), `id`, `data`, `env`. Probe: `spawn` with `0×0` and
`-1×5` → `ok:true`, listed with those sizes; `1.5×2.5`, `'abc'` → `Invalid array length`; `65535×65535` would try to
allocate an xterm buffer of ~51 GB. The app clamps (`clampPtySize`, 2×1 … 1000×500) before it calls the daemon, so this
only bites a buggy or foreign client — but the daemon outlives app versions, so it is the one place a later client's
bug lands. Also `spawn` creates the mirror and writes `history` before `pty.spawn` (`95-108`); if `pty.spawn` throws,
that mirror is never disposed.

**G3 — unknown messages and missing `rid`s get no answer.**
`handle` has no `default` (`ptyDaemonEntry.ts:166-251`). A request the daemon does not know waits out
`REQUEST_TIMEOUT_MS` 10 s on the client (`PtyDaemonClient.ts:31`, `220-229`); probe: `{"t":"list"}` without `rid`
gets a reply with no `rid`. Matters as soon as a newer client talks to an older daemon of the same protocol number by
mistake (no bump). Also `request()` after the socket closed sends nothing (`210-213`) and still waits 10 s.

**G11 — exited ptys keep a daemon alive forever.**
Idle exit needs `hosted.size === 0` (`ptyDaemonEntry.ts:360-369`) and an exited entry stays until someone sends `kill`
(`140-147`, by design: «keeps the entry until the app kills it»). Probe 3: with idle 1.5 s and only exited entries, the
daemon was alive 4 s after its last client left. Consequence: after a protocol bump, the old daemon (no app can reach
it) never ends even once all its shells have exited — Orca's «retires a legacy generation once its last PTY exits».
A grace period for exited entries with no client would fix it.

**G13 — host loss looks like a program exit, and `generation`/`onLost` are unused.** (Fixed 2026-12-07 — `hostLost` on the exit and a line on screen; reconnect after loss is still not done.)
`PtyDaemonClient.ts:314` emits `{ exitCode: -1 }`; `TerminalManager.registerPty` turns it into
`exited { by: 'program', exitCode: -1 }` (`TerminalManager.ts:996-1000`). `PtyDaemonClient.daemon.generation` (`130`)
and `onLost` (`132`) are read nowhere outside `src/main/ptyDaemon/` (grep). Orca keeps a cause («Agent process lost;
its terminal host or session is gone») so the UI does not call it a stop. Also no reconnect after loss: the next
`spawn` starts a new daemon, but the lost terminals stay exited.

**G12 — `input`/`resize`/`clear`/`kill` for an unknown or exited id are dropped silently** (`ptyDaemonEntry.ts:211-213`,
`223-224`, `240`, `243-244`). Orca's request router turns a write to a lost session into a host-loss exit. With one
in-order socket the app rarely sends to a gone id, so this is low.

**G9 — the relocated socket folder is not verified before the token is sent.** (Fixed 2026-12-06 — `checkSocketFolder` in `PtyDaemonClient.ts`; the T389 row passes.)
When the path is too long the socket moves to `os.tmpdir()/climanager-pty-<hash>/` (`PtyDaemonClient.ts:43-46`);
`mkdirSync(…, { mode: 0o700 })` (`354`) leaves an existing folder's owner and mode alone, and `greet` connects and sends
`hello { token }` to whatever listens there (`272`, `317`). On macOS `os.tmpdir()` is a per-user 0700 folder, so this
is mostly a Linux concern; Orca refuses with «not a private directory» and checks before connecting.

**G10 — one `daemon.pid` and one `daemon.log` for every protocol; modes only set on creation.**
(2026-12-07: the record now names its protocol and start time, so a client no longer reads another protocol's or a recycled pid as its daemon — still one file, so discovery of an older daemon stays open.)
`ptyDaemonEntry.ts:353` writes `<dir>/daemon.pid`; a v2 daemon overwrites the record of a living v1 daemon, so any
future discovery (Orca's unlisted-session rules) cannot see the old one. `daemon.log` is opened in append mode and never
rotated (`PtyDaemonClient.ts:357`). `mode: 0o600` on `writeFileSync`/`openSync` only applies when the file is created;
a pre-existing 0644 file is not tightened (Orca's permission tests repair older files).

**G14 — the attach snapshot loses terminal state a running program relies on.** (Still open 2026-12-07: through the daemon path it is T398 3a · 3b `test.fail`; the fix is one serializer shared with `TerminalMirror` — a person confirms the module first.)
`serialize({ scrollback })` (`ptyDaemonEntry.ts:194`) is the stock addon. Run against Orca's 13 round-trip tests with
our options: 13 of 17 generated cases fail — wrap-pending cursor (off by one), DECSTBM scroll region, DECOM origin
mode, DECSC saved cursor, SGR dim→bold ordering, OSC 8 link left open, inverse blank edge. For a 0008-style restore
the program restarts and repaints, so it did not show; for an adopted program that keeps emitting relative moves after
an update, output can land on the wrong row. (The renderer's own reattach (invariant 6) uses the same serializer, so a
fix helps both.)

Smaller notes: the daemon starts with `occupied()` then `unlink` + `listen` (`ptyDaemonEntry.ts:330-348`), which is
not atomic — two daemons started together can unlink each other's socket (0023 «Endpoint races», Orca's
link-then-rename). A `spawn` with a missing `cwd` replies `ok:true` and then `exit 1` (probe 3), so the app's «daemon
spawn failed → start it in the app» fallback (`TerminalManager.ts:642-650`) never runs for that case — the same as an
in-app pty would do, so not a regression.

Already covered by T386 (do not port twice): token/protocol refusal, history-then-live with 400 ticks and no gap or
repeat, daemon outliving a SIGKILLed app, idle exit with no terminals, socket/token modes 0600.
