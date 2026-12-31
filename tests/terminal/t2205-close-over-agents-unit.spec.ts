import { expect, test } from '@playwright/test'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { DEFAULT_CONTROL_API } from '../../src/shared/types'
import { AGENTS_RUN, FINISHED, NO_AGENT_RUNS, NOT_KNOWN, ONLY_A_SHELL, PROCESSES, WAITS_40, claudePane, holdPs, ps, recorded } from './fixtures/claude-pane'

/** T2205 — a close that another session asks for ended a Claude Code session, without a word, while the subagents it had started still ran. */
test.describe.configure({ mode: 'parallel' })

let stop: (() => Promise<unknown>) | undefined
const realHome = process.env.CLIMANAGER_HOME
test.afterEach(async () => {
    await stop?.()
    stop = undefined
    if (realHome === undefined) delete process.env.CLIMANAGER_HOME
    else process.env.CLIMANAGER_HOME = realHome
})

type Way = 'REST' | 'MCP'
async function worker(screen: string[], { cols = 40, rows = 9, remote = false } = {}) {
    const pane = await claudePane({}, cols, rows)
    pane.start('lead')
    process.env.CLIMANAGER_HOME = pane.home
    const server = new ControlApiServer({ service: pane.service, store: pane.store as never, appVersion: 't2205', homeDir: pane.home })
    const { url, token, error } = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
    if (!url) throw new Error(error)
    stop = () => server.apply({ ...DEFAULT_CONTROL_API, enabled: false, port: 0 })
    const id = (await pane.service.openSession({ workspaceId: 'ws', client: 'test', caller: 'lead' })).session.id
    pane.patch(id, { cliToolName: 'claude' })
    pane.start(id, remote)
    await pane.show(id, screen)
    const ask = {
        REST: async (force: boolean): Promise<string> => {
            const response = await fetch(`${url}/v1/sessions/${id}${force ? '' : '?refuseDraft=1'}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}`, 'X-Caller-Session': 'lead' } })
            const { error } = await response.json() as { error?: { code: string; message: string } }
            return error ? `${response.status} ${error.code}: ${error.message}` : 'Closed.'
        },
        MCP: async (force: boolean): Promise<string> => {
            const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'close_session', arguments: { session_id: id, ...(force ? { force } : {}) } } }
            const { result } = await handleMcpBody(pane.service, JSON.stringify(call), 'test', 'test', new AbortController().signal, 'lead') as { result: { isError?: boolean; content: { text: string }[] } }
            return `${result.isError ? '409 ' : ''}${result.content[0].text}`
        }
    }
    return {
        ...pane, id,
        close: async (way: Way = 'REST', force = false): Promise<string> => {
            const answer = await ask[way](force)
            expect(pane.killed).toEqual(answer === 'Closed.' ? [id] : [])
            expect(!!pane.session(id)).toBe(answer !== 'Closed.')
            return answer
        }
    }
}
/** Says what runs, what to do next, and the way to close all the same. */
const REFUSED = /^409 agents_running: Subagents it started still ran a moment ago, so the session was not closed\. Wait .*, then close it\. .*force: true \(MCP\), --force \(clim\)/

for (const [what, screen, cols, rows] of [...AGENTS_RUN, ['a subagent beside a shell, 40 columns', recorded('agent-and-shell-40'), 40, 40]] as typeof AGENTS_RUN) {
    for (const way of ['REST', 'MCP'] as const) {
        test(`T2205 ${way}: kept while the agents run, closed after them: ${what}`, async () => {
            const s = await worker(screen, { cols, rows })
            expect(await s.close(way)).toMatch(REFUSED)
            expect(await s.close(way)).toMatch(REFUSED)
            await s.show(s.id, FINISHED)
            expect(await s.close(way)).toBe('Closed.')
        })
    }
}

for (const way of ['REST', 'MCP'] as const) {
    test(`T2205 ${way}: force closes over running agents, and asks no \`ps\``, async () => {
        const s = await worker(WAITS_40)
        expect(await s.close(way, true)).toBe('Closed.')
        expect(ps.looks).toBe(0)
    })
}

test('T2205 the person closes it in the app: closed at once', async () => {
    const s = await worker(WAITS_40)
    s.service.closeSession(s.id)
    expect(s.killed).toEqual([s.id])
    expect(ps.looks).toBe(0)
})

for (const [what, screen, processes = PROCESSES.claude] of [ONLY_A_SHELL, ['only a monitor runs', recorded('monitor-only-120')], ...NO_AGENT_RUNS] as typeof NO_AGENT_RUNS) {
    test(`T2205 closed as before: ${what}`, async () => {
        const s = await worker(screen, { cols: 120, rows: 40 })
        ps.out = processes
        expect(await s.close()).toBe('Closed.')
        expect(ps.looks).toBe(0)
    })
}

for (const [what, processes, remote] of NOT_KNOWN) {
    test(`T2205 closed as before with the waiting row still drawn: ${what}`, async () => {
        const s = await worker(WAITS_40, { remote })
        ps.out = processes
        expect(await s.close()).toBe('Closed.')
    })
}

test('T2205 closed as before when `ps` hangs, within two seconds', async () => {
    const s = await worker(WAITS_40)
    const { release } = holdPs()
    const began = performance.now()
    expect(await s.close()).toBe('Closed.')
    expect(performance.now() - began).toBeLessThan(2000)
    release()
})

test('T2205 a session another Mac opened here only leaves this list, so its agents do not hold it', async () => {
    const s = await worker(WAITS_40)
    s.patch(s.id, { fromOtherMac: true } as never)
    expect(await s.service.closeSessionUnlessDraft(s.id)).toMatchObject({ detached: true })
    expect(ps.looks).toBe(0)
})

const typed = (screen: string[]): string[] => screen.map((line, at) => (at === screen.findLastIndex((row) => row.startsWith('❯')) ? '❯ and then the docs' : line))

test('T2205 words in its input box are named before its agents', async () => {
    const s = await worker(typed(recorded('agents-wait-120')), { cols: 120, rows: 40 })
    expect(await s.close()).toMatch(/^409 input_busy: The input box has text/)
})

test('T2205 words in its input box hold it also when its screen is cleared while the close is on its way', async () => {
    const s = await worker(typed(recorded('agents-wait-120')), { cols: 120, rows: 40 })
    const look = holdPs()
    const closing = s.service.closeSessionUnlessDraft(s.id).then(() => 'Closed.', (error) => `${error.status} ${error.code}`)
    await look.asked()
    await s.show(s.id, [''])
    look.release()
    expect(await closing).toBe('409 input_busy')
    expect(s.killed).toEqual([])
})

/** Words its terminal took, which its screen does not show yet. */
const takesWords = (s: Awaited<ReturnType<typeof worker>>): unknown => (s.manager as unknown as { typed: Map<string, number> }).typed.set(s.id, 1)
const JUST_TYPED = /^409 input_busy: Something was typed into it just now/

/** What happens while the close asks which program is in front. */
const MEANWHILE: Array<[what: string, happens: (s: Awaited<ReturnType<typeof worker>>) => unknown, answer: RegExp, processes: string | null]> = [
    ['the agents end, and words another session sent have not come to the screen', (s) => s.show(s.id, FINISHED), /^409 agents_running:/, PROCESSES.claude],
    ['its screen is cleared', (s) => s.show(s.id, ['']), /^409 agents_running:/, PROCESSES.claude],
    ['a person began to type', (s) => { Object.assign((s.service as unknown as { deps: { terminals: object } }).deps.terminals, { personTypedSince: () => true }) }, /^409 input_busy:/, PROCESSES.shellLeft],
    ['another session typed into its box', (s) => { ps.out = PROCESSES.claude; return s.show(s.id, typed(recorded('agents-wait-120'))) }, /^409 input_busy:/, PROCESSES.tmux],
    ['the agents end, and words typed into its box are not on the screen yet', async (s) => { await s.show(s.id, FINISHED); void s.show(s.id, typed(FINISHED)) }, /^409 input_busy:/, PROCESSES.claude],
    ['words sent to it in tmux have not come to the screen', takesWords, JUST_TYPED, PROCESSES.tmux],
    ['words sent to it have not come to the screen, and `ps` fails', takesWords, JUST_TYPED, null],
    ['its terminal ends', (s) => (s.manager as unknown as { terminals: Map<string, object> }).terminals.delete(s.id), /^Closed\.$/, PROCESSES.tmux],
    ['another session closed it', (s) => s.service.closeSession(s.id), /^404 not_found:/, PROCESSES.claude]
]
for (const [what, happens, answer, processes] of MEANWHILE) {
    test(`T2205 looked at again after that look: ${what}`, async () => {
        const s = await worker(recorded('agents-wait-120'), { cols: 120, rows: 40 })
        ps.out = processes
        const look = holdPs()
        const closing = s.service.closeSessionUnlessDraft(s.id).then(() => 'Closed.', (error) => `${error.status} ${error.code}: ${error.message}`)
        await look.asked()
        await happens(s)
        look.release()
        expect(await closing).toMatch(answer)
        expect(s.killed).toEqual(/^(Closed|404)/.test(await closing) ? [s.id] : [])
    })
}

for (const [what, screen] of [['agents on its screen', recorded('agents-wait-120')], ['no agents', FINISHED]] as const) {
    test(`T2205 words sent to it while its screen is first read hold it too: ${what}`, async () => {
        const s = await worker([...screen], { cols: 120, rows: 40 })
        ps.out = PROCESSES.tmux
        const closing = s.service.closeSessionUnlessDraft(s.id).then(() => 'Closed.', (error) => `${error.status} ${error.code}: ${error.message}`)
        takesWords(s)
        expect(await closing).toMatch(JUST_TYPED)
        expect(s.killed).toEqual([])
    })
}

test('T2205 agents that ended while the close was on its way hold it only that once', async () => {
    const s = await worker(WAITS_40)
    const look = holdPs()
    const closing = s.service.closeSessionUnlessDraft(s.id).catch((error) => error.code)
    await look.asked()
    await s.show(s.id, FINISHED)
    look.release()
    expect(await closing).toBe('agents_running')
    expect(await s.close()).toBe('Closed.')
})
