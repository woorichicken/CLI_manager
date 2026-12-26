/**
 * Keeps an xterm drawing when one step of it fails, and says whether what it shows can still be relied on.
 *
 * The failing step alone is left out, and drawing goes on. The screen may then differ from the program's, so it does not
 * count as current until every row of it was erased and drawn again from a known place, or a whole screen was laid over
 * it (`restored`).
 *
 * The steps are xterm's own, not public API. Checked against @xterm/xterm and @xterm/headless 6.0.0; where they are not
 * found nothing is changed and `watching` is false.
 */
export interface TerminalCopy {
    readonly watching: boolean
    /** The screen shown is the program's. False from a failed step until it was drawn anew and has settled. */
    isCurrent(): boolean
    /** Since when it is not; null while it is. */
    lostSince(): number | null
    /** What a copy made of this one has to know: something in it, shown or not, may differ from the program's. */
    damage(): CopyDamage | null
    /**
     * A whole copy is laid over it: `null` in the queue just before that copy is drawn, and once it is drawn the copy's own
     * damage when it has any (its own drawing erases every row too).
     */
    restored(damage: CopyDamage | null): void
}
/** `text`: rows and cursor. `modes`: how what comes next is drawn, too. */
export type CopyDamage = 'text' | 'modes'

/** After the last row was erased the program is still drawing: until output pauses this long … */
const SETTLE_QUIET_MS = 200
/** … or, for one that never pauses, this long. */
const SETTLE_MAX_MS = 1000
/** `onLost` leads to asking for a new copy, which can fail at the same step: not again within this long, and no second line in the log. */
const ASK_AGAIN_MS = 60_000

/** Steps that change only the text and the cursor. Any other one that fails leaves modes unknown too. */
const TEXT_STEPS = [
    'print', 'lineFeed', 'index', 'nextLine', 'reverseIndex', 'tab', 'repeatPrecedingCharacter',
    'eraseInDisplay', 'eraseInLine', 'eraseChars', 'insertChars', 'deleteChars', 'insertLines', 'deleteLines',
    'scrollUp', 'scrollDown', 'scrollLeft', 'scrollRight', 'insertColumns', 'deleteColumns'
] as const
const PLACE_STEPS = ['cursorPosition', 'hVPosition', 'restoreCursor', 'tabSet', 'tabClear', 'fullReset'] as const
type Step = (...args: any[]) => unknown

interface Lines {
    length: number
    get(at: number): { length: number; isWrapped: boolean } | undefined
    push(line: object): void
}
interface Buffer {
    lines: Lines
    x: number
    y: number
    ybase: number
    ydisp: number
    scrollTop: number
    scrollBottom: number
    getBlankLine(attributes: object): object
}
interface Core {
    buffer: Buffer
    resize: Step
    _writeBuffer: { _action: Step; write(data: string | Uint8Array, callback?: () => void): void }
    _inputHandler: Record<string, Step> & { _parser: { reset(): void } }
}
export interface CopiedTerminal {
    readonly cols: number
    readonly rows: number
    readonly buffer: { readonly active: { readonly type: 'normal' | 'alternate' }; onBufferChange(listener: () => void): unknown }
    onResize(listener: () => void): unknown
}

function coreOf(term: CopiedTerminal): Core | null {
    const core = (term as unknown as { _core?: Partial<Core> })._core
    const steps = core?._inputHandler
    if (typeof core?.resize !== 'function' || typeof core._writeBuffer?._action !== 'function' || typeof core._writeBuffer.write !== 'function' || typeof steps?._parser?.reset !== 'function') return null
    if (![...TEXT_STEPS, ...PLACE_STEPS, '_eraseAttrData'].every((name) => typeof steps[name] === 'function')) return null
    const buffer = core.buffer
    return typeof buffer?.lines?.push === 'function' && typeof buffer.getBlankLine === 'function' ? (core as Core) : null
}

export function keepDrawing(term: CopiedTerminal, onLost: () => void = () => undefined, now: () => number = Date.now): TerminalCopy {
    const core = coreOf(term)
    if (!core) {
        console.warn('[terminal] terminalCopy does not know this xterm and leaves it as it is')
        return { watching: false, isCurrent: () => true, lostSince: () => null, damage: () => null, restored: () => undefined }
    }
    const steps = core._inputHandler
    type Screen = 'normal' | 'alternate'
    const lost = { normal: false, alternate: false }
    /** the cursor is where the program has it */
    let placed = true
    /** a cursor saved before or since is not relied on again */
    let savedLost = false
    /** a step outside TEXT_STEPS failed: only a whole screen helps */
    let modesLost = false
    /** drawn anew since it was lost, but what scrolled off before was not */
    let historyLost = false
    let drawnAgainAt: number | null = null
    let lastDrawnAt = 0
    let lostAt: number | null = null
    /** rows erased since, by the line they are */
    let erased = new WeakSet<object>()
    let anyErased = false
    const forgetErased = (): void => {
        if (!anyErased) return
        erased = new WeakSet()
        anyErased = false
    }
    let toldAt = -Infinity
    const tell = (error?: unknown): void => {
        if (now() - toldAt < ASK_AGAIN_MS) return
        toldAt = now()
        if (error !== undefined) console.error('[terminal] a drawing step failed:', error)
        onLost()
    }
    const shown = (): Screen => term.buffer.active.type
    const anyLost = (): boolean => lost.normal || lost.alternate || !placed || modesLost
    const current = (screen = shown()): boolean => {
        if (lost[screen] || !placed || modesLost) return false
        if (drawnAgainAt === null) return true
        const at = now()
        if (at - lastDrawnAt < SETTLE_QUIET_MS && at - drawnAgainAt < SETTLE_MAX_MS) return false
        drawnAgainAt = null
        return true
    }
    const rowLine = (row: number): ReturnType<Lines['get']> => core.buffer.lines.get(core.buffer.ybase + row)

    const lose = (error?: unknown): void => {
        if (current() || lostAt === null) lostAt = now()
        lost[shown()] = true
        placed = false
        savedLost = true
        forgetErased()
        // every row of the screen has a line again
        const { buffer } = core
        if (buffer.lines.length < buffer.ybase + term.rows) {
            buffer.ybase = buffer.ydisp = Math.max(0, buffer.lines.length - term.rows)
            while (buffer.lines.length < term.rows) buffer.lines.push(buffer.getBlankLine(steps._eraseAttrData() as object))
        }
        tell(error)
    }
    const lookAgain = (): void => {
        if (!lost[shown()] || !placed || modesLost) return
        for (let row = 0; row < term.rows; row++) {
            const line = rowLine(row)
            if (!line || !erased.has(line)) return
        }
        lost[shown()] = false
        historyLost = true
        drawnAgainAt = now()
    }
    const eraseRows = (from: number, to: number): void => {
        for (let row = from; row < to; row++) {
            const line = rowLine(row)
            // the alternate screen keeps the cells a narrower terminal hides
            if (!line || line.length > term.cols) continue
            line.isWrapped = false
            erased.add(line)
            anyErased = true
        }
    }
    const noteErase = (name: string, params: { params: ArrayLike<number> } | undefined, selective: unknown): void => {
        if (selective) return
        const { x, y } = core.buffer
        const what = params?.params[0] ?? 0
        const toEnd = what === 0 && x === 0
        const fromStart = what === 1 && x >= term.cols - 1
        // within margins the rows only move
        if (name === 'eraseInDisplay' && what === 2 && core.buffer.scrollTop === 0 && core.buffer.scrollBottom === term.rows - 1) eraseRows(0, term.rows)
        else if (!placed) return
        else if (name === 'eraseInLine' && (what === 2 || toEnd || fromStart)) eraseRows(y, y + 1)
        else if (name === 'eraseInDisplay' && what === 0) eraseRows(toEnd ? y : y + 1, term.rows)
        else if (name === 'eraseInDisplay' && what === 1) eraseRows(0, fromStart ? y + 1 : y)
        lookAgain()
    }

    const erase = steps.eraseInDisplay
    steps.eraseInDisplay = (...args: any[]): unknown => {
        const { x, y, lines } = core.buffer
        if (args[0]?.params[0] !== 1 || x + 1 < term.cols || lines.get(y + 1)) return erase.apply(steps, args)
        // it asks for the row below the last one
        const { get } = lines
        lines.get = (at) => get.call(lines, at) ?? { length: 0, isWrapped: false }
        try {
            return erase.apply(steps, args)
        } finally {
            delete (lines as Partial<Lines>).get
        }
    }

    for (const name of TEXT_STEPS) {
        const step = steps[name]
        const erases = name === 'eraseInDisplay' || name === 'eraseInLine'
        steps[name] = (...args: any[]): unknown => {
            try {
                const done = step.apply(steps, args)
                if (anyLost()) {
                    // erasing what scrolled off leaves the rows shown as they are
                    if (!placed && !(name === 'eraseInDisplay' && args[0]?.params[0] === 3)) forgetErased()
                    if (erases) noteErase(name, args[0], args[1])
                }
                return done
            } catch (error) {
                lose(error)
                return true
            }
        }
    }
    const after = (name: (typeof PLACE_STEPS)[number], then: () => void): void => {
        const step = steps[name]
        steps[name] = (...args: any[]): unknown => {
            const done = step.apply(steps, args)
            then()
            return done
        }
    }
    const place = (): void => {
        placed = true
        lookAgain()
    }
    after('cursorPosition', place)
    after('hVPosition', place)
    after('restoreCursor', () => { if (savedLost) lose() })
    after('tabSet', () => { if (!placed) modesLost = true })
    after('tabClear', () => { if (!placed) modesLost = true })
    const all = (whole: boolean): void => {
        if (whole) lostAt = null
        else if (current() || lostAt === null) lostAt = now()
        lost.normal = lost.alternate = !whole
        placed = whole
        modesLost = savedLost = !whole
        historyLost = false
        drawnAgainAt = whole ? now() : null
        forgetErased()
    }
    const loseAll = (error: unknown): void => {
        all(false)
        tell(error)
    }
    after('fullReset', () => { if (anyLost() || historyLost) all(true) })
    term.buffer.onBufferChange(() => {
        if (current(shown() === 'normal' ? 'alternate' : 'normal')) lostAt = null
        if (shown() === 'normal' && (historyLost || anyLost())) lose()
        if (shown() !== 'alternate' || !anyLost()) return
        // it starts empty, with the cursor where the other screen had it
        lost.alternate = true
        lostAt ??= now()
        eraseRows(0, term.rows)
        lookAgain()
    })

    term.onResize(() => {
        // where the rows and the cursor go depends on the history
        if (historyLost || anyLost()) lose()
    })

    const resize = core.resize
    core.resize = (...args: any[]): unknown => {
        try {
            return resize.apply(core, args)
        } catch (error) {
            return loseAll(error)
        }
    }

    const { _writeBuffer: queue } = core
    const draw = queue._action
    queue._action = (...args: any[]): unknown => {
        // a reader waiting for what came before it writes nothing
        if ((args[0] as { length: number }).length > 0) lastDrawnAt = now()
        try {
            return draw(...args)
        } catch (error) {
            steps._parser.reset()
            loseAll(error)
            return undefined
        }
    }
    const write = queue.write.bind(queue)
    let readerToldAt = -Infinity
    queue.write = (data, callback) => {
        const answer = callback && ((): void => {
            try {
                callback()
            } catch (error) {
                if (now() - readerToldAt < ASK_AGAIN_MS) return
                readerToldAt = now()
                console.error('[terminal] a reader of the screen failed:', error)
            }
        })
        try {
            write(data, answer)
        } catch (error) {
            // xterm takes no more than 50 MB ahead of what it has drawn
            loseAll(error)
            if (answer) setTimeout(answer)
        }
    }
    return {
        watching: true,
        isCurrent: () => current(),
        lostSince: () => (current() ? null : lostAt),
        damage: () => (modesLost ? 'modes' : anyLost() || historyLost ? 'text' : null),
        restored: (damage) => {
            if (damage !== 'text') {
                all(damage === null)
                drawnAgainAt = null
                return
            }
            if (current() || lostAt === null) lostAt = now()
            forgetErased()
            lost.normal = lost.alternate = savedLost = true
            placed = false
        }
    }
}
