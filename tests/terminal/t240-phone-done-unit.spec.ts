import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { AT_DESK_IDLE_SECONDS, isAtDesk } from '../../src/main/atDesk'
import { SessionScreenStatusPoller } from '../../src/main/SessionScreenStatus'
import { StatusPollerReasons } from '../../src/main/statusPollerReasons'
import { UnseenDone } from '../../src/main/UnseenDone'
import { PhonePush } from '../../src/main/phone/PhonePush'
import { phoneSessionState } from '../../src/main/phone/phoneSessionState'
import { dropletFor, nextSeen } from '../../src/renderer/src/phone/droplets'
import type { PhoneSession } from '../../src/shared/phone'
import type { SessionScreenStatus } from '../../src/shared/types'
import { REPO_ROOT } from './helpers'

/**
 * T240 — the phone's list gets the Mac's "Finished — not viewed yet", and one at-desk rule (agent visualisation r3,
 * without Electron).
 *
 * - main/atDesk.ts: the 120 s boundary, and the two callers (the sidebar's "seen" and the phone's macInUse) both use it
 *   — the system idle clock is read nowhere else in src/main.
 * - One poller for the sidebar and the phone, running while either wants it (statusPollerReasons.ts): a turn that ends while
 *   the Mac is not looking is `done` in the list; looking at it on the Mac clears it; the phone opening it does not (it never
 *   reaches "seen"); the sidebar's setting going off leaves the phone's dots, and the other way round.
 * - Alerts read `done` as `idle`: working → done is the turn-end push and droplet exactly once; done → idle is none.
 *
 * Fails on the code before this change: there is no atDesk.ts / phoneSessionState.ts, and PhonePush would treat
 * working → done as no finished turn (no alert).
 */

function fakeMirror() {
    const screens = new Map<string, { busy: boolean; question: string | null; outputAt: number }>()
    return {
        screens,
        ids: () => [...screens.keys()],
        hasExited: () => false,
        lastOutputAt: (id: string) => screens.get(id)?.outputAt ?? 0,
        screenStatus: (id: string) => {
            const s = screens.get(id)!
            return { busy: s.busy, question: s.question }
        }
    }
}

/** The poller main runs, and why it runs (index.ts applySessionStatusReasons). */
function setup() {
    const mirror = fakeMirror()
    let now = 10_000
    let focused = true
    let atDesk = true
    const seen = () => focused && atDesk
    const unseen = new UnseenDone(seen)
    const phoneSent: SessionScreenStatus[] = []
    const reasons = new StatusPollerReasons()
    let phoneOn = false
    const poller = new SessionScreenStatusPoller({
        mirror,
        hookStatus: () => null,
        unseenDone: unseen,
        publish: (message) => { if (phoneOn) phoneSent.push(...message.changes) },
        now: () => now
    })
    const apply = () => { if (reasons.running) poller.start(); else poller.stop() }
    const mac = { start: () => { reasons.setSidebar(true); apply() }, stop: () => { reasons.setSidebar(false); apply() } }
    const phone = { start: () => { phoneOn = true; reasons.setPhone(true); apply() }, stop: () => { phoneOn = false; reasons.setPhone(false); apply() } }
    /** What the main window shows. */
    const onScreen = (ids: string[]) => {
        unseen.setOnScreen(ids)
    }
    /** One second later: the screen printed (read again), then the poller ticks, if it runs. */
    const step = (id?: string, busy?: boolean) => {
        now += 1000
        if (id !== undefined && busy !== undefined) mirror.screens.set(id, { busy, question: null, outputAt: now - 1 })
        if (poller.running) poller.tick()
    }
    /** The phone list's state for one session (phoneSetup listSessions). */
    const listed = (id: string) => phoneSessionState(true, false, poller.snapshot().changes.find((c) => c.sessionId === id))
    const macState = (id: string) => poller.snapshot().changes.find((c) => c.sessionId === id)?.state ?? 'idle'
    return {
        mirror, mac, phone, phoneSent, onScreen, step, listed, macState,
        setFocused: (v: boolean) => { focused = v },
        setAtDesk: (v: boolean) => { atDesk = v },
        now: () => now
    }
}

test.describe('T240 at desk', () => {
    test('one limit, 120 s: 119 is at the desk, 120 is away', () => {
        expect(AT_DESK_IDLE_SECONDS).toBe(120)
        expect(isAtDesk(0)).toBe(true)
        expect(isAtDesk(119)).toBe(true)
        expect(isAtDesk(119.9)).toBe(true)
        expect(isAtDesk(120)).toBe(false)
        expect(isAtDesk(600)).toBe(false)
    })

    test('the sidebar\'s "seen" and the phone\'s macInUse both call atDesk; nothing else reads the idle clock', () => {
        const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
        const index = read('src/main/index.ts')
        const phone = read('src/main/phone/phoneSetup.ts')
        expect(index).toMatch(/import \{ personAtDesk \} from '\.\/atDesk'/)
        expect(phone).toMatch(/import \{ personAtDesk \} from '\.\.\/atDesk'/)
        // the "seen" judge and macInUse each ask it (their other conditions and test overrides stay their own)
        expect(index).toMatch(/__atDesk \?\? true\) : personAtDesk\(\)/)
        expect(phone).toMatch(/return front && personAtDesk\(\)/)
        expect(phone).toContain('__phoneMacInUse')
        // no second limit, no second reader
        const sources: string[] = []
        const walk = (dir: string) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name)
                if (entry.isDirectory()) walk(full)
                else if (entry.name.endsWith('.ts')) sources.push(full)
            }
        }
        walk(path.join(REPO_ROOT, 'src/main'))
        const readers = sources.filter((file) => fs.readFileSync(file, 'utf8').includes('getSystemIdleTime')).map((file) => path.relative(REPO_ROOT, file))
        expect(readers).toEqual(['src/main/atDesk.ts'])
        expect(index).not.toMatch(/IDLE_SECONDS = \d/)
        expect(phone).not.toMatch(/IDLE_SECONDS = \d/)
    })
})

test.describe('T240 phone list done', () => {
    test('a turn that ends off the Mac\'s screen is done in the phone list; looking at it on the Mac clears both', () => {
        const t = setup()
        t.mac.start()
        t.phone.start()
        t.onScreen(['home'])
        t.step('a', true)
        expect(t.listed('a')).toBe('working')
        t.step('a', false)
        expect(t.listed('a')).toBe('done')
        expect(t.macState('a')).toBe('done')
        // stays while nobody looks
        t.step()
        t.step()
        expect(t.listed('a')).toBe('done')
        // the Mac looks at it: both go
        t.onScreen(['a'])
        t.step()
        expect(t.listed('a')).toBe('idle')
        expect(t.macState('a')).toBe('idle')
        t.onScreen(['home'])
        t.step()
        expect(t.listed('a')).toBe('idle')
    })

    test('the phone opening the session is not "seen": the list keeps done', () => {
        const t = setup()
        t.phone.start()
        t.onScreen(['home'])
        t.step('a', true)
        t.step('a', false)
        expect(t.listed('a')).toBe('done')
        // a phone page opening the session changes nothing main's "seen" reads: no on-screen list, no focus
        t.step()
        t.step()
        expect(t.listed('a')).toBe('done')
        // the Mac's main window not focused, or away from the desk, with the session on its screen: still not seen
        t.setFocused(false)
        t.onScreen(['a'])
        t.step()
        expect(t.listed('a')).toBe('done')
        t.setFocused(true)
        t.setAtDesk(false)
        t.step()
        expect(t.listed('a')).toBe('done')
        t.setAtDesk(true)
        t.step()
        expect(t.listed('a')).toBe('idle')
    })

    test('the sidebar\'s setting going off leaves the phone\'s done', () => {
        const t = setup()
        t.mac.start()
        t.phone.start()
        t.onScreen(['home'])
        t.step('a', true)
        t.step('a', false)
        expect(t.macState('a')).toBe('done')
        t.mac.stop()
        expect(t.listed('a')).toBe('done')
        t.step()
        expect(t.listed('a')).toBe('done')
        // and the phone server going off leaves the sidebar's 
        t.mac.start()
        t.step('b', true)
        t.step('b', false)
        expect(t.macState('b')).toBe('done')
        t.phone.stop()
        t.step()
        expect(t.macState('b')).toBe('done')
    })

    test('sidebar setting off, the Mac watching when the turn ends: no green on the phone', () => {
        const t = setup()
        t.phone.start()
        t.onScreen(['a'])
        t.step('a', true)
        t.step('a', false)
        expect(t.listed('a')).toBe('idle')
        t.onScreen(['home'])
        t.step()
        expect(t.listed('a')).toBe('idle')
    })

    test('phoneSessionState: stopped and exited win; every dot state passes through', () => {
        expect(phoneSessionState(false, false, { state: 'done' })).toBe('stopped')
        expect(phoneSessionState(true, true, { state: 'done' })).toBe('exited')
        for (const state of ['working', 'waiting', 'error', 'done'] as const) expect(phoneSessionState(true, false, { state })).toBe(state)
        expect(phoneSessionState(true, false, { state: 'idle' })).toBe('idle')
        expect(phoneSessionState(true, false, undefined)).toBe('idle')
    })
})

test.describe('T240 alerts read done as idle', () => {
    test('push: working → done once; done → idle never', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t240-push-'))
        const log = path.join(dir, 'push.log')
        const before = { userData: process.env.CLIMANGER_TEST_USERDATA, log: process.env.CLIMANAGER_PHONE_PUSH_LOG }
        process.env.CLIMANGER_TEST_USERDATA = dir
        process.env.CLIMANAGER_PHONE_PUSH_LOG = log
        try {
            const t = setup()
            const push = new PhonePush({
                keysFile: path.join(dir, 'vapid.json'),
                subscriptionsFile: path.join(dir, 'push.json'),
                macInUse: () => false,
                session: (id) => ({ name: `Agent ${id}`, agent: true }),
                now: t.now
            })
            expect(push.subscribe({ endpoint: 'https://push.example/t240', keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' } }, 'tailscale:o')).toBe(true)
            const sent = (): Array<{ payload: { title: string } }> =>
                fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
            const settle = () => new Promise((resolve) => setTimeout(resolve, 30))
            // the phone poller's changes go to the push (PhoneServer.statusChanged)
            const feed = () => {
                push.onStatus(t.phoneSent.splice(0))
            }
            t.phone.start()
            t.onScreen(['home'])
            t.step('a', true)
            feed()
            // a long turn (past the 5 s minimum)
            for (let i = 0; i < 40; i++) t.step()
            feed()
            t.step('a', false)
            expect(t.listed('a')).toBe('done')
            feed()
            await settle()
            expect(sent().map((l) => l.payload.title)).toEqual(['Agent a finished'])
            // past the one-a-minute gap so a second alert could not hide in it, then the Mac looks: done → idle
            for (let i = 0; i < 70; i++) t.step()
            t.onScreen(['a'])
            t.step()
            expect(t.listed('a')).toBe('idle')
            feed()
            await settle()
            expect(sent()).toHaveLength(1)
            // another long turn after that: exactly one more
            t.onScreen(['home'])
            t.step('a', true)
            feed()
            for (let i = 0; i < 40; i++) t.step()
            t.step('a', false)
            feed()
            await settle()
            expect(sent().map((l) => l.payload.title)).toEqual(['Agent a finished', 'Agent a finished'])
        } finally {
            if (before.userData === undefined) delete process.env.CLIMANGER_TEST_USERDATA
            else process.env.CLIMANGER_TEST_USERDATA = before.userData
            if (before.log === undefined) delete process.env.CLIMANAGER_PHONE_PUSH_LOG
            else process.env.CLIMANAGER_PHONE_PUSH_LOG = before.log
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })

    test('droplet: a long turn that ends as done is one "finished"; done → idle is none', () => {
        const row = (state: PhoneSession['state']): PhoneSession => ({ id: 's1', name: 'Agent', workspaceId: 'w', workspaceName: 'W', agent: 'claude', state })
        const working = nextSeen(new Map(), [row('working')], 100_000)
        expect(dropletFor(working, [row('done')], null, 200_000)).toEqual({ sessionId: 's1', name: 'Agent', kind: 'finished' })
        // the page's memory moves on to done; the Mac looks → idle: nothing new
        const done = nextSeen(working, [row('done')], 200_000)
        expect(dropletFor(done, [row('idle')], null, 300_000)).toBeNull()
        // a short turn is not news, done or not
        expect(dropletFor(working, [row('done')], null, 130_000)).toBeNull()
        // the open session is in front of the user already
        expect(dropletFor(working, [row('done')], 's1', 200_000)).toBeNull()
    })
})
