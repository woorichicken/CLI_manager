import { expect, test } from '@playwright/test'
import { appWithRemote, endSilentMacs, SESSION, wait } from './fixtures/silent-mac'
import { skipWaits } from './fixtures/skip-waits'

skipWaits()
test.afterEach(endSilentMacs)

/**
 * T2197 — the connection a session's terminal is on went dead (this Mac slept, its network changed) while a newer one to
 * the same Mac answers, its Control API say. What is typed goes over the dead one, so that Mac counts as not reached:
 * neither the person's keys nor the app's text goes, and both are told.
 */
const NOT_ANSWERING = /The terminal host is not answering/

test('T2197 another ssh answers and the terminal does not: keys and text are refused and said, and go once it is back', async () => {
    const a = await appWithRemote()
    a.mac.stop()
    await wait(25_000)
    expect(a.client.leavesUnanswered).toBe(true)
    expect(a.refusal(SESSION)).toMatch(NOT_ANSWERING)
    expect(await a.api({ text: 'do it' })).toEqual({ refused: 'remote_disconnected', written: false })
    expect(await a.api({ keys: ['enter'] })).toEqual({ refused: 'remote_disconnected', written: false })
    expect(await a.chat.send(SESSION, 'do it')).toMatchObject({ status: 'rejected', message: expect.stringMatching(NOT_ANSWERING) })
    expect(await a.answer()).toMatchObject({ status: 'failed', resend: true })
    expect(await a.notice()).toMatchObject({ status: 'waiting' })
    expect(a.service.getSession(SESSION).state).toBe('starting')
    expect(a.person('k')).toBe(false)
    expect(await a.screen()).toContain('Not sent — the terminal host is not answering')

    a.mac.cut()
    await wait(5_000)
    expect(a.refusal(SESSION)).toBeNull()
    expect(a.agent).toMatchObject({ enters: 0, draft: '' })
    expect(a.person('k')).toBe(true)
    expect(a.person('\x7f')).toBe(true)
    a.agent.draft = ''
    a.agent.out(a.agent.screen())
    expect(await a.api({ text: 'do it' })).toEqual({ submitted: true })
    expect(a.agent.prompts).toEqual(['do it'])
})

test('T2197 the same connection comes back to life: refused no longer, at once', async () => {
    const a = await appWithRemote()
    a.mac.stop()
    await wait(25_000)
    expect(a.refusal(SESSION)).toMatch(NOT_ANSWERING)
    a.mac.resume()
    await wait(1)
    expect(a.refusal(SESSION)).toBeNull()
    expect(a.person('k')).toBe(true)
})

test('T2197 a Mac that is only slow is not held back', async () => {
    for (const roundTripMs of [2_000, 8_000]) {
        const a = await appWithRemote()
        a.mac.lateMs = roundTripMs
        for (let second = 0; second < 60; second++) {
            await wait(1_000)
            expect(a.refusal(SESSION), `${roundTripMs} ms, second ${second}`).toBeNull()
        }
        expect(a.person('k')).toBe(true)
    }
})

test('T2197 silent for less than the time a question waits, then back: never refused', async () => {
    const a = await appWithRemote()
    a.mac.stop()
    await wait(8_000)
    expect(a.refusal(SESSION)).toBeNull()
    a.mac.resume()
    for (let second = 0; second < 30; second++) {
        await wait(1_000)
        expect(a.refusal(SESSION)).toBeNull()
    }
})

test('T2197 lists that go unanswered while the terminal still prints refuse nothing', async () => {
    const a = await appWithRemote()
    a.mac.answersLists = false
    for (let second = 0; second < 30; second++) {
        a.agent.out(a.agent.screen())
        await wait(1_000)
        expect(a.refusal(SESSION)).toBeNull()
    }
    a.mac.answersLists = true
    expect(await a.api({ text: 'do it' })).toEqual({ submitted: true })
})

test('T2197 just connected again, the first list still on its way: not refused', async () => {
    const a = await appWithRemote()
    a.mac.stop()
    await wait(25_000)
    expect(a.refusal(SESSION)).not.toBeNull()
    a.mac.answersLists = false
    a.mac.cut()
    await wait(3_000)
    expect(a.client.connected).toBe(true)
    expect(a.refusal(SESSION)).toBeNull()
    expect(a.person('k')).toBe(true)
})
