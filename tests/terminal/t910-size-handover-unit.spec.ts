import { test, expect } from '@playwright/test'
import { SerializeAddon } from '@xterm/addon-serialize'
import { Terminal } from '@xterm/headless'
import { macOfClient, readSizeAnswer, SizeHandover, type SizeHandoverDeps } from '../../src/main/sizeHandover'
import { resizeKeepingBottom } from '../../src/shared/terminalResize'
import { serializeTerminal, type SnapshotSerializer } from '../../src/shared/terminalSnapshot'
import type { GridSize } from '../../src/shared/types'

/**
 * T910 — 361e4b77, decision 0024 «Whose size a session has»: who may change a size, what is asked of the other Mac and
 * when the view is drawn again. Electron-less, the terminals and the other Mac's API are fakes.
 */

interface World {
    size: GridSize
    told: number
    lender: string | null
    hostOwned: boolean
    person: boolean
    redraws: number
    takenBack: number
    asked: GridSize[]
}

function setUp(answer: (size: GridSize, world: World) => { status: number; body: string } | Promise<{ status: number; body: string }>, over: Partial<World> = {}): { handover: SizeHandover; world: World } {
    const world: World = { size: { cols: 103, rows: 40 }, told: 0, lender: null, hostOwned: true, person: true, redraws: 0, takenBack: 0, asked: [], ...over }
    const terminals: SizeHandoverDeps['terminals'] = {
        getSize: () => world.size,
        hostSizesTold: () => world.told,
        isHostOwned: () => world.hostOwned,
        sizeLender: () => world.lender,
        takeBackSize: () => {
            world.takenBack++
            world.lender = null
        },
        redrawFromHost: async () => {
            world.redraws++
        },
        lendSize: (_id, cols, rows, mac) => {
            const changed = world.size.cols !== cols || world.size.rows !== rows
            world.size = { cols, rows }
            world.lender = mac
            return { cols, rows, changed }
        }
    }
    const handover = new SizeHandover({
        terminals,
        personHere: () => world.person,
        askHost: async (_id, size) => {
            world.asked.push(size)
            return answer(size, world)
        }
    })
    return { handover, world }
}
const ok = (size: GridSize, changed = true): { status: number; body: string } => ({ status: 200, body: JSON.stringify({ ...size, changed }) })
const WIDE = { cols: 140, rows: 44 }

test('a daemon that says the new size in the output: nothing is drawn again', async () => {
    const { handover, world } = setUp((size, w) => {
        w.size = size
        w.told++
        return ok(size)
    })
    expect(await handover.fitHere('s', WIDE, 'shown')).toEqual({ fitted: true })
    expect(world).toMatchObject({ redraws: 0, asked: [WIDE] })
})

test('an older daemon says nothing: the view is drawn again from its copy', async () => {
    const { handover, world } = setUp((size) => ok(size))
    expect(await handover.fitHere('s', WIDE, 'shown')).toEqual({ fitted: true })
    expect(world.redraws).toBe(1)
})

test('an older daemon, and the host had taken the size back unnoticed: drawn again though this Mac thought it had it', async () => {
    const { handover, world } = setUp((size) => ok(size, true), { size: WIDE })
    await handover.fitHere('s', WIDE, 'shown')
    expect(world.redraws).toBe(1)
})

test('the size it has already: no redraw', async () => {
    const { handover, world } = setUp((size) => ok(size, false), { size: WIDE })
    expect(await handover.fitHere('s', WIDE, 'shown')).toEqual({ fitted: true })
    expect(world.redraws).toBe(0)
})

test('sizes that come in while one is asked become one more request, with the last', async () => {
    let release = (): void => undefined
    const first = new Promise<void>((resolve) => { release = resolve })
    const { handover, world } = setUp(async (size, w) => {
        if (w.asked.length === 1) await first
        w.size = size
        w.told++
        return ok(size)
    })
    const all = [handover.fitHere('s', { cols: 120, rows: 40 }, 'box')]
    for (const cols of [121, 130, 140]) all.push(handover.fitHere('s', { cols, rows: 44 }, 'box'))
    release()
    await Promise.all(all)
    expect(world.asked).toEqual([{ cols: 120, rows: 40 }, WIDE])
})

test('the other app cannot be asked: the host\'s size stays, and why', async () => {
    const older = setUp(() => ({ status: 404, body: JSON.stringify({ error: { code: 'no_route' } }) }))
    expect(await older.handover.fitHere('s', WIDE, 'shown')).toEqual({ fitted: false, why: 'older-app' })
    const down = setUp(() => Promise.reject(new Error('remote_api_off')))
    expect(await down.handover.fitHere('s', WIDE, 'shown')).toEqual({ fitted: false, why: 'no-answer' })
    const gone = setUp(() => ({ status: 409, body: '{}' }))
    expect(await gone.handover.fitHere('s', WIDE, 'shown')).toEqual({ fitted: false, why: 'refused' })
    for (const { world } of [older, down, gone]) expect(world.redraws).toBe(0)
})

test('a Mac nobody sits at changes no size, except when «Fit here» is pressed', async () => {
    const away = setUp((size) => ok(size), { person: false })
    for (const reason of ['shown', 'box', 'focus'] as const) {
        expect(await away.handover.fitHere('s', WIDE, reason)).toEqual({ fitted: false, why: 'nobody-here' })
    }
    expect(away.world.asked).toEqual([])
    const own = setUp((size) => ok(size), { person: false, hostOwned: false, lender: 'MacBook' })
    await own.handover.fitHere('s', WIDE, 'shown')
    expect(own.world.takenBack).toBe(0)
    await own.handover.fitHere('s', WIDE, 'asked')
    expect(own.world.takenBack).toBe(1)
})

test('this Mac\'s own session: taken back when shown, not on a window change or focus, and no Mac is asked', async () => {
    const { handover, world } = setUp((size) => ok(size), { hostOwned: false, lender: 'MacBook' })
    await handover.fitHere('s', WIDE, 'box')
    await handover.fitHere('s', WIDE, 'focus')
    expect(world.takenBack).toBe(0)
    expect(await handover.fitHere('s', WIDE, 'shown')).toEqual({ fitted: true })
    expect(world).toMatchObject({ takenBack: 1, asked: [] })
})

test('the side that is asked: only another Mac, only a size a terminal can have, named after that Mac', () => {
    const { handover, world } = setUp((size) => ok(size), { hostOwned: false })
    expect(handover.lend('s', 140, 44, 'clim', false)).toMatchObject({ status: 403, code: 'not_another_mac' })
    for (const [cols, rows] of [[0, 44], [140.5, 44], [5000, 44], ['140', 44], [140, undefined]]) {
        expect(handover.lend('s', cols, rows, 'host-size@Mac', true)).toMatchObject({ status: 400, code: 'bad_request' })
    }
    expect(world.lender).toBeNull()
    expect(handover.lend('s', 140, 44, 'host-size@MacBook-Pro', true)).toEqual({ cols: 140, rows: 44, changed: true })
    expect(handover.lend('s', 140, 44, 'host-size@MacBook-Pro', true)).toEqual({ cols: 140, rows: 44, changed: false })
    expect(world.lender).toBe('MacBook-Pro')
    expect(macOfClient('host-size@')).toBe('another Mac')
})

test('an answer that is not one is refused', () => {
    expect(readSizeAnswer('{"cols":140,"rows":44,"changed":true}')).toEqual({ cols: 140, rows: 44, changed: true })
    for (const body of ['', 'null', '{}', '{"cols":140,"rows":44}', '{"cols":-1,"rows":44,"changed":true}', '{"cols":"140","rows":44,"changed":true}']) {
        expect(readSizeAnswer(body), body).toBeNull()
    }
})

test('a view attached again after the terminal grew: no old row under a full-width last line', async () => {
    const open = (cols: number, rows: number): Terminal => new Terminal({ cols, rows, scrollback: 2000, scrollOnEraseInDisplay: true, allowProposedApi: true })
    const write = (term: Terminal, data: string): Promise<void> => new Promise((resolve) => term.write(data, resolve))
    const frame = (cols: number, rows: number): string =>
        '\x1b[H\x1b[2J' + [...Array.from({ length: rows - 2 }, (_, i) => `row ${i + 1}`.padEnd(cols - 1) + '│'), '─'.repeat(cols)].join('\r\n')
    const screen = (term: Terminal): string[] =>
        Array.from({ length: term.rows }, (_, i) => term.buffer.active.getLine(term.buffer.active.baseY + i)!.translateToString(true))
    const live = open(91, 39)
    const serializer = new SerializeAddon()
    live.loadAddon(serializer as unknown as Parameters<Terminal['loadAddon']>[0])
    await write(live, frame(91, 39))
    for (const [cols, rows] of [[139, 47], [70, 35], [115, 42], [91, 39], [115, 42]]) {
        resizeKeepingBottom(live, cols, rows)
        await write(live, frame(cols, rows))
        const again = open(cols, rows)
        await write(again, serializeTerminal(serializer as unknown as SnapshotSerializer, live, { scrollback: 2000 }))
        expect(screen(again), `${cols}x${rows}`).toEqual(screen(live))
        expect([again.buffer.active.cursorX, again.buffer.active.cursorY]).toEqual([live.buffer.active.cursorX, live.buffer.active.cursorY])
        again.dispose()
    }
    live.dispose()
})
