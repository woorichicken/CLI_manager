import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, type LaunchResult } from './helpers'

const LEAD = 'a8580000-0000-4000-8000-000000000001'

async function withOwnedSessions(run: (owned: Awaited<ReturnType<typeof connect>>) => Promise<void>): Promise<void> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t858-'))
    let ctx: LaunchResult | undefined
    try {
        ctx = await launchAppWithWorkspaces([{ id: 'ws-858', name: 'T858WS', sessions: [{ id: LEAD, name: 'lead' }] }], {
            env: { CLIMANAGER_HOME: home },
            settings: { controlApi: { enabled: true, port: 0 } }
        })
        await run(await connect(ctx, home))
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
}

async function connect(ctx: LaunchResult, home: string) {
    const discovery = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(discovery), { timeout: 30_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(discovery, 'utf8'))
    const api = async (method: string, route: string, body?: unknown) => {
        const response = await fetch(`${url}/v1${route}`, {
            method,
            headers: { Authorization: `Bearer ${token}`, 'X-Caller-Session': LEAD, 'Content-Type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined
        })
        return { status: response.status, body: await response.json() }
    }
    const openAnswered = async (name: string) => {
        const replies = path.join(home, `${name}.replies`)
        const opened = await api('POST', '/sessions', {
            path: REPO_ROOT, name, role: 'work',
            command: `node ${path.join(REPO_ROOT, 'tests/terminal/fixtures/query-tui.cjs')} ${replies}`
        })
        expect(opened.status).toBe(200)
        await expect.poll(() => fs.existsSync(replies) ? fs.readFileSync(replies, 'utf8') : '', { timeout: 30_000 })
            .toContain('\x1b[?1007;0$y')
        const route = `/sessions/${opened.body.session.id}`
        await expect.poll(async () => (await api('GET', route)).body.state, { timeout: 30_000 }).toBe('idle')
        return { id: opened.body.session.id as string, route, replies }
    }
    const expectInput = async (session: Awaited<ReturnType<typeof openAnswered>>, sent: string, send: () => Promise<void>) => {
        // The startup replies already contain ESC. Check only bytes appended by this action.
        const offset = fs.statSync(session.replies).size
        await send()
        await expect.poll(() => fs.readFileSync(session.replies).subarray(offset).toString()).toBe(sent)
        await expect.poll(async () => (await api('GET', session.route)).body.state, { timeout: 30_000 }).toBe('idle')
    }
    const pressKey = async (name: string, key: string, sent: string) => {
        const session = await openAnswered(name)
        await ctx.page.getByText(name, { exact: true }).first().click()
        await ctx.page.locator('.xterm-helper-textarea:visible').focus()
        await expectInput(session, sent, () => ctx.page.keyboard.press(key))
        return session
    }
    const close = async (session: { route: string }) => {
        const response = await api('POST', `${session.route}/close-owned-work`, {})
        return response.status === 409 ? response.body.error.code as string : response.status
    }
    return { ctx, api, openAnswered, pressKey, expectInput, close }
}

test('T858 the terminal answering an agent\'s startup queries keeps its session closable; a key press does not', () =>
    withOwnedSessions(async ({ openAnswered, pressKey, close }) => {
        expect(await close(await openAnswered('untouched'))).toBe(200)
        expect(await close(await pressKey('pressed', 'ArrowUp', '\x1b[A'))).toBe('unsafe_close')
    }))

test('T859 Escape prevents closing even after more direct input', () =>
    withOwnedSessions(async ({ ctx, pressKey, expectInput, close }) => {
        expect(await close(await pressKey('escaped', 'Escape', '\x1b'))).toBe('unsafe_close')

        const lettered = await pressKey('lettered', 'Escape', '\x1b')
        await expectInput(lettered, 'P', () => ctx.page.keyboard.press('Shift+P'))
        expect(await close(lettered)).toBe('unsafe_close')

        const pasted = await pressKey('pasted', 'Escape', '\x1b')
        await expectInput(pasted, 'Please check', () =>
            ctx.page.evaluate(id => window.api.writeTerminal(id, 'Please check'), pasted.id))
        expect(await close(pasted)).toBe('unsafe_close')
    }))

test('T859 neither the lead nor a later terminal reply can undo Escape', () =>
    withOwnedSessions(async ({ ctx, api, pressKey, expectInput, close }) => {
        for (const chunks of [['\x1b[1;1R'], ['\x1b', '[1;1R']]) {
            const session = await pressKey('reply-' + chunks.length, 'Escape', '\x1b')
            await expectInput(session, 'go on\r', async () => {
                expect((await api('POST', session.route + '/input', { text: 'go on', submit: true })).status).toBe(200)
            })
            expect(await close(session)).toBe('unsafe_close')
            await expectInput(session, chunks.join(''), () =>
                ctx.page.evaluate(({ id, data }) => {
                    for (const chunk of data) window.api.writeTerminal(id, chunk)
                }, { id: session.id, data: chunks }))
            expect(await close(session)).toBe('unsafe_close')
        }
    }))

test('T1943 split motion keeps work closable while dragging protects it', () =>
    withOwnedSessions(async ({ ctx, openAnswered, expectInput, close }) => {
        for (const [name, code, expected] of [['motion', 35, 200], ['drag', 32, 'unsafe_close']] as const) {
            const session = await openAnswered(name)
            const chunks = ['\x1b[<', code + ';10;4M']
            await expectInput(session, chunks.join(''), () => ctx.page.evaluate(({ id, chunks }) => {
                for (const chunk of chunks) window.api.writeTerminal(id, chunk)
            }, { id: session.id, chunks }))
            expect(await close(session)).toBe(expected)
        }
    }))
