import { test, expect } from '@playwright/test'
import { SessionRelations, SESSION_RELATIONS_KEY, RelationStore } from '../../src/main/SessionRelations'
import { lastMeaningfulLine, recapOf, screenSummary } from '../../src/main/screenLines'
import {
    addableSessions,
    isTalkSession,
    threadOriginsOf,
    unlistedSessionIds
} from '../../src/renderer/src/utils/relatedSessions'
import type { SessionRelation, TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T34 — Related sessions, pure logic (no Electron).
 *
 * The store is a plain object standing in for electron-store; "restart" is a
 * new SessionRelations over the same object, which is what the app does when
 * it starts and reads config.json again.
 */

class MemoryStore implements RelationStore {
    readonly data: Record<string, unknown> = {}
    get(key: string): unknown {
        return this.data[key]
    }
    set(key: string, value: unknown): void {
        // A deep copy, as a JSON file would hold it.
        this.data[key] = JSON.parse(JSON.stringify(value))
    }
}

function session(id: string, name = id, memo?: string): TerminalSession {
    return { id, name, cwd: '/tmp', type: 'regular', ...(memo ? { memo } : {}) }
}

function workspace(id: string, sessions: TerminalSession[]): Workspace {
    return { id, name: id, path: '/tmp', sessions, createdAt: 0 } as Workspace
}

test.describe('SessionRelations (main)', () => {
    test('records an open, and keeps it across a restart', () => {
        const store = new MemoryStore()
        const announced: SessionRelation[][] = []
        const relations = new SessionRelations(store, visible => announced.push(visible))

        relations.recordOpened('lead', 'worker', 100)
        expect(relations.list()).toEqual([{ from: 'lead', to: 'worker', kind: 'opened', at: 100 }])
        expect(announced).toHaveLength(1)

        const afterRestart = new SessionRelations(store)
        expect(afterRestart.list()).toEqual([{ from: 'lead', to: 'worker', kind: 'opened', at: 100 }])
        expect(store.data[SESSION_RELATIONS_KEY]).toHaveLength(1)
    })

    test('fork anchors survive a restart; older relations need no anchor', () => {
        const store = new MemoryStore()
        const relations = new SessionRelations(store)
        const anchor = { turnTs: '2026-11-14T10:00:05.000Z', turnIndex: 3 }
        relations.recordOpened('parent', 'thread', 100, anchor)
        relations.recordOpened('parent', 'thread-without-index', 110, { turnTs: anchor.turnTs })
        // Existing saved values keep their original shape and direction.
        relations.recordOpened('lead', 'worker', 120)

        expect(new SessionRelations(store).list()).toEqual([
            { from: 'parent', to: 'thread', kind: 'opened', at: 100, anchor },
            { from: 'parent', to: 'thread-without-index', kind: 'opened', at: 110, anchor: { turnTs: anchor.turnTs } },
            { from: 'lead', to: 'worker', kind: 'opened', at: 120 }
        ])
    })

    test('removing a fork drops its anchor and keeps the dismissal marker after restart', () => {
        const store = new MemoryStore()
        const relations = new SessionRelations(store)
        relations.recordOpened('parent', 'thread', 100, { turnTs: '2026-11-14T10:00:05.000Z', turnIndex: 1 })
        expect(relations.remove('thread', 'parent')).toBe(true)
        expect(new SessionRelations(store).list()).toEqual([])
        expect(store.data[SESSION_RELATIONS_KEY]).toEqual([{ from: 'parent', to: 'thread', kind: 'opened', at: 100, dismissed: true }])
        expect(relations.addFromApi('parent', 'thread', 200)).toBe('removed_by_user')
        expect(relations.list()).toEqual([])
        relations.add('parent', 'thread', 300)
        expect(relations.list()).toEqual([{ from: 'parent', to: 'thread', kind: 'manual', at: 300 }])
    })

    for (const closed of ['parent', 'thread']) {
        test(`closing the ${closed} drops its fork anchor from storage`, () => {
            const store = new MemoryStore()
            const relations = new SessionRelations(store)
            relations.recordOpened('parent', 'thread', 100, { turnTs: '2026-11-14T10:00:05.000Z', turnIndex: 1 })
            relations.forget(closed)
            expect(new SessionRelations(store).list()).toEqual([])
            expect(store.data[SESSION_RELATIONS_KEY]).toEqual([])
        })
    }

    test('the relation API adds a pair parent-first as manual, and leaves a shown pair alone (decision 0020)', () => {
        const relations = new SessionRelations(new MemoryStore())
        expect(relations.addFromApi('lead', 'talk', 100)).toBe('added')
        expect(relations.addFromApi('lead', 'talk', 200)).toBe('exists')
        expect(relations.addFromApi('talk', 'lead', 300)).toBe('exists')
        expect(relations.list()).toEqual([{ from: 'lead', to: 'talk', kind: 'manual', at: 100, source: 'api' }])

        // An open already recorded is not turned into a manual pair.
        relations.recordOpened('lead', 'worker', 400)
        expect(relations.addFromApi('lead', 'worker', 500)).toBe('exists')
        expect(relations.list().find(r => r.to === 'worker')?.kind).toBe('opened')
    })

    test('removing by hand hides it and keeps the relation API from putting it back', () => {
        const store = new MemoryStore()
        const relations = new SessionRelations(store)
        relations.addFromApi('lead', 'talk', 100)

        expect(relations.remove('talk', 'lead')).toBe(true)
        expect(relations.list()).toEqual([])
        expect(relations.addFromApi('lead', 'talk', 200)).toBe('removed_by_user')
        expect(relations.deleteFromApi('lead', 'talk')).toBe('none') // the person's marker stays
        expect(new SessionRelations(store).list()).toEqual([])
        expect(store.data[SESSION_RELATIONS_KEY]).toHaveLength(1)
        expect(relations.remove('talk', 'lead')).toBe(false)

        // Adding it by hand brings it back as a manual relation.
        expect(relations.add('talk', 'lead', 300)).toBe(true)
        expect(relations.list()).toEqual([{ from: 'talk', to: 'lead', kind: 'manual', at: 300 }])
    })

    test('the relation API takes apart only what the API made, without a marker (decisions 0020, 0007)', () => {
        const store = new MemoryStore()
        const relations = new SessionRelations(store)
        relations.recordOpened('lead', 'worker', 100)
        expect(relations.deleteFromApi('worker', 'lead')).toBe('removed')
        expect(store.data[SESSION_RELATIONS_KEY]).toEqual([])
        expect(relations.deleteFromApi('worker', 'lead')).toBe('none')
        expect(relations.addFromApi('lead', 'worker', 200)).toBe('added')
        expect(relations.list()).toEqual([{ from: 'lead', to: 'worker', kind: 'manual', at: 200, source: 'api' }])
        expect(relations.deleteFromApi('lead', 'worker')).toBe('removed')

        // an old pair made by typing (before 0020) is the API's too
        store.data[SESSION_RELATIONS_KEY] = [{ from: 'chief', to: 'lead', kind: 'connected', at: 50 }]
        expect(relations.deleteFromApi('lead', 'chief')).toBe('removed')

        // the person's hand and a reply thread are theirs
        relations.add('site', 'lead', 300)
        relations.recordOpened('parent', 'thread', 400, { turnTs: '2026-12-04T10:00:00.000Z', turnIndex: 3 })
        expect(relations.deleteFromApi('lead', 'site')).toBe('added_by_user')
        expect(relations.deleteFromApi('thread', 'parent')).toBe('reply_thread')
        expect(relations.list()).toHaveLength(2)
    })

    test('adding by hand leaves a pair that is already shown alone', () => {
        const relations = new SessionRelations(new MemoryStore())
        relations.recordOpened('lead', 'worker', 100)
        expect(relations.add('worker', 'lead', 200)).toBe(false)
        expect(relations.add('lead', 'lead', 200)).toBe(false)
        expect(relations.list()).toEqual([{ from: 'lead', to: 'worker', kind: 'opened', at: 100 }])
    })

    test('a closed session takes every relation it was in with it, removed ones too', () => {
        const store = new MemoryStore()
        const relations = new SessionRelations(store)
        relations.recordOpened('lead', 'worker', 100)
        relations.addFromApi('other', 'worker', 110)
        relations.add('site', 'worker', 120)
        relations.remove('site', 'worker')
        relations.recordOpened('lead', 'second', 130)

        relations.forget('worker')
        expect(relations.list()).toEqual([{ from: 'lead', to: 'second', kind: 'opened', at: 130 }])
        expect(store.data[SESSION_RELATIONS_KEY]).toHaveLength(1)
    })

    test('startup drops relations to sessions that no longer exist', () => {
        const relations = new SessionRelations(new MemoryStore())
        relations.recordOpened('lead', 'worker', 100)
        relations.recordOpened('lead', 'gone', 110)
        relations.prune(new Set(['lead', 'worker']))
        expect(relations.list().map(r => r.to)).toEqual(['worker'])
    })

    test('a store holding something other than a list reads as empty', () => {
        const store = new MemoryStore()
        store.data[SESSION_RELATIONS_KEY] = { not: 'a list' }
        expect(new SessionRelations(store).list()).toEqual([])
    })
})

test.describe('SessionRelations.inherit (main)', () => {
    test('copies every shown pair of the closing session to the heir, keeping kind, direction and time', () => {
        const store = new MemoryStore()
        const relations = new SessionRelations(store)
        relations.recordOpened('up', 'old', 10)
        relations.recordOpened('old', 'down', 20)
        relations.add('old', 'side', 30)
        expect(relations.inherit('old', 'heir')).toBe(3)
        const pairs = relations.list().filter(r => r.from === 'heir' || r.to === 'heir')
        expect(pairs.map(r => `${r.from}>${r.to}:${r.kind}@${r.at}`).sort()).toEqual(
            ['heir>down:opened@20', 'heir>side:manual@30', 'up>heir:opened@10'].sort()
        )
    })

    test('a closing thread hands its place on, not its being a thread; a closing parent keeps its threads', () => {
        const workspaces: Workspace[] = [{ id: 'w', name: 'w', path: '/', createdAt: 0, sessions: ['lead', 'heir', 'thread', 'lead2'].map((id) => session(id)) }]
        const anchor = { turnTs: '2026-12-01T00:00:00.000Z' }
        const relations = new SessionRelations(new MemoryStore())
        relations.recordOpened('lead', 'old', 10, anchor)
        relations.recordOpened('lead2', 'thread', 20, anchor)

        expect(relations.inherit('old', 'heir')).toBe(1)
        expect(relations.list().find((r) => r.to === 'heir')).toEqual({ from: 'lead', to: 'heir', kind: 'opened', at: 10, fromReplyThread: true })
        expect([...unlistedSessionIds(relations.list(), workspaces)].filter((id) => id !== 'old'), 'the heir stays in the lists').toEqual(['thread'])
        expect(threadOriginsOf(relations.list(), workspaces).has('heir'), 'its own conversation stays whole').toBe(false)

        expect(relations.inherit('lead2', 'lead')).toBe(1)
        relations.forget('lead2', { bridge: false })
        expect(threadOriginsOf(relations.list(), workspaces).get('thread')).toEqual({ parentId: 'lead', parentName: 'lead', forkedAt: 20 })
    })

    test('skips the pair with the heir, a partner the heir already has a record with (removed ones too), and hidden pairs', () => {
        const store = new MemoryStore()
        const changes: number[] = []
        const relations = new SessionRelations(store, visible => changes.push(visible.length))
        relations.recordOpened('old', 'heir', 1)
        relations.recordOpened('old', 'known', 2)
        relations.recordOpened('heir', 'known', 3)
        relations.recordOpened('old', 'gone', 4)
        relations.recordOpened('heir', 'gone', 5)
        relations.remove('heir', 'gone')
        relations.recordOpened('old', 'hidden', 6)
        relations.remove('old', 'hidden')
        relations.recordOpened('old', 'fresh', 7)
        const before = changes.length
        expect(relations.inherit('old', 'heir')).toBe(1)
        expect(changes.length).toBe(before + 1)
        expect(relations.list().some(r => r.from === 'heir' && r.to === 'fresh' && r.at === 7)).toBe(true)
        // Nothing left to copy: no write, no announcement.
        expect(relations.inherit('old', 'heir')).toBe(0)
        expect(relations.inherit('old', 'old')).toBe(0)
        expect(changes.length).toBe(before + 1)
    })
})

test.describe('related list helpers (renderer)', () => {
    const WORKSPACES = [
        workspace('w1', [session('lead'), session('worker'), session('talk', '대화: 설계 논의', 'ask about the API')]),
        workspace('w2', [session('site'), session('boss')])
    ]
    const RELATIONS: SessionRelation[] = [
        { from: 'lead', to: 'worker', kind: 'opened', at: 100 },
        { from: 'lead', to: 'talk', kind: 'connected', at: 300 },
        { from: 'boss', to: 'lead', kind: 'opened', at: 50 },
        { from: 'site', to: 'lead', kind: 'manual', at: 200 },
        { from: 'lead', to: 'closed-session', kind: 'opened', at: 400 },
        { from: 'lead', to: 'boss', kind: 'manual', at: 500, dismissed: true },
        { from: 'worker', to: 'talk', kind: 'opened', at: 600 }
    ]

    test('addable sessions leave out this one and the related ones, and filter by name', () => {
        const related = new Set(['worker', 'talk'])
        expect(addableSessions(WORKSPACES, 'lead', related, '').map(e => e.session.id)).toEqual(['site', 'boss'])
        expect(addableSessions(WORKSPACES, 'lead', related, 'W2').map(e => e.session.id)).toEqual(['site', 'boss'])
        expect(addableSessions(WORKSPACES, 'lead', new Set(), '설계').map(e => e.session.id)).toEqual(['talk'])
    })

    test('talk sessions are told by their role; an old «대화:» name only when there is no role (T289)', () => {
        expect(isTalkSession({ name: '설계 논의', role: 'talk' })).toBe(true)
        expect(isTalkSession({ name: '대화: 설계 논의' })).toBe(true)
        expect(isTalkSession({ name: '  대화:x' })).toBe(true)
        expect(isTalkSession({ name: '대화: 설계 논의', role: 'work' })).toBe(false)
        expect(isTalkSession({ name: 'worker 대화: no' })).toBe(false)
        expect(isTalkSession({ name: '대화 설계' })).toBe(false)
    })
})

test.describe('lastMeaningfulLine', () => {
    const RULE = '─'.repeat(40)

    test('reads above an agent input box, skipping its hints', () => {
        const rows = [
            '⏺ Wrote 3 files',
            '  ⎿  Ran 12 tests, all passed',
            '',
            RULE,
            '❯ next prompt here',
            RULE,
            '  ? for shortcuts'
        ]
        expect(lastMeaningfulLine(rows)).toBe('⎿ Ran 12 tests, all passed')
    })

    test('a shell screen gives its last non-blank row', () => {
        expect(lastMeaningfulLine(['$ npm test', 'PASS  src/a.test.ts', 'user@host repo %', '', ''])).toBe('user@host repo %')
    })

    test('blank and drawing-only screens give nothing', () => {
        expect(lastMeaningfulLine([])).toBe('')
        expect(lastMeaningfulLine(['', '   ', RULE, '╭────╮', '│    │', '╰────╯'])).toBe('')
    })

    test('a very long row is cut', () => {
        const line = lastMeaningfulLine(['x'.repeat(500)])
        expect(line.length).toBe(200)
        expect(line.endsWith('…')).toBe(true)
    })
})

// 9f4f923e: with an agent input box the dialog showed the recap's tail ("/config)") or a timer
// ("✻ Churned for 1m 13s"); now it shows the recap whole, or nothing.
test.describe('screenSummary', () => {
    const RULE = '─'.repeat(40)
    const BOX = [RULE, '❯ ', RULE, '  ? for shortcuts']
    const RECAP = [
        '✻ Brewed for 1m 24s · done 9:43 PM · 1 shell still running',
        '',
        '※ recap: 대화 세션 16개에서 정한 내용을 총괄 폴더로 정리하려고, 방법과 기준을 제안해 둔 상태입니다.',
        '  그 기준대로 정리 파일이 없는 7개부터 돌릴지 답만 주시면 바로 시작합니다. (disable recaps in /config)',
        ''
    ]
    const WHOLE = '대화 세션 16개에서 정한 내용을 총괄 폴더로 정리하려고, 방법과 기준을 제안해 둔 상태입니다. 그 기준대로 정리 파일이 없는 7개부터 돌릴지 답만 주시면 바로 시작합니다.'

    test('an agent screen gives its recap whole, without the hint', () => {
        expect(screenSummary([...RECAP, ...BOX])).toEqual({ text: WHOLE, isRecap: true })
        // The old reading took the row above the box: the recap's last fragment.
        expect(lastMeaningfulLine([...RECAP, ...BOX])).not.toBe(WHOLE)
    })

    test('an agent screen without a recap gives nothing', () => {
        expect(screenSummary(['⏺ Done.', '', '✻ Churned for 1m 13s · done 12:42 AM', '', ...BOX])).toEqual({ text: '', isRecap: false })
    })

    test('the last recap wins, and rows after it are not part of it', () => {
        const rows = ['※ recap: first turn.', '', '❯ go on', '⏺ ok', '', '※ recap: second turn,', '  still going.', '⏺ next', ...BOX]
        expect(recapOf(rows)).toBe('second turn, still going.')
    })

    test('a screen without an input box keeps the last row (a shell prompt with its path)', () => {
        expect(screenSummary(['$ ls', 'a b', 'user@host deep/path/repo %'])).toEqual({ text: 'user@host deep/path/repo %', isRecap: false })
    })

    test('a hint-only recap reads as nothing', () => {
        expect(recapOf(['※ recap: (disable recaps in /config)'])).toBe('')
    })
})
