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
const listeners = new Set()
const dictation = {
    status: async () => ({ available: true, reason: null, locale: 'en_US', speech: 'authorized', mic: 'authorized' }),
    start: async () => ({ status: 'started', id: 1 }),
    stop: async () => {}, cancel: async () => {}, report: async () => {},
    onEvent: (l) => { listeners.add(l); return () => listeners.delete(l) }
}
let signature = ''
let firstOption = 'First'
let wait = null
let refusal = null
const transport = {
    dictation,
    getConversation: async (sessionId: string) => {
        if (wait) await wait
        return {
            sessionId, agent: 'claude', draftTarget: target === 'unknown' ? undefined : target, remoteHost: 'Mini', working: false, inputShown: true, revision,
            turns: [{ role: 'assistant', ts: '2026-01-01T00:00:00Z', parts: [{kind: 'text', text: 'Answer ' + target}] }],
            totalTurns: 1, truncated: false, queued: [], meta: null,
            prompt: question ? { signature: signature || question, question, kind: 'question', answerable: true, context: [], multi: false,
                options: [{index: 0, number: 1, label: firstOption}, {index: 1, number: 2, label: 'Other', custom: true}] } : null
        }
    },
    subscribe: (_, fn) => { changed = () => fn(++revision); return () => {} },
    send: async (id, text, options) => {
        calls.push('message ' + text + ' ' + options?.draftTarget)
        return refusal ? refusal.then(() => ({status: 'rejected', reason: 'not_submitted', message: 'Not sent'})) : {status: 'sent'}
    },
    answerPrompt: async (id, answer) => { calls.push(answer.signature + ' ' + (answer.customText ?? answer.optionIndex)); return {status:'sent'} },
    uploadRemoteAttachment: async (_, file) => ({status:'attached', path:'/project/' + file.name}),
    listCommands: async () => [], listBackgroundTasks: async () => ({tasks: []}), searchFiles: async () => []
}
const show = (id: string) => root.render(<ChatView key={id} sessionId={id} transport={transport} touch onOpenTerminal={() => {}} />)
Object.assign(window, {calls, show,
    tell: (text) => {
        for (const notify of listeners) {
            notify({id: 1, type: 'listening'})
            notify({id: 1, type: 'final', text})
            notify({id: 1, type: 'ended'})
        }
    },
    pause: () => { wait = new Promise((resolve) => { window.resume = resolve }) },
    refuseLater: () => { refusal = new Promise((resolve) => { window.refuse = () => { refusal = null; resolve(null) } }) },
    redraw: (id, label) => { signature = id; firstOption = label; changed() },
    update: (next, card) => { target = next; question = card; changed() }})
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

for (const away of [false, true]) test('T2275 a message refused after the conversation changed is not sent there with the next one' + (away ? ', also when the Chat was left' : ''), async () => {
    await view.page.evaluate(() => (window as any).refuseLater())
    await field().fill('for A')
    await send().click()
    await expect.poll(calls).toEqual(['message for A A'])
    await update('B')
    await field().fill('for B')
    if (away) {
        await view.page.evaluate(() => (window as any).show('other'))
        await expect(field()).toHaveValue('')
    }
    await view.page.evaluate(() => (window as any).refuse())
    if (away) await view.page.evaluate(() => (window as any).show('s'))
    await expect(field()).toHaveValue(/^for A\n+for B$/)
    await send().click()
    await expect(view.page.getByTestId('chat-composer-note')).toContainText('The conversation changed')
    expect(await calls()).toEqual(['message for A A'])
    await send().click()
    await expect.poll(calls).toEqual(['message for A A', expect.stringMatching(/^message for A\n+for B B$/)])
})

for (const order of ['the first conversation is open again', 'both were refused']) test('T2275 words for two conversations are asked about in either: ' + order, async () => {
    await view.page.evaluate(() => (window as any).refuseLater())
    await field().fill('for A')
    await send().click()
    await expect.poll(calls).toEqual(['message for A A'])
    await update('B')
    await field().fill('for B')
    if (order === 'both were refused') {
        await view.page.evaluate(() => { const first = (window as any).refuse; (window as any).refuseLater(); (window as any).refuseSecond = (window as any).refuse; (window as any).refuse = first })
        await send().click()
        await expect.poll(calls).toHaveLength(2)
        await view.page.evaluate(() => (window as any).refuse())
        await expect(field()).toHaveValue('for A')
        await view.page.evaluate(() => (window as any).refuseSecond())
    } else {
        await update('A')
        await view.page.evaluate(() => (window as any).refuse())
    }
    await expect(field()).toHaveValue(/for A/)
    await expect(field()).toHaveValue(/for B/)
    const before = await calls()
    await send().click()
    await expect(view.page.getByTestId('chat-composer-note')).toContainText('The conversation changed')
    expect(await calls()).toEqual(before)
    await send().click()
    await expect.poll(calls).toHaveLength(before.length + 1)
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

test('T1770 the same card keeps its written answer across views', async () => {
    await update('A', 'Choose')
    await field().fill('my answer')
    await view.page.evaluate(() => (window as any).show('other'))
    await expect(field()).toHaveValue('')
    await view.page.evaluate(() => (window as any).show('s'))
    await expect(field()).toHaveValue('my answer')
    await expect(view.page.getByTestId('chat-prompt-question')).toHaveText('Choose')
    await send().click()
    expect(await calls()).toEqual(['Choose my answer'])
})

for (const answer of ['words', '1']) {
    test('T1770 a visible question takes dictated ' + answer, async () => {
        await update('A', 'Choose')
        await view.page.getByTestId('chat-dictation').click()
        await view.page.evaluate((value) => (window as any).tell(value), answer)
        await expect(field()).toHaveValue(answer)
        await send().click()
        if (answer === '1') await expect(view.page.getByTestId('chat-prompt-picked')).toBeVisible({ timeout: 800 })
        else expect(await calls()).toEqual(['Choose words'])
    })
}

test('T1770 confirmation belongs to the displayed question and its choices', async () => {
    await update('A', 'One')
    await field().fill('words')
    await update('A', 'Two')
    await send().click()
    const note = view.page.getByTestId('chat-composer-note')
    expect(await note.innerText()).toMatch(/again.*question/i)
    await view.page.evaluate(() => (window as any).redraw('new', 'Another choice'))
    await expect(view.page.getByText('Another choice', { exact: true }).first()).toBeVisible()
    await send().click()
    expect(await calls()).toEqual([])
    await send().click()
    expect(await calls()).toEqual(['new words'])
})

test('T1770 a replacement answer can be confirmed for this question', async () => {
    await field().fill('draft')
    await update('A', 'Choose')
    await field().fill('2')
    await send().click()
    expect(await calls()).toEqual([])
    await send().click()
    expect(await calls()).toEqual(['Choose 2'])
})

test('T1770 an answer can be confirmed for a newly identified conversation', async () => {
    await update('unknown', 'Choose')
    await field().fill('answer')
    await update('A', 'Choose')
    await send().click()
    expect(await calls()).toEqual([])
    await send().click()
    expect(await calls()).toEqual(['Choose answer'])
})

test('T1770 the current highlight keeps the same question', async () => {
    await update('A', 'Choose')
    await field().fill('answer')
    await view.page.evaluate(() => (window as any).redraw('highlight', 'First'))
    await view.page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await send().click()
    expect(await calls()).toEqual(['highlight answer'])
})

async function sendRestoredDraft() {
    await field().fill('mine')
    await view.page.evaluate(() => (window as any).show('other'))
    await expect(field()).toHaveValue('')
    await view.page.evaluate(() => { (window as any).pause(); (window as any).show('s') })
    await expect(field()).toHaveValue('mine')
    await send().click()
    expect(await calls()).toEqual([])
}

test('T1770 a restored draft waits for its conversation', async () => {
    await sendRestoredDraft()
    await view.page.evaluate(() => (window as any).resume())
    await expect.poll(calls, { timeout: 1200 }).toEqual(['message mine A'])
})

test('T1770 only unchanged words confirm a new question', async () => {
    await field().fill('original')
    await update('A', 'Choose')
    await send().click()
    await field().fill('revised')
    await send().click()
    expect(await calls()).toEqual([])
    await send().click()
    expect(await calls()).toEqual(['Choose revised'])
})

test('T1770 attached words always stay with the file', async () => {
    await field().fill('original')
    await view.page.getByTestId('chat-attach-input').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('sample') })
    await expect(view.page.getByTestId('chat-attachment')).toHaveAttribute('data-state', 'ready')
    await update('A', 'Choose')
    await send().click()
    await send().click()
    expect(await calls()).toEqual([])
    await expect(field()).toHaveValue('original')
    await expect(view.page.getByTestId('chat-attachment')).toHaveAttribute('data-state', 'ready')
})

test('T1770 edits stay in the restored draft until explicitly sent', async () => {
    await sendRestoredDraft()
    await field().fill('new words')
    await view.page.evaluate(() => (window as any).resume())
    await expect(view.page.getByTestId('chat-answer')).toContainText('Answer A')
    await expect(field()).toHaveValue('new words')
    expect(await calls()).toEqual([])
})

test('T1770 a restored draft respects the first visible conversation', async () => {
    await sendRestoredDraft()
    await view.page.evaluate(() => { (window as any).update('B', ''); (window as any).resume() })
    await expect(view.page.getByTestId('chat-composer-note')).toContainText('conversation changed')
    await expect(field()).toHaveValue('mine')
    expect(await calls()).toEqual([])
    await send().click()
    await expect.poll(calls).toEqual(['message mine B'])
})
