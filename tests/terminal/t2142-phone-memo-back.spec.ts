import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2142 — The phone's Back closes an open memo and leaves the screen under it, the session's or the list's. ✕ takes the same step
 * back, so the next Back goes where it went before the memo; the session's other view takes its memo away, the same one does not.
 */

const ENTRY = `
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SessionList } from '@r/phone/SessionList'
import { SessionScreen } from '@r/phone/SessionScreen'

Object.assign(window, {
    WebSocket: class extends EventTarget { send() {} close() {} },
    fetch: (address) => new Promise((resolve) => {
        if (String(address).includes('/memo/')) resolve(new Response(JSON.stringify({ pages: ['Kept words'], revision: 'r' }), { status: 200 }))
    })
})
const row = (id) => ({ id, name: 'Session ' + id, workspaceId: 'w', workspaceName: 'Work', agent: 'claude', state: 'idle' })
const none = () => {}
const read = () => new URLSearchParams(location.search)
function Page() {
    const [route, setRoute] = useState(read)
    useEffect(() => {
        const pop = () => setRoute(read())
        addEventListener('popstate', pop)
        return () => removeEventListener('popstate', pop)
    }, [])
    const go = (search, replace = false) => {
        history[replace ? 'replaceState' : 'pushState'](null, '', search)
        setRoute(read())
    }
    Object.assign(window, { go })
    const id = route.get('session')
    return id
        ? <SessionScreen session={row(id)} lens={route.get('view') ?? 'chat'} role="drive" onLens={(lens) => go('?session=' + id + '&view=' + lens, true)} onMenu={none} showMenuButton={false} />
        : <SessionList data={{ sessions: [row('a'), row('b')], sessionFolders: [] }} layout="list" activeId={null} canRename onOpen={none} />
}
createRoot(document.getElementById('root')).render(<Page />)
`

let view: ComponentPage
test.beforeEach(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterEach(async () => view.close())

const go = (search: string): Promise<void> => view.page.evaluate((to) => (window as unknown as { go: (to: string) => void }).go(to), search)
const back = (): Promise<void> => view.page.evaluate(() => history.back())
const memo = () => view.page.getByTestId('phone-memo-panel')
const title = () => view.page.getByTestId('phone-session-title')
const rows = () => view.page.getByTestId('phone-session-row')
const openMemo = async (): Promise<void> => {
    await view.page.getByTestId('phone-session-more').click()
    await view.page.getByTestId('phone-memo-button').click()
    await expect(memo()).toContainText('Kept words')
}
const openListMemo = async (): Promise<void> => {
    await view.page.getByLabel('More for Session b').click()
    await view.page.getByTestId('phone-row-menu-memo').click()
    await expect(memo()).toContainText('Kept words')
}

test('T2142 Back over a session closes its memo, the next one leaves the session', async () => {
    await go('?session=a')
    await openMemo()
    await back()
    await expect(memo()).toHaveCount(0)
    await expect(title()).toHaveText('Session a')
    await back()
    await expect(rows()).toHaveCount(2)
})

test('T2142 ✕ leaves no step behind', async () => {
    await go('?session=a')
    await openMemo()
    await view.page.getByTestId('phone-memo-close').click()
    await expect(memo()).toHaveCount(0)
    await expect(title()).toHaveText('Session a')
    await back()
    await expect(rows()).toHaveCount(2)
})

test('T2142 a memo opened from the list closes on Back, the session before stays away', async () => {
    await go('?session=a')
    await go('?')
    await openListMemo()
    await back()
    await expect(memo()).toHaveCount(0)
    await expect(rows()).toHaveCount(2)
    await openListMemo()
    await view.page.getByTestId('phone-memo-close').click()
    await expect(memo()).toHaveCount(0)
    await expect(rows()).toHaveCount(2)
})

test('T2142 the other view takes the memo away, and Back does not bring the first view again', async () => {
    await go('?session=a')
    await openMemo()
    await view.page.getByTestId('phone-lens-terminal').click()
    await expect(memo()).toHaveCount(0)
    await expect(view.page.getByTestId('phone-session')).toHaveAttribute('data-lens', 'terminal')
    await back()
    await expect(rows()).toHaveCount(2)
})

test('T2142 a tap on the view that is shown leaves the memo open', async () => {
    await go('?session=a')
    await openMemo()
    await view.page.getByTestId('phone-lens-chat').click()
    await expect(memo()).toContainText('Kept words')
    await back()
    await expect(memo()).toHaveCount(0)
    await expect(title()).toHaveText('Session a')
    await back()
    await expect(rows()).toHaveCount(2)
})
