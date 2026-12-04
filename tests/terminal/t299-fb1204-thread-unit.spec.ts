import { test, expect } from '@playwright/test'
import type { ChatCommand } from '../../src/shared/conversation'
import { activeTrigger, rankCommands } from '../../src/renderer/src/components/ChatView/chatLib'
import { clearMemoHost, memoHostOf, setMemoHost } from '../../src/renderer/src/components/memoHosts'
import { insertMemoCommand } from '../../src/renderer/src/components/MemoCommandMenu'
import { stepInOrder } from '../../src/renderer/src/utils/allSessionsNav'

/**
 * T299 — fb-1204 thread batch, the pure parts (no Electron).
 *
 *  - 7d23416f memo places (memoHosts): a place is set per session; an older place leaving does not drop a newer one
 *    (two chats showing the same thread); clearing an unknown place changes nothing.
 *  - 577a424b memo `/`: the pick writes `/name ` in place of what was typed and keeps what follows; mid-line only
 *    skills are offered; Codex' `$` skills.
 *  - 2a9e1ae0: stepping a Threads order wraps both ways, and a session not in it starts from the top (down) or the
 *    bottom (up).
 */

const command = (name: string, source: ChatCommand['source'], extra: Partial<ChatCommand> = {}): ChatCommand => ({ name, description: '', source, ...extra })
const COMMANDS = [command('clear', 'builtin'), command('model', 'builtin'), command('progress-report', 'skill'), command('climanager-session', 'skill'), command('review', 'command')]

test.describe('T299 fb-1204 thread batch', () => {
    test('memo places: the newer place survives an older one leaving', () => {
        // no DOM here: an element is only compared by identity
        const first = { id: 'card-1' } as unknown as HTMLElement
        const second = { id: 'card-2' } as unknown as HTMLElement
        expect(memoHostOf('s-1')).toBeUndefined()
        setMemoHost('s-1', 'thread', first)
        expect(memoHostOf('s-1')).toEqual({ kind: 'thread', element: first })
        // another chat shows the same thread: its card takes over, and the first card leaving keeps it
        setMemoHost('s-1', 'thread', second)
        clearMemoHost('s-1', first)
        expect(memoHostOf('s-1')).toEqual({ kind: 'thread', element: second })
        clearMemoHost('s-1', second)
        expect(memoHostOf('s-1')).toBeUndefined()
        // a parent's own chat: 'main'; clearing a session never set changes nothing
        setMemoHost('s-2', 'main', first)
        clearMemoHost('nobody', first)
        expect(memoHostOf('s-2')?.kind).toBe('main')
        clearMemoHost('s-2', first)
        expect(memoHostOf('s-2')).toBeUndefined()
    })

    test('memo `/`: the pick replaces what was typed and keeps the rest', () => {
        const text = 'notes /prog and more'
        const caret = 'notes /prog'.length
        const trigger = activeTrigger(text, caret, false)
        expect(trigger?.kind).toBe('slash')
        if (trigger?.kind !== 'slash') return
        expect(trigger.inline).toBe(true)
        const picked = insertMemoCommand(text, trigger, caret, command('progress-report', 'skill'))
        expect(picked).toEqual({ text: 'notes /progress-report  and more', caret: 'notes /progress-report '.length })

        const start = activeTrigger('/re', 3, false)
        if (start?.kind !== 'slash') throw new Error('no trigger at the start of the memo')
        expect(insertMemoCommand('/re', start, 3, command('review', 'command'))).toEqual({ text: '/review ', caret: 8 })
        // a later line starts a command too
        const second = activeTrigger('line one\n/cl', 12, false)
        expect(second && second.kind === 'slash' && !second.inline).toBe(true)
        // a path is not a command
        expect(activeTrigger('see src/a', 9, false)).toBeNull()
    })

    test('memo `/`: mid-line only skills and commands, at the start everything', () => {
        const inline = activeTrigger('x /', 3, false)
        const start = activeTrigger('/', 1, false)
        if (inline?.kind !== 'slash' || start?.kind !== 'slash') throw new Error('no trigger')
        expect(rankCommands(COMMANDS, inline, {}).map((c) => c.name).sort()).toEqual(['climanager-session', 'progress-report', 'review'])
        expect(rankCommands(COMMANDS, start, {}).map((c) => c.name).sort()).toEqual(['clear', 'climanager-session', 'model', 'progress-report', 'review'])
        // Codex: `$` skills, typed mid-line too
        const codex = [command('eli5', 'skill', { trigger: '$' }), command('model', 'builtin')]
        const dollar = activeTrigger('do $el', 6, true)
        if (dollar?.kind !== 'slash') throw new Error('no $ trigger')
        const ranked = rankCommands(codex, dollar, {})
        expect(ranked.map((c) => c.name)).toEqual(['eli5'])
        expect(insertMemoCommand('do $el', dollar, 6, ranked[0]).text).toBe('do $eli5 ')
    })

    test('Threads order: steps wrap, and a session outside the list starts at an end', () => {
        const order = ['t-3', 't-1', 't-2']
        expect(stepInOrder(order, 't-3', 1)).toBe('t-1')
        expect(stepInOrder(order, 't-2', 1)).toBe('t-3')
        expect(stepInOrder(order, 't-3', -1)).toBe('t-2')
        expect(stepInOrder(order, 'parent', 1)).toBe('t-3')
        expect(stepInOrder(order, 'parent', -1)).toBe('t-2')
        expect(stepInOrder([], 'x', 1)).toBeNull()
    })
})
