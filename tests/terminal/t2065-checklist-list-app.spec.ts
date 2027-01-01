import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { activateSession, closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'
import { checklistRow } from './fixtures/checklists-view'

/** T2065 in the app: ⌘F, the row's menu over the page, the real clipboard, and a delete that is kept. T2065_SHOTS=<dir>. */

const primary = process.platform === 'darwin' ? 'Meta' : 'Control'
const list = (id: string, title: string, items: string[], more: object = {}): object => ({
    id, title, client: 'app', createdAt: 1, updatedAt: 1, workspaceId: 'studio',
    items: items.map((text, i) => ({ id: `${id}${i}`, text, createdAt: 1, ...(i ? {} : { doneAt: 2 }) })), ...more
})
const lists = [
    list('trip', 'Island trip', ['Book the ferry', 'Pack lunch', 'Print the map'], { starred: true, tags: ['weekend'] }),
    list('garden', 'Roof garden', ['Sow basil', 'Water the plants'], { tags: ['home'] }),
    ...['Art class', 'Book club', 'Cellar', 'Drums', 'Easter', 'Fishing', 'Guitar', 'Harbour'].map((title, i) => list(`more${i}`, title, ['First step', i === 7 ? 'Ask for the ferry times' : 'Second step']))
]

test('T2065 find, copy and delete from the list in the app', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2065-'))
    const ctx = await launchAppWithWorkspaces([{ id: 'studio', name: 'Studio', path: home, sessions: [{ id: 'desk', name: 'Sketches' }] }], {
        settings: { showHomeWorkspace: false, portMonitorEnabled: false }, config: { checklists: lists },
        env: { CLIMANAGER_HOME: home, CODEX_HOME: path.join(home, 'codex') }
    })
    const { page, app } = ctx
    const clipboard = (): Promise<string> => app.evaluate(({ clipboard }) => clipboard.readText())
    const before = await clipboard()
    const shots = async (name: string): Promise<void> => {
        if (!process.env.T2065_SHOTS) return
        for (const width of [900, 1440]) {
            await resizeMainWindow(app, width, 800)
            if (name === 'delete') {
                await checklistRow(page, 'Roof garden').click({ button: 'right' })
                await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
            }
            await page.waitForTimeout(300)
            await page.screenshot({ path: path.join(process.env.T2065_SHOTS, `app-${name}-${width}.png`) })
        }
    }
    try {
        await resizeMainWindow(app, 1440, 800)
        await activateSession(page, 'Sketches')
        await page.getByTestId('checklist-chip').click()
        await expect(page.getByTestId('checklist-add-input')).toBeFocused()
        await shots('list')
        await page.getByTestId('checklist-row').first().focus()
        await page.keyboard.press(`${primary}+f`)
        await expect(page.getByTestId('checklist-find')).toBeFocused()
        await page.keyboard.type('ferry')
        await expect(page.getByTestId('checklist-row')).toHaveText([/Island trip/, /Harbour.*Ask for the ferry times/])
        await shots('found')
        await page.keyboard.press('Escape')
        await expect(page.getByTestId('checklist-row')).toHaveCount(10)

        const garden = checklistRow(page, 'Roof garden')
        await garden.click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Copy Details' }).click()
        await expect.poll(clipboard).toMatch(/^Checklist "Roof garden" \(id garden\)\nMac: .+ · Project: Studio · Tags: #home · Done: 1 of 2$/)
        await garden.focus()
        await page.keyboard.press('Shift+F10')
        await expect(page.getByRole('menuitem', { name: 'Copy Name' })).toBeFocused()
        await shots('menu')
        await page.keyboard.press('Escape')
        await expect(garden).toBeFocused()
        await expect(page.locator('[data-checklists-page]')).toHaveAttribute('data-active', 'true')
        await garden.click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
        await expect(page.getByTestId('checklist-title')).toHaveText('Roof garden')
        const ask = page.getByTestId('checklist-delete')
        await expect(ask).toHaveText('Click again to delete')
        await expect(ask).toBeFocused()
        await shots('delete')
        await garden.click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
        await expect(ask).toHaveText('Click again to delete')
        await ask.click()
        await expect(garden).toHaveCount(0)
        await expect(page.getByTestId('checklist-title')).toHaveText('Island trip')
        const kept = JSON.parse(fs.readFileSync(path.join(ctx.userDataDir, 'config.json'), 'utf-8')) as { checklists: Array<{ id: string }> }
        expect(kept.checklists.map(({ id }) => id)).not.toContain('garden')
        expect(kept.checklists).toHaveLength(9)
    } finally {
        await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), before)
        await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})
