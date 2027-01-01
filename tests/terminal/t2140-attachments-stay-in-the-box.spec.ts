import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2140 — Files attached and not sent stay in their session's message box, as its words do: over another session, the Terminal
 * and back, or a copy that ends meanwhile. They never show in another session's box, and go with one message only.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Composer } from '@r/components/ChatView/Composer'
import { SessionChatSlot } from '@r/components/SessionChatSlot'

const sent = []
const copies = new Map()
const transport = {
    listCommands: async () => [], searchFiles: async () => [],
    attachFile: (_, file) => file.name.startsWith('slow') ? new Promise(done => copies.set(file.name, () => done({ status: 'attached', path: '/host/' + file.name }))) : Promise.resolve({ status: 'attached', path: '/host/' + file.name })
}
const rest = new Proxy({}, { get: (_, name) => /^on[A-Z]/.test(String(name)) ? () => () => {} : () => new Promise(() => {}) })
Object.assign(window, { sent, api: rest, copied: (name) => copies.get(name)() })
function Page() {
    const [boxes, setBoxes] = useState(['a'])
    const [slots, setSlots] = useState(['a', 'b'])
    Object.assign(window, { show: setBoxes, sessions: setSlots })
    return <>
        {slots.map(id => <SessionChatSlot key={id} sessionId={id} remote={false} visible={false} enabled />)}
        {boxes.map((id, at) => <section key={at} data-box={at}>
            <Composer sessionId={id} transport={transport} preferences={{}} agentName="Claude" promptOptions={null} onSend={async text => { sent.push([id, text]); return { status: 'sent' } }} />
        </section>)}
    </>
}
createRoot(document.getElementById('root')).render(<Page />)
`

type Probe = { sent: string[][]; show: (boxes: string[]) => void; sessions: (ids: string[]) => void; copied: (name: string) => void }
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.evaluate(() => localStorage.clear())
    await view.page.reload()
})
test.afterAll(async () => view.close())

const show = (...boxes: string[]): Promise<void> => view.page.evaluate((ids) => (window as unknown as Probe).show(ids), boxes)
const sent = (): Promise<string[][]> => view.page.evaluate(() => (window as unknown as Probe).sent)
const box = (at = 0) => view.page.locator(`[data-box="${at}"]`)
const files = (at = 0) => box(at).getByTestId('chat-attachment')
const attach = (name: string, at = 0): Promise<void> => box(at).getByTestId('chat-attach-input').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(name) })

for (const [way, away] of [['another session', ['b']], ['the Terminal', []]] as const) {
    test(`T2140 a file waits with the words over ${way}, and goes with them`, async () => {
        await attach('plan.txt')
        await box().getByTestId('chat-composer').fill('Read this')
        await expect(files()).toHaveAttribute('data-state', 'ready')
        await show(...away)
        await expect(view.page.getByTestId('chat-attachment')).toHaveCount(0)
        await show('a')
        await expect(files()).toHaveText(/plan\.txt/)
        await box().getByTestId('chat-composer').press('Enter')
        await expect.poll(sent).toEqual([['a', '@/host/plan.txt Read this']])
        await expect(files()).toHaveCount(0)
        await show(...away)
        await show('a')
        await expect(files()).toHaveCount(0)
    })
}

test('T2140 a copy that ends while the box is away is ready on the way back', async () => {
    await attach('slow.txt')
    await expect(files()).toHaveAttribute('data-state', 'attaching')
    await show()
    await view.page.evaluate(() => (window as unknown as Probe).copied('slow.txt'))
    await show('a')
    await expect(files()).toHaveAttribute('data-state', 'ready')
})

test('T2140 two boxes of one session show the same file, and one message takes it', async () => {
    await show('a', 'a')
    await attach('plan.txt', 1)
    await expect(files(0)).toHaveAttribute('data-state', 'ready')
    await box(1).getByTestId('chat-composer').press('Enter')
    await expect.poll(sent).toEqual([['a', '@/host/plan.txt']])
    await expect(files(0)).toHaveCount(0)
})

test('T2140 a file taken off stays off, and an ended session keeps none', async () => {
    await attach('plan.txt')
    await attach('notes.txt')
    await files().filter({ hasText: 'plan.txt' }).getByRole('button').click()
    await show('b')
    await show('a')
    await expect(files()).toHaveText([/notes\.txt/])
    await show()
    await view.page.evaluate(() => (window as unknown as Probe).sessions(['b']))
    await show('a')
    await expect(files()).toHaveCount(0)
})
