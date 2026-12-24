import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { entry, withMacs } from './fixtures/group-macs'

/**
 * T1002 — decision 0035 slice 1 in three real apps that already list each other: one press on the MacBook makes them a
 * group on all three, a Mac that is off is told later, and no key, ssh file or Remote hosts entry changes.
 * `T1002_SHOTS=<folder>` keeps the screens (1200×800).
 */

const shots = process.env.T1002_SHOTS
async function shot(page: Page, name: string): Promise<void> {
    if (!shots) return
    fs.mkdirSync(shots, { recursive: true })
    await page.screenshot({ path: path.join(shots, `${name}.png`) })
}

test('T1002 the Macs already registered become one group', async () => {
    test.setTimeout(240_000)
    const work = { claudeAccount: { mode: 'fixed', name: 'work' }, defaultCwd: '~/proj' }
    const client = { id: 'h-office-client', name: 'Office mini (client)', claudeAccount: { mode: 'fixed', name: 'client' } }
    await withMacs({
        MacBook: { remoteHosts: [entry('Office mini', work), entry('Office mini', client), entry('June mini'), entry('Spark', { target: 'spark-host', runsCliManager: undefined })] },
        'Office mini': { remoteHosts: [entry('MacBook'), entry('June mini')] },
        'June mini': { remoteHosts: [entry('MacBook'), entry('Office mini')] }
    }, async ({ MacBook, 'Office mini': office, 'June mini': june }) => {
        const all = [MacBook, office, june]
        const { page } = MacBook.ctx
        const groupId = async (mac: typeof MacBook): Promise<string | undefined> => (await mac.call('GET', '/v1/group')).json.group?.id
        const listed = JSON.stringify(MacBook.config().remoteHosts)
        const homes = all.map((mac) => fs.readdirSync(mac.box.home).filter((name) => name === '.ssh'))
        expect(homes).toEqual([[], [], []])

        await page.locator('button[title^="Settings"]').first().click()
        await page.getByRole('button', { name: 'Remote hosts' }).click()
        const mine = page.getByTestId('my-macs')
        const offer = page.getByTestId('mac-group-offer')
        await expect(offer).toContainText('MacBook, Office mini and June mini already reach each other', { timeout: 60_000 })
        await expect(offer).toContainText('Office mini is listed here under two names. It counts as one Mac')
        await expect(offer).toContainText('No key or ssh file is changed.')
        await shot(page, 'first')
        for (const mac of all) expect(await groupId(mac), mac.name).toBeUndefined()

        // off when it is confirmed: the others are a group, and it hears of it later
        june.unreachable(true)
        await expect(offer).toContainText('June mini is off and hears of it when it is on.', { timeout: 60_000 })
        await page.getByTestId('mac-group-confirm').click()
        const row = (name: string) => mine.locator('li[data-group-mac]').filter({ has: page.locator('[data-group-mac-name]', { hasText: new RegExp(`^${name}$`) }) })
        await expect(row('MacBook')).toContainText('This Mac')
        await expect(row('June mini').locator('[data-group-mac-chip]')).toHaveText(/^Off/, { timeout: 30_000 })
        await expect(row('June mini')).toContainText('Has not been told about')
        await expect.poll(() => groupId(office), { timeout: 30_000 }).toBe(await groupId(MacBook))
        await shot(page, 'off')
        expect(await groupId(june)).toBeUndefined()

        june.unreachable(false)
        await expect.poll(() => groupId(june), { timeout: 60_000 }).toBe(await groupId(MacBook))
        for (const name of ['Office mini', 'June mini']) await expect(row(name).locator('[data-group-mac-chip]')).toHaveText('Registered both ways', { timeout: 30_000 })
        await expect(row('Office mini').locator('[data-group-mac-names]')).toHaveText('Two names here: Office mini · Claude: work|Office mini (client) · Claude: client')
        await page.getByText('Remote hosts', { exact: true }).last().scrollIntoViewIfNeeded()
        await shot(page, 'list')

        // the server is by itself, as before; the Macs of the group are not in that list
        const others = page.getByTestId('remote-hosts-list').locator('li[data-remote-host]')
        await expect(others).toHaveCount(1)
        await expect(others).toContainText('Spark')
        await others.scrollIntoViewIfNeeded()
        await shot(page, 'list-below')

        expect(JSON.stringify(MacBook.config().remoteHosts)).toBe(listed)
        for (const mac of all) {
            expect(fs.existsSync(path.join(mac.box.home, '.ssh')), mac.name).toBe(false)
            expect((await mac.call('GET', '/v1/group')).json.group.rows.map((r: { name: string }) => r.name).sort()).toEqual(['June mini', 'MacBook', 'Office mini'])
        }

        // the host calls never take a member out in passing
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect((await MacBook.call(method, '/v1/group', { id: 'x', rows: [] })).status, method).toBe(404)
        const member = `/v1/hosts/${encodeURIComponent('June mini')}`
        expect((await MacBook.call('DELETE', member)).json.error.code).toBe('in_group')
        expect((await MacBook.call('POST', member, { enabled: false })).json.error.code).toBe('in_group')
        expect((await MacBook.call('POST', member, { target: 'elsewhere' })).json.error.code).toBe('in_group')
        expect((await MacBook.call('POST', member, { defaultCwd: '~/work' })).status).toBe(200)
        expect((await MacBook.call('DELETE', '/v1/hosts/Spark')).status).toBe(200)

        // Edit keeps the entry a member's; a notice goes to the whole group
        await row('Office mini').getByTestId('group-mac-edit').nth(1).click()
        await expect(page.getByTestId('remote-host-name')).toHaveValue('Office mini (client)')
        await expect(page.getByTestId('remote-host-runs-cli-manager')).toHaveCount(0)
        await page.getByTestId('remote-host-save').click()
        expect(MacBook.config().remoteHosts.find((host: { id: string }) => host.id === 'h-office-client')).toMatchObject({ runsCliManager: true, claudeAccount: { name: 'client' } })
        const posted = await MacBook.call('POST', '/v1/notices', { text: 'hello', to: { all: true }, days: 1 })
        expect(posted.status, JSON.stringify(posted.json)).toBe(201)
        for (const mac of [office, june]) {
            await expect.poll(async () => (await mac.call('GET', '/v1/notices')).json.notices.map((n: { text: string }) => n.text), { timeout: 30_000 }).toEqual(['hello'])
        }
        await page.keyboard.press('Escape')
        await page.locator('[data-notices-button], button[title^="Notices"]').first().click()
        await page.getByRole('button', { name: /New notice/ }).click()
        await expect(page.locator('[data-notice-mac="all"]')).toHaveText('Whole group')

        // the API takes one out and in again, and the open window follows
        await page.keyboard.press('Escape')
        await page.locator('button[title^="Settings"]').first().click()
        await page.getByRole('button', { name: 'Remote hosts' }).click()
        await expect(row('June mini')).toBeVisible()
        const one = `/v1/group/macs/${encodeURIComponent('June mini')}`
        const { plan } = (await MacBook.call('GET', `${one}/removal`)).json
        expect(plan).toMatchObject({ name: 'June mini', from: ['MacBook', 'Office mini'], madeLogins: false })
        expect((await MacBook.call('GET', '/v1/group')).json.members).toHaveLength(2)
        expect(plan.effects.join(' ')).toContain('also ones the person added')
        // meant as «only look», and passed on by another Mac: nothing goes
        expect((await MacBook.call('DELETE', `${one}?dryRun=true`)).status).toBe(400)
        expect((await MacBook.call('DELETE', one, { dry_run: true })).status).toBe(400)
        const through = `/v1/hosts/${encodeURIComponent('Office mini')}/api`
        expect((await MacBook.call('GET', `${through}/v1/group`)).json.members).toHaveLength(2)
        for (const [method, path, body] of [['DELETE', one, undefined], ['POST', '/v1/group/macs', { macs: ['June mini'] }]] as const) {
            const answer = await MacBook.call(method, through + path, body)
            expect([answer.status, answer.json.error?.code], method).toEqual([403, 'forwarded_call'])
        }
        expect((await MacBook.call('POST', '/v1/group/macs', { macs: ['June mini'] })).json).toMatchObject({ added: [], already: ['June mini'] })
        expect((await MacBook.call('GET', '/v1/group')).json.members).toHaveLength(2)
        expect((await MacBook.call('DELETE', one)).json).toEqual({ removed: true, plan })
        await expect(row('June mini')).toHaveCount(0)
        await expect.poll(() => groupId(june), { timeout: 60_000 }).toBeUndefined()
        await expect.poll(async () => (await office.call('GET', '/v1/group')).json.members.map((mac: { name: string }) => mac.name), { timeout: 60_000 }).toEqual(['MacBook'])
        await shot(page, 'api-removed')
    })
})
