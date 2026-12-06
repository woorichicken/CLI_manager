# Orca daemon tests → our terminal daemon (T377): sources

## Where the cases come from

- **Orca** — github.com/stablyai/orca, commit `04039cd`, MIT:

  > MIT License
  >
  > Copyright (c) 2026 Lovecast Inc.

  Read: `src/main/daemon/**/*.test.ts` (53 files, 276 call sites) and
  `native/orca-terminal-host/tests/daemon_integration.rs` (4 tests).
- **herdr** — documentation `session-state.mdx` and `persistence-remote.mdx`, Apache-2.0. Rules only; no herdr code
  is copied. Each rule is quoted next to its test.

Target: `src/main/ptyDaemon/{protocol,ptyDaemonEntry,PtyDaemonClient}.ts` (decision 0023), as in the working tree on
top of `384feb17` with the cross-review fixes R1, R4, R5, R6, S1, S2.

## What was ported, and how

[`CATALOG.md`](CATALOG.md) reads all 293 cases and classes each as **port**, **fixme** or **n/a** (with the reason).
Every port and fixme row is a test here; n/a rows are not written. Inputs and expected values are copied from the
original; only the calls point at our API (`t`/`rid` messages, `PtyDaemonClient`, the built daemon). Where a value
cannot apply to us (Orca's 24-byte NDJSON cap, its `seq`/`rawLength`, its relay names), the test says so in a comment
and uses ours — it never loosens an expected value to pass.

- **port** → a plain test. When the behaviour is a gap we have not fixed, the test is
  `test.fail(true, 'orca-port bug: …')` (it «fails» once fixed). A row whose Orca case has a passing and a failing
  half is split into two tests.
- **fixme** → `test.fixme(true, reason)` with the original's values in the body, so it runs once enabled. Code that
  does not exist yet is a named stand-in (`notBuilt(…)` in `harness.ts`) to replace with the real import.

Counting rule (as the catalogue): one row per `it(`/`test(` call site in the source; an `it.each` is one row (its
rows become one test each here); the snapshot file's `for` loop is one row with five generated tests; a herdr rule is
one row; a Rust test is one row even when it becomes several tests. Test counts below are what Playwright runs.

## Files

| Group file | Original test files | Rows port / fixme | Tests: pass / `fail` / fixme |
| --- | --- | ---: | ---: |
| `contract.ts` | `protocol/daemon-protocol-bump.test.ts` | 1 / 0 | 1 / 0 / 0 |
| `endpoint.ts` | `endpoint/publication/testing/daemon-socket-endpoint-path.test.ts` | 2 / 0 | 1 / 1 / 0 |
| `framing.ts` | `transport/framing/testing/ndjson.test.ts` · `…/daemon-stream-binary-unicode.test.ts` · `…/daemon-stream-binary-negotiation.test.ts` · `server/testing/daemon-client-frame-validation.test.ts` | 8 / 3 | 18 / 0 / 3 |
| `lifecycle.ts` | `providers/lifecycle/daemon-provider-restart.test.ts` · `providers/routing/daemon-newer-protocol-relay-clients.test.ts` · `providers/routing/daemon-router-drained-legacy.performance.test.ts` · `providers/routing/daemon-router-retired-legacy-attach.test.ts` · `providers/routing/daemon-unlisted-session.test.ts` · `pty-subprocess/spawn-environment.test.ts` · `server/daemon-request-router.test.ts` · `transport/stream/daemon-stream-backpressure.test.ts` | 7 / 12 | 5 / 3 / 12 |
| `rust.ts` | `native/orca-terminal-host/tests/daemon_integration.rs` | 2 / 1 | 2 / 1 / 2 |
| `snapshot.ts` | `emulation/testing/terminal-snapshot-serialize-roundtrip.test.ts` | 4 / 9 | 4 / 0 / 13 |
| `herdr.ts` | herdr `session-state.mdx`, `persistence-remote.mdx` | 9 / 2 | 9 / 0 / 2 |
| **Total** | | **33 / 27** | **40 / 5 / 32** (77 tests) |

`harness.ts` is shared setup (temp `climanger-t377-*` folders, daemons started by `PtyDaemonClient` or by the test
itself, raw sockets, cleanup of every pid a test learns). `t377-orca-port-unit.spec.ts` imports every group.

The five `test.fail` (real gaps, catalogue letters): G13 a lost daemon reaches the app as a bare `exitCode: -1`;
G11 an exited pty keeps the daemon from its idle exit; G12 `input` to an unknown id is dropped silently; G9 the
relocated socket folder is not checked before the token is sent; G2 the daemon accepts `0×0` and `−1×5`.

Not expressed: the «a line of exactly the cap passes» half of «measures multibyte payloads in UTF-8 bytes» (our cap is
a fixed 64 MiB; the test sends the over-the-cap half only, as T379 S2 also does).
