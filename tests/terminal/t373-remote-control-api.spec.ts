import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, LaunchResult, chooseSidebarView } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { shQuote } from '../../src/shared/remoteSession'
import { remoteForwardSpec } from '../../src/main/RemoteApiBridge'

/**
 * T373 — a remote session drives the app's Control API like a local one (decision 0005 amended 2026-12-06).
 *
 * The fake host runs on this Mac, so the forwarded port is the app's own: what the bridge sets up
 * (`ssh -O forward -R`, the host's ~/.climanager/control-api.json) is checked in the fake ssh's log and
 * the fake HOME, and a program in the remote pane reads that file and calls the API for real — with
 * its own CLIMANAGER_SESSION_ID as X-Caller-Session, as `clim` does.
 */

interface Discovery { url: string; token: string }

const CALLER = [
    "const fs = require('fs')",
    "const d = JSON.parse(fs.readFileSync(process.env.HOME + '/.climanager/control-api.json', 'utf8'))",
    "fetch(d.url + '/v1/sessions', { headers: { Authorization: 'Bearer ' + d.token, 'X-Caller-Session': process.env.CLIMANAGER_SESSION_ID || '' } })",
    "  .then(async (r) => fs.writeFileSync(process.argv[2], JSON.stringify({ status: r.status, ids: (await r.json()).map((s) => s.id), caller: process.env.CLIMANAGER_SESSION_ID })))",
    "  .catch((e) => fs.writeFileSync(process.argv[2], JSON.stringify({ error: String(e) })))"
].join('\n')

test.describe('T373 remote Control API', () => {
    let ctx: LaunchResult | undefined
    const temps: string[] = []
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
    })

    test('the host gets the forward and a discovery file; a program there lists the sessions as its own session; off takes both away', async () => {
        test.setTimeout(90_000)
        const box: Sandbox = sandbox()
        temps.push(box.root)
        const apiHome = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t373-api-'))
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t373-ws-'))
        temps.push(apiHome, folder)
        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-t373', name: 'T373 project', path: folder, sessions: [] }],
            {
                settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
                env: { CLIMANAGER_HOME: apiHome, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') },
                noTerminals: true
            }
        )
        const { page } = ctx
        await chooseSidebarView(page, 'list')
        const appFile = path.join(apiHome, 'control-api.json')
        await expect.poll(() => fs.existsSync(appFile), { timeout: 15_000 }).toBe(true)
        const app = JSON.parse(fs.readFileSync(appFile, 'utf-8')) as Discovery
        const port = Number(new URL(app.url).port)
        const api = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> => {
            const res = await fetch(app.url + route, {
                method,
                headers: { Authorization: `Bearer ${app.token}`, 'Content-Type': 'application/json' },
                body: body === undefined ? undefined : JSON.stringify(body)
            })
            const text = await res.text()
            return { status: res.status, json: text ? JSON.parse(text) : null }
        }

        const hostFile = path.join(box.home, '.climanager', 'control-api.json')
        const out = path.join(box.root, 'caller.json')
        const script = path.join(box.root, 'caller.cjs')
        fs.writeFileSync(script, CALLER)
        const command = `while [ ! -f "$HOME/.climanager/control-api.json" ]; do sleep 0.2; done; ${shQuote(process.execPath)} ${shQuote(script)} ${shQuote(out)}`
        const opened = await api('POST', '/v1/sessions', { path: folder, host: 'fakehost', command, name: 'T373 remote', focus: true })
        expect(opened.status).toBe(200)
        const id = opened.json.session.id as string
        await expect(page.locator(`[data-session-item="${id}"] [data-session-host]`)).toHaveAttribute('data-remote-state', 'connected', { timeout: 15_000 })

        await expect.poll(() => fs.existsSync(hostFile), { timeout: 15_000 }).toBe(true)
        expect(fs.readFileSync(box.log, 'utf8')).toContain(`ssh-O forward ${remoteForwardSpec(port)} fakehost`)
        const onHost = JSON.parse(fs.readFileSync(hostFile, 'utf-8'))
        expect(onHost.url).toBe(`http://127.0.0.1:${port}`)
        expect(onHost.mcpUrl).toBe(`http://127.0.0.1:${port}/mcp`)
        expect(onHost.token).toBe(app.token)
        expect(typeof onHost.remoteFrom).toBe('string')
        expect(fs.statSync(hostFile).mode & 0o777).toBe(0o600)

        await expect.poll(() => fs.existsSync(out), { timeout: 15_000 }).toBe(true)
        const called = JSON.parse(fs.readFileSync(out, 'utf-8'))
        expect(called.error).toBeUndefined()
        expect(called.status).toBe(200)
        expect(called.caller).toBe(id)
        expect(called.ids).toContain(id)

        await page.evaluate(() => (window as any).api.setControlApi({ enabled: false, port: 0 }))
        await expect.poll(() => fs.existsSync(hostFile), { timeout: 15_000 }).toBe(false)
        expect(fs.readFileSync(box.log, 'utf8')).toContain(`ssh-O cancel ${remoteForwardSpec(port)} fakehost`)
    })
})
