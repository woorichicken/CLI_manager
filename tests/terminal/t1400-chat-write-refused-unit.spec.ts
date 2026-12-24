import './fixtures/memory-local-storage'
import { test, expect } from '@playwright/test'
import fs from 'fs'
import Module from 'module'
import path from 'path'
import { ConversationService } from '../../src/main/ConversationService'
import { readPrompt } from '../../src/main/promptScreen'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import type { ChatTransport, DraftToTerminalResult } from '../../src/shared/conversation'
import { draftBackAfterStop, draftToTerminal } from '../../src/renderer/src/components/ChatView/draftHandoff'
import { readDraft, replaceDraft } from '../../src/renderer/src/components/ChatView/draftStore'

/** T1400 — the Chat says keys went to the terminal only when the terminal took them; words it did not take stay with the person. */

type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
const moduleWithLoad = Module as unknown as { _load: Loader }
const realLoad = moduleWithLoad._load
const { TerminalManager, TerminalMirror } = (() => {
    const key = require.resolve('../../src/main/TerminalManager')
    const previous = require.cache[key]
    delete require.cache[key]
    try {
        moduleWithLoad._load = function (request, parent, isMain) {
            if (request === 'node-pty') return {}
            if (request === 'electron') return { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [] } }
            return realLoad.call(this, request, parent, isMain)
        }
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { TerminalManager } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { TerminalMirror } = require('../../src/main/TerminalMirror') as typeof import('../../src/main/TerminalMirror')
        return { TerminalManager, TerminalMirror }
    } finally {
        moduleWithLoad._load = realLoad
        if (previous) require.cache[key] = previous
        else delete require.cache[key]
    }
})()

const COLS = 100
const ROWS = 40
const RULE = '─'.repeat(COLS)
const ID = 's1'
const QUESTION = fs.readFileSync(path.join(__dirname, 'fixtures', 'prompts', 'claude-2.1.322-askuserquestion.txt'), 'utf8').replace(/\s+$/, '').split('\n')
const WORKING = ['⏺ reading', '', '✻ Reading… (8s · esc to interrupt)', '']

/** A real TerminalManager and mirror over a terminal in the terminal daemon whose connection the test drops. */
async function harness() {
    const manager = new TerminalManager()
    const mirror = new TerminalMirror(manager)
    const inside = manager as unknown as {
        terminals: Map<string, unknown>
        sizes: Map<string, { cols: number; rows: number }>
        hostLost: Set<string>
    }
    const taken: string[] = []
    const pty = { owner: 'daemon', writable: true, attached: true, pid: 1, write: (data: string) => void taken.push(data) }
    inside.terminals.set(ID, pty)
    inside.sizes.set(ID, { cols: COLS, rows: ROWS })
    manager.events.emit('created', ID, COLS, ROWS)
    const show = async (rows: string[]): Promise<void> => {
        manager.events.emit('output', ID, `\x1b[2J\x1b[H${rows.join('\r\n')}`)
        await mirror.flush(ID)
    }
    const showBox = (typed = '', above: string[] = ['⏺ done', '']): Promise<void> =>
        show([...above, RULE, `❯ ${typed}`, RULE, '  ? for shortcuts'])
    await showBox()
    const service = new ConversationService({
        session: () => ({ cwd: '/w', cliSessionId: 'c1', cliToolName: 'claude' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror,
        hasTerminal: (id) => manager.hasTerminal(id),
        awaitsNewShell: (id) => manager.awaitsNewShell(id),
        attachedPty: (id) => manager.attachedPty(id),
        writeInput: (id, data) => manager.writeInput(id, data),
        type: async () => true,
        onChange: () => undefined,
        agentProcess: async () => '4242'
    })
    return {
        service,
        taken,
        showBox,
        show,
        dropConnection: () => void (pty.writable = false),
        restoreConnection: () => void (pty.writable = true),
        loseHost: () => void inside.hostLost.add(ID)
    }
}

test.describe('T1400 Chat → Terminal', () => {
    test('a terminal that takes the words has them: placed', async () => {
        const h = await harness()
        expect(await h.service.placeDraftInTerminal(ID, 'my words')).toEqual({ status: 'placed' })
        expect(h.taken).toEqual(['my words'])
    })

    test('the connection to the terminal is down: refused', async () => {
        const h = await harness()
        h.dropConnection()
        expect(await h.service.placeDraftInTerminal(ID, 'my words')).toEqual({ status: 'refused', reason: 'not_running' })
        expect(h.taken).toEqual([])
    })

    test('the terminal waits for a new shell: refused', async () => {
        const h = await harness()
        h.loseHost()
        expect(await h.service.placeDraftInTerminal(ID, 'my words')).toEqual({ status: 'refused', reason: 'not_running' })
        expect(h.taken).toEqual([])
    })

    test('the words stay in the Chat box, and go once the terminal is back', async () => {
        const h = await harness()
        const transport = { placeDraftInTerminal: (id: string, text: string) => h.service.placeDraftInTerminal(id, text) } as unknown as ChatTransport
        replaceDraft(ID, 'my words')
        h.dropConnection()
        await draftToTerminal(transport, ID)
        expect(readDraft(ID)).toBe('my words')
        h.restoreConnection()
        await h.showBox()
        await draftToTerminal(transport, ID)
        expect(readDraft(ID)).toBe('')
        expect(h.taken).toEqual(['my words'])
    })
})

test.describe('T1400 the other keys the Chat sends', () => {
    for (const state of ['dropConnection', 'loseHost'] as const) {
        test(`Stop that did not reach the terminal is not «stopped» (${state})`, async () => {
            const h = await harness()
            await h.showBox('', WORKING)
            h[state]()
            expect(await h.service.interrupt(ID)).toMatchObject({ status: 'rejected', reason: 'not_running' })
            expect(h.taken).toEqual([])
        })

        test(`an answer that did not reach the terminal is not «answered», and the question can be answered again (${state})`, async () => {
            const h = await harness()
            await h.show(QUESTION)
            const answer = { signature: readPrompt(QUESTION, 'claude')!.signature, optionIndex: 0 }
            h[state]()
            expect(await h.service.answerPrompt(ID, answer)).toMatchObject({ status: 'rejected', reason: 'not_running' })
            expect(h.taken).toEqual([])
            if (state === 'loseHost') return
            h.restoreConnection()
            await h.show(QUESTION)
            expect(await h.service.answerPrompt(ID, answer)).toEqual({ status: 'answered' })
        })

        test(`Terminal → Chat: a draft that could not be cleared stays in the terminal only (${state})`, async () => {
            const h = await harness()
            await h.showBox('left at the mac')
            h[state]()
            expect(await h.service.takeTerminalDraft(ID)).toMatchObject({ status: 'left' })
            expect(h.taken).toEqual([])
        })
    }
})

test.describe('T1400 after Stop, words that were not the prompt', () => {
    const stopWith = async (placed: () => Promise<DraftToTerminalResult>): Promise<string> => {
        await draftBackAfterStop({
            takeTerminalDraft: async () => ({ status: 'moved', text: 'typed at the terminal' }),
            placeDraftInTerminal: placed
        } as unknown as ChatTransport, ID, 'the prompt')
        return readDraft(ID)
    }

    test('go back to the terminal', async () => {
        replaceDraft(ID, '')
        expect(await stopWith(async () => ({ status: 'placed' }))).toBe('')
    })

    test('go to the Chat box when the terminal does not take them back', async () => {
        replaceDraft(ID, '')
        expect(await stopWith(async () => ({ status: 'refused', reason: 'not_running' }))).toBe('typed at the terminal')
        replaceDraft(ID, 'new words')
        expect(await stopWith(async () => Promise.reject(new Error('gone')))).toBe('new words\ntyped at the terminal')
    })
})
