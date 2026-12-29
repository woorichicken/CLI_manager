import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { YourTurnStore } from '../../src/main/YourTurnStore'
import { StatusPollerReasons } from '../../src/main/statusPollerReasons'
import type { SessionScreenState, SessionScreenStatus } from '../../src/shared/types'
import { YOUR_TURN_MAX, yourTurnAt } from '../../src/shared/yourTurn'

let dir = ''
let file = ''
test.beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1988-'))
    file = path.join(dir, 'data', 'your-turn.json')
})
test.afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const status = (sessionId: string, state: SessionScreenState, unseenSince?: number): SessionScreenStatus => ({ sessionId, state, ...(unseenSince ? { unseenSince } : {}) })
const onDisk = () => JSON.parse(fs.readFileSync(file, 'utf8')).marks
const quietly = <T>(run: () => T): T => {
    const error = console.error
    console.error = () => undefined
    try {
        return run()
    } finally {
        console.error = error
    }
}
/** Nothing new can be written beside the file. */
const fillDisk = () => fs.mkdirSync(`${file}.tmp`)
const freeDisk = () => fs.rmdirSync(`${file}.tmp`)

test('T1988 what a window kept is taken over whole, and is on the disk before the window may drop it', () => {
    const kept = { open: { at: 100 }, done: { at: 90, checked: true }, busy: { at: 80, working: true }, seen: { at: 70, seenFollowUp: true }, later: { at: 60, checkedThrough: 50 } }
    const store = new YourTurnStore(file)
    expect(store.takeOver(JSON.stringify(kept), [])).toBe(true)
    expect(onDisk()).toEqual(kept)
    expect(new YourTurnStore(file).list()).toEqual(kept)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
})

test('T1988 sessions that moved on while the window had not opened yet are caught up with', () => {
    const store = new YourTurnStore(file)
    store.takeOver(JSON.stringify({ asks: { at: 1 }, runs: { at: 2 }, rests: { at: 3 } }), [status('asks', 'waiting'), status('runs', 'working')])
    expect(store.list()).toEqual({ runs: { at: 2, working: true }, rests: { at: 3 } })
})

test('T1988 of two marks for one session the later turn stays and what was checked off stays off', () => {
    const store = new YourTurnStore(file)
    store.note([status('newer', 'done', 200), status('same', 'done', 100), status('older', 'done', 50)])
    store.takeOver(JSON.stringify({ newer: { at: 100, checked: true }, same: { at: 100, checked: true }, older: { at: 90 } }), [])
    expect(store.list()).toEqual({ newer: { at: 200, checkedThrough: 100 }, same: { at: 100, checked: true }, older: { at: 90 } })
})

test('T1988 a window\'s copy is taken once ever: not a second one, and not the same one after a crash before the window dropped it', () => {
    const store = new YourTurnStore(file)
    const copy = JSON.stringify({ a: { at: 100 }, b: { at: 110 } })
    store.takeOver(copy, [])
    store.check([{ id: 'a', at: 100 }])
    store.note([status('b', 'waiting')])
    expect(store.takeOver(JSON.stringify({ a: { at: 100 }, b: { at: 110 }, c: { at: 120 } }), [])).toBe(true)
    expect(store.list()).toEqual({ a: { at: 100, checked: true } })
    const restarted = new YourTurnStore(file)
    expect(restarted.takeOver(copy, [])).toBe(true)
    expect(restarted.list()).toEqual({ a: { at: 100, checked: true } })
})

test('T1988 a disk that refuses keeps the copy with the window, for the next start to take', () => quietly(() => {
    fs.mkdirSync(path.dirname(file))
    fillDisk()
    const copy = JSON.stringify({ a: { at: 100 } })
    const store = new YourTurnStore(file)
    expect(store.takeOver(copy, [])).toBe(false)
    freeDisk()
    store.note([status('b', 'done', 120)])
    const restarted = new YourTurnStore(file)
    expect(restarted.takeOver(copy, [])).toBe(true)
    expect(onDisk()).toEqual({ a: { at: 100 }, b: { at: 120 } })
}))

test('T1988 Done is done once it is on the disk: refused there, the turn stays for everyone and says why', () => quietly(() => {
    const heard: unknown[] = []
    const store = new YourTurnStore(file, (marks) => heard.push(marks))
    store.note([status('a', 'done', 100)])
    fillDisk()
    expect(store.check([{ id: 'a', at: 100 }])).toMatchObject({ status: 'refused', reason: 'not_saved' })
    expect(yourTurnAt(store.list(), 'a')).toBe(100)
    expect(heard).toHaveLength(1)
    freeDisk()
    expect(store.check([{ id: 'a', at: 100 }])).toEqual({ status: 'done' })
    expect(store.check([{ id: 'a', at: 100 }])).toEqual({ status: 'done' })
    expect(yourTurnAt(new YourTurnStore(file).list(), 'a')).toBeNull()
}))

test('T1988 Done while the next turn runs is for the one that ended; the next is the person\'s again', () => {
    const store = new YourTurnStore(file)
    store.note([status('a', 'done', 100)])
    store.note([status('a', 'working')])
    expect(store.check([{ id: 'a', at: 100 }])).toEqual({ status: 'done' })
    store.note([status('a', 'done', 200)])
    expect(yourTurnAt(store.list(), 'a')).toBe(200)
})

test('T1988 a file that cannot be read is kept beside the new one, not written over', () => quietly(() => {
    fs.mkdirSync(path.dirname(file))
    for (const text of ['{"marks":{"a":', '[]', '{"marks":[1]}']) {
        fs.writeFileSync(file, text)
        const store = new YourTurnStore(file)
        expect(store.list()).toEqual({})
        store.note([status('b', 'done', 120)])
        expect(onDisk()).toEqual({ b: { at: 120 } })
        const beside = fs.readdirSync(path.dirname(file)).filter((name) => name.includes('damaged'))
        expect(beside.map((name) => fs.readFileSync(path.join(path.dirname(file), name), 'utf8'))).toEqual([text])
        for (const name of beside) fs.rmSync(path.join(path.dirname(file), name))
    }
}))

test('T1988 Done from any side is for the turn it saw, says which had gone on, and everyone hears of it', () => {
    const heard: unknown[] = []
    const store = new YourTurnStore(file, (marks) => heard.push(marks))
    store.note([status('a', 'done', 100), status('b', 'done', 110)])
    store.note([status('a', 'done', 250)])
    expect(store.check([{ id: 'a', at: 100 }, { id: 'b', at: 110 }])).toMatchObject({ reason: 'turn_changed', message: '1 not checked off: that session has gone on since.' })
    expect(store.list()).toEqual({ a: { at: 250 }, b: { at: 110, checked: true } })
    expect(heard).toHaveLength(3)
    store.check([{ id: 'gone', at: 1 }])
    expect(heard).toHaveLength(3)
})

test('T1988 the newest are kept when both together are over the cap', () => {
    const store = new YourTurnStore(file)
    store.note(Array.from({ length: YOUR_TURN_MAX }, (_, i) => status(`new${i}`, 'done', 1_000 + i)))
    store.takeOver(JSON.stringify({ old: { at: 1 }, newest: { at: 9_999 } }), [])
    expect(Object.keys(store.list())).toHaveLength(YOUR_TURN_MAX)
    expect(yourTurnAt(store.list(), 'newest')).toBe(9_999)
    expect(yourTurnAt(store.list(), 'old')).toBeNull()
})

test('T1988 the phone keeps the reader of ended turns going with the sidebar dots off', () => {
    const reasons = new StatusPollerReasons()
    expect(reasons.setPhone(true)).toBe(true)
    expect(reasons.setPhone(true)).toBe(false)
    expect([reasons.running, reasons.sidebarShown]).toEqual([true, false])
    reasons.setPhone(false)
    expect(reasons.running).toBe(false)
})
