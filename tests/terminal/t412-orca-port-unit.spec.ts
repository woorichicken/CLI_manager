/**
 * T412 — Orca's own daemon tests (and herdr's documented server rules), run against our terminal daemon (decision
 * 0023). Without the app: the built out/main/ptyDaemon.js run as Electron-in-Node, driven by PtyDaemonClient and by
 * raw sockets; the snapshot group is pure @xterm/headless + @xterm/addon-serialize. Run `pnpm build` first.
 *
 * Orca (https://github.com/stablyai/orca, 04039cd — MIT, Copyright (c) 2026 Lovecast Inc.) tests its daemon in
 * src/main/daemon/**\/*.test.ts and native/orca-terminal-host/tests/daemon_integration.rs. The cases that apply to
 * our design were picked in ./orca-port/CATALOG.md (293 read, 60 kept); their inputs and expected values are copied,
 * only the calls are pointed at our messages, one file per group under ./orca-port/ (sources in ./orca-port/SOURCE.md).
 *
 * - `test.fixme(true, …)`: a deliberate design difference, or a subsystem we do not have yet (stage 2 of 0023, a
 *   patched serializer, per-protocol daemon records); the reason names the decision, comment or catalogue gap.
 * - `test.fail(true, 'orca-port bug: …')`: a real gap we have not fixed — the test starts «failing» once it is fixed,
 *   as a reminder to drop the marker.
 */
import './orca-port/contract'
import './orca-port/endpoint'
import './orca-port/framing'
import './orca-port/herdr'
import './orca-port/lifecycle'
import './orca-port/rust'
import './orca-port/snapshot'
import './orca-port/stream'
