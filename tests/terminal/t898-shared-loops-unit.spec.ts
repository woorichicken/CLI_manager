import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { ControlApiService } from '../../src/main/ControlApiService'
import type { LoopTypeResult } from '../../src/main/CronService'
import { LoopLauncher, type LoopLauncherDeps } from '../../src/main/LoopLauncher'
import { LoopManager } from '../../src/main/LoopManager'
import { OwnerCalls } from '../../src/main/OwnerCalls'
import { RemoteControlApi } from '../../src/main/RemoteControlApi'
import { SharedLoops } from '../../src/main/SharedLoops'
import { loopRev } from '../../src/main/sharedWorkRows'
import { sandbox } from './fixtures/fake-ssh-host'
import { memory, owner } from './fixtures/owner-mac'

/**
 * T890 — decision 0034 slice 5: a loop begins with no Loop page open, and from another Mac. What must not happen: two
 * agents in one loop, a command typed into an agent instead of the shell, a loop left running that nobody can reach.
 */

interface Shell { alive: boolean; agent: string | null; printed: number; typed: string[]; ignores: number }

function bench(options: { kept?: { agent: string | null }; spoken?: () => boolean; startMs?: number; ignores?: number; neverReady?: boolean; changing?: () => boolean; prompt?: () => Promise<string | null>; turn?: () => Promise<void> } = {}) {
    let now = 1_000_000
    const shells = new Map<string, Shell>()
    const store = memory({ workspaces: [{ id: 'w', name: 'Company', path: '/w', sessions: [] }] })
    const ended: string[] = []
    const prompts: string[] = []
    let told = 0
    let later: { at: number; run: () => void } | null = null
    const loops = new LoopManager(store as never, { writeToTerminal: () => undefined } as never, { rewriteCommand: () => ({ command: 'claude --session-id abc', cliSessionId: 'abc', cliToolName: 'claude' }) } as never, () => undefined,
        (id) => launcher.forget(id), () => options.spoken?.() ?? true)
    const deps: LoopLauncherDeps = {
        loops,
        alive: (id) => shells.get(id)?.alive === true,
        alone: async (_id, work) => {
            await options.turn?.()
            return work()
        },
        startTerminal: async (id) => {
            now += options.startMs ?? 1
            if (options.kept && !shells.has(id)) {
                shells.set(id, { alive: true, agent: options.kept.agent, printed: 0, typed: [], ignores: 0 })
                return true
            }
            shells.set(id, { alive: true, agent: null, printed: options.neverReady ? 0 : now, typed: [], ignores: options.ignores ?? 0 })
            return false
        },
        foreground: async (id) => shells.get(id)?.agent ?? null,
        lastOutputAt: (id) => shells.get(id)?.printed ?? 0,
        write: (id, data) => {
            if (options.changing?.()) return 'The terminal is changing to the new version.'
            const shell = shells.get(id)!
            shell.typed.push(shell.agent ? `agent:${data}` : data)
            if (data === '\x03') {
                if (shell.agent && shell.ignores-- <= 0) shell.agent = null
            } else if (!shell.agent) shell.agent = '77'
            shell.printed = now
            return null
        },
        end: (id) => {
            ended.push(id)
            shells.get(id)!.alive = false
        },
        typePrompt: async (_id, prompt) => {
            prompts.push(prompt)
            return options.prompt?.() ?? null
        },
        changed: () => void (told += 1),
        now: () => now,
        sleep: async (ms) => {
            now += ms
            if (later && now >= later.at) later.run()
        }
    }
    const launcher: LoopLauncher = new LoopLauncher(deps)
    const only = (): Shell => [...shells.values()][0]
    return { launcher, loops, shells, ended, prompts, only, told: () => told, at: (ms: number, run: () => void) => void (later = { at: now + ms, run }) }
}

test.describe('T890 a loop with no page', () => {
    test('removed while its restart waits its turn: no shell is started for it', async () => {
        let turn = Promise.resolve()
        const b = bench({ turn: () => turn })
        const project = await b.launcher.create('w')
        let next: () => void = () => undefined
        turn = new Promise((resolve) => { next = resolve })
        const restarted = b.launcher.launch(project.id, { restart: true })
        b.launcher.remove(project.id)
        next()
        await expect(restarted).rejects.toMatchObject({ code: 'unknown_loop' })
        expect(b.only().alive).toBe(false)
    })

    test('made: its shell is started, Claude in it, then the prompt; made again while it runs, nothing is typed', async () => {
        const b = bench()
        const project = await b.launcher.create('w', '/loop 10m look')
        expect(b.only().typed).toEqual(['claude --session-id abc\r'])
        await expect.poll(() => b.prompts).toEqual(['/loop 10m look'])
        await expect(b.launcher.create('w', 'again')).rejects.toMatchObject({ code: 'loop_running' })
        await expect(b.launcher.launch(project.id)).rejects.toMatchObject({ code: 'loop_running' })
        expect(b.shells.size).toBe(1)
        expect(b.only().typed).toHaveLength(1)
        expect(b.prompts).toHaveLength(1)
        expect(b.loops.getState().projects).toHaveLength(1)
    })

    test('two starts at once: one agent', async () => {
        const b = bench()
        const both = await Promise.allSettled([b.launcher.create('w'), b.launcher.create('w')])
        expect(both.map((entry) => entry.status).sort()).toEqual(['fulfilled', 'rejected'])
        expect(b.only().typed).toEqual(['claude --session-id abc\r'])
    })

    test('restarted: what runs is ended first and the conversation goes on; one that will not end gets nothing typed', async () => {
        const b = bench({ ignores: 2 })
        const project = await b.launcher.create('w')
        await b.launcher.launch(project.id, { restart: true })
        expect(b.only().typed.slice(1)).toEqual(['agent:\x03', 'agent:\x03', 'agent:\x03', '\x03', 'claude --resume abc\r'])

        b.only().ignores = 50
        await expect(b.launcher.launch(project.id, { restart: true })).rejects.toMatchObject({ code: 'loop_not_ending' })
        expect(b.only().typed.filter((line) => line.startsWith('agent:claude'))).toEqual([])
        expect(b.only().typed.at(-1)).toBe('agent:\x03')
    })

    test('its terminal\'s daemon is changing its code: whoever starts it is told, and nothing is typed', async () => {
        let changing = true
        const b = bench({ changing: () => changing, spoken: () => false })
        await expect(b.launcher.create('w', 'look')).rejects.toMatchObject({ code: 'loop_not_started', message: expect.stringContaining('changing to the new version') })
        expect([b.only().typed, b.prompts]).toEqual([[], []])
        changing = false
        await b.launcher.create('w', 'look')
        expect(b.only().typed.at(-1)).toBe('claude --session-id abc\r')
    })

    test('a shell that never comes up gets nothing typed, and can be started later', async () => {
        const b = bench({ neverReady: true })
        await expect(b.launcher.create('w')).rejects.toMatchObject({ code: 'loop_not_started' })
        expect(b.only().typed).toEqual([])
        await b.launcher.create('w')
        expect(b.only().typed).toEqual(['\x03', 'claude --session-id abc\r'])
    })

    test('one that takes seconds to leave is waited for, then started again', async () => {
        const b = bench()
        const project = await b.launcher.create('w')
        b.only().ignores = 1_000
        b.at(6_000, () => void (b.only().agent = null))
        await b.launcher.launch(project.id, { restart: true })
        expect(b.only().typed.at(-1)).toBe('claude --resume abc\r')
    })

    test('nothing was ever said in it: begun anew, not resumed', async () => {
        const b = bench({ spoken: () => false })
        const project = await b.launcher.create('w')
        await b.launcher.launch(project.id, { restart: true })
        expect(b.only().typed.at(-1)).toBe('claude --session-id abc\r')
    })

    test('its shell exited: a new one, and Claude in it', async () => {
        const b = bench()
        const project = await b.launcher.create('w')
        b.only().alive = false
        await b.launcher.launch(project.id)
        expect(b.only().typed).toEqual(['claude --resume abc\r'])
    })

    test('kept by the terminal daemon: at work it is running, an idle shell is used at once', async () => {
        const busy = bench({ kept: { agent: '77' } })
        await expect(busy.launcher.create('w')).rejects.toMatchObject({ code: 'loop_running' })
        expect(busy.only().typed).toEqual([])
        const idle = bench({ kept: { agent: null } })
        await idle.launcher.create('w')
        expect(idle.only().typed).toEqual(['\x03', 'claude --session-id abc\r'])
    })

    test('started again before the first prompt went in: only the new one counts', async () => {
        const answers: Array<(problem: string | null) => void> = []
        const b = bench({ prompt: () => new Promise((resolve) => answers.push(resolve)) })
        const project = await b.launcher.create('w', 'one')
        await b.launcher.launch(project.id, { restart: true, prompt: 'two' })
        answers[1](null)
        answers[0]('released')
        await new Promise((resolve) => setTimeout(resolve, 10))
        expect(b.launcher.problem(project.id)).toBeNull()
    })

    test('a prompt that did not go in is said until the next start; removed, its terminal is ended', async () => {
        let answer: string | null = 'It asks a question first.'
        const b = bench({ prompt: async () => answer })
        const project = await b.launcher.create('w', 'go')
        await expect.poll(() => b.launcher.problem(project.id)).toBe('It asks a question first.')
        expect(b.told()).toBe(1)
        answer = null
        await b.launcher.launch(project.id, { restart: true, prompt: 'go' })
        expect(b.launcher.problem(project.id)).toBeNull()

        b.launcher.remove(project.id)
        expect(b.ended).toEqual([...b.shells.keys()])
        expect(b.loops.getState()).toEqual({ projects: [], sessions: [] })
        await expect(b.launcher.launch(project.id)).rejects.toMatchObject({ code: 'unknown_loop' })
    })
})

test('T890 asked of the Mac it runs on: made, started, restarted, removed; a loop that is not the one seen is left alone', async () => {
    const box = sandbox({ tmux: false, apiForward: true })
    const b = bench()
    const mini = await owner(box, {
        store: memory({ workspaces: [{ id: 'w', name: 'Company', path: '/w', sessions: [] }] }) as never,
        loops: () => b.loops.getState(), loopLauncher: () => b.launcher
    })
    try {
        const api = new RemoteControlApi({ sshBinary: path.join(box.bin, 'ssh'), controlDir: path.join(box.root, 'control'), thisMac: 'Book', timeoutMs: 8_000 })
        const calls = new OwnerCalls({
            hostOf: () => ({ host: { target: 'mini', hostId: 'h-mini', name: 'Mini' }, reachable: true, older: false }), nameOf: () => 'Mini', apiOn: () => true, readAgain: async () => true,
            call: (host, request) => api.forward(host.target, host.name, { ...request, contentType: 'application/json', client: 'shared' })
        })
        const shared = new SharedLoops({ ask: (mac, request) => calls.ask(mac, request) })
        expect(await shared.create('m', { project: 'Company', prompt: '/loop 5m x' })).toEqual({ ok: true, value: null })
        const [project] = b.loops.getState().projects
        expect(b.prompts).toEqual(['/loop 5m x'])
        const rev = loopRev(project)
        expect(await shared.act('m', project.id, 'start', rev)).toMatchObject({ ok: false, message: expect.stringContaining('is running') })
        expect(await shared.act('m', project.id, 'remove', '0'.repeat(16))).toMatchObject({ ok: false, changed: true })
        expect(await shared.act('m', project.id, 'restart', rev)).toEqual({ ok: true, value: null })
        expect(await shared.act('m', project.id, 'remove', rev)).toEqual({ ok: true, value: null })
        expect(b.loops.getState().projects).toEqual([])
        expect(await shared.create('m', { project: 'Nowhere' })).toMatchObject({ ok: false, message: expect.stringContaining('No workspace') })
        for (const bad of [null, {}, { project: ' ' }, { project: 'w', prompt: 5 }]) expect(await shared.create('m', bad)).toEqual({ ok: false, message: 'Not a loop.' })
        for (const [id, action] of [['../x', 'start'], [project.id, 'constructor'], [project.id, 'input']]) expect(await shared.act('m', id, action, rev)).toEqual({ ok: false, message: 'Not a loop.' })
    } finally {
        await mini.stop()
        fs.rmSync(box.root, { recursive: true, force: true })
    }
})

test('T898 a first prompt nobody saw go in is not called unsent: it may be in, and sent again it would run twice', async () => {
    const say = async (typed: LoopTypeResult): Promise<string | null> => ControlApiService.prototype.typeFirstLoopPrompt.call({
        controlGeneration: () => 1, waitForStartup: async () => true, typeIntoLoop: async () => typed,
        deps: { mirror: { showsAwaitingInput: () => false }, terminals: { foregroundProgram: async () => 'claude' } }
    } as unknown as ControlApiService, 'term', 'go')
    expect(await say('submitted')).toBeNull()
    for (const maybe of ['lost', 'released'] as const) {
        expect(await say(maybe), maybe).toMatch(/check the (loop|terminal) before sending/)
        expect(await say(maybe), maybe).not.toMatch(/not sent/)
    }
    expect(await say('ended')).toMatch(/was not typed/)
})
