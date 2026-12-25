import { test, expect } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import type { PortInfo } from '../../src/shared/types'

function compile(file: string) {
    return ts.transpileModule(readFileSync(require.resolve(file), 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    }).outputText
}

const main = compile('../../src/main/PortManager.ts')
const preload = compile('../../src/preload/index.ts')

const listener = (pid: number, port = 3000, command = 'node') =>
    `${command} ${pid} test 1u IPv4 0 0t0 TCP *:${port} (LISTEN)`

const settle = () => new Promise<void>(resolve => setImmediate(resolve))

function monitor(enabled = true) {
    const state = {
        enabled, output: listener(10), cwd: '/one', error: 0,
        afterKill: undefined as string | undefined,
        lists: 0, directories: 0, errors: 0, ended: 0, stuck: 0, foldersFail: false
    }
    const windows: { webContents: object }[] = []
    const handlers = new Map<string, (...args: any[]) => any>()
    const killed: number[] = []
    let tick: () => void
    function addWindow() {
        const updates: PortInfo[][] = []
        const events = new EventEmitter()
        const send = (channel: string, ports: PortInfo[]) => {
            expect(channel).toBe('port-update')
            events.emit(channel, {}, ports)
        }
        const webContents = { mainFrame: {}, send, isDestroyed: () => false }
        const ipcRenderer = Object.assign(events, {
            send: (channel: string) => handlers.get(channel)!({ sender: webContents, senderFrame: webContents.mainFrame, reply: send })
        })
        const window = {} as Window
        runInNewContext(preload, {
            window, exports: {}, process: { env: {} },
            require: (name: string) => name === 'electron' ? { ipcRenderer } : {}
        })
        let unsubscribe: (() => void) | undefined
        const mount = () => {
            unsubscribe?.()
            unsubscribe = window.api.onPortUpdate(ports => updates.push(ports))
        }
        const win = { webContents, updates, mount, isDestroyed: () => false }
        windows.push(win)
        return win
    }
    const first = addWindow()
    let nextList: Promise<string> | undefined
    const exec = async (command: string, options?: { timeout?: number }) => {
        if (state.stuck > 0) {
            state.stuck--
            if (command.includes('-sTCP:LISTEN')) state.lists++
            // a program that never ends: only a limit ends the wait for it
            await new Promise((_, reject) => { if (options?.timeout) setImmediate(() => reject({ killed: true, code: null })) })
        }
        if (command === 'lsof -i -P -n -sTCP:LISTEN') {
            state.lists++
            if (state.error) throw { code: state.error }
            const output = nextList ?? state.output
            nextList = undefined
            return { stdout: 'COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\n' + await output }
        }
        state.directories++
        if (state.foldersFail) throw { code: 1, stdout: '' }
        const pids = command.match(/ -p ([\d,]+) /)![1].split(',').map(Number)
        const stdout = pids.filter(pid => pid !== state.ended).map(pid => `p${pid}\nfcwd\nn${state.cwd}\n`).join('')
        if (pids.includes(state.ended)) throw { code: 1, stdout }
        return { stdout }
    }
    const mocks = {
        electron: {
            ipcMain: { handle: handlers.set.bind(handlers), on: handlers.set.bind(handlers) },
            BrowserWindow: {
                getAllWindows: () => windows,
                fromWebContents: (sender: unknown) => windows.find(win => win.webContents === sender)
            }
        },
        child_process: { exec },
        util: { promisify: (fn: unknown) => fn }
    }
    const sandbox = {
        exports: {} as typeof import('../../src/main/PortManager'),
        require: (name: keyof typeof mocks) => mocks[name],
        process: {
            kill: (pid: number) => {
                killed.push(pid)
                state.output = state.afterKill ?? state.output
            }
        },
        console: { error: () => state.errors++ },
        setInterval: (fn: () => void, ms: number) => {
            expect(ms).toBe(5000)
            tick = fn
            return 1
        }
    }
    runInNewContext(main, sandbox)
    new sandbox.exports.PortManager(() => state.enabled)
    first.mount()
    return {
        state, first, addWindow, killed,
        delayList: (result: Promise<string>) => { nextList = result },
        poll: async () => { tick(); await settle() },
        refresh: () => handlers.get('refresh-ports')!(),
        kill: (pid: number) => handlers.get('kill-process')!({}, pid)
    }
}

test('T621 stable polls skip IPC, a late mount or reload gets just its snapshot', async () => {
    const { state, first, addWindow, poll, refresh } = monitor()
    await settle()
    const initial = first.updates[0]
    expect(initial).toEqual([{ port: 3000, pid: 10, command: 'node', cwd: state.cwd }])
    for (let i = 0; i < 12; i++) await poll()
    expect(state.lists).toBe(13)
    expect(state.directories).toBe(1)
    expect(first.updates).toHaveLength(1)
    const second = addWindow()
    second.mount()
    second.mount()
    expect(second.updates).toEqual([initial, initial])
    expect(first.updates).toHaveLength(1)
    expect(state.lists).toBe(13)
    expect(await refresh()).toBe(true)
    expect(state.directories).toBe(1)
    expect(first.updates).toEqual([initial, initial])
    expect(second.updates).toHaveLength(3)
})

test('T621 a changed process, cwd, command or port reaches the bar, duplicates do not', async () => {
    const { state, first, poll, refresh, kill, killed } = monitor()
    await settle()
    state.output = listener(11)
    await poll()
    expect(first.updates.at(-1)?.[0].pid).toBe(11)
    state.cwd = '/two'
    state.output = listener(11, 3000, 'ruby')
    await poll()
    expect(first.updates.at(-1)?.[0].command).toBe('ruby')
    await refresh()
    expect(first.updates.at(-1)?.[0].cwd).toBe(state.cwd)
    state.output = [listener(11, 4000, 'ruby'), listener(11, 4000, 'ruby')].join('\n')
    await poll()
    await poll()
    expect(first.updates.at(-1)).toEqual([{ port: 4000, pid: 11, command: 'ruby', cwd: state.cwd }])
    expect(first.updates).toHaveLength(5)
    state.afterKill = ''
    expect(await kill(11)).toBe(true)
    await settle()
    expect(killed).toEqual([11])
    expect(first.updates.at(-1)).toEqual([])
})

test('T621 empty and failed scans clear the list and invalidate a recycled pid', async () => {
    const { first, state, addWindow, poll, refresh } = monitor()
    await settle()
    state.error = 1
    await poll()
    await poll()
    expect(state.errors).toBe(0)
    const second = addWindow()
    second.mount()
    expect(second.updates).toEqual([[]])
    state.error = 2
    await poll()
    expect(state.errors).toBe(1)
    expect(first.updates).toHaveLength(2)
    await refresh()
    expect(first.updates.slice(1)).toEqual([[], []])
    state.error = 0
    state.cwd = '/reused'
    await poll()
    expect(first.updates.at(-1)?.[0].cwd).toBe(state.cwd)
    state.error = 2
    await poll()
    expect(first.updates.at(-1)).toEqual([])
})

test('T621 disabled startup and ticks cost no scans, refresh works, re-enabling publishes again', async () => {
    const { state, first, poll, refresh } = monitor(false)
    first.mount()
    await poll()
    expect(state.lists).toBe(0)
    await refresh()
    await poll()
    expect(state.lists).toBe(1)
    expect(first.updates).toHaveLength(1)
    await refresh()
    expect(state.directories).toBe(1)
    state.enabled = true
    await poll()
    await poll()
    expect(first.updates).toHaveLength(3)
    state.enabled = false
    await poll()
    await poll()
    expect(first.updates).toHaveLength(4)
    expect(first.updates.at(-1)).toEqual([])
    state.enabled = true
    await poll()
    expect(first.updates).toHaveLength(5)
})

test('T621 a pending poll cannot overwrite a newer refresh or publish after monitoring stops', async () => {
    const { state, first, poll, refresh, delayList } = monitor()
    await settle()
    for (const action of ['refresh', 'disable']) {
        let finish!: (output: string) => void
        delayList(new Promise(resolve => { finish = resolve }))
        await poll()
        if (action === 'refresh') {
            state.output = listener(20)
            await refresh()
        } else {
            state.enabled = false
            await poll()
        }
        finish(listener(30))
        await settle()
        expect(first.updates.map(ports => ports[0]?.pid ?? null)).toEqual(action === 'refresh' ? [10, 20] : [10, 20, null])
    }
})

test('T621 a refresh during a refresh drops nothing: the first is shown, and one more reads the list for all who asked', async () => {
    const { state, first, refresh, delayList } = monitor()
    await settle()
    let finish!: (output: string) => void
    delayList(new Promise(resolve => { finish = resolve }))
    const answers = [refresh()]
    await settle()
    state.output = listener(30)
    answers.push(refresh(), refresh(), refresh())
    await settle()
    expect(state.lists).toBe(2)
    finish(listener(20))
    expect(await Promise.all(answers)).toEqual([true, true, true, true])
    expect(first.updates.map(ports => ports[0]?.pid)).toEqual([10, 20, 30])
    expect(state.lists).toBe(3)
})

for (const { name, stuckAfter } of [{ name: 'list', stuckAfter: 0 }, { name: 'question for the folders', stuckAfter: 1 }]) {
    test(`T621 a ${name} that never ends does not hold up the refreshes after it`, async () => {
        const { state, first, refresh, delayList } = monitor()
        await settle()
        state.output = listener(20)
        if (stuckAfter === 0) state.stuck = 1
        else delayList(Promise.resolve(listener(20)).then(output => { state.stuck = 1; return output }))
        expect(await Promise.all([refresh(), refresh(), refresh()])).toEqual([true, true, true])
        expect(state.stuck).toBe(0)
        expect(first.updates.at(-1)).toEqual([{ port: 3000, pid: 20, command: 'node', cwd: '/one' }])
    })
}

test('T621 a folder that could not be read is asked for again by a refresh, not by every poll', async () => {
    const { state, first, refresh, poll } = monitor()
    await settle()
    state.output = listener(20)
    state.foldersFail = true
    await poll()
    expect(first.updates.at(-1)?.[0].cwd).toBe('')
    state.foldersFail = false
    const asked = state.directories
    await poll()
    expect(state.directories).toBe(asked)
    await refresh()
    expect(first.updates.at(-1)?.[0].cwd).toBe('/one')
})

test('T621 the folders of all new programs are asked for at once, and one that has ended hides none of the others', async () => {
    const { state, first, refresh } = monitor()
    await settle()
    state.output = Array.from({ length: 100 }, (_, i) => listener(100 + i, 4000 + i)).join('\n')
    state.ended = 150
    await refresh()
    expect(state.directories).toBe(2)
    expect(first.updates.at(-1)?.map(info => info.cwd)).toEqual(Array.from({ length: 100 }, (_, i) => i === 50 ? '' : '/one'))
})

test('T621 Kill Process ends the program shown, on IPv4 and IPv6 and with one of its ports already closed', async () => {
    const { state, first, refresh, kill, killed } = monitor()
    const other = listener(20, 2000)
    state.output = [other, listener(10), listener(10).replace('IPv4', 'IPv6'), listener(10, 3001)].join('\n')
    await refresh()
    expect(first.updates.at(-1)?.map(info => info.port)).toEqual([2000, 3000, 3001])
    expect(await kill(10)).toBe(true)
    state.output = [other, listener(10, 3001)].join('\n')
    expect(await kill(10)).toBe(true)
    expect(killed).toEqual([10, 10])
})

test('T621 Kill Process ends a program shown for a UDP port that is connected to another one', async () => {
    const { state, first, refresh, kill, killed } = monitor()
    state.output = 'node 10 test 1u IPv4 0 0t0 UDP 127.0.0.1:3000->127.0.0.1:9'
    await refresh()
    expect(first.updates.at(-1)?.map(info => info.port)).toEqual([3000])
    expect(await kill(10)).toBe(true)
    expect(killed).toEqual([10])
})

for (const [name, now] of [
    ['is gone', listener(20, 4000)],
    ['listens on another port only', listener(10, 5000)],
    ['is another program on that port', listener(10, 3000, 'ruby')]
] as const) {
    test(`T621 Kill Process ends nothing when the number shown ${name}, and the list is read again`, async () => {
        const { state, first, kill, killed } = monitor()
        await settle()
        state.output = now
        expect(await kill(10)).toBe(false)
        await settle()
        expect(killed).toEqual([])
        expect(first.updates).toHaveLength(2)
        expect(first.updates.at(-1)).not.toEqual(first.updates[0])
    })
}

test('T621 Kill Process ends nothing when what listens now cannot be read', async () => {
    const { state, kill, killed } = monitor()
    await settle()
    for (const error of [1, 2]) {
        state.error = error
        expect(await kill(10)).toBe(false)
        await settle()
    }
    expect(killed).toEqual([])
})

test('T621 with monitoring off, a list from Refresh ends only what still listens', async () => {
    const { state, first, refresh, kill, killed } = monitor(false)
    expect(await kill(10)).toBe(false)
    await refresh()
    expect(first.updates.at(-1)?.[0].pid).toBe(10)
    state.output = ''
    expect(await kill(10)).toBe(false)
    expect(killed).toEqual([])
})
