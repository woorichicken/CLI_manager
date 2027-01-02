import { expect, test } from '@playwright/test'
import { endWarning } from '../../src/renderer/src/phone/PhoneEndSheet'
import { endSessionPrompt, terminateAllPrompt } from '../../src/renderer/src/utils/endSessionPrompt'
import type { RemoteConnectionState } from '../../src/shared/remoteSession'

/** T2243 — Ending a session whose host is not connected now: the question does not promise that what runs there is stopped. */

const plain = { name: 'Shell' }
const overSsh = { name: 'Agent', remote: { host: 'me@server', tmux: { socket: 'climanager' as const, name: 'clim-1' } } }
const inDaemon = { name: 'Build', remote: { host: 'studio', via: 'daemon' as const } }
const owned = { name: 'Review', remote: { host: 'studio', via: 'daemon' as const, hostOwned: true as const } }
const tmux = { name: 'Logs', remote: { host: 'server', tmux: { socket: 'default' as const, name: 'main' } } }
const away = <T extends object>(session: T): T & { hostAway: boolean } => ({ ...session, hostAway: true })
const near = <T extends object>(session: T): T & { hostAway: boolean } => ({ ...session, hostAway: false })
type Ending = typeof plain & { hostAway?: boolean }
const ask = (...sessions: Ending[]): ReturnType<typeof endSessionPrompt> => endSessionPrompt(sessions[0].name, sessions.slice(1).map((one) => one.name), true, 0, sessions)
const STOPS = 'Its running processes will be terminated.'

test('T2243 one session: it leaves the list and may keep running there, with the same buttons', () => {
    for (const [session, host] of [[overSsh, 'server'], [inDaemon, 'studio']] as const) {
        expect(ask(away(session))).toEqual({ ...ask(session), detail: `It leaves this list and may keep running on ${host}.` })
    }
})

test('T2243 with sessions under it: one sentence says what stops and what may keep running, and where', () => {
    const last = (...sessions: Ending[]): string[] => ask(...sessions)!.detail!.split('\n').slice(-2)
    expect(last(away(overSsh), plain)).toEqual(['End All stops whatever runs in it too.', '“Agent” may keep running on server.'])
    expect(last(plain, away(inDaemon))).toEqual(['End All takes it off the list too; it may keep running on studio.', STOPS])
    expect(last(away(overSsh), away(overSsh), away(inDaemon))).toEqual([
        'End All takes them off the list too; 1 of them may keep running on server, and 1 of them may keep running on studio.', '“Agent” may keep running on server.'])
    expect(last(plain, near(overSsh), away(overSsh), away(overSsh), tmux, plain), 'one session of that host is connected').toEqual([
        'End All stops whatever runs in them too, but 1 of them leaves the list and is not stopped, and 2 of them may keep running on server.', STOPS])
    expect(endSessionPrompt('Agent', ['Shell'], false, 0, [away(overSsh), plain])!.detail, 'nothing of it runs on this Mac').toContain('“Agent” may keep running on server.')
    expect(ask(away(overSsh), plain)!.buttons).toEqual(ask(overSsh, plain)!.buttons)
})

test('T2243 Terminate All of a workspace says so too', () => {
    const asks = 'Some terminals have running processes. Are you sure you want to terminate all?'
    expect(terminateAllPrompt([plain, near(overSsh), away(overSsh)], true)).toEqual({ title: 'Terminate All Terminals', message: `${asks} 1 of them may keep running on server.` })
    expect(terminateAllPrompt([away(overSsh), owned], true).message).toBe(`${asks} 1 of them may keep running on server. 1 of them leaves the list and is not stopped.`)
})

test('T2243 connected, on this Mac, or going on anyway: the words are as before', () => {
    for (const session of [overSsh, inDaemon, owned, tmux, plain]) {
        expect(ask(near(session))).toEqual(ask(session))
        expect(ask(near(session), near(plain))).toEqual(ask(session, plain))
        expect(terminateAllPrompt([near(session), plain], true)).toEqual(terminateAllPrompt([session, plain], true))
    }
    expect(ask(near(overSsh))!.detail).toBe('What runs in it is stopped, and it leaves the list.')
    for (const session of [owned, tmux]) {
        expect(ask(away(session))).toEqual(ask(session))
        expect(ask(plain, away(session))).toEqual(ask(plain, session))
        expect(terminateAllPrompt([away(session)], true)).toEqual(terminateAllPrompt([session], true))
    }
})

test('T2243 the phone: at work or waiting for an answer, it may keep running there', () => {
    const warn = (state: 'working' | 'waiting' | 'idle', hostState?: RemoteConnectionState, agent: 'claude' | null = 'claude'): string | null => endWarning({ agent, state, ...(hostState ? { host: 'server', hostState } : {}) })
    for (const hostState of ['waiting', 'failing', 'connecting'] as const) {
        expect(warn('working', hostState)).toBe('Claude is still working — it may keep running on server.')
        expect(warn('waiting', hostState)).toBe('Claude is waiting for your answer — it may keep running on server.')
        expect(warn('working', hostState, null)).toBe('The session is still working — it may keep running on server.')
        expect(warn('idle', hostState)).toBeNull()
    }
    for (const hostState of ['connected', undefined] as const) {
        expect(warn('working', hostState)).toBe('Claude is still working — it will be stopped.')
        expect(warn('waiting', hostState)).toBe('Claude is waiting for your answer — ending drops the question.')
        expect(warn('working', hostState, null)).toBe('Something is still running — it will be stopped.')
    }
})
