import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'
import { rowsStandStill } from './fixtures/phone-rows'

/** T2142 — The whole phone page: whichever way an open memo goes, no step of its own stays behind for the phone's Back, and nothing else's step is taken. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { PhoneApp } from '@r/phone/PhoneApp'
import '@r/phone/phone-theme.css'
import '@r/phone/phone.css'

for (const step of ['pushState', 'replaceState']) {
    const real = history[step].bind(history)
    history[step] = (state, title, url) => real(state, title, typeof url === 'string' && url.startsWith('/?') ? location.pathname + url.slice(1) : url === '/' ? location.pathname : url)
}
const worker = Object.assign(new EventTarget(), { register: async () => ({}), getRegistration: async () => undefined, ready: new Promise(() => {}) })
Object.defineProperty(navigator, 'serviceWorker', { value: worker })
const row = (id) => ({ id, name: 'Session ' + id, workspaceId: 'w', workspaceName: 'Shop', agent: 'claude', state: 'idle' })
const listed = (localStorage.getItem('listed') ?? 'a b c').split(' ')
Object.assign(window, {
    saved: [],
    list: { sessions: listed.map(row), sessionFolders: [] },
    drop: (id) => { window.list = { ...window.list, sessions: window.list.sessions.filter((session) => session.id !== id) } },
    alert: (url) => worker.dispatchEvent(new MessageEvent('message', { data: { type: 'open', url } })),
    WebSocket: class extends EventTarget { send() {} close() {} }
})
window.fetch = async (url, init) => {
    const path = String(url)
    if (init?.method === 'POST' && path.includes('/memo/')) {
        window.saved.push(path.split('/').pop() + ' ' + JSON.parse(init.body).pages[0])
        return new Response(JSON.stringify({ status: 'saved', revision: 'r2' }), { status: 200 })
    }
    const body = path.includes('/memo/') ? { pages: ['Kept words'], revision: 'r' } : path.includes('/related/') ? { name: 'Session', below: [], above: [], beside: [], also: [] } : path.includes('/end/') ? { status: 'ended' } : path.includes('/usage') ? { readAt: null, services: [] } : path.includes('/sessions') ? window.list
        : path.includes('/conversation') ? { agent: 'claude', turns: [], totalTurns: 0, truncated: false, working: false, queued: [], prompt: null }
        : path.includes('/me') ? { access: 'full', role: 'drive', via: 'device' } : { threads: [], commands: [], triggers: [], tasks: [], moreRunning: 0, accounts: [] }
    return new Response(JSON.stringify(body), { status: 200 })
}
createRoot(document.getElementById('root')).render(<PhoneApp />)
`

type Probe = { saved: string[]; drop: (id: string) => void; alert: (url: string) => void }
let view: ComponentPage
const PHONE = { width: 390, height: 844 }
const TABLET = { width: 1000, height: 800 }
test.beforeEach(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(6_000)
    await view.page.setViewportSize(PHONE)
})
test.afterEach(async () => view.close())

const at = (id: string) => view.page.getByTestId(id)
const memo = () => at('phone-memo-panel')
const row = (id: string) => view.page.locator(`[data-testid="phone-session-row"][data-session-id="${id}"]`)
const screen = () => at('phone-session')
const back = (): Promise<void> => view.page.evaluate(() => history.back())
const probe = <T,>(run: (page: Probe) => T): Promise<T> => view.page.evaluate(`(${run})(window)`)
const rowMemo = async (id: string): Promise<void> => {
    await view.page.getByLabel(`More for Session ${id}`).click()
    await at('phone-row-menu-memo').click()
    await expect(memo()).toContainText('Kept words')
}
const openSession = async (id: string): Promise<void> => {
    await expect(row(id)).toBeVisible()
    await rowsStandStill(view.page)
    await row(id).click()
    await expect(screen()).toHaveAttribute('data-session-id', id)
}
const drawerMemo = async (): Promise<void> => {
    await openSession('a')
    await at('phone-menu-button').click()
    await rowMemo('b')
}
const sessionMemo = async (): Promise<void> => {
    await at('phone-session-more').click()
    await at('phone-memo-button').click()
    await expect(memo()).toContainText('Kept words')
}
const isOn = async (id: string): Promise<void> => {
    await expect(screen()).toHaveAttribute('data-session-id', id)
    await expect(memo()).toHaveCount(0)
}
const isTheList = async (): Promise<void> => {
    await expect(screen()).toHaveCount(0)
    await expect(memo()).toHaveCount(0)
    await expect(row('c')).toBeVisible()
}

test('T2142 the drawer closed by a tap beside it: the next Back leaves the session', async () => {
    await drawerMemo()
    await view.page.mouse.click(PHONE.width - 8, 400)
    await isOn('a')
    await expect.poll(() => view.page.evaluate(() => history.state)).toBeNull()
    await back()
    await isTheList()
})

test('T2142 ✕ and Back over the drawer leave the session under it', async () => {
    await drawerMemo()
    await at('phone-memo-close').click()
    await isOn('a')
    await rowMemo('b')
    await back()
    await isOn('a')
    await back()
    await isTheList()
})

for (const [name, open] of [['the drawer', drawerMemo], ['its session', async () => { await openSession('a'); await sessionMemo() }]] as const) {
    test(`T2142 an alert takes the page from a memo over ${name}: Back is the session, without the memo`, async () => {
        await open()
        await probe((page) => page.alert('/?session=c&view=chat'))
        await isOn('c')
        await back()
        await isOn('a')
        await back()
        await isTheList()
    })
}

test('T2142 an alert of the session whose memo is open does not bring the memo back later', async () => {
    await openSession('a')
    await sessionMemo()
    await probe((page) => page.alert('/?session=a&view=chat'))
    await isOn('a')
    await back()
    await isOn('a')
})

test('T2142 loaded again over the drawer: the memo is open again, and Back closes it', async () => {
    await drawerMemo()
    await view.page.reload()
    await expect(memo()).toContainText('Kept words')
    await back()
    await isOn('a')
    await back()
    await isTheList()
})

for (const [way, close] of [['Back', back], ['✕', () => at('phone-memo-close').click()]] as const) {
    test(`T2142 forward to a memo closed by ${way} shows it`, async () => {
        await drawerMemo()
        await close()
        await isOn('a')
        await view.page.mouse.click(PHONE.width - 8, 400)
        await view.page.evaluate(() => history.forward())
        await expect(memo()).toContainText('Kept words')
    })
}

test('T2142 the list goes as the screen turns narrow: no step stays', async () => {
    await openSession('a')
    await view.page.setViewportSize(TABLET)
    await rowMemo('b')
    await view.page.setViewportSize(PHONE)
    await isOn('a')
    await expect.poll(() => view.page.evaluate(() => history.state)).toBeNull()
    await back()
    await isTheList()
})

for (const [way, close] of [['Back', back], ['✕', () => at('phone-map-close').click()]] as const) {
    test(`T2142 another view takes the place of a memo: its ${way} is the session`, async () => {
        await openSession('a')
        await sessionMemo()
        await at('phone-tab-map').click()
        await expect(at('phone-map-panel')).toBeVisible()
        await expect(memo()).toHaveCount(0)
        await close()
        await isOn('a')
        await back()
        await isTheList()
    })
}

for (const [first, second, open] of [['its session', 'the list', [sessionMemo, () => rowMemo('b')]], ['the list', 'its session', [() => rowMemo('b'), sessionMemo]]] as const) {
    test(`T2142 beside a memo of ${first}, one of ${second} opens alone, and one Back closes it`, async () => {
        await view.page.setViewportSize(TABLET)
        await openSession('a')
        await open[0]()
        await expect(at('phone-session').getByTestId('phone-memo-panel')).toHaveCount(open[0] === sessionMemo ? 1 : 0)
        await open[1]()
        await expect(memo()).toHaveCount(1)
        await expect(at('phone-session').getByTestId('phone-memo-panel')).toHaveCount(open[1] === sessionMemo ? 1 : 0)
        await back()
        await isOn('a')
        await back()
        await expect(screen()).toHaveCount(0)
    })
}

for (const [way, close] of [['Back', back], ['✕', () => at('phone-memo-close').click()]] as const) {
    test(`T2142 the session's other view leaves a memo of the list open, and stays after ${way}`, async () => {
        await view.page.setViewportSize(TABLET)
        await openSession('a')
        await rowMemo('b')
        await at('phone-lens-terminal').click()
        await expect(screen()).toHaveAttribute('data-lens', 'terminal')
        await expect(memo()).toContainText('Kept words')
        await close()
        await isOn('a')
        await expect(screen()).toHaveAttribute('data-lens', 'terminal')
        await back()
        await expect(screen()).toHaveCount(0)
    })
}

test('T2142 a memo opened beside another view closes too as the next one opens', async () => {
    await view.page.setViewportSize(TABLET)
    await openSession('a')
    await at('phone-list-more').click()
    await at('phone-usage-entry').click()
    await rowMemo('b')
    await at('phone-usage-close').click()
    await expect(at('phone-usage-panel')).toHaveCount(0)
    await expect(memo()).toBeVisible()
    await sessionMemo()
    await expect(memo()).toHaveCount(1)
    await expect(at('phone-session').getByTestId('phone-memo-panel')).toHaveCount(1)
    await back()
    await isOn('a')
})

const terminalUnderListMemo = async (): Promise<void> => {
    await view.page.setViewportSize(TABLET)
    await openSession('a')
    await rowMemo('b')
    await at('phone-lens-terminal').click()
    await expect(screen()).toHaveAttribute('data-lens', 'terminal')
}
const LEAVES = {
    'the map': () => at('phone-tab-map').click(),
    'its own memo': sessionMemo
}
for (const [way, leave] of Object.entries(LEAVES)) {
    test(`T2142 the view chosen under a list memo that went to ${way} gives way to one chosen later`, async () => {
        await terminalUnderListMemo()
        await leave()
        if (way === 'its own memo') await openSession('c')
        await openSession('a')
        await at('phone-lens-chat').click()
        await expect(screen()).toHaveAttribute('data-lens', 'chat')
        await openSession('c')
        await back()
        await isOn('a')
        await expect(screen()).toHaveAttribute('data-lens', 'chat')
    })

    test(`T2142 the view chosen under a list memo that went to ${way} is there on Back`, async () => {
        await terminalUnderListMemo()
        await leave()
        await back()
        await isOn('a')
        await expect(screen()).toHaveAttribute('data-lens', 'terminal')
    })
}

test('T2142 an alert of that session forgets it as well', async () => {
    await terminalUnderListMemo()
    await probe((page) => page.alert('/?session=a&view=chat'))
    await expect(screen()).toHaveAttribute('data-lens', 'chat')
    await openSession('c')
    await back()
    await isOn('a')
    await expect(screen()).toHaveAttribute('data-lens', 'chat')
})

test('T2142 what was being written in a memo is saved when another one takes its place', async () => {
    await view.page.setViewportSize(TABLET)
    await openSession('a')
    await sessionMemo()
    await at('phone-memo-text').click()
    await at('phone-memo-input').fill('Half a thought')
    await rowMemo('b')
    await expect(memo()).toHaveCount(1)
    await expect.poll(() => probe((page) => page.saved)).toContain('a Half a thought')
})

test('T2142 what is tapped right after ✕ opens and stays', async () => {
    const closeAndTap = (selector: string): Promise<void> => view.page.evaluate((next) => {
        for (const one of ['[data-testid="phone-memo-close"]', next]) document.querySelector<HTMLElement>(one)!.click()
    }, selector)
    await view.page.setViewportSize(TABLET)
    await openSession('a')
    await sessionMemo()
    await closeAndTap('[data-testid="phone-session-row"][data-session-id="c"]')
    await isOn('c')
    await sessionMemo()
    await view.page.setViewportSize(PHONE)
    await closeAndTap('[data-testid="phone-tab-map"]')
    await expect(at('phone-map-panel')).toBeVisible()
    await view.page.waitForTimeout(400)
    await expect(at('phone-map-panel')).toBeVisible()
    await at('phone-map-close').click()
    await isOn('c')
    await back()
    await isOn('a')
})

test('T2142 beside an open view a memo leaves that view its own step', async () => {
    await view.page.setViewportSize(TABLET)
    await openSession('a')
    await at('phone-list-more').click()
    await at('phone-usage-entry').click()
    await expect(at('phone-usage-panel')).toBeVisible()
    await rowMemo('b')
    await at('phone-usage-close').click()
    await expect(at('phone-usage-panel')).toHaveCount(0)
    await expect.poll(() => view.page.evaluate(() => history.state)).toBeNull()
    await expect(memo()).toBeVisible()
    await at('phone-memo-close').click()
    await isOn('a')
    await back()
    await expect(screen()).toHaveCount(0)
})

test('T2142 a row tapped beside a memo takes its place', async () => {
    await view.page.setViewportSize(TABLET)
    await openSession('a')
    await sessionMemo()
    await openSession('c')
    await isOn('c')
    await back()
    await isOn('a')
})

test('T2142 the session ends elsewhere with its memo open: no step stays', async () => {
    await openSession('a')
    await sessionMemo()
    await probe((page) => page.drop('a'))
    await expect(screen()).toHaveCount(0, { timeout: 15_000 })
    await isTheList()
    await expect.poll(() => view.page.evaluate(() => history.state)).toBeNull()
})

test('T2142 the session ended here with its memo open: Back does not come to it', async () => {
    await openSession('b')
    await view.page.setViewportSize(TABLET)
    await openSession('a')
    await view.page.setViewportSize(PHONE)
    await sessionMemo()
    await at('phone-session-more').click()
    await view.page.locator('.phone-session-more .is-danger').click()
    await probe((page) => page.drop('a'))
    await at('phone-end-confirm').click()
    await isTheList()
    await expect.poll(() => view.page.evaluate(() => location.search)).toBe('')
    await back()
    await isOn('b')
})
