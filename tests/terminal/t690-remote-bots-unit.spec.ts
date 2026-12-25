import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { RemoteBots, parseRemoteBots, OUTCOME_UNKNOWN_CODE, REMOTE_BOTS_MAX, REMOTE_BOTS_RETRY_MS } from '../../src/main/RemoteBots'
import { ConversationService } from '../../src/main/ConversationService'
import { ControlApiError } from '../../src/main/ControlApiService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { HostSessions, type HostSessionsHost } from '../../src/main/HostSessions'
import { RemoteApiError } from '../../src/main/RemoteControlApi'
import { remoteBotOfSession } from '../../src/renderer/src/hooks/useRemoteBots'

/**
 * T690 — bots on another Mac (decision 0027, 2026-12-19), Electron-less: the host's `GET /v1/bots` read and checked
 * here, a failed host backed off with its last list kept, a press that opens the bot there and waits for slice 3b, and
 * HostSessions showing a session the person closed here again on that press.
 */

const june: HostSessionsHost = { target: 'macmini-june', hostId: 'h-june', name: 'Mac mini june' }
const json = (status: number, body: unknown): { status: number; body: Buffer } => ({ status, body: Buffer.from(JSON.stringify(body)) })

test.describe('T690 bots on another Mac (unit)', () => {
    test('the answer is checked again here: names, ids, counts, a cap, sorted', () => {
        const many = Array.from({ length: REMOTE_BOTS_MAX + 5 }, (_, i) => ({ name: `b${String(i).padStart(3, '0')}`, sessionId: null }))
        expect(parseRemoteBots({ bots: many })).toHaveLength(REMOTE_BOTS_MAX)
        expect(parseRemoteBots({
            bots: [
                { name: 'zeta', sessionId: 'abc-123', needsYou: 2, openItems: 3 },
                { name: 'Event', sessionId: 'x' },
                { name: '../x', sessionId: null },
                { name: 'none', sessionId: null },
                { name: 'alpha', sessionId: 'bad id;rm', needsYou: -1, openItems: 1.5 },
                { name: 'zeta', sessionId: 'dup' },
                null,
                'text'
            ]
        })).toEqual([
            { name: 'alpha', sessionId: null, needsYou: 0, openItems: 0 },
            { name: 'zeta', sessionId: 'abc-123', needsYou: 2, openItems: 3 }
        ])
        expect(parseRemoteBots(null)).toEqual([])
        expect(parseRemoteBots({ bots: 'x' })).toEqual([])
    })

    test('a list per host; an app from before bots shows none quietly; a failure keeps the last list, says why and backs off', async () => {
        let now = 1_000_000
        let answer: () => Promise<{ status: number; body: Buffer }> = async () => json(200, { root: '/r', bots: [{ name: 'event', sessionId: 's-1', needsYou: 1, openItems: 2 }] })
        const calls: string[] = []
        const hosts: HostSessionsHost[] = [june]
        const remote = new RemoteBots({
            hosts: () => hosts,
            call: async (host, request) => {
                calls.push(`${host.target} ${request.method} ${request.path}`)
                return answer()
            },
            show: async () => true,
            apiOn: () => true,
            now: () => now
        })
        expect(await remote.list()).toEqual([{ hostId: 'h-june', hostName: 'Mac mini june', host: 'macmini-june', bots: [{ name: 'event', sessionId: 's-1', needsYou: 1, openItems: 2 }], problem: null }])
        expect(calls).toEqual(['macmini-june GET /v1/bots'])

        answer = async () => { throw new RemoteApiError(409, 'remote_api_off', 'CLI Manager\'s Control API on Mac mini june is not answering.') }
        const failed = await remote.list()
        expect(failed[0].bots.map((b) => b.name)).toEqual(['event'])
        expect(failed[0].problem).toContain('not answering')
        expect(calls).toHaveLength(2)
        // backed off: not asked again within the retry window
        now += REMOTE_BOTS_RETRY_MS - 1
        await remote.list()
        expect(calls).toHaveLength(2)
        now += 2
        answer = async () => json(404, { error: { code: 'no_route', message: 'No route for GET /v1/bots' } })
        expect(await remote.list()).toEqual([{ hostId: 'h-june', hostName: 'Mac mini june', host: 'macmini-june', bots: [], problem: null }])
        expect(calls).toHaveLength(3)
        // another error status keeps the last list and names the host
        answer = async () => json(500, { error: { code: 'internal', message: 'boom' } })
        expect((await remote.list())[0].problem).toBe('Mac mini june: boom')

        // a host turned off: no row, nothing asked
        hosts.length = 0
        expect(await remote.list()).toEqual([])
        expect(calls).toHaveLength(4)
    })

    test('a slow host does not hold the list; one read at a time per host', async () => {
        let release: () => void = () => {}
        const calls: string[] = []
        const remote = new RemoteBots({
            hosts: () => [june],
            call: async () => {
                calls.push('read')
                await new Promise<void>((resolve) => { release = resolve })
                return json(200, { bots: [{ name: 'event', sessionId: null }] })
            },
            show: async () => true,
            apiOn: () => true
        })
        const started = Date.now()
        expect((await remote.list(200))[0].bots).toEqual([])
        expect(Date.now() - started).toBeLessThan(2_000)
        await remote.list(50)
        expect(calls).toHaveLength(1)
        release()
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect((await remote.list(50))[0].bots.map((b) => b.name)).toEqual(['event'])
    })

    test('a press opens the bot on its Mac and waits for its session here; refusals are said, nothing assumed', async () => {
        const calls: string[] = []
        const shown: string[] = []
        let showAnswer = true
        let openAnswer = json(200, { sessionId: 's-new', status: 'resumed' })
        const remote = new RemoteBots({
            hosts: () => [june],
            call: async (_host, request) => {
                calls.push(`${request.method} ${request.path}`)
                return request.method === 'GET' ? json(200, { bots: [{ name: 'event', sessionId: null }] }) : openAnswer
            },
            show: async (host, id) => {
                shown.push(`${host.target} ${id}`)
                return showAnswer
            },
            apiOn: () => true
        })
        await remote.list()
        expect(await remote.open('h-june', 'event')).toEqual({ ok: true, sessionId: 's-new', status: 'resumed' })
        expect(calls).toContain('POST /v1/bots/event/open')
        expect(shown).toEqual(['macmini-june s-new'])

        showAnswer = false
        const notShown = await remote.open('h-june', 'event')
        expect(notShown.ok).toBe(false)
        expect(notShown.ok ? '' : notShown.message).toContain('Keep Sessions Across Restarts')

        openAnswer = json(404, { error: { code: 'bot_not_found', message: 'No bot named event.' } })
        expect(await remote.open('h-june', 'event')).toEqual({ ok: false, message: 'Mac mini june: No bot named event.' })
        openAnswer = json(200, { sessionId: 'bad id', status: 'live' })
        expect((await remote.open('h-june', 'event')).ok).toBe(false)

        const before = calls.length
        expect(await remote.open('h-gone', 'event')).toMatchObject({ ok: false })
        expect(await remote.open('h-june', '../etc')).toEqual({ ok: false, message: 'Not a bot name.' })
        expect(calls).toHaveLength(before)
    })

    test('this Mac\'s Control API off: no other Mac is asked (no token read), the rows say why', async () => {
        let apiOn = false
        const calls: string[] = []
        const remote = new RemoteBots({
            hosts: () => [june],
            call: async (_host, request) => {
                calls.push(request.path)
                return json(200, { bots: [{ name: 'event', sessionId: null }] })
            },
            show: async () => true,
            apiOn: () => apiOn
        })
        expect(await remote.list()).toEqual([{ hostId: 'h-june', hostName: 'Mac mini june', host: 'macmini-june', bots: [], problem: expect.stringContaining('Control API is off'), apiOff: true }])
        expect(await remote.open('h-june', 'event')).toMatchObject({ ok: false, message: expect.stringContaining('Control API is off') })
        expect(calls).toEqual([])
        apiOn = true
        expect((await remote.list())[0].bots.map((b) => b.name)).toEqual(['event'])
        expect(calls).toEqual(['/v1/bots'])
    })

    test('a session is a bot\'s on another Mac only when slice 3b shows it from that very host', () => {
        const marks = new Map([['s-1', { name: 'event', hostName: 'Mac mini june', host: 'macmini-june', hostId: 'h-june' }]])
        expect(remoteBotOfSession(marks, { id: 's-1', remote: { host: 'macmini-june', via: 'daemon', hostOwned: true } } as never)?.name).toBe('event')
        // a host that answered with this Mac's own session id, or another host's session under that id: not that bot
        expect(remoteBotOfSession(marks, { id: 's-1' } as never)).toBeUndefined()
        expect(remoteBotOfSession(marks, { id: 's-1', remote: { host: 'macmini-company', via: 'daemon', hostOwned: true } } as never)).toBeUndefined()
        expect(remoteBotOfSession(marks, { id: 's-1', remote: { host: 'macmini-june', via: 'daemon' } } as never)).toBeUndefined()
    })

    test('a new conversation\'s first message goes through the host\'s wake (the preamble there); then plain typing', async () => {
        const calls: Array<{ path: string; body?: unknown }> = []
        let wakeAnswer = json(200, { status: 'typed', sessionId: 's-new', promptSent: true })
        const remote = new RemoteBots({
            hosts: () => [june],
            call: async (_host, request) => {
                calls.push({ path: request.path, ...(request.body !== undefined ? { body: request.body } : {}) })
                if (request.method === 'GET') return json(200, { bots: [{ name: 'event', sessionId: 's-old', preambleOwed: true }, { name: 'quiet', sessionId: 's-q' }] })
                if (request.path.endsWith('/open')) return json(200, { sessionId: 's-new', status: 'opened' })
                return wakeAnswer
            },
            show: async () => true,
            apiOn: () => true
        })
        await remote.list()
        // the host says it owes; another host's id or a bot that owes nothing does not
        expect(remote.owedPreamble('macmini-june', 's-old')).toMatchObject({ name: 'event' })
        expect(remote.owedPreamble('macmini-june', 's-q')).toBeNull()
        expect(remote.owedPreamble('macmini-company', 's-old')).toBeNull()
        expect(parseRemoteBots({ bots: [{ name: 'x', sessionId: null, preambleOwed: true }] })[0].preambleOwed).toBeUndefined()
        // a press here that opened a new conversation owes too, before any list says so
        expect(await remote.open('h-june', 'event')).toMatchObject({ ok: true, status: 'opened' })
        const owed = remote.owedPreamble('macmini-june', 's-new')
        expect(owed).toMatchObject({ name: 'event' })
        expect(remote.botOf('macmini-june', 's-new')).toBe('event')
        expect(await remote.sendOwed(owed!, 's-new', 'hello')).toBe(true)
        expect(calls.at(-1)).toEqual({ path: '/v1/bots/event/wake', body: { prompt: 'hello', byPerson: true } })
        expect(remote.owedPreamble('macmini-june', 's-new')).toBeNull()
        // a refusal there comes back with its code
        wakeAnswer = json(409, { error: { code: 'awaiting_input', message: 'The session is asking a question.' } })
        await expect(remote.sendOwed({ host: june, name: 'event' }, 's-old', 'x')).rejects.toMatchObject({ status: 409, code: 'awaiting_input' })
    })

    const owingHost = (next: () => Promise<{ status: number; body: Buffer }>, apiOn: () => boolean = () => true): RemoteBots =>
        new RemoteBots({
            hosts: () => [june],
            call: async (_host, request) => (request.method === 'GET' ? json(200, { bots: [{ name: 'event', sessionId: 's-1', preambleOwed: true }] }) : next()),
            show: async () => true,
            apiOn
        })

    test('review (1): an answer lost after the host may have typed it is «maybe sent», never a refusal', async () => {
        for (const lost of [
            async () => { throw new RemoteApiError(504, 'remote_timeout', 'No answer from Mac mini june in time.', undefined, true) },
            async () => { throw new RemoteApiError(502, 'remote_too_large', 'too large', undefined, true) },
            async () => { throw new RemoteApiError(502, 'ssh_failed', 'Connection closed', undefined, true) },
            async () => json(500, { error: { code: 'internal', message: 'boom' } }),
            async () => ({ status: 200, body: Buffer.from('not json') })
        ]) {
            const remote = owingHost(lost)
            await remote.list()
            await expect(remote.sendOwed(remote.owedPreamble('macmini-june', 's-1')!, 's-1', 'hello')).rejects.toMatchObject({ code: OUTCOME_UNKNOWN_CODE })
        }
        const cut = owingHost(async () => { throw new RemoteApiError(502, 'ssh_failed', 'Connection closed', undefined, true) })
        expect(await cut.wake('h-june', 'event', 'say hello')).toMatchObject({ ok: false, message: expect.stringContaining('may or may not') })
        const never = owingHost(async () => { throw new RemoteApiError(502, 'ssh_failed', 'Operation timed out') })
        await never.list()
        await expect(never.sendOwed(never.owedPreamble('macmini-june', 's-1')!, 's-1', 'hello')).rejects.toMatchObject({ code: 'ssh_failed' })
        // a refusal before anything was typed stays a refusal
        const refused = owingHost(async () => { throw new RemoteApiError(409, 'remote_api_off', 'not answering') })
        await refused.list()
        await expect(refused.sendOwed(refused.owedPreamble('macmini-june', 's-1')!, 's-1', 'hello')).rejects.toMatchObject({ code: 'remote_api_off' })
    })

    test('review (2): typed but not submitted there — still owed, the next message goes the same way', async () => {
        let promptSent = false
        const remote = owingHost(async () => json(200, { status: 'typed', promptSent }))
        await remote.list()
        expect(await remote.sendOwed(remote.owedPreamble('macmini-june', 's-1')!, 's-1', 'hello')).toBe(false)
        expect(remote.owedPreamble('macmini-june', 's-1')).not.toBeNull()
        promptSent = true
        expect(await remote.sendOwed(remote.owedPreamble('macmini-june', 's-1')!, 's-1', 'hello')).toBe(true)
        expect(remote.owedPreamble('macmini-june', 's-1')).toBeNull()
    })

    test('Wake… on the screen: anything but promptSent true is unconfirmed, never a success — one sentence, with the host\'s note', async () => {
        const note = 'The prompt was typed, but it was not seen to be submitted. Look at the input box there.'
        const unconfirmed = 'Mac mini june: event\'s session is open, but it is not confirmed the line went in — look there before sending it again.'
        let wakeAnswer = json(200, { status: 'typed', sessionId: 's-1', promptSent: false, note })
        const remote = owingHost(async () => wakeAnswer)
        const wake = () => remote.wake('h-june', 'event', 'say hello')
        expect(await wake()).toEqual({ ok: false, message: `${unconfirmed} ${note}` })
    })

    test('Wake… on the screen: a missing, null or string promptSent, or an unreadable answer, is unconfirmed too', async () => {
        const unconfirmed = 'Mac mini june: event\'s session is open, but it is not confirmed the line went in — look there before sending it again.'
        let wakeAnswer = json(200, {})
        const remote = owingHost(async () => wakeAnswer)
        const wake = () => remote.wake('h-june', 'event', 'say hello')
        for (const body of [{ status: 'typed' }, { promptSent: null }, { promptSent: 'false' }, { promptSent: 'true' }, null]) {
            wakeAnswer = json(200, body)
            expect(await wake(), JSON.stringify(body)).toEqual({ ok: false, message: unconfirmed })
        }
        wakeAnswer = { status: 200, body: Buffer.from('not json') }
        expect(await wake()).toEqual({ ok: false, message: unconfirmed })
        wakeAnswer = json(200, { status: 'typed', sessionId: 's-1', promptSent: true })
        expect(await wake()).toEqual({ ok: true, message: 'Woke event on Mac mini june.' })
    })

    test('review (5): this Mac\'s Control API off — nothing owed here, typed into the terminal as before', async () => {
        let apiOn = true
        const remote = owingHost(async () => json(200, { status: 'typed', promptSent: true }), () => apiOn)
        await remote.list()
        apiOn = false
        expect(remote.owedPreamble('macmini-june', 's-1')).toBeNull()
        apiOn = true
        expect(remote.owedPreamble('macmini-june', 's-1')).not.toBeNull()
    })

    test('review: the Chat keeps no draft to send twice when another Mac\'s answer was lost, and says so', async () => {
        const events = new EventEmitter()
        const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 100, rows: 24 }), hasTerminal: () => true } as never)
        events.emit('created', 's1', 100, 24)
        const rule = '─'.repeat(100)
        events.emit('output', 's1', `\x1b[2J\x1b[H${['⏺ done', '', rule, '❯ ', rule, '  ? for shortcuts'].join('\r\n')}`)
        await mirror.flush('s1')
        let fail: Error = new ControlApiError(502, OUTCOME_UNKNOWN_CODE, 'No answer came back from Mac mini june — the message may or may not have gone.')
        const typed: string[] = []
        const service = new ConversationService({
            session: () => ({ cwd: '/w', cliSessionId: 'c1', cliToolName: 'claude' }),
            reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
            mirror,
            hasTerminal: () => true,
            writeInput: () => undefined,
            type: async (_id, text) => {
                typed.push(text)
                throw fail
            },
            onChange: () => undefined,
            agentProcess: async () => '4242'
        })
        const lost = await service.send('s1', 'hello')
        expect(lost).toEqual({ status: 'sent', notice: expect.stringContaining('may or may not have gone') })
        fail = new ControlApiError(409, 'awaiting_input', 'The session is asking a question.')
        expect((await service.send('s1', 'again')).status).toBe('rejected')
        expect(typed).toEqual(['hello', 'again'])
    })

    test('HostSessions: a press shows a session the person closed here again, and a look asked for during one runs after it', async () => {
        const store = new Map<string, unknown>([['hostSessions', { dismissed: { 'macmini-june': ['s-closed', 's-other'] } }], ['workspaces', []]])
        let lists = 0
        let hold: () => void = () => {}
        const opened: string[] = []
        const hostSessions = new HostSessions({
            store: { get: (key) => store.get(key), set: (key, value) => store.set(key, value) },
            hosts: () => [june],
            list: async () => {
                lists += 1
                if (lists === 1) await new Promise<void>((resolve) => { hold = resolve })
                return [{ id: 's-closed', hostOwn: true, exited: false, meta: { name: 'event' } }, { id: 's-other', hostOwn: true, exited: false }] as never
            },
            open: async (info) => { opened.push(info.id) },
            close: () => {}
        })
        const first = hostSessions.tick()
        await new Promise((resolve) => setTimeout(resolve, 10))
        hostSessions.reveal('macmini-june', 's-closed')
        expect(store.get('hostSessions')).toEqual({ dismissed: { 'macmini-june': ['s-other'] }, ended: {} })
        hold()
        await first
        await expect.poll(() => lists).toBe(2)
        await expect.poll(() => opened).toContain('s-closed')
        expect(opened).not.toContain('s-other')
    })
})
