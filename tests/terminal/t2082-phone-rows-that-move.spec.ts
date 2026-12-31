import { test, expect, type CDPSession, type Locator } from '@playwright/test'
import fs from 'fs'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2082 — a bot that falls asleep or wakes takes its row out of the phone's lists or puts it in, and the rows under it move.
 * A finger that is on one of them, or lands just after, opens nothing that slid under it. What this phone woke is
 * remembered by the page: waking, not woken and just woken look the same in List and in Work.
 * T2082_TABLE=<file> writes what every press opened, also for another checkout (CLIMANAGER_TEST_APP_ROOT).
 */

const ENTRY = `
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@r/phone/phone-theme.css'
import '@r/phone/phone.css'
import '@r/phone/phone-work.css'
import { SessionList } from '@r/phone/SessionList'
import { PhoneWorkPanel } from '@r/phone/PhoneWorkPanel'
import * as botPress from '@r/phone/usePhoneBotPress'

window.opened = []
window.wakes = []
const WAKE_LIMIT_MS = 60000
const setTimer = window.setTimeout.bind(window)
window.setTimeout = (run, ms, ...rest) => {
    if (ms !== WAKE_LIMIT_MS) return setTimer(run, ms, ...rest)
    window.runOutOfTime = run
    return 0
}
window.fetch = url => String(url).endsWith('/answer')
    ? (window.opened.push('answered ' + String(url).split('/').at(-2)), Promise.resolve(new Response('{"status":"answered"}', { status: 200 })))
    : String(url).includes('/conversation')
    ? Promise.resolve(new Response(JSON.stringify({ prompt: { kind: 'question', question: 'Which one?', context: [], answerable: true, dialog: 'd', signature: 's', options: [{ index: 0, number: 1, label: 'Red' }, { index: 1, number: 2, label: 'Blue' }] } }), { status: 200 }))
    : String(url).endsWith('/open')
    ? new Promise(resolve => window.wakes.push({ bot: String(url).split('/').at(-2), answer: (status, body) => resolve(new Response(JSON.stringify(body), { status })) }))
    : Promise.resolve(new Response(JSON.stringify({ questions: [], upNext: [], sent: [] }), { status: 200 }))
const nothing = () => {}
const open = id => window.opened.push(id)
document.body.style.margin = 0
document.documentElement.dataset.phoneTheme = 'light'
function Page() {
    const [{ data, where, round }, set] = useState({ data: null, where: 'none', round: 0 })
    // as PhoneApp does with every list it reads
    useEffect(() => botPress.botsWereListed?.(data?.bots), [data])
    window.show = next => set(before => ({ ...before, ...next }))
    const list = <SessionList key={round} data={data} activeId={null} canRename macName="Studio" onLead={s => open(s.id)} onOpen={s => open(s.id)} onOpenBotSession={open} />
    const work = <PhoneWorkPanel key={round} data={data} role="drive" onClose={nothing} onOpen={s => open(s.id)} onOpenBotSession={open} onChanged={nothing} />
    return <main style={{ height: '100vh', width: 390, display: 'flex', flexDirection: 'column' }}>{where === 'list' ? list : where === 'work' ? work : null}</main>
}
createRoot(document.getElementById('root')).render(<Page />)
`

type Shown = Window & { opened: string[]; wakes: Array<{ bot: string; answer(status: number, body: object): void }>; runOutOfTime(): void; show(next: object): void }
type Where = 'list' | 'work'

/** the browser counts a tap that follows sooner as the second of a double tap */
const NO_DOUBLE_TAP_MS = 350
const ROOM_FOR_ALL_PX = 1200
const UP_FOR_A_WHILE_MS = 200

let view: ComponentPage
let cdp: CDPSession
let round = 0
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
    cdp = await view.page.context().newCDPSession(view.page)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: ROOM_FOR_ALL_PX, deviceScaleFactor: 1, mobile: true })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
})
test.beforeEach(async () => {
    await view.page.evaluate(() => {
        localStorage.clear()
        localStorage.setItem('phone-work-view', 'list')
        localStorage.setItem('phone-work-scope', 'all')
    })
    await view.page.reload()
})
test.afterAll(async () => view.close())

const session = (id: string, more: object = {}): object => ({ id, name: id, workspaceId: 'w', workspaceName: 'Grove', state: 'idle', agent: 'claude', ...more })
/** `first`, above the rest by its name, is awake or asleep: its row is there or not */
const data = (isFirstAwake: boolean): object => ({
    worksHere: true, sessionFolders: [],
    sessions: [...(isFirstAwake ? [session('alder-1', { bot: { name: 'alder' } })] : []), ...['birch', 'cedar', 'elm'].map((name) => session(`${name}-1`, { bot: { name } })), ...['one', 'two', 'three', 'four'].map((id) => session(id))],
    bots: [{ name: 'alder', sessionId: isFirstAwake ? 'alder-1' : null, needsYou: 0, todo: 0 }, ...['birch', 'cedar', 'elm'].map((name) => ({ name, sessionId: `${name}-1`, state: 'idle', needsYou: 1, todo: 2 }))],
    remoteBots: ['hazel', 'maple'].map((name) => ({ name, hostId: 'attic', hostName: 'Attic', sessionId: name === 'hazel' ? 'three' : 'four', state: 'idle', needsYou: 0, todo: 0 })),
    otherMacs: [{ id: 'attic', name: 'Attic', note: 'Does not answer.', unreachable: true, url: null, sessions: ['five', 'six'].map((id) => ({ id, name: id, state: 'idle', line: '' })), list: ['five', 'six'].map((id) => ({ id, depth: 0 })), tree: [] }],
    work: { turns: [], finished: [], checking: 0, otherBots: [] }
})
const show = (next: object): Promise<void> => view.page.evaluate((n) => (window as unknown as Shown).show(n), next)
const frames = (): Promise<unknown> => view.page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
const draw = async (where: Where, shown: object): Promise<void> => {
    // the finger may have landed on a heading, which folds
    await view.page.evaluate(() => localStorage.removeItem('phone-session-folders-collapsed'))
    await show({ where, data: shown, round: ++round })
    await frames()
    await view.page.evaluate(() => { (window as unknown as Shown).opened.length = 0 })
}
const bot = (name: string): Locator => view.page.locator(`[data-testid="phone-bot-row"][data-bot="${name}"]:not([data-host-id])`)
const touch = async (type: 'touchStart' | 'touchEnd', at?: { x: number; y: number }): Promise<void> => {
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] })
}
const middle = async (target: Locator): Promise<{ x: number; y: number }> => {
    const box = (await target.boundingBox())!
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** What stands open after a press: a session, a bot's sheet, a row's menu, what another Mac's row says. */
const opened = (): Promise<string> => view.page.evaluate(() => [
    ...(window as unknown as Shown).opened,
    ...Array.from(document.querySelectorAll<HTMLElement>('[data-testid="phone-bot-questions"]')).map((sheet) => `sheet ${sheet.querySelector('h2, [class*="title"]')?.textContent}`),
    ...Array.from(document.querySelectorAll<HTMLElement>('[data-testid="phone-row-menu"]')).map((menu) => `menu ${menu.dataset.sessionId}`),
    ...Array.from(document.querySelectorAll<HTMLElement>('[data-testid="phone-other-said"]')).map((said) => `said ${said.closest<HTMLElement>('[data-session-id]')!.dataset.sessionId}`)
].join(', '))

const TARGETS: Array<{ name: string; where: Where; at: () => Locator; opens: string }> = [
    { name: 'bot row', where: 'list', at: () => bot('cedar'), opens: 'cedar-1' },
    { name: 'question count', where: 'list', at: () => bot('cedar').locator('..').getByTestId('phone-bot-needs'), opens: 'sheet cedar' },
    { name: 'to-do count', where: 'list', at: () => bot('cedar').locator('..').getByTestId('phone-bot-todo'), opens: 'sheet cedar' },
    { name: 'bot of another Mac', where: 'list', at: () => view.page.locator('[data-bot="hazel"]'), opens: 'three' },
    { name: 'session row', where: 'list', at: () => view.page.locator('[data-testid="phone-session-row"][data-session-id="two"]'), opens: 'two' },
    { name: '⋯', where: 'list', at: () => view.page.locator('[data-testid="phone-row-more"][data-session-id="two"]'), opens: 'menu two' },
    { name: 'session of another Mac', where: 'list', at: () => view.page.locator('[data-testid="phone-other-row"][data-session-id="five"]'), opens: 'said five' },
    { name: 'bot row', where: 'work', at: () => bot('cedar'), opens: 'cedar-1' },
    { name: 'question count', where: 'work', at: () => bot('cedar').locator('..').getByTestId('phone-bot-needs'), opens: 'sheet cedar' },
    { name: 'session row', where: 'work', at: () => view.page.locator('[data-testid="phone-board-row"][data-session-id="two"]'), opens: 'two' }
]

for (const { name, where, at, opens } of TARGETS) for (const change of ['sleeps', 'wakes']) test(`T2082 ${where}: ${name} pressed as a bot above ${change}`, async () => {
    const [before, after] = [data(change === 'sleeps'), data(change === 'wakes')]
    const found: Record<string, string> = {}
    const attempt = async (when: string, press: (point: { x: number; y: number }) => Promise<void>): Promise<void> => {
        await draw(where, before)
        await view.page.waitForTimeout(UP_FOR_A_WHILE_MS)
        await press(await middle(at()))
        await view.page.waitForTimeout(60)
        found[when] = await opened()
        await view.page.waitForTimeout(NO_DOUBLE_TAP_MS)
    }
    await attempt('still', async (point) => {
        await touch('touchStart', point)
        await touch('touchEnd')
    })
    await attempt('under the finger', async (point) => {
        await touch('touchStart', point)
        await show({ data: after })
        await frames()
        await touch('touchEnd')
    })
    await attempt('0.1 s before', async (point) => {
        await show({ data: after })
        await view.page.waitForTimeout(100)
        await touch('touchStart', point)
        await touch('touchEnd')
    })
    for (const ms of [200, 300]) await attempt(`${ms / 1000} s before`, async () => {
        await show({ data: after })
        await view.page.waitForTimeout(ms)
        await touch('touchStart', await middle(at()))
        await touch('touchEnd')
    })
    await attempt('just after', async (point) => {
        await touch('touchStart', point)
        await touch('touchEnd')
        await show({ data: after })
    })
    if (process.env.T2082_TABLE) fs.appendFileSync(process.env.T2082_TABLE, `${where} | ${name} | ${change} | ${Object.values(found).map((what) => what || '-').join(' | ')} | (${opens})\n`)
    expect(found).toEqual({ still: opens, 'under the finger': '', '0.1 s before': '', '0.2 s before': opens, '0.3 s before': opens, 'just after': opens })
})

test('T2082 an answer in List goes as soon as it is drawn, and not when its row slid just before', async () => {
    const asking = (isFirstAwake: boolean): object => {
        const { sessions, ...rest } = data(isFirstAwake) as { sessions: Array<{ id: string }> }
        return { ...rest, sessions: sessions.map((s) => s.id === 'two' ? { ...s, state: 'waiting', question: 'Which one?' } : s) }
    }
    const blue = view.page.getByTestId('phone-row-answer').nth(1)
    const press = async (point: { x: number; y: number }): Promise<string> => {
        await touch('touchStart', point)
        await touch('touchEnd')
        await frames()
        return opened()
    }
    await draw('list', asking(true))
    await blue.waitFor()
    expect(await press(await middle(blue))).toBe('answered two')
    await view.page.waitForTimeout(NO_DOUBLE_TAP_MS)

    await view.page.reload()
    await draw('list', asking(true))
    await blue.waitFor()
    await view.page.waitForTimeout(UP_FOR_A_WHILE_MS)
    await show({ data: asking(false) })
    await frames()
    const slid = await middle(blue)
    expect(await press(slid), 'slid just before').toBe('')
    await view.page.waitForTimeout(NO_DOUBLE_TAP_MS)
    expect(await press(slid), 'stood still since').toBe('answered two')
})

const asleepBots = (mapleSession: string | null): object => ({
    worksHere: true, sessionFolders: [], sessions: mapleSession ? [session(mapleSession, { bot: { name: 'maple' } })] : [], work: { turns: [], finished: [], checking: 0, otherBots: [] },
    bots: [{ name: 'maple', sessionId: mapleSession, needsYou: 0, todo: 0 }, { name: 'willow', sessionId: null, needsYou: 0, todo: 0 }]
})
const names = (): Promise<Array<string | null>> => view.page.getByTestId('phone-bot-row').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-bot')))
/** the bots the Mac was asked to open and has not answered for */
const waking = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as Shown).wakes.map(({ bot }) => bot))
const answer = async (status: number, body: object, name = 'maple'): Promise<void> => {
    await view.page.evaluate(([s, b, n]) => {
        const { wakes } = window as unknown as Shown
        wakes.splice(wakes.findIndex(({ bot }) => bot === n), 1)[0].answer(s, b)
    }, [status, body, name] as const)
    await view.page.waitForTimeout(50)
}
const tapBot = async (name: string): Promise<void> => {
    await view.page.waitForTimeout(UP_FOR_A_WHILE_MS)
    await bot(name).click()
}
/** With the switch off a sleeping bot is woken from Work's find; then the find is closed. */
async function wakeFromFind(): Promise<void> {
    await draw('work', asleepBots(null))
    expect(await names()).toEqual([])
    await view.page.getByTestId('phone-work-find').click()
    await view.page.getByTestId('phone-work-find-input').fill('map')
    await view.page.waitForTimeout(UP_FOR_A_WHILE_MS)
    await bot('maple').click()
    await expect(bot('maple')).toBeDisabled()
    await view.page.getByTestId('phone-work-find').click()
    await expect(view.page.getByTestId('phone-work-find-input')).toHaveCount(0)
}
const inBothLists = async (check: () => Promise<void>): Promise<void> => {
    for (const where of ['work', 'list', 'none', 'work', 'list'] as const) {
        await show({ where, round: ++round })
        if (where !== 'none') await check()
    }
}

test('T2082 a bot being woken is listed as waking in List and in Work, also when they were closed meanwhile', async () => {
    await wakeFromFind()
    await inBothLists(async () => {
        expect(await names()).toEqual(['maple'])
        await expect(bot('maple').getByTestId('phone-bot-sub')).toContainText('Waking…')
    })
})

test('T2082 a bot that could not be woken says so in both lists until the next press', async () => {
    await wakeFromFind()
    await show({ where: 'none' })
    await answer(409, { error: 'busy', message: 'The Mac is busy.' })
    await inBothLists(async () => {
        expect(await names()).toEqual(['maple'])
        await expect(view.page.getByTestId('phone-bot-problem')).toHaveText('The Mac is busy.')
    })
    await bot('maple').click()
    await expect(view.page.getByTestId('phone-bot-problem')).toHaveCount(0)
    await expect(bot('maple')).toBeDisabled()
})

test('T2082 a bot just woken stays until a list has its session, is woken again when pressed before that, and goes when it sleeps', async () => {
    await wakeFromFind()
    await answer(200, { sessionId: 'maple-1', status: 'opened' })
    await inBothLists(async () => {
        await show({ data: asleepBots(null) })
        expect(await names()).toEqual(['maple'])
        await expect(bot('maple')).toHaveAttribute('data-asleep', 'true')
    })
    // it may have ended on the Mac since: only the Mac knows its session
    await view.page.evaluate(() => { (window as unknown as Shown).opened.length = 0 })
    await tapBot('maple')
    expect(await waking()).toEqual(['maple'])
    await answer(200, { sessionId: 'maple-2', status: 'opened' })
    expect(await opened()).toBe('maple-2')

    await show({ data: asleepBots('maple-2') })
    await frames()
    expect(await names()).toEqual(['maple'])
    await show({ data: asleepBots(null) })
    await expect.poll(names).toEqual([])
})

/** Two bots asleep and one awake, all listed. */
const threeBots = (mapleSession: string | null = null): object => ({
    ...asleepBots(mapleSession),
    sessions: [session('oak-1', { bot: { name: 'oak' } }), ...(mapleSession ? [session(mapleSession, { bot: { name: 'maple' } })] : [])],
    bots: [{ name: 'maple', sessionId: mapleSession }, { name: 'oak', sessionId: 'oak-1', state: 'idle' }, { name: 'willow', sessionId: null }].map((b) => ({ needsYou: 1, todo: 0, ...b }))
})
const ELSEWHERE: Array<[string, () => Promise<void>]> = [
    ['in the same list', async () => {}],
    ['in List, closed and opened again', async () => { await show({ where: 'none' }); await show({ where: 'list', round: ++round }) }],
    ['in Work', () => show({ where: 'work', round: ++round })]
]
for (const [place, go] of ELSEWHERE) {
    test(`T2082 while a bot is being woken an awake one opens, and stays: ${place}`, async () => {
        await draw('list', threeBots())
        await tapBot('maple')
        await go()
        await tapBot('oak')
        expect(await opened()).toBe('oak-1')
        await answer(200, { sessionId: 'maple-1', status: 'opened' }, 'maple')
        expect(await opened()).toBe('oak-1')
    })
    for (const order of [['maple', 'willow'], ['willow', 'maple']]) test(`T2082 two bots woken at once, ${order[0]} answered first: the one pressed last opens: ${place}`, async () => {
        await draw('list', threeBots())
        await tapBot('maple')
        await go()
        await tapBot('willow')
        expect(await waking()).toEqual(['maple', 'willow'])
        for (const name of ['maple', 'willow']) await expect(bot(name).getByTestId('phone-bot-sub')).toContainText('Waking…')
        for (const name of order) await answer(200, { sessionId: `${name}-1`, status: 'opened' }, name)
        expect(await opened()).toBe('willow-1')
        for (const name of ['maple', 'willow']) await expect(bot(name)).toBeEnabled()
    })
}

test('T2082 a bot the list says is awake opens at once, though the answer to its wake is still out', async () => {
    await draw('list', threeBots())
    await tapBot('maple')
    await show({ data: threeBots('maple-1') })
    await tapBot('maple')
    expect(await opened()).toBe('maple-1')
    expect(await waking()).toEqual(['maple'])
    // the person has seen it, and may have gone back since
    await answer(200, { sessionId: 'maple-1', status: 'opened' })
    expect(await opened(), 'the late answer does not take the screen').toBe('maple-1')
})

for (const order of [['maple', 'willow'], ['willow', 'maple']]) test(`T2082 two bots that could not be woken, ${order[0]} answered first: both say so until the next press`, async () => {
    await draw('work', asleepBots(null))
    await view.page.getByTestId('phone-work-find').click()
    await view.page.getByTestId('phone-work-find-input').fill('l')
    for (const name of ['maple', 'willow']) await tapBot(name)
    await view.page.getByTestId('phone-work-find').click()
    for (const name of order) await answer(409, { error: 'busy', message: `${name} is busy.` }, name)
    await inBothLists(async () => {
        expect(await names()).toEqual(['maple', 'willow'])
        await expect(view.page.getByTestId('phone-bot-problem')).toHaveText(['maple is busy.', 'willow is busy.'])
    })
    // the list says one is awake: only what was said of that one goes
    await show({ data: asleepBots('maple-1') })
    await expect(view.page.getByTestId('phone-bot-problem')).toHaveText(['willow is busy.'])
    await tapBot('maple')
    await expect(view.page.getByTestId('phone-bot-problem')).toHaveCount(0)
})

test('T2082 a bot the Mac did not wake in time says so, can be pressed again, and opens when a late answer comes', async () => {
    await wakeFromFind()
    await view.page.evaluate(() => (window as unknown as Shown).runOutOfTime())
    await expect(view.page.getByTestId('phone-bot-problem')).toHaveText("Couldn't wake it — the Mac did not answer.")
    expect(await names()).toEqual(['maple'])
    await tapBot('maple')
    await expect(bot('maple')).toBeDisabled()
    expect(await waking()).toEqual(['maple', 'maple'])
    await view.page.evaluate(() => (window as unknown as Shown).wakes.shift()!.answer(409, { error: 'late', message: 'Too late.' }))
    await frames()
    await expect(bot('maple'), 'the first press is over, the second is not').toBeDisabled()
    await expect(view.page.getByTestId('phone-bot-problem')).toHaveCount(0)

    await view.page.evaluate(() => (window as unknown as Shown).runOutOfTime())
    await expect(view.page.getByTestId('phone-bot-problem')).toHaveCount(1)
    await answer(200, { sessionId: 'maple-1', status: 'opened' })
    expect(await opened()).toBe('maple-1')
    await expect(view.page.getByTestId('phone-bot-problem')).toHaveCount(0)
})

test('T2082 a press soon after the person moved the rows opens its row, and a second tap on ⋯ closes its menu', async () => {
    const two = view.page.locator('[data-testid="phone-session-row"][data-session-id="two"]')
    const tap = async (target: Locator): Promise<void> => {
        const point = await middle(target)
        await touch('touchStart', point)
        await touch('touchEnd')
        await frames()
    }
    await draw('list', data(true))
    for (const move of [
        () => view.page.getByTestId('phone-bots-toggle').click(),
        () => view.page.getByTestId('phone-bots-toggle').click(),
        async () => {
            await view.page.getByTestId('phone-list-search-toggle').click()
            await view.page.getByTestId('phone-list-search').fill('two')
        }
    ]) {
        await move()
        await view.page.waitForTimeout(UP_FOR_A_WHILE_MS)
        await tap(two)
        expect(await opened()).toBe('two')
        await view.page.evaluate(() => { (window as unknown as Shown).opened.length = 0 })
    }
    await draw('list', data(true))
    await view.page.waitForTimeout(UP_FOR_A_WHILE_MS)
    const more = view.page.locator('[data-testid="phone-row-more"][data-session-id="two"]')
    await tap(more)
    expect(await opened()).toBe('menu two')
    await tap(more)
    expect(await opened()).toBe('')
})

const SESSIONS_FOR_A_LONG_LIST = 60
/** the row above the screen is taller while it asks; `isExtra`: one more session in the middle of what is on screen */
const longList = (isAsking: boolean, isExtra = false): object => {
    const { sessions, ...rest } = data(true) as { sessions: Array<{ id: string }> }
    const many = Array.from({ length: SESSIONS_FOR_A_LONG_LIST }, (_, n) => session(`s${n}`))
    if (isExtra) many.splice(30, 0, session('extra'))
    return { ...rest, sessions: [...sessions.map((s) => s.id === 'one' && isAsking ? { ...s, state: 'waiting', question: 'Which one?' } : s), ...many] }
}
test('T2082 scrolled down, a row that stayed in its place on screen opens though the list changed above it', async () => {
    const list = view.page.getByTestId('phone-session-list')
    const row = (id: string): Locator => view.page.locator(`[data-testid="phone-session-row"][data-session-id="${id}"]`)
    await draw('list', longList(false))
    await list.evaluate((e) => { e.scrollTop = 1500 })
    await view.page.waitForTimeout(UP_FOR_A_WHILE_MS)
    const press = async (id: string): Promise<string> => {
        await view.page.evaluate(() => { (window as unknown as Shown).opened.length = 0 })
        const point = await middle(row(id))
        await touch('touchStart', point)
        await touch('touchEnd')
        await frames()
        const found = await opened()
        await view.page.waitForTimeout(NO_DOUBLE_TAP_MS)
        return found
    }
    for (const [turn, isAsking] of [true, false, true, false].entries()) {
        // the last two: just after the person scrolled
        if (turn >= 2) await list.evaluate((e) => { e.scrollTop += 90 })
        await frames()
        const [scrolled, before] = [await list.evaluate((e) => e.scrollTop), await middle(row('s36'))]
        await show({ data: longList(isAsking) })
        await frames()
        expect(await list.evaluate((e) => e.scrollTop), 'the browser scrolled along').not.toBe(scrolled)
        expect(await middle(row('s36'))).toEqual(before)
        expect(await press('s36'), `turn ${turn}`).toBe('s36')
    }
    const before = await middle(row('s36'))
    await show({ data: longList(false, true) })
    await frames()
    expect((await middle(row('s36'))).y).toBeGreaterThan(before.y)
    expect(await press('s36'), 'slid on screen').toBe('')
})

/** how far a list just too long for its screen scrolls */
const PAST_THE_END_PX = 90
test('T2082 a list scrolled to its end that gets shorter below the finger: the rows come down, and nothing opens', async () => {
    const list = view.page.getByTestId('phone-session-list')
    const full = data(true) as { sessions: Array<{ id: string }>; bots: Array<{ name: string }> }
    const shorter = {
        'a bot fell asleep': { ...full, sessions: full.sessions.filter((s) => s.id !== 'elm-1'), bots: full.bots.map((b) => b.name === 'elm' ? { ...b, sessionId: null, needsYou: 0 } : b) },
        'the sessions are gone': { ...full, sessions: full.sessions.filter((s) => s.id.endsWith('-1')) }
    }
    for (const [what, after] of Object.entries(shorter)) for (const isDown of [true, false]) {
        await draw('list', full)
        await list.evaluate((e, past) => {
            const screen = e.closest('main')!
            screen.style.height = '300px'
            screen.style.height = `${300 - e.clientHeight + e.scrollHeight - past}px`
            e.scrollTop = e.scrollHeight
        }, PAST_THE_END_PX)
        await view.page.waitForTimeout(NO_DOUBLE_TAP_MS)
        const point = await middle(bot('cedar'))
        if (isDown) await touch('touchStart', point)
        await show({ data: after })
        await frames()
        expect((await middle(bot('cedar'))).y, `${what}: the rows came down`).toBeGreaterThan(point.y + 20)
        if (!isDown) await touch('touchStart', point)
        await touch('touchEnd')
        await frames()
        expect.soft(await opened(), `${what}, ${isDown ? 'under the finger' : 'just before it'}`).toBe('')
    }
})
