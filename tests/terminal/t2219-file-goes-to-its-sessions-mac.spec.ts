import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2219 — A file attached in the Chat of a session on another Mac goes to that Mac, also before its conversation was
 * read once and when it cannot be read. A session on this Mac takes the file where it is, without waiting for that read.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { ChatView } from '@r/components/ChatView'
import { electronChatTransport } from '@r/utils/electronChatTransport'
import { setSessionCatalog } from '@r/utils/sessionMentions'

const sent = [], uploaded = [], saved = []
let read = 'held', release = () => {}, reachable = true, picked = true
const held = new Promise(done => { release = done })
const api = {
    getConversation: async (sessionId) => {
        if (read === 'held') await held
        if (read === 'fails') throw new Error('read failed')
        return { sessionId, agent: 'claude', draftTarget: 'A', ...(sessionId === 'there' ? { remoteHost: 'mini' } : {}), working: false, inputShown: true, revision: 0,
            turns: [{ role: 'assistant', ts: '2026-01-01T00:00:00Z', parts: [{ kind: 'text', text: 'Hello' }] }],
            totalTurns: 1, truncated: false, queued: [], meta: null, prompt: null }
    },
    sendChatMessage: async (_, text) => { sent.push(text); return { status: 'sent' } },
    getFilePath: (file) => picked ? '/Users/me/Desktop/' + file.name : '',
    saveChatAttachment: async (name) => { saved.push(name); return { status: 'attached', path: '/tmp/climanager-chat/' + name } },
    uploadRemoteChatAttachment: async (_, name) => {
        uploaded.push(name)
        return reachable ? { status: 'attached', path: '/Users/mini/.climanager/chat-attachments/' + name } : { status: 'rejected', reason: 'unreadable', message: 'Could not copy the file to mini.' }
    }
}
const quiet = (name) => /^on[A-Z]/.test(name) ? () => () => {} : () => new Promise(() => {})
const session = (id, more) => ({ id, name: id, cwd: '/w', type: 'regular', cliToolName: 'claude', ...more })
setSessionCatalog({ relations: [], workspaces: [{ id: 'w', name: 'W', path: '/w', createdAt: 1, sessions: [session('here', {}), session('there', { remote: { host: 'mini' } })] }] })
const root = createRoot(document.getElementById('root'))
Object.assign(window, {
    api: new Proxy(api, { get: (own, name) => own[name] ?? quiet(String(name)) }),
    sent, uploaded, saved,
    show: (id) => root.render(<ChatView key={id} sessionId={id} transport={electronChatTransport} onOpenTerminal={() => {}} />),
    answer: () => { read = 'works'; release() }, fail: () => { read = 'fails' }, unreachable: () => { reachable = false }, paste: () => { picked = false }
})
root.render(<p>ready</p>)
`

let view: ComponentPage
const run = <T>(code: string): Promise<T> => view.page.evaluate(code) as Promise<T>
const tile = () => view.page.getByTestId('chat-attachment')
const attach = (): Promise<void> => view.page.getByTestId('chat-attach-input').setInputFiles({ name: 'shot.txt', mimeType: 'text/plain', buffer: Buffer.from('shot') })
const send = async (): Promise<void> => {
    await view.page.getByTestId('chat-composer').fill('look at this')
    await view.page.getByTestId('chat-composer').press('Enter')
}
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await run('localStorage.clear()')
    await view.page.reload()
})
test.afterAll(async () => view?.close())

for (const when of ['before the first read', 'when it cannot be read', 'after the first read']) {
    test(`T2219 another Mac's session takes the file to that Mac ${when}`, async () => {
        if (when !== 'before the first read') await run(when === 'after the first read' ? 'answer()' : 'fail()')
        await run(`show('there')`)
        if (when === 'after the first read') await expect(view.page.getByTestId('chat-answer')).toContainText('Hello')
        await attach()
        await expect(tile()).toHaveAttribute('data-state', 'ready')
        if (when === 'before the first read') {
            await run('answer()')
            await expect(view.page.getByTestId('chat-answer')).toContainText('Hello')
        }
        await send()
        await expect.poll(() => run('sent')).toEqual(['@/Users/mini/.climanager/chat-attachments/shot.txt look at this'])
        expect(await run('uploaded')).toEqual(['shot.txt'])
    })

    test(`T2219 this Mac's session takes the file where it is ${when}`, async () => {
        if (when !== 'before the first read') await run(when === 'after the first read' ? 'answer()' : 'fail()')
        await run(`show('here')`)
        if (when === 'after the first read') await expect(view.page.getByTestId('chat-answer')).toContainText('Hello')
        await attach()
        await expect(tile()).toHaveAttribute('data-state', 'ready')
        await send()
        await expect.poll(() => run('sent')).toEqual(['@/Users/me/Desktop/shot.txt look at this'])
        expect(await run('[uploaded, saved]')).toEqual([[], []])
    })
}

test('T2219 a file that could not be copied there is refused, and nothing is sent', async () => {
    await run(`unreachable(); show('there')`)
    await attach()
    await expect(tile()).toHaveAttribute('data-state', 'error')
    await expect(view.page.getByText('Could not copy the file to mini.')).toBeVisible()
    await send()
    expect(await run('sent')).toEqual([])
})

test('T2219 a pasted picture of a session on this Mac is saved here before the first read', async () => {
    await run(`paste(); show('here')`)
    await attach()
    await expect(tile()).toHaveAttribute('data-state', 'ready')
    await send()
    await expect.poll(() => run('sent')).toEqual(['@/tmp/climanager-chat/shot.txt look at this'])
    expect(await run('uploaded')).toEqual([])
})
