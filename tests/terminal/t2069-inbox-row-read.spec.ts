import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { withTwoMacs } from './fixtures/two-macs'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'
import type { InboxRow } from '../../src/shared/sharedInbox'
import type { InboxRequest } from '../../src/shared/types'

test('T2069 reading one row keeps the chosen request and draft, even across Macs', async () => {
    await withTwoMacs(undefined, async ({ mac, miniCall, macCall, miniSession, macSession }) => {
        const { app, page } = mac
        const send = async (text: string, remote = false): Promise<string> => {
            const result = await (remote ? miniCall : macCall)('POST', '/v1/inbox', {
                sessionId: remote ? miniSession : macSession, kind: 'review', text
            })
            return result.json.request.id
        }
        for (const section of ['Sources', 'Credits', 'Contents', 'Figures']) await send('Proofread ' + section)
        await send('Review the new cover and check the caption before printing.')
        const next = await send('Check the index.')
        const other = await send('Check the title.')
        const far = await send('Check the proof.', true)
        const chosen = await send('Keep the introduction?')
        const bell = page.getByTestId('inbox-button').first()
        await expect(bell).toHaveAttribute('data-unread', '9', { timeout: 40000 })
        await bell.click()
        const row = (id: string) => page.locator(`[data-inbox-request="${id}"]`)
        const check = (id: string) => row(id).locator('..').getByRole('button', { name: 'Mark as read', exact: true })
        const input = page.locator('[data-inbox-page]').getByTestId('chat-composer')
        const draft = 'Keep the opening paragraph.'
        const studio = 'Illustration studio'
        await page.evaluate(name => window.api.updateRemoteHost('h-mini', { name }), studio)
        await expect(row(far).locator('[data-owner-mac]')).toHaveText(studio)
        await row(chosen).click()
        await input.fill(draft)
        const stillChosen = async () => {
            await expect(row(chosen)).toHaveAttribute('aria-pressed', 'true')
            await expect(page.locator(`[data-inbox-banner="${chosen}"]`)).toBeVisible()
            await expect(input).toHaveValue(draft)
        }
        await resizeMainWindow(app, 640, 800)
        await page.getByTestId('inbox-show-list').click()
        await expect(check(far)).toHaveAttribute('title', 'Mark as read')
        await expect(row(far).locator('button')).toHaveCount(0)
        await row(chosen).focus()
        await page.keyboard.press('ArrowDown')
        await expect(row(far)).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(check(far)).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(check(far)).toHaveCount(0)
        await expect(page.getByTestId('inbox-body')).toBeFocused()
        await page.keyboard.press('ArrowDown')
        await expect(row(other)).toBeFocused()
        await expect.poll(async () => (await miniCall('GET', '/v1/inbox?unread=1')).json.unreadCount, { timeout: 20000 }).toBe(0)
        await page.keyboard.press('Escape')
        await resizeMainWindow(app, 1440, 800)
        await stillChosen()
        await input.focus()
        await expect(input).toBeFocused()
        await check(other).click()
        await expect(check(other)).toHaveCount(0)
        await expect(input).toBeFocused()
        await stillChosen()
        await check(chosen).click()
        await expect(check(chosen)).toHaveCount(0)
        await expect(page.getByTestId('inbox-mark-read')).toHaveCount(0)
        await expect(input).toHaveValue(draft)
        await page.getByTestId('inbox-read-toggle').click()
        await stillChosen()
        await expect(row(next)).toHaveAttribute('data-read', 'false')
        await page.getByLabel("Which Mac's requests").selectOption('this')
        await expect(page.getByTestId('inbox-read-toggle')).toHaveText('Read (2)')
        await expect(row(chosen)).toHaveAttribute('data-read', 'true')
        const saved: InboxRequest[] = JSON.parse(fs.readFileSync(path.join(mac.userDataDir, 'config.json'), 'utf8')).inbox
        expect(saved.filter(r => r.readAt).map(r => r.id).sort()).toEqual([chosen, other].sort())

        const attempts = await failRead(app)
        await check(next).click()
        await expect(check(next)).toBeVisible()
        await clickInPlace(page)
        expect(await attempts()).toEqual([next, next])
        await stillChosen()
        await row(next).click()
        await page.getByTestId('inbox-mark-read').click()
        await expect.poll(attempts).toEqual([next, next, next])
        await expect(check(next)).toBeVisible()
        await expect(page.getByTestId('inbox-mark-read')).toBeVisible()
    })
})

async function failRead(app: LaunchResult['app']) {
    await app.evaluate(({ ipcMain }) => {
        const calls: string[] = []
        Object.assign(globalThis, { readAttempts: calls })
        ipcMain.removeHandler('mark-inbox-read')
        ipcMain.handle('mark-inbox-read', (_, id: string) => { calls.push(id) })
    })
    return () => app.evaluate(() => (globalThis as typeof globalThis & { readAttempts: string[] }).readAttempts)
}

async function withInbox(ids: string[], width: number, verify: (run: LaunchResult) => Promise<void>, sidebarX = 50) {
    const at = Date.now()
    const inbox: InboxRequest[] = ids.map((id, i) => ({
        id, text: id, sessionId: 'proofs', kind: 'review', client: 'proofreader',
        at: at - i, createdAt: at - i, readAt: id.startsWith('done') ? at : undefined
    }))
    const home = test.info().outputPath('home')
    fs.mkdirSync(home, { recursive: true })
    const run = await launchAppWithWorkspaces([{ id: 'publisher', name: 'Publisher', sessions: [{ id: 'proofs', name: 'Proofs', cliToolName: 'claude' }] }],
        { env: { HOME: home, CLIMANAGER_HOME: path.join(home, 'clim') }, settings: { showHomeWorkspace: false }, config: { inbox } })
    try {
        await resizeMainWindow(run.app, width, 800)
        await expect.poll(() => run.page.evaluate(() => innerWidth)).toBe(width)
        await run.page.getByTestId('inbox-button').first().click()
        if (width === 390) {
            const handle = run.page.locator('.glass-panel .cursor-col-resize').first()
            await handle.hover()
            await run.page.mouse.down()
            await run.page.mouse.move(sidebarX, 200, { steps: 8 })
            await run.page.mouse.up()
        }
        if (width <= 640) await run.page.getByTestId('inbox-show-list').click()
        await verify(run)
    } finally {
        await closeApp(run)
    }
}

async function shot(page: LaunchResult['page'], name: string) {
    const dir = process.env.T2069_SHOTS
    if (dir) await page.screenshot({
        path: path.join(dir, name + '.png'), scale: 'css',
        style: '[data-session-peek-tail] { visibility: hidden }',
        mask: [page.getByTestId('sidebar-workspace-list'), page.getByText('Active Ports:', { exact: true }).locator('../..')], maskColor: '#1e1e20'
    })
}

for (const width of [900, 640, 390]) {
    test(`T2069 a double-click at ${width}px checks one request even when the next check moves underneath`, async () => {
        await withInbox(['Cover design', 'Index', 'Title page', 'Credits', 'done'], width, async ({ page }) => {
            const body = page.getByTestId('inbox-body')
            const checks = body.getByRole('button', { name: 'Mark as read' })
            const rows = body.locator('[data-inbox-text]')
            const check = checks.nth(1)
            await check.click({ trial: true })
            const box = (await check.boundingBox())!
            const x = box.x + box.width / 2
            const y = box.y + box.height / 2
            await body.evaluate(el => {
                document.addEventListener('click', event => {
                    const target = (event.target as Element).closest('button')
                    const id = target?.previousElementSibling?.getAttribute('data-inbox-request')
                    el.dataset.clicks = (el.dataset.clicks ?? '') + `${id}:${event.detail}:${event.isTrusted} `
                }, true)
            })
            await page.mouse.dblclick(x, y, { delay: 100 })
            console.log('check clicks', width, await body.getAttribute('data-clicks'))
            await expect(body).toHaveAttribute('data-clicks', 'Index:1:true Title page:2:true ')
            await expect(rows).toHaveText(['Cover design', 'Title page', 'Credits'])
            await expect(page.getByTestId('inbox-read-toggle')).toHaveText('Read (2)')
            await expect(page.locator('[data-inbox-banner="Cover design"]')).toBeVisible()
            await page.waitForTimeout(900)
            await page.mouse.click(x, y)
            await expect(rows).toHaveText(['Cover design', 'Credits'])
            await page.getByTestId('inbox-read-toggle').click()
            await expect(page.getByTestId('inbox-read-list').locator('[data-inbox-text]')).toHaveText(['Index', 'Title page', 'done'])
            await expect(checks).toHaveCount(2)
            await clearInPlace(page, width)
            await expect(rows).toHaveText(['Cover design', 'Credits'])
        })
    })
}

async function clickInPlace(page: LaunchResult['page']) {
    await page.mouse.down()
    await page.mouse.up()
}

async function clearInPlace(page: LaunchResult['page'], width: number) {
    const clear = page.getByTestId('inbox-clear-read')
    const capture = width === 900 || width === 390
    const position = () => clear.evaluate(el => {
        const { left, top, right, bottom } = el.getBoundingClientRect()
        const first = document.querySelector('[data-testid="inbox-read-list"] [data-inbox-request]')!
        return [left, top, right, bottom, first.getBoundingClientRect().top]
    })
    await expect(clear).toHaveAttribute('title', 'Remove every read request — unread ones stay')
    if (capture) await shot(page, `inbox-${width}-normal`)
    await clear.hover()
    const before = await position()
    await clickInPlace(page)
    await expect(clear).toHaveText('Click again')
    const after = await position()
    console.log('Clear read edges and first read row y', width, JSON.stringify({ before, after }))
    expect(after).toEqual(before)
    await expect(clear).toHaveAccessibleName('Click again to clear')
    await expect(clear).toHaveAttribute('title', 'Click again to clear')
    if (capture) await shot(page, `inbox-${width}-confirm`)
    await page.waitForTimeout(800)
    await clickInPlace(page)
    await expect(page.getByTestId('inbox-read-toggle')).toHaveCount(0)
}

for (const width of [150, 200, 224, 256]) {
    test(`T2069 Clear read stays put for a second click in a ${width}px list`, async () => {
        await withInbox(['Cover', 'done'], 1440, async ({ page }) => {
            const body = page.getByTestId('inbox-body')
            await body.evaluate((el, w) => { el.style.width = w + 'px' }, width)
            await body.getByTestId('inbox-read-toggle').click()
            expect(await body.evaluate(el => el.clientWidth)).toBe(width)
            await clearInPlace(page, width)
            expect((await page.evaluate(() => window.api.getInbox())).map(r => r.id)).toEqual(['Cover'])
        })
    })
}

async function showInbox(app: LaunchResult['app'], rows: InboxRow[]) {
    await app.evaluate(({ BrowserWindow }, items) => BrowserWindow.getAllWindows()[0].webContents.send('inbox', items), rows)
}

test('T2069 when search disappears, clicking the old check position cannot delete read requests', async () => {
    await withInbox(['Cover', ...Array.from({ length: 7 }, (_, i) => 'done ' + i)], 1440, async ({ page, app }) => {
        const rows = await page.evaluate(() => window.api.getInbox())
        await showInbox(app, [...rows, { ...rows[0], id: 'old', readAt: Date.now() }])
        const find = page.getByLabel('Find in inbox')
        await expect(find).toBeVisible()
        const body = page.getByTestId('inbox-body')
        await body.getByRole('button', { name: 'Mark as read' }).hover({ position: { x: 14, y: 25 } })
        await showInbox(app, rows)
        await expect(find).toHaveCount(0)
        await clickInPlace(page)
        expect(await page.evaluate(() => window.api.getInbox())).toEqual(rows)
        await expect(body.getByTestId('inbox-read-toggle')).toHaveText('Read (7)')
    })
})

test('T2069 the other Mac reads while another tab is open and the old check position cannot clear requests', async () => {
    await withTwoMacs(undefined, async ({ mac: { page }, mini, miniCall, miniSession, macCall, macSession }) => {
        const remote = await miniCall('POST', '/v1/inbox', { sessionId: miniSession, kind: 'review', text: 'Index' })
        await macCall('POST', '/v1/inbox', { sessionId: macSession, kind: 'review', text: 'Cover' })
        const bell = page.getByTestId('inbox-button').first()
        await expect(bell).toHaveAttribute('data-unread', '2', { timeout: 40000 })
        await bell.click()
        const body = page.getByTestId('inbox-body')
        await expect(body.locator('[data-inbox-text]')).toHaveText(['Cover', 'Index'])
        const check = body.getByRole('button', { name: 'Mark as read' }).last()
        await check.hover()
        await page.keyboard.press('Escape')
        await expect(body).toHaveCount(0)
        await mini.page.evaluate(id => window.api.markInboxRead(id), remote.json.request.id)
        await expect(bell).toHaveAttribute('data-unread', '1', { timeout: 40000 })
        await bell.press('Enter')
        await expect(body.getByTestId('inbox-read-toggle')).toHaveText('Read (1)')
        await clickInPlace(page)
        expect((await page.evaluate(() => window.api.getInbox())).map(r => r.text)).toEqual(['Cover', 'Index'])
        await expect(body.getByTestId('inbox-read-toggle')).toHaveText('Read (1)')
    })
})

test('T2069 in a narrow drawer clicking where the last check was cannot clear requests', async () => {
    const ids = ['Cover', 'Index', ...Array.from({ length: 198 }, (_, i) => 'done' + i)]
    await withInbox(ids, 390, async ({ page }) => {
        const body = page.getByTestId('inbox-body')
        const fold = body.getByTestId('inbox-read-toggle')
        await expect(fold).toHaveText('Read (198)')
        const check = body.getByRole('button', { name: 'Mark as read' }).last()
        await check.hover({ position: { x: 6, y: 14 } })
        await page.evaluate(() => window.api.markInboxRead('Index'))
        await expect(fold).toHaveText('Read (199)')
        await clickInPlace(page)
        await expect(fold).toHaveText('Read (199)')
        expect(await page.evaluate(async () => (await window.api.getInbox()).length)).toBe(200)
    }, 143)
})

for (const width of [640, 1440]) {
    test(`T2069 a single click after the last unread row moves at ${width}px cannot clear the inbox`, async () => {
        await withInbox(['Index', 'done'], width, async ({ page }) => {
            const body = page.getByTestId('inbox-body')
            if (width === 640) {
                await page.keyboard.press('Escape')
                const sidebar = page.getByTestId('sidebar-header')
                await page.keyboard.press('Meta+b')
                await expect(sidebar).toHaveCount(0)
                await page.getByTestId('inbox-show-list').click()
                await body.getByRole('button', { name: 'Mark as read' }).hover()
                await page.keyboard.press('Meta+b')
                await expect(sidebar).toBeVisible()
            } else {
                await body.hover({ position: { x: 25, y: 48 } })
            }
            await page.evaluate(() => window.api.markInboxRead('Index'))
            await expect(body.getByTestId('inbox-read-toggle')).toHaveText('Read (2)')
            await clickInPlace(page)
            expect(await page.evaluate(async () => (await window.api.getInbox()).length)).toBe(2)
            await expect(body.getByTestId('inbox-read-toggle')).toHaveText('Read (2)')
        })
    })
}

test('T2069 Clear read ignores a double-click and held Enter, cancels on blur and expires in three seconds', async () => {
    await withInbox(['Cover', 'done'], 1440, async ({ page }) => {
        const clear = page.getByTestId('inbox-clear-read')
        const read = page.getByTestId('inbox-read-toggle')
        await clear.dblclick()
        await expect(clear).toHaveText('Click again')
        await read.focus()
        await expect(clear).toHaveText('Clear read')
        await clear.focus()
        await page.keyboard.down('Enter')
        await page.keyboard.down('Enter')
        await page.keyboard.up('Enter')
        await expect(clear).toHaveText('Click again')
        await expect(read).toHaveText('Read (1)')
        await expect(clear).toHaveText('Clear read', { timeout: 4500 })
        await clear.press('Enter')
        await expect(clear).toHaveText('Click again')
        await clear.press('Enter')
        await expect(read).toHaveCount(0)
        expect((await page.evaluate(() => window.api.getInbox())).map(r => r.id)).toEqual(['Cover'])
    })
})

test('T2069 a late Clear read timer cannot extend confirmation beyond three seconds', async () => {
    await withInbox(['Cover', 'done'], 1440, async ({ page }) => {
        const clear = page.getByTestId('inbox-clear-read')
        const ids = () => page.evaluate(async () => (await window.api.getInbox()).map(r => r.id))
        await page.evaluate(() => {
            const schedule = window.setTimeout.bind(window)
            window.setTimeout = ((run: TimerHandler, ms?: number, ...args: unknown[]) =>
                schedule(run, ms === 3000 ? 30_000 : ms, ...args)) as typeof window.setTimeout
        })
        await clear.click()
        await expect(clear).toHaveText('Click again')
        await page.waitForTimeout(3100)
        await expect(clear).toHaveText('Click again')
        await clear.click()
        expect(await ids()).toEqual(['Cover', 'done'])
        await expect(clear).toHaveText('Click again')
        await clear.click()
        await expect.poll(ids).toEqual(['Cover'])
    })
})

test('T2069 Clear read cancels when another Mac reads a request hidden by the filter', async () => {
    await withTwoMacs(undefined, async ({ mac: { page }, mini, macCall, macSession, miniCall, miniSession }) => {
        const local = await macCall('POST', '/v1/inbox', { sessionId: macSession, kind: 'review', text: 'Cover' })
        const remote = await miniCall('POST', '/v1/inbox', { sessionId: miniSession, kind: 'review', text: 'Index' })
        await page.evaluate(id => window.api.markInboxRead(id), local.json.request.id)
        const bell = page.getByTestId('inbox-button').first()
        await expect(bell).toHaveAttribute('data-unread', '1', { timeout: 40000 })
        await bell.click()
        await page.getByLabel("Which Mac's requests").selectOption('this')
        const clear = page.getByTestId('inbox-clear-read')
        await clear.click()
        await expect(clear).toHaveText('Click again')
        await mini.page.evaluate(id => window.api.markInboxRead(id), remote.json.request.id)
        await expect(bell).toHaveAttribute('data-unread', '0', { timeout: 40000 })
        expect(await clear.innerText()).toBe('Clear read')
        await clear.click()
        await expect(clear).toHaveText('Click again')
        expect(await page.evaluate(async () => (await window.api.getInbox()).length)).toBe(2)
    })
})

test('T2069 the first click after a wheel scroll reads the check now under the pointer', async () => {
    await withInbox(Array.from({ length: 24 }, (_, i) => 'Page ' + i), 1440, async ({ page }) => {
        const body = page.getByTestId('inbox-body')
        const checks = body.getByRole('button', { name: 'Mark as read' })
        await checks.first().hover()
        const first = (await checks.first().boundingBox())!
        const sixth = (await checks.nth(5).boundingBox())!
        await page.mouse.wheel(0, sixth.y - first.y)
        await expect.poll(() => body.evaluate(el => el.scrollTop)).toBe(sixth.y - first.y)
        await clickInPlace(page)
        expect((await page.evaluate(() => window.api.getInbox())).filter(r => r.readAt).map(r => r.id)).toEqual(['Page 5'])
    })
})

test('T2069 three separate clicks without moving the pointer check three successive requests', async () => {
    await withInbox(['Cover', 'Index', 'Credits'], 1440, async ({ page }) => {
        const body = page.getByTestId('inbox-body')
        await body.getByRole('button', { name: 'Mark as read' }).first().hover()
        for (let count = 1; count <= 3; count++) {
            await clickInPlace(page)
            await expect(body.getByTestId('inbox-read-toggle')).toHaveText(`Read (${count})`)
        }
        await expect(body.getByRole('button', { name: 'Mark as read' })).toHaveCount(0)
    })
})

test('T2069 double-clicking the last check cannot clear the read requests', async () => {
    await withInbox(['Cover', 'Index', 'done'], 1440, async ({ page }) => {
        const body = page.getByTestId('inbox-body')
        const composer = page.getByTestId('inbox-page').getByTestId('chat-composer')
        await composer.fill('Keep the blue cover')
        const check = body.getByRole('button', { name: 'Mark as read' }).last()
        await check.click({ trial: true })
        const box = (await check.boundingBox())!
        const x = box.x + box.width / 2
        const y = box.y + box.height / 2
        await page.mouse.dblclick(x, y, { delay: 100 })
        await expect(body.getByTestId('inbox-clear-read')).toHaveText('Clear read')
        await expect(composer).toBeFocused()
        await expect(page.getByTestId('inbox-read-toggle')).toHaveText('Read (2)')
        await expect(body.locator('[data-inbox-text]')).toHaveText(['Cover'])
        await expect(page.locator('[data-inbox-banner="Cover"]')).toBeVisible()
    })
})

test('T2069 a row followed by Unsent reply still opens the draft on the second click', async () => {
    await withInbox(['Cover', 'Index'], 1440, async ({ page }) => {
        await page.getByTestId('sidebar-view-menu').click()
        await page.locator('[data-view-tab="board"]').click()
        const turn = page.locator('[data-work-turn="proofs"][data-turn-kind="request"]').filter({ hasText: 'Cover' })
        await turn.locator('[data-work-turn-reply]').click()
        await turn.getByTestId('inbox-reply-input').fill('Use the blue cover')
        await page.locator('[data-page-tab="app:inbox"]').click()
        const body = page.getByTestId('inbox-body')
        await body.getByRole('button', { name: 'Mark as read' }).last().click()
        await expect(body.locator('[data-inbox-request="Index"]')).toHaveCount(0)
        const kept = body.getByTestId('inbox-reply-kept')
        const box = (await kept.boundingBox())!
        await page.mouse.click(box.x + 40, box.y - 2)
        await expect(body.locator('[data-inbox-request="Cover"]')).toBeFocused()
        await page.mouse.move(box.x + 40, box.y + 2)
        await page.mouse.down({ clickCount: 2 })
        await page.mouse.up({ clickCount: 2 })
        const reply = page.getByTestId('inbox-page').getByTestId('inbox-reply-input')
        await expect(reply).toBeFocused()
        await expect(reply).toHaveValue('Use the blue cover')
    })
})

test('T2069 checking the only visible unread request lets arrows enter the read list', async () => {
    await withInbox(['Cover', 'done Cover', ...Array.from({ length: 7 }, (_, i) => 'note' + i)], 1440, async ({ page }) => {
        await page.getByLabel('Find in inbox').fill('Cover')
        const body = page.getByTestId('inbox-body')
        await body.locator('[data-inbox-request="Cover"]').focus()
        await page.keyboard.press('Tab')
        await expect(body.getByRole('button', { name: 'Mark as read' })).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(body.getByTestId('inbox-read-list').locator('[data-inbox-text]')).toHaveText(['Cover', 'done Cover'])
        await expect(body).toBeFocused()
        await expect(body).toHaveCSS('outline-color', 'rgba(0, 0, 0, 0)')
        await page.keyboard.press('ArrowDown')
        await expect(body.locator('[data-inbox-request="Cover"]')).toBeFocused()
        await body.focus()
        await page.keyboard.press('ArrowUp')
        await expect(body.locator('[data-inbox-request="done Cover"]')).toBeFocused()
    })
})

test('T2069 after a failed keyboard check, pressing Enter again leaves the drawer and requests alone', async () => {
    await withInbox(['Cover', 'Index', 'Title'], 640, async ({ page, app }) => {
        const attempts = await failRead(app)
        const body = page.getByTestId('inbox-body')
        const check = body.getByRole('button', { name: 'Mark as read' }).nth(1)
        await check.press('Enter')
        await expect.poll(attempts).toEqual(['Index'])
        await page.keyboard.press('Enter')
        await expect(body).toBeFocused()
        await expect(body.locator('[data-read="false"] [data-inbox-text]')).toHaveText(['Cover', 'Index', 'Title'])
        await expect(page.locator('[data-inbox-banner="Cover"]')).toBeVisible()
        expect(await attempts()).toEqual(['Index'])
        await page.keyboard.press('ArrowDown')
        await expect(body.locator('[data-inbox-request="Index"]')).toBeFocused()
    })
})

test('T2069 keyboard checks focus the list even with Enter held and Down resumes at the checked position', async () => {
    await withInbox(['Cover', 'Index', 'Title', 'Credits'], 640, async ({ page }) => {
        const row = (id: string) => page.locator(`[data-inbox-request="${id}"]`)
        const body = page.getByTestId('inbox-body')
        const check = row('Index').locator('..').getByRole('button', { name: 'Mark as read' })
        await expect(check).toBeVisible()
        await expect(row('Cover')).toBeFocused()
        await page.keyboard.press('ArrowDown')
        await expect(row('Index')).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(check).toBeFocused()
        await page.keyboard.down('Enter')
        await expect(body).toBeFocused()
        await page.keyboard.down('Enter')
        await page.keyboard.up('Enter')
        await expect(row('Index')).toHaveCount(0)
        await expect(body).toBeFocused()
        await page.keyboard.press('ArrowDown')
        await expect(row('Title')).toBeFocused()
        await expect(page.getByTestId('inbox-read-toggle')).toHaveText('Read (1)')
        await page.keyboard.press('ArrowDown')
        await expect(row('Credits')).toBeFocused()
        await page.keyboard.press('Tab')
        await page.keyboard.press('Space')
        await expect(body).toBeFocused()
        await expect(row('Credits')).toHaveCount(0)
        await page.keyboard.press('ArrowDown')
        await expect(row('Title')).toBeFocused()
        await page.keyboard.press('ArrowUp')
        await expect(row('Cover')).toBeFocused()
        await expect(page.locator('[data-inbox-banner="Cover"]')).toBeVisible()
    })
})

test('T2069 search groups the matching read requests immediately and clearing removes all read requests', async () => {
    await withInbox(['Cover', 'done review', 'review', 'done elsewhere', ...Array.from({ length: 5 }, (_, i) => 'note' + i)], 1440, async ({ page }) => {
        const find = page.getByLabel('Find in inbox')
        const body = page.getByTestId('inbox-body')
        await body.getByRole('button', { name: 'Mark as read' }).first().hover()
        await find.fill('review')
        await expect(body.locator('[data-read="false"]')).toContainText('review')
        await clickInPlace(page)
        await expect(find).toBeFocused()
        await expect(page.getByTestId('inbox-read-toggle')).toHaveText('Read (2)')
        await expect(page.getByTestId('inbox-read-list').locator('[data-inbox-text]')).toHaveText(['done review', 'review'])
        await page.getByTestId('inbox-clear-read').click()
        await page.getByRole('button', { name: 'Click again to clear' }).click()
        await expect(body.getByText('No matching requests.')).toBeVisible()
        expect((await page.evaluate(() => window.api.getInbox())).length).toBe(6)
        await find.fill('')
        await expect(find).toHaveCount(0)
        await body.locator('[data-inbox-request="Cover"]').focus()
        await page.keyboard.press('ArrowDown')
        await expect(page.locator('[data-inbox-banner="note0"]')).toBeVisible()
    })
})

test('T2069 session and Mac names share the available width without covering the check', async () => {
    await withInbox(['Cover'], 640, async ({ page, app }) => {
        const [cover] = await page.evaluate(() => window.api.getInbox())
        const long = 'Cross-platform localization and release checklist for the December edition'
        const studio = 'Illustration and typesetting studio'
        const examples = [[long, 'mini'], ['Art', studio], [long, studio]].map(([sessionName, name], i) => ({
            ...cover, id: 'remote' + i, sessionId: 'elsewhere' + i, sessionName,
            owner: { id: name, name, direct: true, hostIds: [], reachable: true, older: false, asOf: null }
        }))
        await app.evaluate(({ BrowserWindow }, items) => BrowserWindow.getAllWindows()[0].webContents.send('inbox', items), [cover, ...examples])
        const body = page.getByTestId('inbox-body')
        await expect(body.locator('[data-owner-mac]')).toHaveCount(3)
        const sizes = await body.evaluate(async el => {
            const results = []
            const local = el.querySelector<HTMLElement>('[data-inbox-request="Cover"]')!
            const label = local.querySelector('.truncate')!
            const time = local.querySelector('span[title]')!
            el.style.overflowY = 'hidden'
            for (const width of [156, 179, 180, 223, 255, 256, 332]) {
                el.style.width = width + 'px'
                await new Promise(requestAnimationFrame)
                await new Promise(requestAnimationFrame)
                const clearTime = time.getBoundingClientRect().right <= local.nextElementSibling!.getBoundingClientRect().left
                results.push({ width, name: label.clientWidth, height: local.clientHeight, clear: width < 180 || (local.clientHeight === 52 && clearTime), readable: label.clientWidth >= label.scrollWidth })
                for (const owner of Array.from(el.querySelectorAll('[data-owner-mac]'))) {
                    const row = owner.closest('[data-inbox-request]')!
                    const box = row.nextElementSibling!.getBoundingClientRect()
                    const title = owner.previousElementSibling!
                    const labels = [title, owner, row.querySelector('span[title]:not([data-owner-mac])')!, row.querySelector('[data-inbox-text]')!]
                    const clear = labels.every(label => {
                        const rect = label.getBoundingClientRect()
                        return rect.top >= box.bottom || rect.right <= box.left
                    })
                    const readable = [title, owner].every(label => label.clientWidth >= Math.min(label.scrollWidth, 40))
                    results.push({ width: el.clientWidth, name: title.clientWidth, mac: owner.clientWidth, clear, readable })
                }
            }
            return results
        })
        console.log('row widths', JSON.stringify(sizes))
        expect(sizes.map(s => s.width)).toEqual([156, 179, 180, 223, 255, 256, 332].flatMap(w => [w, w, w, w]))
        expect(sizes.every(s => s.clear && s.readable)).toBe(true)
    })
})
