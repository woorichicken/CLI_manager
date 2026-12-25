import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1525 — a question of a bot on another Mac was asked again while it was being answered here. That Mac refuses the
 * answer, and the list shows the new question at once, not the old one until the next regular read (20 s). What was
 * typed and why it was refused stay. A question answered elsewhere keeps its box, with the reason, until that read; so does
 * one whose answer did not reach that Mac: a new question would come up with only «could not reach» said. When nobody
 * knows whether it did, the list is read at once.
 * One press on a quick reply answers one question: a double-click or a key held down does not answer the new one too.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { SidebarBots } from '@r/components/Sidebar/SidebarBots'

const asks = (n, id, text, at) => ({ checklistId: 'c1', checklistTitle: 'Release', itemId: 'i' + n, n, text: 'Item ' + n, state: 'needs_you', wait: null, ask: { id, text, replies: ['Yes'], at }, answer: null, closedAt: null })
const mac = { items: [asks(1, 'q1', 'Delete the old build?', 1)], problem: null, sent: [], fails: null }
Object.assign(window, {
    mac,
    asks,
    api: new Proxy({
        getChecklists: async () => [],
        listRemoteBots: async () => [],
        listRemoteBotItems: async () => structuredClone({ items: mac.items, problem: mac.problem, readAt: 1 }),
        answerRemoteBotItem: async (host, bot, checklist, itemId, text, askId) => {
            if (mac.fails) return { ok: false, ...mac.fails }
            const item = mac.items.find((entry) => entry.itemId === itemId)
            if (item.state !== 'needs_you') return { ok: false, refused: true, message: 'Mini: This item is not waiting for an answer.' }
            if (item.ask.id !== askId) return { ok: false, refused: true, message: 'Mini: The question changed since you read it.' }
            mac.sent.push([askId, text])
            item.state = 'working'
            return { ok: true }
        }
    }, { get: (api, name) => api[name] ?? (String(name).startsWith('on') ? () => () => {} : async () => null) })
})
const bot = { name: 'event', sessionId: null, needsYou: 1, openItems: 0 }
const hosts = [{ hostId: 'h1', hostName: 'Mini', host: 'mini', bots: [bot], problem: null }]
const none = () => {}
createRoot(document.getElementById('root')).render(
    <SidebarBots bots={[]} root="/bots" remoteHosts={hosts} workspaces={[]} allWorkspaces={[]} hiddenBots={[]} onHideBots={async () => null}
        openRequest={null} onOpenRequestDone={none} showWorktrees onReload={none} onSelect={none} onRemoveSession={none} onScreenSessionIds={[]} fontSize={13} />
)
`

interface Item { state: string; ask: { id: string; text: string; at: number } }
interface Mac { items: Item[]; problem: string | null; sent: Array<[string, string]>; fails: { message: string; refused?: true; unknown?: true } | null }
type Probe = { mac: Mac; asks: (n: number, id: string, text: string, at: number) => Item }

/** Long enough for a read right after the refusal: the other Mac of this page answers at once. */
const READ_AGAIN_MS = 300
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => { await view.page.reload() })
test.afterAll(async () => view.close())

const openQuestions = async (): Promise<void> => {
    await view.page.locator('[data-sidebar-bot-items-button="needs-you"]').click()
    await expect(view.page.getByText('Delete the old build?')).toBeVisible()
}
const askAgain = (): Promise<void> => view.page.evaluate(() => {
    const { mac } = window as unknown as Probe
    mac.items[0].ask = { ...mac.items[0].ask, id: 'q1b', text: 'Release to everyone?', at: 9 }
})
const threeMore = (): Promise<void> => view.page.evaluate(() => {
    const { mac, asks } = window as unknown as Probe
    for (const n of [2, 3, 4]) mac.items.push(asks(n, `q${n}`, `Question ${n}?`, n))
})
/** Words for the first question; asked again it is the last of five, and its box stays past the first three. */
const writeToTheLast = async (): Promise<void> => {
    await threeMore()
    await view.page.evaluate(() => { const { mac, asks } = window as unknown as Probe; mac.items.push(asks(5, 'q5', 'Question 5?', 5)) })
    await openQuestions()
    await box().fill('after lunch')
    await askAgain()
    await view.page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(view.page.getByText('Release to everyone?')).toBeVisible()
    await expect(view.page.getByTestId('checklist-item-ask')).toHaveCount(4)
}
const box = () => view.page.getByTestId('checklist-item-answer-input').first()
const answer = async (words: string): Promise<void> => {
    await box().fill(words)
    await box().press('Enter')
}
const sent = (): Promise<Array<[string, string]>> => view.page.evaluate(() => (window as unknown as Probe).mac.sent)

test('T1525 the new question is shown at once, with the words typed and the reason kept, and can be answered', async () => {
    await openQuestions()
    await askAgain()
    await answer('yes, go on')
    await expect(view.page.getByText('Release to everyone?')).toBeVisible()
    await expect(view.page.getByText('Delete the old build?')).toHaveCount(0)
    await expect(box()).toHaveValue('yes, go on')
    await expect(view.page.getByText(/question changed/i)).toBeVisible()
    expect(await sent()).toEqual([])

    await box().fill('')
    await answer('not yet')
    await expect.poll(sent).toEqual([['q1b', 'not yet']])
})

test('T1525 a quick reply to the question before shows the new one too', async () => {
    await openQuestions()
    await askAgain()
    await view.page.getByTestId('checklist-item-reply').click()
    await expect(view.page.getByText('Release to everyone?')).toBeVisible()
    await expect(view.page.getByText(/question changed/i)).toBeVisible()
    expect(await sent()).toEqual([])
})

/** The first press goes to the question before; `rest` is what is left of that press once the new question is there. */
const longPresses: Array<[string, () => Promise<void>, () => Promise<void>]> = [
    ['double-click', async () => {
        const at = (await view.page.getByTestId('checklist-item-reply').boundingBox())!
        await view.page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
        await view.page.mouse.down({ clickCount: 1 })
        await view.page.mouse.up({ clickCount: 1 })
    }, async () => {
        await view.page.mouse.down({ clickCount: 2 })
        await view.page.mouse.up({ clickCount: 2 })
    }],
    ['Enter held down', async () => {
        await view.page.getByTestId('checklist-item-reply').focus()
        await view.page.keyboard.down('Enter')
    }, async () => {
        for (let i = 0; i < 3; i++) await view.page.keyboard.down('Enter')
        await view.page.keyboard.up('Enter')
    }]
]
for (const [how, first, rest] of longPresses) {
    test(`T1525 a quick reply, ${how}: the new question that came up under it is not answered with it`, async () => {
        await openQuestions()
        await askAgain()
        await first()
        await expect(view.page.getByText('Release to everyone?')).toBeVisible()
        await rest()
        await view.page.waitForTimeout(READ_AGAIN_MS)
        expect(await sent()).toEqual([])
        await expect(view.page.getByText(/question changed/i)).toBeVisible()
        // read by now, it is answered by the next press
        await view.page.getByTestId('checklist-item-reply').click()
        await expect.poll(sent).toEqual([['q1b', 'Yes']])
    })
}

test('T1525 a question answered elsewhere keeps its box and the reason until the next regular read', async () => {
    await openQuestions()
    await view.page.evaluate(() => { (window as unknown as Probe).mac.items[0].state = 'working' })
    await answer('yes')
    await view.page.waitForTimeout(READ_AGAIN_MS)
    await expect(view.page.getByText(/not waiting for an answer/)).toBeVisible()
    await expect(box()).toHaveValue('yes')

    await view.page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(box()).toHaveCount(0)
})

test('T1525 when that Mac cannot be read, the last question, the words and the reason stay', async () => {
    await openQuestions()
    await view.page.evaluate(() => { Object.assign((window as unknown as Probe).mac, { fails: { refused: true, message: 'Mini: The question changed since you read it.' }, problem: 'Mini did not answer the read.' }) })
    await answer('yes')
    await expect(view.page.getByText(/question changed/i)).toBeVisible()
    await expect(view.page.getByText('Delete the old build?')).toBeVisible()
    await expect(box()).toHaveValue('yes')
})

test('T1525 a question that moved behind «Show all» keeps its box and the reason', async () => {
    await threeMore()
    await openQuestions()
    await askAgain()
    await view.page.getByTestId('checklist-item-reply').first().click()
    await view.page.waitForTimeout(READ_AGAIN_MS)
    await expect(view.page.getByText(/question changed/i)).toBeVisible()
    await expect(view.page.getByText('Delete the old build?')).toBeVisible()
})

test('T1525 with all questions shown the new one is shown where it now stands, with the words', async () => {
    await threeMore()
    await openQuestions()
    await view.page.locator('[data-bot-items-all-questions]').click()
    await askAgain()
    await answer('yes')
    await expect(view.page.getByText('Release to everyone?')).toBeVisible()
    await expect(view.page.getByTestId('checklist-item-answer-input').last()).toHaveValue('yes')
    await expect(view.page.getByText(/question changed/i)).toBeVisible()
})

test('T1525 a box kept past the first three for its words does not count as all shown: a refused quick reply keeps its box', async () => {
    await writeToTheLast()
    await view.page.evaluate(() => {
        const { mac } = window as unknown as Probe
        mac.items[1].ask = { ...mac.items[1].ask, id: 'q2b', text: 'Something new?', at: 20 }
    })
    await view.page.getByTestId('checklist-item-reply').first().click()
    await view.page.waitForTimeout(READ_AGAIN_MS)
    await expect(view.page.getByText(/question changed/i)).toBeVisible()
    await expect(view.page.getByText('Question 2?')).toBeVisible()
    await expect(view.page.getByTestId('checklist-item-answer-input').last()).toHaveValue('after lunch')
})

test('T1525 a box kept past the first three for its words gets its new question at once', async () => {
    await writeToTheLast()
    await view.page.evaluate(() => {
        const { mac } = window as unknown as Probe
        mac.items[0].ask = { ...mac.items[0].ask, id: 'q1c', text: 'Release tomorrow?', at: 30 }
    })
    const last = view.page.getByTestId('checklist-item-answer-input').last()
    await last.fill('')
    await last.fill('yes')
    await last.press('Enter')
    await expect(view.page.getByText('Release tomorrow?')).toBeVisible()
    await expect(view.page.getByText(/question changed/i)).toBeVisible()
    await expect(last).toHaveValue('yes')
    expect(await sent()).toEqual([])
})

test('T1525 an answer that did not reach that Mac: the question stays, and the same reply again does not answer the new one', async () => {
    await openQuestions()
    await askAgain()
    await view.page.evaluate(() => { (window as unknown as Probe).mac.fails = { message: 'Could not reach Mini: ssh: connect timed out' } })
    await view.page.getByTestId('checklist-item-reply').click()
    await view.page.waitForTimeout(READ_AGAIN_MS)
    await expect(view.page.getByText(/Could not reach Mini/)).toBeVisible()
    await expect(view.page.getByText('Delete the old build?')).toBeVisible()

    await view.page.evaluate(() => { (window as unknown as Probe).mac.fails = null })
    await view.page.getByTestId('checklist-item-reply').click()
    await expect(view.page.getByText('Release to everyone?')).toBeVisible()
    await expect(view.page.getByText(/question changed/i)).toBeVisible()
    expect(await sent()).toEqual([])
})

test('T1525 an answer that may have reached that Mac: the list is read at once', async () => {
    await openQuestions()
    await askAgain()
    await view.page.evaluate(() => { (window as unknown as Probe).mac.fails = { unknown: true, message: 'No answer came back from Mini.' } })
    await view.page.getByTestId('checklist-item-reply').click()
    await expect(view.page.getByText('Release to everyone?')).toBeVisible()
    await expect(view.page.getByText('Delete the old build?')).toHaveCount(0)
})
