import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import net from 'net'
import { execFileSync } from 'child_process'
import { launchAppWithWorkspaces, closeApp, termText, writeToTerminal, LaunchResult, APP_ROOT, SeedSession } from './helpers'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'

/**
 * T413 — the terminal daemon (decision 0023) in the app, against the cross review of 384feb17 (2026-12-06).
 *
 *  R1  an endpoint that accepts but never answers hello (a hung daemon, or anything else on the socket) must not hold
 *      every terminal back at start — with the switch off too, since the app always asks the daemon once.
 *  R2  a taken-over agent session is not «still restoring» for ever: Connect/Resume works in it after the restart.
 *  R3  a Codex taken over before its first message is still watched: the conversation it starts is saved.
 *  R8  a spawn whose answer comes too late is not doubled: the app's fallback shell is the only shell for the session.
 *  R9  a session deleted while its pty is still starting leaves no shell behind in the daemon.
 *
 * Delays are made with SIGSTOP on the daemon process, so the code under test needs no test hook.
 */

const CONVERSATION_A = '11111111-2222-4333-8444-555555555555'
const CONVERSATION_B = '11111111-2222-4333-8444-666666666666'
const CODEX_ID = '00000000-0000-4000-8000-000000375003'

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const daemonEntry = path.join(APP_ROOT, 'out/main/ptyDaemon.js')

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

/**
 * Stops the daemon and makes sure it stays stopped. Right after a pty starts, the kernel continues it again (a
 * spawn-helper leaving the daemon's orphaned process group sends SIGCONT — seen: a spawn logged 42 ms after SIGSTOP),
 * so the stop is repeated until `ps` shows it held for a moment.
 */
async function stopDaemon(pid: number): Promise<void> {
    for (let attempt = 0; attempt < 20; attempt++) {
        process.kill(pid, 'SIGSTOP')
        await new Promise((resolve) => setTimeout(resolve, 150))
        if (execFileSync('ps', ['-o', 'stat=', '-p', String(pid)]).toString().includes('T')) {
            await new Promise((resolve) => setTimeout(resolve, 150))
            if (execFileSync('ps', ['-o', 'stat=', '-p', String(pid)]).toString().includes('T')) return
        }
    }
    throw new Error(`daemon ${pid} would not stay stopped`)
}

function daemonPidOf(userDataDir: string): number {
    return Number(fs.readFileSync(path.join(userDataDir, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0])
}

interface Home { root: string; project: string; bin: string; env: Record<string, string> }

/** A private HOME (no person's .zshrc), CODEX_HOME, CLAUDE_CONFIG_DIR and a bin folder first on PATH. */
function home(): Home {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t413-'))
    const dirs = { home: path.join(root, 'home'), project: path.join(root, 'project'), bin: path.join(root, 'bin'), codex: path.join(root, 'codex'), claude: path.join(root, 'claude'), manager: path.join(root, 'manager') }
    for (const dir of Object.values(dirs)) fs.mkdirSync(dir)
    // The login shell's path_helper (/etc/zprofile) moves /opt/homebrew/bin ahead of the fake bin; put it back first,
    // or the real codex starts instead of the fake (seen on the first run).
    fs.writeFileSync(path.join(dirs.home, '.zshrc'), `export PATH='${dirs.bin}':"$PATH"\n`)
    return {
        root,
        project: fs.realpathSync(dirs.project),
        bin: dirs.bin,
        env: {
            HOME: dirs.home, ZDOTDIR: dirs.home, SHELL: '/bin/zsh', CODEX_HOME: dirs.codex, CLAUDE_CONFIG_DIR: dirs.claude,
            CLIMANAGER_HOME: dirs.manager, PATH: `${dirs.bin}:${process.env.PATH}`
        }
    }
}

async function api(h: Home, method: string, route: string, body?: unknown): Promise<{ status: number; body: any }> {
    const discovery = JSON.parse(fs.readFileSync(path.join(h.env.CLIMANAGER_HOME, 'control-api.json'), 'utf8'))
    const response = await fetch(discovery.url + route, {
        method,
        headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: response.status, body: await response.json().catch(() => null) }
}

test.describe('T413 pty daemon review fixes (app)', () => {
    let ctx: LaunchResult | null = null
    let relaunched: ElectronApplication | null = null
    const temps: string[] = []
    const leftovers: number[] = []
    const servers: net.Server[] = []

    test.afterEach(async () => {
        for (const pid of leftovers) {
            try {
                process.kill(pid, 'SIGCONT')
            } catch { /* gone */ }
        }
        if (relaunched) await relaunched.close().catch(() => undefined)
        relaunched = null
        if (ctx) await closeApp(ctx)
        ctx = null
        for (const server of servers.splice(0)) server.close()
        for (const pid of leftovers.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    async function launch(h: Home, sessions: SeedSession[], keep = true): Promise<LaunchResult> {
        temps.push(h.root)
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T413WS', path: h.project, sessions }], {
            settings: { keepSessionsAcrossRestarts: keep, controlApi: { enabled: true, port: 0 } },
            env: h.env
        })
        return ctx
    }

    async function killApp(): Promise<string> {
        const userDataDir = ctx!.userDataDir
        const proc = ctx!.app.process()
        const exited = new Promise((resolve) => proc.once('exit', resolve))
        proc.kill('SIGKILL')
        await exited
        temps.push(userDataDir)
        ctx!.userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t413-unused-'))
        temps.push(ctx!.userDataDir)
        return userDataDir
    }

    async function relaunch(h: Home, userDataDir: string): Promise<Page> {
        relaunched = await electron.launch({
            args: [path.join(APP_ROOT, 'out/main/index.js')],
            env: { ...process.env, CLIMANGER_TEST_USERDATA: userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1', ...h.env } as Record<string, string>
        })
        const page = await relaunched.firstWindow()
        await page.waitForFunction(() => Boolean((window as unknown as { __termDebug?: unknown }).__termDebug), undefined, { timeout: 30_000 })
        return page
    }

    test('R1: a socket that never answers hello does not hold terminals back at start (switch off)', async () => {
        const h = home()
        // The switch-off path even when the suite runs with every pty in the daemon (CLIMANAGER_TEST_PTY_DAEMON=1).
        h.env.CLIMANAGER_TEST_PTY_DAEMON = '0'
        await launch(h, [{ id: 's-r1', name: 'r1' }], false)
        const userDataDir = await killApp()
        // Something sits on the daemon's endpoint and never says hello (a hung daemon would look the same).
        const paths = ptyDaemonPaths(userDataDir)
        fs.mkdirSync(path.dirname(paths.socket), { recursive: true, mode: 0o700 })
        fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
        fs.writeFileSync(paths.token, 'f'.repeat(64) + '\n', { mode: 0o600 })
        const server = net.createServer((socket) => socket.on('error', () => undefined))
        await new Promise<void>((resolve) => server.listen(paths.socket, resolve))
        servers.push(server)
        const page = await relaunch(h, userDataDir)
        await page.waitForFunction(() => ((window as unknown as { __termDebug: { ids: () => string[] } }).__termDebug.ids().length >= 1), undefined, { timeout: 30_000 })
        // The shell's prompt first: input typed before the pty exists goes nowhere (the old build never got here).
        await expect.poll(() => termText(page, 's-r1'), { timeout: 15_000, message: 'the shell starts' }).toMatch(/%\s*$/m)
        await writeToTerminal(page, 's-r1', 'echo T413-R1-$((6*7))\r')
        await expect.poll(() => termText(page, 's-r1'), { timeout: 15_000, message: 'the shell starts and answers' }).toContain('T413-R1-42')
    })

    test('R2: a taken-over agent session lets Connect/Resume in after the restart', async () => {
        const h = home()
        // A fake `claude` so the restart's resume command runs nothing real.
        fs.writeFileSync(path.join(h.bin, 'claude'), '#!/bin/sh\necho "FAKE-CLAUDE $*"\n', { mode: 0o755 })
        const slug = h.project.replace(/[^A-Za-z0-9]/g, '-')
        const projectDir = path.join(h.env.CLAUDE_CONFIG_DIR, 'projects', slug)
        fs.mkdirSync(projectDir, { recursive: true })
        for (const id of [CONVERSATION_A, CONVERSATION_B]) fs.copyFileSync(path.join(__dirname, 'fixtures/transcripts/claude/tools.jsonl'), path.join(projectDir, `${id}.jsonl`))
        await launch(h, [{ id: 's-r2', name: 'r2', cliToolName: 'claude', cliSessionId: CONVERSATION_A, cliCommand: 'claude' }])
        await expect.poll(() => termText(ctx!.page, 's-r2'), { timeout: 20_000, message: 'the first run resumes once' }).toContain(`FAKE-CLAUDE --resume ${CONVERSATION_A}`)
        leftovers.push(daemonPidOf(ctx!.userDataDir))
        const userDataDir = await killApp()
        const page = await relaunch(h, userDataDir)
        await expect.poll(() => termText(page, 's-r2'), { timeout: 20_000 }).toContain('FAKE-CLAUDE')
        await page.waitForTimeout(1500)
        const text = await termText(page, 's-r2')
        expect(text.split(`FAKE-CLAUDE --resume ${CONVERSATION_A}`).length - 1, 'nothing typed again').toBe(1)
        const response = await page.evaluate(([id, conversation]) => (window as any).api.connectAgentConversation(id, { agent: 'claude', id: conversation, resume: true }), ['s-r2', CONVERSATION_B])
        expect(JSON.stringify(response), 'not stuck as «restoration is still preparing»').not.toContain('restoration is still preparing')
    })

    test('R3: a Codex taken over before its first message still gets its conversation saved', async () => {
        const h = home()
        const started = path.join(h.root, 'codex-started')
        // Writes its rollout on the first line it reads, as Codex does with the first message, and keeps it open.
        fs.writeFileSync(path.join(h.bin, 'codex'), [
            `#!${process.execPath}`,
            "const fs = require('fs'), path = require('path')",
            'const at = new Date(), p = (n) => String(n).padStart(2, "0")',
            `fs.writeFileSync(${JSON.stringify(started)}, String(process.pid))`,
            "process.stdout.write('CODEX-READY> ')",
            'process.stdin.setRawMode(true); process.stdin.resume()',
            "let line = ''",
            "process.stdin.on('data', (d) => {",
            "  line += String(d)",
            "  if (!/[\\r\\n]/.test(line)) return",
            "  const dir = path.join(process.env.CODEX_HOME, 'sessions', String(at.getFullYear()), p(at.getMonth() + 1), p(at.getDate()))",
            '  fs.mkdirSync(dir, { recursive: true })',
            `  const file = path.join(dir, 'rollout-${CODEX_ID}.jsonl')`,
            `  fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { id: '${CODEX_ID}', timestamp: at.toISOString(), cwd: process.cwd(), source: 'cli', originator: 'codex-tui' } }) + '\\n')`,
            "  globalThis.held = fs.openSync(file, 'r')",
            "  process.stdout.write('\\r\\nCODEX-GOT-FIRST\\r\\n')",
            "  line = ''",
            '})'
        ].join('\n'), { mode: 0o755 })
        await launch(h, [{ id: 's-r3', name: 'r3', initialCommand: 'codex' }])
        await expect.poll(() => termText(ctx!.page, 's-r3'), { timeout: 20_000 }).toContain('CODEX-READY>')
        leftovers.push(daemonPidOf(ctx!.userDataDir))
        const userDataDir = await killApp()
        const page = await relaunch(h, userDataDir)
        await expect.poll(() => termText(page, 's-r3'), { timeout: 20_000 }).toContain('CODEX-READY>')
        await page.waitForTimeout(1500)
        await writeToTerminal(page, 's-r3', 'first message\r')
        await expect.poll(() => termText(page, 's-r3'), { timeout: 10_000 }).toContain('CODEX-GOT-FIRST')
        const saved = (): unknown => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).workspaces.flatMap((w: any) => w.sessions).find((s: any) => s.id === 's-r3')
        await expect.poll(saved, { timeout: 30_000, message: 'the conversation the taken-over Codex started is saved' }).toMatchObject({ cliToolName: 'codex', cliSessionId: CODEX_ID })
    })

    test('R8: a spawn whose answer comes after the timeout leaves one shell for the session, not two', async () => {
        const h = home()
        await launch(h, [{ id: 's-anchor', name: 'anchor' }])
        await expect.poll(() => fs.existsSync(path.join(ctx!.userDataDir, 'pty-daemon', 'daemon.pid')), { timeout: 15_000 }).toBe(true)
        const daemonPid = daemonPidOf(ctx!.userDataDir)
        leftovers.push(daemonPid)
        const paths = ptyDaemonPaths(ctx!.userDataDir)
        await stopDaemon(daemonPid)
        const opened = api(h, 'POST', '/v1/sessions', { path: h.project, name: 'T413R8' })
        // Past the client's 10 s request timeout: the app falls back to a shell of its own.
        await new Promise((resolve) => setTimeout(resolve, 12_000))
        process.kill(daemonPid, 'SIGCONT')
        const answer = await opened
        const id: string = answer.body?.session?.id ?? answer.body?.id
        expect(id, JSON.stringify(answer.body)).toBeTruthy()
        await new Promise((resolve) => setTimeout(resolve, 3000))
        const probe = new PtyDaemonClient(paths, { execPath: electronBinary, entry: daemonEntry })
        const listed = (await probe.list()) ?? []
        probe.disconnect()
        const inDaemon = listed.filter((t) => t.id === id && !t.exited)
        const owner = await ctx!.app.evaluate((_e, sessionId) => (globalThis as any).__ptyOwnerForTest?.(sessionId) ?? null, id).catch(() => null)
        test.info().annotations.push({ type: 'r8', description: JSON.stringify({ inDaemon: inDaemon.length, owner }) })
        // The app's own shell runs the session (the daemon did not answer in time); the late daemon one must be gone.
        expect(inDaemon, 'no second shell for the session left in the daemon').toEqual([])
    })

    test('R9: a session deleted while its pty is still starting leaves no shell in the daemon', async () => {
        const h = home()
        await launch(h, [{ id: 's-anchor', name: 'anchor' }])
        await expect.poll(() => fs.existsSync(path.join(ctx!.userDataDir, 'pty-daemon', 'daemon.pid')), { timeout: 15_000 }).toBe(true)
        const daemonPid = daemonPidOf(ctx!.userDataDir)
        leftovers.push(daemonPid)
        const paths = ptyDaemonPaths(ctx!.userDataDir)
        await stopDaemon(daemonPid)
        const stoppedAt = new Date().toISOString()
        const opened = api(h, 'POST', '/v1/sessions', { path: h.project, name: 'T413R9' })
        // The session exists in the app (the sidebar shows it) while its spawn waits on the stopped daemon.
        let id = ''
        await expect.poll(async () => {
            const listed = await api(h, 'GET', '/v1/sessions')
            const sessions: any[] = listed.body?.sessions ?? listed.body ?? []
            id = sessions.find((s) => s.name === 'T413R9')?.id ?? ''
            return id
        }, { timeout: 8_000 }).not.toBe('')
        // Let the window ask for its terminal: the start is then waiting on the stopped daemon.
        await new Promise((resolve) => setTimeout(resolve, 2000))
        const deleted = await api(h, 'DELETE', `/v1/sessions/${id}`)
        expect(deleted.status, JSON.stringify(deleted.body)).toBeLessThan(300)
        process.kill(daemonPid, 'SIGCONT')
        await opened.catch(() => undefined)
        await new Promise((resolve) => setTimeout(resolve, 3000))
        const probe = new PtyDaemonClient(paths, { execPath: electronBinary, entry: daemonEntry })
        const listed = (await probe.list()) ?? []
        probe.disconnect()
        test.info().annotations.push({ type: 'r9-daemon-log', description: JSON.stringify({ daemonPid, stoppedAt, id, listed, log: fs.readFileSync(paths.log, 'utf8').split('\n').slice(-12) }) })
        expect(listed.filter((t) => t.id === id && !t.exited), 'the deleted session has no shell in the daemon').toEqual([])
    })
})
