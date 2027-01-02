import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { AgentStarts } from '../../src/main/firstPrompt'
import { FIRST_WORDS, MAY_HAVE_THEM, openThread, type Opening } from './fixtures/thread-opening'

/** T2236 — a new thread says that its first message is nowhere only when not a character of it was written. */

const NOWHERE: [string, Opening, RegExp][] = [
    ['its terminal did not start', { starts: false }, /did not start/],
    ['the agent was not up within a minute', { ready: false }, /within a minute/],
    ['a question was on its screen', { asks: true }, /asking a question/],
    ['its terminal refused the first write', { refusesFrom: 1 }, /was not sent/],
    ['its terminal went away before the first write', { thenIs: 'gone' }, /is not running/],
    ['its shell ended before the first write', { thenIs: 'exited' }, /has exited/],
    ['it was closed right before the first write', { closes: 'looking' }, /No session with id/]
]
for (const [name, how, note] of NOWHERE) {
    test(`T2236 ${name}: the message is nowhere`, async () => {
        const { result, writes } = await openThread(how)
        expect(writes).toEqual([])
        expect(result).toMatchObject({ messageSent: false, messageUnsent: true, note: expect.stringMatching(note) })
        expect(result.messagePending).toBeUndefined()
    })
}

for (const [name, how, note] of MAY_HAVE_THEM) {
    test(`T2236 ${name}: not told as nowhere`, async () => {
        test.setTimeout(60_000)
        const { result } = await openThread(how)
        expect(result).toMatchObject({ messageSent: false, note: expect.stringContaining(note) })
        expect(result).not.toHaveProperty('messageUnsent')
    })
}

test('T2236 a thread opened without a message has none to miss', async () => {
    const { result } = await openThread({ starts: false, prompt: '' })
    expect(result).toMatchObject({ messageSent: false, note: expect.stringContaining('did not start') })
    expect(result).not.toHaveProperty('messageUnsent')
})

test('T2236 the window hears it with the new session\'s name', async () => {
    const service = new ConversationService({
        session: (id: string) => ({ name: id, cwd: '/', cliToolName: 'claude', cliCommand: 'claude', cliSessionId: '11111111-1111-4111-8111-111111111111' }),
        hasTerminal: () => false, mirror: {}, openFork: async () => ({ sessionId: 'child', name: 't', messageSent: false, messageUnsent: true })
    } as never)
    Object.assign(service, { readRecord: () => ({ turns: [{ role: 'assistant', ts: null, parts: [{ kind: 'text', text: 'ok' }] }], meta: null }) })
    expect(await service.fork('parent', { scope: 'whole', message: FIRST_WORDS, quote: false })).toEqual({ status: 'forked', sessionId: 'child', name: 't', messageSent: false, messageUnsent: true })
})

test('T2236 a message that went in is not told as nowhere', async () => {
    const { result, writes } = await openThread()
    expect(writes).toEqual([FIRST_WORDS, '\r'])
    expect(result).toMatchObject({ messageSent: true })
    expect(result).not.toHaveProperty('messageUnsent')
})

test('T2236 a terminal that comes up after the answer is not given the words', async () => {
    const files: string[] = []
    const starts = new AgentStarts({
        files: { write: (_id: string, text: string) => { files.push(text); return '/f' }, remove() {} }, shellName: async () => 'zsh', hasTerminal: () => true
    } as never)
    let child = ''
    const offer = starts.offer.bind(starts)
    starts.offer = (id, ...rest) => { child = id; offer(id, ...rest) }
    const { result } = await openThread({ starts: false, agentStarts: starts })
    expect(result.messageUnsent).toBe(true)
    expect(await starts.take(child)).toBe('')
    expect(files).toEqual([])
    offer(child, 'claude', FIRST_WORDS, () => true)
    expect(await starts.take(child)).toContain('/f')
})

test('T2236 a session closed or released while it opened gets no words: nowhere, unless the agent was given them', async () => {
    const meanwhile = (service: ControlApiService, id: string): void => service.endControlGeneration(id)
    for (const [how, nowhere] of [[{ meanwhile }, true], [{ meanwhile, ready: false }, true], [{ meanwhile, given: 'ended' }, undefined]] as const) {
        const { result, writes } = await openThread(how)
        expect(writes).toEqual([])
        expect(result.messageSent).toBe(false)
        expect(result.messageUnsent).toBe(nowhere)
    }
})

test('T2236 a thread opened by API, MCP or clim answers as before', async () => {
    const service = new ControlApiService({
        store: { get: () => [{ id: 'ws', name: 'ws', path: '/', sessions: [{ id: 's', name: 's' }] }], set() {} }, broadcast() {}, hookStatus: () => null, relations: {},
        forkConversation: async () => ({ status: 'forked', sessionId: 's', name: 't', messageSent: false, messageUnsent: true, note: 'not sent' }),
        terminals: { events: new EventEmitter(), hasTerminal: () => true }, mirror: new Proxy({}, { get: () => () => false })
    } as unknown as ControlApiDeps)
    Object.assign(service, { getSession: () => ({ id: 's' }), markAiControlled: () => ({}) })
    expect(await service.forkSession('s', { message: FIRST_WORDS, client: 'clim' })).toEqual({ session: { id: 's' }, scope: 'whole', messageSent: false, note: 'not sent' })
})
