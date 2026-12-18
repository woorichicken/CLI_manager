import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { APP_ROOT } from './helpers'
import { PtyDaemonClient, ptyDaemonPaths, type DaemonPty } from '../../src/main/ptyDaemon/PtyDaemonClient'

/**
 * T620 — a pty leaves no file descriptor behind once it ends. node-pty 1.0.0's `pty_posix_spawn` opened a /dev/ptmx it
 * never closed on every spawn, so a long-running terminal host ran out of ptys (macOS kern.tty.ptmx_max, 511) and new
 * sessions failed with «posix_spawnp failed.». Measured on the daemon (the same node-pty build the app runs in-process).
 */

test.describe('T620 pty file descriptors', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electronBinary = require('electron') as unknown as string
    const entry = path.join(APP_ROOT, 'out/main/ptyDaemon.js')
    const dirs: string[] = []
    const pids: number[] = []

    test.afterEach(() => {
        for (const pid of pids.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    async function startDaemon(): Promise<{ client: PtyDaemonClient; daemonPid: number }> {
        const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t620-'))
        dirs.push(userData)
        const client = new PtyDaemonClient(ptyDaemonPaths(userData), { execPath: electronBinary, entry })
        await client.ensure()
        const daemonPid = client.daemon!.pid
        pids.push(daemonPid)
        return { client, daemonPid }
    }

    function ptyFds(pid: number): { masters: number; slaves: number } {
        const out = execFileSync('lsof', ['-n', '-P', '-p', String(pid)], { encoding: 'utf8' })
        const names = out.split('\n').map((line) => line.trim().split(/\s+/).at(-1) ?? '')
        return { masters: names.filter((n) => n === '/dev/ptmx').length, slaves: names.filter((n) => /^\/dev\/ttys\d+$/.test(n)).length }
    }

    let serial = 0
    async function spawn(client: PtyDaemonClient, script: string): Promise<{ pty: DaemonPty; ended: Promise<void> }> {
        const pty = await client.spawn({ id: `t620-${serial++}`, file: '/bin/sh', args: ['-c', script], cwd: os.tmpdir(), cols: 80, rows: 24, env: { PATH: '/usr/bin:/bin' } })
        pids.push(pty.pid)
        const ended = new Promise<void>((resolve) => pty.onExit(() => resolve()))
        return { pty, ended }
    }

    function alive(pid: number): boolean {
        try {
            process.kill(pid, 0)
            return true
        } catch {
            return false
        }
    }

    /** A killed DaemonPty is forgotten by its client (no exit comes back to it): wait for the process instead. */
    async function killed(pty: DaemonPty): Promise<void> {
        pty.kill()
        await expect.poll(() => alive(pty.pid), { timeout: 5_000 }).toBe(false)
    }

    async function settled(pid: number, expected: { masters: number; slaves: number }): Promise<void> {
        await expect.poll(() => ptyFds(pid), { timeout: 5_000 }).toEqual(expected)
    }

    test('a pty that ended on its own, or was killed, holds no /dev/ptmx and no tty in the daemon', async () => {
        const { client, daemonPid } = await startDaemon()
        const before = ptyFds(daemonPid)
        for (let i = 0; i < 20; i++) {
            const { ended } = await spawn(client, 'exit 0')
            await ended
        }
        await settled(daemonPid, before)
        for (let i = 0; i < 10; i++) {
            const { pty } = await spawn(client, 'sleep 60')
            await killed(pty)
        }
        await settled(daemonPid, before)
        client.shutdown()
    })

    test('each running pty holds one /dev/ptmx and nothing more', async () => {
        const { client, daemonPid } = await startDaemon()
        const before = ptyFds(daemonPid)
        const running = []
        for (let i = 0; i < 5; i++) running.push(await spawn(client, 'sleep 60'))
        await settled(daemonPid, { masters: before.masters + 5, slaves: before.slaves })
        for (const { pty } of running) await killed(pty)
        await settled(daemonPid, before)
        client.shutdown()
    })
})
