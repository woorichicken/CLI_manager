import { test, expect } from '@playwright/test'
import fs from 'fs'
import Module from 'module'
import net from 'net'
import os from 'os'
import path from 'path'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { PTY_DAEMON_PROTOCOL } from '../../src/main/ptyDaemon/protocol'
import { RemoteTranscripts } from '../../src/main/RemoteTranscripts'
import { sandbox } from './fixtures/fake-ssh-host'
import { APP_ROOT } from './helpers'

/**
 * T839 — fb-1222 review: the size another Mac gives its pty travels in its place in the output (daemon and main), and
 * the copy of a remote conversation is kept while it is being opened again. Electron-less.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string

const sent: string[] = []
const fakeWindow = { isDestroyed: () => false, webContents: { send: (channel: string, value: unknown) => sent.push(`${channel.replace(/-s1$/, '')} ${typeof value === 'string' ? value : JSON.stringify(value)}`) } }
type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
const moduleWithLoad = Module as unknown as { _load: Loader }
const realLoad = moduleWithLoad._load
moduleWithLoad._load = function (request, parent, isMain) {
    if (request === 'node-pty') return {}
    if (request === 'electron') return { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [fakeWindow] } }
    return realLoad.call(this, request, parent, isMain)
}
// its own copy: another spec in this worker may have loaded one bound to another electron stub, or may load one after
const MANAGER = require.resolve('../../src/main/TerminalManager')
delete require.cache[MANAGER]
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { TerminalManager } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
delete require.cache[MANAGER]
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { TerminalMirror } = require('../../src/main/TerminalMirror') as typeof import('../../src/main/TerminalMirror')
moduleWithLoad._load = realLoad

test('T839 the daemon sends a new size after the output it had queued for the old one', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t839-'))
    const saved = process.env.CLIMANGER_TEST_USERDATA
    process.env.CLIMANGER_TEST_USERDATA = 'pty-daemon-test'
    const paths = ptyDaemonPaths(dir)
    const host = new PtyDaemonClient(paths, { execPath: electronBinary, entry: path.join(APP_ROOT, 'out/main/ptyDaemon.js') })
    let socket: net.Socket | null = null
    let pid = 0
    try {
        await host.ensure()
        pid = Number(fs.readFileSync(path.join(dir, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0])
        const pty = await host.spawn({ id: 's1', file: '/bin/cat', args: [], cwd: dir, cols: 100, rows: 30, env: { PATH: '/usr/bin:/bin' } })
        const lines: { t: string; data?: string; cols?: number; attach?: unknown }[] = []
        socket = net.connect(paths.socket)
        let buffer = ''
        socket.setEncoding('utf8').on('data', (chunk: string) => {
            buffer += chunk
            const parts = buffer.split('\n')
            buffer = parts.pop()!
            for (const line of parts) if (line) lines.push(JSON.parse(line))
        })
        const say = (message: unknown): void => { socket!.write(JSON.stringify(message) + '\n') }
        say({ t: 'hello', token: fs.readFileSync(paths.token, 'utf8').trim(), protocol: PTY_DAEMON_PROTOCOL, peer: 'remote' })
        say({ t: 'attach', rid: 1, id: 's1' })
        await expect.poll(() => lines.some((l) => l.attach)).toBe(true)
        let echoed = ''
        pty.onData((data) => { echoed += data })
        pty.write('BEFORE\n')
        await expect.poll(() => echoed).toContain('BEFORE')
        pty.resize(80, 24)
        pty.write('AFTER\n')
        await expect.poll(() => echoed).toContain('AFTER')
        const from = lines.length
        say({ t: 'attached', id: 's1' })
        await expect.poll(() => lines.map((l) => l.data ?? '').join('')).toContain('AFTER')
        const order = lines.filter((l) => l.t === 'size' || l.t === 'output').flatMap((l) => (l.t === 'size' ? [`size ${l.cols}`] : (l.data!.match(/BEFORE|AFTER/g) ?? [])))
        expect([...new Set(order)]).toEqual(['BEFORE', 'size 80', 'AFTER'])
        expect(lines.findIndex((l) => l.t === 'size'), 'nothing before the snapshot is confirmed').toBeGreaterThanOrEqual(from)
    } finally {
        socket?.destroy()
        host.disconnect()
        if (saved === undefined) delete process.env.CLIMANGER_TEST_USERDATA
        else process.env.CLIMANGER_TEST_USERDATA = saved
        if (pid) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('T839 main gives a view the size in its place, also while the view still draws its snapshot', () => {
    const manager = new TerminalManager() as any
    const listeners: ((data: string) => void)[] = []
    const pty: any = { pid: 1, gen: 'g', owner: 'daemon', onData: (l: (data: string) => void) => listeners.push(l), onExit: () => undefined }
    manager.attachOnlyPtys.add('s1')
    manager.registerPty('s1', pty, 100, 30, false)
    sent.length = 0
    manager.holds.set('s1', new Map())
    listeners[0]('before')
    pty.onHostSize(80, 24)
    listeners[0]('after')
    expect(sent).toEqual([])
    manager.holds.delete('s1')
    manager.flushOutput('s1')
    expect(sent).toEqual(['terminal-output before', 'terminal-host-size {"cols":80,"rows":24}', 'terminal-output after'])
})

test('T839 main\'s own copy takes the size after the output written for the old one', async () => {
    const manager = new TerminalManager() as any
    const mirror = new TerminalMirror(manager)
    const listeners: ((data: string) => void)[] = []
    const pty: any = { pid: 1, gen: 'g', owner: 'daemon', onData: (l: (data: string) => void) => listeners.push(l), onExit: () => undefined }
    manager.attachOnlyPtys.add('s1')
    manager.registerPty('s1', pty, 40, 10, false)
    listeners[0]('\x1b[1;35HRIGHT')
    pty.onHostSize(20, 10)
    listeners[0]('\x1b[3;1Hnarrow')
    await mirror.flush('s1')
    const inOrder = new TerminalManager() as any
    const slow = new TerminalMirror(inOrder)
    const later: ((data: string) => void)[] = []
    inOrder.attachOnlyPtys.add('s1')
    inOrder.registerPty('s1', { ...pty, onData: (l: (data: string) => void) => later.push(l) }, 40, 10, false)
    later[0]('\x1b[1;35HRIGHT')
    await slow.flush('s1')
    inOrder.events.emit('resized', 's1', 20, 10)
    await slow.flush('s1')
    later[0]('\x1b[3;1Hnarrow')
    await slow.flush('s1')
    expect(mirror.screen('s1')).toEqual(slow.screen('s1'))
    expect(mirror.size('s1')).toEqual({ cols: 20, rows: 10 })
})

test('T839 a size queued before a reconnect does not reach the snapshot that came with it', async () => {
    const manager = new TerminalManager() as any
    const mirror = new TerminalMirror(manager)
    const listeners: ((data: string) => void)[] = []
    const pty: any = { pid: 1, gen: 'g', owner: 'daemon', onData: (l: (data: string) => void) => listeners.push(l), onExit: () => undefined }
    manager.attachOnlyPtys.add('s1')
    manager.registerPty('s1', pty, 60, 12, false)
    pty.onHostSize(36, 6)
    const row = 'x'.repeat(50)
    await mirror.adopt('s1', { cols: 52, rows: 9 }, row)
    await mirror.flush('s1')
    expect(mirror.size('s1')).toEqual({ cols: 52, rows: 9 })
    expect(mirror.screen('s1')[0].trimEnd()).toBe(row)
    pty.onHostSize(40, 8)
    await mirror.flush('s1')
    expect(mirror.size('s1'), 'a later one still counts').toEqual({ cols: 40, rows: 8 })
})

test('T839 another Mac\'s size is no change of the screen: the terminal stays quiet until something is printed', async () => {
    let now = 1000
    const manager = new TerminalManager() as any
    const mirror = new TerminalMirror(manager, () => now)
    const listeners: ((data: string) => void)[] = []
    const pty: any = { pid: 1, gen: 'g', owner: 'daemon', onData: (l: (data: string) => void) => listeners.push(l), onExit: () => undefined }
    manager.attachOnlyPtys.add('s1')
    manager.registerPty('s1', pty, 40, 10, false)
    listeners[0]('a line that is thirty cells long')
    await mirror.flush('s1')
    const quietSince = mirror.lastScreenChangeAt('s1')
    now = 5000
    pty.onHostSize(20, 10)
    await mirror.flush('s1')
    expect(mirror.size('s1')).toEqual({ cols: 20, rows: 10 })
    expect(mirror.lastScreenChangeAt('s1')).toBe(quietSince)
    now = 6000
    listeners[0]('\r\nmore')
    await mirror.flush('s1')
    expect(mirror.lastScreenChangeAt('s1')).toBe(6000)
})

test('T839 typed keys change the mark of a pty, a terminal\'s own answers do not', () => {
    const manager = new TerminalManager() as any
    const pty: any = { pid: 7, gen: 'g', onData: () => undefined, onExit: () => undefined, write: () => undefined, writable: true, owner: 'daemon' }
    manager.registerPty('s1', pty, 100, 30, false)
    const before = manager.inputMark('s1')
    for (const answer of ['\x1b[?1;2c', '\x1b[12;1R', '\x1b[I', '\x1b[0n', '\x1b]11;rgb:0000/0000/0000\x07', '\x1bP1+r\x1b\\', '\x1b[?2026;2$y']) manager.writeInput('s1', answer)
    expect(manager.inputMark('s1')).toBe(before)
    for (const typed of ['\x1b[200~a draft\x1b[201~', '\x1b[A']) {
        const mark = manager.inputMark('s1')
        manager.writeInput('s1', typed)
        expect(manager.inputMark('s1'), JSON.stringify(typed)).not.toBe(mark)
    }
    manager.writeInput('s1', 'c')
    expect(manager.inputMark('s1')).not.toBe(before)
})

test('T839 words the Control API types change the mark, also when they begin like a terminal\'s answer', () => {
    const manager = new TerminalManager() as any
    const pty: any = { pid: 7, gen: 'g', onData: () => undefined, onExit: () => undefined, write: () => undefined, writable: true, owner: 'daemon' }
    manager.registerPty('s1', pty, 100, 30, false)
    const before = manager.inputMark('s1')
    manager.writeInput('s1', '\x1b[I and then the docs', 'control')
    expect(manager.inputMark('s1')).not.toBe(before)
})

const ID = '83983983-0000-0000-0000-000000000001'

/** A host whose shell is 20; `processes`: `pid ppid pgid tpgid args`. */
function host(python: boolean) {
    const box = sandbox()
    const seen: unknown[] = []
    let keeps = false
    const start = (): RemoteTranscripts => new RemoteTranscripts({
        sessions: () => [{ sessionId: 's1', pid: 20, target: { host: 'fakehost' } }],
        onConversation: (_, conversation) => seen.push(conversation),
        keeps: () => keeps,
        dir: path.join(box.root, 'copies'), controlDir: path.join(box.root, 'cm'), sshBinary: path.join(box.bin, 'ssh')
    } as ConstructorParameters<typeof RemoteTranscripts>[0])
    const remote = start()
    const processes = (rows: string[]): void => {
        const all = rows.map((row) => row.split(' '))
        const fields: Record<string, number> = { pid: 0, ppid: 1, pgid: 2, tpgid: 3, args: 4, comm: 4 }
        // answers for the columns that are asked, as ps does
        fs.writeFileSync(path.join(box.bin, 'ps'), `#!${process.execPath}
const fields = ${JSON.stringify(fields)}, rows = ${JSON.stringify(all)}
const asked = process.argv.slice(2).join(',').match(/\\b(pid|ppid|pgid|tpgid|args|comm)(?==)/g) || []
for (const row of rows) console.log(asked.map((name) => row[fields[name]]).join(' '))
`, { mode: 0o755 })
    }
    if (!python) fs.writeFileSync(path.join(box.bin, 'python3'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const registry = path.join(box.home, '.claude/sessions')
    const project = path.join(box.home, '.claude/projects/p')
    fs.mkdirSync(registry, { recursive: true })
    fs.mkdirSync(project, { recursive: true })
    const claude = (pid: number, id: string, entrypoint: string): void => {
        fs.writeFileSync(path.join(registry, `${pid}.json`), JSON.stringify({ pid, sessionId: id, kind: 'interactive', entrypoint }, null, 1))
        fs.writeFileSync(path.join(project, `${id}.jsonl`), `{"id":"${id}"}\n`)
    }
    return { box, remote, start, seen, processes, claude, keep: (on: boolean) => { keeps = on }, copy: () => fs.readFileSync(remote.copyPath('s1'), 'utf8') }
}

for (const python of [true, false]) {
    const how = python ? 'python' : 'no python on the host'
    test(`T839 a one-off claude -p on the host is not the terminal's conversation (${how})`, async () => {
        const h = host(python)
        try {
            h.processes(['20 1 20 21 zsh', '21 20 21 21 claude'])
            h.claude(21, ID, 'sdk-cli')
            await h.remote.tick()
            expect(h.seen).toEqual([])
            h.claude(21, ID, 'cli')
            await h.remote.tick()
            expect(h.seen).toEqual([{ agent: 'claude', id: ID }])
        } finally {
            fs.rmSync(h.box.root, { recursive: true, force: true })
        }
    })

    test(`T839 while the conversation is being opened again its copy stays whole (${how})`, async () => {
        const h = host(python)
        try {
            h.processes(['20 1 20 21 zsh', '21 20 21 21 claude'])
            h.claude(21, ID, 'cli')
            await h.remote.tick()
            const whole = h.copy()
            expect(whole).toContain(ID)
            h.keep(true)
            h.processes(['20 1 20 20 zsh'])
            await h.remote.tick()
            expect(h.copy(), 'a new shell, the agent not there yet').toBe(whole)
            expect(h.seen).toHaveLength(1)
            h.processes(['20 1 20 21 zsh', '21 20 21 21 claude'])
            await h.remote.tick()
            expect(h.copy()).toBe(whole)
            fs.renameSync(path.join(h.box.home, '.claude/projects/p', `${ID}.jsonl`), path.join(h.box.root, 'away.jsonl'))
            await h.remote.tick()
            expect(h.copy(), 'the agent is there, its file not seen yet').toBe(whole)
            const restarted = h.start()
            restarted.remember('s1', { agent: 'claude', id: ID })
            await restarted.tick()
            expect(h.copy(), 'the same just after this app started').toBe(whole)
            fs.renameSync(path.join(h.box.root, 'away.jsonl'), path.join(h.box.home, '.claude/projects/p', `${ID}.jsonl`))
            await h.remote.tick()
            expect(h.copy()).toBe(whole)
            h.keep(false)
            h.processes(['20 1 20 20 zsh'])
            await h.remote.tick()
            expect(h.copy()).toBe('')
            expect(h.seen.at(-1)).toBeNull()
        } finally {
            fs.rmSync(h.box.root, { recursive: true, force: true })
        }
    })
}

test('T839 whether the host\'s shell is alone in front', async () => {
    const h = host(true)
    try {
        const asked = (): Promise<boolean | null> => h.remote.shellInFront('fakehost', 20)
        h.processes(['20 1 20 20 zsh', '30 1 30 30 zsh'])
        expect(await asked()).toBe(true)
        h.processes(['20 1 20 21 zsh', '21 20 21 21 claude'])
        expect(await asked(), 'a program in front').toBe(false)
        h.processes(['20 1 20 20 zsh', '21 20 20 20 nvm'])
        expect(await asked(), 'a program the login profile runs').toBe(false)
        h.processes(['20 1 20 20 zsh', '21 20 21 20 server'])
        expect(await asked(), 'a background job').toBe(true)
        h.processes(['20 1 20 20 vim'])
        expect(await asked(), 'a program in the shell\'s place, under its pid').toBe(false)
        h.processes(['20 1 20 20 -bash'])
        expect(await asked(), 'a login shell').toBe(true)
        h.processes(['30 1 30 30 zsh'])
        expect(await asked()).toBeNull()
        fs.writeFileSync(path.join(h.box.root, 'fail-hosts'), 'fakehost\n')
        expect(await asked(), 'no answer').toBeNull()
    } finally {
        fs.rmSync(h.box.root, { recursive: true, force: true })
    }
})
