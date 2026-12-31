import { test, expect } from '@playwright/test'
import { relatedForAgent } from '../../src/renderer/src/utils/relatedForAgent'
import type { RelatedEntry, SessionTree } from '../../src/renderer/src/utils/relatedSessions'
import { peekWords, sendToAgentText, sessionInfoLines } from '../../src/renderer/src/utils/sendToAgent'
import type { SessionPeek, TerminalSession } from '../../src/shared/types'

/** T955 — what «Send to agent…» puts in the message (6b9dff6e), without Electron. */

const WORKSPACE = { name: '쇼핑몰', path: '/work/shop' }
const session = (extra: Partial<TerminalSession> = {}): TerminalSession => ({ id: 'abcd1234-0000-4000-8000-000000000001', name: '결제  화면\n빌드', cwd: '', type: 'regular', ...extra }) as TerminalSession
const peek = (extra: Partial<SessionPeek>): SessionPeek => ({ sessionId: 'x', state: 'idle', awaitingInput: false, lastLine: '', lastLineIsRecap: false, ...extra })

test.describe('T955 the words of Send to agent', () => {
    test('this Mac\'s session: its link on one line, its folder (its own before the workspace\'s), its state', () => {
        expect(sessionInfoLines(session(), WORKSPACE, peek({ state: 'busy' }))).toEqual([
            'Session: 결제 화면 빌드 (climanager://session/abcd1234)', 'Folder: /work/shop', 'Now: working'
        ])
        expect(sessionInfoLines(session({ cwd: '/work/shop/api' }), WORKSPACE, peek({ state: 'busy', awaitingInput: true })).slice(1)).toEqual(['Folder: /work/shop/api', 'Now: waiting for an answer'])
        expect(sessionInfoLines(session(), WORKSPACE, undefined)).toHaveLength(2)
    })

    test('T2132 a session whose subagents still run is said to work wherever the Related list draws it so; a question goes first', () => {
        const related = (peeked: SessionPeek): string => {
            const child = { session: session({ name: '결제' }), workspace: WORKSPACE, kind: 'opened' } as unknown as RelatedEntry
            return relatedForAgent({ id: 'lead', name: 'lead' }, { ancestors: [], descendants: [child], siblings: [], other: [] } as unknown as SessionTree, new Map([[session().id, peeked]]))
                .split('\n').find((line) => line.startsWith('- '))!.split(' · ').at(-1)!
        }
        for (const [extra, word, said] of [
            [{ agentsRun: true }, 'working', 'working'],
            [{ agentsRun: true, awaitingInput: true }, 'waiting for you', 'waiting for an answer'],
            [{ agentsRun: true, state: 'exited' }, 'exited', 'exited'],
            [{}, 'idle', 'idle']
        ] as Array<[Partial<SessionPeek>, string, string]>) {
            expect(peekWords(peek(extra))).toBe(word)
            expect(related(peek(extra))).toBe(word)
            expect(sessionInfoLines(session(), WORKSPACE, peek(extra)).at(-1)).toBe(`Now: ${said}`)
        }
    })

    test('a session on another Mac: its folder there, never this Mac\'s workspace folder', () => {
        const on = (remote: object): string[] => sessionInfoLines(session({ remote } as Partial<TerminalSession>), WORKSPACE, undefined).slice(1)
        expect(on({ host: 'june@mini', cwd: '~/shop' })).toEqual(['Folder: ~/shop on mini'])
        expect(on({ host: 'mini', via: 'daemon', hostOwned: true })).toEqual(['Runs on: mini'])
    })

    test('the words come first, so a skill at the start still runs; no words sends the session alone', () => {
        expect(sendToAgentText('  /review this \n', ['Session: a', 'Now: idle'], 'claude')).toBe('/review this\nSession: a · Now: idle')
        expect(sendToAgentText(' \n', ['Session: a'], null)).toBe('Session: a')
    })
})

test('T2006 a slash command and session details fit a Claude command paste', () => {
    const info = ['Session: example (climanager://session/abcd1234)', 'Folder: /project', 'Now: idle']
    expect(sendToAgentText('/review this', info, 'claude')).toBe('/review this\n' + info.join(' · '))
    expect(sendToAgentText('/검토', info, 'claude').split('\n')).toHaveLength(2)
    expect(sendToAgentText('/review\na', info, 'claude').split('\n')).toHaveLength(3)
    for (const words of ['review this', '/review\na\nb', '/review\ncode:\n~~~\n~~~', '/goal ' + 'x'.repeat(790), '/tmp is full ' + 'x'.repeat(900)]) {
        expect(sendToAgentText(words, info, 'claude')).toBe(words + '\n\n' + info.join('\n'))
    }
    const long = [...info, 'x'.repeat(900)]
    expect(sendToAgentText('/review', long, 'claude')).toBe('/review\n\n' + long.join('\n'))
    expect(sendToAgentText('/review', info, 'codex')).toBe('/review\n\n' + info.join('\n'))
    expect(sendToAgentText('/tmp is full', info, 'claude')).toContain('climanager://session/abcd1234')
})
