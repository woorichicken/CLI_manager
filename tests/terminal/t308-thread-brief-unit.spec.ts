import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ChatForkRequest, ConversationTurn } from '../../src/shared/conversation'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader, claudeProjectSlug } from '../../src/main/TranscriptReader'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { THREAD_BRIEF, briefSkips, stripThreadBrief, withThreadBrief } from '../../src/main/threadBrief'

/**
 * T308 — a reply thread is a work session (fb-1204 a71d6af7), without Electron.
 *
 * The person's answer: the thread's first message carries one line saying it does this one reply itself.
 *  - the brief: one line in front of the words; never in front of a `/` command or a `!` shell line; the Chat
 *    reads the turn back without it, marked `threadBrief`.
 *  - the fork's own first message (Whole with words, Excerpt, Quote, the API's) starts with it; a bare Whole
 *    sends nothing, as before.
 *  - otherwise the first message the Chat sends in the thread gets it — once: the second does not; a thread
 *    that already has words of its own (the transcript after the fork) does not, after a restart too; a
 *    session that is not a thread never does. Held while the agent works, the queue shows the words and
 *    Send now types the brief; a send refused before typing leaves it for the next; the phone (a ChatSender)
 *    goes the same way.
 */

const PARENT_ID = '00000000-0000-4000-8000-00000000f308'
const CHILD_ID = '00000000-0000-4000-8000-00000000f309'
/** the fork's time: the copied parent records are older, the thread's own are newer */
const FORKED_AT = Date.parse('2026-12-04T10:00:00.000Z')
const RULE = '─'.repeat(98)
const IDLE = ['⏺ second answer', '', RULE, '❯ ', RULE, '  ⏵⏵ accept edits on'].join('\n')
const WORKING = ['⏺ Reading files', '✻ Working… (3s · esc to interrupt)', '', RULE, '❯ ', RULE].join('\n')

test.describe('T308 the brief', () => {
    test('in front of the words on the same line (one line stays one line); a command or shell line goes without it', () => {
        expect(THREAD_BRIEF.includes('\n')).toBe(false)
        expect(withThreadBrief('Fix the test')).toBe(`${THREAD_BRIEF} Fix the test`)
        expect(withThreadBrief('Fix the test')).not.toMatch(/[\r\n]/)
        expect(withThreadBrief('two\nlines')).toBe(`${THREAD_BRIEF} two\nlines`)
        for (const text of ['/compact', '  /model sonnet', '!ls -la', '/eli5 the plan']) expect(briefSkips(text), text).toBe(true)
        for (const text of ['Fix the test', 'see src/a.ts', 'why /compact?', 'a ! b']) expect(briefSkips(text), text).toBe(false)
    })

    test('the Chat reads the turn back without it, marked; other turns are the same objects', () => {
        const turns: ConversationTurn[] = [
            { role: 'user', ts: '2026-12-04T10:00:01.000Z', parts: [{ kind: 'text', text: withThreadBrief('Fix the test\nand the docs') }] },
            { role: 'assistant', ts: '2026-12-04T10:00:02.000Z', parts: [{ kind: 'text', text: THREAD_BRIEF }] },
            { role: 'user', ts: '2026-12-04T10:00:03.000Z', parts: [{ kind: 'text', text: 'Next' }] },
            // the brief quoted in the middle of a message is the person's words
            { role: 'user', ts: '2026-12-04T10:00:04.000Z', parts: [{ kind: 'text', text: `I got this: ${THREAD_BRIEF}` }] }
        ]
        const shown = stripThreadBrief(turns)
        expect(shown[0]).toEqual({ ...turns[0], parts: [{ kind: 'text', text: 'Fix the test\nand the docs' }], threadBrief: THREAD_BRIEF })
        expect(shown.slice(1)).toEqual(turns.slice(1))
        // a record that holds it on a line of its own reads the same
        const ownLine: ConversationTurn = { role: 'user', ts: null, parts: [{ kind: 'text', text: `${THREAD_BRIEF}\nFix it` }] }
        expect(stripThreadBrief([ownLine])[0].parts).toEqual([{ kind: 'text', text: 'Fix it' }])
        expect(shown[1]).toBe(turns[1])
        expect(shown[2]).toBe(turns[2])
        const none = turns.slice(1)
        expect(stripThreadBrief(none)).toBe(none)
    })
})

/** A Claude transcript: the parent's two questions and answers (copied into a thread with their old times) + more. */
function writeTranscript(file: string, cwd: string, id: string, extra: { role: 'user' | 'assistant'; text: string; ts: string }[] = []): void {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const rows: unknown[] = []
    let parent: string | null = null
    const line = (type: 'user' | 'assistant', text: string, ts: string): void => {
        const uuid = `u-${rows.length}`
        rows.push({ type, uuid, parentUuid: parent, timestamp: ts, sessionId: id, cwd, message: { role: type, content: type === 'user' ? text : [{ type: 'text', text }] } })
        parent = uuid
    }
    line('user', 'first question', '2026-12-04T09:00:00.000Z')
    line('assistant', 'first answer', '2026-12-04T09:00:05.000Z')
    line('user', 'second question', '2026-12-04T09:01:00.000Z')
    line('assistant', 'second answer', '2026-12-04T09:01:05.000Z')
    for (const row of extra) line(row.role, row.text, row.ts)
    fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
}

async function mirrorShowing(ids: string[], screen: string): Promise<TerminalMirror> {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 100, rows: 30 }), hasTerminal: () => true } as never)
    for (const id of ids) {
        events.emit('created', id, 100, 30)
        events.emit('output', id, screen.replace(/\n/g, '\r\n'))
        await mirror.flush(id)
    }
    return mirror
}

interface Setup {
    service: ConversationService
    typed: string[]
    deps: ConversationServiceDeps
    childFile: string
    cwd: string
}

/** A parent ('parent') and its thread ('child', forked at FORKED_AT); `threads: false` — the child is a plain session. */
async function setup(options: { screen?: string; childLinked?: boolean; childAgent?: string; threads?: boolean; extra?: Parameters<typeof writeTranscript>[3]; home?: string } = {}): Promise<Setup> {
    const home = options.home ?? fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t308-'))
    const cwd = path.join(home, 'project')
    fs.mkdirSync(cwd, { recursive: true })
    const claudeDir = path.join(home, 'claude')
    const dir = path.join(claudeDir, 'projects', claudeProjectSlug(cwd))
    writeTranscript(path.join(dir, `${PARENT_ID}.jsonl`), cwd, PARENT_ID)
    const childFile = path.join(dir, `${CHILD_ID}.jsonl`)
    // a Whole fork copies the parent's records with their old times (T117)
    if (!options.home) writeTranscript(childFile, cwd, CHILD_ID, options.extra)
    const mirror = await mirrorShowing(['parent', 'child'], options.screen ?? IDLE)
    const typed: string[] = []
    const linked = options.childLinked !== false
    const deps: ConversationServiceDeps = {
        session: (id) =>
            id === 'parent'
                ? { cwd, cliSessionId: PARENT_ID, cliToolName: 'claude', cliCommand: 'claude', name: 'T308 lead' }
                : id === 'child'
                  ? { cwd, cliToolName: options.childAgent ?? 'claude', cliCommand: 'claude', name: 'T308 lead · thread', ...(linked ? { cliSessionId: CHILD_ID } : {}) }
                  : null,
        reader: new TranscriptReader({ claudeConfigDir: () => claudeDir, codexHome: () => path.join(home, 'codex') }),
        mirror,
        hasTerminal: () => true,
        writeInput: () => undefined,
        type: async (_id, value) => (typed.push(value), true),
        onChange: () => undefined,
        threadForkedAt: (id) => (options.threads !== false && id === 'child' ? FORKED_AT : null),
        // as ControlApiService.openFork: the new session's id first, then (after the agent starts) the first message
        openFork: async (input) => (input.onOpened?.('child'), { sessionId: 'child', name: input.name, messageSent: input.prompt !== '' })
    }
    return { service: new ConversationService(deps), typed, deps, childFile, cwd }
}

const forkRequest = (over: Partial<ChatForkRequest> = {}): ChatForkRequest => ({ turnIndex: 3, turnTs: '2026-12-04T09:01:05.000Z', scope: 'whole', message: '', quote: false, ...over })

test.describe('T308 the fork\'s own first message', () => {
    test('Whole with words, Excerpt and Quote start with the brief; a bare Whole sends nothing', async () => {
        const prompts: string[] = []
        const { service, deps } = await setup()
        deps.openFork = async (input) => (prompts.push(input.prompt), { sessionId: 'child', name: input.name, messageSent: input.prompt !== '' })
        await service.fork('parent', forkRequest({ message: 'Fix only this' }))
        await service.fork('parent', forkRequest({ scope: 'excerpt', message: 'Go on' }))
        await service.fork('parent', forkRequest({ quote: true }))
        await service.fork('parent', forkRequest())
        await service.fork('parent', forkRequest({ message: '/compact' }))
        expect(prompts[0]).toBe(withThreadBrief('Fix only this'))
        expect(prompts[1].startsWith(`${THREAD_BRIEF} [Context copied from the session "T308 lead"`)).toBe(true)
        expect(prompts[1].endsWith('Go on')).toBe(true)
        expect(prompts[2]).toBe(withThreadBrief('About this reply of yours:\n\n> second answer'))
        expect(prompts[3]).toBe('')
        // a command as the first message goes as written
        expect(prompts[4]).toBe('/compact')
        // words that fit the limit only without the brief go without it, not refused
        const long = 'x'.repeat(100_000 - 10)
        expect((await service.fork('parent', forkRequest({ message: long }))).status).toBe('forked')
        expect(prompts[5]).toBe(long)
    })

    test('a fork whose first message went: the thread\'s first Chat send has no brief; one that sent none: it does', async () => {
        const sent = await setup()
        expect((await sent.service.fork('parent', forkRequest({ message: 'Fix only this' }))).status).toBe('forked')
        expect((await sent.service.send('child', 'and the docs')).status).toBe('sent')
        expect(sent.typed).toEqual(['and the docs'])

        const bare = await setup()
        // openFork returns before typing (the agent did not start): nothing went, the brief waits
        bare.deps.openFork = async (input) => ({ sessionId: 'child', name: input.name, messageSent: false, note: 'The agent did not finish starting within a minute.' })
        await bare.service.fork('parent', forkRequest({ message: 'Fix only this' }))
        await bare.service.send('child', 'Fix only this')
        expect(bare.typed).toEqual([withThreadBrief('Fix only this')])
    })
})

test.describe('T308 the first message the Chat sends in a thread', () => {
    test('once: the first send has the brief, the second does not', async () => {
        const { service, typed } = await setup()
        expect((await service.send('child', 'Fix the failing test')).status).toBe('sent')
        expect((await service.send('child', 'and the docs')).status).toBe('sent')
        expect(typed).toEqual([withThreadBrief('Fix the failing test'), 'and the docs'])
    })

    test('a `/` command or `!` line goes as written, and the brief waits for the next message', async () => {
        const { service, typed } = await setup()
        await service.send('child', '/compact')
        await service.send('child', '!ls')
        await service.send('child', 'now do it')
        await service.send('child', 'more')
        expect(typed).toEqual(['/compact', '!ls', withThreadBrief('now do it'), 'more'])
    })

    test('not a thread: never', async () => {
        const { service, typed } = await setup({ threads: false })
        await service.send('child', 'Fix the failing test')
        await service.send('parent', 'and you')
        expect(typed).toEqual(['Fix the failing test', 'and you'])
    })

    test('after a restart: a thread with words of its own gets none, one with only the copied parent turns gets it', async () => {
        const own = await setup({ extra: [{ role: 'user', text: 'typed in the terminal', ts: '2026-12-04T10:00:30.000Z' }, { role: 'assistant', text: 'ok', ts: '2026-12-04T10:00:35.000Z' }] })
        await own.service.send('child', 'next')
        expect(own.typed).toEqual(['next'])
        const copied = await setup()
        await copied.service.send('child', 'first')
        expect(copied.typed).toEqual([withThreadBrief('first')])
        // user turns that are not the person's words: a command's echo, a `!` line, Stop's marker
        const commands = await setup({
            extra: [
                { role: 'user', text: '/model sonnet', ts: '2026-12-04T10:00:10.000Z' },
                { role: 'user', text: '!ls', ts: '2026-12-04T10:00:20.000Z' },
                { role: 'user', text: '[Request interrupted by user]', ts: '2026-12-04T10:00:30.000Z' }
            ]
        })
        await commands.service.send('child', 'now the work')
        expect(commands.typed).toEqual([withThreadBrief('now the work')])
    })

    test('a thread whose conversation is not linked yet (Codex before its first message) gets it', async () => {
        const { service, typed } = await setup({ childLinked: false, childAgent: 'codex', screen: ['>_ OpenAI Codex (mock)', '', '› \x1b[2mAsk Codex to do anything\x1b[22m', '  ? for shortcuts'].join('\n') + '\x1b[3;3H' })
        expect((await service.send('child', 'first words')).status).toBe('sent')
        await service.send('child', 'second')
        expect(typed).toEqual([withThreadBrief('first words'), 'second'])
    })

    test('held while the agent works: the queue shows the words, Send now types the brief', async () => {
        const { service, typed } = await setup({ screen: WORKING })
        expect((await service.send('child', 'Fix it')).status).toBe('queued')
        const snapshot = await service.getConversation('child')
        expect(snapshot.queued.map((item) => item.text)).toEqual(['Fix it'])
        expect((await service.sendQueuedNow('child', snapshot.queued[0].id)).status).toBe('sent')
        expect(typed).toEqual([withThreadBrief('Fix it')])
        service.cancelQueued('child')
    })

    test('a Chat send while the fork starts (before its first message is typed) goes without the brief', async () => {
        const { service, typed, deps } = await setup()
        const prompts: string[] = []
        deps.openFork = async (input) => {
            input.onOpened?.('child')
            // the person writes in the thread's panel while the agent starts
            await service.send('child', 'while it starts')
            prompts.push(input.prompt)
            return { sessionId: 'child', name: input.name, messageSent: true }
        }
        await service.fork('parent', forkRequest({ message: 'Fix only this' }))
        expect(prompts).toEqual([withThreadBrief('Fix only this')])
        expect(typed).toEqual(['while it starts'])
    })

    test('a first message typed but not submitted: emptied and sent again, it still has the brief', async () => {
        const { service, typed, deps } = await setup()
        let left = true
        deps.type = async (_id, value) => {
            typed.push(value)
            if (left) {
                left = false
                return false
            }
            return true
        }
        expect((await service.send('child', 'Fix it')).status).toBe('rejected')
        expect((await service.send('child', 'Fix it')).status).toBe('sent')
        expect(typed).toEqual([withThreadBrief('Fix it'), withThreadBrief('Fix it')])
        // the fork's own first message left in the box: the next Chat message has it
        const fork = await setup()
        fork.deps.openFork = async (input) => (input.onOpened?.('child'), { sessionId: 'child', name: input.name, messageSent: false, note: 'In the box, not submitted.' })
        await fork.service.fork('parent', forkRequest({ message: 'Fix only this' }))
        await fork.service.send('child', 'Fix only this')
        expect(fork.typed).toEqual([withThreadBrief('Fix only this')])
    })

    test('a send refused before typing leaves the brief for the next one', async () => {
        const { service, typed, deps } = await setup()
        let refuse = true
        deps.type = async (_id, value) => {
            if (refuse) {
                refuse = false
                throw Object.assign(new Error('A question is on screen.'), { code: 'awaiting_input', status: 409 })
            }
            typed.push(value)
            return true
        }
        expect((await service.send('child', 'Fix it')).status).toBe('rejected')
        expect((await service.send('child', 'Fix it')).status).toBe('sent')
        expect(typed).toEqual([withThreadBrief('Fix it')])
    })

    test('the phone (a ChatSender) goes the same way', async () => {
        const { service, typed } = await setup()
        const phone = { origin: 'device:t308', allowed: () => true }
        await service.send('child', 'from the phone', phone)
        await service.send('child', 'again', phone)
        expect(typed).toEqual([withThreadBrief('from the phone'), 'again'])
    })

    test('the Chat reads the thread\'s first message back without the brief', async () => {
        const { service } = await setup({ extra: [{ role: 'user', text: withThreadBrief('Fix the failing test'), ts: '2026-12-04T10:00:30.000Z' }, { role: 'assistant', text: 'Done.', ts: '2026-12-04T10:00:35.000Z' }] })
        const snapshot = await service.getConversation('child')
        const mine = snapshot.turns.filter((turn) => turn.role === 'user').at(-1)!
        expect(mine.threadBrief).toBe(THREAD_BRIEF)
        expect(mine.parts).toEqual([{ kind: 'text', text: 'Fix the failing test' }])
        expect(JSON.stringify(snapshot.turns.map((turn) => turn.parts))).not.toContain(THREAD_BRIEF)
    })
})
