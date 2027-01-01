import { expect, test } from '@playwright/test'
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AgentStatusResolver, type TerminalLookupEntry } from '../../src/main/AgentStatusResolver'
import { ClaudeSessionSync } from '../../src/main/ClaudeSessionSync'
import type { AgentEvent, AgentEventKind } from '../../src/shared/types'

const OWN = 'conversation-of-the-terminal'
const JOB = 'conversation-of-the-job'

async function fixture({ synced = true } = {}) {
    const home = test.info().outputPath('claude')
    mkdirSync(join(home, 'sessions'), { recursive: true })
    // two processes that live as long as the test; where they sit is made up
    const [ownPid, jobPid] = [process.pid, process.ppid]
    const shellPid = Math.max(ownPid, jobPid) + 1
    let revision = 0
    const write = (pid: number, sessionId: string, kind = 'interactive'): void => {
        const file = join(home, 'sessions', `${pid}.json`)
        writeFileSync(file, JSON.stringify({ pid, sessionId, kind, startedAt: 42 }))
        utimesSync(file, 1, ++revision)
    }
    write(ownPid, OWN)
    const sync = new ClaudeSessionSync({
        configDir: () => home,
        ptyPids: () => new Map([[shellPid, 'term']]),
        processes: async () => new Map([[ownPid, { ppid: shellPid, argv: 'claude' }]]),
        onConversation() {}
    })
    if (synced) await sync.tick()
    const entries: TerminalLookupEntry[] = [{ terminalId: 'term', cwd: home, cliSessionId: OWN, cliToolName: 'claude' }]
    const resolver = new (AgentStatusResolver as unknown as new (...given: unknown[]) => AgentStatusResolver)(
        () => entries,
        (id: string, conversation: string) => (sync as unknown as { isDetachedFrom(id: string, conversation: string): boolean }).isDetachedFrom(id, conversation)
    )
    const asked: string[] = []
    resolver.on('ask', ({ terminalId }) => asked.push(terminalId))
    const hook = (kind: AgentEventKind, cliSessionId: string | undefined = JOB, more: Partial<AgentEvent> = {}): void =>
        resolver.applyEvent({ tool: 'claude', kind, cliSessionId, cwd: home, at: Date.now(), ...more })
    const status = (id = 'term') => resolver.getStatus(id)?.status
    return { sync, entries, resolver, asked, hook, status, write, ownPid, jobPid, home, jobGone: () => rmSync(join(home, 'sessions', `${jobPid}.json`)) }
}

test.describe('T2151 a background Claude job in the same folder leaves the terminal its own status', () => {
    test('nothing the job says changes a terminal at rest', async () => {
        const f = await fixture()
        f.write(f.jobPid, JOB, 'bg')
        f.hook('turn-end', OWN)
        for (const kind of ['session-start', 'turn-start', 'permission', 'notification', 'turn-end', 'session-end'] as const) {
            f.hook(kind)
            expect(f.status(), kind).toBe('ready')
        }
        expect(f.asked).toEqual([])
    })

    test('nor one at work, also once the job and its file are gone', async () => {
        const f = await fixture()
        f.write(f.jobPid, JOB, 'bg')
        f.hook('turn-start', OWN)
        f.hook('turn-end')
        expect(f.status()).toBe('running')
        f.jobGone()
        await f.sync.tick()
        f.hook('session-end')
        expect(f.status()).toBe('running')
        f.hook('turn-end', OWN)
        expect(f.status()).toBe('ready')
    })

    for (const [end, status] of [['turn-end', 'ready'], ['session-end', 'idle']] as const) {
        test(`a turn of the job taken for the terminal's before the first look still ends (${end})`, async () => {
            const f = await fixture({ synced: false })
            f.write(f.jobPid, JOB, 'bg')
            f.hook('turn-start')
            await f.sync.tick()
            if (end === 'session-end') f.jobGone()
            f.hook(end)
            expect(f.status()).toBe(status)
        })
    }

    test('but not a turn the terminal began itself meanwhile', async () => {
        const f = await fixture({ synced: false })
        f.write(f.jobPid, JOB, 'bg')
        f.hook('turn-start')
        f.hook('turn-start', OWN)
        await f.sync.tick()
        f.hook('turn-end')
        expect(f.status()).toBe('running')
    })

    test('a conversation the terminal has just moved to counts at once', async () => {
        const f = await fixture()
        for (const id of ['after-clear', 'after-resume']) {
            f.hook('turn-end', OWN)
            f.hook('turn-start', id)
            expect(f.status(), id).toBe('running')
        }
    })

    test("also when it is the job's own, opened there", async () => {
        const f = await fixture()
        f.write(f.jobPid, JOB, 'bg')
        await f.sync.tick()
        f.write(f.ownPid, JOB)
        f.hook('turn-start')
        expect(f.status()).toBe('running')
    })

    test("a terminal with no Claude of its own takes the job's hooks as before", async () => {
        const f = await fixture()
        f.write(f.jobPid, JOB, 'bg')
        rmSync(join(f.home, 'sessions', `${f.ownPid}.json`))
        await f.sync.tick()
        f.hook('turn-start')
        expect(f.status()).toBe('running')
    })

    test('a session saved with that conversation gets its hooks, and one without an id goes by the folder', async () => {
        const f = await fixture()
        f.write(f.jobPid, JOB, 'bg')
        f.entries.push({ terminalId: 'attached', cwd: '/elsewhere', cliSessionId: JOB })
        f.hook('turn-start')
        expect([f.status(), f.status('attached')]).toEqual([undefined, 'running'])
        f.resolver.applyEvent({ tool: 'claude', kind: 'turn-start', cwd: f.home, at: Date.now() })
        expect(f.status()).toBe('running')
    })
})
