/**
 * The terminal daemon's wire contract (decision 0023). Shared by the daemon (ptyDaemonEntry.ts, a separate
 * process) and the app's client (PtyDaemonClient.ts). No Electron imports: the daemon runs as plain Node.
 *
 * Framing: one JSON object per line over a Unix socket. The first line from a client is `hello` with the token;
 * the daemon answers `hello` and closes the connection when the token or the protocol does not match.
 *
 * Bump PTY_DAEMON_PROTOCOL whenever a message changes shape or meaning. A daemon only serves clients of its own
 * protocol, and its socket name carries the number, so an app with a new protocol starts its own daemon and leaves
 * an older one alone (stage 1 of 0023 — handing live ptys from one daemon to the next is stage 2).
 */

/**
 * 2 (2026-12-07, Orca design): every spawn is an incarnation `gen` — on the reply, every output/exit/saved/gap and,
 * from the client, on input/resize/clear/kill — so a pty that ended or was killed is never mistaken for the one that
 * took its id next (Orca `incarnationId`). Backlog per (client, session) with keep-tail and `gap` instead of
 * disconnecting a stalled client.
 *
 * 3 (2026-12-07, fifth review): `attached` names the incarnation it confirms, and an attach drops the client's queue on
 * any other incarnation of the id (Orca detaches the earlier attach). `shutdown` carries a `rid` and is answered once
 * every pty has been ended (Orca answers shutdown after disposing — daemon-shutdown-requests.ts).
 */
import type { CopyDamage } from '../../shared/terminalCopy'

export const PTY_DAEMON_PROTOCOL = 3

/**
 * Meanings added without a protocol bump (a daemon of the same protocol outlives an app update, so a client asks for them
 * instead of assuming): `meta` on spawn and list, and `shutdown { keepForeign }` (decision 0024). Sent in the hello.
 * `host-sessions` (0024 slice 3b): another Mac lists, reads and types into the host's own ptys (`hostOwn` in its list).
 * `mouse-encoding`: an attach snapshot carries the mouse encoding (SGR ?1006h) as well as the tracking mode.
 * `copy-damage`: an attach says when the daemon's own copy is not the program's screen.
 */
export const PTY_DAEMON_FEATURES = ['meta', 'foreign', 'host-sessions', 'mouse-encoding', 'copy-damage'] as const

/**
 * This daemon can exec newer code in place and keep its ptys (decision 0023, stage 2). Said in the hello only where the
 * native calls it needs are there.
 */
export const PTY_DAEMON_HANDOFF_FEATURE = 'handoff'

/**
 * What a daemon needs for another Mac to open sessions in it at all — the bridge refuses one without these. Later
 * features are asked for by the client: a host still running the daemon of an earlier update keeps working.
 */
export const PTY_DAEMON_REMOTE_FEATURES = ['meta', 'foreign'] as const

/**
 * Where a pty came from, carried by the daemon so every app that lists it can name it (decision 0024). `from` is set
 * when another Mac opened it — such a pty is «foreign» to the host's app.
 */
export interface PtyDaemonSessionMeta {
    name?: string
    from?: string
    openedBy?: { id: string; name?: string }
}

const META_TEXT_MAX = 200

function metaText(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined
    const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
    return text ? Array.from(text).slice(0, META_TEXT_MAX).join('') : undefined
}

/** A client's meta, kept only in this shape: short one-line strings, nothing else. */
export function cleanSessionMeta(value: unknown): PtyDaemonSessionMeta | undefined {
    if (!value || typeof value !== 'object') return undefined
    const raw = value as { name?: unknown; from?: unknown; openedBy?: unknown }
    const meta: PtyDaemonSessionMeta = {}
    const name = metaText(raw.name)
    const from = metaText(raw.from)
    if (name) meta.name = name
    if (from) meta.from = from
    if (raw.openedBy && typeof raw.openedBy === 'object') {
        const id = metaText((raw.openedBy as { id?: unknown }).id)
        const openerName = metaText((raw.openedBy as { name?: unknown }).name)
        if (id) meta.openedBy = openerName ? { id, name: openerName } : { id }
    }
    return Object.keys(meta).length > 0 ? meta : undefined
}

/** Bytes, not characters: a line this long is a broken peer, not a message. */
export const PTY_DAEMON_MAX_LINE_BYTES = 64 * 1024 * 1024
/** Before hello: the only line allowed is the hello. */
export const PTY_DAEMON_MAX_HELLO_LINE_BYTES = 64 * 1024

/**
 * The sizes a daemon accepts (G2). The app never sends others: TerminalManager's clampPtySize keeps every size in
 * 2–1000 × 1–500 before it reaches a pty. Not imported from there — the daemon runs without Electron and node-pty's app
 * build — so the two must change together.
 */
export const PTY_DAEMON_MAX_COLS = 1000
export const PTY_DAEMON_MAX_ROWS = 500

/** A size from a client: whole numbers, at least 1×1, at most the bounds above (a 65535×65535 xterm would be ~51 GB). */
export function isPtySize(cols: unknown, rows: unknown): boolean {
    return (
        Number.isInteger(cols) && Number.isInteger(rows) &&
        (cols as number) >= 1 && (rows as number) >= 1 &&
        (cols as number) <= PTY_DAEMON_MAX_COLS && (rows as number) <= PTY_DAEMON_MAX_ROWS
    )
}

/** Same depth as the app's mirror (TerminalMirror MIRROR_SCROLLBACK), so an adopted mirror loses nothing. */
export const PTY_DAEMON_SCROLLBACK = 2000

export interface PtyDaemonTerminalInfo {
    id: string
    pid: number
    cols: number
    rows: number
    /**
     * Set once the program ended; the daemon keeps the entry until the app kills it, so the app learns how it ended —
     * unless no app is connected: then only live ptys keep the daemon up, and it exits after its idle time (G11).
     */
    exited: PtyDaemonExited | null
    /** The pty's incarnation (protocol 2). */
    gen: string
    /** Feature `meta`: where it came from. Absent for the host's own ptys and from older daemons. */
    meta?: PtyDaemonSessionMeta
    /** Feature `host-sessions`, in a list for another Mac only: the host's own pty — that Mac may read and type, not end it. */
    hostOwn?: true
}

export type ClientMessage =
    /** `peer: 'remote'` (feature `foreign`): set by the bridge — the client is on another Mac. */
    | { t: 'hello'; token: string; protocol: number; peer?: 'remote' }
    | {
          t: 'spawn'
          rid: number
          id: string
          file: string
          args: string[]
          cwd: string
          cols: number
          rows: number
          env: Record<string, string>
          /** The app's mirror before this pty starts (a previous run's saved history), laid into the daemon's copy first. */
          history?: string
          /**
           * This spawn's incarnation, chosen by the client (random) so it can tell this pty's output and exit from those
           * of an earlier one under the same id before the reply comes. The daemon makes one when it is missing.
           */
          gen?: string
          /** Feature `meta`. */
          meta?: PtyDaemonSessionMeta
      }
    /** Subscribe to a pty and get its history. Output is held for this client until it sends `attached`. */
    | { t: 'attach'; rid: number; id: string }
    /**
     * `gen`: the incarnation the attach answered. Without it the daemon takes this client's unconfirmed attach of that
     * id — there is at most one, since an attach drops the client's queue on any other incarnation of the id.
     */
    | { t: 'attached'; id: string; gen?: string }
    /**
     * `gen` on input/resize/clear/kill: only that incarnation is acted on. One that is gone answers `exit` (input,
     * resize, clear) or nothing (kill) — a late kill never ends the pty that took the id next (Orca fenced termination).
     */
    | { t: 'input'; id: string; data: string; gen?: string }
    | { t: 'resize'; id: string; cols: number; rows: number; gen?: string }
    /** Cmd+K: the daemon's copy of the history forgets it too. */
    | { t: 'clear'; id: string; gen?: string }
    | { t: 'kill'; id: string; gen?: string }
    /** Feature `foreign`: stop getting this pty's output, leave it running (the host's app closing another Mac's session). */
    | { t: 'detach'; id: string; gen?: string }
    | { t: 'list'; rid: number }
    /**
     * Kill every pty and exit — "Terminate All & Quit". `keepForeign` (feature `foreign`): kill only the ptys without
     * `meta.from` and keep running while another Mac's ptys are left.
     */
    | { t: 'shutdown'; rid: number; keepForeign?: boolean }
    /**
     * Feature `handoff`, from this Mac's app only: run the daemon in this build and see whether it could take over. The
     * reply comes when that is known; terminals go on meanwhile and nothing has changed after it.
     */
    | { t: 'handoff-check'; rid: number; execPath: string; entry: string; appVersion: string }
    /**
     * Take over now, with the build the last check passed. Done: no reply — the connection drops, and the next hello has
     * the same `generation` and the new `appVersion`. Not done: `ok: false`, and the daemon goes on as it was.
     */
    | { t: 'handoff'; rid: number }

export type DaemonMessage =
    | {
          t: 'hello'
          ok: boolean
          protocol: number
          pid: number
          /** Random per daemon start: a different value means the earlier daemon (and its ptys) are gone. */
          generation: string
          error?: string
          /** PTY_DAEMON_FEATURES this daemon has. Older daemons omit it. */
          features?: string[]
          /** The app version whose code this daemon runs. Older daemons omit it. */
          appVersion?: string
      }
    | { t: 'reply'; rid: number; ok: true; pid?: number; terminals?: PtyDaemonTerminalInfo[]; attach?: PtyDaemonAttach }
    | { t: 'reply'; rid: number; ok: false; error: string }
    | { t: 'output'; id: string; gen: string; data: string }
    /** No `gen`: the daemon has nothing under that id at all (an answer to a message for an id it does not have). */
    | { t: 'exit'; id: string; gen?: string; exitCode: number; signal?: number }
    /** The screen-wipe guard moved a wiped screen into the scrollback (rendering invariant 8). */
    | { t: 'saved'; id: string; gen: string; rows: number }
    /**
     * This client stalled on the session for the stall time, so the daemon dropped the oldest of its queued output and
     * kept a tail (Orca keep-tail `dataGap`): `dropped` bytes are missing before the output that follows.
     */
    | { t: 'gap'; id: string; gen: string; dropped: number }
    /**
     * The size the pty has after a resize this client asked for — also when it could not be applied (Orca
     * getAppliedSize, headless-emulator.ts:239-242). Optional: a client that does not know it ignores it.
     */
    | { t: 'size'; id: string; gen: string; cols: number; rows: number }

export interface PtyDaemonAttach {
    pid: number
    /** The incarnation taken over (protocol 2). */
    gen: string
    /** Escape sequences that redraw the pty's history and screen, serialized before the hold began. */
    snapshot: string
    cols: number
    rows: number
    exited: PtyDaemonExited | null
    /** The window title the program set (OSC 0/2); the serialized history does not carry it. Older daemons omit it. */
    title?: string | null
    /**
     * A remote session's launcher: the connection state its last marker reported (OSC 6973, decision 0018) — the app
     * that takes it over did not see the markers (QA-07; Orca keeps such state in the daemon and returns it with the
     * attach, daemon-create-or-attach-result.ts). Absent when the pty never printed one, and from older daemons.
     */
    remote?: PtyDaemonRemoteState
    /** Feature `copy-damage`: `snapshot` may differ from the program's screen (terminalCopy). Absent when it does not. */
    damage?: CopyDamage
}

export interface PtyDaemonRemoteState {
    state: 'connecting' | 'connected' | 'waiting'
    /** From `waiting:<s>`: seconds until the launcher tries again, counted from `at`. */
    retryIn?: number
    /** A `connected` came at some point. */
    everConnected: boolean
    /** When the last marker came (epoch ms). */
    at: number
}

/** Splits a byte stream into JSON lines. Returns the unfinished tail to keep. */
export function takeLines(buffer: string, onLine: (line: string) => void): string {
    let start = 0
    let end: number
    while ((end = buffer.indexOf('\n', start)) >= 0) {
        const line = buffer.slice(start, end)
        start = end + 1
        if (line) onLine(line)
    }
    return buffer.slice(start)
}

/** The socket's file name: the protocol is in it, so daemons of different protocols never share an endpoint. */
export function socketFileName(protocol = PTY_DAEMON_PROTOCOL): string {
    return `v${protocol}.sock`
}

/**
 * The daemon's private socket name, beside the shared one and no longer than it (macOS caps a socket path at 103 bytes).
 * The pid in base 36: `.p` plus the decimal pid cut to the shared name's length kept only five digits, so pids 123450
 * and 123451 shared a name and unlinked each other's socket (second review #10). Seven digits fit in five.
 */
export function privateSocketName(pid: number, sharedName: string): string {
    return `.p${pid.toString(36)}`.slice(0, Math.max(sharedName.length, 3))
}

/** How a pty ended. `exitedAt` (ms since epoch, optional — daemons before it omit it): when, for a tombstone's marker. */
export interface PtyDaemonExited {
    exitCode: number
    signal?: number
    exitedAt?: number
}
