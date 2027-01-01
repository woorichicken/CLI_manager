import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2181 — A bot's file changed while it is edited: the warning and its two buttons stand right over Save, below the long text. */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BotTextEditor } from '@r/components/Bots/BotTextEditor'

Object.assign(window, { api: new Proxy({}, { get: () => () => () => {} }) })
function Page() {
    const [file, setFile] = useState({ text: 'one\\ntwo', revision: 'r1', truncated: false })
    Object.assign(window, { change: () => setFile({ text: 'three', revision: 'r2', truncated: false }) })
    return <BotTextEditor botKey="ops" name="memory" file={file} empty="" onSave={async () => ({ ok: true, file })} reread={async () => {}} />
}
createRoot(document.getElementById('root')).render(<Page />)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

test('T2181 the warning is between the text and Save', async () => {
    const { page } = view
    await page.locator('[data-bot-edit="memory"]').click()
    await page.locator('[data-bot-edit-text="memory"]').fill('one\ntwo\nmine')
    await expect(page.locator('[data-bot-edit-changed]')).toHaveCount(0)
    await page.evaluate(() => (window as unknown as { change: () => void }).change())
    const warning = page.locator('[data-bot-edit-changed]')
    await expect(warning).toContainText('Your edit is not saved')
    const [text, said, save] = await Promise.all([page.locator('[data-bot-edit-text="memory"]'), warning, page.locator('[data-bot-edit-save]')].map(async (one) => (await one.boundingBox())!))
    expect(said.y).toBeGreaterThanOrEqual(text.y + text.height)
    expect(save.y).toBeGreaterThanOrEqual(said.y + said.height)
    expect(save.y - (said.y + said.height)).toBeLessThan(24)
    await expect(page.locator('[data-bot-edit-text="memory"]')).toHaveValue('one\ntwo\nmine')
})
