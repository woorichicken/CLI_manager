// Terminal history and screen as escape sequences that redraw them — what the app's mirror (TerminalMirror) and the
// terminal daemon's mirror both send to a view that attaches. Ported from Orca 04039cd (MIT, Copyright (c) 2026 Lovecast
// Inc.) src/shared/terminal/replay/terminal-serialize-absolute-cursor.ts:
// @xterm/addon-serialize 0.14 moves the cursor relatively and one column short after a full-width (wrap-pending) row,
// and it does not carry the scroll region (DECSTBM) or the saved cursor (DECSC) — a program taken over mid-run would
// draw its next line over its header (Orca terminal-snapshot-serialize-roundtrip.test.ts:78,132).
// Type-only imports: the renderer and the daemon bundle this file too.

type Cell = {
    getChars(): string
    getWidth(): number
    isInverse(): number | boolean
    isFgPalette(): number | boolean
    isFgRGB(): number | boolean
    getFgColor(): number
    isBgPalette(): number | boolean
    isBgRGB(): number | boolean
    getBgColor(): number
}
type Line = { readonly length: number; getCell(x: number): Cell | undefined }
type ActiveBuffer = { type: string; cursorX: number; cursorY: number; baseY: number; getLine(y: number): Line | undefined }

export type SnapshotTerminal = {
    cols: number
    rows: number
    modes: { insertMode: boolean; originMode?: boolean }
    buffer: { active: ActiveBuffer; normal: { length: number } }
}

export type SnapshotSerializeOptions = { scrollback?: number; excludeModes?: boolean; excludeAltBuffer?: boolean }

export type SnapshotSerializer = {
    serialize(opts?: SnapshotSerializeOptions & { range?: { start: number; end: number } }): string
    _serializeBufferByRange?: (terminal: unknown, buffer: unknown, range: { start: number; end: number }, excludeFinalCursorPosition: boolean) => string
}

/** VT100 DECSC register, viewport-relative. */
export type SavedCursor = { x: number; y: number; originMode: boolean }

type Core = { savedX?: number; savedY?: number; savedOriginMode?: boolean; ybase?: number; scrollTop?: number; scrollBottom?: number }

function coreBuffer(terminal: SnapshotTerminal): Core | undefined {
    // xterm keeps DECSC and the margins private; @xterm/headless 6.0 exposes them on _core.buffer.
    return (terminal as unknown as { _core?: { buffer?: Core } })._core?.buffer
}

export function readSavedCursor(terminal: SnapshotTerminal): SavedCursor | null {
    const core = coreBuffer(terminal)
    if (typeof core?.savedX !== 'number' || typeof core.savedY !== 'number' || typeof core.ybase !== 'number') return null
    const y = Math.min(Math.max(core.savedY - core.ybase, 0), terminal.rows - 1)
    const x = Math.min(Math.max(core.savedX, 0), terminal.cols - 1)
    const originMode = core.savedOriginMode === true
    // Home is the never-saved default: writing it would overwrite the default register's pen and charset.
    if (x === 0 && y === 0 && !originMode) return null
    return { x, y, originMode }
}

// xterm 6 keeps the old line length when the alternate screen narrows (Buffer.resize, no reflow).
// addon-serialize 0.14 reads line.length on all but the last row. Replaying the hidden cells wraps
// them onto the next row. Limit only the addon's view so widening the live terminal still works.
function visibleColumns(serializer: SnapshotSerializer, terminal: SnapshotTerminal): SnapshotSerializer {
    const { active } = terminal.buffer
    const serializeRange = serializer._serializeBufferByRange
    if (active.type !== 'alternate' || !serializeRange) return serializer

    const screen: ActiveBuffer = Object.create(active)
    screen.getLine = y => {
        const line = active.getLine(y)
        if (!line || line.length <= terminal.cols) return line
        return Object.create(line, { length: { value: terminal.cols } })
    }
    const view: SnapshotSerializer = Object.create(serializer)
    view._serializeBufferByRange = (term, buffer, range, excludeCursor) =>
        serializeRange.call(serializer, term, buffer === active ? screen : buffer, range, excludeCursor)
    return view
}

/**
 * The full snapshot a view lays down before live output: the addon's history and modes, then the mouse encoding and
 * the cursor state the addon leaves out. With `excludeModes` (a disk copy, an ended pty's screen under a new shell) it
 * is the addon's output alone — that copy becomes history above a new program, which must not inherit the old cursor
 * or margins.
 */
export function serializeTerminal(serializer: SnapshotSerializer, terminal: SnapshotTerminal, opts: SnapshotSerializeOptions = {}): string {
    const view = opts.excludeAltBuffer ? serializer : visibleColumns(serializer, terminal)
    const serialized = view.serialize(opts)
    if (serialized.length === 0 || opts.excludeModes) return serialized
    const fullSnapshot = !(opts.excludeAltBuffer && terminal.buffer.active.type === 'alternate')
    return serialized + mouseEncodingRestore(terminal) + cursorRestore(view, terminal, readSavedCursor(terminal), fullSnapshot)
}

/**
 * The addon writes the mouse tracking mode (?1000/1002/1003) but not its encoding. Codex 0.178 asks for SGR (?1006h)
 * and drops the default encoding's wheel reports, so a view attached from a snapshot could not scroll it.
 */
export function mouseEncodingRestore(terminal: SnapshotTerminal): string {
    // xterm keeps the encoding private: _core.coreMouseService.activeEncoding in @xterm/headless 6.0.
    const encoding = (terminal as unknown as { _core?: { coreMouseService?: { activeEncoding?: string } } })._core?.coreMouseService?.activeEncoding
    if (encoding === 'SGR') return '\x1b[?1006h'
    if (encoding === 'SGR_PIXELS') return '\x1b[?1016h'
    return ''
}

const MOUSE_TRACKING_ON = /\x1b\[\?100[0-3]h/
const MOUSE_SGR_ON = /\x1b\[\?10(06|16)h/

/**
 * A snapshot that turns mouse tracking on without naming an encoding came from a serializer that drops it (a daemon
 * started by an earlier update). The program that asked for the mouse almost certainly asked for SGR too.
 */
export function withGuessedMouseEncoding(snapshot: string): string {
    return MOUSE_TRACKING_ON.test(snapshot) && !MOUSE_SGR_ON.test(snapshot) ? snapshot + '\x1b[?1006h' : snapshot
}

function cursorRestore(serializer: SnapshotSerializer, terminal: SnapshotTerminal, saved: SavedCursor | null, fullSnapshot: boolean): string {
    const { cursorX, cursorY } = terminal.buffer.active
    const core = coreBuffer(terminal)
    const scrollTop = core?.scrollTop ?? 0
    const scrollBottom = core?.scrollBottom ?? terminal.rows - 1
    const originMode = terminal.modes.originMode === true
    const cupY = cursorY - (originMode ? scrollTop : 0)
    const rowInView = cupY >= 0 && cupY < terminal.rows
    const rowAddressable = originMode ? cursorY >= scrollTop && cursorY <= scrollBottom : rowInView
    // A cursor move cannot arm a pending wrap; printing the edge cell again can (Orca STA-16354).
    const pendingWrap = fullSnapshot && cursorX === terminal.cols && rowAddressable ? pendingWrapRestore(serializer, terminal, cupY) : null
    const savedRestore = saved ? `\x1b[r\x1b[?6${saved.originMode ? 'h' : 'l'}\x1b[${saved.y + 1};${saved.x + 1}H\x1b7` : ''
    const margins = scrollTop !== 0 || scrollBottom !== terminal.rows - 1 ? `\x1b[${scrollTop + 1};${scrollBottom + 1}r` : saved ? '\x1b[r' : ''
    // DECSTBM homes the cursor and the saved-cursor restore toggled DECOM: set the mode again, then place the cursor.
    const origin = margins || saved ? `\x1b[?6${originMode ? 'h' : 'l'}` : ''
    const cursor = pendingWrap ?? (cursorX >= 0 && cursorX < terminal.cols && rowInView ? `\x1b[${cupY + 1};${cursorX + 1}H` : '')
    return `${savedRestore}${margins}${origin}${cursor}`
}

function penState(serializer: SnapshotSerializer, terminal: SnapshotTerminal): string {
    // A range past the last row serializes no cells, only the live pen (Orca serializeCurrentPenState). Between two
    // rows, not on the next one: xterm's lines are a ring (CircularList, 6.0.0) and that slot can hold an old row.
    const past = terminal.buffer.normal.length + 0.5
    return serializer.serialize({ range: { start: past, end: past }, excludeAltBuffer: true, excludeModes: true })
}

function pendingWrapRestore(serializer: SnapshotSerializer, terminal: SnapshotTerminal, cupY: number): string | null {
    const buffer = terminal.buffer.active
    const row = buffer.baseY + buffer.cursorY
    const line = buffer.getLine(row)
    const edge = line?.getCell(terminal.cols - 1)
    if (!line || !edge) return null
    const pen = penState(serializer, terminal)
    let repaint: string
    if (edge.getChars() === '' && edge.getWidth() !== 0) {
        repaint = `${blankEdge(line, edge, terminal.cols, cupY)}\x1b[0m${pen}`
    } else if (typeof serializer._serializeBufferByRange === 'function') {
        const rowAnsi = serializer._serializeBufferByRange(terminal, buffer, { start: row, end: row }, true)
        repaint = `\x1b[${cupY + 1};1H\x1b[0m${rowAnsi}${pen === '' ? '' : `\x1b[0m${pen}`}`
    } else {
        return null
    }
    const insert = terminal.modes.insertMode
    return `${insert ? '\x1b[4l' : ''}\x1b]8;;\x1b\\${repaint}${insert ? '\x1b[4h' : ''}`
}

function blankEdge(line: Line, edge: Cell, cols: number, cupY: number): string {
    const toEdge = `\x1b[${cupY + 1};${cols}H`
    if (edge.isInverse()) return `${toEdge}\x1b[0;7${colorSgr(edge, 'fg')}${colorSgr(edge, 'bg')}m `
    const background = `\x1b[0${colorSgr(edge, 'bg')}m`
    // EL 1 keeps a wrap-pending cursor, so a fully erased row comes back exactly.
    return uniformlyErased(line, edge, cols) ? `${toEdge}${background} \x1b[1K` : `${toEdge}${background} `
}

function uniformlyErased(line: Line, edge: Cell, cols: number): boolean {
    for (let x = 0; x < cols; x++) {
        const c = line.getCell(x)
        if (
            !c ||
            c.getChars() !== '' ||
            c.getWidth() !== 1 ||
            c.isInverse() ||
            c.isBgRGB() !== edge.isBgRGB() ||
            c.isBgPalette() !== edge.isBgPalette() ||
            c.getBgColor() !== edge.getBgColor()
        ) {
            return false
        }
    }
    return true
}

function colorSgr(cell: Cell, layer: 'fg' | 'bg'): string {
    const rgb = layer === 'fg' ? cell.isFgRGB() : cell.isBgRGB()
    const palette = layer === 'fg' ? cell.isFgPalette() : cell.isBgPalette()
    const color = layer === 'fg' ? cell.getFgColor() : cell.getBgColor()
    const base = layer === 'fg' ? 30 : 40
    if (rgb) return `;${base + 8};2;${(color >> 16) & 0xff};${(color >> 8) & 0xff};${color & 0xff}`
    if (!palette) return ''
    if (color < 8) return `;${base + color}`
    return color < 16 ? `;${base + 60 + color - 8}` : `;${base + 8};5;${color}`
}
