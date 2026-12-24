import { test, expect } from '@playwright/test'
import { EventEmitter } from 'node:events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ApiInputLog } from '../../src/main/ApiInputLog'
import { BotService, type BotOpenInput, type BotSessionInfo } from '../../src/main/BotService'
import { createBotHome } from '../../src/main/botHomes'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { RemoteBots } from '../../src/main/RemoteBots'
import type { ConversationTurn } from '../../src/shared/conversation'
import { DEFAULT_CONTROL_API } from '../../src/shared/types'
import { memory } from './fixtures/owner-mac'

/** T1402 — a line the person writes for a bot (Wake…, the first Chat message) is the person's in the Chat, on this Mac and on another. */

async function world(live = true) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1402-'))
    const root = path.join(dir, 'bots')
    createBotHome(root, { name: 'ops' })
    const home = path.join(root, 'ops')
    const log = new ApiInputLog(null)
    const store = memory({ workspaces: [{ id: 'w', name: 'ops', path: home, sessions: live ? [{ id: 's-ops', name: 'ops', bot: 'ops', type: 'regular', cwd: home, cliToolName: 'claude' }] : [] }] })
    let typed = ''
    const quiet = new Proxy({}, { get: () => () => false })
    const mirror = {
        attach() {}, flush: async () => {}, hasExited: () => false, bracketedPaste: () => false, showsAwaitingInput: () => false, asksQuestion: () => false, showsBusy: () => false,
        showsIdleInputBox: () => false, lastOutputAt: () => 0, lastScreenChangeAt: () => 0, inputBox: () => ({ typed }), screen: () => [], summary: () => ({ text: '', lastOutputAt: 0 }), isPartial: () => false,
        screenStatus: () => ({ question: null, working: false })
    }
    const opened: BotOpenInput[] = []
    let bots: BotService
    const service: ControlApiService = new ControlApiService({
        store, relations: Object.assign(Object.create(quiet), { list: () => [] }), sessionFolders: { list: () => [] }, inbox: quiet, checklists: quiet, remoteHosts: () => [], hookStatus: () => null, broadcast: () => undefined,
        terminals: {
            events: new EventEmitter(), hasTerminal: () => true, isAlive: () => true, awaitsNewShell: () => false, foregroundBotProcess: async () => '42:10', hasChildProcess: async () => true,
            writeInput: (_id: string, value: string) => { typed = value === '\r' ? '' : typed + value }
        },
        mirror, bots: () => bots,
        noteApiInput: (sessionId: string, text: string, origin: { caller?: string; client?: string }, at: number) => log.note(sessionId, text, { callerId: origin.caller, client: origin.client }, at)
    } as unknown as ControlApiDeps)
    bots = new BotService({
        root: () => root,
        sessions: () => (live ? [{ id: 's-ops', bot: 'ops', workspacePath: home } as BotSessionInfo] : []),
        itemCounts: () => ({ open: 0, needsYou: 0 }),
        // as index.ts wires it
        send: async (sessionId, text, client, caller, guard) =>
            (await service.sendInput(sessionId, { text, submit: true, client, ...(caller ? { caller } : {}), refuseDraft: true, botPreamble: true, ...guard })).submitted !== false,
        open: async (input) => {
            opened.push(input)
            return { sessionId: 's-new', terminalStarted: true, promptSent: true }
        },
        resumeCommand: async (agent) => agent, assign: () => undefined, exited: () => false, close: () => undefined
    })
    const server = new ControlApiServer({ service, store, appVersion: 't1402', homeDir: path.join(dir, 'api') } as never)
    const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
    expect(state.running, state.error).toBe(true)
    const post = async (body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: Buffer }> => {
        const { url, token } = JSON.parse(fs.readFileSync(path.join(dir, 'api', 'control-api.json'), 'utf8')) as { url: string; token: string }
        const answer = await fetch(`${url}/v1/bots/ops/wake`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
        return { status: answer.status, body: Buffer.from(await answer.arrayBuffer()) }
    }
    const book = new RemoteBots({
        hosts: () => [{ target: 'mini', hostId: 'h', name: 'Mini' }], apiOn: () => true, show: async () => true,
        call: (_host, request) => post(request.body, { 'X-Climanager-Forwarded': '1', 'X-Client-Name': 'bots@Book' })
    })
    return {
        service, post, book, opened,
        /** Whether the Chat shows these words as sent through the API. */
        viaApi: (text: string) => {
            const turn = { role: 'user', ts: new Date().toISOString(), parts: [{ kind: 'text', text }] } as unknown as ConversationTurn
            return log.mark('s-ops', [turn])[0].via !== undefined
        },
        stop: async () => {
            await server.stop()
            fs.rmSync(dir, { recursive: true, force: true })
        }
    }
}

test.describe('T1402 a bot woken by the person', () => {
    test('from another Mac: Wake… and the first Chat message are the person\'s', async () => {
        const w = await world()
        try {
            expect(await w.book.wake('h', 'ops', 'look at the queue')).toEqual({ ok: true, message: 'Woke ops on Mini.' })
            expect(w.viaApi('look at the queue')).toBe(false)
            expect(await w.book.sendOwed({ host: { target: 'mini', hostId: 'h', name: 'Mini' }, name: 'ops' }, 's-ops', 'hello there')).toBe(true)
            expect(w.viaApi('hello there')).toBe(false)
        } finally {
            await w.stop()
        }
    })

    test('on this Mac: Wake… is the person\'s', async () => {
        const w = await world()
        try {
            expect(await w.service.wakeBot('ops', 'check the mail', { client: 'app' }, true)).toMatchObject({ status: 'typed', promptSent: true })
            expect(w.viaApi('check the mail')).toBe(false)
        } finally {
            await w.stop()
        }
    })

    test('an agent\'s wake through this Mac\'s API keeps its mark, also when it says a person wrote it', async () => {
        const w = await world()
        try {
            expect((await w.post({ prompt: 'from an agent' }, { 'X-Client-Name': 'clim' })).status).toBe(200)
            expect(w.viaApi('from an agent')).toBe(true)
            expect((await w.post({ prompt: 'claims a person', byPerson: true }, { 'X-Client-Name': 'app' })).status).toBe(200)
            expect(w.viaApi('claims a person')).toBe(true)
            expect((await w.post({ prompt: 'passed on for an agent' }, { 'X-Climanager-Forwarded': '1' })).status).toBe(200)
            expect(w.viaApi('passed on for an agent')).toBe(true)
        } finally {
            await w.stop()
        }
    })

    test('a wake that opens the bot\'s session says whose words its first message is', async () => {
        const w = await world(false)
        try {
            await w.book.wake('h', 'ops', 'morning round')
            await w.post({ prompt: 'nightly' })
            expect(w.opened.map(({ prompt, guard }) => [prompt, (guard as { personWords?: true } | undefined)?.personWords])).toEqual([['morning round', true], ['nightly', undefined]])
        } finally {
            await w.stop()
        }
    })
})
