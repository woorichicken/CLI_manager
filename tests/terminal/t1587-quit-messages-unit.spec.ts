import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import os from 'node:os'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'

/** T1587 — messages a quit would lose (decision 0023): seen at every moment between the ask and the terminal, or the Chat's own list. */

const nextTurn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

test('a Chat message is on its way, then in the list of those that wait: never in neither', async () => {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 80, rows: 30 }), hasTerminal: () => true } as never)
    let found = (): void => undefined
    const looked = new Promise<void>((resolve) => { found = resolve })
    const chat = new ConversationService({
        session: () => ({ cwd: os.tmpdir(), cliToolName: 'claude', cliSessionId: 'c' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror,
        hasTerminal: () => true,
        writeInput: () => undefined,
        agentProcess: async () => { await looked; return '42' },
        type: async () => true,
        onChange: () => undefined
    } as unknown as ConstructorParameters<typeof ConversationService>[0])
    events.emit('created', 'chat', 80, 30)
    const working = ['✻ Reading… (8s · esc to interrupt)', '', '─'.repeat(60), '❯ ', '─'.repeat(60), '  ? for shortcuts']
    events.emit('output', 'chat', `\x1b[2J\x1b[H${working.join('\r\n')}`)
    await mirror.flush('chat')
    try {
        const sent = chat.send('chat', 'for the next turn')
        for (let i = 0; i < 5; i++) {
            await nextTurn()
            expect([chat.sendsUnderway(), chat.messagesHeld()]).toEqual([['chat'], 0])
        }
        found()
        for (let settled = false; !settled; await nextTurn()) {
            settled = chat.messagesHeld() === 1
            expect(chat.sendsUnderway().length + chat.messagesHeld()).toBeGreaterThan(0)
        }
        expect(await sent).toEqual({ status: 'queued' })
        expect([chat.sendsUnderway(), chat.messagesHeld()]).toEqual([[], 1])
    } finally {
        chat.forget('chat')
        mirror.disposeAll()
    }
})

test('a first prompt is on its way from the opening until the agent runs with it', async () => {
    const state: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'W', path: os.tmpdir(), sessions: [] }] }
    const quiet = new Proxy({}, { get: () => () => false })
    let taken = (): void => undefined
    let withAgent = false
    const api = new ControlApiService({
        store: { get: (key: string) => state[key], set: (key: string, value: unknown) => { state[key] = value } },
        terminals: Object.assign(Object.create(quiet), { events: new EventEmitter(), hasTerminal: () => true }),
        mirror: quiet, broadcast: () => undefined, hookStatus: () => null, relations: quiet,
        sessionFolders: { list: () => [] }, inbox: quiet, checklists: quiet,
        starts: {
            offer: () => undefined,
            agentHasPrompt: () => withAgent,
            outcome: () => new Promise((resolve) => { taken = () => resolve({ kind: 'taken', handedAt: Date.now() }) })
        }
    } as unknown as ControlApiDeps)
    const opened = api.openSession({ workspaceId: 'ws', command: 'claude', prompt: 'begin', client: 't' })
    await nextTurn()
    expect(api.inputUnderway()).toHaveLength(1)
    withAgent = true
    expect(api.inputUnderway(), 'the agent reads it by itself').toEqual([])
    expect(api.inputUnderway(true), 'the update still waits for the completion request').toHaveLength(1)
    withAgent = false
    taken()
    const { session } = await opened
    await nextTurn()
    expect(session.id).toBeTruthy()
    expect(api.inputUnderway()).toEqual([])
    expect(api.inputUnderway(true)).toEqual([])
})
