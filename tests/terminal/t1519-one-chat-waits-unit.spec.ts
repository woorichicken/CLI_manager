import { expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { remoteSyncScript } from '../../src/main/RemoteTranscripts'
import { hasCompany, isShellInput, readerOf } from '../../src/main/shellPrompt'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'

/** T1519 — each Chat is looked after on its own, and a process list that goes round in a circle is read to an end. */

const COLS = 80
const BOX = ['⏺ done', '', '─'.repeat(60), '❯ ', '─'.repeat(60), '  ? for shortcuts']
const WORKING = ['✻ Reading… (8s · esc to interrupt)', ...BOX.slice(1)]
/** two looks after the quiet a queued message waits for */
const SOON_MS = 5_000

type Id = 'a' | 'b'
type Step = 'flush' | 'front' | 'type'

/** Two Claude sessions at work; `waits` holds what the app does for `a` at one step until `release`. */
async function twoChats(waits: Step, late: 'sent' | 'left' | 'fails' = 'sent') {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: 30 }), hasTerminal: () => true } as never)
    const flush = mirror.flush.bind(mirror)
    const open = new Set<string>(['a', 'b'])
    const typed: string[] = []
    const changes: Id[] = []
    let holding = false
    let held = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const wait = async (id: string, step: Step): Promise<void> => {
        if (id !== 'a' || step !== waits || !holding) return
        held++
        await gate
    }
    mirror.flush = async (id) => (await wait(id, 'flush'), flush(id))
    const reader = new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' })
    const chat = new ConversationService({
        session: (id) => (open.has(id) ? { cwd: '/', cliToolName: 'claude', cliSessionId: 'c1' } : null),
        reader, mirror,
        hasTerminal: () => true,
        writeInput: () => undefined,
        attachedPty: () => 'pty',
        agentProcess: async (id) => (await wait(id, 'front'), open.has(id) ? '42' : null),
        type: async (id, text, allowed) => {
            await wait(id, 'type')
            if (allowed && !allowed()) throw Object.assign(new Error('revoked'), { code: 'revoked' })
            typed.push(`${id}: ${text}`)
            if (id === 'a' && late === 'fails') throw new Error('late')
            return !(id === 'a' && late === 'left')
        },
        onChange: (id) => void changes.push(id as Id)
    } as ConstructorParameters<typeof ConversationService>[0])
    const show = async (id: Id, rows: string[]): Promise<void> => {
        events.emit('output', id, `\x1b[2J\x1b[H${rows.join('\r\n')}`)
        await flush(id)
    }
    for (const id of ['a', 'b'] as const) {
        events.emit('created', id, COLS, 30)
        await show(id, WORKING)
        chat.subscribe(id)
    }
    return {
        chat, typed, changes, open, show, release, reader,
        held: () => held,
        hold: () => { holding = true },
        end: () => { release(); chat.forget('a'); chat.forget('b') }
    }
}

for (const step of ['flush', 'front', 'type'] as const) {
    test(`T1519 a Chat that waits (${step}) holds nothing of another, and its own messages go once and in order`, async () => {
        const it = await twoChats(step)
        try {
            for (const text of ['one', 'two']) expect(await it.chat.send('a', text)).toEqual({ status: 'queued' })
            expect(await it.chat.send('b', 'other')).toEqual({ status: 'queued' })
            it.hold()
            await it.show('a', BOX)
            await expect.poll(it.held, { timeout: SOON_MS }).toBeGreaterThan(0)
            it.changes.length = 0
            await it.show('b', BOX)
            await expect.poll(() => it.typed, { timeout: SOON_MS }).toEqual(['b: other'])
            expect(it.changes).toContain('b')
            it.changes.length = 0
            await it.show('b', WORKING)
            await expect.poll(() => it.changes, { timeout: SOON_MS }).toContain('b')
            expect(it.held(), 'one look at a time in one session').toBe(1)
            it.release()
            await expect.poll(() => it.typed, { timeout: SOON_MS }).toEqual(['b: other', 'a: one', 'a: two'])
        } finally {
            it.end()
        }
    })
}

for (const step of ['flush', 'front', 'type'] as const) for (const back of [false, true]) {
    test(`T1519 a session closed while its Chat waits (${step})${back ? ', and shown again' : ''}: what ends late does nothing`, async () => {
        const it = await twoChats(step)
        try {
            expect(await it.chat.send('a', 'one')).toEqual({ status: 'queued' })
            it.hold()
            await it.show('a', BOX)
            await expect.poll(it.held, { timeout: SOON_MS }).toBe(1)
            it.open.delete('a')
            await expect.poll(() => it.chat.isWatched('a'), { timeout: SOON_MS }).toBe(false)
            if (back) {
                it.open.add('a')
                it.chat.subscribe('a')
            }
            it.changes.length = 0
            const reads: string[] = []
            const read = it.reader.read.bind(it.reader)
            it.reader.read = (id, ...rest) => (reads.push(id), read(id, ...rest))
            const bothWait = back && step === 'flush'
            if (bothWait) await expect.poll(it.held, { timeout: SOON_MS, intervals: [20] }).toBe(2)
            it.release()
            await new Promise((resolve) => setTimeout(resolve, 100))
            if (bothWait) expect(reads.filter((id) => id === 'a'), 'a change in the record is for the Chat that is open now').toHaveLength(1)
            await new Promise((resolve) => setTimeout(resolve, back ? 2_500 : 1_000))
            expect(it.typed).toEqual([])
            if (!back) expect([it.changes.filter((id) => id === 'a'), reads.filter((id) => id === 'a')]).toEqual([[], []])
            it.open.add('a')
            expect(await it.chat.getConversation('a')).toMatchObject({ queued: [], unsent: [] })
        } finally {
            it.end()
        }
    })
}

for (const late of ['left', 'fails'] as const) {
    test(`T1519 a message being typed when its session closes (${late}) leaves no «Not sent» row for the next one`, async () => {
        const it = await twoChats('front', late)
        try {
            expect(await it.chat.send('a', 'one')).toEqual({ status: 'queued' })
            const type = (it.chat as unknown as { deps: { type(...args: unknown[]): Promise<boolean> } }).deps
            const real = type.type
            type.type = async (...args) => {
                try {
                    return await real(...args)
                } finally {
                    it.chat.forget('a')
                }
            }
            await it.show('a', BOX)
            await expect.poll(() => it.typed, { timeout: SOON_MS }).toEqual(['a: one'])
            await new Promise((resolve) => setTimeout(resolve, 50))
            expect(await it.chat.getConversation('a')).toMatchObject({ queued: [], unsent: [] })
        } finally {
            it.end()
        }
    })
}

/** The same with the app's own typing: `a` has only a shell in front, or runs on a Mac that does not answer. */
async function twoSessions(where: 'young shell' | 'another Mac') {
    const session = (id: Id) => ({ id, name: id, initialCommand: '/x/claude', cliToolName: 'claude', ...(id === 'a' && where === 'another Mac' ? { remote: { host: 'mini', via: 'daemon', hostOwned: true } } : {}) })
    const state: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'ws', path: '/', sessions: [session('a'), session('b')] }] }
    const store = { get: (key: string) => structuredClone(state[key]), set: (key: string, value: unknown) => { state[key] = structuredClone(value) } }
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: 30 }), hasTerminal: () => true } as never)
    const keys: Record<Id, string[]> = { a: [], b: [] }
    const show = async (id: Id, rows: string[]): Promise<void> => {
        events.emit('output', id, `\x1b[2J\x1b[H${rows.join('\r\n')}`)
        await mirror.flush(id)
    }
    const since = Date.now()
    let agentUp = false
    const shell = (id: string): boolean => id === 'a' && !agentUp
    const terminals = {
        events, hasTerminal: () => true, attachedPty: () => 'pty', hasChildProcess: async () => true, foregroundProgram: async () => '42',
        foregroundReader: async (id: string) => (shell(id) ? 'shell' : 'program'),
        foregroundBotProcess: async (id: string) => (shell(id) ? { shellSince: since } : '42:10'),
        writeInput: (id: Id, data: string) => {
            keys[id].push(data)
            events.emit('output', id, data === '\r' ? `\x1b[2J\x1b[H${WORKING.join('\r\n')}` : `\x1b[4;3H${data}`)
        }
    }
    const service = new ControlApiService({
        store, mirror, terminals, broadcast() {}, hookStatus: () => null, relations: { recordOpened() {} },
        remoteForegroundReader: async (_id: string, withinMs: number) => new Promise((resolve) => setTimeout(resolve, withinMs, null))
    } as unknown as ControlApiDeps)
    const listed = (id: string) => (state.workspaces as Array<{ sessions: Array<{ id: string; remote?: { host: string } }> }>)[0].sessions.find((one) => one.id === id)
    const chat = new ConversationService({
        session: (id: string) => (listed(id) ? { cwd: '/', cliToolName: 'claude', ...(listed(id)!.remote ? { remoteHost: 'mini' } : {}) } : null),
        mirror, hasTerminal: () => true, writeInput() {}, onChange() {}, attachedPty: () => 'pty', agentProcess: async () => '42',
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        type: (id: string, text: string, allowed?: () => boolean, agent?: string, options?: object) => service.typeForChat(id, text, allowed, agent, options)
    } as unknown as ConstructorParameters<typeof ConversationService>[0])
    for (const id of ['a', 'b'] as const) {
        events.emit('created', id, COLS, 30)
        await show(id, WORKING)
        expect(await chat.send(id, `for ${id}`)).toEqual({ status: 'queued' })
    }
    for (const id of ['a', 'b'] as const) await show(id, BOX)
    return {
        keys,
        close: () => { (state.workspaces as Array<{ sessions: unknown[] }>)[0].sessions = [session('b')] },
        startAgent: () => { agentUp = true },
        end: () => { chat.forget('a'); chat.forget('b') }
    }
}

test('T1519 a young shell in one Chat does not hold the message of another; closed meanwhile, its own goes nowhere', async () => {
    const it = await twoSessions('young shell')
    try {
        await expect.poll(() => it.keys.b, { timeout: SOON_MS }).toEqual(['for b', '\r'])
        expect(it.keys.a).toEqual([])
        it.close()
        await new Promise((resolve) => setTimeout(resolve, 1_000))
        it.startAgent()
        await new Promise((resolve) => setTimeout(resolve, 3_000))
        expect(it.keys.a).toEqual([])
    } finally {
        it.end()
    }
})

test('T1519 another Mac that does not answer does not hold the message of a Chat here', async () => {
    const it = await twoSessions('another Mac')
    try {
        const from = Date.now()
        await expect.poll(() => it.keys.b, { timeout: 10_000, intervals: [50] }).toEqual(['for b', '\r'])
        expect(Date.now() - from).toBeLessThan(3_000)
    } finally {
        it.end()
    }
})

type Row = [pid: number, ppid: number, pgid: number, argv: string]
const SHELL: Row = [10, 1, 10, '-zsh']
const CIRCLES: Array<[string, Row[]]> = [
    ['two', [[20, 21, 10, 'node a'], [21, 20, 10, 'node b']]],
    ['three, and one that hangs from them', [[20, 22, 10, 'node a'], [21, 20, 10, 'node b'], [22, 21, 10, 'node c'], [23, 22, 10, 'node d']]],
    ['its own parent', [[20, 20, 10, 'node a']]]
]

test('T1519 parents that go round in a circle: the look ends, and they are not of this terminal', () => {
    for (const [name, circle] of CIRCLES) {
        const rows = [SHELL, ...circle].map(([pid, ppid, pgid, argv]) => ({ pid, ppid, pgid, tpgid: 10, startedAt: 0, command: argv.split(' ')[0], argv }))
        expect(readerOf(10, rows, '-icanon isig'), name).toBe('prompt')
        expect(readerOf(10, rows, 'icanon isig'), name).toBe('shell')
        expect([isShellInput(rows[0], 10, rows), hasCompany(rows[0], 10, rows)], name).toEqual([true, false])
        const agent = { ...rows[1], pid: 30, ppid: 10, argv: 'claude', command: 'claude' }
        expect(hasCompany(rows[0], 10, [...rows, agent]), `${name}, beside a real child`).toBe(true)
        expect(readerOf(10, [{ ...rows[0], tpgid: 77 }, ...rows.slice(1).map((row) => ({ ...row, pgid: 77 }))], ''), `${name}, in front`).toBeNull()
    }
})

test('T1519 the look on another Mac ends too when the terminal itself is in the circle', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1519-'))
    try {
        const list = path.join(dir, 'ps')
        fs.writeFileSync(list, '#!/bin/sh\ncase "$*" in *args=*) printf "10 20 10 20 -zsh\\n20 10 20 20 claude\\n";; *) printf "10 20\\n20 10\\n";; esac\n', { mode: 0o755 })
        fs.writeFileSync(path.join(dir, 'python3'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
        const script = remoteSyncScript([{ sessionId: 's1', tmux: { socket: 'default', name: 'x' }, pid: 10, known: '-', offset: 0 }], '@@@')
        // a group of its own: a walk without an end is a child of the shell, and ends with it
        const child = spawn('/bin/sh', ['-c', script], { detached: true, stdio: ['ignore', 'pipe', 'ignore'], env: { HOME: dir, PATH: `${dir}:/usr/bin:/bin` } })
        let output = ''
        child.stdout.on('data', (chunk) => { output += chunk })
        const limit = setTimeout(() => process.kill(-child.pid!, 'SIGKILL'), 5_000)
        const signal = await new Promise((resolve) => child.on('close', (_code, by) => resolve(by)))
        clearTimeout(limit)
        expect(signal).toBeNull()
        expect(output).toContain('claude')
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
