import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { entry, withSshMacs } from './fixtures/group-macs'
import { keygen, ownLogin } from './fixtures/ssh-box'

/**
 * T1004 — decision 0035 slice 2 in real apps over real ssh, one throwaway sshd per Mac: «Add a Mac» signs in once in a
 * terminal of the window, says what will change, changes nothing before «Add», and then all three open each other.
 * `T1004_SHOTS=<folder>` keeps the screens (1200×800).
 */

const shots = process.env.T1004_SHOTS
async function shot(page: Page, name: string): Promise<void> {
    if (!shots) return
    fs.mkdirSync(shots, { recursive: true })
    await page.screenshot({ path: path.join(shots, `${name}.png`) })
}
const SECRET = 'open sesame 1004'

test('T1004 a new Mac is signed in to once, and registered on all', async () => {
    test.setTimeout(240_000)
    await withSshMacs({
        MacBook: { remoteHosts: [entry('Office mini', { target: 'office', claudeAccount: { mode: 'fixed', name: 'work' } })] },
        'Office mini': { remoteHosts: [entry('MacBook', { target: 'macbook' })] },
        Studio: {}
    }, (boxes) => {
        ownLogin(boxes.MacBook, boxes['Office mini'], { alias: 'office' })
        ownLogin(boxes['Office mini'], boxes.MacBook, { alias: 'macbook' })
        // what the person signs in with: a key ssh has to ask a secret for, at a host it has not seen
        const key = path.join(boxes.MacBook.home, '.ssh', 'id_locked')
        keygen(key, SECRET)
        ownLogin(boxes.MacBook, boxes.Studio, { alias: 'studio-net', keyFile: key, known: false })
        // a startup file there that prints
        fs.writeFileSync(path.join(boxes.Studio.home, '.zshenv'), 'echo "welcome to Studio"\n')
    }, async ({ MacBook, 'Office mini': office, Studio }) => {
        const all = [MacBook, office, Studio]
        const keysOf = (mac: typeof MacBook): string => fs.readFileSync(mac.box.keysFile, 'utf8')
        const before = all.map(keysOf)
        const known = fs.readFileSync(path.join(MacBook.box.home, '.ssh', 'known_hosts'), 'utf8')
        const open = async (page: Page): Promise<void> => {
            await page.locator('button[title^="Settings"]').first().click()
            await page.getByRole('button', { name: 'Remote hosts' }).click()
        }
        const { page } = MacBook.ctx
        await open(page)
        await expect(page.getByTestId('mac-group-offer')).toContainText('No key or ssh file is changed.', { timeout: 60_000 })
        await page.getByTestId('mac-group-confirm').click()
        const row = (on: Page, name: string) => on.getByTestId('my-macs').locator('li[data-group-mac]').filter({ has: on.locator('[data-group-mac-name]', { hasText: new RegExp(`^${name}$`) }) })
        await expect(row(page, 'Office mini').locator('[data-group-mac-chip]')).toHaveText('Registered both ways', { timeout: 60_000 })
        expect(all.map(keysOf)).toEqual(before)

        // nobody has opened Settings on the new Mac: what it says of itself is there all the same
        const said = path.join(Studio.box.groupDir, 'info.json')
        await expect.poll(() => (fs.existsSync(said) ? JSON.parse(fs.readFileSync(said, 'utf8')).mac.reach?.hosts : null), { timeout: 20_000 }).toEqual(['127.0.0.1'])
        // the new Mac shows its address and the fingerprint ssh will ask about
        await open(Studio.ctx.page)
        const address = Studio.ctx.page.getByTestId('this-mac-address')
        await expect(address).toContainText('@127.0.0.1', { timeout: 30_000 })
        const fingerprint = /SHA256:\S+/.exec((await address.textContent())!)![0]
        await shot(Studio.ctx.page, 'new-mac')

        await page.getByTestId('add-mac').click()
        await page.getByTestId('add-mac-address').fill('nobody@127.0.0.1:1')
        await page.getByTestId('add-mac-continue').click()
        await expect(page.getByTestId('add-mac-error')).toContainText('Could not reach', { timeout: 30_000 })
        await expect(page.getByTestId('add-mac-dialog')).toContainText('No «Remote Login»?')
        await page.getByTestId('add-mac-address').fill('studio-net')
        await page.getByTestId('add-mac-continue').click()
        const terminal = page.getByTestId('add-mac-terminal')
        await expect(terminal).toContainText('yes/no', { timeout: 30_000 })
        // the fingerprint is there to be compared: none of it is cut off
        const [outer, inner] = await Promise.all([terminal.boundingBox(), terminal.locator('.xterm-screen').boundingBox()])
        expect(inner!.x + inner!.width).toBeLessThanOrEqual(outer!.x + outer!.width)
        expect((await terminal.locator('.xterm-rows').innerText()).replace(/\s+/g, '')).toContain(fingerprint)
        await page.keyboard.type('yes\r')
        await expect(terminal).toContainText('passphrase', { timeout: 30_000 })
        await shot(page, 'signin')
        // wrong three times: ssh ends, and Continue asks again
        for (let i = 0; i < 3; i++) {
            await expect.poll(async () => ((await terminal.locator('.xterm-rows').innerText()).match(/passphrase/g) ?? []).length, { timeout: 15_000 }).toBeGreaterThan(i)
            await page.keyboard.type('not this\r')
        }
        await expect(page.getByTestId('add-mac-not-in')).toBeVisible({ timeout: 30_000 })
        await page.getByTestId('add-mac-continue').click()
        await expect(terminal).toContainText('passphrase', { timeout: 30_000 })
        await page.keyboard.type(`${SECRET}\r`)
        await expect(page.getByTestId('add-mac-dialog')).toHaveAttribute('data-step', 'confirm', { timeout: 30_000 })
        await expect(page.getByTestId('add-mac-who')).toHaveText('MacBook, Office mini and Studio will be able to open each other\'s terminals as you, and share notices, jobs, checklists, loops and the inbox.')
        await expect(page.getByTestId('add-mac-changes')).toContainText('~/.ssh/authorized_keys on Studio gets 2 lines, on MacBook and Office mini 1 line each — marked climanager-group. Your own lines are not touched.')
        await expect(page.getByTestId('add-mac-facts')).toContainText(fingerprint)
        await shot(page, 'confirm')
        // nothing is changed before the button
        expect(all.map(keysOf)).toEqual(before)
        expect((await MacBook.call('GET', '/v1/group')).json.group.rows).toHaveLength(2)

        await page.getByTestId('add-mac-confirm').click()
        await expect(page.getByTestId('add-mac-dialog')).toHaveCount(0)
        for (const name of ['Office mini', 'Studio']) await expect(row(page, name).locator('[data-group-mac-chip]')).toHaveText('Registered both ways', { timeout: 90_000 })
        for (const name of ['Office mini', 'MacBook']) await expect(row(Studio.ctx.page, name).locator('[data-group-mac-chip]')).toHaveText('Registered both ways', { timeout: 60_000 })
        await row(page, 'Studio').scrollIntoViewIfNeeded()
        await shot(page, 'added')

        const ours = (mac: typeof MacBook): number => keysOf(mac).split('\n').filter((line) => line.startsWith('restrict,pty,command=')).length
        expect(all.map(ours)).toEqual([1, 1, 2])
        all.forEach((mac, index) => expect(keysOf(mac).startsWith(before[index]), mac.name).toBe(true))
        expect(fs.readFileSync(path.join(MacBook.box.home, '.ssh', 'known_hosts'), 'utf8')).toBe(known)
        expect(Studio.config().remoteHosts.map((host: any) => [host.name, host.claudeAccount?.name]).sort()).toEqual([['MacBook', undefined], ['Office mini', 'work']])
        expect(Studio.config().sessionsFromOtherMacs.enabled).toBe(true)

        // what was typed is in no file of any of them, and no private key left its Mac
        for (const mac of all) {
            const grep = (text: string): string => { try { return execFileSync('/usr/bin/grep', ['-rlF', text, mac.box.home, mac.ctx.userDataDir], { encoding: 'utf8' }) } catch { return '' } }
            expect(grep(SECRET), mac.name).toBe('')
        }
        // and what a group shares goes to the new one as well
        const posted = await Studio.call('POST', '/v1/notices', { text: 'from the new Mac', to: { all: true }, days: 1 })
        expect(posted.status, JSON.stringify(posted.json)).toBe(201)
        for (const mac of [MacBook, office]) await expect.poll(async () => (await mac.call('GET', '/v1/notices')).json.notices.length, { timeout: 40_000 }).toBe(1)
    })
})
