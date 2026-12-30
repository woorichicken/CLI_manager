import { test, expect } from '@playwright/test'
import { readFileSync } from 'fs'
import Module from 'module'
import os from 'os'
import path from 'path'
import { Duplex } from 'stream'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { FinishedSessions, type FinishedSessionsDeps } from '../../src/main/FinishedSessions'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { SessionScreenStatusPoller } from '../../src/main/SessionScreenStatus'
import { TranscriptReader } from '../../src/main/TranscriptReader'

/**
 * T1158 — the connection to a terminal daemon drops (another Mac's, or this Mac's own) and is back: what the agent did
 * meanwhile is on the new screen, and nothing may be printed after it. Chat and the sidebar read a screen again only
 * after output, so they stayed on the one from before. Receiving a snapshot is no output: a session at rest
 * does not look at work, and nobody is told twice that it finished. The real client, TerminalManager, TerminalMirror and
 * readers; the daemon and its agent are made up.
 */
type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
const loader = Module as unknown as { _load: Loader }
const realLoad = loader._load
const { TerminalManager, TerminalMirror } = (() => {
    loader._load = function (request, parent, isMain) {
        if (request === 'node-pty') return {}
        if (request === 'electron') return { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [] } }
        return realLoad.call(this, request, parent, isMain)
    }
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return { ...require('../../src/main/TerminalManager'), ...require('../../src/main/TerminalMirror') }
    } finally {
        loader._load = realLoad
    }
})()

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const CLEAR = '\x1b[2J\x1b[H'
const RULE = '─'.repeat(98)
const box = (above: string, typed = ''): string => CLEAR + [above, '', RULE, `❯ ${typed}`, RULE, '  ? for shortcuts'].join('\r\n')
const SCREENS = {
    working: () => box('✻ Working… (3s · esc to interrupt)'),
    done: (typed: string) => box('● 다 했습니다.', typed),
    question: () => CLEAR + readFileSync(path.join(__dirname, 'fixtures/prompts/claude-2.1.319-permission-bash.txt'), 'utf8').trimEnd().split('\n').slice(-30).join('\r\n')
}
type Shown = keyof typeof SCREENS
const POLLED_MS = 1500

async function world(shown: Shown, own = false) {
    const there = { shown, typed: '', sent: [] as string[], attachMs: 0 }
    let pipe: Duplex | null = null
    const draw = (): string => SCREENS[there.shown](there.typed)
    let print = (): void => undefined
    const open = (): Duplex => {
        const mine: Duplex = new Duplex({ read() {}, write(chunk, _encoding, done) { for (const line of String(chunk).split('\n').filter(Boolean)) take(JSON.parse(line)); done() } })
        const say = (message: object): void => void setTimeout(() => mine.destroyed || mine.push(JSON.stringify(message) + '\n'), 5)
        print = () => say({ t: 'output', id: 's', gen: 'g', data: draw() })
        const take = (m: { t: string; rid?: number; data?: string }): void => {
            if (m.t === 'hello') say({ t: 'hello', ok: true, protocol: 3, pid: 1, generation: 'd', features: ['meta', 'foreign', 'host-sessions', 'mouse-encoding'] })
            if (m.t === 'list') say({ t: 'reply', rid: m.rid, ok: true, terminals: [{ id: 's', gen: 'g', pid: 2, cols: 120, rows: 40, exited: null, hostOwn: true }] })
            if (m.t === 'attach') setTimeout(() => say({ t: 'reply', rid: m.rid, ok: true, attach: { gen: 'g', pid: 2, cols: 120, rows: 40, snapshot: draw(), exited: null } }), there.attachMs)
            if (m.t !== 'input' || !m.data) return
            if (m.data === '\r') {
                there.sent.push(there.typed)
                there.typed = ''
            } else there.typed += m.data
            print()
        }
        return (pipe = mine)
    }
    const terminals = new TerminalManager()
    const mirror = new TerminalMirror(terminals)
    let adoptions = 0
    terminals.setHistoryProvider({ prepare: async () => undefined, snapshot: (id: string) => mirror.snapshot(id), clear: () => undefined, adopt: (id: string, s: { data: string }) => mirror.adopt(id, s, s.data).then(() => void adoptions++) })
    const client = new PtyDaemonClient(ptyDaemonPaths(os.tmpdir()), { execPath: '', entry: '' }, { transport: { open, describe: 'mini' } })
    if (own) terminals.setPtyDaemon(client, { spawnNew: false })
    else terminals.setRemoteDaemons({ route: () => ({ target: 'mini', attachOnly: true, meta: {} }), client: () => client })
    const session = { id: 's', name: 's', cwd: '/', cliToolName: 'claude', ...(own ? {} : { remote: { host: 'mini', via: 'daemon', hostOwned: true } }) }
    const connected = (): boolean => client.connected && terminals.terminals.get('s')?.writable !== false
    const refusal = (): string | null => (own || connected() ? null : 'The connection to the host dropped.')
    const service = new ControlApiService({
        store: { get: (key: string) => (key === 'workspaces' ? [{ id: 'w', name: 'w', path: '/', sessions: [session] }] : undefined), set() {} },
        broadcast() {}, hookStatus: () => null, relations: { recordOpened() {} }, mirror, terminals, hostShellLeft: async () => false, remoteInputRefusal: refusal
    } as unknown as ControlApiDeps)
    const chat = new ConversationService({
        session: () => ({ cwd: '/', cliToolName: 'claude', cliSessionId: 'c', ...(own ? {} : { remoteHost: 'mini' }) }), mirror, hasTerminal: () => true, onChange() {}, attachedPty: (id: string) => terminals.attachedPty(id),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }), agentProcess: async () => 'remote', shellLeft: async () => false, inputRefusal: refusal,
        type: (id: string, text: string, allowed?: () => boolean, kind?: string, options?: object) => service.typeForChat(id, text, allowed, kind, options)
    } as unknown as ConstructorParameters<typeof ConversationService>[0])
    const published: string[] = []
    const sidebar = new SessionScreenStatusPoller({
        mirror, hookStatus: () => null, publish: ({ changes }) => void published.push(...changes.map((change) => change.state))
    })
    void terminals.startUnseen('s', '/')
    await expect.poll(() => mirror.screen('s').length).toBeGreaterThan(0)
    await expect.poll(connected).toBe(true)
    // both have read this screen, and no later look of theirs is for output they were still waiting on
    await chat.getConversation('s')
    sidebar.tick()
    await sleep(600)
    sidebar.tick()
    published.length = 0
    return {
        there, mirror, service, chat, sidebar, published, print: () => print(),
        chatShows: async (): Promise<string> => {
            const { working, prompt } = await chat.getConversation('s')
            return prompt ? 'question' : working ? 'working' : 'done'
        },
        sidebarShows: (): string => {
            sidebar.tick()
            return sidebar.snapshot().changes[0]?.state ?? 'idle'
        },
        /** Down, `meanwhile` is what the agent shows by the time it is back; nothing is printed after. */
        dropAndReturn: async (meanwhile: Shown): Promise<void> => {
            const before = adoptions
            const closed = new Promise((resolve) => pipe!.once('close', resolve))
            pipe!.destroy()
            await closed
            there.shown = meanwhile
            await expect.poll(() => adoptions, { intervals: [5], timeout: 10_000 }).toBeGreaterThan(before)
        }
    }
}

const SIDEBAR = { working: 'working', done: 'idle', question: 'waiting' }
for (const own of [false, true]) for (const [before, after] of [['working', 'done'], ['working', 'question'], ['done', 'working'], ['done', 'question'], ['question', 'done']] as [Shown, Shown][]) {
    test(`T1158 ${own ? 'this Mac' : 'another Mac'}: ${before} when the connection dropped, ${after} when it is back`, async () => {
        const { chatShows, sidebarShows, service, dropAndReturn } = await world(before, own)
        expect([await chatShows(), sidebarShows()]).toEqual([before, SIDEBAR[before]])
        await dropAndReturn(after)
        await expect.poll(async () => [await chatShows(), sidebarShows()], { timeout: POLLED_MS }).toEqual([after, SIDEBAR[after]])
        expect(service.getSession('s').awaitingInput).toBe(after === 'question')
    })
}

test('T1158 the queue keeps its rules after a reattach: 1', async () => {
    const { there, chat, dropAndReturn, print } = await world('working')
    expect((await chat.send('s', 'next, please')).status).toBe('queued')
    await dropAndReturn('done')
    await sleep(2 * POLLED_MS)
    expect(there.sent).toEqual([])
    const snapshot = await chat.getConversation('s')
    expect(snapshot.working).toBe(false)
    expect(snapshot.queued).toHaveLength(1)
    print()
    await expect.poll(() => there.sent, { timeout: 8000 }).toEqual(['next, please'])
    await sleep(POLLED_MS)
    expect(there.sent).toEqual(['next, please'])
    expect((await chat.getConversation('s')).queued).toEqual([])
})

test('T1158 the queue keeps its rules after a reattach: 2', async () => {
    const { there, chat, dropAndReturn } = await world('working')
    expect((await chat.send('s', 'first')).status).toBe('queued')
    await dropAndReturn('done')
    await sleep(2 * POLLED_MS)
    expect(there.sent).toEqual([])
    await chat.send('s', 'second')
    await expect.poll(() => there.sent, { timeout: 12_000 }).toEqual(['first', 'second'])
})

test('T1158 the queue keeps its rules after a reattach: 3', async () => {
    const { there, chat, dropAndReturn, print } = await world('working')
    await chat.send('s', 'held')
    Object.assign(there, { shown: 'done', typed: 'draft' })
    print()
    await expect.poll(async () => (await chat.getConversation('s')).queueHeld?.reason, { timeout: 8000 }).toBe('input_busy')
    there.typed = ''
    await dropAndReturn('done')
    await expect.poll(() => there.sent, { timeout: 12_000 }).toEqual(['held'])
})

test('T1158 the queue keeps its rules after a reattach: 4', async () => {
    const { there, chat, dropAndReturn, print } = await world('working')
    await chat.send('s', 'next')
    await sleep(POLLED_MS)
    print()
    await sleep(20)
    await dropAndReturn('done')
    await expect.poll(() => there.sent, { timeout: 12_000 }).toEqual(['next'])
})

test('T1158 the queue keeps its rules after a reattach: 5', async () => {
    const { there, chat, dropAndReturn, print } = await world('working')
    await chat.send('s', 'held')
    Object.assign(there, { shown: 'done', typed: 'draft' })
    print()
    await expect.poll(async () => (await chat.getConversation('s')).queueHeld?.reason, { timeout: 8000 }).toBe('input_busy')
    there.typed = ''
    await dropAndReturn('question')
    await sleep(4000)
    expect((await chat.getConversation('s')).prompt).not.toBeNull()
    await dropAndReturn('done')
    await sleep(8000)
    expect(there.sent).toEqual([])
    expect((await chat.getConversation('s')).queued).toHaveLength(1)
})

test('T1158 the queue keeps its rules after a reattach: 6', async () => {
    const { there, chat, dropAndReturn } = await world('working')
    await chat.send('s', 'next')
    await dropAndReturn('done')
    there.attachMs = 4000
    await dropAndReturn('done')
    await sleep(6000)
    expect(there.sent).toEqual([])
    const { queued, queueHeld } = await chat.getConversation('s')
    expect([queued.length, queueHeld]).toEqual([1, undefined])
})

for (const between of ['question', 'working'] as const) test(`T1158 the queue keeps its rules after a reattach: 7 (${between})`, async () => {
    const { there, chat, dropAndReturn, print } = await world('working')
    await chat.send('s', 'held')
    Object.assign(there, { shown: 'done', typed: 'draft' })
    print()
    await expect.poll(async () => (await chat.getConversation('s')).queueHeld?.reason, { timeout: 8000 }).toBe('input_busy')
    there.typed = ''
    await dropAndReturn(between)
    there.attachMs = 4000
    await dropAndReturn('done')
    await expect.poll(() => there.sent, { timeout: 12_000 }).toEqual(['held'])
})

test('T1158 the queue keeps its rules after a reattach: 8', async () => {
    const { there, chat, dropAndReturn } = await world('working')
    expect((await chat.send('s', 'send now')).status).toBe('queued')
    await dropAndReturn('done')
    const [message] = (await chat.getConversation('s')).queued
    expect((await chat.sendQueuedNow('s', message.id)).status).toBe('sent')
    expect(there.sent).toEqual(['send now'])
    expect((await chat.getConversation('s')).queued).toEqual([])
})

for (const own of [false, true]) test(`T1158 a session at rest whose connection comes and goes never looks at work (${own ? 'this Mac' : 'another Mac'})`, async () => {
    const { mirror, service, chatShows, sidebarShows, published, dropAndReturn } = await world('done', own)
    const read = (): unknown[] => [mirror.outputCount('s'), mirror.lastOutputAt('s'), mirror.lastScreenChangeAt('s')]
    const before = read()
    for (let drops = 0; drops < 3; drops++) {
        await dropAndReturn('done')
        expect(read()).toEqual(before)
        expect([await chatShows(), sidebarShows(), service.getSession('s').state]).toEqual(['done', 'idle', 'idle'])
    }
    expect(published).toEqual([])
})

test('T1158 a finished session is told once: not again after a drop, and once when it ended during one', async () => {
    const { mirror, there, print, dropAndReturn } = await world('working', true)
    const told: string[] = []
    const kept = new Map<string, unknown>()
    const teller = new FinishedSessions({
        store: { get: (key: string) => kept.get(key), set: (key: string, value: unknown) => void kept.set(key, value) },
        enabled: () => true, session: (id: string) => ({ name: id, agent: true, local: true }), related: (parent: string, child: string) => parent === 'lead' && child === 's',
        settle: (id: string) => mirror.flush(id),
        activity: (id: string) => id === 'lead' ? { state: 'resting', changedAt: 0 } : { state: mirror.screenStatus(id).busy ? 'busy' : 'resting', changedAt: mirror.lastScreenChangeAt(id) ?? mirror.lastOutputAt(id) },
        lastWords: async () => ({ text: 'Done.' }), lastTurn: async () => ({ text: 'Done.', at: Date.now() }),
        attempt: async (_to: string, line: string) => (told.push(line), { status: 'sent' }), onTyped() {}, tickMs: 3_600_000, quietMs: 300
    } as unknown as FinishedSessionsDeps)
    const looks = async (): Promise<number> => {
        for (let look = 0; look < 6; look++) await teller.tick().then(() => sleep(100))
        return told.length
    }
    teller.noteInput('s', 'lead', Date.now())
    expect(await looks()).toBe(0)
    await dropAndReturn('done')
    expect(await looks()).toBe(1)
    await dropAndReturn('done')
    expect(await looks()).toBe(1)
    there.shown = 'working'
    print()
    await expect.poll(() => mirror.screenStatus('s').busy).toBe(true)
    await dropAndReturn('done')
    expect(await looks()).toBe(1)
    teller.stop()
})

test('T1158 the same screen taken from its own snapshot is not output: wide characters, a full history, the alternate screen', async () => {
    const { mirror } = await world('done')
    const lines = Array.from({ length: 300 }, (_, line) => `\x1b[3${line % 8}m한글 ${line} ${'가나다 '.repeat(30)}\x1b[0m`).join('\r\n')
    for (const screen of [lines, `${lines}\r\n${box('● 끝.').slice(CLEAR.length)}`, `\x1b[?1049h${CLEAR}  ┃  Build · 모델`]) {
        await mirror.adopt('s', { cols: 120, rows: 40 }, screen)
        const { data, cols, rows } = (await mirror.snapshot('s'))!
        const before = [mirror.outputCount('s'), mirror.snapshotVersion('s')]
        await mirror.adopt('s', { cols, rows }, data)
        expect([mirror.outputCount('s'), mirror.snapshotVersion('s')]).toEqual(before)
    }
})

test('T1158 rewrapping the same Korean text on reattach leaves output and activity unchanged', async () => {
    const mirror = new TerminalMirror(new TerminalManager(), () => 90_000)
    const history = '한글이 섞인 terminal snapshot with a long line'
    const metrics = () => [mirror.lastOutputAt('s'), mirror.outputCount('s'), mirror.lastScreenChangeAt('s')]
    await mirror.adopt('s', { cols: 80, rows: 10 }, history)
    const before = metrics()
    const wide = mirror.screen('s')
    await mirror.adopt('s', { cols: 18, rows: 10 }, history)
    const narrow = mirror.screen('s')
    expect(narrow.length).toBeGreaterThan(wide.length)
    expect(narrow.join('')).toBe(wide.join(''))
    expect(metrics()).toEqual(before)
})

test('T1158 live output still updates Chat and the status dot after a changed snapshot', async () => {
    const { there, mirror, dropAndReturn, print, chatShows, sidebarShows } = await world('working')
    const before = [mirror.outputCount('s'), mirror.lastOutputAt('s')]
    await dropAndReturn('done')
    expect([await chatShows(), sidebarShows()]).toEqual(['done', 'idle'])
    expect([mirror.outputCount('s'), mirror.lastOutputAt('s')]).toEqual(before)
    there.shown = 'question'
    print()
    await expect.poll(async () => [await chatShows(), sidebarShows()]).toEqual(['question', 'waiting'])
    expect(mirror.outputCount('s')).toBe(before[0] + 1)
    expect(mirror.lastOutputAt('s')).toBeGreaterThan(before[1])
})
