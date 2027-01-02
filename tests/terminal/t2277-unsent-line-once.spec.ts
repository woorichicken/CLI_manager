import { expect, test } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2277 — a message the terminal did not send stays in its input line and comes back to the Chat box: one copy goes out. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { ChatView } from '@r/components/ChatView'
import { carryDraft } from '@r/components/ChatView/draftHandoff'
import { updateAttachments } from '@r/components/ChatView/attachmentStore'
const phone = location.search.includes('phone')
const calls = []
let line = ''
let refusal = null
let reason = 'not_submitted'
const transport = {
    getConversation: async (id) => ({ sessionId: id, sessionName: id, draftTarget: 'A', agent: 'claude', turns: [{ role: 'assistant', ts: '2026-01-01T00:00:00Z', parts: [{ kind: 'text', text: 'An answer' }] }], totalTurns: 1, truncated: false, working: false, inputShown: true, queued: [], unsent: [], prompt: null, suggestion: null, revision: 1, meta: {} }),
    subscribe: () => () => {},
    send: async (id, text) => {
        calls.push(text)
        if (!refusal) return { status: 'sent' }
        if (reason === 'not_submitted') line = text
        await refusal
        return { status: 'rejected', reason, message: 'Not sent' }
    },
    placeDraftInTerminal: async (id, text) => line ? { status: 'busy', draft: line } : (line = text, { status: 'placed' }),
    takeTerminalDraft: async () => {
        if (!line) return { status: 'empty' }
        if (line.includes('\\n')) return { status: 'left', reason: 'several_lines' }
        const text = line.normalize('NFC').trim()
        line = ''
        return { status: 'moved', text }
    },
    listCommands: async () => [], listBackgroundTasks: async () => ({ tasks: [] }), searchFiles: async () => [], getThreads: async () => [], subscribeThreads: () => () => {}
}
function Page() {
    const [view, setView] = useState('chat')
    window.go = (next) => { carryDraft(transport, 's', view, next); setView(next) }
    return <div style={{ position: 'relative', width: 900, height: 600 }}>{view === 'chat'
        ? <ChatView sessionId="s" transport={transport} preferences={{}} fontSize={14} phone={phone} touch={phone} onOpenTerminal={() => {}} />
        : <p data-testid="terminal">terminal</p>}</div>
}
Object.assign(window, { calls,
    refuseLater: (why = 'not_submitted') => { reason = why; refusal = new Promise((done) => { window.refuse = () => { refusal = null; done(null) } }) },
    lineIs: () => line,
    typeInTerminal: (text) => { line = text },
    attach: (path) => updateAttachments('s', (held) => [...held, { id: held.length + 1, name: path.split('/').at(-1), size: 1, previewUrl: null, state: 'ready', path }]) })
createRoot(document.getElementById('root')).render(<Page />)
`
let view: ComponentPage
test.beforeAll(async () => { view = await openComponentPage(ENTRY) })
test.afterAll(async () => view?.close())

const box = () => view.page.getByTestId('chat-composer')
const call = (name: string, ...args: string[]) => view.page.evaluate(([to, given]) => (window as never as Record<string, (...all: string[]) => void>)[to as string](...(given as string[])), [name, args] as const)
const calls = () => view.page.evaluate(() => (window as never as { calls: string[] }).calls)
const line = () => view.page.evaluate(() => (window as never as { lineIs(): string }).lineIs())
const send = () => view.page.getByTestId('chat-send').click()
const toTerminal = async (): Promise<void> => { await call('go', 'terminal'); await expect(view.page.getByTestId('terminal')).toBeVisible() }
const toChat = async (): Promise<void> => { await call('go', 'chat'); await expect(box()).toBeVisible(); await expect.poll(line).toBe('') }
/** Sends `text`; the terminal takes the words and not the Enter. `away`: the answer comes after the Chat was left. */
async function refused(text: string, away = false, reason = 'not_submitted'): Promise<void> {
    await call('refuseLater', reason)
    if (text) await box().fill(text)
    await send()
    await expect.poll(async () => (await calls()).length).toBe(1)
    if (away) await toTerminal()
    await call('refuse')
    if (!away) await expect(view.page.getByTestId('chat-composer-note')).toContainText('Not sent')
}

for (const place of ['mac', 'phone']) test.describe(`T2277 ${place}`, () => {
    test.beforeEach(async () => {
        await view.page.evaluate(() => localStorage.clear())
        await view.page.goto(`${view.page.url().split('?')[0]}?${place}`)
        await expect(box()).toBeVisible()
    })

    for (const away of [false, true]) test(`refused ${away ? 'after the Chat was left' : 'before the Chat was left'}: back in the Chat it is there once, and goes once`, async () => {
        await refused('yes', away)
        if (!away) await toTerminal()
        await toChat()
        await expect(box()).toHaveValue('yes')
        await send()
        await expect.poll(calls).toEqual(['yes', 'yes'])
    })

    test('there and back twice', async () => {
        await refused('yes')
        for (let round = 0; round < 2; round++) {
            await toTerminal()
            await toChat()
        }
        await expect(box()).toHaveValue('yes')
    })

    test('with what was written after it', async () => {
        await refused('yes')
        await box().fill('yes\n\nand then the lint')
        await toTerminal()
        await toChat()
        await expect(box()).toHaveValue('yes\n\nand then the lint')
    })

    test('with a file: the message and its file are there once', async () => {
        await call('attach', '/w/notes.md')
        await refused('read this')
        await toTerminal()
        await toChat()
        await expect(box()).toHaveValue('read this')
        await send()
        await expect.poll(calls).toEqual(['@/w/notes.md read this', '@/w/notes.md read this'])
    })

    test('decomposed letters, and a space after the words', async () => {
        const words = '회신은 내일 '.normalize('NFD')
        await refused(words)
        await toTerminal()
        await toChat()
        await expect(box()).toHaveValue(words)
    })

    test('a quote put on it since stays, with the words once', async () => {
        await refused('yes')
        await view.page.getByTestId('chat-reply').click()
        await toTerminal()
        await toChat()
        await expect(view.page.getByTestId('chat-reply-card')).toBeVisible()
        await expect(box()).toHaveValue('yes')
    })

    test('changed in the Chat or in the terminal: both stay', async () => {
        await refused('yes')
        await box().fill('yes please')
        await toTerminal()
        await toChat()
        await expect(box()).toHaveValue('yes please\nyes')
        await box().fill('yes')
        await call('typeInTerminal', 'yes please')
        await toTerminal()
        await toChat()
        await expect(box()).toHaveValue('yes\nyes please')
    })

    test('the same but for its spaces: both stay', async () => {
        for (const [chat, terminal] of [['print("a  b")', 'print("a b")'], ['  return a', 'return a'], ['a    b    c', 'a b c']]) {
            await box().fill(chat)
            await call('typeInTerminal', terminal)
            await toTerminal()
            await toChat()
            await expect(box()).toHaveValue(`${chat}\n${terminal}`)
        }
    })

    test('a file put on a draft that begins with an empty line: its path in the terminal stays too', async () => {
        await call('attach', '/w/notes.md')
        await box().fill('\nread this')
        await call('typeInTerminal', '@/w/notes.md')
        await toTerminal()
        await toChat()
        await expect(box()).toHaveValue('\nread this\n@/w/notes.md')
    })

    test('a file sent without words is there once', async () => {
        await call('attach', '/w/notes.md')
        await refused('')
        await toTerminal()
        await toChat()
        await expect(box()).toHaveValue('')
        await send()
        await expect.poll(calls).toEqual(['@/w/notes.md', '@/w/notes.md'])
    })

    test('a file sent without words, and words begun on the next line since: the file goes once', async () => {
        await call('attach', '/w/notes.md')
        await refused('')
        await box().fill('\nread this')
        await toTerminal()
        await toChat()
        await expect(box()).toHaveValue('\nread this')
    })

    test('a file added since: the message and its file are there once', async () => {
        await call('attach', '/w/notes.md')
        await refused('read this')
        await call('attach', '/w/more.md')
        await toTerminal()
        await toChat()
        await expect(box()).toHaveValue('read this')
        await send()
        await expect.poll(calls).toEqual(['@/w/notes.md read this', '@/w/notes.md @/w/more.md read this'])
    })

    test('a line written apart from the Chat stays, also when its words are the same', async () => {
        for (const draft of ['yes', 'yes\nalso check the tests', 'yes\nyes', 'first\nyes', 'yes, later', '']) {
            await box().fill(draft)
            await call('typeInTerminal', 'yes')
            await toTerminal()
            await toChat()
            await expect(box()).toHaveValue(draft ? `${draft}\nyes` : 'yes')
        }
    })

    test('a refused message that was sent after all is not looked for again', async () => {
        await refused('yes')
        await call('typeInTerminal', '')
        await send()
        await expect.poll(calls).toEqual(['yes', 'yes'])
        await box().fill('yes')
        await call('typeInTerminal', 'yes')
        await toTerminal()
        await toChat()
        await expect(box()).toHaveValue('yes\nyes')
    })

    test('a message refused before anything was typed: a line with its words in the terminal stays', async () => {
        await refused('yes', false, 'input_busy')
        await call('typeInTerminal', 'yes')
        await toTerminal()
        await toChat()
        await expect(box()).toHaveValue('yes\nyes')
    })

    test('spaces put before it in the Chat since: both stay', async () => {
        for (const now of ['  return a', '\n  return a', '\treturn a']) {
            await refused('return a')
            await box().fill(now)
            await toTerminal()
            await toChat()
            await expect(box()).toHaveValue(`${now}\nreturn a`)
            await view.page.evaluate(() => { (window as never as { calls: string[] }).calls.length = 0 })
        }
    })

    test('taken out of the Chat since: it comes over from the terminal', async () => {
        for (const now of ['', 'something else']) {
            await refused('yes')
            await box().fill(now)
            await toTerminal()
            await toChat()
            await expect(box()).toHaveValue(now ? `${now}\nyes` : 'yes')
            await view.page.evaluate(() => { (window as never as { calls: string[] }).calls.length = 0 })
        }
    })

    test('several lines stay in the terminal and in the Chat', async () => {
        await refused('one\ntwo')
        await toTerminal()
        await call('go', 'chat')
        await expect(box()).toHaveValue('one\ntwo')
        expect(await line()).toBe('one\ntwo')
    })
})
