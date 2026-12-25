import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1477 — Talk on the bot screen shows the bot's session once it is up, unless the person chose something else to look at
 * meanwhile, as a press on the bot's row in the sidebar does. The page is drawn with a `window.api` made here: no bot opens.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BotsPage } from '@r/components/Bots/BotsPage'
import { getSessionViewMode } from '@r/hooks/useSessionViewMode'
import { noteScreenChoice } from '@r/utils/screenChoice'

document.hasFocus = () => true
const bot = (name) => ({ name, home: '/bots/' + name, sessionId: null, openItems: 0, needsYou: 0, memory: null })
const opening = {}
const open = (name) => new Promise((resolve) => { opening[name] = resolve })
const api = {
    listBots: async () => ({ root: '/bots', bots: [bot('keeper'), bot('scout')] }),
    botDetails: async () => ({ ok: false, message: 'Not read here.' }),
    openBot: open,
    listRemoteBots: async () => [{ hostId: 'h', hostName: 'Mini', host: 'mini', problem: null, bots: [bot('ops')] }],
    remoteBotDetails: async () => ({ memory: null, details: null, crons: [], webhooks: null, problems: {}, readAt: 1 }),
    openRemoteBot: (hostId, name) => open(name),
    listRemoteBotItems: async () => ({ items: [], problem: null }),
    listCrons: async () => ({ success: true, data: { crons: [] } }),
    listLoops: async () => ({ success: true, data: { projects: [] } }),
    getSharedWork: async () => ({ macs: [], items: [] }),
    getChecklists: async () => [],
    getRemoteSessionStates: async () => ({}),
    getHostCatalog: async () => ({ hosts: [] }),
    getBotWebhooks: async () => ({ enabled: false, port: 0, listening: false, hooks: [], bots: [] })
}
// what the page only subscribes to
const known = new Proxy(api, { get: (all, name) => all[name] ?? (String(name).startsWith('on') ? () => () => {} : async () => null) })
const shown = []
let list = () => {}
const sessionOf = (name) => 's-' + name
Object.assign(window, {
    api: known,
    shown,
    chooseElsewhere: noteScreenChoice,
    answer: (name, refused) => opening[name](refused ? { ok: false, message: refused } : { ok: true, sessionId: sessionOf(name), status: 'opened' }),
    listSession: (name) => list(sessionOf(name))
})

function Window() {
    const [ids, setIds] = useState([])
    list = (id) => setIds((all) => [...all, id])
    const show = (id) => shown.push(id + ' ' + getSessionViewMode(id))
    return <BotsPage active workspaces={[{ id: 'w', name: 'Bots', path: '/bots', sessions: ids.map((id) => ({ id, name: id })) }]} onShowSession={show} onBack={() => {}} />
}
createRoot(document.getElementById('root')).render(<Window />)
`

type Page = Window & { shown: string[]; chooseElsewhere(): void; answer(name: string, refused?: string): void; listSession(name: string): void }

const SETTLED_MS = 100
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

const run = (step: 'chooseElsewhere' | 'answer' | 'listSession', ...given: string[]): Promise<void> => view.page.evaluate(async ({ step, given, settled }) => {
    ((window as unknown as Page)[step] as (...all: string[]) => void)(...given)
    await new Promise((resolve) => setTimeout(resolve, settled))
}, { step, given, settled: SETTLED_MS })
const shown = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as Page).shown)
const pressTalk = async (row: string): Promise<void> => {
    await view.page.locator(`[data-bots-page-row="${row}"]`).click()
    const talk = view.page.locator(`[data-bot-detail="${row}"] [data-bot-talk]`)
    await talk.click()
    await expect(talk).toHaveText(/Opening…/)
}

for (const { where, row, name } of [{ where: 'this Mac', row: 'keeper', name: 'keeper' }, { where: 'another Mac', row: 'h/ops', name: 'ops' }]) {
    test(`T1477 a bot on ${where}: waited for, it is shown in its Chat once`, async () => {
        await pressTalk(row)
        await run('answer', name)
        expect(await shown()).toEqual([])
        await run('listSession', name)
        expect(await shown()).toEqual([`s-${name} chat`])
    })

    test(`T1477 a bot on ${where}: something else chosen before it is open stays, and Talk again shows the bot`, async () => {
        await pressTalk(row)
        await run('chooseElsewhere')
        await run('answer', name)
        await run('listSession', name)
        expect(await shown()).toEqual([])
        await pressTalk(row)
        await run('answer', name)
        expect(await shown()).toEqual([`s-${name} chat`])
    })
}

test('T1477 something else chosen after the bot is open and before the window lists it stays', async () => {
    await pressTalk('keeper')
    await run('answer', 'keeper')
    await run('chooseElsewhere')
    await run('listSession', 'keeper')
    expect(await shown()).toEqual([])
})

test('T1477 of two bots talked to one after the other, the last pressed is shown whichever is up first', async () => {
    await pressTalk('keeper')
    await pressTalk('scout')
    await run('answer', 'scout')
    await run('answer', 'keeper')
    await run('listSession', 'keeper')
    await run('listSession', 'scout')
    expect(await shown()).toEqual(['s-scout chat'])
})

test('T1477 why a bot did not open is said, also after something else was chosen', async () => {
    await pressTalk('keeper')
    await run('chooseElsewhere')
    await run('answer', 'keeper', 'Its home folder is gone.')
    await expect(view.page.locator('[data-bot-detail-message]')).toHaveText('Its home folder is gone.')
    expect(await shown()).toEqual([])
})
