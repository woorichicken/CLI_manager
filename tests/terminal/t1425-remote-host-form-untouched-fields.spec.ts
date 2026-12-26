import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T1425 — saving a host's new name does not put back a folder or an account that was changed elsewhere while its form was open. */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { RemoteHostForm } from '@r/components/RemoteHosts/RemoteHostForm'

let stored: Record<string, unknown> = {}
function Page() {
    const [host, setHost] = useState<Record<string, unknown>>({ id: 'h', name: 'Mini', target: 'mini', defaultCwd: '~/old', enabled: true, createdAt: 1 })
    stored = host
    Object.assign(window, { elsewhere: (change: object) => setHost((now) => ({ ...now, ...change })), stored: () => stored })
    // as main does: what is left out keeps its value
    return <RemoteHostForm host={host as never} onDone={() => {}} onSave={async (input) => {
        const next = { ...stored, ...Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) }
        setHost(next)
        return { ok: true, host: next } as never
    }} />
}
createRoot(document.getElementById('root')!).render(<Page />)
`

type Probe = { elsewhere: (change: object) => void; stored: () => Record<string, unknown> }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.getByTestId('remote-host-name')).toBeVisible()
})
test.afterAll(async () => view.close())

const stored = (): Promise<Record<string, unknown>> => view.page.evaluate(() => (window as unknown as Probe).stored())

test('T1425 a new name keeps the folder set through the API meanwhile', async () => {
    await view.page.getByTestId('remote-host-name').fill('Mac mini')
    await view.page.evaluate(() => (window as unknown as Probe).elsewhere({ defaultCwd: '~/new', claudeAccount: { mode: 'aswap' } }))
    await view.page.getByTestId('remote-host-save').click()
    await expect.poll(async () => (await stored()).name).toBe('Mac mini')
    expect(await stored()).toMatchObject({ defaultCwd: '~/new', claudeAccount: { mode: 'aswap' } })
})

test('T1425 a folder changed here is saved, and one emptied is emptied', async () => {
    await view.page.getByTestId('remote-host-cwd').fill('~/mine')
    await view.page.getByTestId('remote-host-save').click()
    await expect.poll(async () => (await stored()).defaultCwd).toBe('~/mine')
    await view.page.getByTestId('remote-host-cwd').fill('')
    await view.page.getByTestId('remote-host-save').click()
    await expect.poll(async () => (await stored()).defaultCwd).toBe('')
})
