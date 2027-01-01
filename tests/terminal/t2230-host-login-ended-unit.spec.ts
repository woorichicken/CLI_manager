import { expect, test } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { endAllAndReopen, HOST_STAYED_DIALOG, judgeHostLogin, NOTHING_ENDED_DIALOG, reopenDialogFor, TerminalHostLogin } from '../../src/main/terminalHostLogin'
import { workingNow } from '../../src/shared/terminalHostLogin'

/** T2230 — the terminal host outlived a log-out of the Mac: when that is said, and when it is not. No Electron. */

const UID = 501

function watch(inHost: Array<string | null | Error>, here: string | null = 'sam') {
    const told: string[] = []
    const waits: number[] = []
    let asked = 0
    const login = new TerminalHostLogin({
        uid: UID,
        whoInHost: async () => {
            const answer = inHost[Math.min(asked++, inHost.length - 1)]
            if (answer instanceof Error) throw answer
            return answer
        },
        whoHere: async () => here,
        onChange: (state) => told.push(state),
        wait: async (ms) => { waits.push(ms) }
    })
    return { login, told, waits, asked: () => asked }
}

test('T2230 only a bare number in the host, with a name in the app, is an ended login', () => {
    expect(judgeHostLogin('501', 'sam', UID)).toBe('ended')
    expect(judgeHostLogin('sam', 'sam', UID)).toBe('ok')
    for (const [inHost, here] of [[null, 'sam'], ['', 'sam'], ['501', '501'], ['501', null], ['502', 'sam'], ['id: cannot run', 'sam']] as const) {
        expect(judgeHostLogin(inHost, here, UID), `${inHost} / ${here}`).toBe('unknown')
    }
})

test('T2230 it is said after the second look, and taken back when the connection goes', async () => {
    const { login, told, waits } = watch(['501'])
    await login.connected(true)
    expect(told).toEqual(['ended'])
    expect(waits).toHaveLength(1)
    await login.connected(false)
    expect(told).toEqual(['ended', 'unknown'])
})

test('T2230 a login that is still coming up, a host that says nothing and an app in the same state say nothing', async () => {
    const comingUp = watch(['501', 'sam'])
    await comingUp.login.connected(true)
    expect(comingUp.told).toEqual(['ok'])

    for (const silent of [watch([null]), watch([new Error('the terminal host is gone')]), watch(['501'], '501'), watch(['501', null, '501'])]) {
        await silent.login.connected(true)
        expect(silent.told).toEqual([])
        expect(silent.asked()).toBe(3)
    }
})

test('T2230 an answer about a host that is not connected any more is dropped', async () => {
    let release: (name: string) => void = () => undefined
    const told: string[] = []
    const login = new TerminalHostLogin({ uid: UID, whoInHost: () => new Promise((resolve) => { release = resolve }), whoHere: async () => 'sam', onChange: (state) => told.push(state), wait: async () => undefined })
    const first = login.connected(true)
    await login.connected(false)
    release('sam')
    await first
    expect(told).toEqual([])
    expect(login.state).toBe('unknown')
})

test('T2230 right before all is ended the host is asked again: only one that is still of the ended login goes', async () => {
    const same = watch(['501'])
    await same.login.connected(true)
    expect(await same.login.stillEnded()).toBe(true)
    expect(same.told).toEqual(['ended'])

    const another = watch(['501', '501', 'sam'])
    await another.login.connected(true)
    expect(await another.login.stillEnded()).toBe(false)
    expect(another.told).toEqual(['ended', 'ok'])

    const slow = watch(['501', '501', null, '501'])
    await slow.login.connected(true)
    expect(await slow.login.stillEnded()).toBe(false)
    expect(slow.told, 'no answer takes nothing back').toEqual(['ended'])
    expect(await slow.login.stillEnded(), 'and it can be tried again').toBe(true)

    const letGo = watch(['501'])
    await letGo.login.connected(true)
    const asked = letGo.login.stillEnded()
    await letGo.login.connected(false)
    expect(await asked).toBe(false)
})

test('T2230 the host is asked last before it is ended, and the app opens again only after it is gone; else it says why', async () => {
    const run = async (stillEnded: boolean, hostEnds: boolean): Promise<string[]> => {
        const done: string[] = []
        const step = (name: string) => async () => void done.push(name)
        await endAllAndReopen({
            saveHistory: step('save'), stillEnded: async () => { done.push('ask'); return stillEnded }, endHost: async () => { done.push('end host'); return hostEnds },
            stay: ({ message }) => done.push(message), endRest: step('end rest'), open: () => done.push('open')
        })
        return done
    }
    expect(await run(true, true)).toEqual(['save', 'ask', 'end host', 'end rest', 'open'])
    expect(await run(true, false)).toEqual(['save', 'ask', 'end host', HOST_STAYED_DIALOG.message])
    expect(await run(false, true)).toEqual(['save', 'ask', NOTHING_ENDED_DIALOG.message])
})

test('T2230 a start tidies the Inbox before it asks the host, so the line it finds cause for stays', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../src/main/index.ts'), 'utf8')
    expect(source.indexOf('inbox.prune(existingSessionIds)')).toBeGreaterThan(0)
    expect(source.indexOf('ptyDaemon.onConnection =')).toBeGreaterThan(source.indexOf('inbox.prune(existingSessionIds)'))
})

test('T2230 the words before anything ends say what is known, and no number where there is none', () => {
    expect(workingNow({ sessions: 12, working: 3, unseen: 0 })).toBe('3 of 12 working now.')
    expect(workingNow({ sessions: 12, working: 0, unseen: 0 })).toBe('None is working now.')
    expect(workingNow({ sessions: 12, working: 2, unseen: 1 })).toBe('2 of 12 working now. Whether 1 session is working is not known.')
    expect(workingNow({ sessions: 3, working: 0, unseen: 2 })).toBe('Whether 2 sessions are working is not known.')

    const busy = reopenDialogFor({ sessions: 12, working: 3, unseen: 0, fromOtherMacs: 2 }, 1)
    expect(busy.detail).toContain('12 sessions end. 3 of 12 working now.')
    expect(busy.detail).toContain('2 of them were opened here by other Macs.')
    expect(busy.detail).toContain('1 message in Chat has not been sent and will be lost.')
    expect([busy.buttons[busy.defaultId], busy.buttons[busy.cancelId]]).toEqual(['Cancel', 'Cancel'])

    const silent = reopenDialogFor(null, 0)
    expect(silent.detail).toContain('Every session that runs on this Mac ends.')
    expect(silent.detail).toContain('is not known')
    expect(silent.detail).not.toMatch(/\d/)
})
