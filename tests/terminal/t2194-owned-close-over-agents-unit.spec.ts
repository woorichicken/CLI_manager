import { expect, test } from '@playwright/test'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import type { ControlApiDeps } from '../../src/main/ControlApiService'
import { DEFAULT_CONTROL_API } from '../../src/shared/types'
import { AGENTS_RUN, FINISHED, NO_AGENT_RUNS, NOT_KNOWN, ONLY_A_SHELL, PROCESSES, WAITS_40, claudePane, holdPs, ps, recorded } from './fixtures/claude-pane'

/** T2194 — `close-owned-work` closed a session whose turn had ended while the subagents it started still ran. */
test.describe.configure({ mode: 'parallel' })

let stop: (() => Promise<unknown>) | undefined
const realHome = process.env.CLIMANAGER_HOME
test.afterEach(async () => {
    await stop?.()
    stop = undefined
    if (realHome === undefined) delete process.env.CLIMANAGER_HOME
    else process.env.CLIMANAGER_HOME = realHome
})

async function work(screen: string[], { cols = 40, rows = 9, remote = false, over = {} as Partial<ControlApiDeps> } = {}) {
    const pane = await claudePane(over, cols, rows)
    pane.start('lead')
    process.env.CLIMANAGER_HOME = pane.home
    const server = new ControlApiServer({ service: pane.service, store: pane.store as never, appVersion: 't2194', homeDir: pane.home })
    const { url, token, error } = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
    if (!url) throw new Error(error)
    stop = () => server.apply({ ...DEFAULT_CONTROL_API, enabled: false, port: 0 })
    const id = (await pane.service.openSession({ workspaceId: 'ws', client: 'test', caller: 'lead', role: 'work' })).session.id
    pane.patch(id, { cliToolName: 'claude' })
    pane.start(id, remote)
    await pane.show(id, screen)
    return {
        ...pane, id,
        close: async (): Promise<string> => {
            const response = await fetch(`${url}/v1/sessions/${id}/close-owned-work`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-Caller-Session': 'lead' } })
            const { error } = await response.json() as { error?: { code: string; reason: string; message: string } }
            expect(pane.killed).toEqual(response.ok ? [id] : [])
            expect(!!pane.session(id)).toBe(!response.ok)
            return error ? `${error.code} ${error.reason}: ${error.message}` : 'closed'
        }
    }
}
const REFUSED = 'unsafe_close not_idle: Its subagents still run.'

for (const [what, screen, cols, rows] of AGENTS_RUN) {
    test(`T2194 kept while the agents run, closed after them: ${what}`, async () => {
        const s = await work(screen, { cols, rows })
        expect(await s.close()).toBe(REFUSED)
        expect(await s.close()).toBe(REFUSED)
        await s.show(s.id, FINISHED)
        expect(await s.close()).toBe('closed')
    })
}

test('T2194 kept while the agents of a turn that failed run', async () => {
    const s = await work(WAITS_40, { over: { lastTurnError: () => 'API Error: Connection dropped (ECONNRESET).' } })
    expect(await s.close()).toBe(REFUSED)
})

for (const [what, screen, processes = PROCESSES.claude] of [ONLY_A_SHELL, ...NO_AGENT_RUNS]) {
    test(`T2194 closed as before, and no \`ps\` asked: ${what}`, async () => {
        const s = await work(screen, { cols: 120, rows: 40 })
        ps.out = processes
        expect(await s.close()).toBe('closed')
        expect(ps.looks).toBe(0)
    })
}

for (const [what, processes, remote] of NOT_KNOWN) {
    test(`T2194 closed as before with the waiting row still drawn: ${what}`, async () => {
        const s = await work(WAITS_40, { remote })
        ps.out = processes
        expect(await s.close()).toBe('closed')
    })
}

test('T2194 closed as before when `ps` hangs, within two seconds', async () => {
    const s = await work(WAITS_40)
    const { release } = holdPs()
    const began = performance.now()
    expect(await s.close()).toBe('closed')
    expect(performance.now() - began).toBeLessThan(2000)
    release()
})

/** What happens while the close asks which program is in front, and the answer it then gets. The program is not Claude Code: only the other checks can refuse. */
const MEANWHILE: Array<[what: string, happens: (s: Awaited<ReturnType<typeof work>>) => unknown, answer: RegExp]> = [
    ['a message is on its way in', (s) => void s.service.sendInput(s.id, { text: 'one more thing', caller: 'lead' }).catch(() => undefined), /^unsafe_close typing:/],
    ['a new turn began', (s) => s.show(s.id, recorded('working-120'), 'now'), /^unsafe_close not_idle: The session is busy/],
    ['it asks a question', (s) => s.show(s.id, recorded('agents-question-120')), /^unsafe_close awaiting_input:/],
    ['it was released', (s) => s.service.releaseSession(s.id), /^unsafe_close released:/],
    ['a memo was written', (s) => s.patch(s.id, { memo: 'keep' }), /^unsafe_close memo:/],
    ['its role changed', (s) => s.patch(s.id, { role: 'talk' }), /^unsafe_close not_work:/]
]
for (const [what, happens, answer] of MEANWHILE) {
    test(`T2194 every other check is made after that look: ${what}`, async () => {
        const s = await work(recorded('agents-wait-120'), { cols: 120, rows: 40 })
        ps.out = PROCESSES.shellLeft
        const look = holdPs()
        const closing = s.close()
        await look.asked()
        await happens(s)
        look.release()
        expect(await closing).toMatch(answer)
    })
}

test('T2194 the agents end during that look: closed', async () => {
    const s = await work(WAITS_40)
    const look = holdPs()
    const closing = s.close()
    await look.asked()
    await s.show(s.id, FINISHED)
    look.release()
    expect(await closing).toBe('closed')
})

test('T2194 only its shell is left: closed on that look, with no second one for new work to come in', async () => {
    const s = await work(FINISHED, { over: { delegatedTo: () => ['lead'] } })
    s.service.onlyShellLeft = async () => true
    let looks = 0
    s.service.agentsRun = async () => { looks++; return false }
    expect(await s.close()).toBe('closed')
    expect(looks).toBe(0)
})

test('T2194 its agents start while the close looks whether only a shell is left: kept', async () => {
    let waits = true
    const s = await work(FINISHED, { over: { delegatedTo: () => (waits ? ['lead'] : []) } })
    s.service.onlyShellLeft = async () => {
        waits = false
        await s.show(s.id, WAITS_40)
        return false
    }
    expect(await s.close()).toBe(REFUSED)
})
