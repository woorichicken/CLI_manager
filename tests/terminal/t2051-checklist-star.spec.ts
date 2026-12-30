import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { withTwoMacs } from './fixtures/two-macs'
import { checklistRow, pickChecklist } from './fixtures/checklists-view'
import { resizeMainWindow } from './helpers'

test('T2051 stars reorder the list without moving selection and are saved on the owner', async () => {
    test.setTimeout(120_000)
    await withTwoMacs(undefined, async ({ mac, mini, miniCall, macCall }) => {
        const { app, page } = mac
        const create = async (title: string, due: string) =>
            (await macCall('POST', '/v1/checklists', { title, due, items: ['Review notes', 'Print copies'] })).json.checklist
        const first = await create('Reading club', '2027-01-01')
        const last = await create('Garden plans', '2027-02-01')
        const remote = (await miniCall('POST', '/v1/checklists', {
            title: 'Island trip', project: 'ws-mini', due: '2027-01-12', tags: ['travel'], items: ['Ferry']
        })).json.checklist
        await miniCall('POST', '/v1/checklists/' + remote.id + '/items/1', { status: 'needs_you', ask: { text: 'Which sailing?', replies: ['Morning', 'Noon'] } })
        await expect(page.getByTestId('checklist-chip-needs-you')).toBeVisible({ timeout: 40_000 })
        const chip = page.getByTestId('checklist-chip')
        await chip.click()
        await expect(page.getByTestId('checklist-add-input')).toBeFocused()
        await pickChecklist(page, first.title)
        const rows = page.getByTestId('checklist-row')
        const title = page.getByTestId('checklist-title')
        const row = (name: string) => checklistRow(page, name)
        const star = (name: string) => page.getByTestId('checklist-list').getByRole('button', { name: 'Star ' + name, exact: true })
        const detail = page.getByTestId('checklist-detail').getByTestId('checklist-star')
        const check = page.getByRole('checkbox', { name: 'Select ' + last.title })
        const before = !!process.env.T2051_BEFORE
        const shots = process.env.T2051_SHOTS
        const capture = async (state: string, hover?: string) => {
            if (!shots) return
            for (const width of [1200, 900, 640]) {
                await resizeMainWindow(app, width, 800)
                await page.mouse.move(1, 1)
                await page.waitForTimeout(250)
                if (hover) await row(hover).hover()
                await page.screenshot({ path: join(shots, (before ? 'before-' : 'after-') + state + '-' + width + '.png') })
                if (!before && hover) {
                    const button = star(hover)
                    await expect(button).toHaveCSS('opacity', '1')
                    const box = await button.boundingBox()
                    const selection = await page.getByRole('checkbox', { name: 'Select ' + hover }).boundingBox()
                    expect(selection!.x + selection!.width).toBeLessThan(box!.x)
                    const outline = await button.evaluate(el => {
                        const style = getComputedStyle(el)
                        if (style.outlineStyle === 'none') return 0
                        return parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth)
                    })
                    for (const id of ['checklist-row-progress', 'checklist-row-due']) {
                        const text = await row(hover).getByTestId(id).boundingBox()
                        expect(text!.x + text!.width).toBeLessThanOrEqual(box!.x - outline)
                    }
                    await button.click({ trial: true })
                }
            }
            await resizeMainWindow(app, 1200, 800)
        }
        await expect(rows).toContainText([first.title, remote.title, last.title])
        await expect(row(remote.title)).toContainText('#travel')
        await expect(row(remote.title).getByTestId('checklist-row-needs-you')).toHaveText('1')
        await page.getByTestId('checklist-add-input').focus()
        await capture('plain')
        await capture('hover', last.title)
        await check.check()
        await capture('selection', last.title)
        await check.uncheck()
        await page.getByTestId('checklist-add-input').focus()
        await capture('remote', remote.title)
        if (before) {
            await pickChecklist(page, last.title)
            await page.getByTestId('checklist-add-input').focus()
            await capture('star')
        }
        await page.getByTestId('checklist-add-input').focus()
        await page.mouse.move(1, 1)
        const toggle = star(last.title)
        await expect(toggle).toHaveCSS('opacity', '0', { timeout: 2000 })
        await row(last.title).focus()
        await page.keyboard.press('Tab')
        await expect(toggle).toBeFocused()
        await expect(toggle).toHaveCSS('opacity', '1')
        await page.keyboard.press('Space')
        await expect(rows).toContainText([last.title, first.title, remote.title])
        await expect(toggle).toBeFocused()
        await expect(toggle).toBeInViewport()
        await expect(title).toHaveText(first.title)
        await expect(chip).toHaveAttribute('data-checklist-id', first.id)
        await expect(check).not.toBeChecked()
        await page.keyboard.press('ArrowLeft')
        await expect(title).toHaveText(last.title)
        await expect(detail).toHaveAttribute('aria-pressed', 'true')
        await detail.focus()
        await expect(toggle).toHaveCSS('opacity', '1')
        await capture('star')
        await detail.press('Enter')
        await expect(rows).toContainText([first.title, remote.title, last.title])
        await expect(detail).toBeFocused()
        await expect(title).toHaveText(last.title)
        await detail.press('ArrowRight')
        await expect(title).toHaveText(first.title)
        const saved = () => JSON.parse(readFileSync(join(mini.userDataDir, 'config.json'), 'utf8')).checklists[0].starred === true
        await star(remote.title).press('Enter')
        await expect.poll(saved, { timeout: 15000 }).toBe(true)
        await expect(rows.first()).toContainText(remote.title, { timeout: 20000 })
        await expect(star(remote.title)).toBeFocused()
        await capture('remote-star', remote.title)
        await expect(title).toHaveText(first.title)
        await pickChecklist(page, remote.title)
        await expect(detail).toHaveAttribute('aria-pressed', 'true')
        await detail.click()
        await expect.poll(saved, { timeout: 15000 }).toBe(false)
        await expect(rows.first()).toContainText(first.title, { timeout: 20000 })
        await expect(title).toHaveText(remote.title)
    }, { macSettings: { showHomeWorkspace: false } })
})

for (const edit of ['tag', 'title during an owner star', 'title', 'deadline']) {
    test(`T2051 keeps a remote ${edit} edit and the star`, async () => {
        await withTwoMacs(undefined, async ({ mac: { page }, miniCall }) => {
            const { id } = (await miniCall('POST', '/v1/checklists', { title: 'Trip', items: ['Tickets'] })).json.checklist
            const path = '/v1/checklists/' + id
            const read = async () => (await miniCall('GET', path)).json.checklist
            const chip = page.getByTestId('checklist-chip')
            await expect(chip).toHaveAttribute('data-checklist-id', id, { timeout: 40000 })
            await chip.click()
            const detail = page.getByTestId('checklist-detail')
            const star = detail.getByTestId('checklist-star')
            const add = detail.getByRole('button', { name: 'Add tag' })
            await expect(add).toBeEnabled()
            await expect(detail.getByTestId('checklist-add-input')).toBeFocused()
            if (edit === 'tag') {
                await add.click()
                const input = detail.getByLabel('Find or create a tag')
                await input.fill('summer')
                await star.click()
                await expect.poll(read).toMatchObject({ starred: true })
                await expect(input).toBeEnabled()
                await input.press('Enter')
                await expect.poll(read).toMatchObject({ tags: ['summer'], starred: true })
            } else if (edit === 'deadline') {
                await detail.getByTestId('checklist-set-due').click()
                await detail.getByTestId('checklist-due-input').fill('2027-06-01')
                await star.click()
                await expect.poll(read).toMatchObject({ due: '2027-06-01', starred: true })
            } else {
                await detail.getByTestId('checklist-title').dblclick()
                const input = detail.getByTestId('checklist-title-input')
                await input.fill('Family trip')
                if (edit === 'title') await star.click()
                else {
                    await miniCall('POST', path, { starred: true })
                    await expect(star).toHaveAttribute('aria-pressed', 'true', { timeout: 20000 })
                    await input.press('Enter')
                }
                await expect.poll(read).toMatchObject({ title: 'Family trip', starred: true })
            }
        })
    })
}
