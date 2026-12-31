import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2137 — the sidebar lists no bot that is asleep until «Show bots that are asleep» is on, by the phone's rule (T2082).
 * What waits for the person, is being woken, was just made or has the keyboard stays listed, for as long as that goes on.
 * A row does not go from under the pointer, and every press on what stands still counts. The real section and its setting, with the Mac's answers made up here.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@r/design/tokens.css'
import { SidebarBots } from '@r/components/Sidebar/SidebarBots'
import { SidebarBotsSetting } from '@r/components/SidebarBotsSetting'
import { requestSidebarBots } from '@r/utils/sidebarViewRequest'
import { sayOfBot, sendWake, typeWake, useWakeDraft } from '@r/utils/wakeDrafts'

const nothing = () => {}
const answers = {}
const later = name => (...args) => new Promise(resolve => { answers[name] = resolve; window.asked.push([name, ...args]) })
window.asked = []
window.answer = (name, result) => answers[name](result)
window.showMe = requestSidebarBots
window.wakeInBotsTab = bot => { typeWake(bot, 'Paint the fence'); return sendWake(bot, later('wakeInBotsTab')) }
window.refuseTalk = bot => sayOfBot(bot, { text: 'It could not be opened.', bad: true })
window.refuseInBotsTab = bot => { typeWake(bot, 'Paint the fence'); return sendWake(bot, async () => ({ ok: false, message: 'It is asking something.' })) }
window.api = new Proxy({
    onChecklists: tell => { window.tellChecklists = tell; return nothing },
    openBot: later('openBot'), openRemoteBot: later('openRemoteBot'), wakeBot: later('wakeBot'), wakeRemoteBot: later('wakeRemoteBot'), createBot: later('createBot')
}, { get: (api, name) => api[name] ?? (String(name).startsWith('on') ? () => nothing : async () => []) })
function Kept({ bot }) {
    const { text, status } = useWakeDraft(bot)
    return <output data-kept={bot}>{text} · {status.message?.text}</output>
}
function Page() {
    const [{ bots = [], awake = [], remote = [], here = [], problem = null, hidden = [], openRequest = null, onScreen = [], width = 256, isFolded = false }, set] = useState({})
    const [settings, setSettings] = useState({})
    window.show = next => set(before => ({ ...before, ...next }))
    const workspaces = [
        ...bots.map(name => ({ id: 'w-' + name, name, path: '/bots/' + name, sessions: awake.includes(name) ? [{ id: name + '-1', name, bot: name }] : [] })),
        { id: 'attic', name: 'Attic', path: '/attic', sessions: here.map(name => ({ id: name + '-1', name, remote: { host: 'attic' } })) }
    ]
    return <div className="flex h-screen text-gray-200">
        <div className="glass-panel m-2 rounded-lg flex flex-col overflow-hidden relative" style={{ width }}>
            <div className="flex-1" />
            {!isFolded && <SidebarBots leads={[]} onSessionContextMenu={nothing} bots={bots.map(name => ({ name, home: '/bots/' + name, sessionId: null, openItems: 0, memory: null }))} root="/bots"
                remoteHosts={remote.length ? [{ host: 'attic', hostId: 'a', hostName: 'Attic', problem, bots: remote }] : []}
                workspaces={workspaces} allWorkspaces={workspaces} hiddenBots={hidden} showAsleepBots={settings.showAsleepBots ?? false} onHideBots={async (...args) => { window.asked.push(['onHideBots', ...args]); return null }}
                openRequest={openRequest} onOpenRequestDone={() => window.show({ openRequest: null })} showWorktrees={false}
                onReload={nothing} onSelect={nothing} onRemoveSession={nothing} onScreenSessionIds={onScreen} fontSize={13} />}
        </div>
        <div style={{ width: 460 }}><SidebarBotsSetting settings={settings} setSettings={setSettings} /><button id="away">Away</button><Kept bot="maple" /><Kept bot="a/maple" /></div>
    </div>
}
document.body.style.cssText = 'margin:0;background:#121216'
createRoot(document.getElementById('root')).render(<Page />)
`

type Probe = Window & { show(next: object): void; answer(name: string, result: object): void; tellChecklists(lists: object[]): void; showMe(): void; refuseInBotsTab(bot: string): Promise<void>; refuseTalk(bot: string): void; asked: string[][] }

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
    await view.page.clock.install()
})
test.beforeEach(async () => {
    await view.page.evaluate(() => localStorage.clear())
    await view.page.reload()
    // the pointer stays where the test before left it
    await view.page.locator('#away').hover()
})
test.afterAll(async () => view?.close())

const show = (next: object): Promise<void> => view.page.evaluate((n) => (window as unknown as Probe).show(n), next)
const answer = (name: string, result: object): Promise<void> => view.page.evaluate(([n, r]) => (window as unknown as Probe).answer(n as string, r as object), [name, result])
const ask = (...names: string[]): Promise<void> => view.page.evaluate((bots) => (window as unknown as Probe).tellChecklists([{
    id: 'c1', title: 'Harbour', createdAt: 1, items: bots.map((name, i) => ({ id: `i${i}`, text: 'Paint', done: false, assignee: { kind: 'bot', name }, status: 'needs_you', ask: { id: `q${i}`, text: 'Which red?', replies: [], at: 1 } }))
}]), names)
const names = (): Promise<string[]> => view.page.locator('[data-sidebar-bots] [data-sidebar-bot-row]').evaluateAll((rows) => rows.map((row) => {
    const { sidebarBot, sidebarRemoteBot } = (row.parentElement as HTMLElement).dataset
    return sidebarBot ?? sidebarRemoteBot!
}))
const row = (key: string) => view.page.locator(`[data-sidebar-bot="${key}"], [data-sidebar-remote-bot="${key}"]`).locator('[data-sidebar-bot-row]')
const allAsleep = () => view.page.locator('[data-sidebar-bots-all-asleep]')
const setting = () => view.page.getByRole('switch', { name: 'Show bots that are asleep' })
const elsewhere = (name: string, more: object = {}): object => ({ name, sessionId: null, needsYou: 0, openItems: 0, ...more })
const FOCUS_LOOKED_AGAIN_MS = 700
const FRAME_MS = 16
const MINUTE_MS = 60_000
const press = (key: string, options: { button?: 'right' } = {}): Promise<void> => row(key).click(options)
/** where nothing holds a row: no pointer over the section, no keyboard in it */
const goAway = async (): Promise<void> => {
    await view.page.locator('#away').hover()
    await view.page.locator('#away').focus()
}
const asked = (name: string): Promise<string[][]> => view.page.evaluate((n) => (window as unknown as Probe).asked.filter(([api]) => api === n), name)

const mixed = {
    bots: ['birch', 'maple', 'oak', 'willow'], awake: ['oak'], here: ['pine'],
    remote: [elsewhere('aspen', { copy: true }), elsewhere('cedar'), elsewhere('hazel', { needsYou: 1 }), elsewhere('pine', { sessionId: 'pine-1' }), elsewhere('rowan', { sessionId: 'rowan-1' })]
}

test('T2137 at first: only the bots that are awake, wait for the person or whose state is not known; the switch acts at once', async () => {
    await show(mixed)
    await ask('birch')
    const few = ['birch', 'oak', 'a/aspen', 'a/hazel', 'a/pine', 'a/rowan']
    await expect.poll(names).toEqual(few)
    await expect(allAsleep()).toHaveCount(0)
    const tab = view.page.locator('[data-bots-view="bots"]')
    await expect(tab).toHaveText('Bots2')
    await expect(setting()).not.toBeChecked()
    await setting().click()
    expect(await names()).toEqual(['birch', 'maple', 'oak', 'willow', 'a/aspen', 'a/cedar', 'a/hazel', 'a/pine', 'a/rowan'])
    await expect(tab).toHaveText('Bots2')
    await setting().click()
    expect(await names()).toEqual(few)
})

for (const width of [140, 256]) test(`T2137 all asleep, ${width} wide: one line says so and where to turn them on; New bot stays, and removed bots are called something else`, async () => {
    await show({ bots: ['maple', 'willow', 'gone'], remote: [elsewhere('cedar')], hidden: ['gone'], width })
    await expect(allAsleep()).toHaveText('All bots here are asleep. Settings › Sidebar › Show bots that are asleep')
    if (process.env.T2137_SHOTS) await view.page.screenshot({ path: `${process.env.T2137_SHOTS}/all-asleep-${width}.png` })
    expect(await names()).toEqual([])
    await expect(view.page.locator('[data-sidebar-bots-hidden]')).toHaveText('1 removed —Show')
    await view.page.locator('[data-sidebar-bots-new]').click({ trial: true })
    expect(await allAsleep().evaluate((line) => line.scrollWidth <= line.clientWidth)).toBe(true)

    const handle = view.page.locator('[data-sidebar-bots-resize]')
    const section = view.page.locator('[data-sidebar-bots]')
    await handle.press('End')
    await expect(section).toHaveAttribute('data-resized', 'true')
    const [box, line] = [(await section.boundingBox())!, (await allAsleep().boundingBox())!]
    expect(line.y + line.height).toBeLessThanOrEqual(box.y + box.height)
    await handle.dblclick({ position: { x: 5, y: 3 } })
    await expect(section).not.toHaveAttribute('data-resized')
    await view.page.evaluate(() => (window as unknown as Probe).showMe())
    await expect(allAsleep()).toBeInViewport()

    await show({ bots: ['gone'], remote: [] })
    await expect(allAsleep()).toHaveCount(0)
})

test('T2137 a bot being woken stays: until its session is here, and with the reason when it could not be', async () => {
    await show({ bots: ['birch', 'maple'], remote: [elsewhere('hazel', { needsYou: 1 })] })
    await ask('birch')
    await press('birch')
    await ask()
    await goAway()
    await view.page.waitForTimeout(FOCUS_LOOKED_AGAIN_MS)
    expect(await names()).toEqual(['birch', 'a/hazel'])
    await answer('openBot', { ok: false, message: 'The home is gone.' })
    await expect(view.page.locator('[data-sidebar-bot-message]')).toHaveText('The home is gone.')
    expect(await names()).toEqual(['birch', 'a/hazel'])
    await view.page.clock.fastForward(MINUTE_MS + 1_000)

    await press('a/hazel')
    await show({ remote: [elsewhere('hazel')] })
    await answer('openRemoteBot', { ok: true, sessionId: 'hazel-1', status: 'opened' })
    await goAway()
    await view.page.waitForTimeout(FOCUS_LOOKED_AGAIN_MS)
    expect(await names()).toEqual(['a/hazel'])
    await show({ here: ['hazel'], remote: [elsewhere('hazel', { sessionId: 'hazel-1' })] })
    await expect(row('a/hazel').locator('..')).toHaveAttribute('data-state', 'awake')
    await goAway()
    await show({ here: [], remote: [elsewhere('hazel')] })
    await expect(allAsleep()).toBeVisible()
})

for (const [key, api] of [['birch', 'wakeBot'], ['a/hazel', 'wakeRemoteBot']] as const) test(`T2137 Wake… with a line that did not go: the row keeps the reason after its box is closed: ${key}`, async () => {
    await show({ bots: ['birch', 'maple'], remote: [elsewhere('hazel', { needsYou: 1 })] })
    await ask('birch')
    const openWake = async (): Promise<void> => {
        await press(key, { button: 'right' })
        await view.page.locator('[data-sidebar-bot-wake]').click()
    }
    await openWake()
    const line = view.page.locator('[data-sidebar-bot-wake-input]')
    await line.fill('Paint the fence')
    await ask()
    await show({ remote: [elsewhere('hazel')] })
    await line.press('Enter')
    await line.press('Escape')
    await expect(row(key)).toBeFocused()
    await goAway()
    await view.page.waitForTimeout(FOCUS_LOOKED_AGAIN_MS)
    expect(await names()).toEqual([key])
    await answer(api, { ok: false, message: 'It is asking something.' })
    const reason = view.page.locator('[data-sidebar-bot-message]')
    await expect(reason).toHaveText('It is asking something.')
    await view.page.waitForTimeout(FOCUS_LOOKED_AGAIN_MS)
    expect(await names()).toEqual([key])

    // read and closed with Escape: neither the reason nor the row stays, and the line is kept
    await openWake()
    await expect(line).toHaveValue('Paint the fence')
    await line.press('Escape')
    await expect(reason).toHaveCount(0)
    await goAway()
    await expect(allAsleep()).toBeVisible()
})

test('T2137 a wake refused in the Bots tab: the row comes up with the reason, and goes with it', async () => {
    await show({ bots: ['birch', 'maple'] })
    await expect(allAsleep()).toBeVisible()
    await view.page.evaluate(() => (window as unknown as Probe).refuseInBotsTab('maple'))
    await expect(row('maple').locator('..')).toContainText('It is asking something.')
    expect(await names()).toEqual(['maple'])
    // the list was not there for a moment: nobody woke
    await show({ bots: ['birch'] })
    await show({ bots: ['birch', 'maple'] })
    await expect(row('maple').locator('..')).toContainText('It is asking something.')
    await press('maple')
    await expect(view.page.locator('[data-sidebar-bot-message]')).toHaveCount(0)
    await answer('openBot', { ok: true, sessionId: 'maple-1', status: 'opened' })
    await show({ awake: ['maple'] })
    await expect(row('maple').locator('..')).toHaveAttribute('data-state', 'awake')
    await goAway()
    await show({ awake: [] })
    await expect(allAsleep()).toBeVisible()
})

const reasons = () => view.page.locator('[data-sidebar-bot-message]')
const kept = (bot: string) => view.page.locator(`[data-kept="${bot}"]`)
const later = (ms: number): Promise<void> => view.page.clock.fastForward(ms)
/** Awake or asleep, for `maple` here or on the other Mac; a bot elsewhere has its session here too. */
const stateOf = (key: string) => async (isAwake: boolean): Promise<void> => {
    if (key === 'maple') await show({ bots: ['birch', 'maple'], awake: isAwake ? ['maple'] : [] })
    else await show({ bots: ['birch'], here: isAwake ? ['maple'] : [], remote: [elsewhere('maple', isAwake ? { sessionId: 'maple-1' } : {})] })
}
const REFUSED = { wake: 'It is asking something.', Talk: 'It could not be opened.' }
const refuse = (how: 'wake' | 'Talk', bot: string): Promise<void> => view.page.evaluate(([by, name]) => {
    const page = window as unknown as Probe
    return by === 'wake' ? page.refuseInBotsTab(name) : page.refuseTalk(name)
}, [how, bot])

for (const key of ['maple', 'a/maple']) for (const how of ['wake', 'Talk'] as const) for (const states of [[false], [true], [false, true], [true, false], [false, true, false], [true, false, true]]) {
    const inWords = states.map((isAwake) => (isAwake ? 'awake' : 'asleep')).join(', ')
    test(`T2137 why ${how} was refused is in the row for a minute, whatever the bot does, and kept outside it: ${key}, ${inWords}`, async () => {
        const setAwake = stateOf(key)
        await setAwake(states[0])
        await refuse(how, key)
        for (const isAwake of states.slice(1)) await setAwake(isAwake)
        await later(MINUTE_MS - 1_000)
        await expect(reasons()).toHaveText(REFUSED[how])
        expect(await names()).toEqual([key])
        await later(2_000)
        await expect(reasons()).toHaveCount(0)
        expect(await names()).toEqual(states.at(-1) ? [key] : [])
        await expect(kept(key)).toHaveText(`${how === 'wake' ? 'Paint the fence' : ''} · ${REFUSED[how]}`)
        await setAwake(false)
        await expect(allAsleep()).toBeVisible()
    })
}

for (const key of ['maple', 'a/maple']) test(`T2137 a press on the row takes the reason away, awake and asleep: ${key}`, async () => {
    for (const isAwake of [true, false]) {
        await stateOf(key)(isAwake)
        await refuse('wake', key)
        await expect(reasons()).toHaveCount(1)
        await press(key)
        await expect(reasons()).toHaveCount(0)
        await answer(key === 'maple' ? 'openBot' : 'openRemoteBot', { ok: true, sessionId: 'none', status: 'live' }).catch(() => {})
    }
})

test('T2137 the minute goes on while the sidebar is folded', async () => {
    await stateOf('maple')(false)
    await refuse('wake', 'maple')
    await later(20_000)
    await show({ isFolded: true })
    await expect(row('maple')).toHaveCount(0)
    await later(20_000)
    await show({ isFolded: false })
    await expect(reasons()).toHaveText(REFUSED.wake)
    await show({ isFolded: true })
    await stateOf('maple')(true)
    await later(21_000)
    await stateOf('maple')(false)
    await show({ isFolded: false })
    await expect(allAsleep()).toBeVisible()
})

test('T2137 refused anew: a minute from then; two bots of one name each have their own', async () => {
    await show({ bots: ['birch', 'maple'], remote: [elsewhere('maple')] })
    await refuse('wake', 'maple')
    await later(30_000)
    await refuse('Talk', 'a/maple')
    await later(20_000)
    await refuse('wake', 'maple')
    await later(20_000)
    expect(await names()).toEqual(['maple', 'a/maple'])
    await later(21_000)
    expect(await names()).toEqual(['maple'])
    await later(20_000)
    await expect(allAsleep()).toBeVisible()
})

test('T2137 a press that could not open the bot: said for a minute and kept; under the pointer the row stays without it', async () => {
    await stateOf('maple')(false)
    await ask('maple')
    await press('maple')
    await ask()
    await answer('openBot', { ok: false, message: REFUSED.Talk })
    await expect(reasons()).toHaveText(REFUSED.Talk)
    await later(MINUTE_MS + 1_000)
    await expect(reasons()).toHaveCount(0)
    expect(await names()).toEqual(['maple'])
    await goAway()
    await expect(allAsleep()).toBeVisible()
    await expect(kept('maple')).toHaveText(` · ${REFUSED.Talk}`)
})

test('T2137 Enter in an empty Wake… box is no refusal: with another bot in the box, the row goes', async () => {
    await show({ bots: ['birch', 'maple'] })
    await ask('birch', 'maple')
    await press('maple', { button: 'right' })
    await view.page.locator('[data-sidebar-bot-wake]').click()
    await view.page.keyboard.press('Enter')
    await expect(view.page.locator('[data-sidebar-bot-message]')).toHaveText('Write what the bot should do first.')
    await press('birch', { button: 'right' })
    await view.page.locator('[data-sidebar-bot-wake]').click()
    await ask('birch')
    await goAway()
    await expect.poll(names).toEqual(['birch'])
    await expect(view.page.locator('[data-sidebar-bot-message]')).toHaveCount(0)
})

test('T2137 a line half written for one bot is still there after another bot had the box', async () => {
    await show({ bots: ['birch', 'maple'] })
    const line = view.page.locator('[data-sidebar-bot-wake-input]')
    const openWake = async (bot: string): Promise<void> => {
        await press(bot, { button: 'right' })
        await view.page.locator('[data-sidebar-bot-wake]').click()
    }
    await ask('birch', 'maple')
    await openWake('birch')
    await line.fill('Paint the f')
    await ask('maple')
    await openWake('maple')
    await expect(line).toHaveValue('')
    await ask('birch')
    await openWake('birch')
    await expect(line).toHaveValue('Paint the f')
})

for (const closed of [true, false]) test(`T2137 the last question of a sleeping bot is answered, its list ${closed ? 'closed with Escape' : 'still open'}: a press on another bot opens that one`, async () => {
    await show({ bots: ['birch', 'maple', 'willow'], awake: ['birch', 'maple'] })
    await ask('willow')
    await expect(row('willow')).toBeVisible()
    // so that the version which dropped presses on rows just moved gets as far as the press this is about
    await view.page.waitForTimeout(250)
    await row('willow').locator('[data-sidebar-bot-needs]').click()
    await expect(view.page.locator('[data-bot-items]')).toBeVisible()
    await ask()
    if (closed) {
        await view.page.keyboard.press('Escape')
        await expect(row('willow')).toBeFocused()
        await view.page.waitForTimeout(FOCUS_LOOKED_AGAIN_MS)
    }
    const at = await middle('[data-sidebar-bot="maple"] [data-sidebar-bot-row]')
    await view.page.mouse.click(...at)
    expect(await asked('openBot')).toEqual([['openBot', 'maple']])
    await goAway()
    await expect.poll(names).toEqual(['birch', 'maple'])
})

test('T2137 a bot just made is listed and has the keyboard, and stays when that goes elsewhere; one pointed at is listed only meanwhile', async () => {
    await show({ bots: ['maple'] })
    await view.page.locator('[data-sidebar-bots-new]').click()
    await view.page.locator('[data-bots-new-name]').fill('willow')
    await view.page.locator('[data-bots-new-create]').click()
    await answer('createBot', { ok: true, name: 'willow' })
    await show({ bots: ['maple', 'willow'] })
    await expect(row('willow')).toBeFocused()
    await goAway()
    await view.page.waitForTimeout(FOCUS_LOOKED_AGAIN_MS)
    expect(await names()).toEqual(['willow'])
    await show({ openRequest: { name: 'maple' } })
    await expect(row('maple')).toHaveAttribute('data-revealed', 'true')
    expect(await names()).toEqual(['maple', 'willow'])
    await expect.poll(names).toEqual(['willow'])

    await show({ bots: ['maple'] })
    await show({ bots: ['maple', 'willow'] })
    await expect(allAsleep()).toBeVisible()
})

test('T2137 the row whose menu or items list is open, or that has the keyboard, stays until that is over', async () => {
    await show({ bots: ['birch', 'maple'] })
    await ask('birch')
    await press('birch', { button: 'right' })
    await ask()
    await view.page.waitForTimeout(FOCUS_LOOKED_AGAIN_MS)
    expect(await names()).toEqual(['birch'])
    await view.page.keyboard.press('Escape')
    await expect(view.page.locator('[data-sidebar-bot-menu]')).toHaveCount(0)
    await goAway()
    await expect(allAsleep()).toBeVisible()

    await ask('birch')
    await row('birch').locator('[data-sidebar-bot-needs]').click()
    await expect(view.page.locator('[data-bot-items]')).toBeVisible()
    await ask()
    await view.page.waitForTimeout(FOCUS_LOOKED_AGAIN_MS)
    expect(await names()).toEqual(['birch'])
    await view.page.keyboard.press('Escape')
    await expect(view.page.locator('[data-bot-items]')).toHaveCount(0)
    await expect(row('birch')).toBeFocused()
    await view.page.waitForTimeout(FOCUS_LOOKED_AGAIN_MS)
    await expect(row('birch')).toBeFocused()
    await goAway()
    await expect(allAsleep()).toBeVisible()
})

const ALL = ['alder', 'birch', 'cedar', 'dogwood']
const middleNow = async (selector: string): Promise<[number, number]> => {
    const box = (await view.page.locator(selector).boundingBox())!
    return [box.x + 40, box.y + box.height / 2]
}
const READS_ALIKE = 4
/** Back from Leads the section is as tall as Leads for a moment, and its rows with it: the place is read until it stays. */
const middle = async (selector: string): Promise<[number, number]> => {
    let at = await middleNow(selector)
    for (let alike = 1; alike < READS_ALIKE;) {
        await view.page.waitForTimeout(FRAME_MS)
        const now = await middleNow(selector)
        alike = now.join() === at.join() ? alike + 1 : 1
        at = now
    }
    return at
}

for (const height of ['as tall as its rows', 'dragged low']) for (const goes of ['alder', 'cedar']) test(`T2137 ${goes} falls asleep with the pointer over the section, ${height}: nothing moves, and a press is for what was there`, async () => {
    await show({ bots: [...ALL, 'gone'], awake: ALL, hidden: ['gone'] })
    if (height === 'dragged low') {
        const handle = view.page.locator('[data-sidebar-bots-resize]')
        await handle.press('End')
        for (let step = 0; step < 6; step++) await handle.press('ArrowUp')
    }
    for (const target of ['birch', 'dogwood']) {
        await goAway()
        await show({ awake: ALL })
        await expect.poll(names).toEqual(ALL)
        await view.page.locator('[data-sidebar-bots-scroll]').evaluate((box) => box.scrollTo(0, 0))
        const selector = `[data-sidebar-bot="${target}"] [data-sidebar-bot-row]`
        const at = await middle(selector)
        await view.page.mouse.move(...at)
        await view.page.evaluate(() => { (window as unknown as Probe).asked.length = 0 })
        await show({ awake: ALL.filter((name) => name !== goes) })
        await expect(row(goes).locator('..')).toHaveAttribute('data-state', 'asleep')
        expect(await middleNow(selector)).toEqual(at)
        await view.page.mouse.down()
        await view.page.mouse.up()
        expect(await asked('openBot')).toEqual([['openBot', target]])
        expect(await asked('onHideBots')).toEqual([])
        await expect(view.page.locator('[data-bots-new-form]')).toHaveCount(0)
        await answer('openBot', { ok: true, sessionId: 'none', status: 'live' })
    }
    await goAway()
    await expect.poll(names).toEqual(ALL.filter((name) => name !== goes))
})

test('T2137 a press on a row that stands still counts, whatever moved the section before it', async () => {
    const handle = view.page.locator('[data-sidebar-bots-resize]')
    const moves: Array<[string, () => Promise<unknown>]> = [
        ['nothing', async () => {}],
        ['made lower', () => handle.press('End')],
        ['made higher', () => handle.press('Home')],
        ['another window height', () => view.app.evaluate(({ BrowserWindow }) => {
            const [win] = BrowserWindow.getAllWindows()
            const [width, height] = win.getContentSize()
            win.setContentSize(width, height - 60)
        })],
        ['Leads and back', async () => {
            await view.page.locator('[data-bots-view="leads"]').click()
            await view.page.locator('[data-bots-view="bots"]').click()
        }]
    ]
    await show({ bots: ALL, awake: ALL })
    const dropped: string[] = []
    for (const [name, move] of moves) {
        await move()
        if (name !== 'Leads and back') await view.page.waitForTimeout(FOCUS_LOOKED_AGAIN_MS)
        // a count comes up on another row just before the press
        await ask(...(moves.findIndex(([other]) => other === name) % 2 ? [] : ['cedar']))
        await view.page.evaluate(() => { (window as unknown as Probe).asked.length = 0 })
        await row('alder').evaluate((element) => element.scrollIntoView({ block: 'nearest' }))
        await view.page.mouse.click(...await middle('[data-sidebar-bot="alder"] [data-sidebar-bot-row]'))
        if ((await asked('openBot')).length !== 1) dropped.push(name)
        await answer('openBot', { ok: true, sessionId: 'none', status: 'live' }).catch(() => {})
    }
    expect(dropped).toEqual([])
})
