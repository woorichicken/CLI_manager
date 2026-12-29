import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ConversationTurn } from '../../src/shared/conversation'
import { findStarredTurn, wordsOf, type StarTurnRef } from '../../src/shared/stars'
import { slowHost } from './fixtures/slow-host'
import { StarStore } from '../../src/main/StarStore'
import { StarredMessages, type StarredMessagesDeps } from '../../src/main/StarredMessages'
import { chatStars, forgetStarMoves, moveStarToLatest, startPicking, undoStarMove } from '../../src/renderer/src/utils/starred'

/**
 * T1585 — a star moved to its conversation's last answer, or to a message picked there, and taken back (report c7efb557):
 * the note and the place in the list stay, Undo goes to the message it was on first, and whatever cannot be done leaves
 * the star where it is and says why.
 */

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 26, 1, minute)).toISOString()
const turn = (role: 'user' | 'assistant', text: string, minute: number): ConversationTurn => ({ role, ts: at(minute), parts: [{ kind: 'text', text }] })

let dir = ''
test.beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1585-'))) })
test.afterEach(() => {
    fs.chmodSync(dir, 0o700)
    fs.rmSync(dir, { recursive: true, force: true })
})

function service(more: Partial<StarredMessagesDeps> = {}) {
    const talk = [turn('user', 'which order?', 0), turn('assistant', 'member first', 1), turn('user', 'the other way', 2), turn('assistant', 'coupon first', 3)]
    const store = new StarStore(path.join(dir, 'starred-messages.json'))
    const now = () => ({ agent: 'claude' as const, read: { turns: talk, totalTurns: talk.length, truncated: false } })
    let changes = 0
    let clock = 0
    const stars = new StarredMessages({
        store,
        conversation: (_session, ref) => (talk[ref.turnIndex]?.ts === ref.turnTs ? now() : null),
        turns: (_session, conversationId) => (conversationId === 'c-1' ? now() : null),
        session: () => ({ name: 'Rules', workspaceName: 'shop', cwd: dir }),
        openSession: () => undefined, hasRecord: () => true, folderExists: () => true, resume: async () => 'x',
        changed: () => { changes++ }, now: () => ++clock * 1000,
        ...more
    })
    const ref = (turnIndex: number, conversationId = 'c-1'): StarTurnRef => ({ conversationId, turnIndex, turnTs: talk[turnIndex].ts, role: talk[turnIndex].role, words: wordsOf(talk[turnIndex]) })
    const star = (turnIndex: number, conversationId = 'c-1'): string => {
        expect(stars.star('s', ref(turnIndex, conversationId))).toEqual({ ok: true })
        return stars.list()[0].id
    }
    const onTurn = (id: string): number => findStarredTurn(store.get(id)!, now().read)
    return { talk, stars, store, star, ref, onTurn, changes: () => changes }
}

test('T1585 to the last answer: the same star, its note and its place in the list', () => {
    const { stars, store, star, onTurn } = service()
    const id = star(1)
    const newer = star(2)
    stars.note(id, 'the order')
    const before = store.get(id)!
    expect(stars.move(id, 's', false)).toMatchObject({ ok: true, canUndo: true })
    expect(onTurn(id)).toBe(3)
    expect(store.get(id)).toMatchObject({ preview: 'coupon first', text: 'coupon first', note: 'the order', starredAt: before.starredAt, mayGrow: true })
    expect(stars.text(id)).toBe('coupon first')
    expect(stars.list().map((one) => one.id)).toEqual([newer, id])
    expect(new StarStore(path.join(dir, 'starred-messages.json')).get(id), 'on disk').toEqual(store.get(id))
})

test('T1585 an answer still being written: the star is on it and stays as it goes on', () => {
    const { talk, stars, star, onTurn } = service()
    const id = star(1)
    talk.push(turn('user', 'and shipping?', 4), { role: 'assistant', ts: at(5), parts: [{ kind: 'tool', name: 'Read', summary: 'rules.md' }] } as ConversationTurn)
    expect(stars.move(id, 's', false)).toMatchObject({ ok: true })
    expect(onTurn(id), 'nothing said there yet: the answer before it').toBe(3)
    talk[5] = turn('assistant', 'Shipping stays', 5)
    expect(stars.move(id, 's', false)).toMatchObject({ ok: true })
    talk[5] = turn('assistant', 'Shipping stays as it is.', 5)
    expect(onTurn(id)).toBe(5)
})

test('T1585 picked, the person’s own message too; Undo goes to the first place whatever came between', () => {
    const { stars, store, star, ref, onTurn } = service()
    const id = star(1)
    const first = store.get(id)!
    stars.move(id, 's', false)
    const picked = stars.move(id, 's', true, ref(2))
    expect(picked).toMatchObject({ ok: true, canUndo: true, first: { id, turnIndex: 1 } })
    expect(picked).not.toHaveProperty('first.text')
    expect(store.get(id)).toMatchObject({ role: 'user', preview: 'the other way' })
    expect(store.get(id)).not.toHaveProperty('mayGrow')
    stars.note(id, 'written after the move')
    expect(stars.undoMove(id)).toEqual({ ok: true })
    expect(onTurn(id)).toBe(1)
    expect(store.get(id)).toEqual({ ...first, note: 'written after the move' })
    expect(stars.undoMove(id)).toMatchObject({ ok: false, message: 'There is no move to undo.' })
    stars.move(id, 's', false)
    expect(stars.move(id, 's', true, ref(1)), 'back by hand: nothing left to undo').toMatchObject({ ok: true, canUndo: false })
})

test('T1585 what cannot be done changes nothing and says why', () => {
    const { talk, stars, store, star, ref, changes } = service()
    const id = star(1)
    const last = star(3)
    const kept = JSON.stringify(store.list())
    const told = changes()
    const refused = (result: { ok: boolean }, message: RegExp): void => {
        expect(result).toMatchObject({ ok: false, message: expect.stringMatching(message) })
        expect(JSON.stringify(store.list())).toBe(kept)
        expect(changes()).toBe(told)
    }
    refused(stars.move(id, 's', false), /latest message has a star of its own/)
    refused(stars.move(id, 's', true, ref(3)), /has a star of its own/)
    refused(stars.move(last, 's', false), /on the latest message already/)
    refused(stars.move(id, 's', true, ref(1)), /on this message already/)
    refused(stars.move(id, null, false), /session is closed/)
    refused(stars.move(id, 's', true, ref(2, 'c-other')), /another conversation/)
    refused(stars.move(id, 's', true, { ...ref(2), turnTs: at(50) }), /no longer at this place/)
    refused(stars.move('gone', 's', false), /no longer here/)
    refused(stars.undoMove(id), /no move to undo/)
    talk[2] = { role: 'user', ts: at(2), parts: [] } as ConversationTurn
    refused(stars.move(id, 's', true, ref(2)), /no words to keep/)
    fs.chmodSync(dir, 0o500)
    refused(stars.move(id, 's', true, { ...ref(0) }), /EACCES/)
})

test('T1585 a session on another Mac, one that holds another conversation, a record that cannot be read', () => {
    for (const [more, message] of [
        [{ session: () => ({ name: 'R', workspaceName: 'w', remoteHost: 'mini' }) }, /session is closed/],
        [{ session: () => null }, /session is closed/],
        [{ turns: () => null }, /could not be read/],
        [{ turns: () => { throw new Error('read failed') } }, /read failed/]
    ] as Array<[Partial<StarredMessagesDeps>, RegExp]>) {
        fs.rmSync(path.join(dir, 'starred-messages.json'), { force: true })
        service().star(1)
        const { stars, onTurn } = service(more)
        const [{ id }] = stars.list()
        expect(stars.move(id, 's', false)).toMatchObject({ ok: false, message: expect.stringMatching(message) })
        expect(onTurn(id)).toBe(1)
    }
})

test('T1585 Undo when the first message was starred again, when the disk refuses, and after the star was off a while', () => {
    const { stars, star, onTurn } = service()
    const id = star(1)
    stars.move(id, 's', false)
    const again = star(1)
    expect(stars.undoMove(id)).toMatchObject({ ok: false, message: expect.stringMatching(/star of its own now/) })
    expect(onTurn(id)).toBe(3)
    stars.unstar(again)
    fs.chmodSync(dir, 0o500)
    expect(stars.undoMove(id)).toMatchObject({ ok: false })
    expect(onTurn(id)).toBe(3)
    fs.chmodSync(dir, 0o700)
    stars.unstar(id)
    expect(stars.undoMove(id)).toMatchObject({ ok: false, message: expect.stringMatching(/no longer here/) })
    stars.restore(id)
    expect(stars.undoMove(id)).toEqual({ ok: true })
    expect(onTurn(id)).toBe(1)
})

test('T1585 the list left between two moves: Undo goes to where the later one began, which is where «was here» is', async () => {
    const { talk, stars, star, ref, onTurn } = service()
    const api = {
        moveStar: async (...asked: Parameters<typeof stars.move>) => stars.move(...asked),
        undoStarMove: async (...asked: Parameters<typeof stars.undoMove>) => stars.undoMove(...asked)
    }
    const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
    Object.defineProperty(globalThis, 'window', { value: { api }, configurable: true })
    try {
        const id = star(1)
        const row = () => stars.list().find((one) => one.id === id)!
        const wasOn = (): number => {
            startPicking(row(), 's')
            const { first } = chatStars.picking()!
            chatStars.endPicking('s')
            return findStarredTurn(first, { turns: talk, totalTurns: talk.length, truncated: false })
        }
        await moveStarToLatest(row(), 's')
        expect([onTurn(id), wasOn()]).toEqual([3, 1])
        forgetStarMoves()

        talk.push(turn('user', 'and shipping?', 4), turn('assistant', 'as it is', 5))
        await moveStarToLatest(row(), 's')
        expect([onTurn(id), wasOn()]).toEqual([5, 3])
        startPicking(row(), 's')
        expect(await chatStars.pick(ref(4))).toMatchObject({ ok: true })
        expect([onTurn(id), wasOn()], 'the same run of moves').toEqual([4, 3])
        await undoStarMove(id, 's')
        expect(onTurn(id)).toBe(3)
    } finally {
        forgetStarMoves()
        if (before) Object.defineProperty(globalThis, 'window', before)
        else delete (globalThis as { window?: unknown }).window
    }
})

test('T1585 a copy of another Mac’s conversation that may be behind: not called the latest; a message picked in it is fine', () => {
    const { stars, star, ref, onTurn } = service({ mayBeBehind: () => true })
    const id = star(1)
    expect(stars.move(id, 's', false)).toMatchObject({ ok: false, message: expect.stringMatching(/may be behind/) })
    expect(onTurn(id)).toBe(1)
    expect(stars.move(id, 's', true, ref(2))).toMatchObject({ ok: true })
    expect(onTurn(id)).toBe(2)
})

test('T1585 a copy is current once the host said that nothing is left, and not while it brings the rest', async () => {
    test.setTimeout(40_000)
    const host = slowHost(1, 4 * 1024 * 1024, true)
    const remote = host.start(host.ids[0])
    try {
        host.speed({ bytesPerSecond: 512 * 1024 })
        expect(remote.isCurrent('s0'), 'nothing heard yet').toBe(false)
        remote.start()
        await new Promise((done) => setTimeout(done, 2_500))
        expect([remote.isCurrent('s0'), host.same(remote, 0)]).toEqual([false, false])
        host.speed({ bytesPerSecond: 100 * 1024 * 1024 })
        await expect.poll(() => remote.isCurrent('s0'), { timeout: 15_000 }).toBe(true)
        expect(host.same(remote, 0)).toBe(true)
    } finally {
        remote.stop()
        await host.remove()
    }
})

test('T1585 the first message starred anew under another number: Undo makes no second star on it', () => {
    const { talk, stars, star, onTurn } = service()
    const id = star(1)
    stars.move(id, 's', false)
    talk.shift()
    const anew = star(0)
    expect(onTurn(anew)).toBe(0)
    expect(stars.undoMove(id, 's')).toMatchObject({ ok: false, message: expect.stringMatching(/star of its own now/) })
    expect(onTurn(id)).toBe(2)
})

test('T1585 a star that can no longer be put back leaves no copy of its first message', () => {
    const { stars, star } = service()
    for (let n = 0; n < 55; n++) {
        const id = star(1)
        expect(stars.move(id, 's', false)).toMatchObject({ ok: true })
        stars.unstar(id)
    }
    expect((stars as unknown as { beforeFirstMove: Map<string, unknown> }).beforeFirstMove.size).toBe(50)
})

test('T1585 the list left: a pick is over, and an answer that comes late shows no move', async () => {
    const { stars, star } = service()
    let late: () => void = () => undefined
    const api = { moveStar: (...asked: Parameters<typeof stars.move>) => new Promise((done) => { late = () => done(stars.move(...asked)) }) }
    const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
    Object.defineProperty(globalThis, 'window', { value: { api }, configurable: true })
    try {
        const id = star(1)
        const row = stars.list()[0]
        startPicking(row, 's')
        forgetStarMoves()
        expect(chatStars.picking()).toBeNull()
        const asked = moveStarToLatest(row, 's')
        forgetStarMoves()
        late()
        await asked
        startPicking(stars.list()[0], 's')
        expect(chatStars.picking()!.first.turnIndex, `${id}: a new run of moves`).toBe(3)
    } finally {
        forgetStarMoves()
        if (before) Object.defineProperty(globalThis, 'window', before)
        else delete (globalThis as { window?: unknown }).window
    }
})
