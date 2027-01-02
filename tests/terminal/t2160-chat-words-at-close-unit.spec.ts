import { test, expect } from '@playwright/test'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { ControlApiError, ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { CRON_IDLE_CLOSE_MS, CronService, type CronBackgroundDeps, type CronServiceDeps } from '../../src/main/CronService'
import { CronStore } from '../../src/main/CronStore'
import { InboxStore } from '../../src/main/InboxStore'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import type { CronRunConversation } from '../../src/shared/autocron'
import type { InboxKind, TerminalSession, Workspace } from '../../src/shared/types'

/** What a person wrote in a session's Chat, when something other than the person closes that session. */

const WORDS = 'please also check the blue one'
const PHONE = { origin: 'device:one', allowed: () => true }

async function desk() {
    const data: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'test', path: '/w', sessions: [{ id: 'lead' }] }] }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = value } }
    const sessions = () => (data.workspaces as Workspace[])[0].sessions
    const live = { working: false, exited: false, agentLeft: false, chatDraft: false, typed: '', output: 0 }
    const writes: string[] = []
    let onFlush = (): void => undefined
    const rule = '─'.repeat(80)
    const mirror = {
        attach() {}, detach() {}, size: () => null, isPartial: () => false,
        screen: () => [live.working ? '✻ Working… (esc to interrupt)' : '', rule, '❯ ' + live.typed, rule],
        flush: async () => { onFlush(); return true },
        lastOutputAt: () => live.output, lastScreenChangeAt: () => live.output,
        hasExited: (id: string) => id !== 'lead' && live.exited,
        showsBusy: () => live.working, showsIdleInputBox: () => false,
        showsAwaitingInput: () => false, asksQuestion: () => false, bracketedPaste: () => false,
        inputBox: () => ({ typed: live.typed, typedRows: live.typed ? 1 : 0 }), codexInput: () => null
    }
    const terminals = {
        events: new EventEmitter(), hasTerminal: () => true, awaitsNewShell: () => false, showsLiveScreen: () => true,
        personTypedSince: () => false, killTerminal: () => undefined, forgetSession: () => undefined,
        hasChildProcess: async () => !live.agentLeft, foregroundProgram: async () => live.agentLeft ? null : '42',
        foregroundReader: async () => live.agentLeft ? 'shell' : 'program',
        writeInput: (_id: string, text: string) => {
            writes.push(text)
            live.typed = text === '\r' ? '' : live.typed + text
            return true
        }
    }
    const inbox = new InboxStore(store)
    const service: ControlApiService = new ControlApiService({
        store, inbox, terminals, mirror, broadcast: () => undefined, hookStatus: () => null,
        hasOtherApiInput: () => false, hasChatDraft: () => live.chatDraft,
        chatMessagesLeft: (id: string) => chat.messagesLeft(id),
        onSessionForgotten: (id: string) => { chat.forget(id); inbox.forget(id) },
        checklists: new ChecklistStore(store),
        relations: { recordOpened() {}, forget() {} }
    } as unknown as ControlApiDeps)
    const chat: ConversationService = new ConversationService({
        session: (id: string) => sessions().find((s) => s.id === id), mirror,
        hasTerminal: terminals.hasTerminal, writeInput: terminals.writeInput,
        reader: new TranscriptReader({ claudeConfigDir: () => '/unused', codexHome: () => '/unused' }),
        agentProcess: async () => live.agentLeft ? null : '42', type: service.typeForChat.bind(service), onChange: () => undefined
    } as unknown as ConstructorParameters<typeof ConversationService>[0])
    chat['ensureTimer'] = () => undefined
    const { id } = (await service.openSession({ workspaceId: 'ws', client: 'test', caller: 'lead', role: 'work' })).session
    const session = () => sessions().find((s) => s.id === id)
    Object.assign(session()!, { cwd: '/w', cliToolName: 'claude', cliSessionId: '00000000-0000-4000-8000-000000002160' })
    const answer = async (close: () => unknown): Promise<string> => {
        try {
            await close()
            return 'closed'
        } catch (error) {
            const { code, message, details } = error as ControlApiError
            expect(message).not.toContain(WORDS)
            expect(session(), 'still here').toBeTruthy()
            return [code, details?.reason, message.match(/\((\d+)\)/)?.[1]].filter(Boolean).join(' ')
        }
    }
    return {
        data, store, live, writes, service, chat, inbox, id, session,
        patch: (patch: Partial<TerminalSession>) => Object.assign(session()!, patch),
        duringFlush: (work: () => void) => { onFlush = () => { onFlush = () => undefined; work() } },
        /** Written while the agent works; the turn has then ended, and the next look at the queue has not come. */
        queue: async (words = WORDS, from?: typeof PHONE) => {
            live.working = true
            live.output++
            expect(await chat.send(id, words, from)).toMatchObject({ status: 'queued' })
            live.working = false
            live.output++
        },
        round: () => chat['pollRound'](),
        unsent: async () => (await chat.getConversation(id)).unsent ?? [],
        discardAll: async () => {
            const { queued, unsent = [] } = await chat.getConversation(id)
            for (const row of [...queued, ...unsent]) expect(chat.discardQueued(id, row.id)).toBe(true)
        },
        byLead: () => answer(async () => service.closeOwnedWork(id, 'lead', await service.agentsLeft(id))),
        unlessDraft: () => answer(() => service.closeSessionUnlessDraft(id)),
        plain: () => answer(() => service.closeSession(id))
    }
}

type Desk = Awaited<ReturnType<typeof desk>>

/** Ways a message comes to rest in the Chat without reaching the agent. */
const LEFT: Record<string, (it: Desk) => Promise<void>> = {
    'waits for its turn': (it) => it.queue(),
    'waits, from a phone': (it) => it.queue(WORDS, PHONE),
    'was for another conversation': async (it) => {
        await it.queue()
        it.patch({ cliSessionId: '00000000-0000-4000-8000-000000002161' })
        await it.round()
        expect(await it.unsent()).toMatchObject([{ reason: 'conversation_changed' }])
    },
    'was for an agent that ended to its shell': async (it) => {
        await it.queue()
        it.live.agentLeft = true
        await it.round()
        expect(await it.unsent()).toMatchObject([{ reason: 'no_agent' }])
    },
    'waits in a session of another Mac': async (it) => {
        it.patch({ remote: { host: 'example.invalid', via: 'daemon' } })
        await it.queue()
    }
}

test.describe('T2160 a message in Chat that has not gone', () => {
    for (const [how, leave] of Object.entries(LEFT)) {
        test(`keeps the session until the person discards it: ${how}`, async () => {
            const it = await desk()
            await leave(it)
            expect(await it.byLead()).toBe('unsafe_close chat_unsent 1')
            expect(await it.unlessDraft()).toBe('input_busy 1')
            expect(it.writes).toEqual([])
            await it.discardAll()
            expect(await it.byLead()).toBe('closed')
        })

        test(`does not hold up a plain close: ${how}`, async () => {
            const it = await desk()
            await leave(it)
            expect(await it.plain()).toBe('closed')
            expect(it.session()).toBeUndefined()
            expect(it.chat.messagesHeld()).toBe(0)
        })
    }

    test('all of them are counted, and none is left once they went', async () => {
        const it = await desk()
        await it.queue('one')
        await it.queue('two')
        expect(await it.unlessDraft()).toBe('input_busy 2')
        await it.round()
        expect(it.writes).toEqual(['one', '\r'])
        expect(await it.unlessDraft()).toBe('input_busy 1')
        await it.round()
        expect(await it.unlessDraft()).toBe('closed')
    })

    test('after the shell exited it is still there to copy or discard', async () => {
        const it = await desk()
        await it.queue()
        it.live.exited = true
        await it.round()
        expect(await it.unsent()).toMatchObject([{ reason: 'exited' }])
        expect(await it.unlessDraft()).toBe('input_busy 1')
        await it.discardAll()
        expect(await it.unlessDraft()).toBe('closed')
    })

    test('a phone that is disconnected takes its message along', async () => {
        const it = await desk()
        await it.queue(WORDS, PHONE)
        expect(await it.byLead()).toBe('unsafe_close chat_unsent 1')
        it.chat.dropQueuedFrom(PHONE.origin)
        expect(await it.byLead()).toBe('closed')
    })

    test('a session with no Chat to open is not held', async () => {
        for (const close of ['byLead', 'unlessDraft'] as const) {
            const it = await desk()
            await it.queue()
            it.patch({ cliToolName: undefined })
            expect(await it[close]()).toBe('closed')
        }
    })

    for (const [how, ends] of [
        ['its shell exits', (it: Awaited<ReturnType<typeof desk>>) => { it.live.exited = true }],
        ['its agent is no longer known', (it: Awaited<ReturnType<typeof desk>>) => { it.patch({ cliToolName: undefined }) }]
    ] as const) {
        test(`a draft there when the close was asked keeps the session, though ${how} while the close reads the screen`, async () => {
            const it = await desk()
            it.live.chatDraft = true
            it.duringFlush(() => ends(it))
            expect(await it.unlessDraft()).toBe('input_busy')
        })
    }

    test('one sent, or a draft begun, while the close reads the screen keeps the session', async () => {
        const sent = await desk()
        sent.duringFlush(() => void sent.chat.send(sent.id, WORDS))
        expect(await sent.unlessDraft()).toBe('input_busy 1')
        const begun = await desk()
        begun.duringFlush(() => { begun.live.chatDraft = true })
        expect(await begun.unlessDraft()).toBe('input_busy')
    })
})

type Closable = (id: string) => { found: TerminalSession; agent: CronRunConversation['agent']; id: string } | null

/** The app's own rule for which hidden session may be closed, from src/main/index.ts. */
function closableRule(it: Desk): Closable {
    const source = fs.readFileSync(path.resolve(__dirname, '../../src/main/index.ts'), 'utf8')
    const pattern = source.match(/^const CONVERSATION_ID = .*$/m)![0]
    const from = source.indexOf('const closableCronSession = ')
    const rule = source.slice(from, source.indexOf('\n}\n', from) + 3)
    const code = ts.transpile(`${pattern}\n${rule}\nreturn closableCronSession`, { target: ts.ScriptTarget.ES2022 })
    return new Function('store', 'controlApiService', code)(it.store, it.service) as Closable
}

/** What the app's own sweep reads of a hidden session, from src/main/index.ts. */
function sweptState(it: Desk): (id: string) => { kind: string; since?: number } {
    const source = fs.readFileSync(path.resolve(__dirname, '../../src/main/index.ts'), 'utf8')
    const from = source.indexOf('state: (sessionId) => {', source.indexOf('hiddenSessionIds: () =>'))
    const code = ts.transpile(`return ${source.slice(from + 'state: '.length, source.indexOf('\n        },', from))}}`, { target: ts.ScriptTarget.ES2022 })
    const terminalMirror = {
        has: () => true, hasExited: () => false, behindSince: () => null, screen: () => [], lastOutputAt: () => 1, lastScreenChangeAt: () => 1,
        screenStatus: () => ({ busy: it.live.working, question: null })
    }
    return new Function('terminalMirror', 'screenBackground', 'conversationService', code)(terminalMirror, () => null, it.chat)
}

/** The app's own close of a hidden session at rest, from src/main/index.ts. */
function restingClose(it: Desk, closable: Closable): (id: string) => CronRunConversation | null {
    const source = fs.readFileSync(path.resolve(__dirname, '../../src/main/index.ts'), 'utf8')
    const from = source.indexOf('close: (sessionId) => {', source.indexOf('hiddenSessionIds: () =>'))
    const code = ts.transpile(`return ${source.slice(from + 'close: '.length, source.indexOf('\n        },', from))}}`, { target: ts.ScriptTarget.ES2022 })
    return new Function('closableCronSession', 'inbox', 'controlApiService', 'savedCommandOf', 'claudeHomeOf', code)(closable, it.inbox, it.service, () => undefined, () => undefined)
}

/** One run of a job whose hidden session is the desk's, at rest for longer than Autocron waits. */
async function resting(it: Desk, state: (id: string) => unknown = () => ({ kind: 'idle', since: 1 }), more: Partial<CronBackgroundDeps> = {}) {
    const log: string[] = []
    const close = restingClose(it, closableRule(it))
    let now = Date.now()
    it.patch({ hidden: true })
    const cron = new CronService({
        store: new CronStore(it.store as never),
        openSession: async () => ({ sessionId: it.id, terminalStarted: true, promptSent: true }),
        loops: () => ({ projects: [], sessions: [] }), typeIntoLoop: async () => 'submitted', hasTerminal: () => false,
        attachedPty: () => 'pty', loopRefusal: async () => null, ensureMainWindow: async () => undefined,
        apiOn: () => true, notify: () => undefined, focusSession: () => true,
        background: {
            hiddenSessionIds: () => it.service.hiddenSessionIds(),
            state,
            reveal: (id) => { if (it.service.revealSession(id)) log.push('shown') },
            close: (id) => {
                const kept = close(id)
                if (kept) log.push('closed')
                return kept
            },
            discard: async () => false, resume: async () => 'resumed', askPerson: () => undefined, ...more
        },
        now: () => now
    } as CronServiceDeps)
    const made = cron.create({ name: 'job', schedule: '0 8 * * *', agent: 'claude', cwd: '/w', prompt: 'go' }, 'app')
    if (!made.ok) throw new Error(made.message)
    await cron.runNow(made.cron.id)
    now += CRON_IDLE_CLOSE_MS * 2
    return { log, tick: () => cron.tick() }
}

const ask = (it: Desk, patch: Record<string, unknown> = {}): string => {
    const list = it.service.createChecklist({ title: 'Colours', items: ['Pick'], client: 'test' }).checklist.id
    it.service.updateChecklistItem(list, 1, { status: 'needs_you', ask: { text: 'Red or blue?' }, assignee: `session:${it.id}`, ...patch }, it.id)
    return list
}

/** What waits on the person in a hidden session, and how that ends. */
const WAITS: Record<string, { begin: (it: Desk) => unknown; end: (it: Desk) => unknown }> = {
    'a draft in its Chat box': { begin: (it) => { it.live.chatDraft = true }, end: (it) => { it.live.chatDraft = false } },
    'a draft in its Chat box, its shell gone': {
        begin: (it) => Object.assign(it.live, { chatDraft: true, exited: true }), end: (it) => { it.live.chatDraft = false }
    },
    'a message that waits for its turn': { begin: (it) => it.queue(), end: (it) => it.discardAll() },
    'a message that was not sent': { begin: LEFT['was for another conversation'], end: (it) => it.discardAll() },
    'a checklist question with no answer yet': {
        begin: (it) => ask(it), end: (it) => it.service.updateChecklistItem('Colours', 1, { status: 'canceled' })
    }
}

test.describe('T2161 a hidden Autocron session that rests', () => {
    for (const [what, { begin, end }] of Object.entries(WAITS)) {
        test(`is shown once instead of closed: ${what}`, async () => {
            const it = await desk()
            await begin(it)
            const { log, tick } = await resting(it)
            await tick()
            expect(log).toEqual(['shown'])
            expect(it.session()).toBeTruthy()
            expect(it.session()!.hidden).toBeUndefined()
            await tick()
            await end(it)
            await tick()
            expect(log, 'neither again nor closed later').toEqual(['shown'])
            expect(await it.plain()).toBe('closed')
        })

        test(`is closed when that ended before: ${what}`, async () => {
            const it = await desk()
            await begin(it)
            await end(it)
            const { log, tick } = await resting(it)
            await tick()
            expect(log).toEqual(['closed'])
            expect(it.session()).toBeUndefined()
        })
    }

    test('stays as it is while the app types a line of its own into it', async () => {
        const it = await desk()
        const { log, tick } = await resting(it, sweptState(it))
        let typed = (): void => undefined
        it.chat['deps'].type = () => new Promise<boolean>((resolve) => { typed = () => resolve(true) })
        const notice = it.chat.deliverNotice(it.id, '[Session finished · one] done', 0, { appLine: true })
        await expect.poll(() => it.chat.messagesLeft(it.id)).toBe(1)
        await tick()
        expect(log, 'neither shown nor closed').toEqual([])
        typed()
        expect(await notice).toEqual({ status: 'sent' })
        await tick()
        expect(log).toEqual(['closed'])
    })

    test('is closed as before with nothing of the person in it', async () => {
        const plain = await desk()
        const first = await resting(plain)
        await first.tick()
        expect(first.log).toEqual(['closed'])
        const elsewhere = await desk()
        ask(elsewhere, { assignee: 'session:lead' })
        const second = await resting(elsewhere)
        await second.tick()
        expect(second.log).toEqual(['closed'])
    })
})

test.describe('T2271 a hidden Autocron session that asked for the person in the inbox', () => {
    const request = (it: Desk, client = 'claude-code', kind: InboxKind = 'login') => it.inbox.add({ sessionId: it.id, kind, text: 'Sign in to the bank', client }).request

    for (const kind of ['login', 'question'] as const) test(`is shown once instead of closed while that is unread, and the request stays: ${kind}`, async () => {
        const it = await desk()
        request(it, undefined, kind)
        const { log, tick } = await resting(it)
        await tick()
        await tick()
        expect(log).toEqual(['shown'])
        expect(it.session()).toBeTruthy()
        expect(it.inbox.unreadCount()).toBe(1)
    })

    for (const kind of ['review', 'other'] as const) test(`is closed as before when it only told them something: ${kind}`, async () => {
        const it = await desk()
        request(it, undefined, kind)
        const { log, tick } = await resting(it)
        await tick()
        expect(log).toEqual(['closed'])
        expect(it.session()).toBeUndefined()
    })

    test('is closed as before once it is read, for another session\'s request, and for Autocron\'s own line', async () => {
        const read = await desk()
        read.inbox.markRead(request(read).id)
        const others = await desk()
        others.inbox.add({ sessionId: 'lead', kind: 'login', text: 'Sign in', client: 'claude-code' })
        const own = await desk()
        request(own, 'autocron')
        for (const it of [read, others, own]) {
            const { log, tick } = await resting(it)
            await tick()
            expect(log).toEqual(['closed'])
        }
    })

    test('goes on waiting for the work it gave, also when that is read meanwhile', async () => {
        const it = await desk()
        const { id } = request(it)
        const closable = closableRule(it)
        let working = true
        const { log, tick } = await resting(it, undefined, {
            hasDelegatedWork: async (session) => !!closable(session) && working,
            recentTurns: async () => { it.inbox.markRead(id); return [] }
        })
        await tick()
        expect(log).toEqual([])
        it.inbox.markRead(id)
        working = false
        await tick()
        expect(log).toEqual(['closed'])
    })

    test('a lead\'s own close is as before', async () => {
        for (const how of ['byLead', 'unlessDraft', 'plain'] as const) {
            const it = await desk()
            request(it)
            expect(await it[how]()).toBe('closed')
        }
    })
})
