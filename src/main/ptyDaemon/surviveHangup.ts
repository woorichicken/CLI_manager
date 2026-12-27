/**
 * Imported before anything else in the daemon. After a handoff there are shells here from the first instant, and Node has
 * just put SIGHUP back to «terminate» — whatever the code before the exec had set (measured 2026-12-24, Electron 39.8.10:
 * a hangup 30–60 ms after the exec ends the process). The rest of the bundle loads after this line.
 */
process.on('SIGHUP', () => undefined)
