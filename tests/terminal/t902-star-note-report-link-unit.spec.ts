import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ConversationPart, ConversationTurn } from '../../src/shared/conversation'
import { STAR_NOTE_MAX, wordsOf } from '../../src/shared/stars'
import { StarStore, type StoredStar } from '../../src/main/StarStore'
import { StarredMessages, type StarredMessagesDeps } from '../../src/main/StarredMessages'
import { SETTING_RULES } from '../../src/main/settingsApi'
import { turnSegments } from '../../src/renderer/src/components/ChatView/workBlocks'
import { webAddressOf } from '../../src/renderer/src/utils/terminalLinks'

/**
 * T902 — without the app: a star's note as it is kept (e76ea1a2, decision 0032), the agent's words between steps as runs
 * of their own (f2a0aafe), and what «Open in App» takes for an address (653bead0).
 */

const SECRET = ['sk', 'a1B2c3D4e5F6g7H8i9J0k1L2'].join('-')
const said: ConversationTurn = { role: 'assistant', ts: '2026-12-23T01:00:00.000Z', parts: [{ kind: 'text', text: 'two' }] }
const star: StoredStar = {
    id: 's-1', starredAt: 1, agent: 'claude', conversationId: 'c-1', role: 'assistant', turnTs: said.ts, turnIndex: 1, words: wordsOf(said),
    saidAt: said.ts, preview: 'two', text: 'two', sessionId: 'a', sessionName: 'A', workspaceName: 'W'
}

test.describe('T902 a star\'s note', () => {
    let dir = ''
    let changes = 0
    const file = (): string => path.join(dir, 'starred-messages.json')
    const service = (): StarredMessages => {
        const store = new StarStore(file())
        if (store.list().length === 0) store.add(star)
        return new StarredMessages({ store, changed: () => { changes++ } } as unknown as StarredMessagesDeps)
    }
    test.beforeEach(() => {
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t902-')))
        changes = 0
    })
    test.afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

    test('one line, kept over a restart and in the list; changed; emptied, it is gone', () => {
        const stars = service()
        expect(stars.note('s-1', '  for the\n release   post ')).toEqual({ ok: true })
        expect(changes).toBe(1)
        expect(service().list()[0]).toMatchObject({ id: 's-1', note: 'for the release post' })
        expect(fs.statSync(file()).mode & 0o777).toBe(0o600)
        expect(stars.note('s-1', 'later')).toEqual({ ok: true })
        expect(service().list()[0].note).toBe('later')
        expect(stars.note('s-1', ' ')).toEqual({ ok: true })
        expect(service().list()[0]).not.toHaveProperty('note')
    })

    test('a secret is masked before the cut, on disk too', () => {
        const long = `${'a'.repeat(STAR_NOTE_MAX - 10)} ${SECRET}`
        const stars = service()
        for (const text of [`key ${SECRET}`, long]) {
            expect(stars.note('s-1', text)).toEqual({ ok: true })
            expect(fs.readFileSync(file(), 'utf8')).not.toContain(SECRET.slice(0, 8))
            expect(stars.list()[0].note!.length).toBeLessThanOrEqual(STAR_NOTE_MAX)
        }
    })

    test('taken off and put back, the star has its note; a star that is gone says so', () => {
        const stars = service()
        stars.note('s-1', 'keep me')
        stars.unstar('s-1')
        expect(stars.note('s-1', 'x')).toMatchObject({ ok: false })
        stars.restore('s-1')
        expect(stars.list()[0].note).toBe('keep me')
    })

    test('stars kept before notes are read as they are', () => {
        fs.writeFileSync(file(), JSON.stringify({ version: 1, stars: [star] }))
        expect(new StarStore(file()).list()).toEqual([star])
        expect(fs.readdirSync(dir)).toEqual(['starred-messages.json'])
    })
})

test('T902 progress reports: off they are inside the work, on they stand between it — never as the answer', () => {
    const tool = (name: string): ConversationPart => ({ kind: 'tool', name, input: '{}', state: 'done' } as unknown as ConversationPart)
    const report = (text: string): ConversationPart => ({ kind: 'text', text, phase: 'commentary' })
    const parts: ConversationPart[] = [report('Looking at the tree.'), tool('exec'), tool('exec'), report('Found it.'), report('Fixing.'), tool('apply_patch'), { kind: 'text', text: 'Done.', phase: 'final_answer' }]
    const shape = (reports?: boolean): string[] => turnSegments(parts, reports).map((segment) => `${segment.kind}:${segment.parts.length}`)
    expect(shape()).toEqual(['work:6', 'answer:1'])
    expect(shape(true)).toEqual(['report:1', 'work:2', 'report:2', 'work:1', 'answer:1'])
    expect(SETTING_RULES.showProgressReports).toMatchObject({ access: 'open' })
})

test('T902 an address is one that says so', () => {
    expect(webAddressOf('https://example.com/a?b=1')).toBe('https://example.com/a?b=1')
    expect(webAddressOf('http://localhost:5173')).toBe('http://localhost:5173')
    expect(webAddressOf('www.example.com/x')).toBe('https://www.example.com/x')
    for (const other of ['README.md', 'src/app.py', 'example.com', 'obsidian://open', 'javascript:alert(1)', 'file:///etc/hosts', 'see https://a.b', '']) expect(webAddressOf(other), other).toBeNull()
})
