import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { entry, withSshMacs } from './fixtures/group-macs'
import { ownLogin, sshRun } from './fixtures/ssh-box'
import { withTwoMacs } from './fixtures/two-macs'
import { closeApp } from './helpers'
import { groupAlias } from '../../src/shared/macGroup'

/**
 * T1006 — decision 0035 slice 3 in real apps. Over real ssh: «Remove from group…» names what goes and the key that stays,
 * then the Mac has no way in. With the terminal daemons of two apps: what runs on it leaves the list and runs on.
 * `T1006_SHOTS=<folder>` keeps the screens (1200×800); `T1006_OLD_APP_ROOT=<a build from before decision 0035>` adds a Mac
 * with that app.
 */

const shots = process.env.T1006_SHOTS
async function shot(page: Page, name: string): Promise<void> {
    if (!shots) return
    fs.mkdirSync(shots, { recursive: true })
    await page.screenshot({ path: path.join(shots, `${name}.png`) })
}
const openMyMacs = async (page: Page): Promise<void> => {
    await page.locator('button[title^="Settings"]').first().click()
    await page.getByRole('button', { name: 'Remote hosts' }).click()
}
const row = (page: Page, name: string) => page.getByTestId('my-macs').locator('li[data-group-mac]').filter({ has: page.locator('[data-group-mac-name]', { hasText: new RegExp(`^${name}$`) }) })

test('T1006 a Mac taken out has no way in, and what the person set up stays', async () => {
    test.setTimeout(240_000)
    await withSshMacs({
        MacBook: { remoteHosts: [entry('Office mini', { target: 'office' }), entry('Studio', { target: 'studio' })] },
        'Office mini': { remoteHosts: [entry('MacBook', { target: 'macbook' })] },
        Studio: {}
    }, (boxes) => {
        ownLogin(boxes.MacBook, boxes['Office mini'], { alias: 'office' })
        ownLogin(boxes.MacBook, boxes.Studio, { alias: 'studio' })
        ownLogin(boxes['Office mini'], boxes.MacBook, { alias: 'macbook' })
    }, async ({ MacBook, 'Office mini': office, Studio }) => {
        const { page } = MacBook.ctx
        const before = [MacBook, office, Studio].map((mac) => fs.readFileSync(mac.box.keysFile, 'utf8'))
        await openMyMacs(page)
        const offer = page.getByTestId('mac-group-offer')
        await expect(offer).toContainText('Studio cannot open MacBook yet', { timeout: 60_000 })
        await expect(offer).toContainText('a line marked climanager-group in ~/.ssh/authorized_keys')
        await page.getByTestId('mac-group-confirm').click()
        for (const name of ['Office mini', 'Studio']) await expect(row(page, name).locator('[data-group-mac-chip]')).toHaveText('Registered both ways', { timeout: 90_000 })
        const ids = Object.fromEntries((await MacBook.call('GET', '/v1/group')).json.group.rows.map((entry: { name: string; id: string }) => [entry.name, entry.id])) as Record<string, string>
        const signIn = (from: typeof MacBook, to: string): string => sshRun(from.box, ['-F', path.join(from.box.groupDir, 'config'), groupAlias(ids[to]), 'echo in']).text
        expect(signIn(Studio, 'MacBook')).toBe('in')
        expect(signIn(office, 'Studio')).toBe('in')

        await row(page, 'Studio').getByTestId('group-mac-remove').click()
        const dialog = page.getByTestId('remove-mac-dialog')
        await expect(dialog.getByTestId('remove-mac-what')).toContainText('It is taken off on MacBook and Office mini, and they are taken off there.')
        await expect(dialog).toContainText('MacBook can still sign in there the same way.')
        await page.keyboard.press('Escape')
        await expect(dialog).toHaveCount(0)
        expect((await MacBook.call('GET', '/v1/group')).json.group.rows).toHaveLength(3)
        await row(page, 'Office mini').getByTestId('group-mac-remove').click()
        await expect(dialog.getByTestId('remove-mac-own-key')).toContainText('Office mini can still sign in on MacBook with a key you added yourself (~/.ssh/authorized_keys). CLI Manager leaves that one.')
        await shot(page, 'remove')
        await dialog.getByRole('button', { name: 'Cancel' }).click()

        await row(page, 'Studio').getByTestId('group-mac-remove').click()
        await page.getByTestId('remove-mac-confirm').click()
        await expect(row(page, 'Studio')).toHaveCount(0)
        await expect.poll(async () => (await Studio.call('GET', '/v1/group')).json.group, { timeout: 60_000 }).toBeNull()
        await expect.poll(() => [MacBook, office, Studio].map((mac) => fs.readFileSync(mac.box.keysFile, 'utf8')), { timeout: 60_000 }).toEqual(before)
        expect(signIn(Studio, 'MacBook')).not.toBe('in')
        expect(signIn(office, 'Studio')).not.toBe('in')
        await expect.poll(() => [MacBook, office, Studio].map((mac) => mac.config().remoteHosts.map((host: { name: string }) => host.name)), { timeout: 30_000 }).toEqual([['Office mini'], ['MacBook'], []])
        await expect(page.locator('[data-leaving-mac]')).toHaveCount(0, { timeout: 60_000 })
        await expect(row(page, 'Office mini').locator('[data-group-mac-chip]')).toHaveText('Registered both ways', { timeout: 30_000 })
    })
})

test('T1006 taken in again and out again, it hears at once', async () => {
    test.setTimeout(240_000)
    await withSshMacs({ MacBook: {}, Studio: {} }, (boxes) => ownLogin(boxes.MacBook, boxes.Studio, { alias: 'studio' }), async ({ MacBook, Studio }) => {
        const { page } = MacBook.ctx
        const macs = [MacBook, Studio]
        // the MacBook has no such file at first
        const keys = (): string[] => macs.map((mac) => (fs.existsSync(mac.box.keysFile) ? fs.readFileSync(mac.box.keysFile, 'utf8') : ''))
        const before = keys()
        await openMyMacs(page)
        for (const time of ['first', 'second']) {
            await page.getByTestId('add-mac').click()
            await page.getByTestId('add-mac-address').fill('studio')
            await page.getByTestId('add-mac-continue').click()
            await page.getByTestId('add-mac-confirm').click({ timeout: 30_000 })
            await expect(row(page, 'Studio').locator('[data-group-mac-chip]')).toHaveText('Registered both ways', { timeout: 60_000 })
            await row(page, 'Studio').getByTestId('group-mac-remove').click()
            await page.getByTestId('remove-mac-confirm').click()
            await expect(row(page, 'Studio')).toHaveCount(0)
            await expect.poll(async () => (await Studio.call('GET', '/v1/group')).json.group, { timeout: 20_000, message: time }).toBeNull()
            await expect.poll(keys, { timeout: 20_000, message: time }).toEqual(before)
            await expect(page.locator('[data-leaving-mac]'), time).toHaveCount(0, { timeout: 30_000 })
        }
    })
})

test('T1006 the sessions on it leave the list and run on', async () => {
    test.setTimeout(240_000)
    await withTwoMacs(undefined, async ({ mac, macCall, miniCall, miniSession }) => {
        const listed = async (call: typeof macCall): Promise<string[]> => (await call('GET', '/v1/sessions?scope=all')).json.map((session: { id: string }) => session.id)
        // one that the MacBook opened there
        const opened = await macCall('POST', '/v1/sessions', { workspaceId: 'ws-mac', host: 'Mini', name: 'Opened from the MacBook', command: 'echo ready; exec cat' })
        expect(opened.status, JSON.stringify(opened.json)).toBe(200)
        const mine = opened.json.session.id as string
        await expect.poll(() => listed(miniCall), { timeout: 40_000 }).toContain(mine)

        const { page } = mac
        await openMyMacs(page)
        await expect(page.getByTestId('mac-group-confirm')).toBeEnabled({ timeout: 60_000 })
        await page.getByTestId('mac-group-confirm').click()
        await row(page, 'Mini').getByTestId('group-mac-remove').click()
        await expect(page.getByTestId('remove-mac-what')).toContainText('Both of its names here go.')
        await page.getByTestId('remove-mac-confirm').click()
        await expect.poll(async () => (await macCall('GET', '/v1/hosts')).json.hosts, { timeout: 30_000 }).toEqual([])
        const here = await listed(macCall)
        expect(here).not.toContain(mine)
        expect(here).not.toContain(miniSession)
        // long enough for an end that was sent to arrive
        await page.waitForTimeout(3_000)
        for (const id of [mine, miniSession]) {
            const state = (await miniCall('GET', `/v1/sessions/${id}`)).json
            expect(state.session?.state ?? state.state, id).not.toBe('exited')
        }
        await miniCall('POST', `/v1/sessions/${mine}/input`, { text: 'still here' })
        await expect.poll(async () => JSON.stringify((await miniCall('GET', `/v1/sessions/${mine}/output`)).json), { timeout: 20_000 }).toContain('still here')
        await expect.poll(async () => (await miniCall('GET', '/v1/group')).json.group, { timeout: 30_000 }).toBeNull()
    })
})

test('T1006 a Mac is added while one is off and one has an older app: each row says what is left', async () => {
    test.setTimeout(240_000)
    const old = process.env.T1006_OLD_APP_ROOT
    const before = ['Office mini', 'June mini', ...(old ? ['Old Air'] : [])]
    const alias = (name: string): string => name.toLowerCase().replace(/ /g, '')
    await withSshMacs({
        MacBook: { remoteHosts: before.map((name) => entry(name, { target: alias(name) })) },
        'Office mini': { remoteHosts: ['MacBook', 'June mini'].map((name) => entry(name, { target: alias(name) })) },
        'June mini': { remoteHosts: ['MacBook', 'Office mini'].map((name) => entry(name, { target: alias(name) })) },
        ...(old ? { 'Old Air': { remoteHosts: [entry('MacBook', { target: 'macbook' })], appRoot: old } } : {}),
        Studio: {}
    }, (boxes) => {
        for (const from of ['MacBook', ...before]) for (const to of ['MacBook', ...before]) if (from !== to) ownLogin(boxes[from], boxes[to], { alias: alias(to) })
        ownLogin(boxes.MacBook, boxes.Studio, { alias: 'studio' })
    }, async (macs) => {
        const { page } = macs.MacBook.ctx
        await openMyMacs(page)
        const offer = page.getByTestId('mac-group-offer')
        await expect(offer.locator('input[type="checkbox"]')).toHaveCount(before.length, { timeout: 60_000 })
        await page.getByTestId('mac-group-confirm').click()
        await expect(row(page, 'June mini').locator('[data-group-mac-chip]')).toHaveText('Registered both ways', { timeout: 60_000 })
        if (old) await expect(row(page, 'Old Air').locator('[data-group-mac-chip]')).toHaveText('Update needed', { timeout: 30_000 })
        await closeApp(macs['June mini'].ctx)
        macs['June mini'].box.stop()
        await expect(row(page, 'June mini').locator('[data-group-mac-chip]')).toHaveText(/^Off/, { timeout: 60_000 })

        // a key of the person's opens it: nothing is asked
        await page.getByTestId('add-mac').click()
        await page.getByTestId('add-mac-address').fill('studio')
        await page.getByTestId('add-mac-continue').click()
        await expect(page.getByTestId('add-mac-facts')).toContainText('June mini', { timeout: 30_000 })
        await page.getByTestId('add-mac-confirm').click()
        await expect(row(page, 'Studio').locator('[data-group-mac-chip]')).toHaveText('Registering · 2 of 3', { timeout: 90_000 })
        await expect(row(page, 'Studio')).toContainText('June mini is off — it registers by itself when it is on.')
        await expect(row(page, 'June mini')).toContainText('Has not been told about Studio yet.')
        await row(page, 'Studio').scrollIntoViewIfNeeded()
        await shot(page, 'waiting')
        await row(page, before.at(-1)!).scrollIntoViewIfNeeded()
        await shot(page, 'waiting-below')
    })
})
