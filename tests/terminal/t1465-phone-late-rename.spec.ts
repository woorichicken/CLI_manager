import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'
import { rowsStandStill } from './fixtures/phone-rows'

/**
 * T1465 — The Mac's answer to a rename belongs to the session it was asked for. When it comes after the phone has gone on to another
 * session, that session keeps its own name in the header, and the box open on another row keeps what was typed. A row that a filter
 * took away meanwhile comes back without a box.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SessionList } from '@r/phone/SessionList'
import { SessionScreen } from '@r/phone/SessionScreen'

let answer = () => {}
Object.assign(window, {
    answer: () => answer(),
    WebSocket: class extends EventTarget { send() {} close() {} },
    fetch: (address: string, init?: RequestInit) => new Promise((resolve) => {
        if (!String(address).includes('/rename/')) return
        const { name } = JSON.parse(String(init!.body))
        answer = () => resolve(new Response(JSON.stringify({ name }), { status: 200 }))
    })
})
const row = (id: string, state = 'idle') => ({ id, name: 'Session ' + id, workspaceId: 'w', workspaceName: 'Work', agent: 'claude', state })
const none = () => {}
function Screen() {
    const [id, setId] = useState('a')
    return <><button onClick={() => setId('b')}>Go to b</button>
        <SessionScreen session={row(id) as never} lens="chat" role="drive" onLens={none} onMenu={none} showMenuButton={false} /></>
}
function List() {
    const [states, setStates] = useState<Record<string, string>>({ a: 'done', b: 'done' })
    Object.assign(window, { states: setStates })
    const data = { sessions: Object.entries(states).map(([id, state]) => row(id, state)), sessionFolders: [], tree: { rows: ['a', 'b'].map((id) => ({ id, depth: 0 })), unlinked: [] } }
    return <><textarea data-testid="chat" /><SessionList data={data as never} layout={'list' as never} activeId={null} canRename onOpen={none} /></>
}
const list = new URLSearchParams(location.search).has('list')
createRoot(document.getElementById('root')!).render(list ? <List /> : <Screen />)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

async function open(search = ''): Promise<void> {
    const url = new URL(view.page.url())
    url.search = search
    await view.page.goto(url.href)
}
const answer = async (): Promise<void> => {
    await view.page.evaluate(() => (window as unknown as { answer: () => void }).answer())
    await view.page.evaluate(() => new Promise((done) => setTimeout(done, 100)))
}
const states = (next: Record<string, string>): Promise<void> => view.page.evaluate((value) => (window as unknown as { states: (value: unknown) => void }).states(value), next)
const box = () => view.page.getByTestId('phone-rename-input')
const title = () => view.page.getByTestId('phone-session-title')
const rowOf = (id: string) => view.page.locator(`[data-testid="phone-session-row"][data-session-id="${id}"]`)

async function renameA(): Promise<void> {
    await open()
    await view.page.getByTestId('phone-session-rename').click()
    await box().fill('New name of a')
    await view.page.getByTestId('phone-rename-save').click()
    await expect(box()).toBeDisabled()
}
async function typeInRow(id: string, name: string): Promise<void> {
    await rowsStandStill(view.page)
    await view.page.getByLabel(`More for Session ${id}`).click()
    await view.page.getByTestId('phone-row-menu-rename').click()
    await box().fill(name)
}

test('T1465 the session gone to keeps its own name', async () => {
    await renameA()
    await view.page.getByRole('button', { name: 'Go to b' }).click()
    await expect(title()).toHaveText('Session b')
    await answer()
    await expect(title()).toHaveText('Session b')
})

test('T1465 the session still on screen shows the name the Mac kept', async () => {
    await renameA()
    await answer()
    await expect(title()).toHaveText('New name of a')
})

test('T1465 the box open on another row stays, with what was typed', async () => {
    await open('?list')
    await typeInRow('a', 'New name of a')
    await view.page.getByTestId('phone-rename-save').click()
    await typeInRow('b', 'Half a na')
    await answer()
    await expect(box()).toHaveValue('Half a na')
})

test('T1465 a row the filter took away during the save comes back without a box', async () => {
    await open('?list')
    await view.page.locator('[data-status-pill="done"]').click()
    await typeInRow('a', 'New name of a')
    await view.page.getByTestId('phone-rename-save').click()
    await expect(box()).toBeDisabled()
    await states({ a: 'working', b: 'done' })
    await answer()
    await expect(rowOf('b')).toBeVisible()
    await expect(rowOf('a')).toHaveCount(0)
    await view.page.getByTestId('chat').focus()
    await states({ a: 'done', b: 'done' })
    await expect(rowOf('a')).toBeVisible()
    await expect(box()).toHaveCount(0)
    await expect(view.page.getByTestId('chat')).toBeFocused()
})
