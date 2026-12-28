import { _electron as electron, expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { TEXT_HOOK_SCRIPT_NAME, textHookNamesIn } from '../../src/shared/textHooks'
import { entry, withMacs, type TestMac } from './fixtures/group-macs'
import { controlApi } from './fixtures/two-macs'
import { APP_ROOT } from './helpers'

/**
 * T1885 — two apps in a group: the one that got a hook is started again while the one that sent it is closed. What its
 * script gives is read before that Mac can be asked for anything. T1884 is every step of the start by itself.
 */

const FROM_STUDIO = { name: 'From Studio', text: 'Check before publishing', for: { all: true }, macs: 'group' }
const FROM_BOOK = { name: 'From Book', text: 'Read the notes first', for: { all: true }, macs: 'group' }

/** The hooks a conversation of that session gets now. */
function given(mac: TestMac, session: string): string[] {
    const settings = path.join(mac.box.home, '.claude', 'settings.json')
    const lines = fs.existsSync(settings) ? JSON.parse(fs.readFileSync(settings, 'utf8')).hooks?.SessionStart ?? [] : []
    if (!lines.length) return []
    const root = path.join(mac.box.home, '.climanager')
    const script = path.join(root, 'hooks', TEXT_HOOK_SCRIPT_NAME)
    return textHookNamesIn(execFileSync('/bin/sh', [script, 'compact'], { encoding: 'utf8', env: { HOME: mac.box.home, CLIMANAGER_HOME: root, CLIMANAGER_SESSION_ID: session, PATH: '/bin:/usr/bin' } })).sort()
}

/** The app quits and starts again on the same data; `edit` changes its config.json in between. */
async function startAgain(mac: TestMac, edit?: (config: Record<string, any>) => void): Promise<void> {
    const env = await mac.ctx.app.evaluate(() => ({ ...process.env }) as Record<string, string>)
    await mac.ctx.app.close()
    if (edit) {
        const config = mac.config()
        edit(config)
        fs.writeFileSync(path.join(mac.ctx.userDataDir, 'config.json'), JSON.stringify(config))
    }
    const app = await electron.launch({ args: [path.join(APP_ROOT, 'out/main/index.js')], env })
    mac.ctx = { ...mac.ctx, app, page: await app.firstWindow() }
    mac.call = await controlApi(path.join(mac.box.home, '.climanager'))
}

/** Studio and Book in a group, each with a hook for it; `session` is one of Book's. */
async function withHooks(run: (macs: { Studio: TestMac; Book: TestMac; session: string }) => Promise<void>): Promise<void> {
    const env = { CLIMANAGER_ALLOW_HOOK_INSTALL: '1', CLIMANAGER_TEST_REMOTE_BRIDGE: 'exit 3' }
    await withMacs({
        Studio: { remoteHosts: [entry('Book')], env },
        Book: { remoteHosts: [entry('Studio')], env }
    }, async ({ Studio, Book }) => {
        const { page } = Studio.ctx
        await page.keyboard.press('Meta+,')
        await page.getByRole('button', { name: 'Remote hosts' }).click()
        await page.getByTestId('mac-group-confirm').click({ timeout: 15_000 })
        await expect.poll(async () => (await Book.call('GET', '/v1/hooks')).json.group?.macs.length, { timeout: 15_000 }).toBe(2)
        for (const [mac, hook] of [[Studio, FROM_STUDIO], [Book, FROM_BOOK]] as const) {
            const created = await mac.call('POST', '/v1/hooks', hook)
            expect(created.status, JSON.stringify(created.json)).toBe(201)
        }
        const opened = await Book.call('POST', '/v1/sessions', { workspaceId: 'ws-book-host', name: 'Book lead' })
        expect(opened.status, JSON.stringify(opened.json)).toBe(200)
        const session = opened.json.session.id as string
        await expect.poll(() => given(Book, session), { timeout: 16_000 }).toEqual(['From Book', 'From Studio'])
        await run({ Studio, Book, session })
    })
}

test('T1885 the hooks of a group are there right after a restart, with the Mac that sent one closed, and go when this Mac left the group', async () => {
    await withHooks(async ({ Studio, Book, session }) => {
        const copies = Book.config().textHookCopies

        await Studio.ctx.app.close()
        await startAgain(Book)
        expect(given(Book, session)).toEqual(['From Book', 'From Studio'])
        expect(Book.config().textHookCopies).toEqual(copies)
        const state = (await Book.call('GET', '/v1/hooks')).json
        expect(state.problem).toBeUndefined()
        expect(state.hooks.map((hook: { name: string }) => hook.name).sort()).toEqual(['From Book', 'From Studio'])

        await startAgain(Book, (config) => { config.macGroup.group = null })
        expect(given(Book, session)).toEqual([])
        expect(Book.config().textHookCopies.lists).toEqual([])
    })
})

test('T1885 two apps on the same settings: the second one starts from what is saved', async () => {
    test.setTimeout(60_000)
    await withHooks(async ({ Studio, Book, session }) => {
        const { home } = Book.box
        const [entered, release] = ['login-entered', 'login-release'].map((name) => path.join(home, name))
        fs.writeFileSync(path.join(home, '.zprofile'), `if [[ -n "$T1885_SLOW_LOGIN" ]]; then
  : > '${entered}'
  for ((n = 0; n < 200; n++)); do [[ -e '${release}' ]] && break; /bin/sleep 0.1; done
fi
`)
        const env = await Book.ctx.app.evaluate(() => ({ ...process.env }) as Record<string, string>)
        // fixPath asks the login shell only when this PATH says that nobody did
        const launching = electron.launch({
            args: [path.join(APP_ROOT, 'out/main/index.js')],
            env: { ...env, ZDOTDIR: home, SHELL: '/bin/zsh', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', T1885_SLOW_LOGIN: '1' }
        })
        void launching.catch(() => undefined)
        try {
            await expect.poll(() => fs.existsSync(entered), { timeout: 15_000 }).toBe(true)
            const store = path.join(Book.ctx.userDataDir, 'host-catalog', 'store.json')
            const saved = (): string[] => (fs.existsSync(store) ? JSON.parse(fs.readFileSync(store, 'utf8')).store.rows.map((row: { id: string }) => row.id) : [])
            const late = await Studio.call('POST', '/v1/sessions', { workspaceId: 'ws-studio-host', name: 'Opened meanwhile' })
            expect(late.status, JSON.stringify(late.json)).toBe(200)
            await expect.poll(saved, { timeout: 10_000 }).toContain(late.json.session.id)
            expect((await Book.call('POST', '/v1/hooks/receive', { receiving: false })).status).toBe(200)
            expect(given(Book, session)).toEqual(['From Book'])
            await Book.ctx.app.close()
            await Studio.ctx.app.close()

            fs.writeFileSync(release, '')
            const app = await launching
            Book.ctx = { ...Book.ctx, app, page: await app.firstWindow() }
            Book.call = await controlApi(path.join(home, '.climanager'))
            expect(given(Book, session)).toEqual(['From Book'])
            expect((await Book.call('GET', '/v1/hooks')).json.receiving).toBe(false)
            expect(Book.config().textHookCopies).toMatchObject({ receiving: false, lists: [] })
            const shown = await Book.ctx.page.evaluate(async () => (await window.api.retryHostCatalog()).hosts.flatMap((host) => host.rows.map((row) => row.id)))
            expect(shown).toContain(late.json.session.id)
            const own = await Book.call('POST', '/v1/sessions', { workspaceId: 'ws-book-host', name: 'Opened in the second app' })
            await Book.ctx.page.evaluate(() => window.api.retryHostCatalog())
            await expect.poll(saved, { timeout: 10_000 }).toEqual(expect.arrayContaining([own.json.session.id, late.json.session.id]))
        } finally {
            fs.writeFileSync(release, '')
            const app = await launching.catch(() => undefined)
            if (app && app !== Book.ctx.app) await app.close().catch(() => undefined)
        }
    })
})

test('T1885 two apps on the same settings: the second one, already up, goes by what is saved', async () => {
    test.setTimeout(60_000)
    await withHooks(async ({ Studio, Book, session }) => {
        const env = await Book.ctx.app.evaluate(() => ({ ...process.env }) as Record<string, string>)
        const first = { app: Book.ctx.app, call: Book.call }
        await Studio.ctx.app.close()
        const app = await electron.launch({ args: [path.join(APP_ROOT, 'out/main/index.js')], env })
        try {
            await (await app.firstWindow()).locator('#root').waitFor()
            const own = (await first.call('GET', '/v1/hooks')).json.hooks.find((hook: { name: string }) => hook.name === 'From Book')
            expect((await first.call('DELETE', `/v1/hooks/${own.id}?rev=${own.rev}`)).status).toBe(200)
            expect((await first.call('POST', '/v1/hooks/receive', { receiving: false })).status).toBe(200)
        } finally {
            await first.app.close()
            Book.ctx = { ...Book.ctx, app, page: await app.firstWindow() }
        }
        const { page } = Book.ctx
        const { copies, hooks } = { copies: Book.config().textHookCopies, hooks: Book.config().textGroupHooks }
        const added = await page.evaluate(() => window.api.saveTextHook(null, { name: 'Local', text: 'Only here', for: { all: true } }))
        expect(added).toMatchObject({ ok: true })
        expect(given(Book, session)).toEqual(['Local'])
        const opened = await page.evaluate(() => window.api.addSession('ws-book-host', 'regular', undefined, undefined, 'Opened in the second app'))
        expect(opened?.success, JSON.stringify(opened)).toBe(true)
        expect(given(Book, opened!.data!.id)).toEqual(['Local'])
        expect({ copies: Book.config().textHookCopies, hooks: Book.config().textGroupHooks }).toEqual({ copies, hooks })
    })
})
