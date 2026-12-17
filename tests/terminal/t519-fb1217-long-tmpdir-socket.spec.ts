import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, waitForBufferText, writeToTerminal, type LaunchResult } from './helpers'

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
        fs.rmSync(path.join(userData, 'pty-daemon'), { recursive: true, force: true })
        expect(ptyDaemonPaths(userData).socket, 'a removed daemon folder keeps the name').toBe(first)
        fs.rmSync(salt)
        expect(ptyDaemonPaths(userData).socket, 'another salt, another name for the same path').not.toBe(first)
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
