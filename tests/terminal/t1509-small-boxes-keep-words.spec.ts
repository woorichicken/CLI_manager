import { test, expect, type Locator } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1509 — the small boxes that send one message (an inbox reply, a bot's Wake line on its screen and in the sidebar, the
 * answer to an item's question): what is typed while one is on its way is the next message and never holds the first again;
 * words that did not go come back in front of it; what was said of a send goes when it is about nothing any more.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BotDetail } from '@r/components/Bots/BotDetail'
import { InboxKeptReply, InboxReplyBox } from '@r/components/Inbox/InboxReply'
import { InboxButton } from '@r/components/Inbox/InboxButton'
import { ItemAskBox } from '@r/components/Checklists/ItemAskBox'
import { SidebarBotItems } from '@r/components/Sidebar/SidebarBotItems'
import { SidebarBotRow } from '@r/components/Sidebar/SidebarBotRow'

document.hasFocus = () => true
const held: Record<string, ((answer: unknown) => void)[]> = {}
const sent: unknown[] = []
const hold = (name: string) => (...given: unknown[]) => new Promise<any>((resolve) => { sent.push([name, ...given]); (held[name] ??= []).push(resolve) })
const requests = (read: boolean) => [{ id: 'r1', sessionId: 's1', kind: 'question', text: 'Which one?', at: 1, createdAt: 1, client: 't', ...(read ? { readAt: 2 } : {}) }]
let tellInbox = (_all: unknown) => {}
const api = {
    getInbox: async () => requests(false),
    onInbox: (listener: (all: unknown) => void) => { tellInbox = listener; return () => {} },
    sendChatMessage: hold('reply'),
    wakeBot: hold('wakeRow')
}
const known = new Proxy(api, { get: (all: any, name: string) => all[name] ?? (name.startsWith('on') ? () => () => {} : async () => null) })
Object.assign(window, { api: known, held, sent, read: () => tellInbox(requests(true)) })

const workspaces = [{ id: 'w1', name: 'Work', path: '/tmp', createdAt: 1, sessions: [{ id: 's1', name: 'Asks', cliToolName: 'claude', createdAt: 1 }] }]
const botOf = (name: string) => ({ key: name, name, awake: false, openItems: 0, needsYou: 0, memory: { lines: 1, canUndo: true, changedSinceTidy: false }, memoryProblem: null, details: null, detailsProblem: null, crons: [], cronsProblem: null, items: [], itemsProblem: null, webhooks: null, webhooksProblem: null })
const actions: any = { onTalk: hold('talk'), onWake: hold('wake'), onUndo: hold('undo'), onRefresh: async () => {} }

const itemOf = (n: number, at: number, ask: string, state = 'needs_you', saved: string | null = null) => ({ checklistId: 'c1', checklistTitle: 'Work', itemId: 'q' + n, n, text: 'Item ' + n, state, wait: null, ask: { id: ask, text: 'Question ' + ask, replies: ['Yes'], at }, answer: saved === null ? null : { text: saved, at }, closedAt: null })
const anchor = { left: 0, right: 10, top: 0, bottom: 10, width: 10, height: 10 } as DOMRect
/** The items list of a bot here, or of one on another Mac whose checklists have the same ids. */
function Items() {
    const [first, setFirst] = useState(itemOf(1, 1, 'a1'))
    const [mac, setMac] = useState<string | null>(null)
    const [shown, setShown] = useState(true)
    Object.assign(window, { askAgain: () => setFirst(itemOf(1, 9, 'b1')), answered: (saved = null) => setFirst(itemOf(1, 9, 'b1', 'working', saved)), onMac: setMac, showItems: setShown })
    const items = [first, itemOf(2, 2, 'a2'), itemOf(3, 3, 'a3'), itemOf(4, 4, 'a4')]
    return shown ? <SidebarBotItems key={mac ?? ''} anchor={anchor} bot="scout" {...(mac ? { host: { hostId: mac, host: mac, hostName: mac } } : {})} items={items as any} problem={null} onAnswer={hold('item') as any} onClose={() => {}} /> : null
}

function Page() {
    const [inFront, setFront] = useState(false)
    const [reply, setReply] = useState(false)
    const [bot, setBot] = useState('scout')
    const [waking, setWaking] = useState<string | null>(null)
    const [asking, setAsking] = useState(true)
    const nothing = () => {}
    return (
        <>
            <h1>outside</h1>
            <InboxButton placement="header" inFront={inFront} onToggle={() => { setFront(!inFront); setReply(false) }} />
            {inFront && (reply
                ? <InboxReplyBox requestId="r1" sessionId="s1" onClose={() => setReply(false)} />
                : <><button onClick={() => setReply(true)}>Write reply</button><InboxKeptReply requestId="r1" onOpen={() => setReply(true)} /></>)}
            {['scout', 'keeper'].map((name) => <button key={name} onClick={() => setBot(name)}>{'show ' + name}</button>)}
            <BotDetail key={bot} bot={botOf(bot) as any} actions={actions} section={null} />
            {['scout', 'ops', 'mail'].map((name) => (
                <div key={name}>
                    <button onClick={() => setWaking(name)}>{'line for ' + name}</button>
                    <SidebarBotRow {...({ bot: { name, memory: null }, sessionId: null, active: false, opening: false, revealed: false, onOpen: nothing, needsYou: 0, openItems: 0, itemsOpen: false, onItems: nothing, onSettings: nothing, onContextMenu: nothing, fontSize: 13 } as any)} waking={waking === name} onWakeDone={() => setWaking(null)} />
                </div>
            ))}
            <button onClick={() => setAsking((shown) => !shown)}>list</button>
            {asking && <ItemAskBox checklistId="c1" itemId="i1" ask={{ id: 'a1', text: 'Which colour?', replies: ['Blue'], at: 1 } as any} onAnswer={hold('answer') as any} />}
        </>
    )
}
createRoot(document.getElementById('root')!).render(location.hash === '#items' ? <><h1>items</h1><Items /></> : <Page />)
`

type ItemsProbe = { askAgain: () => void; answered: (saved?: string) => void; onMac: (id: string | null) => void; showItems: (on: boolean) => void }
type Probe = { held: Record<string, ((answer: unknown) => void)[]>; sent: unknown[][]; read: () => void }
const woke = { ok: true, message: 'Woke it.' }
const refused = { ok: false, message: 'Text is in its input line.' }

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(4_000)
})
test.beforeEach(async () => {
    await view.page.evaluate(() => { location.hash = '' })
    await view.page.reload()
    await expect(view.page.locator('h1')).toBeVisible()
})
test.afterAll(async () => view.close())

const at = (selector: string): Locator => view.page.locator(selector)
const id = (name: string): Locator => view.page.getByTestId(name)
const press = (name: string): Promise<void> => view.page.getByRole('button', { name, exact: true }).click()
const sent = (): Promise<unknown[][]> => view.page.evaluate(() => (window as unknown as Probe).sent)
const answer = (name: string, value: unknown): Promise<void> => view.page.evaluate(async ([to, given]) => {
    (window as unknown as Probe).held[to as string].shift()!(given)
    await new Promise((resolve) => setTimeout(resolve, 60))
}, [name, value] as [string, unknown])
/** Sends what `box` holds with Enter, then goes on typing at its end. */
async function sendAndTypeOn(box: Locator, first: string, next: string): Promise<void> {
    await box.fill(first)
    await box.press('Enter')
    await box.press('End')
    await box.pressSequentially(next)
}

const line = '[data-bot-wake-input]'
const said = '[data-bot-detail-message]'

test('a bot’s Wake line, typed on while it wakes: the next line alone', async () => {
    await sendAndTypeOn(at(line), 'look at the queue', 'and the logs')
    await answer('wake', woke)
    await expect(at(line)).toHaveValue('and the logs')
    await at(line).press('Enter')
    expect((await sent()).map(([, words]) => words)).toEqual(['look at the queue', 'and the logs'])
})

test('a bot’s Wake line that did not go comes back in front of what was typed since', async () => {
    await sendAndTypeOn(at(line), 'look at the queue', 'and the logs')
    await expect(at(line)).toHaveValue('and the logs')
    await answer('wake', refused)
    await expect(at(line)).toHaveValue('look at the queue and the logs')
    await expect(at(said)).toHaveText(refused.message)
})

test('what failed is said until Talk is pressed again or the line is changed, also after looking at another bot', async () => {
    await at('[data-bot-talk]').click()
    await answer('talk', 'Its terminal did not start.')
    await expect(at(said)).toHaveText('Its terminal did not start.')
    await at('[data-bot-talk]').click()
    await expect(at(said)).toHaveCount(0)
    await answer('talk', null)
    await press('show keeper')
    await press('show scout')
    await expect(at(said)).toHaveCount(0)

    await at(line).fill('look at the queue')
    await at(line).press('Enter')
    await answer('wake', refused)
    await expect(at(said)).toHaveText(refused.message)
    await at(line).fill('')
    await expect(at(said)).toHaveCount(0)
})

test('a wake on its way stays so when an earlier Talk is answered', async () => {
    await at('[data-bot-talk]').click()
    await press('show keeper')
    await press('show scout')
    await at(line).fill('look at the queue')
    await at(line).press('Enter')
    await answer('talk', 'Its terminal did not start.')
    await expect(at(said)).toHaveText('Its terminal did not start.')
    await expect(at('[data-bot-wake-send]')).toHaveText('Waking…')
    await at(line).fill('again')
    await at(line).press('Enter')
    expect((await sent()).filter(([name]) => name === 'wake')).toHaveLength(1)
})

test('the sidebar’s line for one bot does not close another’s, and is there again when it did not go', async () => {
    const box = at('[data-sidebar-bot-wake-input]')
    await press('line for ops')
    await box.fill('look at the queue')
    await box.press('Enter')
    await press('line for mail')
    await box.fill('sort the inb')
    await answer('wakeRow', { ok: true, note: 'It was asleep.' })
    await expect(box).toHaveValue('sort the inb')
    await expect(box).toBeFocused()
    await expect(at('[data-sidebar-bot="ops"] [data-sidebar-bot-message]')).toHaveText('It was asleep.')

    await box.press('Enter')
    await press('line for ops')
    await answer('wakeRow', refused)
    await expect(box).toBeFocused()
    await expect(at('[data-sidebar-bot="mail"] [data-sidebar-bot-message]')).toHaveText(refused.message)
    await press('line for mail')
    await expect(box).toHaveValue('sort the inb')

    await sendAndTypeOn(box, 'sort the inbox', 'and the spam')
    await answer('wakeRow', { ok: true })
    await expect(box).toHaveValue('and the spam')
    await box.fill('')
    await box.fill('the last one')
    await box.press('Enter')
    await answer('wakeRow', { ok: true })
    await expect(box).toHaveCount(0)
})

const reply = 'inbox-reply-input'
async function openReply(): Promise<void> {
    await id('inbox-button').click()
    await press('Write reply')
}
const rejected = (reason: string, message: string): object => ({ status: 'rejected', reason, message })

test('an inbox reply, typed on while it goes: the next one alone; refused, both', async () => {
    await openReply()
    await sendAndTypeOn(id(reply), 'the blue one', 'and the red one')
    await answer('reply', { status: 'sent' })
    await expect(id(reply)).toHaveValue('and the red one')
    await id(reply).press('Enter')
    await id(reply).pressSequentially('not green')
    await answer('reply', rejected('awaiting_input', 'It asks a question first.'))
    await expect(id(reply)).toHaveValue('and the red one\nnot green')
})

test('the bell’s mark is there with a line to read, and only then', async () => {
    await openReply()
    await id(reply).fill('the blue one')
    await id(reply).press('Enter')
    await id(reply).fill('')
    await id('inbox-button').click()
    await answer('reply', rejected('awaiting_input', 'It asks a question first.'))
    await expect(id('inbox-reply-not-sent')).toHaveCount(1)
    await view.page.evaluate(() => (window as unknown as Probe).read())
    await id('inbox-button').click()
    await expect(id('inbox-reply-kept')).toHaveText('Reply not sent — It asks a question first.')
    await expect(id('inbox-reply-kept')).toHaveAttribute('title', 'the blue one')
    await id('inbox-reply-kept').click()
    await id(reply).fill('')
    await expect(id('inbox-reply-not-sent')).toHaveCount(0)
})

test('a reply that may have gone is not said to be sent, nor not sent', async () => {
    await openReply()
    await id(reply).fill('the blue one')
    await id(reply).press('Enter')
    await id('inbox-button').click()
    await answer('reply', rejected('not_submitted', 'It is in the terminal input line. Press Enter there, or clear it.'))
    await id('inbox-button').click()
    await expect(id('inbox-reply-kept')).toHaveText('Check whether your reply went — It is in the terminal input line. Press Enter there, or clear it.')
    await press('Write reply')
    await id(reply).press('Enter')
    await answer('reply', { status: 'sent', notice: 'No answer came from Mini: look there.' })
    await expect(id('inbox-reply-status')).toHaveText('No answer came from Mini: look there.')

    // the same after the tab was closed: said there, until it was read
    await id(reply).fill('the green one')
    await id(reply).press('Enter')
    await id('inbox-button').click()
    await answer('reply', { status: 'sent', notice: 'No answer came from Mini: look there.' })
    await expect(id('inbox-reply-not-sent')).toHaveCount(1)
    await id('inbox-button').click()
    await id('inbox-reply-kept').click()
    await expect(id('inbox-reply-status')).toHaveText('No answer came from Mini: look there.')
    await id('inbox-button').click()
    await expect(id('inbox-reply-not-sent')).toHaveCount(0)
})

test('a sidebar wake that ends leaves the keys with someone typing elsewhere, and says nothing of a line that went since', async () => {
    const box = at('[data-sidebar-bot-wake-input]')
    const rowSays = at('[data-sidebar-bot="scout"] [data-sidebar-bot-message]')
    await press('line for scout')
    await box.fill('look at the queue')
    await box.press('Enter')
    await id('checklist-item-answer-input').click()
    await answer('wakeRow', { ok: true })
    await expect(box).toHaveCount(0)
    await view.page.keyboard.type('blue')
    await expect(id('checklist-item-answer-input')).toHaveValue('blue')

    await press('line for scout')
    await box.fill('look at the queue')
    await box.press('Enter')
    await press('line for ops')
    await answer('wakeRow', refused)
    await expect(rowSays).toHaveText(refused.message)
    await at(line).press('Enter')
    await answer('wake', woke)
    await expect(rowSays).toHaveCount(0)
})

test('an answer to an item’s question stays while its list is closed, and what is typed on stays too', async () => {
    const box = id('checklist-item-answer-input')
    await box.fill('the blue one')
    await press('list')
    await press('list')
    await expect(box).toHaveValue('the blue one')
    await id('checklist-item-reply').click()
    await answer('answer', { ok: false, message: 'Mini does not answer.' })
    await expect(box).toHaveValue('the blue one')
    await sendAndTypeOn(box, 'the blue one', 'and the red one')
    await answer('answer', { ok: true })
    await expect(box).toHaveValue('and the red one')
    await box.press('Enter')
    await press('list')
    await answer('answer', { ok: false, message: 'Mini does not answer.' })
    await press('list')
    await expect(box).toHaveValue('and the red one')
    await expect(id('checklist-item-ask')).toContainText('Mini does not answer.')
})

test.describe('in a bot’s items list', () => {
    test.beforeEach(async () => {
        await view.page.evaluate(() => { location.hash = '#items' })
        await view.page.reload()
        await expect(at('[data-bot-items]')).toBeVisible()
    })
    const tell = <K extends keyof ItemsProbe>(what: K, ...given: Parameters<ItemsProbe[K]>): Promise<void> =>
        view.page.evaluate(([name, args]) => (window as unknown as Record<string, (...all: unknown[]) => void>)[name as string](...(args as unknown[])), [what, given] as [string, unknown[]])
    const boxUnder = (question: string): Locator => id('checklist-item-ask').filter({ hasText: `Question ${question}` }).getByTestId('checklist-item-answer-input')

    test('asked again while it is answered: still in sight, and the first Enter says the question changed', async () => {
        await expect(id('checklist-item-ask')).toHaveCount(3)
        await boxUnder('a1').fill('delete it')
        await tell('askAgain')
        await expect(boxUnder('b1')).toHaveValue('delete it')
        await tell('showItems', false)
        await tell('showItems', true)
        await expect(boxUnder('b1')).toHaveValue('delete it')
        await boxUnder('b1').press('Enter')
        await expect(view.page.getByText(/question changed/i)).toBeVisible()
        expect(await sent()).toEqual([])
        await boxUnder('b1').press('Enter')
        await expect.poll(async () => (await sent()).length).toBe(1)
        await answer('item', { ok: true })
        await expect(boxUnder('b1')).toHaveValue('')
    })

    test('asked again while an answer is on its way, which is refused: the words and why are there', async () => {
        await boxUnder('a1').fill('delete it')
        await boxUnder('a1').press('Enter')
        await tell('askAgain')
        await answer('item', { ok: false, message: 'It was asked again: read it, then answer.' })
        await expect(boxUnder('b1')).toHaveValue('delete it')
        await expect(view.page.getByText('It was asked again: read it, then answer.')).toBeVisible()
        await boxUnder('b1').press('Enter')
        expect(await sent()).toHaveLength(1)
        await expect(view.page.getByText(/question changed/i)).toBeVisible()
    })

    test('answered elsewhere meanwhile: the words are under the item until they are dropped', async () => {
        await boxUnder('a1').fill('delete it')
        await tell('answered')
        await expect(id('checklist-item-answer-kept')).toContainText('Your unsent answer: delete it')
        await id('checklist-item-answer-discard').click()
        await expect(id('checklist-item-answer-kept')).toHaveCount(0)
    })

    const lost = { ok: false, unknown: true, message: 'No answer came back from Mini.' }
    const maybe = (): Locator => id('checklist-item-answer-maybe')

    test('an answer that may have gone is not called unsent, nor put in the box of the next question', async () => {
        await boxUnder('a1').fill('ship it')
        await boxUnder('a1').press('Enter')
        await answer('item', lost)
        await expect(maybe()).toContainText('Check whether this answer went: ship it')
        await expect(boxUnder('a1')).toHaveValue('')
        await tell('answered')
        await expect(maybe()).toContainText('ship it')
        await expect(id('checklist-item-answer-kept')).toHaveCount(0)
        await tell('askAgain')
        await expect(boxUnder('b1')).toHaveValue('')
        await expect(maybe()).toContainText('ship it')
        await expect(id('checklist-item-answer-put-back')).toHaveCount(0)
        await id('checklist-item-answer-maybe-discard').click()
        await expect(maybe()).toHaveCount(0)
        expect(await sent()).toHaveLength(1)
    })

    test('it goes from the item once the item says that is its answer, and stays while it says another', async () => {
        await boxUnder('a1').fill('ship it,\nboth')
        await boxUnder('a1').press('Enter')
        await answer('item', lost)
        await tell('answered', 'ship')
        await expect(maybe()).toHaveCount(1)
        await tell('answered', 'ship it, both')
        await expect(maybe()).toHaveCount(0)
    })

    test('it can be put back in the box of the question it was for, not over words typed since', async () => {
        await boxUnder('a1').fill('ship it')
        await boxUnder('a1').press('Enter')
        await boxUnder('a1').fill('and tag it')
        await answer('item', lost)
        await expect(boxUnder('a1')).toHaveValue('and tag it')
        await expect(id('checklist-item-answer-put-back')).toHaveCount(0)
        await boxUnder('a1').fill('')
        await id('checklist-item-answer-put-back').click()
        await expect(maybe()).toHaveCount(0)
        await boxUnder('a1').press('Enter')
        expect((await sent()).map(([, , words]) => words)).toEqual(['ship it', 'ship it'])
    })

    const lose = async (words: string): Promise<void> => {
        await boxUnder('a1').fill(words)
        await boxUnder('a1').press('Enter')
        await answer('item', lost)
    }

    test('one after another that may have gone: each on its own line, the same words once, each put back by itself', async () => {
        await lose('ship it, but not before the tag is there')
        await id('checklist-item-ask').filter({ hasText: 'Question a1' }).getByTestId('checklist-item-reply').click()
        await answer('item', lost)
        await lose('ship it, but not before the tag is there')
        await expect(maybe()).toHaveCount(2)
        await maybe().filter({ hasText: 'tag is there' }).getByTestId('checklist-item-answer-put-back').click()
        await expect(boxUnder('a1')).toHaveValue('ship it, but not before the tag is there')
        await expect(maybe()).toHaveText([/went: Yes/])
        await tell('answered', 'Yes')
        await expect(maybe()).toHaveCount(0)
        await expect(id('checklist-item-answer-kept')).toContainText('tag is there')
    })

    test('one that may have gone stays when another answer goes, until it is dropped', async () => {
        await lose('ship it, but not before the tag is there')
        await id('checklist-item-ask').filter({ hasText: 'Question a1' }).getByTestId('checklist-item-reply').click()
        await answer('item', { ok: true })
        await tell('answered', 'Yes')
        await expect(maybe()).toContainText('tag is there')
        await id('checklist-item-answer-maybe-discard').click()
        await expect(maybe()).toHaveCount(0)
    })

    test('put back in the box, then seen to have gone: it is not called unsent', async () => {
        await lose('ship it')
        await id('checklist-item-answer-put-back').click()
        await tell('answered', 'ship it')
        await expect(boxUnder('b1')).toHaveCount(0)
        await expect(boxUnder('a1')).toHaveCount(0)
        await expect(id('checklist-item-answer-kept')).toHaveCount(0)
        await tell('askAgain')
        await expect(boxUnder('b1')).toHaveValue('')
    })

    test('a quick reply that may have gone is told the same way, and the words in the box stay', async () => {
        await boxUnder('a1').fill('only if it is dry')
        await id('checklist-item-ask').filter({ hasText: 'Question a1' }).getByTestId('checklist-item-reply').click()
        await answer('item', lost)
        await expect(maybe()).toContainText('Check whether this answer went: Yes')
        await expect(boxUnder('a1')).toHaveValue('only if it is dry')
    })

    test('a quick reply leaves words begun for the question before', async () => {
        await boxUnder('a1').fill('only if it is dry')
        await tell('askAgain')
        await id('checklist-item-ask').filter({ hasText: 'Question b1' }).getByTestId('checklist-item-reply').click()
        await answer('item', { ok: true })
        await expect(boxUnder('b1')).toHaveValue('only if it is dry')
    })

    test('a question kept in sight by its words stays when they are taken out to be written anew', async () => {
        await boxUnder('a1').fill('delete it')
        await tell('askAgain')
        await boxUnder('b1').fill('')
        await expect(boxUnder('b1')).toBeFocused()
    })

    test('another Mac’s item of the same ids has its own', async () => {
        await boxUnder('a1').fill('for this Mac')
        await tell('onMac', 'mini')
        await expect(boxUnder('a1')).toHaveValue('')
        await boxUnder('a1').fill('for Mini')
        await tell('onMac', null)
        await expect(boxUnder('a1')).toHaveValue('for this Mac')
    })
})
