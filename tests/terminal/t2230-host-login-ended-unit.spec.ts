import { expect, test } from '@playwright/test'
import { judgeHostLogin, reopenDialogFor, TerminalHostLogin } from '../../src/main/terminalHostLogin'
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

test('T2230 the words before anything ends say how many, and how many of them work', () => {
    expect(workingNow({ sessions: 12, working: 3 })).toBe('3 of 12 are working now.')
    expect(workingNow({ sessions: 12, working: 1 })).toBe('1 of 12 is working now.')
    expect(workingNow({ sessions: 12, working: 0 })).toBe('None of them is working now.')

    const busy = reopenDialogFor({ sessions: 12, working: 3, fromOtherMacs: 2 }, 1)
    expect(busy.detail).toContain('12 sessions end, 3 of them working now.')
    expect(busy.detail).toContain('2 sessions that other Macs opened here end too.')
    expect(busy.detail).toContain('1 message in Chat has not been sent and will be lost.')
    expect(busy.buttons[busy.defaultId]).toBe('Cancel')
    expect(busy.buttons[busy.cancelId]).toBe('Cancel')

    const quiet = reopenDialogFor({ sessions: 1, working: 0, fromOtherMacs: 0 }, 0)
    expect(quiet.detail).toBe('1 session ends. CLI Manager opens again by itself: agents go on with their conversation, and every other terminal starts a new shell.')
})
