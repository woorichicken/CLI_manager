import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { expect } from '@playwright/test'
import { PtyDaemonClient, ptyDaemonPaths, type DaemonPty, type DaemonPtyExit, type PtyDaemonPaths } from '../../../src/main/ptyDaemon/PtyDaemonClient'
import { PTY_DAEMON_PROTOCOL, takeLines, type ClientMessage } from '../../../src/main/ptyDaemon/protocol'
import { APP_ROOT } from '../helpers'
import { OwnProcesses } from './own-processes'

/** The built terminal daemon on folders of its own, and what the T996 specs drive it with. No Electron window. */

// eslint-disable-next-line @typescript-eslint/no-var-requires
export const electronBinary = require('electron') as unknown as string
export const daemonEntry = path.join(APP_ROOT, 'out/main/ptyDaemon.js')
export const SH_ENV = { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' }

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

export async function until(what: () => boolean, ms = 10_000, why = 'waited in vain'): Promise<void> {
    const from = Date.now()
    while (!what()) {
        if (Date.now() - from > ms) throw new Error(why)
        await sleep(5)
    }
}

/** One terminal as its app sees it: what the last snapshot held and what came after it. */
export class Seen {
    text = ''
    snapshots = 0
    exit: DaemonPtyExit | null = null

    constructor(readonly pty: DaemonPty) {
        pty.onData((d) => {
            this.text += d
        })
        pty.onExit((e) => {
            this.exit = e
        })
        pty.onReattached = (attach) => {
            this.text = attach.snapshot
            this.snapshots++
            pty.confirmAttached()
        }
    }

    async shows(text: string, ms = 10_000): Promise<void> {
        await until(() => this.text.includes(text), ms, `«${text}» never came; the end is ${JSON.stringify(this.text.slice(-300))}`)
    }
}

export interface Raw {
    socket: net.Socket
    lines: any[]
    send(message: Partial<ClientMessage> & { t: string; [key: string]: unknown }): void
    ask(message: { t: string; [key: string]: unknown }, ms?: number): Promise<any>
}

export class Bench {
    readonly own = new OwnProcesses()
    private dirs: string[] = []
    private clients: PtyDaemonClient[] = []
    private sockets: net.Socket[] = []

    folder(name: string): string {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t996-${name}-`))
        this.dirs.push(dir)
        return dir
    }

    client(paths: PtyDaemonPaths, appVersion: string | undefined, entry = daemonEntry, execPath = electronBinary): PtyDaemonClient {
        const client = new PtyDaemonClient(paths, { execPath, entry, handsOver: true, ...(appVersion ? { appVersion } : {}) })
        this.clients.push(client)
        return client
    }

    /** A daemon that `appVersion`'s app started. Test mode, with the given clocks. */
    async daemon(
        appVersion = '1.0.0',
        env: Record<string, string> = {},
        entry = daemonEntry,
        userData = this.folder('ud'),
        execPath = electronBinary
    ): Promise<{ client: PtyDaemonClient; paths: PtyDaemonPaths; pid: number }> {
        const paths = ptyDaemonPaths(userData)
        const wanted: Record<string, string> = { CLIMANGER_TEST_USERDATA: userData, NODE_NO_WARNINGS: '1', ...env }
        const saved = { ...process.env }
        Object.assign(process.env, wanted)
        const client = this.client(paths, appVersion, entry, execPath)
        try {
            await client.ensure()
        } finally {
            for (const key of Object.keys(wanted)) {
                if (saved[key] === undefined) delete process.env[key]
                else process.env[key] = saved[key]
            }
        }
        const pid = client.daemon!.pid
        this.own.add(pid)
        return { client, paths, pid }
    }

    /** The updated app comes: a client of `appVersion` that connects and asks the daemon to change its code. */
    async update(paths: PtyDaemonPaths, appVersion: string, entry = daemonEntry, execPath = electronBinary): Promise<PtyDaemonClient> {
        const client = this.client(paths, appVersion, entry, execPath)
        expect(await client.list()).not.toBeNull()
        await until(() => client.daemonVersion === appVersion || client.handoffProblem !== null, 45_000, 'no handoff and no refusal')
        return client
    }

    /** `peer: 'remote'`: as the bridge says for an app on another Mac. */
    async raw(paths: PtyDaemonPaths, peer?: 'remote'): Promise<Raw> {
        const socket = net.connect(paths.socket)
        this.sockets.push(socket)
        const lines: any[] = []
        let buffer = ''
        let rid = 0
        socket.setEncoding('utf8')
        socket.on('data', (chunk: string) => {
            buffer = takeLines(buffer + chunk, (line) => lines.push(JSON.parse(line)))
        })
        socket.on('error', () => undefined)
        const send = (m: object): void => {
            socket.write(JSON.stringify(m) + '\n')
        }
        send({ t: 'hello', token: fs.readFileSync(paths.token, 'utf8').trim(), protocol: PTY_DAEMON_PROTOCOL, ...(peer ? { peer } : {}) })
        await until(() => lines.length > 0)
        expect(lines[0]).toMatchObject({ t: 'hello', ok: true })
        return {
            socket,
            lines,
            send,
            async ask(m, ms = 45_000) {
                const mine = ++rid
                send({ ...m, rid: mine })
                await until(() => socket.destroyed || lines.some((l) => l.t === 'reply' && l.rid === mine), ms, `no answer to ${m.t}`)
                return lines.find((l) => l.t === 'reply' && l.rid === mine) ?? { gone: true }
            }
        }
    }

    log(paths: PtyDaemonPaths): string {
        return fs.readFileSync(paths.log, 'utf8')
    }

    /** What the daemon said about its last handoff: how long nothing was read. */
    stoppedMs(paths: PtyDaemonPaths): number {
        const all = [...this.log(paths).matchAll(/took over as .* stopped for (\d+)ms/g)]
        return Number(all.at(-1)![1])
    }

    end(): void {
        for (const c of this.clients.splice(0)) c.disconnect()
        for (const s of this.sockets.splice(0)) s.destroy()
        this.own.stop()
        for (const dir of this.dirs.splice(0)) {
            for (const d of [dir, path.join(dir, 'pty-daemon')]) if (fs.existsSync(d)) fs.chmodSync(d, 0o700)
            fs.rmSync(dir, { recursive: true, force: true })
        }
    }
}

/** A daemon entry that does something before the real one runs. */
export function entryWith(dir: string, name: string, before: string, real = daemonEntry): string {
    const file = path.join(dir, `${name}.js`)
    fs.writeFileSync(file, `${before}\nrequire(${JSON.stringify(real)})\n`)
    return file
}

/** Blocks the new code for `ms` in the real start, before it can say hello. */
export function slowStart(ms: number): string {
    return `if (process.env.CLIMANAGER_PTY_DAEMON_HANDOFF) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${ms})`
}

export function shell(id: string, script: string, size = { cols: 80, rows: 24 }): Omit<Extract<ClientMessage, { t: 'spawn' }>, 't' | 'rid'> {
    return { id, file: '/bin/sh', args: ['-c', script], cwd: os.tmpdir(), ...size, env: SH_ENV }
}

/** Numbered lines «n<i> 한글» in the order they are shown; the first may be cut by the scrollback. */
export function numbers(text: string): number[] {
    // eslint-disable-next-line no-control-regex
    return [...text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').matchAll(/n(\d+) 한글(?!\d)/g)].map((m) => Number(m[1]))
}

export function breaks(list: number[]): Array<[number, number]> {
    return list.slice(1).flatMap((n, i): Array<[number, number]> => (n === list[i] + 1 ? [] : [[list[i], n]]))
}

/** The unix sockets a process holds, its listener among them. */
export function unixSockets(pid: number): number {
    return execFileSync('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-U'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split('\n').length - 1
}

export function descriptors(pid: number): { all: number; ptmx: number } {
    const rows = execFileSync('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-d', '0-65535'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split('\n').slice(1)
    return { all: rows.length, ptmx: rows.filter((r) => r.includes('/dev/ptmx')).length }
}

export function startedAt(pid: number): string {
    return execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)]).toString().trim()
}
