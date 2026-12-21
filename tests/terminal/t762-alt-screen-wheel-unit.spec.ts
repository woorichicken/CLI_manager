import { test, expect } from '@playwright/test'
import { Terminal } from '@xterm/headless'
import { SerializeAddon } from '@xterm/addon-serialize'
import { serializeTerminal, withGuessedMouseEncoding, SnapshotTerminal, SnapshotSerializer } from '../../src/shared/terminalSnapshot'
import { PtyDaemonClient } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { PTY_DAEMON_FEATURES, PtyDaemonAttach } from '../../src/main/ptyDaemon/protocol'

/**
 * T762 (unit) — a snapshot carries the mouse encoding a program asked for, so the view laid down from it reports the
 * wheel the way the program reads it (Codex 0.178: SGR). A daemon from an earlier update leaves it out: its client adds
 * SGR when the snapshot turns tracking on. Electron-less.
 */

function headless(): { term: Terminal; serializer: SerializeAddon } {
    const term = new Terminal({ cols: 80, rows: 24, scrollback: 100, allowProposedApi: true })
    const serializer = new SerializeAddon()
    term.loadAddon(serializer as unknown as Parameters<Terminal['loadAddon']>[0])
    return { term, serializer }
}

function write(term: Terminal, data: string): Promise<void> {
    return new Promise((resolve) => term.write(data, resolve))
}

function encodingOf(term: Terminal): string {
    return (term as unknown as { _core: { coreMouseService: { activeEncoding: string } } })._core.coreMouseService.activeEncoding
}

async function snapshotAfter(input: string, opts: { excludeModes?: boolean } = {}): Promise<string> {
    const { term, serializer } = headless()
    await write(term, input)
    return serializeTerminal(serializer as unknown as SnapshotSerializer, term as unknown as SnapshotTerminal, { scrollback: 100, ...opts })
}

async function replayed(snapshot: string): Promise<Terminal> {
    const { term } = headless()
    await write(term, snapshot)
    return term
}

test('a snapshot of a full-screen program with SGR mouse reports brings both back', async () => {
    const snapshot = await snapshotAfter('\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006hCODEX')
    expect(snapshot).toContain('\x1b[?1006h')
    const view = await replayed(snapshot)
    expect(view.buffer.active.type).toBe('alternate')
    expect(view.modes.mouseTrackingMode).toBe('any')
    expect(encodingOf(view)).toBe('SGR')
})

test('SGR pixel reports and the default encoding come back as they were', async () => {
    const pixels = await replayed(await snapshotAfter('\x1b[?1049h\x1b[?1000h\x1b[?1016h'))
    expect(encodingOf(pixels)).toBe('SGR_PIXELS')
    const plain = await snapshotAfter('\x1b[?1049h\x1b[?1000h')
    expect(plain).not.toMatch(/\x1b\[\?10(06|16)h/)
    expect(encodingOf(await replayed(plain))).toBe('DEFAULT')
    const turnedOff = await snapshotAfter('\x1b[?1000h\x1b[?1006h\x1b[?1006l')
    expect(turnedOff).not.toContain('\x1b[?1006h')
})

test('a disk copy carries no modes, the mouse encoding included', async () => {
    const snapshot = await snapshotAfter('\x1b[?1000h\x1b[?1006hTEXT', { excludeModes: true })
    expect(snapshot).not.toContain('\x1b[?1000h')
    expect(snapshot).not.toContain('\x1b[?1006h')
})

test('a snapshot that turns tracking on without an encoding gets SGR; others stay as they are', () => {
    expect(withGuessedMouseEncoding('A\x1b[?1003h')).toBe('A\x1b[?1003h\x1b[?1006h')
    expect(withGuessedMouseEncoding('A\x1b[?1000h')).toBe('A\x1b[?1000h\x1b[?1006h')
    expect(withGuessedMouseEncoding('A\x1b[?1003h\x1b[?1006h')).toBe('A\x1b[?1003h\x1b[?1006h')
    expect(withGuessedMouseEncoding('A\x1b[?1003h\x1b[?1016h')).toBe('A\x1b[?1003h\x1b[?1016h')
    expect(withGuessedMouseEncoding('plain shell')).toBe('plain shell')
})

test('the daemon client fills the encoding in only for a daemon without mouse-encoding', () => {
    expect(PTY_DAEMON_FEATURES).toContain('mouse-encoding')
    const attach: PtyDaemonAttach = { pid: 1, gen: 'g', snapshot: 'X\x1b[?1003h', cols: 80, rows: 24, exited: null }
    const fromDaemon = (features: string[]): PtyDaemonAttach =>
        (PtyDaemonClient.prototype as unknown as { attachFromDaemon(this: { features: string[] }, a: PtyDaemonAttach): PtyDaemonAttach })
            .attachFromDaemon.call({ features }, attach)
    expect(fromDaemon(['meta', 'foreign', 'host-sessions']).snapshot).toBe('X\x1b[?1003h\x1b[?1006h')
    expect(fromDaemon([]).snapshot).toBe('X\x1b[?1003h\x1b[?1006h')
    expect(fromDaemon([...PTY_DAEMON_FEATURES]).snapshot).toBe('X\x1b[?1003h')
})
