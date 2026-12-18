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
        lists: 0, directories: 0, errors: 0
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
    const exec = async (command: string) => {
        if (command === 'lsof -i -P -n -sTCP:LISTEN') {
            state.lists++
            if (state.error) throw { code: state.error }
            const output = nextList ?? state.output
            nextList = undefined
            return { stdout: 'COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\n' + await output }
        }
        state.directories++
        return { stdout: 'n' + state.cwd }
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
        process: { kill: (pid: number) => killed.push(pid) },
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
    state.output = ''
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
    state.enabled = true
    await poll()
    expect(first.updates).toHaveLength(4)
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
        expect(first.updates.map(ports => ports[0].pid)).toEqual([10, 20])
    }
})
