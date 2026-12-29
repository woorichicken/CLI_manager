import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1467 — The sidebar's views keep one list of folded rows. Folding a row of another Mac under the list (List and Folders views)
 * leaves the branches folded in this Mac's own Tree folded, folding one in a filtered Tree leaves the rows the filter hides folded,
 * and a search result, which is always drawn open, has nothing to fold.
 */

const KEY = 'sidebar-session-tree-collapsed'
const ENTRY = `
import { createRoot } from 'react-dom/client'
import { SidebarHostCatalog } from '@r/components/Sidebar/SidebarHostCatalog'
import { SidebarSessionTree } from '@r/components/Sidebar/SidebarSessionTree'
import { startHostCatalog } from '@r/hooks/useHostCatalog'
import { mergedForest } from '@r/utils/otherMacs'

const row = (id: string, openedBy: string | null) => ({ id, name: 'Session ' + id, workspaceName: 'Work', sessionFolder: null, role: null, tags: [], openedBy, from: null, state: 'idle', awaitingInput: false, lastLine: '', lastOutputAt: 0, bot: null })
const macWith = (rows: object[]) => ({ hostId: 'h', target: 'mini', name: 'Mini', unreachable: false, asOf: null, sessionIds: [], refusal: null, placed: [], rows }) as never
const shown = [row('far-lead', null), row('far-worker', 'far-lead')]
const hidden = [row('far-other', null), row('far-other-worker', 'far-other')]
Object.assign(window, { api: {
    getHostCatalog: async () => ({ hosts: [macWith([...shown, ...hidden])] }),
    onHostCatalog: () => () => {},
    // a folded row counts the states of what is under it
    onSessionScreenStatus: () => () => {}, onYourTurn: () => () => {}, getYourTurn: async () => ({}),
    getSessionScreenStatuses: async () => ({ enabled: false, changes: [] })
} })
startHostCatalog()

const view = new URLSearchParams(location.search).get('view')
const page = view === 'tree'
    ? <SidebarSessionTree forest={mergedForest([], [], [macWith(shown)])} listProps={{} as never} knownIds={new Set(['my-lead'])} />
    : <SidebarHostCatalog hosts={[macWith(shown)]} fontSize={14} allOpen={view === 'search'} />
// once the other Macs' lists are read
setTimeout(() => createRoot(document.getElementById('root')!).render(page))
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

const kept = (): Promise<string[]> => view.page.evaluate((key) => (JSON.parse(localStorage.getItem(key) ?? '[]') as string[]).sort(), KEY)
const lead = () => view.page.locator('[data-host-catalog-row="far-lead"]')
const worker = () => view.page.locator('[data-host-catalog-row="far-worker"]')
const toggle = () => view.page.locator('[data-tree-toggle="far-lead"]')

async function open(shownAs: 'list' | 'tree' | 'search', folded: string[]): Promise<void> {
    await view.page.evaluate(([key, ids]) => localStorage.setItem(key as string, JSON.stringify(ids)), [KEY, folded])
    const url = new URL(view.page.url())
    url.search = `?view=${shownAs}`
    await view.page.goto(url.href)
    await expect(lead()).toBeVisible()
}

test('T1467 folding and unfolding another Mac\'s row keeps this Mac\'s folds', async () => {
    await open('list', ['my-lead', 'my-other-lead'])
    await toggle().click()
    await expect(worker()).toHaveCount(0)
    await expect(lead()).toBeVisible()
    expect(await kept()).toEqual(['far-lead', 'my-lead', 'my-other-lead'])
    await toggle().click()
    await expect(worker()).toBeVisible()
    expect(await kept()).toEqual(['my-lead', 'my-other-lead'])
})

test('T1467 folding in a filtered Tree keeps the fold of another Mac\'s row the filter hides, and drops one of a session that is gone', async () => {
    await open('tree', ['my-lead', 'far-other', 'gone'])
    await toggle().click()
    await expect(worker()).toHaveCount(0)
    await expect(lead()).toBeVisible()
    expect(await kept()).toEqual(['far-lead', 'far-other', 'my-lead'])
})

test('T1467 a search result shows what is under a folded row, with nothing to press', async () => {
    await open('search', ['far-lead'])
    await expect(worker()).toBeVisible()
    await expect(toggle()).toHaveCount(0)
})
