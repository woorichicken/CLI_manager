import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

test('T1902 group hooks in Settings, with another Mac at the IPC boundary', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t1902-')))
    const shots = process.env.T1902_SHOTS
    let ctx: LaunchResult | undefined
    try {
        for (const folder of ['workspace', '.climanager', '.claude']) fs.mkdirSync(path.join(home, folder))
        ctx = await launchAppWithWorkspaces([{ id: 'sample', name: 'Demo project', path: path.join(home, 'workspace'), sessions: [] }], {
            noTerminals: true, settings: { keepSessionsAcrossRestarts: false, showHomeWorkspace: false },
            env: { HOME: home, ZDOTDIR: home, CLIMANAGER_HOME: path.join(home, '.climanager'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CLIMANAGER_TEST_PTY_DAEMON: '0' }
        })
        const { app, page } = ctx
        const resize = async (width: number) => {
            await resizeMainWindow(app, width, 800)
            await page.waitForFunction((w) => innerWidth === w, width)
        }
        const shot = async (name: string, width = 1200) => {
            if (!shots) return
            await resize(width)
            await page.waitForTimeout(250)
            await page.screenshot({ path: path.join(shots, `${name}-${width}.png`), animations: 'disabled', scale: 'css' })
        }
        await resize(1200)
        await app.evaluate(({ ipcMain, BrowserWindow }) => {
            const stub = (channel: string, handler: (...args: any[]) => unknown) => {
                ipcMain.removeHandler(channel)
                ipcMain.handle(channel, (_, ...args) => handler(...args))
            }
            const macs = [{ id: 'studio', name: 'Studio' }, { id: 'book', name: 'MacBook' }, { id: 'mini', name: 'Mac mini' }]
            const createdBy = { what: 'added', via: 'api', by: 'reviewer', macId: 'studio', at: Date.now() }
            const hook = {
                id: 'review', name: 'Review notes', rev: 'r1', enabled: true, when: ['start', 'compact'], target: { all: true },
                text: 'Check the review guide before suggesting changes.', createdAt: createdBy.at, createdBy,
                change: { what: 'changed', via: 'app', macId: 'book', at: Date.now() - 120000 },
                macs: 'group', files: [], sessions: 0, added: { week: 0 }, canUndo: true, tooLong: false, leftOut: 0
            }
            const local = { ...hook, id: 'local', name: 'Release checklist', text: 'List the checks you ran and flag any skipped tests.', macs: 'local' }
            const state = { group: { id: 'g', me: 'studio', macs }, hooks: [] as any[], receiving: true }
            const calls: unknown[][] = []
            const update = (mode: string) => {
                const recovery = mode.startsWith('recovery')
                const count = mode === 'recovery-empty' ? 0 : 1
                state.group.me = recovery || mode === 'owner' ? 'studio' : 'book'
                Object.assign(state, {
                    problem: recovery ? 'The shared hook list on this Mac needs your review.' : undefined,
                    recovery: recovery ? { token: mode, count } : undefined
                })
                const offline = mode === 'muted'
                const received = { ...hook, ownerId: 'studio', offline, muted: offline, checkedAt: Date.now() - 7200000,
                    ...(offline ? {} : { text: hook.text + ' @~/notes/review.md', files: [{ path: '~/notes/review.md', problem: 'is not there' }] }) }
                state.hooks = mode === 'owner' ? [{ ...hook, delivery: macs.map(({ id }, i) => ({ id, status: ['Added', 'Waiting', 'Update needed'][i] })) }] : [received, local]
                if (recovery) state.hooks = count ? [hook, local] : [local]
                if (mode === 'conflict') Object.assign(state.hooks[0], { rev: 'r2', text: 'Updated elsewhere.', change: { ...hook.change, macId: 'studio' } })
                for (const win of BrowserWindow.getAllWindows()) win.webContents.send('text-hooks-changed')
            }
            Object.assign(globalThis, { hooksTest: { update, calls } })
            update('owner')
            stub('get-text-hooks', () => state)
            stub('resources-macs', () => ({ here: 'MacBook', others: [{ id: 'studio', name: 'Studio', hostIds: ['h'], reachable: true }] }))
            stub('get-other-mac-text-hooks', () => ({ ok: true, hooks: [hook, local], unread: 0 }))
            for (const channel of ['save-text-hook', 'remove-text-hook', 'undo-text-hook', 'mute-text-hook', 'receive-text-hooks', 'recover-text-hooks']) {
                stub(channel, (...args) => {
                    calls.push([channel, ...args])
                    if (channel === 'recover-text-hooks') update('owner')
                    if (channel === 'mute-text-hook') update(args[2] ? 'muted' : 'received')
                    return { ok: true, id: 'review' }
                })
            }
        })
        const mode = (name: string) => app.evaluate((_, key) => (globalThis as any).hooksTest.update(key), name)
        const last = () => app.evaluate(() => (globalThis as any).hooksTest.calls.at(-1))
        await page.keyboard.press('Meta+,')
        await page.getByTestId('settings-category-hooks').click()
        const row = page.locator('[data-text-hook="review"]')
        const receive = page.getByRole('switch', { name: 'Receive hooks from other Macs' })
        await expect(receive).toBeChecked({ timeout: 4000 })
        await expect(row).toContainText('Update needed')
        await shot('owner')
        await page.getByTestId('text-hook-new').click()
        await expect(page.getByLabel('All Macs in group')).toBeChecked()
        await page.getByTestId('text-hook-add-for').selectOption('all:all')
        await page.getByTestId('text-hook-text').fill('Check the review guide before suggesting changes.')
        await page.getByTestId('text-hook-name').fill('Review notes')
        await shot('after')
        await shot('after', 900)
        await page.getByLabel('Choose Macs').check()
        await page.getByLabel('MacBook', { exact: true }).check()
        await page.getByTestId('text-hook-name').focus()
        await shot('selected')
        await page.getByTestId('text-hook-save').click()
        await expect.poll(async () => (await last())?.slice(0, 3)).toMatchObject(['save-text-hook', null, { macs: ['studio', 'book'] }])
        await mode('received')
        await expect(row).toContainText('this file is not on this Mac')
        await expect(row).toContainText('reviewer (agent) on Studio')
        await expect(page.locator('[data-looked-at-hook="local"]')).toHaveCount(1)
        await expect(page.locator('[data-looked-at-hook="review"]')).toHaveCount(0)
        await shot('received')
        await shot('received', 900)
        await row.getByText('Turn off here').click()
        await expect.poll(last).toEqual(['mute-text-hook', 'review', 'studio', true])
        await expect(row.getByText('Turn off for all')).toBeDisabled()
        await expect(row).toContainText('Studio is off')
        await shot('muted')
        await row.getByText('Turn on here').click()
        await row.getByText('Turn off for all').click()
        await expect.poll(last).toEqual(['save-text-hook', 'review', { enabled: false }, 'studio', 'r1'])
        await row.getByRole('button', { name: 'Edit', exact: true }).click()
        await page.getByTestId('text-hook-text').fill('My draft')
        await mode('conflict')
        await expect(page.getByTestId('text-hook-save')).toBeDisabled()
        await expect(page.getByTestId('text-hook-text')).toHaveValue('My draft')
        await shot('conflict')
        await page.getByText('Review changes').click()
        await expect(page.getByTestId('text-hook-form')).toContainText('Updated elsewhere.')
        await page.getByRole('button', { name: 'Keep my edits' }).click()
        await expect(page.getByTestId('text-hook-text')).toHaveValue('My draft')
        await page.getByTestId('text-hook-save').click()
        await expect.poll(last).toEqual(['save-text-hook', 'review', { text: 'My draft' }, 'studio', 'r2'])
        await page.locator('[data-text-hook="local"] [data-text-hook-open]').click()
        await expect(page.getByLabel('This Mac only')).toBeChecked()
        await page.getByTestId('text-hook-back').click()
        const recover = page.getByRole('button', { name: 'Use the list on this Mac' })
        const confirmation = page.getByTestId('text-hooks-recovery')
        await expect(recover).toHaveCount(0)
        await mode('recovery-empty')
        await expect(recover).toBeVisible({ timeout: 3000 })
        const before = await last()
        await recover.click()
        await expect(confirmation).toContainText('Remove all copies')
        await confirmation.getByRole('button', { name: 'Cancel' }).click()
        await recover.click()
        await mode('recovery-list')
        await expect(recover).toBeVisible()
        expect(await last()).toEqual(before)
        await recover.click()
        await expect(confirmation).toContainText('1 shared hook')
        await shot('recovery')
        await shot('recovery', 900)
        await confirmation.getByRole('button', { name: 'Use this list' }).click()
        await expect.poll(last).toEqual(['recover-text-hooks', 'recovery-list'])
        await expect(confirmation).toHaveCount(0)
        await receive.click()
        await expect.poll(last).toEqual(['receive-text-hooks', false])
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})
