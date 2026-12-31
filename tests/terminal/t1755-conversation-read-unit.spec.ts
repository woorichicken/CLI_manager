import { expect, test, type TestInfo } from '@playwright/test'
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'

type Agent = 'claude' | 'codex'
const id = '17550000-0000-4000-8000-000000000001'
const answer = 'The background job finished.'

function session(info: TestInfo, agent: Agent, remote = false, mark?: ConversationServiceDeps['markApiTurnsForSnapshot']) {
    const home = info.outputDir
    const file = info.outputPath(remote ? 'copy.jsonl' : agent === 'claude'
        ? `projects/work/${id}.jsonl` : `sessions/2026/12/27/rollout-test-${id}.jsonl`)
    mkdirSync(dirname(file), { recursive: true })
    const timestamp = new Date().toISOString()
    const append = (...rows: object[]): void => appendFileSync(file, rows.map(row => JSON.stringify({ timestamp, ...row }) + '\n').join(''))
    const event = (payload: object) => ({ type: 'event_msg', payload })
    if (agent === 'claude') append({ type: 'user', message: { role: 'user', content: 'Check the job.' } })
    else append(event({ type: 'task_started', turn_id: 'job' }), event({ type: 'user_message', message: 'Check the job.' }))
    const finish = (text = answer): void => {
        if (agent === 'claude') append(
            { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn' } },
            { type: 'system', subtype: 'turn_duration', durationMs: 100 }
        )
        else append(event({ type: 'agent_message', phase: 'final_answer', message: text }), event({ type: 'task_complete', turn_id: 'job' }))
    }
    const changes: number[] = []
    let working = false
    const chat = new ConversationService({
        session: () => ({ cliToolName: agent, cliSessionId: id, remoteHost: remote ? 'other-mac' : undefined }),
        reader: new TranscriptReader({ claudeConfigDir: () => home, codexHome: () => home, pinnedFile: () => remote ? file : undefined }),
        mirror: {
            screen: () => working ? [agent === 'claude' ? '✻ Working… (esc to interrupt)' : '• Working (6s • esc to interrupt)'] : [],
            lastOutputAt: () => working ? 1 : 2,
            flush: async () => true,
            hasExited: () => false, showsAwaitingInput: () => false, inputBox: () => null, codexInput: () => null
        },
        hasTerminal: () => true, writeInput: () => {}, type: async () => true,
        markApiTurnsForSnapshot: mark,
        threadForkedAt: () => 0,
        openFork: async (input) => ({ sessionId: 'child', name: input.name, messageSent: true }),
        onChange: (key, revision) => { if (key === 's') changes.push(revision) }
    })
    const watch = (): void => {
        chat.subscribe('s')
        chat['stopTimer']()
    }
    const read = () => chat.getConversation('s')
    const poll = () => chat['pollRound']()
    return { chat, watch, read, poll, changes, finish, append, setWorking: (value: boolean) => { working = value } }
}

for (const agent of ['claude', 'codex'] as const) {
    for (const remote of [false, true]) {
        test(`T1755 ${agent} on ${remote ? 'another' : 'this'} Mac: an early snapshot tells the open chat even on a quiet screen`, async ({}, info) => {
            const { watch, read, poll, changes, finish } = session(info, agent, remote)
            watch()
            const before = await read()
            expect(before.working).toBe(false)
            expect(before.turns.map(turn => turn.role)).toEqual(['user'])
            changes.length = 0
            finish()
            const first = await read()
            expect(first.turns.at(-1)?.parts).toContainEqual(expect.objectContaining({ kind: 'text', text: answer }))
            for (let round = 0; round < 10; round++) await poll()
            expect(changes).toEqual([first.revision])
            expect(first.revision).toBeGreaterThan(before.revision)
            expect(await read()).toEqual(first)
            await poll()
            expect(changes).toEqual([first.revision])
        })
    }

    test(`T1755 ${agent}: the working row going away also wakes a chat`, async ({}, info) => {
        const { watch, read, poll, changes, finish, setWorking } = session(info, agent)
        setWorking(true)
        watch()
        expect((await read()).working).toBe(true)
        changes.length = 0
        finish()
        setWorking(false)
        const first = await read()
        expect(first.working).toBe(false)
        expect(first.turns.at(-1)?.role).toBe('assistant')
        expect(changes).toEqual([first.revision])
        await poll()
        expect((await read()).revision).toBe(first.revision)
    })

    test(`T1755 ${agent}: checking turn status leaves the update for the next poll`, async ({}, info) => {
        const { chat, watch, read, poll, changes, finish } = session(info, agent)
        watch()
        const before = await read()
        changes.length = 0
        finish()
        expect(chat.lastTurnDone('s')).toBeDefined()
        expect(changes).toEqual([])
        await poll()
        const after = await read()
        expect(after.revision).toBeGreaterThan(before.revision)
        expect(changes).toEqual([after.revision])
    })
}

test('T1755 a phone reads a background reply first while a Mac watches, then both read the same revision', async ({}, info) => {
    const { watch, read, changes, append, finish, poll } = session(info, 'claude')
    watch()
    finish('Started the job.')
    await read()
    watch()
    changes.length = 0
    append({ type: 'queue-operation', operation: 'enqueue', content: '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>done</summary>\n</task-notification>' })
    finish()
    const phone = await read()
    expect(phone.turns.at(-1)?.parts).toContainEqual(expect.objectContaining({ kind: 'text', text: answer }))
    expect(changes).toEqual([phone.revision])
    expect(await Promise.all([read(), read()])).toEqual([phone, phone])
    await poll()
    expect(changes).toEqual([phone.revision])
})

test('T1755 a record that grows without new words does not make the chat read again and again', async ({}, info) => {
    const { watch, read, changes, append } = session(info, 'claude')
    watch()
    const before = await read()
    changes.length = 0
    for (let step = 0; step < 4; step++) {
        append({ type: 'progress', data: { type: 'hook_progress', marker: step } })
        expect((await read()).turns).toEqual(before.turns)
    }
    expect(changes).toEqual([])
})

const tellers: [string, (chat: ConversationService) => unknown][] = [
    ['the poll', chat => chat['pollRound']()],
    ['the Getting started check', chat => chat.hasConversation('s')],
    ['a link in the chat', chat => chat.mentionedPaths('s')],
    ['a star', chat => chat.turnsToStar('s', id)],
    ['the thread list', chat => chat.replyQuote('s', {} as Parameters<ConversationService['replyQuote']>[1])],
    ['the replies of a thread', chat => chat.threadReplies('s', 0)],
    ['the check for words since', chat => chat.spokeSince('s', 0)],
    ['the check for a person\'s words', chat => chat.holdsPersonWords('s')],
    ['a whole output', chat => chat.getToolOutput('s', 'missing')],
    ['a picture', chat => chat.getImage('s', 'missing')],
    ['a new thread', chat => chat.fork('s', { scope: 'excerpt', message: 'Why?', quote: false })],
    ['a thread brief', chat => chat['needsBrief']('s', 'Why?')],
    ['a link in the chat of another Mac', chat => chat.remoteMentionedPaths('s', '/work')],
    ['Work', chat => chat.getConversation('s', 3, { work: true })],
    ['another view', chat => chat.getConversation('s')]
]
test('T1755 every place that reads the record is one of those below', () => {
    const source = readFileSync(require.resolve('../../src/main/ConversationService.ts'), 'utf8')
    expect(source.match(/reader\.read\(/g)).toHaveLength(1)
    // Work and another view are one place (getConversation), a picture and a whole output another (withReader)
    expect(source.match(/this\.readRecord\(/g)).toHaveLength(tellers.length - 2)
})
for (const [who, tell] of tellers) {
    test(`T1755 an answer ${who} told of is not told again when the record grows without new words`, async ({}, info) => {
        const { chat, watch, read, poll, changes, finish, append } = session(info, 'claude', who.endsWith('another Mac'))
        watch()
        await read()
        changes.length = 0
        finish()
        await tell(chat)
        expect(changes).toHaveLength(1)
        append({ type: 'progress', data: { type: 'hook_progress', marker: 1 } })
        const told = await read()
        expect(told.turns.at(-1)?.role).toBe('assistant')
        expect(changes).toEqual([told.revision])
        finish('One more thing.')
        const next = await read()
        await poll()
        expect(changes, 'the next answer is still told').toEqual([told.revision, next.revision])
    })
}

for (const [who, tell] of tellers.filter(([name]) => ['the poll', 'Work', 'the thread list'].includes(name))) {
    test(`T1755 when ${who} is first to read a wordless line, the chat reads once more and gets the same words`, async ({}, info) => {
        const { chat, watch, read, changes, finish, append } = session(info, 'claude')
        watch()
        await read()
        changes.length = 0
        finish()
        const told = await read()
        append({ type: 'progress', data: { type: 'hook_progress', marker: 1 } })
        await tell(chat)
        const again = await read()
        expect(changes).toEqual([told.revision, again.revision])
        expect(again).toEqual({ ...told, revision: again.revision })
    })
}

test('T1755 Work reads the new answer first and announces its revision just once', async ({}, info) => {
    const { chat, watch, read, changes, finish } = session(info, 'claude')
    watch()
    await read()
    changes.length = 0
    finish()
    const work = await chat.getConversation('s', 3, { work: true })
    expect(work.turns.at(-1)?.role).toBe('assistant')
    expect(changes).toEqual([work.revision])
    expect((await read()).revision).toBe(work.revision)
    expect(changes).toEqual([work.revision])
})

test('T1755 a slow remote snapshot keeps the revision of the words it read', async ({}, info) => {
    let release!: () => void
    let started!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const marking = new Promise<void>(resolve => { started = resolve })
    const { watch, read, changes, finish, append } = session(info, 'claude', true, async (_, turns) => {
        if (turns.length === 2) {
            started()
            await pending
        }
        return turns
    })
    watch()
    await read()
    changes.length = 0
    finish()
    const first = read()
    await Promise.race([marking, first])
    append({ type: 'user', message: { role: 'user', content: 'Next job.' } })
    const second = await read()
    release()
    const earlier = await first
    expect(earlier.turns.at(-1)?.role).toBe('assistant')
    expect(second.turns.at(-1)?.role).toBe('user')
    expect(earlier.revision).toBeLessThan(second.revision)
    expect(changes).toEqual([earlier.revision, second.revision])
})

const others: [string, (chat: ConversationService) => Promise<unknown>][] = [
    ['a picture', chat => chat.getImage('s', 'missing')],
    ['a whole output', chat => chat.getToolOutput('s', 'missing')],
    ['a thread', chat => chat.fork('s', { scope: 'excerpt', message: 'Why?', quote: false })],
    ['a thread brief', async chat => chat['needsBrief']('s', 'Why?')]
]
for (const [what, use] of others) {
    test(`T1755 reading for ${what} right after the last words tells the open chat`, async ({}, info) => {
        const { chat, watch, read, poll, changes, finish, append } = session(info, 'claude')
        watch()
        const before = await read()
        changes.length = 0
        append({ type: 'progress', data: { type: 'hook_progress', marker: 1 } })
        await use(chat)
        expect(changes, 'a record without new words is nothing to tell').toEqual([])
        finish()
        await use(chat)
        expect(changes).toEqual([before.revision + 1])
        await poll()
        const after = await read()
        expect(after.turns.at(-1)?.role).toBe('assistant')
        expect(changes).toEqual([after.revision])
    })
}
