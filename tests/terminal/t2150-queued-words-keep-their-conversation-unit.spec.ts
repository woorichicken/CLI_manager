import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { ClaudeSessionSync } from '../../src/main/ClaudeSessionSync'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'

const idle = ['─'.repeat(20), '❯ ', '─'.repeat(20)]
const working = ['✻ Working… (esc to interrupt)', ...idle]

function setup(scope: { cliToolName: string; remoteHost?: string } = { cliToolName: 'claude' }) {
    const home = test.info().outputPath('claude')
    const file = path.join(home, 'sessions', `${process.pid}.json`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    let revision = 0
    const write = (words: string): void => {
        fs.writeFileSync(file, words)
        fs.utimesSync(file, 1, ++revision)
    }
    const register = (sessionId: string): void => write(JSON.stringify({ pid: process.pid, sessionId, startedAt: 1 }))
    const state = { saved: 'A' as string | undefined, screen: working, links: true }
    const sync = new ClaudeSessionSync({
        configDir: () => home,
        ptyPids: () => new Map([[process.ppid, 's']]),
        processes: async () => new Map([[process.pid, { ppid: process.ppid, argv: 'claude' }]]),
        onConversation: (_, id) => {
            if (!state.links) return false
            state.saved = id
            return undefined
        }
    })
    const typed: string[] = []
    const agent: { takes?: (text: string) => void | Promise<void>; seen?: () => void } = {}
    const chat = new ConversationService({
        session: () => ({ cwd: home, ...scope, cliSessionId: state.saved }),
        liveConversation: (id: string) => sync.conversationOf(id),
        reader: new TranscriptReader({ claudeConfigDir: () => home, codexHome: () => home }),
        mirror: {
            screen: () => state.screen,
            flush: async () => undefined,
            lastOutputAt: () => (state.screen === working ? 1 : 2),
            hasExited: () => false,
            showsAwaitingInput: () => false,
            inputBox: () => ({ typed: '' }),
            codexInput: () => ({ typed: '' })
        },
        hasTerminal: () => true,
        agentProcess: async () => {
            agent.seen?.()
            return String(process.pid)
        },
        writeInput: () => undefined,
        type: async (_: string, message: string, allowed?: () => boolean) => {
            if (allowed && !allowed()) throw Object.assign(new Error('revoked'), { code: 'revoked' })
            typed.push(message)
            await agent.takes?.(message)
            return true
        },
        onChange: () => undefined
    } as unknown as ConversationServiceDeps)
    chat.subscribe('s')
    register('A')
    const queue = async (text: string): Promise<void> => {
        expect(await chat.send('s', text)).toEqual({ status: 'queued' })
        chat['stopTimer']()
    }
    const turnEnds = async (): Promise<void> => {
        state.screen = idle
        await chat['pollRound']()
        await chat['pollRound']()
    }
    const rows = async () => {
        const { queued, unsent } = await chat.getConversation('s')
        return { queued: queued.map(({ text }) => text), unsent: (unsent ?? []).map(({ text, reason }) => [text, reason]) }
    }
    return { home, sync, write, register, state, typed, agent, queue, turnEnds, rows, chat }
}

test.describe('T2150 words waiting in a Chat go only to the conversation they were written for', () => {
    test.setTimeout(8000)

    test('the terminal moved to another conversation just now: they stay as Not sent', async () => {
        const q = setup()
        await q.sync.tick()
        await q.queue('for the first')
        q.register('B')
        await q.turnEnds()
        expect(q.typed).toEqual([])
        expect(await q.rows()).toEqual({ queued: [], unsent: [['for the first', 'conversation_changed']] })
        q.chat.forget('s')
    })

    test('written after the move, they go once', async () => {
        const q = setup()
        await q.sync.tick()
        q.register('B')
        await q.queue('for the second')
        await q.turnEnds()
        expect(q.typed).toEqual(['for the second'])
        expect(await q.rows()).toEqual({ queued: [], unsent: [] })
        q.chat.forget('s')
    })

    for (const passed of [false, true]) test(`the terminal moves between Send and their place in the line: they stay as Not sent${passed ? ', also when the saved link follows' : ''}`, async () => {
        const q = setup()
        await q.sync.tick()
        q.agent.seen = () => q.register('B')
        await q.queue('for the first')
        q.agent.seen = undefined
        if (passed) await q.sync.tick()
        await q.turnEnds()
        expect(q.typed).toEqual([])
        expect(await q.rows()).toEqual({ queued: [], unsent: [['for the first', 'conversation_changed']] })
        q.chat.forget('s')
    })

    test('one written before the move and one after: only the second goes', async () => {
        const q = setup()
        await q.sync.tick()
        await q.queue('for the first')
        q.register('B')
        await q.queue('for the second')
        await q.turnEnds()
        expect(q.typed).toEqual(['for the second'])
        expect((await q.rows()).unsent).toEqual([['for the first', 'conversation_changed']])
        q.chat.forget('s')
    })

    test('moved away and back before the turn ends: they go', async () => {
        const q = setup()
        await q.sync.tick()
        await q.queue('for the first')
        q.register('B')
        q.register('A')
        await q.turnEnds()
        expect(q.typed).toEqual(['for the first'])
        q.chat.forget('s')
    })

    test('a half-written registry file, or a link the app does not take, holds nothing back', async () => {
        const q = setup()
        q.state.links = false
        await q.sync.tick()
        await q.queue('one')
        q.write('{"pid":')
        await q.turnEnds()
        q.state.screen = working
        q.register('A')
        await q.queue('two')
        await q.turnEnds()
        expect(q.typed).toEqual(['one', 'two'])
        q.chat.forget('s')
    })

    for (const scope of [{ cliToolName: 'claude', remoteHost: 'Mini' }, { cliToolName: 'codex' }]) {
        test(`a registry of this Mac says nothing about ${scope.remoteHost ?? scope.cliToolName}`, async () => {
            const q = setup(scope)
            await q.sync.tick()
            q.state.saved = 'A'
            await q.queue('words')
            q.register('B')
            q.state.screen = idle
            if (!scope.remoteHost) q.state.screen = ['› Ask Codex to do anything', '  ? for shortcuts']
            await q.chat['pollRound']()
            await q.chat['pollRound']()
            expect(q.typed).toEqual(['words'])
            q.chat.forget('s')
        })
    }

    const clears = (q: ReturnType<typeof setup>, ...opened: string[]) => (text: string): void => {
        if (text === '/clear') q.register(opened.shift()!)
    }
    const notSent = (...words: string[]) => words.map((text) => [text, 'conversation_changed'])

    test('what waits behind a /clear of the same Chat goes to the conversation it opens', async () => {
        const q = setup()
        q.agent.takes = clears(q, 'B')
        await q.sync.tick()
        for (const text of ['/clear', 'next', 'and then']) await q.queue(text)
        q.state.screen = idle
        await q.chat['pollRound']()
        expect(q.typed).toEqual(['/clear'])
        await q.turnEnds()
        expect(q.typed).toEqual(['/clear', 'next', 'and then'])
        expect(await q.rows()).toEqual({ queued: [], unsent: [] })
        q.chat.forget('s')
    })

    test('sent while a /clear is on its way, and Claude names the new conversation late: it goes', async () => {
        const q = setup()
        let enter = (): void => undefined
        q.agent.takes = (text) => (text === '/clear' ? new Promise((resolve) => { enter = resolve }) : undefined)
        await q.sync.tick()
        q.state.screen = idle
        const clear = q.chat.send('s', '/clear')
        await expect.poll(() => q.typed).toEqual(['/clear'])
        await q.queue('next')
        setTimeout(() => q.register('B'), 1500)
        enter()
        expect(await clear).toEqual({ status: 'sent' })
        await expect.poll(() => q.sync.conversationOf('s')).toBe('B')
        await q.turnEnds()
        expect(q.typed).toEqual(['/clear', 'next'])
        q.chat.forget('s')
    })

    test('written before the /clear, and passed by it with Send now: it does not go along', async () => {
        const q = setup()
        q.agent.takes = clears(q, 'B')
        await q.sync.tick()
        for (const text of ['before', '/clear', 'after']) await q.queue(text)
        const { queued } = await q.chat.getConversation('s')
        expect(await q.chat.sendQueuedNow('s', queued[1].id)).toEqual({ status: 'sent' })
        await q.turnEnds()
        expect(q.typed).toEqual(['/clear', 'after'])
        expect((await q.rows()).unsent).toEqual(notSent('before'))
        q.chat.forget('s')
    })

    for (const command of ['/compact', '/clear-cache', 'one']) test(`a move in the terminal while «${command}» goes in is not one of its own`, async () => {
        const q = setup()
        q.agent.takes = (text) => { if (text === command) q.register('B') }
        await q.sync.tick()
        for (const text of [command, 'next']) await q.queue(text)
        await q.turnEnds()
        expect(q.typed).toEqual([command])
        expect((await q.rows()).unsent).toEqual(notSent('next'))
        q.chat.forget('s')
    })
})
