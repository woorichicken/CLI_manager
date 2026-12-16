import { test, expect, Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, activateSession, writeToTerminal, LaunchResult } from './helpers'

/**
 * T493 — a session the terminal host took down starts again from the Control API (2026-12-16). Terminal daemon on.
 *
 * The daemon is SIGKILLed; its sessions show «Press Enter to start a new shell here» and the API marks them
 * `hostLost`. `keys: ["enter"]` starts a new shell under the restarted daemon, under the session's history, the same
 * as Enter typed in the view (T405 7) — for a session on screen and one never shown. Before the fix the API answered
 * 409 `exited` and the only way was a click on the person's screen.
 *
 * Control: a shell the person ended with `exit` is not restarted by Enter in the view, and the API stays 409 `exited`.
 */

interface Discovery {
    url: string
    token: string
}

interface ApiSession {
    id: string
    state: string
    hostLost: boolean
    restarted?: boolean
}

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

function daemonPid(userDataDir: string): number | null {
    try {
        return Number(fs.readFileSync(path.join(userDataDir, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0]) || null
    } catch {
        return null
    }
}

function parentOf(pid: number): number {
    return Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)]).toString().trim())
}

async function waitForTerminals(page: Page, expected: number): Promise<void> {
    await page.waitForFunction(
        (n: number) => {
            const dbg = (window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug
            return Boolean(dbg && dbg.ids().length >= n)
        },
        expected,
        { timeout: 30_000 }
    )
}

test.describe('T493 Control API restarts a host-lost session (app, terminal daemon on)', () => {
    let ctx: LaunchResult | null = null
    const temps: string[] = []
    const leftovers: number[] = []

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = null
        for (const pid of leftovers.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* already gone */ }
        }
        for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    async function launch(sessions: Array<{ id: string; name: string }>) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t493-'))
        temps.push(dir)
        const home = path.join(dir, 'manager')
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T493WS', path: dir, sessions }], {
            settings: { keepSessionsAcrossRestarts: true, controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home, CODEX_HOME: path.join(dir, 'codex'), CLIMANAGER_TEST_PTY_DAEMON: '1' }
        })
        const discoveryPath = path.join(home, 'control-api.json')
        await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
        const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf-8')) as Discovery
        const api = async <T = ApiSession>(method: string, route: string, body?: unknown): Promise<{ status: number; json: T }> => {
            const res = await fetch(discovery.url + route, {
                method,
                headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't493' },
                body: body === undefined ? undefined : JSON.stringify(body)
            })
            const text = await res.text()
            return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
        }
        const tail = async (id: string): Promise<string> => (await api<{ lines: string[] }>('GET', `/v1/sessions/${id}/output?mode=tail&lines=200`)).json.lines.join('\n')
        await waitForTerminals(ctx.page, sessions.length)
        return { dir, api, tail }
    }

    test('keys ["enter"] starts a new shell under the restarted host, under the history — for a session on screen and one never shown', async () => {
        test.setTimeout(150_000)
        const ids = ['s-seen', 's-unseen']
        const { dir, api, tail } = await launch([{ id: 's-seen', name: 'seen' }, { id: 's-unseen', name: 'unseen' }])
        await activateSession(ctx!.page, 'seen')
        await expect.poll(() => daemonPid(ctx!.userDataDir), { timeout: 15_000 }).not.toBeNull()
        const first = daemonPid(ctx!.userDataDir)!
        leftovers.push(first)

        const oldShells = new Map<string, number>()
        for (const id of ids) {
            const pidFile = path.join(dir, `pid-${id}`)
            expect((await api('POST', `/v1/sessions/${id}/input`, { text: `echo T493-BEFORE; echo $$ > '${pidFile}'` })).status).toBe(200)
            await expect.poll(() => fs.existsSync(pidFile), { timeout: 15_000 }).toBe(true)
            oldShells.set(id, Number(fs.readFileSync(pidFile, 'utf8').trim()))
            fs.rmSync(pidFile)
            expect(parentOf(oldShells.get(id)!), `${id} runs in the terminal host`).toBe(first)
            expect((await api('GET', `/v1/sessions/${id}`)).json.hostLost).toBe(false)
        }

        process.kill(first, 'SIGKILL')
        for (const id of ids) {
            await expect.poll(async () => (await api('GET', `/v1/sessions/${id}`)).json, { timeout: 20_000 }).toMatchObject({ state: 'exited', hostLost: true })
            await expect.poll(() => tail(id), { timeout: 10_000 }).toContain('Press Enter to start a new shell here')
        }
        const listed = (await api<ApiSession[] | { sessions: ApiSession[] }>('GET', '/v1/sessions?scope=all')).json
        const rows = Array.isArray(listed) ? listed : listed.sessions
        expect(rows.filter((s) => ids.includes(s.id)).every((s) => s.hostLost), 'the list tells them apart too').toBe(true)
        await expect.poll(() => { const d = daemonPid(ctx!.userDataDir); return d !== null && d !== first }, { timeout: 15_000 }).toBe(true)
        const second = daemonPid(ctx!.userDataDir)!
        leftovers.push(second)

        const refused = await api<{ error?: { code?: string } }>('POST', '/v1/sessions/s-seen/input', { text: 'echo dropped' })
        expect(refused.status, 'text is refused, not dropped').toBe(409)
        expect(JSON.stringify(refused.json)).toContain('host_lost')

        for (const id of ids) {
            const restarted = await api('POST', `/v1/sessions/${id}/input`, { keys: ['enter'] })
            expect(restarted.status, JSON.stringify(restarted.json)).toBe(200)
            expect(restarted.json).toMatchObject({ id, restarted: true, hostLost: false })
            expect(restarted.json.state).not.toBe('exited')

            const pidFile = path.join(dir, `pid-${id}`)
            expect((await api('POST', `/v1/sessions/${id}/input`, { text: `echo $$ > '${pidFile}'; echo T493-AFTER-$((2+3))` })).status).toBe(200)
            await expect.poll(() => tail(id), { timeout: 15_000 }).toMatch(/^T493-AFTER-5$/m)
            const newShell = Number(fs.readFileSync(pidFile, 'utf8').trim())
            leftovers.push(newShell)
            expect(newShell).not.toBe(oldShells.get(id))
            expect(alive(newShell)).toBe(true)
            expect(parentOf(newShell), `${id}: the new shell lives in the restarted host`).toBe(second)
            const text = await tail(id)
            expect(text.indexOf('T493-BEFORE'), `${id}: the history is still above`).toBeGreaterThanOrEqual(0)
            expect(text.indexOf('T493-BEFORE')).toBeLessThan(text.search(/^T493-AFTER-5$/m))
            expect(text.match(/dropped/g) ?? [], 'the refused text never reached a shell').toHaveLength(0)
        }
        expect((await api('GET', '/v1/sessions/s-seen')).json.hostLost).toBe(false)
    })

    test('control: a shell ended with exit is not restarted by Enter in the view, and the API stays 409 exited', async () => {
        test.setTimeout(90_000)
        const { api } = await launch([{ id: 's-exit', name: 'exit' }])
        await activateSession(ctx!.page, 'exit')
        await expect.poll(() => daemonPid(ctx!.userDataDir), { timeout: 15_000 }).not.toBeNull()
        leftovers.push(daemonPid(ctx!.userDataDir)!)
        expect((await api('POST', '/v1/sessions/s-exit/input', { text: 'exit' })).status).toBe(200)
        await expect.poll(async () => (await api('GET', '/v1/sessions/s-exit')).json, { timeout: 15_000 }).toMatchObject({ state: 'exited', hostLost: false })

        await writeToTerminal(ctx!.page, 's-exit', '\r')
        await new Promise((resolve) => setTimeout(resolve, 2_000))
        expect((await api('GET', '/v1/sessions/s-exit')).json, 'Enter in the view started nothing').toMatchObject({ state: 'exited', hostLost: false })

        const res = await api<{ error?: { code?: string } }>('POST', '/v1/sessions/s-exit/input', { keys: ['enter'] })
        expect(res.status).toBe(409)
        expect(JSON.stringify(res.json)).toContain('exited')
    })
})
