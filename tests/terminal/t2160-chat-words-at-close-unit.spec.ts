import { test, expect } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { ControlApiError, ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import type { TerminalSession, Workspace } from '../../src/shared/types'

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
    const service: ControlApiService = new ControlApiService({
        store, terminals, mirror, broadcast: () => undefined, hookStatus: () => null,
        hasOtherApiInput: () => false, hasChatDraft: () => live.chatDraft,
        chatMessagesLeft: (id: string) => chat.messagesLeft(id),
        onSessionForgotten: (id: string) => chat.forget(id),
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
        data, store, live, writes, service, chat, id, session,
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
        byLead: () => answer(async () => service.closeOwnedWork(id, 'lead', await service.agentLeft(id))),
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
