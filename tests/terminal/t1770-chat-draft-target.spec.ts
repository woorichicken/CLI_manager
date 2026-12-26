import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { ChatView } from '@r/components/ChatView'

const root = createRoot(document.getElementById('root')!)
let changed = () => {}
let revision = 0
let target = 'A'
let question = ''
const calls: string[] = []
const transport = {
    getConversation: async (sessionId: string) => ({
        sessionId, agent: 'claude', draftTarget: target === 'unknown' ? undefined : target, remoteHost: 'Mini', working: false, inputShown: true, revision,
        turns: [{ role: 'assistant', ts: '2026-01-01T00:00:00Z', parts: [{kind: 'text', text: 'Answer ' + target}] }],
        totalTurns: 1, truncated: false, queued: [], meta: null,
        prompt: question ? { signature: question, question, kind: 'question', answerable: true, context: [], multi: false,
            options: [{index: 0, number: 1, label: 'First'}, {index: 1, number: 2, label: 'Other', custom: true}] } : null
    }),
    subscribe: (_, fn) => { changed = () => fn(++revision); return () => {} },
    send: async (id, text, options) => { calls.push('message ' + text + ' ' + options?.draftTarget); return {status:'sent'} },
    answerPrompt: async (id, answer) => { calls.push(answer.signature + ' ' + (answer.customText ?? answer.optionIndex)); return {status:'sent'} },
    uploadRemoteAttachment: async (_, file) => ({status:'attached', path:'/project/' + file.name}),
    listCommands: async () => [], listBackgroundTasks: async () => ({tasks: []}), searchFiles: async () => []
}
const show = (id: string) => root.render(<ChatView key={id} sessionId={id} transport={transport} touch onOpenTerminal={() => {}} />)
Object.assign(window, {calls, show, update: (next, card) => { target = next; question = card; changed() }})
show('s')
`

let view: ComponentPage
const field = () => view.page.getByTestId('chat-composer')
const send = () => view.page.getByTestId('chat-send')
const calls = () => view.page.evaluate(() => (window as any).calls)
async function update(target: string, question = '') {
    await view.page.evaluate(([a, q]) => (window as any).update(a, q), [target, question])
    await expect(view.page.getByTestId('chat-answer')).toContainText('Answer ' + target)
    const card = view.page.getByTestId('chat-prompt-question')
    if (question) await expect(card).toHaveText(question)
    else await expect(card).toHaveCount(0)
}
test.beforeAll(async () => { view = await openComponentPage(ENTRY) })
test.afterAll(async () => { await view?.close() })
test.beforeEach(async () => {
    await view.page.evaluate(() => localStorage.clear())
    await view.page.reload()
    await expect(view.page.getByTestId('chat-answer')).toContainText('Answer A')
})

for (const words of ['my reply', '1']) {
    test('T1770 a quoted ' + (words === '1' ? 'number' : 'message') + ' stays a reply', async () => {
        await view.page.getByTestId('chat-reply').click()
        await field().fill(words)
        await update('A', 'Choose')
        await send().click()
        expect(await calls()).toEqual([])
        expect(await field().inputValue()).toBe(words)
        await expect(view.page.getByTestId('chat-prompt-picked')).toHaveCount(0)
        await expect(view.page.getByTestId('chat-reply-card')).toBeVisible()
    })
}

test('T1770 a message belongs to its original destination throughout a press', async () => {
    await field().fill('plain')
    await send().hover()
    await view.page.mouse.down()
    await update('A', 'Choose')
    await send().hover()
    await view.page.mouse.up()
    await expect(view.page.getByTestId('chat-composer-note')).toBeVisible()
    expect(await calls()).toEqual([])
    expect(await field().inputValue()).toBe('plain')
})

test('T1770 answers written for the visible card reach it', async () => {
    await update('A', 'Choose')
    await field().fill('my answer')
    await send().click()
    await expect.poll(calls).toEqual(['Choose my answer'])
    await expect(field()).toHaveValue('')
    await field().fill('1')
    await send().click()
    await expect(view.page.getByTestId('chat-prompt-picked')).toBeVisible()
    await send().click()
    await expect.poll(calls).toEqual(['Choose my answer', 'Choose 0'])
})

test('T1770 a draft keeps its destination across views and a fresh page', async () => {
    await view.page.getByTestId('chat-reply').click()
    await field().fill('mine')
    await view.page.evaluate(() => (window as any).show('other'))
    await expect(field()).toHaveValue('')
    await view.page.evaluate(() => (window as any).show('s'))
    await expect(field()).toHaveValue('mine')
    await view.page.reload()
    await expect(field()).toHaveValue('mine')
    await update('B')
    await send().click()
    expect(await calls()).toEqual([])
    await expect(field()).toHaveValue('mine')
    await expect(view.page.getByTestId('chat-composer-note')).toContainText(/conversation/i)
    await send().click()
    await expect.poll(calls).toEqual([expect.stringMatching(/Answer A[\s\S]*mine B$/)])
})

test('T1770 the original conversation still takes its message directly', async () => {
    await field().fill('mine')
    await update('B')
    await update('A')
    await send().click()
    await expect.poll(calls).toEqual(['message mine A'])
})

test('T1770 an answer belongs to one question', async () => {
    await update('A', 'First question')
    await field().fill('words')
    await update('A', 'Second question')
    await send().click()
    await expect(view.page.getByTestId('chat-composer-note')).toBeVisible()
    expect(await calls()).toEqual([])
    await expect(field()).toHaveValue('words')
})

for (const target of ['B', 'unknown']) {
    test('T1770 a complete reply can be confirmed for ' + target, async () => {
        await view.page.getByTestId('chat-reply').click()
        await field().fill('my words')
        await view.page.getByTestId('chat-attach-input').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('sample') })
        const attachment = view.page.getByTestId('chat-attachment')
        await expect(attachment).toHaveAttribute('data-state', 'ready')
        await update(target)
        await send().click()
        expect(await calls()).toEqual([])
        await expect(view.page.getByTestId('chat-composer-note')).toContainText(/conversation/i)
        await expect(field()).toHaveValue('my words')
        await expect(attachment).toHaveAttribute('data-state', 'ready')
        await expect(view.page.getByTestId('chat-reply-card')).toContainText('Answer A')
        await send().click()
        await expect.poll(calls).toHaveLength(1)
        expect((await calls())[0]).toMatch(/Answer A[\s\S]*note\.txt my words/)
        expect((await calls())[0].endsWith(target === 'unknown' ? ' null' : ' B')).toBe(true)
        await expect(attachment).toHaveCount(0)
    })
}
