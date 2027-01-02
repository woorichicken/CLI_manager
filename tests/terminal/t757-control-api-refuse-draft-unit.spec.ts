import { expect, test as base } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { SessionRelations } from '../../src/main/SessionRelations'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { DEFAULT_CONTROL_API, type ControlApiSessionEvent, type TerminalSession } from '../../src/shared/types'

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
    const killed: string[] = []
    const typedAt = new Map<string, number>()
    events.on('directInput', (id: string) => typedAt.set(id, performance.now()))
    const terminals = {
        personTypedSince: (id: string, since: number) => (typedAt.get(id) ?? -Infinity) >= since,
        events,
        awaitsNewShell: () => false,
        killTerminal: (id: string) => killed.push(id),
        forgetSession: () => undefined,
        getSize: (id: string) => id === 'claude' ? { cols: 112, rows: 40 } : { cols: 110, rows: 36 },
        hasTerminal: () => true,
        hasChildProcess: () => true, foregroundBotProcess: async () => null, claudeInFront: async () => false,
        writeInput: (_id: string, data: string) => writes.push(data)
    }
    const mirror = new TerminalMirror(terminals as never)
    const show = (id: string, frame: string) => {
        mirror.attach(id)
        events.emit('output', id, `\x1b[2J\x1b[H${frame}`)
    }
    const sessions: TerminalSession[] = ['claude', 'codex', 'opencode', 'agy', 'heir', 'child'].map(id => ({
        id, name: id, cwd: home, type: 'regular', cliToolName: id
    }))
    const data: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'test', path: home, sessions }] }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = value } }
    const relations = new SessionRelations(store)
    const service = new ControlApiService({
        store, terminals, mirror, relations,
        hookStatus: () => null,
        broadcast: (_channel: string, event: ControlApiSessionEvent) => {
            if (event.type === 'opened') show(event.sessionId, fixture('opencode/opencode-2.4.3-typed.ansi'))
        }
    } as unknown as ControlApiDeps)
    const server = new ControlApiServer({ service, store, appVersion: 't757', homeDir: home })
    const request = async (path: string, body?: object, method = body ? 'POST' : 'GET') => {
        const { url, token } = server.state()
        const res = await fetch(`${url}/v1/sessions${path}`, {
            method,
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        })
        return { status: res.status, body: await res.json() }
    }
    const close = (path: string) => request(path, undefined, 'DELETE')
    const mcp = (args: Record<string, unknown>, forwarded = false) => handleMcpBody(service, JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'close_session', arguments: args }
    }), 't757', 'test', new AbortController().signal, undefined, forwarded)
    return { server, service, mirror, events, sessions, terminals, writes, show, request, close, killed, relations, data, mcp }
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

const rule = '─'.repeat(44)
for (const [name, rows] of [
    ['shell-table', [rule, 'Done 0 errors', rule, '$ ']],
    ['shell-one', ['완료', rule, '$ ']]
] as const) {
    test(`T757 ${name} keeps the input guard but lets an ordinary shell close`, async ({ api }) => {
        api.sessions.push({ id: 'shell', name: 'shell', cwd: '/', type: 'regular' })
        api.show('shell', rows.join('\r\n'))
        expect(await api.request('/shell/input', guarded)).toMatchObject(busy)
        expect(await api.close('/shell?refuseDraft=1')).toMatchObject({ status: 200 })
        expect(api.killed).toEqual(['shell'])
    })
}

test('T757 finished-exited lets a Claude session close over its last divider', async ({ api }) => {
    api.show('claude', ['작업 완료', rule, 'Session ended.'].join('\r\n'))
    await api.mirror.flush('claude')
    expect(api.service.hasDraft('claude', 'claude')).toBe(true)
    api.events.emit('exited', 'claude')
    expect(api.service.hasDraft('claude', 'claude')).toBe(false)
    api.terminals.hasTerminal = () => false
    expect(await api.close('/claude?refuseDraft=1')).toMatchObject({ status: 200 })
    expect(api.killed).toEqual(['claude'])
})

const processes = (foreground: string | null, child: boolean) => ({
    foregroundProgram: async () => foreground, hasChildProcess: async () => child
})
const typedClaude = [rule, '❯ still writing', rule].join('\r\n')
for (const [name, agent, screen] of [
    ['a table the shell printed', 'claude', [rule, 'Done 0 errors', rule, '$ '].join('\r\n')],
    ['one rule left of the ended box', 'claude', [rule, '  Press Ctrl-C again to exit', '1', '$ '].join('\r\n')],
    ['the ended Codex composer', 'codex', fixture('prompts/codex-0.166-typed.ans')]
] as const) {
    test(`T757 closes a session whose agent ended and left its shell under ${name}`, async ({ api }) => {
        Object.assign(api.terminals, processes(null, false))
        api.show(agent, screen)
        await api.mirror.flush(agent)
        expect(api.service.hasDraft(agent, agent)).toBe(true)
        expect(await api.close(`/${agent}?refuseDraft=1`)).toMatchObject({ status: 200 })
        expect(api.killed).toEqual([agent])
    })
}

for (const [name, foreground, child] of [
    ['an agent stopped with Ctrl+Z', null, true],
    ['an agent in front', '4242', true],
    ['a terminal whose processes cannot be read', 'unknown', false]
] as const) {
    test(`T757 close keeps the draft of ${name}`, async ({ api }) => {
        Object.assign(api.terminals, processes(foreground, child))
        api.show('claude', typedClaude)
        expect(await api.close('/claude?refuseDraft=1')).toMatchObject(busy)
        expect(api.killed).toEqual([])
    })
}

test('T757 close protects a draft when pgrep fails', async ({ api }) => {
    Object.assign(api.terminals, processes(null, false), {
        hasChildProcess: async (_id: string, protectOnError = false) => protectOnError
    })
    api.show('claude', typedClaude)
    expect(await api.close('/claude?refuseDraft=1&handTo=heir')).toMatchObject(busy)
    expect(api.killed).toEqual([])
})

test('T757 close sees a shell exec during the child lookup', async ({ api }) => {
    let foreground: string | null = null
    Object.assign(api.terminals, {
        foregroundProgram: async () => foreground,
        hasChildProcess: async () => {
            foreground = '4242'
            api.show('claude', typedClaude)
            return false
        }
    })
    api.show('claude', [rule, 'Done 0 errors', rule, '$ '].join('\r\n'))
    expect(await api.close('/claude?refuseDraft=1&handTo=heir')).toMatchObject(busy)
    expect(api.killed).toEqual([])
})

test('T757 close refuses when a person types while the processes are read', async ({ api }) => {
    Object.assign(api.terminals, processes(null, false), {
        hasChildProcess: async () => {
            api.events.emit('directInput', 'claude')
            return false
        }
    })
    api.show('claude', [rule, 'Done 0 errors', rule, '$ '].join('\r\n'))
    expect(await api.close('/claude?refuseDraft=1')).toMatchObject(busy)
    expect(api.killed).toEqual([])
})

for (const [agent, file] of [
    ['codex', 'prompts/codex-0.166-typed.ans'],
    ['opencode', 'opencode/opencode-2.4.3-typed.ansi']
] as const) {
    test(`T757 ${agent} remoteOnly uses the saved conversation to guard input and close`, async ({ api }) => {
        api.sessions.push({
            id: 'remote', name: 'remote', cwd: '/', type: 'regular',
            remote: { host: 'mock', conversation: { agent, id: '2aa71b07-fc5d-4bf4-a5ce-a3f12146cfea' } }
        })
        api.show('remote', fixture(file))
        expect.soft(await api.request('/remote/input', { ...guarded, submit: false })).toMatchObject(busy)
        expect(await api.close('/remote?refuseDraft=1&handTo=heir')).toMatchObject(busy)
        expect(api.killed).toEqual([])
        expect(api.writes).toEqual([])
    })
}

test('T757 flush-direct blocks handover before a new keystroke has echoed', async ({ api }) => {
    api.show('codex', '› ')
    await api.mirror.flush('codex')
    api.relations.recordOpened('codex', 'child')
    const before = structuredClone(api.data)
    const closing = api.service.closeSessionUnlessDraft('codex', 'heir')
    api.events.emit('directInput', 'codex')
    await expect(closing).rejects.toMatchObject({ status: 409, code: 'input_busy' })
    expect(api.data).toEqual(before)
    expect(api.killed).toEqual([])
})

for (const forwarded of [false, true]) {
    test(`T757 MCP close_session protects a draft before handover (forwarded=${forwarded})`, async ({ api }) => {
        api.relations.recordOpened('codex', 'child')
        api.show('codex', fixture('prompts/codex-0.166-typed.ans'))
        const before = structuredClone(api.data)
        const args = { session_id: 'codex', hand_to: 'heir' }
        for (const input of [args, { ...args, force: false }]) {
            expect(await api.mcp(input, forwarded)).toMatchObject({
                result: { isError: true, content: [{ type: 'text', text: expect.stringMatching(/^input_busy:/) }] }
            })
        }
        expect(await api.mcp({ ...args, force: 'true' }, forwarded)).toMatchObject({ error: { code: -32602 } })
        expect(api.data).toEqual(before)
        expect(api.killed).toEqual([])
        expect(api.writes).toEqual([])
        expect(await api.mcp({ ...args, force: true }, forwarded)).toMatchObject({
            result: { content: [{ text: 'Closed. 1 Related pair(s) went to the other session.' }] }
        })
        expect(api.killed).toEqual(['codex'])
    })
}

test('T757 MCP close_session closes an idle composer without force', async ({ api }) => {
    api.show('codex', fixture('prompts/codex-0.166-table-idle.ans'))
    expect(await api.mcp({ session_id: 'codex' })).toMatchObject({ result: { content: [{ text: 'Closed.' }] } })
    expect(api.killed).toEqual(['codex'])
})

function claudeAt(ms: number): string {
    const bytes = readFileSync(join(__dirname, 'fixtures/claude-345/background-wait.jsonl.gz'))
    return gunzipSync(bytes).toString().trim().split('\n').slice(1)
        .map(line => JSON.parse(line) as { t: number; b: string })
        .filter(chunk => chunk.t <= ms)
        .map(chunk => Buffer.from(chunk.b, 'base64').toString()).join('')
}

for (const [agent, rows, idle, hintFrame, draft] of [
    ['claude', 41, claudeAt(21500), claudeAt(2200), claudeAt(21806)],
    ['codex', 40, codex.replace(hint, ''), fixture('prompts/codex-0.166-table-idle.ans'), fixture('prompts/codex-0.166-typed.ans')]
] as const) {
    test(`T757 Autocron distinguishes an idle ${agent} prompt and a dim suggestion from a draft`, async ({ api }) => {
        api.mirror.attach(agent, { cols: agent === 'claude' ? 112 : 110, rows })
        for (const frame of [idle, hintFrame, draft]) {
            api.show(agent, frame)
            await api.mirror.flush(agent)
            const box = agent === 'codex' ? api.mirror.codexInput(agent) : api.mirror.inputBox(agent)
            expect(box).not.toBeNull()
            if (frame === hintFrame && agent === 'claude') expect(box?.suggestion).toContain('Try')
            expect(api.service.hasDraft(agent, agent)).toBe(frame === draft)
        }
    })
}

for (const [agent, rows, idle, draft] of [
    ['claude', 41, claudeAt(21500), claudeAt(21806)],
    ['codex', 40, fixture('prompts/codex-0.166-table-idle.ans'), fixture('prompts/codex-0.166-typed.ans')],
    ['opencode', 36, fixture('opencode/opencode-2.4.3-idle-home.ansi'), fixture('opencode/opencode-2.4.3-typed.ansi')],
    ['agy', 36, fixture('agy/agy-1.5.16-idle.ansi'), fixture('agy/agy-1.5.16-typed.ansi')]
] as const) {
    test(`T757 DELETE closes recorded idle ${agent} and hands over its relation`, async ({ api }) => {
        api.relations.recordOpened(agent, 'child')
        api.mirror.attach(agent, { cols: agent === 'claude' ? 112 : 110, rows })
        api.show(agent, idle)
        await api.mirror.flush(agent)
        const box = agent === 'codex' ? api.mirror.codexInput(agent)
            : agent === 'opencode' ? api.mirror.opencodeInput(agent) : api.mirror.inputBox(agent)
        expect(box?.typed.trim()).toBe('')
        expect(await api.close(`/${agent}?handTo=heir&refuseDraft=1`)).toMatchObject({ status: 200, body: { handedOver: 1 } })
        expect(api.killed).toEqual([agent])
    })

    test(`T757 DELETE leaves the recorded ${agent} draft and relations intact unless the guard is omitted`, async ({ api }) => {
        api.relations.recordOpened(agent, 'child')
        api.mirror.attach(agent, { cols: agent === 'claude' ? 112 : 110, rows })
        api.show(agent, draft)
        const before = structuredClone(api.data)
        expect(await api.close(`/${agent}?refuseDraft=1&handTo=heir`)).toMatchObject(busy)
        expect(api.data).toEqual(before)
        expect(api.killed).toEqual([])
        expect(api.writes).toEqual([])
        expect((await api.close(`/${agent}`)).status).toBe(200)
        expect(api.killed).toEqual([agent])
    })
}

test('T757 agy takes a message while its background command runs, and a draft is still kept', async ({ api }) => {
    api.mirror.attach('agy', { cols: 104, rows: 36 })
    api.show('agy', fixture('agy/agy-1.6.5-task-typed.ansi'))
    expect(await api.request('/agy/input', guarded)).toMatchObject(busy)
    expect(await api.close('/agy?refuseDraft=1')).toMatchObject(busy)
    expect(api.writes).toEqual([])
    api.show('agy', `\x1bc${fixture('agy/agy-1.6.5-task.ansi')}`)
    expect((await api.request('/agy/input', guarded)).status).toBe(200)
    expect(api.writes).toEqual([guarded.text, '\r'])
})

test('T757 close keeps an agy session whose background command runs, and says so', async ({ api }) => {
    api.mirror.attach('agy', { cols: 104, rows: 36 })
    api.show('agy', fixture('agy/agy-1.6.5-task-typed.ansi'))
    expect(JSON.stringify(await api.close('/agy?refuseDraft=1'))).toContain('text someone was typing')
    api.show('agy', `\x1bc${fixture('agy/agy-1.6.5-task.ansi')}`)
    const refused = await api.close('/agy?refuseDraft=1')
    expect(refused).toMatchObject(busy)
    expect(JSON.stringify(refused)).toContain('running a command in the background')
    api.show('agy', `\x1bc${['─'.repeat(104), '>', '─'.repeat(104), '? for shortcuts'].join('\r\n')}`)
    expect((await api.close('/agy?refuseDraft=1')).status).toBe(200)
})

test('T757 a refused close says how to discard the draft, and a refused input does not', async ({ api }) => {
    api.show('claude', typedClaude)
    const { body } = await api.close('/claude?refuseDraft=1')
    expect(body.error.message).toContain('the session was not closed')
    for (const way of ['force: true (MCP)', '--force (clim)', 'no refuseDraft (REST)']) expect(body.error.message).toContain(way)
    expect(await api.mcp({ session_id: 'claude' })).toMatchObject({ result: { content: [{ text: `input_busy: ${body.error.message}` }] } })
    expect((await api.request('/claude/input', guarded)).body.error.message)
        .toBe('The input box already has text someone was typing. Send or clear it first, so the two do not mix.')
})

test('T757 DELETE with refuseDraft accepts a screen without an input box', async ({ api }) => {
    api.show('heir', '$ ')
    expect((await api.close('/heir?refuseDraft=1')).status).toBe(200)
    expect(api.killed).toEqual(['heir'])
})

test('T757 DELETE refuses the same clipped Claude box as input', async ({ api }) => {
    api.show('claude', claude.slice(claude.lastIndexOf('\r\n─')))
    expect(await api.request('/claude/input', guarded)).toMatchObject(busy)
    expect(api.mirror.inputBox('claude')?.clipped).toBe(true)
    expect(api.service.hasDraft('claude', 'claude')).toBe(true)
    expect(await api.close('/claude?refuseDraft=1')).toMatchObject(busy)
    expect(api.killed).toEqual([])
})

test('T757 DELETE checks the draft that arrives during the final mirror flush', async ({ api }) => {
    api.show('codex', fixture('prompts/codex-0.166-table-idle.ans'))
    const flush = api.mirror.flush.bind(api.mirror)
    await flush('codex')
    api.mirror.flush = async id => {
        api.show(id, fixture('prompts/codex-0.166-typed.ans'))
        return flush(id)
    }
    expect(await api.close('/codex?refuseDraft=1')).toMatchObject(busy)
    expect(api.killed).toEqual([])
})

test('T757 DELETE distinguishes a dim Codex placeholder from the same text typed by a person', async ({ api }) => {
    api.show('codex', codex)
    expect(await api.close('/codex?refuseDraft=1')).toMatchObject(busy)
    api.show('codex', codex.replace(hint, dimHint))
    expect((await api.close('/codex?refuseDraft=1')).status).toBe(200)
})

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
        const caughtUp = await flush(id)
        if (++flushes !== nth) return caughtUp
        setTimeout(() => {
            api.show(id, draft)
            drawn = true
        }, 0)
        return caughtUp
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

for (const force of [false, true]) {
    test(`T1945 MCP reports a detached view and preserves handover details (force=${force})`, async ({ api }) => {
        Object.assign(api.sessions.find(s => s.id === 'codex')!, force
            ? { remote: { host: 'away', via: 'daemon', hostOwned: true } } : { fromOtherMac: { from: 'away' } })
        api.relations.recordOpened('codex', 'child')
        api.show('codex', fixture('prompts/codex-0.166-table-idle.ans'))
        expect(await api.mcp({ session_id: 'codex', hand_to: 'heir', force })).toMatchObject({
            result: { content: [{ text: expect.stringMatching(/^Detached.*still running.*Mac that opened it.*1 Related pair/) }] }
        })
    })
}
