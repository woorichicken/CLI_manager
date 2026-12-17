import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawn } from 'child_process'
import { ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { APP_ROOT, closeApp, launchAppWithWorkspaces, resizeMainWindow, waitForBufferText, writeToTerminal, type LaunchResult } from './helpers'

/**
 * T519 — fb-1217 (T513 on the folder runner): with a deep TMPDIR (a job's own `<job>/.tmp`) the socket moved out of a
 * long user data folder was still too long for macOS (103 bytes), the daemon could not listen, and every terminal fell
 * back into the app. The socket now goes to a private folder under /tmp when the temp directory is too deep.
 */

const SOCKET_LIMIT = 103
const realTmp = os.tmpdir()
const savedTmp = process.env.TMPDIR

function deepFolder(): string {
    const base = fs.mkdtempSync(path.join(realTmp, 't519-'))
    const deep = path.join(base, 'a-folder-runner-job-like-fb1217-w2-new5-d20e2eca-261217-033820', '.tmp')
    fs.mkdirSync(deep, { recursive: true })
    return deep
}

let ctx: LaunchResult | null = null
const made: string[] = []
const daemons: number[] = []
test.afterEach(async () => {
    if (savedTmp === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = savedTmp
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const pid of daemons.splice(0)) {
        try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
    }
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

test.describe('T519 unit: where the daemon socket goes', () => {
    test('a short user data folder keeps its socket inside', () => {
        const paths = ptyDaemonPaths('/Users/me/Library/Application Support/CLI Manager')
        expect(paths.socket.startsWith('/Users/me/Library/Application Support/CLI Manager/pty-daemon/')).toBe(true)
    })

    test('a long user data folder moves the socket to the temp directory as before when that fits', () => {
        process.env.TMPDIR = '/var/folders/ab/cd/T'
        const paths = ptyDaemonPaths(`/Users/me/${'long-folder-name/'.repeat(6)}userdata`)
        expect(path.dirname(path.dirname(paths.socket))).toBe('/var/folders/ab/cd/T')
        expect(Buffer.byteLength(paths.socket)).toBeLessThanOrEqual(SOCKET_LIMIT)
    })

    test('a temp directory too deep for a socket name: a private folder under /tmp, still within the limit', () => {
        const deep = deepFolder()
        made.push(path.dirname(path.dirname(deep)))
        process.env.TMPDIR = deep
        const userData = fs.mkdtempSync(path.join(deep, 'climanger-test-'))
        const paths = ptyDaemonPaths(userData)
        expect(Buffer.byteLength(paths.socket), paths.socket).toBeLessThanOrEqual(SOCKET_LIMIT)
        const uid = typeof process.getuid === 'function' ? process.getuid() : 0
        expect(path.basename(path.dirname(paths.socket))).toMatch(new RegExp(`^climanager-pty-${uid}-[0-9a-f]{12}$`))
        expect(path.dirname(path.dirname(paths.socket))).toBe('/tmp')
        expect(paths.dir).toBe(path.join(userData, 'pty-daemon'))
        expect(ptyDaemonPaths(userData).socket).toBe(paths.socket)
        const other = fs.mkdtempSync(path.join(deep, 'climanger-test-'))
        expect(ptyDaemonPaths(other).socket).not.toBe(paths.socket)
    })

    test('the /tmp folder name is not worked out from the path alone: a private salt beside the daemon folder decides it', () => {
        const deep = deepFolder()
        made.push(path.dirname(path.dirname(deep)))
        process.env.TMPDIR = deep
        const userData = fs.mkdtempSync(path.join(deep, 'climanger-test-'))
        const first = ptyDaemonPaths(userData).socket
        const salt = path.join(userData, 'pty-socket-salt')
        expect(fs.statSync(salt).mode & 0o777).toBe(0o600)
        expect(fs.readFileSync(salt, 'utf8').trim()).toMatch(/^[0-9a-f]{32}$/)
        fs.mkdirSync(path.join(userData, 'pty-daemon'), { recursive: true, mode: 0o700 })
        fs.writeFileSync(path.join(userData, 'pty-daemon', 'token'), 'x', { mode: 0o600 })
        fs.rmSync(path.join(userData, 'pty-daemon'), { recursive: true, force: true })
        expect(ptyDaemonPaths(userData).socket, 'a removed daemon folder keeps the name').toBe(first)
        fs.rmSync(salt)
        expect(ptyDaemonPaths(userData).socket, 'another salt, another name for the same path').not.toBe(first)
    })
})

test.describe('T519 unit: the salt is published whole (daemon-path review, 37d25d19)', () => {
    function deepUserData(): string {
        const deep = deepFolder()
        made.push(path.dirname(path.dirname(deep)))
        process.env.TMPDIR = deep
        return fs.mkdtempSync(path.join(deep, 'climanger-test-'))
    }

    test('a salt file caught between its making and its writing (empty) is never used as the salt', () => {
        const userData = deepUserData()
        fs.writeFileSync(path.join(userData, 'pty-socket-salt'), '', { mode: 0o600 })
        const socket = ptyDaemonPaths(userData).socket
        expect(socket.startsWith('/tmp/climanager-pty-'), socket).toBe(false)
        expect(fs.readFileSync(path.join(userData, 'pty-socket-salt'), 'utf8'), 'left as it was, not replaced').toBe('')
    })

    test('a salt that is a link or readable by others is refused, not followed or replaced', () => {
        const userData = deepUserData()
        const elsewhere = path.join(path.dirname(userData), 'their-salt')
        fs.writeFileSync(elsewhere, 'a'.repeat(32) + '\n', { mode: 0o600 })
        fs.symlinkSync(elsewhere, path.join(userData, 'pty-socket-salt'))
        expect(ptyDaemonPaths(userData).socket.startsWith('/tmp/climanager-pty-')).toBe(false)
        const open = deepUserData()
        fs.writeFileSync(path.join(open, 'pty-socket-salt'), 'b'.repeat(32) + '\n', { mode: 0o644 })
        fs.chmodSync(path.join(open, 'pty-socket-salt'), 0o644)
        expect(ptyDaemonPaths(open).socket.startsWith('/tmp/climanager-pty-')).toBe(false)
    })

    test('processes starting together all reach the one address the stored salt gives, and leave no drafts', async () => {
        test.setTimeout(120_000)
        const userData = deepUserData()
        const work = fs.mkdtempSync(path.join(realTmp, 't519-procs-'))
        made.push(work)
        const bundle = path.join(work, 'client.cjs')
        const esbuild = require(require.resolve('esbuild', { paths: [require.resolve('vite')] }))
        esbuild.buildSync({ entryPoints: [path.join(APP_ROOT, 'src/main/ptyDaemon/PtyDaemonClient.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: bundle, logLevel: 'silent' })
        const runner = path.join(work, 'paths.cjs')
        fs.writeFileSync(runner, `const fs = require('fs')
const { ptyDaemonPaths } = require(${JSON.stringify(bundle)})
const [userData, go] = process.argv.slice(2)
while (!fs.existsSync(go)) {}
process.stdout.write(ptyDaemonPaths(userData).socket)
`)
        const ROUNDS = 12
        const PROCESSES = 8
        for (let round = 0; round < ROUNDS; round++) {
            const data = path.join(userData, `round-${round}`)
            fs.mkdirSync(data, { mode: 0o700 })
            const go = path.join(work, `go-${round}`)
            const answers = Array.from({ length: PROCESSES }, () => new Promise<string>((resolve, reject) => {
                const child = spawn(process.execPath, [runner, data, go], { env: { ...process.env, TMPDIR: process.env.TMPDIR } })
                let out = ''
                child.stdout.on('data', (chunk) => (out += chunk))
                child.on('error', reject)
                child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(`exit ${code}`))))
            }))
            await new Promise((resolve) => setTimeout(resolve, 300))
            fs.writeFileSync(go, '')
            const got = await Promise.all(answers)
            expect(new Set(got).size, `round ${round}: ${got.join(' | ')}`).toBe(1)
            expect(got[0].startsWith('/tmp/climanager-pty-')).toBe(true)
            expect(ptyDaemonPaths(data).socket, 'the stored salt gives the same address').toBe(got[0])
            expect(fs.readdirSync(data).filter((name) => name.endsWith('.tmp'))).toEqual([])
        }
    })
})

test('T519 app: with a deep TMPDIR the terminal still runs in the daemon', async () => {
    test.setTimeout(120_000)
    const deep = deepFolder()
    made.push(path.dirname(path.dirname(deep)))
    process.env.TMPDIR = deep
    ctx = await launchAppWithWorkspaces([{ id: 'w-t519', name: 'T519', path: realTmp, sessions: [{ id: 't519-shell', name: 'T519 Shell' }] }], {
        settings: { keepSessionsAcrossRestarts: true }
    })
    const { app, page, userDataDir } = ctx
    expect(userDataDir.startsWith(deep)).toBe(true)
    await resizeMainWindow(app, 1100, 760)
    const pidFile = path.join(userDataDir, 'pty-daemon', 'daemon.pid')
    await expect.poll(() => fs.existsSync(pidFile), { timeout: 30_000 }).toBe(true)
    const daemon = Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0])
    daemons.push(daemon)
    const socket = ptyDaemonPaths(userDataDir).socket
    expect(Buffer.byteLength(socket)).toBeLessThanOrEqual(SOCKET_LIMIT)
    await expect.poll(() => fs.existsSync(socket), { timeout: 10_000 }).toBe(true)
    expect(fs.statSync(path.dirname(socket)).mode & 0o777).toBe(0o700)
    const shellPidFile = path.join(path.dirname(deep), 'shell-pid')
    await writeToTerminal(page, 't519-shell', `echo $PPID > '${shellPidFile}'; echo T519-READY-$((1+1))\r`)
    await waitForBufferText(page, 't519-shell', 'T519-READY-2', 20_000)
    expect(Number(fs.readFileSync(shellPidFile, 'utf8').trim())).toBe(daemon)
    made.push(path.dirname(socket))
})
