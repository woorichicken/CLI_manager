import { expect, test as base } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { DEFAULT_CONTROL_API, type ControlApiSessionEvent } from '../../src/shared/types'

const fixture = (path: string) => readFileSync(join(__dirname, 'fixtures', path), 'utf8')
const screen = (path: string) => fixture(path).trimEnd().replaceAll('\n', '\r\n')
const claude = screen('claude-345/interrupted.txt')
const codex = screen('codex-178/idle.txt')
const hint = 'Ask Codex to do anything'
const dimHint = `\x1b[2m${hint}\x1b[22m`
const composers = [
    { agent: 'claude', idle: claude, draft: claude.replace(/❯\s*(?=\r\n─)/, '❯ my draft') },
    { agent: 'codex', idle: codex.replace(hint, dimHint), draft: codex },
    { agent: 'codex', idle: `› ${dimHint}`, draft: '› unboxed draft' },
    { agent: 'opencode', idle: fixture('opencode/opencode-2.4.3-idle-home.ansi'), draft: fixture('opencode/opencode-2.4.3-typed.ansi') }
]

function setup(home: string) {
    const events = new EventEmitter()
    const writes: string[] = []
    const terminals = {
        events,
        getSize: (id: string) => id === 'claude' ? { cols: 112, rows: 40 } : { cols: 110, rows: 36 },
        hasTerminal: () => true,
        hasChildProcess: () => true,
        writeInput: (_id: string, data: string) => writes.push(data)
    }
    const mirror = new TerminalMirror(terminals as never)
    const show = (id: string, frame: string) => {
        mirror.attach(id)
        events.emit('output', id, `\x1b[2J\x1b[H${frame}`)
    }
    const sessions = ['claude', 'codex', 'opencode'].map(id => ({ id, cliToolName: id }))
    const data: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'test', path: home, sessions }] }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = value } }
    const service = new ControlApiService({
        store, terminals, mirror,
        hookStatus: () => null,
        broadcast: (_channel: string, event: ControlApiSessionEvent) => {
            if (event.type === 'opened') show(event.sessionId, fixture('opencode/opencode-2.4.3-typed.ansi'))
        }
    } as unknown as ControlApiDeps)
    const server = new ControlApiServer({ service, store, appVersion: 't757', homeDir: home })
    const request = async (path: string, body?: object) => {
        const { url, token } = server.state()
        const res = await fetch(`${url}/v1/sessions${path}`, {
            method: body ? 'POST' : 'GET',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        })
        return { status: res.status, body: await res.json() }
    }
    return { server, mirror, writes, show, request }
}

const test = base.extend<{ api: ReturnType<typeof setup> }>({
    api: async ({}, use, info) => {
        const previous = process.env.CLIMANAGER_HOME
        const home = info.outputPath('home')
        process.env.CLIMANAGER_HOME = home
        const api = setup(home)
        try {
            const state = await api.server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
            expect(state.running, state.error).toBe(true)
            await use(api)
        } finally {
            await api.server.stop()
            api.mirror.disposeAll()
            if (previous === undefined) delete process.env.CLIMANAGER_HOME
            else process.env.CLIMANAGER_HOME = previous
        }
    }
})

test('T757 Codex update menu blocks default input before typing or pressing Enter', async ({ api }) => {
    api.show('codex', screen('codex-178/update-menu.txt'))
    await api.mirror.flush('codex')
    expect.soft(await api.request('/codex')).toMatchObject({ status: 200, body: { awaitingInput: true } })
    const result = await api.request('/codex/input', { text: 'hello' })
    expect.soft(api.writes).toEqual([])
    expect(result).toMatchObject({ status: 409, body: { error: { code: 'awaiting_input' } } })
})

test('T757 Codex update banner after Skip allows default input', async ({ api }) => {
    api.show('codex', screen('codex-178/after-skip.txt').replace(hint, dimHint))
    await api.mirror.flush('codex')
    expect(await api.request('/codex')).toMatchObject({ status: 200, body: { awaitingInput: false } })
    expect((await api.request('/codex/input', { text: 'hello' })).status).toBe(200)
    expect(api.writes).toEqual(['hello', '\r'])
})

test('T757 Codex update footer quoted above the input box is not a question', async ({ api }) => {
    api.show('codex', ['• The menu ends with', '  enter continue · esc skip', '', '› ' + dimHint].join('\r\n'))
    await api.mirror.flush('codex')
    expect(await api.request('/codex')).toMatchObject({ status: 200, body: { awaitingInput: false } })
})

const guarded = { text: 'api message', refuseDraft: true }
const busy = { status: 409, body: { error: { code: 'input_busy' } } }

for (const { agent, idle, draft } of composers) {
    const label = agent === 'codex' && !idle.includes('─') ? 'unboxed Codex' : agent
    test(`T757 ${label} accepts an empty composer or placeholder`, async ({ api }) => {
        api.show(agent, idle)
        expect((await api.request(`/${agent}/input`, guarded)).status).toBe(200)
        expect(api.writes).toEqual([guarded.text, '\r'])
    })

    test(`T757 ${label} refuses a draft added after GET without writing text or Enter`, async ({ api }) => {
        api.show(agent, idle)
        expect((await api.request(`/${agent}/output`)).status).toBe(200)
        api.show(agent, draft)
        const result = await api.request(`/${agent}/input`, guarded)
        expect.soft(api.writes).toEqual([])
        expect(result).toMatchObject(busy)
    })
}

test('T757 omitted, false and forced input keep accepting text over a draft', async ({ api }) => {
    api.show('claude', composers[0].draft)
    for (const options of [{}, { refuseDraft: false }, { refuseDraft: true, force: true }]) {
        expect((await api.request('/claude/input', { text: 'more', submit: false, ...options })).status).toBe(200)
    }
    expect(api.writes).toEqual(['more', 'more', 'more'])
})

test('T757 both routes reject non-boolean refuseDraft', async ({ api }) => {
    for (const path of ['/claude/input', '']) {
        const result = await api.request(path, { workspaceId: 'ws', text: 'more', refuseDraft: 'true' })
        expect.soft(result).toMatchObject({ status: 400, body: { error: { code: 'bad_request' } } })
    }
    expect(api.writes).toEqual([])
})

function drawDraftAfterFlush(api: ReturnType<typeof setup>, nth: number, draft: string): () => boolean {
    const flush = api.mirror.flush.bind(api.mirror)
    let flushes = 0
    let drawn = false
    api.mirror.flush = async (id: string) => {
        await flush(id)
        if (++flushes !== nth) return
        setTimeout(() => {
            api.show(id, draft)
            drawn = true
        }, 0)
    }
    return () => drawn
}

for (const { agent, idle, draft } of composers) {
    const label = agent === 'codex' && !idle.includes('─') ? 'unboxed Codex' : agent
    test(`T757 ${label} refuses Enter alone when a draft appears after the first check`, async ({ api }) => {
        api.show(agent, idle)
        const drawn = drawDraftAfterFlush(api, 1, draft)
        const result = await api.request(`/${agent}/input`, { text: '', refuseDraft: true })
        expect(drawn()).toBe(true)
        expect.soft(api.writes).toEqual([])
        expect(result).toMatchObject(busy)
    })

    test(`T757 ${label} sends Enter alone once into an empty composer`, async ({ api }) => {
        api.show(agent, idle)
        expect((await api.request(`/${agent}/input`, { text: '', refuseDraft: true })).status).toBe(200)
        expect(api.writes).toEqual(['\r'])
    })
}

test('T757 text of only line breaks is checked again before Enter', async ({ api }) => {
    api.show('claude', composers[0].idle)
    const drawn = drawDraftAfterFlush(api, 1, composers[0].draft)
    const result = await api.request('/claude/input', { text: '\n', refuseDraft: true })
    expect(drawn()).toBe(true)
    expect.soft(api.writes).toEqual([])
    expect(result).toMatchObject(busy)
})

test('T757 Enter alone over a late draft is unchanged when unguarded or forced', async ({ api }) => {
    for (const options of [{}, { refuseDraft: false }, { refuseDraft: true, force: true }]) {
        api.show('claude', composers[0].idle)
        setTimeout(() => api.show('claude', composers[0].draft), 20)
        expect((await api.request('/claude/input', { text: '', ...options })).status).toBe(200)
        expect(api.mirror.inputBox('claude')?.typed).toContain('my draft')
    }
    expect(api.writes).toEqual(['\r', '\r', '\r'])
})

test('T757 text is refused when a draft appears before the check right ahead of typing', async ({ api }) => {
    api.show('claude', composers[0].idle)
    const drawn = drawDraftAfterFlush(api, 1, composers[0].draft)
    const result = await api.request('/claude/input', guarded)
    expect(drawn()).toBe(true)
    expect.soft(api.writes).toEqual([])
    expect(result).toMatchObject(busy)
})

const open = { workspaceId: 'ws', command: 'opencode', prompt: 'first prompt', refuseDraft: true }

test('T757 open returns the new session when a draft blocks the first prompt', async ({ api }) => {
    const result = await api.request('', open)
    expect.soft(api.writes).toEqual([])
    expect(result).toMatchObject({
        status: 200,
        body: {
            session: { id: expect.stringMatching(/\S/) },
            promptSent: false,
            promptRefused: { status: 409, code: 'input_busy' }
        }
    })
    const { id } = result.body.session
    expect(await api.request(`/${id}`)).toMatchObject({ status: 200, body: { id } })
})

test('T757 force overrides draft protection for the first prompt', async ({ api }) => {
    expect(await api.request('', { ...open, force: true })).toMatchObject({ status: 200, body: { promptSent: true } })
    expect(api.writes).toEqual([open.prompt, '\r'])
})
