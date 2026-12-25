import { test, expect, type Route } from '@playwright/test'
import path from 'path'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1488 — A tap on another Mac's session on the phone first asks whether that Mac answers, for up to three seconds. A
 * person who left the list meanwhile stays where they are: the late answer does not take the page to the other Mac. With
 * the list still shown it opens there, or says that the Mac does not answer.
 */

const MINI = 'https://mini.tail1234.ts.net/'
const ICON = path.join(__dirname, '../../src/renderer/public/phone/icon-192.png')

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { OtherMacRow } from '@r/phone/OtherMacRow'

const session = { id: 'far-1', name: 'Far session', state: 'idle', line: '' }
const mac = { id: 'mini', name: 'Mini', unreachable: false, note: '', url: '${MINI}', sessions: [session], tree: [], list: [] }
function Page() {
    const [list, setList] = useState(true)
    return <>{list
        ? <><OtherMacRow session={session as never} mac={mac as never} underOwnHeading /><button onClick={() => setList(false)}>Another session</button></>
        : <input aria-label="Terminal line" />}</>
}
createRoot(document.getElementById('root')!).render(<Page />)
`

let view: ComponentPage
let home: string
let asked: Route[] = []

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
    home = view.page.url()
    await view.page.route((url) => url.href.startsWith(MINI), (route) => {
        if (route.request().isNavigationRequest()) return route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Mini</h1>' })
        asked.push(route)
        return undefined
    })
})
test.afterAll(async () => view.close())

async function tapFarSession(): Promise<void> {
    asked = []
    await view.page.goto(home)
    await view.page.getByTestId('phone-other-row').click()
    await expect(view.page.getByTestId('phone-other-row')).toContainText('Opening on Mini…')
    await expect.poll(() => asked.length).toBe(1)
}

test('T1488 the list left meanwhile: the page and the words being typed stay', async () => {
    await tapFarSession()
    await view.page.getByRole('button', { name: 'Another session' }).click()
    const typed = view.page.getByLabel('Terminal line')
    await typed.fill('git status')
    await asked[0].fulfill({ path: ICON })
    await view.page.waitForTimeout(500)
    expect(view.page.url()).toBe(home)
    await expect(typed).toHaveValue('git status')
})

test('T1488 control: with the list still shown it opens on that Mac', async () => {
    await tapFarSession()
    await asked[0].fulfill({ path: ICON })
    await expect.poll(() => view.page.url()).toBe(`${MINI}?session=far-1&view=chat`)
})

test('T1488 control: a Mac that does not answer is said in the row', async () => {
    await tapFarSession()
    await asked[0].abort()
    await expect(view.page.getByTestId('phone-other-said')).toHaveText('Mini does not answer this phone.')
    expect(view.page.url()).toBe(home)
})
