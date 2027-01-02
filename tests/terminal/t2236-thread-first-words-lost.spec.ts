import { expect, test } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'
import { MAY_HAVE_THEM, openThread } from './fixtures/thread-opening'

/** T2236 — the first message of a new thread that no session got stays in the window it was written in, to copy, until the person closes it. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { ChatView } from '@r/components/ChatView'
import { HandoffNoticeToast } from '@r/components/ChatView/HandoffNoticeToast'
import { showHandoffNotice } from '@r/components/ChatView/draftHandoff'
import { createPhoneChatTransport } from '@r/phone/phoneChatTransport'
import '@r/phone/phone.css'
import '@r/phone/phone-chat.css'

const phone = new URLSearchParams(location.search).get('place') === 'phone'
const turns = [
    { role: 'user', ts: '2026-01-01T00:00:00Z', parts: [{ kind: 'text', text: 'Prepare the report' }] },
    { role: 'assistant', ts: '2026-01-01T00:00:01Z', parts: [{ kind: 'text', text: 'It is ready.' }] }
]
let answer
const copied = []
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { copied.push(text) } } })
const transport = {
    getConversation: async (id) => ({ sessionId: id, sessionName: id, agent: 'claude', turns, totalTurns: 2, truncated: false, working: false, queued: [], unsent: [], prompt: null, suggestion: null, revision: 1, meta: {} }),
    subscribe: () => () => {},
    send: async () => ({ status: 'sent' }),
    fork: () => new Promise((resolve, reject) => { answer = { resolve, reject } }),
    listCommands: async () => [], listBackgroundTasks: async () => ({ tasks: [] }), searchFiles: async () => [], getThreads: async () => [], subscribeThreads: () => () => {}
}
/** The phone's own way to the Mac, with one answer for all it asks. */
const answers = (status, body) => {
    window.fetch = async () => new Response(body, { status })
    transport.fork = createPhoneChatTransport().fork
}
let show
function Page() {
    const [id, setId] = useState('parent')
    show = setId
    return <div className={phone ? 'phone-app' : ''} style={{ position: 'relative', height: '100vh' }}>
        {id && <div className={phone ? 'phone-session-body' : ''} style={{ position: 'absolute', inset: 0 }}><ChatView key={id} sessionId={id} transport={transport} preferences={{}} fontSize={14} phone={phone} touch={phone} onSessionLink={() => {}} onOpenTerminal={() => {}} /></div>}
        <HandoffNoticeToast />
    </div>
}
Object.assign(window, { copied, answers, show: (id) => show(id), later: (text) => showHandoffNotice('', text ?? 'Something else.'),
    opened: (result) => answer.resolve({ status: 'forked', sessionId: 'child', name: 'parent · thread', messageSent: false, ...result }), failed: () => answer.reject(new Error('no answer')),
    api: new Proxy({}, { get: () => () => () => {} }) })
createRoot(document.getElementById('root')).render(<Page />)
`
type Shown = Window & { answers(status: number, body: string): void; copied: string[]; show(id: string): void; later(text?: string): void; opened(result: object): void; failed(): void }

const WORDS = 'look at the queue\n  then @src/a.ts'
const NOTE = 'The agent did not finish starting within a minute, so the first message was not sent.'
const UNSENT = { messageUnsent: true, note: NOTE }
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

const opened = (result: object) => view.page.evaluate((one) => (window as unknown as Shown).opened(one), result)
const show = async (id: string) => {
    await view.page.evaluate((one) => (window as unknown as Shown).show(one), id)
    if (id) await expect(view.page.locator(`[data-testid="chat-view"][data-session-id="${id}"]`).getByTestId('chat-fork')).toBeAttached()
}
const thread = () => view.page.getByTestId('chat-fork-notice')
const notice = () => view.page.getByTestId('draft-handoff-notice')
const words = () => notice().locator('.draft-handoff-words')
const textOf = () => words().evaluate((one) => one.textContent)
const shot = async (name: string) => {
    if (process.env.T2236_SHOTS) await view.page.screenshot({ path: `${process.env.T2236_SHOTS}/${name}.png` })
}

async function write(place: string, text: string, state = 'opening'): Promise<void> {
    // the chat here is one screen long: an earlier notice can lie over its reply
    await view.page.getByTestId('chat-fork').last().dispatchEvent('click', { shiftKey: place === 'mac' })
    await view.page.getByTestId('chat-fork-message').fill(text)
    await view.page.getByTestId('chat-fork-submit').click()
    await expect(thread()).toHaveAttribute('data-state', state)
}

async function start(place: string, text = WORDS, width = place === 'mac' ? 900 : 344, height = 640): Promise<void> {
    await view.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size[0], size[1]), [width, height])
    await view.page.evaluate(() => localStorage.clear())
    await view.page.goto(`${view.page.url().split('?')[0]}?place=${place}`)
    await write(place, text)
}

for (const place of ['mac', 'phone']) {
    test(`T2236 ${place}: the words stay as written until the person closes them, whatever comes after`, async () => {
        await start(place)
        await opened(UNSENT)
        await expect(thread()).toContainText(NOTE)
        await expect(notice()).toContainText('Your first message for «parent · thread» is kept here until you close this.')
        expect(await textOf()).toBe(WORDS)
        await shot(`${place}-kept`)
        await notice().getByRole('button', { name: 'Copy message' }).click()
        expect(await view.page.evaluate(() => (window as unknown as Shown).copied)).toEqual([WORDS])
        await show('child')
        await expect(view.page.getByTestId('chat-composer')).toHaveValue('')
        expect(await textOf()).toBe(WORDS)
        await show('')
        await expect(view.page.getByTestId('chat-composer')).toHaveCount(0)
        await view.page.evaluate(() => (window as unknown as Shown).later())
        await expect(notice()).toContainText('Something else.')
        await expect(notice()).toContainText('is kept here', { timeout: 8_000 })
        await view.page.waitForTimeout(6_500)
        expect(await textOf()).toBe(WORDS)
        expect(await view.page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain('look at the queue')
        await notice().getByRole('button', { name: 'Dismiss' }).click()
        await expect(notice()).toHaveCount(0)
    })

    test(`T2236 ${place}: a thread that was refused, or whose answer was lost, leaves the words too`, async () => {
        await start(place)
        await opened({ status: 'rejected', reason: 'turn_changed', message: 'The conversation changed.' })
        await expect(thread()).toContainText('No thread started: The conversation changed.')
        await expect(notice()).toContainText('Your first message for the thread is kept here')
        expect(await textOf()).toBe(WORDS)
        await start(place)
        await view.page.evaluate(() => (window as unknown as Shown).failed())
        await expect(words()).toHaveText(WORDS)
    })

    test(`T2236 ${place}: a very long message leaves the message box and both notices in reach`, async () => {
        const long = `${'a long line without a break '.repeat(20)}${'x'.repeat(99_000)}\nthe end`
        for (const [width, height] of place === 'mac' ? [[1200, 800], [450, 500]] : [[344, 740], [390, 416], [320, 568]]) {
            await start(place, long, width, height)
            await opened(UNSENT)
            await expect(words()).toBeVisible()
            await shot(`${place}-long-${width}`)
            const box = (await notice().boundingBox())!
            expect(box.x).toBeGreaterThanOrEqual(0)
            expect(box.x + box.width).toBeLessThanOrEqual(width)
            expect(box.y + box.height).toBeLessThan((await view.page.getByTestId('chat-composer').boundingBox())!.y)
            await view.page.getByTestId('chat-composer').click()
            await view.page.keyboard.type('hello')
            await expect(view.page.getByTestId('chat-composer')).toHaveValue('hello')
            await notice().getByRole('button', { name: 'Copy message' }).click()
            expect(await view.page.evaluate(() => (window as unknown as Shown).copied.at(-1))).toBe(long)
            await notice().getByRole('button', { name: 'Dismiss' }).click()
            await thread().getByRole('button', { name: 'Dismiss' }).click()
            await expect(thread()).toHaveCount(0)
        }
    })
}

test('T2236 a second message kept while × is held down on the first is not closed by letting go', async () => {
    await start('mac', 'the first words')
    await opened({ ...UNSENT, name: 'one' })
    await write('mac', 'the second words')
    const close = (await notice().getByRole('button', { name: 'Dismiss' }).boundingBox())!
    await view.page.mouse.move(close.x + close.width / 2, close.y + close.height / 2)
    await view.page.mouse.down()
    await opened({ ...UNSENT, name: 'two' })
    await expect(words()).toHaveText('the second words')
    await view.page.mouse.up()
    await expect(words()).toHaveText('the second words')
    await notice().getByRole('button', { name: 'Dismiss' }).click()
    await expect(words()).toHaveText('the first words')
})

test('T2236 × keeps the keyboard through short notices, and held down on one does not close words that come', async () => {
    await start('mac')
    const later = (text: string) => view.page.evaluate((one) => (window as unknown as Shown).later(one), text)
    const close = notice().getByRole('button', { name: 'Dismiss' })
    await later('One.')
    await close.focus()
    await later('Two.')
    await expect(notice()).toContainText('Two.')
    await expect(close).toBeFocused()
    await view.page.keyboard.down('Space')
    await opened(UNSENT)
    await expect(words()).toBeVisible()
    await view.page.keyboard.up('Space')
    await expect(words()).toBeVisible()
})

test('T2236 phone: a long session name leaves every button on the screen', async () => {
    await start('phone', WORDS, 320, 568)
    await opened({ ...UNSENT, name: '세션이름' + 'averylongsessionname'.repeat(5) })
    await expect(words()).toBeVisible()
    await shot('phone-long-name-320')
    for (const [of, name] of [[notice(), 'Copy message'], [notice(), 'Dismiss'], [thread(), 'Dismiss']] as const) {
        const box = (await of.boundingBox())!
        const button = (await of.getByRole('button', { name }).boundingBox())!
        expect(button.x, name).toBeGreaterThanOrEqual(box.x)
        expect(button.x + button.width, name).toBeLessThanOrEqual(box.x + box.width)
        await of.getByRole('button', { name }).click()
    }
    await expect(notice()).toHaveCount(0)
    await expect(thread()).toHaveCount(0)
})

const MAY_HAVE_STARTED = ' — the thread may have started. Look for it before you send this again.'
for (const [name, status, body, said = 'No answer from the Mac'] of [
    ['a gateway answers for the Mac', 502, '<html>Bad gateway</html>'],
    ['a gateway answers with words of its own', 200, '{"status":"error"}'],
    ['a gateway says that it forked and names no thread', 502, '{"status":"forked"}'],
    ['the answer is cut short', 200, '{"status":"forked","sessionId":"chi'],
    ['the Mac names a failure of its own', 500, '{"error":"failed","message":"The disk is full."}', 'The disk is full']
] as const) {
    test(`T2236 phone: ${name}: not known whether the thread started, and the words stay`, async () => {
        const problems: string[] = []
        const note = (error: Error): void => void problems.push(error.message)
        view.page.on('pageerror', note)
        await start('phone')
        await opened({ messageSent: true })
        await view.page.evaluate(([code, text]) => (window as unknown as Shown).answers(code, text), [status, body] as const)
        await show('other')
        await write('phone', WORDS, 'rejected')
        await shot(`phone-not-known-${status}`)
        await expect(thread()).toHaveText(said + MAY_HAVE_STARTED)
        await expect(notice()).toContainText(`${said}${MAY_HAVE_STARTED} Your first message for the thread is kept here until you close this.`)
        expect(await textOf()).toBe(WORDS)
        view.page.off('pageerror', note)
        expect(problems).toEqual([])
    })
}

test('T2236 phone: what the Mac itself refused still says that no thread started', async () => {
    await start('phone')
    for (const [status, body, said] of [
        [200, { status: 'rejected', reason: 'turn_changed', message: 'The conversation changed.' }, 'The conversation changed.'],
        [403, { error: 'view_only', message: 'This phone can only watch.' }, 'This phone can only watch.']
    ] as const) {
        await view.page.evaluate(([code, text]) => (window as unknown as Shown).answers(code, text), [status, JSON.stringify(body)] as const)
        await show(`of ${status}`)
        await write('phone', WORDS, 'rejected')
        await expect(thread()).toHaveText(`No thread started: ${said}`)
        await expect(notice()).not.toContainText('may have started')
        expect(await textOf()).toBe(WORDS)
    }
})

test('T2236 the person is elsewhere when the answer comes, and a second thread fails as well: both are kept', async () => {
    await start('mac', 'the first words')
    await show('')
    await opened(UNSENT)
    await expect(words()).toHaveText('the first words')
    await show('parent')
    await write('mac', 'the second words')
    await opened(UNSENT)
    await expect(words()).toHaveText('the second words')
    await notice().getByRole('button', { name: 'Dismiss' }).click()
    await expect(words()).toHaveText('the first words')
    await notice().getByRole('button', { name: 'Dismiss' }).click()
    await expect(notice()).toHaveCount(0)
})

for (const [name, how] of MAY_HAVE_THEM) {
    test(`T2236 ${name}: nothing to copy, the thread's own notice as before`, async () => {
        test.setTimeout(60_000)
        const { result } = await openThread(how)
        await start('mac')
        await opened({ ...result, sessionId: 'child', name: 'parent · thread' })
        await expect(thread()).toHaveText(`Thread «parent · thread» started. ${result.note}Show`)
        await expect(notice()).toHaveCount(0)
    })
}

test('T2236 a message that went in, or a thread opened without one, leaves nothing to copy', async () => {
    await start('mac')
    await opened({ messageSent: true })
    await expect(thread()).toContainText('The first message went in.')
    await expect(notice()).toHaveCount(0)
    await start('mac', '  ')
    await opened({ status: 'rejected', reason: 'failed', message: 'No.' })
    await expect(thread()).toContainText('No thread started')
    await expect(notice()).toHaveCount(0)
})
