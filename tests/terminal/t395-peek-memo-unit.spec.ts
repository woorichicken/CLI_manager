import { test, expect } from '@playwright/test'
import { clearMemoHost, memoDrawnAt, memoHostOf, setMemoHost } from '../../src/renderer/src/components/memoHosts'

/**
 * T395 — fb-1206 d8a0006b · 770ed2c3: the Board's and the Map's session panel holds that session's memo.
 *
 *  - a panel place ('peek') is drawn whether or not the session is on screen — the page covers the session area,
 *    the session under it included; 'main' and 'thread' keep their rules (T296);
 *  - places stack: a panel opened over a thread card and closed again gives the memo back to the card, not to the
 *    session's own area; an older place leaving keeps the newer one (T299); a panel wins over a chat or a card that
 *    registers after it (#332 review).
 *
 * Fails on the code before this change: there is no 'peek' place and one place replaces the other.
 */

const element = (id: string): HTMLElement => ({ id }) as unknown as HTMLElement

test.describe('T395 session panel memo place', () => {
    test('where each place draws the memo', () => {
        expect(memoDrawnAt('peek', true)).toBe(true)
        expect(memoDrawnAt('peek', false)).toBe(true)
        expect(memoDrawnAt('main', true)).toBe(true)
        expect(memoDrawnAt('main', false)).toBe(false)
        expect(memoDrawnAt('thread', true)).toBe(false)
        expect(memoDrawnAt('thread', false)).toBe(true)
    })

    test('a panel over a thread card gives the memo back to the card when it closes', () => {
        const card = element('card')
        const panel = element('panel')
        setMemoHost('t395-a', 'thread', card)
        setMemoHost('t395-a', 'peek', panel)
        expect(memoHostOf('t395-a')).toEqual({ kind: 'peek', element: panel })
        clearMemoHost('t395-a', panel)
        expect(memoHostOf('t395-a')).toEqual({ kind: 'thread', element: card })
        clearMemoHost('t395-a', card)
        expect(memoHostOf('t395-a')).toBeUndefined()
    })

    test('the card leaving first keeps the panel; one element is one place', () => {
        const card = element('card')
        const panel = element('panel')
        setMemoHost('t395-b', 'thread', card)
        setMemoHost('t395-b', 'peek', panel)
        clearMemoHost('t395-b', card)
        expect(memoHostOf('t395-b')).toEqual({ kind: 'peek', element: panel })
        // the same element again (a re-render) stays one entry: clearing it once empties the stack
        setMemoHost('t395-b', 'peek', panel)
        clearMemoHost('t395-b', panel)
        expect(memoHostOf('t395-b')).toBeUndefined()
        // an element that is not a place of this session changes nothing
        setMemoHost('t395-c', 'peek', panel)
        clearMemoHost('t395-c', card)
        expect(memoHostOf('t395-c')).toEqual({ kind: 'peek', element: panel })
        clearMemoHost('t395-c', panel)
    })

    test('a chat or a card registered after the panel does not take the memo from it (#332 review)', () => {
        const panel = element('panel')
        const chat = element('chat')
        const card = element('card')
        setMemoHost('t395-f', 'peek', panel)
        setMemoHost('t395-f', 'main', chat)
        expect(memoHostOf('t395-f')).toEqual({ kind: 'peek', element: panel })
        setMemoHost('t395-f', 'thread', card)
        expect(memoHostOf('t395-f')).toEqual({ kind: 'peek', element: panel })
        // the panel leaving: the newest of the rest
        clearMemoHost('t395-f', panel)
        expect(memoHostOf('t395-f')).toEqual({ kind: 'thread', element: card })
        clearMemoHost('t395-f', card)
        expect(memoHostOf('t395-f')).toEqual({ kind: 'main', element: chat })
        clearMemoHost('t395-f', chat)
        expect(memoHostOf('t395-f')).toBeUndefined()
    })

    test('a panel moving to another session leaves the first with no place', () => {
        const panel = element('panel')
        setMemoHost('t395-d', 'peek', panel)
        clearMemoHost('t395-d', panel)
        setMemoHost('t395-e', 'peek', panel)
        expect(memoHostOf('t395-d')).toBeUndefined()
        expect(memoHostOf('t395-e')?.element).toBe(panel)
        clearMemoHost('t395-e', panel)
    })
})
