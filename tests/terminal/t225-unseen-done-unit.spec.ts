import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PhonePush } from '../../src/main/phone/PhonePush'
import { dropletFor, nextSeen } from '../../src/renderer/src/phone/droplets'
import type { PhoneSession } from '../../src/shared/phone'
import { SessionScreenStatusPoller } from '../../src/main/SessionScreenStatus'
import { UnseenDone } from '../../src/main/UnseenDone'
import type { SessionScreenStatusMessage } from '../../src/shared/types'

/**
 * T225 — "Finished — not viewed yet" (agent visualisation ①, herdr Done), without Electron.
 *
 * A fake mirror (as T66's poller tests) and the real UnseenDone: a turn that ends (working → idle) while the
 * session is not on the focused main window shows as `done`; looking at it clears it; working again, a question
 * or an error take its place; a turn that ends while you watch never lights up.
 *
 * Fails on the code before this change (the old poller with UnseenDone.ts beside it): the poller ignores the
 * `unseenDone` dependency, so the ended turn shows as `idle` — never `done`.
 */

function fakeMirror() {
    const screens = new Map<string, { busy: boolean; question: string | null; outputAt: number; exited?: boolean }>()
    return {
        screens,
        ids: () => [...screens.keys()],
        hasExited: (id: string) => screens.get(id)?.exited ?? false,
        lastOutputAt: (id: string) => screens.get(id)?.outputAt ?? 0,
        screenStatus: (id: string) => {
            const s = screens.get(id)!
            return { busy: s.busy, question: s.question }
        }
    }
}

function setup(options: { errors?: Map<string, string> } = {}) {
    const mirror = fakeMirror()
    const sent: SessionScreenStatusMessage[] = []
    let now = 10_000
    let focused = true
    let silentNotice = false
    const unseen = new UnseenDone(() => focused)
    const p = new SessionScreenStatusPoller({
        mirror,
        hookStatus: () => null,
        lastTurnError: (id) => options.errors?.get(id) ?? null,
        unseenDone: unseen,
        lastTurnDone: () => silentNotice ? { at: new Date(now).toISOString(), noReply: true, client: 'notice' } : undefined,
        publish: (m) => sent.push(m),
        now: () => now
    })
    /** One tick a second later, after the screen printed (so it is read again). */
    const step = (id?: string, screen?: { busy: boolean; question?: string | null; silentNotice?: boolean }, ms = 1000) => {
        now += ms
        silentNotice = !!screen?.silentNotice
        if (id && screen) mirror.screens.set(id, { busy: screen.busy, question: screen.question ?? null, outputAt: now - 1 })
        return p.tick()
    }
    return { mirror, sent, p, unseen, step, setFocused: (value: boolean) => { focused = value }, now: () => now }
}

test.describe('T225 unseen done', () => {
    test('a turn that ends off screen is done; looking at it clears it', () => {
        const { p, unseen, step } = setup()
        unseen.setOnScreen(['home'])
        step('a', { busy: true })
        expect(step('a', { busy: false })).toEqual([{ sessionId: 'a', state: 'done', unseenSince: 12_000 }])
        // stays green, unchanged, while nobody looks — and nothing more is sent
        expect(step()).toEqual([])
        expect(p.snapshot().changes).toEqual([{ sessionId: 'a', state: 'done', unseenSince: 12_000 }])
        // the person opens it
        unseen.setOnScreen(['a'])
        expect(step()).toEqual([{ sessionId: 'a', state: 'idle' }])
        // moving away again does not bring the dot back: that turn was seen
        unseen.setOnScreen(['home'])
        expect(step()).toEqual([])
    })

    test('two silent notices restore the same unseen turn until it is viewed', () => {
        const { unseen, step, p } = setup()
        step('a', { busy: true })
        step('a', { busy: false })
        const restored = [{ sessionId: 'a', state: 'done', unseenSince: 12_000, noReply: true }]
        for (let i = 0; i < 2; i++) {
            step('a', { busy: true })
            step()
            expect(step('a', { busy: false, silentNotice: true })).toEqual(restored)
            expect(unseen.marked().get('a')).toBe(12_000)
            expect(step()).toEqual([])
            expect(p.snapshot().changes).toEqual(restored)
        }
        unseen.setOnScreen(['a'])
        expect(step()[0].state).toBe('idle')
        expect(unseen.marked().size).toBe(0)
    })

    test('looking during a silent notice clears the earlier mark, and later work gets its own mark', () => {
        const { unseen, step, now } = setup()
        step('a', { busy: true })
        step('a', { busy: false })
        step('a', { busy: true })
        unseen.setOnScreen(['a'])
        step()
        unseen.setOnScreen([])
        expect(step('a', { busy: false, silentNotice: true })).toEqual([{ sessionId: 'a', state: 'idle', noReply: true }])
        step('a', { busy: true })
        expect(step('a', { busy: false })).toEqual([{ sessionId: 'a', state: 'done', unseenSince: now() }])
    })

    test('a brief view between phone polls counts only when the Mac window is focused', () => {
        for (const focused of [true, false]) {
            const { unseen, step, setFocused } = setup()
            step('a', { busy: true })
            step('a', { busy: false })
            step('a', { busy: true })
            setFocused(focused)
            unseen.setOnScreen(['a'])
            unseen.setOnScreen([])
            const restored = step('a', { busy: false, silentNotice: true })
            expect(restored[0].state).toBe(focused ? 'idle' : 'done')
        }
    })

    test('restoring an old green dot does not trigger another push or droplet', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t225-'))
        try {
            const { step, now } = setup()
            let alerts = 0
            const push = new PhonePush({
                keysFile: path.join(dir, 'keys'), subscriptionsFile: path.join(dir, 'subscriptions'),
                session: () => ({ name: 'Agent', agent: true }), now, macInUse: () => { alerts++; return true }
            })
            const keys = { p256dh: Buffer.alloc(65).toString('base64url'), auth: Buffer.alloc(16).toString('base64url') }
            expect(push.subscribe({ endpoint: 'https://push.example/t225', keys }, 'device:test')).toBe(true)
            const row: PhoneSession = { id: 'a', name: 'Agent', workspaceId: 'w', workspaceName: 'W', agent: 'codex', state: 'working' }
            push.onStatus(step('a', { busy: true }))
            push.onStatus(step('a', { busy: false }, 90_000))
            expect(alerts).toBe(1)
            push.onStatus(step('a', { busy: true }))
            const working = nextSeen(new Map(), [row], now())
            const restored = step('a', { busy: false, silentNotice: true }, 90_000)
            push.onStatus(restored)
            expect(restored[0].state).toBe('done')
            expect(alerts).toBe(1)
            expect(dropletFor(working, [{ ...row, ...restored[0] }], null, now())).toBeNull()
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })

    test('a turn that ends while you watch never lights up', () => {
        const { unseen, step } = setup()
        unseen.setOnScreen(['a'])
        step('a', { busy: true })
        expect(step('a', { busy: false })).toEqual([{ sessionId: 'a', state: 'idle' }])
        unseen.setOnScreen(['home'])
        expect(step()).toEqual([])
    })

    test('a split pane counts as seen; a session on screen in an unfocused window does not, until you come back', () => {
        const { unseen, step, setFocused } = setup()
        unseen.setOnScreen(['a', 'b'])
        step('a', { busy: true })
        step('b', { busy: true })
        setFocused(false)
        expect(step('a', { busy: false })).toEqual([{ sessionId: 'a', state: 'done', unseenSince: 13_000 }])
        setFocused(true)
        expect(step('b', { busy: false })).toEqual([{ sessionId: 'a', state: 'idle' }, { sessionId: 'b', state: 'idle' }])
    })

    test('nudge judges at once while running, and does nothing while off (#235 review, r3-pr5)', () => {
        const { p, unseen, step, sent } = setup()
        unseen.setOnScreen(['home'])
        step('a', { busy: true })
        step('a', { busy: false })
        const off = sent.length
        p.nudge()
        expect(sent.length).toBe(off)
        p.start()
        try {
            unseen.setOnScreen(['a'])
            const before = sent.length
            p.nudge()
            expect(sent.slice(before)).toEqual([{ enabled: true, running: true, reset: false, changes: [{ sessionId: 'a', state: 'idle' }] }])
        } finally {
            p.stop()
        }
    })

    test('a question and an error win over done', () => {
        const errors = new Map<string, string>()
        const { unseen, step } = setup({ errors })
        unseen.setOnScreen(['home'])
        step('q', { busy: true })
        step('e', { busy: true })
        step('q', { busy: false })
        expect(step('q', { busy: false, question: 'Do you want to proceed?' })).toEqual([
            { sessionId: 'q', state: 'waiting', question: 'Do you want to proceed?' }
        ])
        // answered, back at the box: the question replaced the mark — no green from the turn before it
        expect(step('q', { busy: false })).toEqual([{ sessionId: 'q', state: 'idle' }])

        // the error read can come a tick after the turn ended (its foreground check is async): red replaces green
        expect(step('e', { busy: false })).toEqual([{ sessionId: 'e', state: 'done', unseenSince: 16_000 }])
        errors.set('e', 'API Error: Connection dropped (ECONNRESET).')
        expect(step()).toEqual([{ sessionId: 'e', state: 'error', error: 'API Error: Connection dropped (ECONNRESET).' }])
        // back at the shell, the red goes — and the green does not come back
        errors.delete('e')
        expect(step()).toEqual([{ sessionId: 'e', state: 'idle' }])
    })

    test('working → idle → working (a false idle under load) leaves no green dot', () => {
        const { unseen, step, p } = setup()
        unseen.setOnScreen(['home'])
        step('a', { busy: true })
        expect(step('a', { busy: false })).toEqual([{ sessionId: 'a', state: 'done', unseenSince: 12_000 }])
        expect(step('a', { busy: true })).toEqual([{ sessionId: 'a', state: 'working' }])
        expect(unseen.marked().size).toBe(0)
        // the real end: green again, from the new end
        expect(step('a', { busy: false })).toEqual([{ sessionId: 'a', state: 'done', unseenSince: 14_000 }])
        expect(p.snapshot().changes).toHaveLength(1)
    })

    test('exited and closed sessions drop their mark; stop forgets every mark', () => {
        const { mirror, unseen, step, p } = setup()
        unseen.setOnScreen([])
        step('x', { busy: true })
        step('y', { busy: true })
        step('z', { busy: true })
        mirror.screens.get('x')!.exited = true
        mirror.screens.set('z', { busy: false, question: null, outputAt: 1 })
        mirror.screens.delete('y')
        // x exited, y closed (no mirror): neither is a turn to read; z ended normally
        expect(step('z', { busy: false })).toEqual([
            { sessionId: 'x', state: 'idle' },
            { sessionId: 'z', state: 'done', unseenSince: 14_000 },
            { sessionId: 'y', state: 'idle' }
        ])
        expect([...unseen.marked().keys()]).toEqual(['z'])
        p.start()
        p.stop()
        expect(unseen.marked().size).toBe(0)
        expect(p.snapshot()).toEqual({ enabled: false, running: false, reset: true, changes: [] })
    })

    test('the first look at a session already idle is not an ended turn', () => {
        const { unseen, step } = setup()
        unseen.setOnScreen([])
        expect(step('a', { busy: false })).toEqual([])
        expect(step()).toEqual([])
    })
})
