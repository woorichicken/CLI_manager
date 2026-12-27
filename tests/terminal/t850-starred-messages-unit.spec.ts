import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ConversationTurn } from '../../src/shared/conversation'
import { conversationOf, findStarredTurn, starredTurns, wordsOf, type StarredMessage } from '../../src/shared/stars'
import { STAR_MAX, StarStore, type StoredStar } from '../../src/main/StarStore'
import { STAR_TEXT_MAX, StarredMessages, type StarredMessagesDeps } from '../../src/main/StarredMessages'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { maskSnapshot } from '../../src/main/phone/phoneApi'
import { conversation, writeClaude } from './fixtures/starred'

/**
 * T850 — starred messages without the app (2f128ff1 · c899d111): which turn a star is on, the file they are kept in,
 * and what is kept. A star that fits no turn, or more than one, goes nowhere — never to the nearest message.
 */

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 22, 1, minute)).toISOString()
const turn = (role: 'user' | 'assistant', text: string, ts: string | null): ConversationTurn => ({ role, ts, parts: [{ kind: 'text', text }] })
const starOn = (said: ConversationTurn, turnIndex: number, more: Partial<StoredStar> = {}): StoredStar => ({
    id: `s-${turnIndex}`, starredAt: turnIndex, agent: 'claude', conversationId: 'c-1', role: said.role, turnTs: said.ts, turnIndex, words: wordsOf(said),
    saidAt: said.ts, preview: 'p', text: 'p', sessionId: 'a', sessionName: 'A', workspaceName: 'W', ...more
})
const read = (turns: ConversationTurn[], before = 0, truncated = false) => ({ turns, totalTurns: before + turns.length, truncated })

let dir = ''
test.beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t850-'))) })
test.afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
})

test.describe('T850 the turn a star is on', () => {
    const talk = [turn('user', 'one', at(0)), turn('assistant', 'two', at(1)), turn('user', 'three', at(2)), turn('assistant', 'four', at(3))]

    test('its time and words find it wherever it is numbered now', () => {
        const star = starOn(talk[2], 2)
        expect(findStarredTurn(star, read(talk))).toBe(2)
        expect(findStarredTurn(star, read(talk.slice(1), 0, true))).toBe(1)
        expect(findStarredTurn(star, read(talk.slice(1), 1))).toBe(1)
        expect(findStarredTurn(star, read([turn('user', 'summary', at(9)), ...talk].slice(1), 1))).toBe(-1)
        expect(findStarredTurn(star, read([turn('user', 'summary', at(9)), ...talk]))).toBe(3)
    })

    test('another message at its place or its time is not it', () => {
        const star = starOn(talk[2], 2)
        expect(findStarredTurn(star, read([talk[0], talk[1], turn('user', 'something else', at(2)), talk[3]]))).toBe(-1)
        expect(findStarredTurn(star, read([talk[0], talk[1], turn('user', 'three', at(5)), talk[3]]))).toBe(-1)
        expect(findStarredTurn(star, read([talk[0], talk[1], turn('assistant', 'three', at(2)), talk[3]]))).toBe(-1)
        expect(findStarredTurn(star, read(talk.slice(3), 3))).toBe(-1)
    })

    test('an answer starred while it was the last is still it once it went on, also past the 16 MB a chat reads', () => {
        const grown: ConversationTurn = { ...talk[3], parts: [...talk[3].parts, { kind: 'text', text: 'and more' }] }
        const later = [...talk.slice(0, 3), grown, turn('user', 'five', at(4))]
        const star = starOn(talk[3], 3, { mayGrow: true })
        expect(findStarredTurn(star, read(later))).toBe(3)
        expect(findStarredTurn(star, read(later.slice(2), 0, true))).toBe(1)
        expect(findStarredTurn(starOn(talk[3], 3), read(later))).toBe(-1)
    })

    test('the starred answer went on and a later one has its old words: it stays on its own place (review 3)', () => {
        const star = starOn(talk[3], 3, { mayGrow: true })
        const grown = turn('assistant', 'four and more', at(3))
        expect(findStarredTurn(star, read([...talk.slice(0, 3), grown, turn('user', 'five', at(4)), turn('assistant', 'four', at(3))]))).toBe(3)
    })

    test('the same words at the same time: only its own place decides', () => {
        const twins = [turn('user', 'ok', at(0)), turn('user', 'ok', at(0)), turn('user', 'ok', at(0))]
        expect(findStarredTurn(starOn(twins[1], 1), read(twins))).toBe(1)
        expect(findStarredTurn(starOn(twins[1], 7), read(twins))).toBe(-1)
    })

    test('a turn without a time: its place, or the only one with its words in a conversation read whole', () => {
        const undated = [turn('user', 'ok', null), turn('assistant', 'fine', null), turn('user', 'ok', null)]
        expect(findStarredTurn(starOn(undated[2], 2), read(undated))).toBe(2)
        expect(findStarredTurn(starOn(undated[1], 5), read(undated))).toBe(1)
        expect(findStarredTurn(starOn(undated[2], 5), read(undated))).toBe(-1)
        expect(findStarredTurn(starOn(undated[1], 9), read(undated.slice(1), 1))).toBe(-1)
        expect(findStarredTurn(starOn(undated[1], 9), read(undated, 0, true))).toBe(-1)
    })

    test('a thread that copied the turns has none of the parent\'s stars', () => {
        const stars: StarredMessage[] = [starOn(talk[1], 1), starOn(talk[3], 3)]
        expect([...starredTurns(stars, { conversationId: 'c-1' }, read(talk))]).toEqual([[1, 's-1'], [3, 's-3']])
        expect(starredTurns(stars, { conversationId: 'c-thread' }, read(talk)).size).toBe(0)
    })

    test('a copy of the conversation on another machine has none of its stars (review 3)', () => {
        const here = starOn(talk[1], 1)
        const there = starOn(talk[3], 3, { remoteHost: 'mini' })
        const marks = (remoteHost?: string) => [...starredTurns([here, there], { conversationId: 'c-1', remoteHost }, read(talk)).values()]
        expect(marks()).toEqual(['s-1'])
        expect(marks('mini')).toEqual(['s-3'])
        expect(marks('studio')).toEqual([])
        expect(conversationOf({ cliSessionId: 'c-1' })).toEqual({ conversationId: 'c-1' })
        expect(conversationOf({ cliSessionId: 'c-1', remote: { host: 'mini', conversation: { id: 'c-1' } } })).toEqual({ conversationId: 'c-1', remoteHost: 'mini' })
        expect(conversationOf({ cliSessionId: 'c-1', remote: { host: 'mini' } })).toBeUndefined()
    })

    test('another answer of the same time that starts with its words is not it, read or not yet read (review 1)', () => {
        const first = turn('assistant', 'Done.', at(1))
        const other = turn('assistant', 'Done. And something else entirely.', at(1))
        const long = [talk[0], first, talk[2], other, turn('user', 'thanks', at(9))]
        for (const mayGrow of [undefined, true] as const) {
            const star = starOn(first, 1, { mayGrow })
            expect(findStarredTurn(star, read(long))).toBe(1)
            expect(findStarredTurn(star, read(long.slice(3), 3))).toBe(-1)
        }
        expect(findStarredTurn(starOn(first, 1), read(long.slice(3), 0, true))).toBe(-1)
        expect([...starredTurns([starOn(first, 1), starOn(other, 3)], { conversationId: 'c-1' }, read(long))]).toEqual([[1, 's-1'], [3, 's-3']])
    })
})

test.describe('T850 the file', () => {
    const file = (): string => path.join(dir, 'starred-messages.json')
    const said = turn('user', 'keep me', at(0))

    test('kept for this user only, across a restart, newest star first', () => {
        const store = new StarStore(file())
        store.add(starOn(said, 1))
        store.add(starOn(said, 2))
        expect(fs.statSync(file()).mode & 0o777).toBe(0o600)
        expect(new StarStore(file()).list().map((star) => star.id)).toEqual(['s-2', 's-1'])
        expect(fs.readdirSync(dir)).toEqual(['starred-messages.json'])
    })

    test('the clock set back: the newest star is still first, also once taken off and put back', () => {
        const store = new StarStore(file())
        store.add(starOn(said, 1, { starredAt: 9_000 }))
        store.add(starOn(said, 2, { starredAt: 5_000 }))
        const times = store.list().map((star) => star.starredAt)
        expect(times[0]).toBeGreaterThan(times[1])
        store.remove('s-2')
        store.restore('s-2')
        expect(store.list().map((star) => star.id)).toEqual(['s-2', 's-1'])
    })

    test('a star taken off comes back where it was', () => {
        const store = new StarStore(file())
        for (const n of [1, 2, 3]) store.add(starOn(said, n))
        store.remove('s-2')
        store.remove('s-2')
        expect(new StarStore(file()).list().map((star) => star.id)).toEqual(['s-3', 's-1'])
        expect(store.restore('s-2')).toBe(true)
        expect(store.restore('s-2')).toBe(true)
        expect(new StarStore(file()).list().map((star) => star.id)).toEqual(['s-3', 's-2', 's-1'])
        expect(store.restore('never')).toBe(false)
    })

    for (const [name, text] of [['cut short', '{"version":1,"stars":[{"id":"s'], ['empty', ''], ['another shape', '[1]'], ['a later version', '{"version":2,"stars":[]}']] as const) {
        test(`a file ${name} does not stop the app, and is kept beside the new one`, () => {
            fs.writeFileSync(file(), text)
            const store = new StarStore(file(), () => 7)
            expect(store.list()).toEqual([])
            store.add(starOn(said, 1))
            expect(fs.readFileSync(path.join(dir, 'starred-messages.damaged-7.json'), 'utf8')).toBe(text)
            expect(fs.statSync(path.join(dir, 'starred-messages.damaged-7.json')).mode & 0o777).toBe(0o600)
            expect(new StarStore(file()).list()).toHaveLength(1)
        })
    }

    test('a write the disk takes in parts is still whole (store review 1)', () => {
        const store = new StarStore(file())
        store.add(starOn(said, 1))
        const whole = fs.writeSync
        fs.writeSync = ((handle: number, text: string) => whole(handle, text.slice(0, text.length / 2))) as typeof fs.writeSync
        try {
            store.add(starOn(said, 2))
        } finally {
            fs.writeSync = whole
        }
        expect(new StarStore(file()).list().map((star) => star.id)).toEqual(['s-2', 's-1'])
    })

    test('taken off here, starred again elsewhere, put back here: one star (store review 2)', () => {
        const store = new StarStore(file())
        store.add(starOn(said, 1))
        store.remove('s-1')
        store.add(starOn(said, 1, { id: 'again' }))
        expect(store.restore('s-1')).toBe(true)
        expect(store.list().map((star) => star.id)).toEqual(['again'])
        store.add(starOn(said, 5, { id: 'same words, another place' }))
        expect(store.list()).toHaveLength(2)
    })

    test('another message at that place and time starred meanwhile: the one taken off comes back beside it (review 3)', () => {
        const store = new StarStore(file())
        store.add(starOn(said, 1))
        store.remove('s-1')
        store.add(starOn(turn('user', 'something else', at(0)), 1, { id: 'other' }))
        expect(store.restore('s-1')).toBe(true)
        expect(store.list().map((star) => star.id).sort()).toEqual(['other', 's-1'])
        const answer = turn('assistant', 'an answer', at(3))
        store.add(starOn(answer, 3, { mayGrow: true }))
        store.remove('s-3')
        store.add(starOn(turn('assistant', 'an answer that went on', at(3)), 3, { id: 'went on' }))
        expect(store.restore('s-3')).toBe(true)
        expect(store.list().map((star) => star.id).sort()).toEqual(['other', 's-1', 'went on'])
    })

    test(`putting one back does not go past ${STAR_MAX} (store review 2)`, () => {
        fs.writeFileSync(file(), JSON.stringify({ version: 1, stars: Array.from({ length: STAR_MAX }, (_, n) => starOn(said, n)) }))
        const store = new StarStore(file())
        store.remove('s-3')
        store.add(starOn(said, STAR_MAX))
        expect(() => store.restore('s-3')).toThrow(/Remove some/)
        expect(store.list()).toHaveLength(STAR_MAX)
    })

    test('one bad star does not take the others with it', () => {
        const good = starOn(said, 1)
        fs.writeFileSync(file(), JSON.stringify({ version: 1, stars: [good, { ...good, id: 's-2', words: null }, good, null] }))
        expect(new StarStore(file(), () => 7).list().map((star) => star.id)).toEqual(['s-1'])
        expect(fs.existsSync(path.join(dir, 'starred-messages.damaged-7.json'))).toBe(true)
    })

    test('a file that cannot be read is not written over', () => {
        fs.mkdirSync(file())
        const store = new StarStore(file())
        expect(store.list()).toEqual([])
        expect(() => store.add(starOn(said, 1))).toThrow(/left as it is/)
        expect(fs.statSync(file()).isDirectory()).toBe(true)
    })

    test('a save that fails changes nothing and leaves no half file', () => {
        const store = new StarStore(file())
        store.add(starOn(said, 1))
        fs.chmodSync(dir, 0o500)
        try {
            expect(() => store.add(starOn(said, 2))).toThrow()
            expect(() => store.remove('s-1')).toThrow()
        } finally {
            fs.chmodSync(dir, 0o700)
        }
        expect(store.list().map((star) => star.id)).toEqual(['s-1'])
        expect(fs.readdirSync(dir)).toEqual(['starred-messages.json'])
    })

    test.describe('open in two apps', () => {
        const onDisk = (): Record<string, StoredStar> => Object.fromEntries(new StarStore(file()).list().map((star) => [star.id, star]))
        /** Three stars, s-9 taken off in the second, and what the first then does to s-1, s-2 and a new one. */
        const both = (closed = false): { first: StarStore; second: StarStore } => {
            const first = new StarStore(file())
            for (const n of [1, 2, 3, 9]) first.add(starOn(said, n, { note: 'before' }))
            if (closed) first.setListed(() => true)
            const second = new StarStore(file())
            second.remove('s-9')
            return { first, second }
        }
        const change = (first: StarStore): void => {
            first.setNote('s-1', 'after')
            first.remove('s-2')
            first.add(starOn(said, 4))
        }

        for (const [name, write] of [
            ['a session that closes', (store) => store.setListed((star) => (star.id === 's-3' ? true : undefined))],
            ['a new star', (store) => store.add(starOn(said, 5))],
            ['a star taken off', (store) => store.remove('s-3')],
            ['one put back', (store) => store.restore('s-9')],
            ['a note', (store) => store.setNote('s-3', 'mine')],
            ['a star moved', (store) => store.replace(starOn(said, 3, { text: 'moved' }))]
        ] as Array<[string, (store: StarStore) => unknown]>) {
            test(`${name} in one leaves what the other wrote`, () => {
                const { first, second } = both()
                change(first)
                write(second)
                const now = onDisk()
                expect(now['s-1']).toMatchObject({ note: 'after' })
                expect(now['s-2']).toBeUndefined()
                expect(now['s-4']).toBeDefined()
                expect(second.list(), 'and has it from there on').toEqual(Object.values(now))
                first.setNote('s-4', 'mine')
                const { listedWhenClosed: _note, ...third } = now['s-3'] ?? {}
                expect(onDisk(), 'and the other way round, but for the note of a close').toEqual({ ...now, ...(now['s-3'] ? { 's-3': third } : {}), 's-4': { ...now['s-4'], note: 'mine' } })
            })
        }

        test('the same size and the same time are not the same file', () => {
            const { first, second } = both()
            const { mtime, size } = fs.statSync(file())
            first.setNote('s-1', 'AFTER!')
            fs.utimesSync(file(), mtime, mtime)
            expect(fs.statSync(file()).size).toBe(size)
            second.setListed((star) => (star.id === 's-3' ? true : undefined))
            expect(onDisk()['s-1'].note).toBe('AFTER!')
        })

        test('what the disk refused from one is put on what the other wrote since', () => {
            const { first, second } = both(true)
            fs.chmodSync(dir, 0o500)
            try {
                expect(() => second.setListed((star) => (star.id === 's-1' ? false : undefined))).toThrow()
            } finally {
                fs.chmodSync(dir, 0o700)
            }
            change(first)
            expect(onDisk()['s-1'].listedWhenClosed, 'not yet').toBe(true)
            second.setListed(() => undefined)
            const now = onDisk()
            expect(now['s-1']).toMatchObject({ note: 'after' })
            expect(now['s-1'].listedWhenClosed).toBeUndefined()
            expect(now['s-3'].listedWhenClosed).toBe(true)
            expect(Object.keys(now).sort()).toEqual(['s-1', 's-3', 's-4'])
        })

        test('what holds no more, noted while the file could not be read, holds against what it says then', () => {
            const { second } = both(true)
            const whole = fs.readFileSync(file())
            fs.writeFileSync(file(), '')
            expect(() => second.setListed((star) => (star.id === 's-1' ? false : undefined))).toThrow(/left as it is/)
            fs.writeFileSync(file(), whole)
            second.setNote('s-3', 'mine')
            expect(second.get('s-1')!.listedWhenClosed).toBeUndefined()
            const now = onDisk()
            expect(now['s-1'].listedWhenClosed).toBeUndefined()
            expect(now['s-3']).toMatchObject({ note: 'mine', listedWhenClosed: true })
        })

        const closedBefore = (): Buffer => {
            both(true)
            return fs.readFileSync(file())
        }
        for (const [name, meanwhile] of [
            ['could not be read', (second, theirs) => {
                fs.writeFileSync(file(), '')
                expect(() => second.setListed(() => false)).toThrow(/left as it is/)
                fs.writeFileSync(file(), theirs)
            }],
            ['was not there', (second, theirs) => {
                fs.rmSync(file())
                second.setListed(() => false)
                fs.writeFileSync(file(), theirs)
            }],
            ['is an older one again', (second, theirs) => {
                second.setListed(() => false)
                fs.writeFileSync(file(), theirs)
            }],
            ['has a star this app did not know', (second, theirs) => {
                second.remove('s-3')
                fs.writeFileSync(file(), theirs)
            }]
        ] as Array<[string, (second: StarStore, theirs: Buffer) => void]>) {
            test(`a file that ${name}: its stars are taken over, no note of a close with them`, () => {
                const theirs = closedBefore()
                fs.rmSync(file())
                const { second } = both()
                meanwhile(second, theirs)
                second.catchUp()
                const saved = (JSON.parse(theirs.toString()) as { stars: StoredStar[] }).stars
                expect(saved.map(({ id, listedWhenClosed }) => [id, listedWhenClosed])).toEqual([['s-3', true], ['s-2', true], ['s-1', true]])
                const taken = saved.map(({ listedWhenClosed: _note, ...star }) => star)
                expect(second.list()).toEqual(taken)
                fs.writeFileSync(file(), JSON.stringify({ version: 1, stars: saved.map((star) => ({ ...star, note: 'after' })) }))
                second.catchUp()
                expect(second.list(), 'read once more before anything is saved').toEqual(taken.map((star) => ({ ...star, note: 'after' })))
                second.setNote('s-3', 'mine')
                expect(Object.values(onDisk())).toEqual(taken.map((star) => ({ ...star, note: star.id === 's-3' ? 'mine' : 'after' })))
            })
        }

        for (const [name, theirs, stays] of [
            ['in another workspace', { workspaceId: 'w-2' }, false],
            ['with the words of an answer that went on', { text: 'p and more', preview: 'p and more', words: { hash: 2, length: 10 } }, false],
            ['with another line of the person', { note: 'after' }, true]
        ] as Array<[string, Partial<StoredStar>, boolean]>) {
            test(`the same star in the file ${name}: the note of a close ${stays ? 'stays' : 'goes'}`, () => {
                const star = starOn(said, 1, { mayGrow: true, workspaceId: 'w-1', note: 'before', listedWhenClosed: true })
                const write = (one: StoredStar): void => fs.writeFileSync(file(), JSON.stringify({ version: 1, stars: [one] }))
                write(star)
                const store = new StarStore(file())
                write({ ...star, ...theirs })
                store.catchUp()
                const { listedWhenClosed, ...taken } = { ...star, ...theirs }
                expect(store.list()).toEqual([stays ? { ...taken, listedWhenClosed } : taken])
            })
        }

        test('a note of a close stays when both have it, and goes when the other took it back', () => {
            const { first, second } = both(true)
            first.setListed((star) => (star.id === 's-1' ? false : undefined))
            second.setNote('s-2', 'mine')
            expect(Object.values(onDisk()).map(({ id, listedWhenClosed }) => [id, listedWhenClosed])).toEqual([['s-3', true], ['s-2', true], ['s-1', undefined]])
        })

        test('one put back that the file has already, on another message: it is there once', () => {
            const store = new StarStore(file())
            store.add(starOn(said, 1))
            store.remove('s-1')
            fs.writeFileSync(file(), JSON.stringify({ version: 1, stars: [starOn(turn('user', 'another message', at(7)), 7, { id: 's-1' })] }))
            expect(store.restore('s-1')).toBe(true)
            const saved = (JSON.parse(fs.readFileSync(file(), 'utf8')) as { stars: StoredStar[] }).stars
            expect(saved.map(({ id, turnIndex }) => [id, turnIndex])).toEqual([['s-1', 7]])
            expect(store.list()).toEqual(saved)
        })

        for (const [name, spoil, mend] of [
            ['damaged', () => fs.writeFileSync(file(), '{"version":1,"stars":[{"id":"s'), undefined],
            ['one star in it is', () => fs.writeFileSync(file(), JSON.stringify({ version: 1, stars: [starOn(said, 1), { id: 's-7' }] })), undefined],
            ['not to be read', () => fs.chmodSync(file(), 0), () => fs.chmodSync(file(), 0o600)]
        ] as Array<[string, () => void, (() => void) | undefined]>) {
            test(`changed since and ${name}: left as it is, and used again once it is whole`, () => {
                const { first, second } = both(true)
                change(first)
                const whole = fs.readFileSync(file())
                spoil()
                const left = mend ? whole : fs.readFileSync(file())
                for (const write of [() => second.add(starOn(said, 5)), () => second.remove('s-3'), () => second.setNote('s-3', 'mine'), () => second.restore('s-9'), () => second.replace(starOn(said, 3)),
                    () => second.setListed((star) => (star.id === 's-3' ? false : undefined))]) expect(write).toThrow(/left as it is/)
                expect(second.get('s-3')!.listedWhenClosed, 'a note holds all the same').toBeUndefined()
                mend?.()
                expect(fs.readFileSync(file())).toEqual(left)
                fs.writeFileSync(file(), whole)
                second.setNote('s-3', 'mine')
                const now = onDisk()
                expect(now['s-3']).toMatchObject({ note: 'mine' })
                expect(now['s-3'].listedWhenClosed).toBeUndefined()
                expect(now['s-1']).toMatchObject({ note: 'after', listedWhenClosed: true })
            })
        }
    })

    test(`past ${STAR_MAX} a new star is refused, none is dropped`, () => {
        fs.writeFileSync(file(), JSON.stringify({ version: 1, stars: Array.from({ length: STAR_MAX }, (_, n) => starOn(said, n)) }))
        const store = new StarStore(file())
        expect(() => store.add(starOn(said, STAR_MAX))).toThrow(/Remove some/)
        expect(store.list()).toHaveLength(STAR_MAX)
    })
})

test.describe('T850 what is kept, and opening it again', () => {
    const ref = { conversationId: 'c-1', turnIndex: 4, turnTs: at(4), role: 'assistant' as const, words: { hash: 0, length: 0 } }
    const before = Array.from({ length: 4 }, (_, n) => turn(n % 2 ? 'assistant' : 'user', `before ${n}`, at(n)))
    const service = (said: ConversationTurn, more: Partial<StarredMessagesDeps> = {}) => {
        const changes: number[] = []
        const store = new StarStore(path.join(dir, 'starred-messages.json'))
        const stars = new StarredMessages({
            store,
            conversation: () => ({ agent: 'claude', read: read([...before, said]) }),
            turns: () => ({ agent: 'claude', read: read([...before, said]) }),
            session: () => ({ name: 'Parser', workspaceName: 'shop', cwd: dir, command: 'cldy --model opus' }),
            openSession: () => undefined,
            hasRecord: () => true,
            folderExists: (cwd) => fs.existsSync(cwd),
            resume: async () => 'new-session',
            changed: () => changes.push(1),
            ...more
        })
        return { stars, store, changes }
    }

    test('starring twice — a second window, a second press — makes one star', () => {
        const { stars, changes } = service(turn('assistant', 'The answer.', at(4)))
        expect(stars.star('a', ref)).toEqual({ ok: true })
        expect(stars.star('a', ref)).toEqual({ ok: true })
        expect(stars.list()).toHaveLength(1)
        expect(changes).toHaveLength(1)
        expect(stars.list()[0]).toMatchObject({ sessionName: 'Parser', workspaceName: 'shop', cwd: dir, preview: 'The answer.' })
        expect(stars.list()[0]).not.toHaveProperty('text')
        expect(stars.list()[0]).not.toHaveProperty('command')
    })

    test('two apps with the same file: one star on a message, and one moved keeps the note the other gave it', () => {
        const said = turn('assistant', 'The answer.', at(4))
        const [one, two] = [service(said), service(said)]
        expect(one.stars.star('a', ref)).toEqual({ ok: true })
        expect(two.stars.star('a', ref)).toEqual({ ok: true })
        const [star] = new StarStore(path.join(dir, 'starred-messages.json')).list()
        expect(two.stars.list().map(({ id }) => id)).toEqual([star.id])
        expect(two.changes, 'its windows are told of the star that was there').toHaveLength(1)
        one.stars.note(star.id, 'from the other')
        expect(two.stars.move(star.id, 'a', false, { ...ref, turnIndex: 1, turnTs: at(1) })).toMatchObject({ ok: true })
        one.stars.note(star.id, 'and again')
        expect(two.stars.undoMove(star.id, null)).toEqual({ ok: true })
        expect(new StarStore(path.join(dir, 'starred-messages.json')).list()).toMatchObject([{ id: star.id, note: 'and again', text: 'The answer.' }])
        expect(one.stars.unstar(star.id)).toEqual({ ok: true })
        expect(two.stars.move(star.id, 'a', false, { ...ref, turnIndex: 1, turnTs: at(1) })).toMatchObject({ ok: false, message: 'That star is no longer here.' })
        const told = one.changes.length
        two.stars.star('a', ref)
        expect(one.stars.note(star.id, 'gone')).toMatchObject({ ok: false })
        expect(one.changes, 'also when nothing came of what was asked').toHaveLength(told + 1)
        two.stars.unstar(two.stars.list()[0].id)
        expect(new StarStore(path.join(dir, 'starred-messages.json')).list()).toEqual([])
    })

    test('the answer is kept, not the work around it; secrets are masked, also in a start command', () => {
        const key = ['ghp', 'A'.repeat(36)].join('_')
        const said: ConversationTurn = {
            role: 'assistant', ts: at(4), end_ts: at(5),
            parts: [{ kind: 'tool', name: 'Bash', summary: 'cat .env', input: key, output: key }, { kind: 'text', text: `Use ${key}\n\npassword: hunter2hunter2` }]
        }
        const { stars, store } = service(said, { session: () => ({ name: `deploy ${key}`, workspaceName: `shop ${key}`, cwd: dir, command: `GH_TOKEN=${key} claude` }) })
        expect(stars.star('a', ref)).toEqual({ ok: true })
        const onDisk = fs.readFileSync(path.join(dir, 'starred-messages.json'), 'utf8')
        expect(onDisk).not.toContain(key)
        expect(onDisk).not.toContain('hunter2')
        expect(store.list()[0].command).toBeUndefined()
        expect(store.list()[0].saidAt).toBe(at(5))
        expect(stars.text(stars.list()[0].id)).toBe('Use [REDACTED]\n\npassword: [REDACTED]')
    })

    test('a very long message is cut and says so', () => {
        const { stars } = service(turn('assistant', 'word '.repeat(STAR_TEXT_MAX), at(4)))
        stars.star('a', ref)
        const text = stars.text(stars.list()[0].id)!
        expect(text.length).toBeLessThan(STAR_TEXT_MAX + 20)
        expect(text.endsWith('… (cut)')).toBe(true)
    })

    test('a turn that is not there any more is refused, a save that fails is told', () => {
        const gone = service(turn('user', 'x', at(4)), { conversation: () => null })
        expect(gone.stars.star('a', ref).ok).toBe(false)
        const { stars, changes } = service(turn('user', 'x', at(4)))
        fs.chmodSync(dir, 0o500)
        const result = stars.star('a', ref)
        fs.chmodSync(dir, 0o700)
        expect(result.ok).toBe(false)
        expect(changes).toHaveLength(0)
    })

    test('what a closed conversation can still do', () => {
        const said = turn('user', 'x', at(4))
        const reach = (more: Partial<StarredMessagesDeps>) => {
            fs.rmSync(path.join(dir, 'starred-messages.json'), { force: true })
            const { stars } = service(said, more)
            stars.star('a', ref)
            return stars.reach(stars.list()[0].id)
        }
        expect(reach({})).toBe('closed')
        expect(reach({ hasRecord: () => false })).toBe('no-record')
        expect(reach({ folderExists: () => false })).toBe('no-folder')
        expect(reach({ session: () => ({ name: 'R', workspaceName: 'w', remoteHost: 'mini' }) })).toBe('remote')
        expect(service(said).stars.reach('nope')).toBeNull()
    })

    test('two answers of the same time are two stars; an undated one in a conversation cut short is refused', () => {
        const talk = [...before, turn('assistant', 'Done.', at(4)), turn('user', 'and?', at(5)), turn('assistant', 'Done. And the rest.', at(4)), turn('user', 'ok', null)]
        const { stars } = service(talk[4], { conversation: () => ({ agent: 'claude', read: read(talk) }) })
        for (const turnIndex of [4, 6, 4, 6]) expect(stars.star('a', { ...ref, turnIndex })).toEqual({ ok: true })
        expect(stars.list().map((star) => star.turnIndex)).toEqual([6, 4])
        const twins = [...before, turn('assistant', 'Done.', at(4)), turn('assistant', 'Done.', at(4))]
        fs.rmSync(path.join(dir, 'starred-messages.json'))
        const same = service(twins[4], { conversation: () => ({ agent: 'claude', read: read(twins) }) }).stars
        for (const turnIndex of [4, 5, 5]) expect(same.star('a', { ...ref, turnIndex })).toEqual({ ok: true })
        expect([...starredTurns(same.list(), { conversationId: 'c-1' }, read(twins)).keys()].sort()).toEqual([4, 5])
        const cut = service(talk[4], { conversation: () => ({ agent: 'claude', read: read(talk, 0, true) }) })
        expect(cut.stars.star('a', { ...ref, turnIndex: 7, turnTs: null, role: 'user' }).ok).toBe(false)
    })

    test('the same conversation starred on this Mac and on another is two stars, each opened where it ran (review 3)', async () => {
        const said = turn('assistant', 'The answer.', at(4))
        const hosts: Array<string | undefined> = [undefined, 'mini', 'studio', 'mini']
        const asked: Array<string | undefined> = []
        const { stars } = service(said, {
            session: () => { const remoteHost = hosts.shift(); return { name: 'S', workspaceName: 'w', ...(remoteHost ? { remoteHost } : { cwd: dir }) } },
            openSession: (place) => { asked.push(place.remoteHost); return place.remoteHost === 'mini' ? 'on-mini' : undefined }
        })
        for (let n = 0; n < 4; n++) stars.star('a', ref)
        expect(stars.list().map((star) => star.remoteHost)).toEqual(['studio', 'mini', undefined])
        expect(await stars.reopen(stars.list()[1].id)).toEqual({ ok: true, sessionId: 'on-mini' })
        expect(asked).toEqual(['mini'])
    })

    test('the record or the folder gone while the person was asked: nothing opens, and why is told (store review 3)', async () => {
        let record = true
        let folder = true
        const { stars } = service(turn('user', 'x', at(4)), { hasRecord: () => record, folderExists: () => folder, resume: async () => { throw new Error('must not open') } })
        stars.star('a', ref)
        const id = stars.list()[0].id
        expect(stars.reach(id)).toBe('closed')
        record = false
        expect(await stars.reopen(id)).toMatchObject({ ok: false, why: 'no-record' })
        record = true
        folder = false
        expect(await stars.reopen(id)).toMatchObject({ ok: false, why: 'no-folder' })
    })

    test('pressed twice, one session opens; one already open is used', async () => {
        const said = turn('user', 'x', at(4))
        let opened = 0
        const { stars } = service(said, { resume: async () => { opened++; await new Promise((done) => setTimeout(done, 20)); return `n-${opened}` } })
        stars.star('a', ref)
        const id = stars.list()[0].id
        expect(await Promise.all([stars.reopen(id), stars.reopen(id)])).toEqual([{ ok: true, sessionId: 'n-1' }, { ok: true, sessionId: 'n-1' }])
        expect(opened).toBe(1)
        const open = service(said, { openSession: () => 'still-open', resume: async () => { throw new Error('must not open') } })
        expect(await open.stars.reopen(id)).toEqual({ ok: true, sessionId: 'still-open' })
        const failing = service(said, { resume: async () => { throw new Error('no window') } })
        expect(await failing.stars.reopen(id)).toEqual({ ok: false, message: 'no window' })
    })
})

test.describe('T850 read from an agent\'s record', () => {
    const serviceFor = (info: { cliToolName: string; cliSessionId: string; cwd: string }) => new ConversationService({
        session: () => info,
        reader: new TranscriptReader({ claudeConfigDir: () => path.join(dir, 'claude'), codexHome: () => path.join(dir, 'codex') }),
        mirror: { flush: async () => undefined, lastOutputAt: () => 0, outputCount: () => 0 },
        hasTerminal: () => false,
        onChange: () => undefined
    } as never)

    test('Claude: the turn pressed, and not one of another conversation', () => {
        const id = conversation(1)
        writeClaude(path.join(dir, 'claude'), dir, id, ['one', 'two', 'three'])
        const service = serviceFor({ cliToolName: 'claude', cliSessionId: id, cwd: dir })
        const shown = new TranscriptReader({ claudeConfigDir: () => path.join(dir, 'claude'), codexHome: () => dir }).read('k', 'claude', id, dir)!.turns
        const pressed = { conversationId: id, turnIndex: 1, turnTs: shown[1].ts, role: 'assistant' as const, words: wordsOf(shown[1]) }
        expect(service.turnToStar('a', pressed)?.read.turns[1].parts).toMatchObject([{ kind: 'text', text: 'two' }])
        expect(service.turnToStar('a', { ...pressed, conversationId: conversation(2) })).toBeNull()
        expect(service.turnToStar('a', { ...pressed, turnIndex: 2 })).toBeNull()
    })

    test('the record changed under the press: other words at that place and time are not starred, an answer that went on is (review 2)', () => {
        const id = conversation(1)
        const file = writeClaude(path.join(dir, 'claude'), dir, id, ['one', 'old visible answer'])
        const visible = new TranscriptReader({ claudeConfigDir: () => path.join(dir, 'claude'), codexHome: () => dir }).read('k', 'claude', id, dir)!.turns[1]
        const pressed = { conversationId: id, turnIndex: 1, turnTs: visible.ts, role: 'assistant' as const, words: wordsOf(visible) }
        const written = fs.readFileSync(file, 'utf8')
        const says = (words: string) => {
            fs.writeFileSync(file, written.replace('old visible answer', words))
            return serviceFor({ cliToolName: 'claude', cliSessionId: id, cwd: dir }).turnToStar('a', pressed)
        }
        expect(says('replacement not clicked')).toBeNull()
        expect(says('old visible answer, and more')).not.toBeNull()
        fs.appendFileSync(file, JSON.stringify({ ...JSON.parse(written.split('\n')[1]), type: 'user', uuid: 'next', parentUuid: JSON.parse(written.split('\n')[1]).uuid, message: { role: 'user', content: 'next' } }) + '\n')
        expect(serviceFor({ cliToolName: 'claude', cliSessionId: id, cwd: dir }).turnToStar('a', pressed)).toBeNull()
    })

    test('Codex: a star is found again after the thread went on and was compacted', () => {
        const id = '01900000-0000-7000-8000-000000000850'
        const folder = path.join(dir, 'codex', 'sessions', '2026', '12', '22')
        fs.mkdirSync(folder, { recursive: true })
        const file = path.join(folder, `rollout-2026-12-22T01-00-00-${id}.jsonl`)
        const line = (timestamp: string, type: string, payload: unknown): string => JSON.stringify({ timestamp, type, payload }) + '\n'
        const said = (timestamp: string, role: string, text: string): string => line(timestamp, 'response_item', { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] })
            + (role === 'user' ? line(timestamp, 'event_msg', { type: 'user_message', message: text }) : '')
        fs.writeFileSync(file, line(at(0), 'session_meta', { id, cwd: dir, timestamp: at(0) }) + said(at(1), 'user', 'first question') + said(at(2), 'assistant', 'first answer'))
        const reader = () => new TranscriptReader({ claudeConfigDir: () => dir, codexHome: () => path.join(dir, 'codex') }).read('k', 'codex', id, dir)!
        const before = reader()
        const index = before.turns.findIndex((entry) => entry.role === 'assistant')
        expect(index).toBeGreaterThanOrEqual(0)
        const star = starOn(before.turns[index], index, { agent: 'codex', conversationId: id })
        fs.appendFileSync(file, line(at(3), 'compacted', { message: 'summary of it' }) + said(at(4), 'user', 'second question') + said(at(5), 'assistant', 'second answer'))
        const after = reader()
        expect(after.turns.length).toBeGreaterThan(before.turns.length)
        const found = findStarredTurn(star, { turns: after.turns, totalTurns: after.turns.length, truncated: after.truncated })
        expect(after.turns[found]?.parts.some((part) => part.kind === 'text' && part.text === 'first answer')).toBe(true)
    })

    test('a phone is not told the conversation\'s id', () => {
        const shown = maskSnapshot({ sessionId: 'a', agent: 'claude', conversationId: 'c-1', turns: [], totalTurns: 0, truncated: false, working: false, prompt: null, queued: [], meta: null, revision: 1 }, (text) => text)
        expect(JSON.stringify(shown)).not.toContain('c-1')
    })
})
