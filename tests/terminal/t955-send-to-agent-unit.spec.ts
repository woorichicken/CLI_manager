import { test, expect } from '@playwright/test'
import { sendToAgentText, sessionInfoLines } from '../../src/renderer/src/utils/sendToAgent'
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

    test('a session on another Mac: its folder there, never this Mac\'s workspace folder', () => {
        const on = (remote: object): string[] => sessionInfoLines(session({ remote } as Partial<TerminalSession>), WORKSPACE, undefined).slice(1)
        expect(on({ host: 'june@mini', cwd: '~/shop' })).toEqual(['Folder: ~/shop on mini'])
        expect(on({ host: 'mini', via: 'daemon', hostOwned: true })).toEqual(['Runs on: mini'])
    })

    test('the words come first, so a skill at the start still runs; no words sends the session alone', () => {
        expect(sendToAgentText('  /review this \n', ['Session: a', 'Now: idle'])).toBe('/review this\n\nSession: a\nNow: idle')
        expect(sendToAgentText(' \n', ['Session: a'])).toBe('Session: a')
    })
})
