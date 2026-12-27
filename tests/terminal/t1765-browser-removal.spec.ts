import { test, expect } from '@playwright/test'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ExtensionStorage } from '../../src/main/browser/extensionStorage'
import { closeApp, launchAppWithWorkspaces } from './helpers'
import { BROWSER_PARTITION, BROWSER_TAB_LIMIT, PRIVATE_BROWSER_PARTITION, type ExtensionAction } from '../../src/shared/browser'

test('T1765 — Disable retains data, Remove prevents reuse until a clean restart, only private cookies are cleared', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-remove-'))
    const profile = path.join(root, 'profile')
    const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
    fs.mkdirSync(profile)
    for (const name of ['Original', 'Replacement']) {
        const dir = path.join(root, name)
        fs.mkdirSync(dir)
        fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
            name, manifest_version: 3, key, version: '1', permissions: ['storage'],
            background: { service_worker: 'worker.js' }, action: { default_popup: 'popup.html' }
        }))
        fs.writeFileSync(path.join(dir, 'worker.js'), '')
        fs.writeFileSync(path.join(dir, 'popup.html'), '<title>Storage test</title>')
    }

    const chrome = path.join(root, 'chrome')
    const wrongFolder = path.join(chrome, 'a'.repeat(32), '1_0')
    fs.cpSync(path.join(root, 'Replacement'), wrongFolder, { recursive: true })
    const launch = async (source: string) => {
        const ctx = await launchAppWithWorkspaces([{ id: 'remove', name: 'Storage', path: root, sessions: [] }], {
            noTerminals: true,
            settings: { showHomeWorkspace: false },
            beforeLaunch: async dir => fs.copyFileSync(path.join(dir, 'config.json'), path.join(profile, 'config.json')),
            env: {
                HOME: root, CLIMANAGER_HOME: path.join(root, 'clim'), CLAUDE_CONFIG_DIR: path.join(root, '.claude'),
                CODEX_HOME: path.join(root, '.codex'), CLIMANGER_TEST_USERDATA: profile,
                CLIMANAGER_TEST_EXTENSION_FOLDER: path.join(root, source), CLIMANAGER_TEST_CHROME_EXTENSIONS: chrome
            }
        })
        const { app, page } = ctx
        await page.locator('[data-browser-button]').click()
        const run = (action: ExtensionAction, id?: string) => page.evaluate(
            ({ action, id }) => window.api.browser.extensions(action, id), { action, id })
        const popup = async (id: string, save = false) => {
            expect((await run('popup', id)).error).toBeUndefined()
            return app.evaluate(({ webContents }, write) => {
                const view = webContents.getAllWebContents().find(w => w.getURL().endsWith('/popup.html'))!
                return view.executeJavaScript(`(async () => {
                    if (${write}) {
                        await chrome.storage.local.set({marker: true})
                        localStorage.setItem('marker', '1')
                        await caches.open('marker')
                        await new Promise((resolve, reject) => {
                            const request = indexedDB.open('marker')
                            request.onsuccess = () => { request.result.close(); resolve() }
                            request.onerror = reject
                        })
                    }
                    return [chrome.runtime.id, Boolean((await chrome.storage.local.get('marker')).marker),
                        Boolean(localStorage.getItem('marker')), await caches.has('marker'),
                        (await indexedDB.databases()).some(item => item.name === 'marker')]
                })()`)
            }, save)
        }
        return { ctx, run, popup }
    }
    try {
        let copy: string
        let extensionId: string
        {
            const { ctx, run, popup } = await launch('Original')
            try {
                const review = (await run('choose')).ok!.review!
                copy = review.id
                expect((await run('enable', copy)).error).toBeUndefined()
                const saved = await popup(copy, true)
                extensionId = saved[0]
                expect(saved.slice(1)).toEqual([true, true, true, true])
                expect.soft(review.extensionId).toBe(extensionId)
                expect.soft(review.source).toContain('Original')
                expect((await run('clear-private')).error).toBeUndefined()
                expect(await popup(copy)).toEqual(saved)
                expect((await run('disable', copy)).error).toBeUndefined()
            } finally {
                await closeApp(ctx)
            }
        }
        {
            const { ctx, run, popup } = await launch('Replacement')
            try {
                const choice = (await run('chrome')).ok!.chrome![0]
                expect.soft((await run('choose', choice.id)).error).toMatch(/Chrome folder/)
                fs.renameSync(path.dirname(wrongFolder), path.join(chrome, extensionId))
                const correct = (await run('chrome')).ok!.chrome![0]
                const fromChrome = (await run('choose', correct.id)).ok!.review!
                expect(fromChrome.source).toContain('Chrome')
                expect(fromChrome.blocked).toMatch(/remove/i)
                const replacement = (await run('choose')).ok!.review!
                expect.soft(replacement.blocked).toMatch(/remove/i)
                expect.soft((await run('enable', replacement.id)).error).toMatch(/remove/i)
                await run('cancel', replacement.id)
                expect((await run('review', copy)).error).toBeUndefined()
                expect((await run('enable', copy)).error).toBeUndefined()
                expect(await popup(copy)).toEqual([extensionId, true, true, true, true])
                const partitions = [BROWSER_PARTITION, PRIVATE_BROWSER_PARTITION]
                const cookies = (set: boolean) => ctx.app.evaluate(({ session }, args) => Promise.all(args.names.map(async name => {
                    const jar = session.fromPartition(name).cookies
                    if (args.set) await jar.set({ url: 'https://example.test', name: 'marker', value: '1', httpOnly: true })
                    return (await jar.get({ name: 'marker' })).length
                })), { names: partitions, set })
                expect(await cookies(true)).toEqual([1, 1])
                const workers = () => ctx.app.evaluate(({ session }, args) =>
                    Object.values(session.fromPartition(args.name).serviceWorkers.getAllRunning())
                        .some(worker => worker.scriptUrl.startsWith('chrome-extension://' + args.id + '/')),
                { name: PRIVATE_BROWSER_PARTITION, id: extensionId })
                await expect.poll(workers).toBe(true)
                expect((await run('remove', copy)).ok?.installed).toEqual([])
                await expect.poll(workers).toBe(false)
                expect(await cookies(false)).toEqual([1, 1])
                expect((await run('clear-private')).error).toBeUndefined()
                expect(await cookies(false)).toEqual([1, 0])
                const next = (await run('choose')).ok!.review!
                expect(next.blocked).toMatch(/restart/i)
                expect((await run('enable', next.id)).error).toMatch(/restart/i)
            } finally {
                await closeApp(ctx)
            }
        }
        {
            const { ctx, run, popup } = await launch('Replacement')
            try {
                const review = (await run('choose')).ok!.review!
                expect(review.extensionId).toBe(extensionId)
                expect((await run('enable', review.id)).error).toBeUndefined()
                expect(await popup(review.id)).toEqual([extensionId, false, false, false, false])
                const update = (await run('choose')).ok!.review!
                expect((await run('enable', update.id)).error).toMatch(/disable/i)
                expect((await run('disable', review.id)).error).toBeUndefined()
                expect((await run('enable', update.id)).error).toBeUndefined()
                expect((await run('remove', review.id)).error).toMatch(/disable/i)
                expect((await run('remove', update.id)).error).toBeUndefined()
                expect((await run('review', review.id)).ok!.review?.blocked).toMatch(/restart/i)
                expect((await run('enable', review.id)).error).toMatch(/restart/i)
            } finally {
                await closeApp(ctx)
            }
        }
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('T1765 — the private tab limit does not undo approval', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-limit-'))
    const source = path.join(root, 'sample')
    fs.mkdirSync(source)
    fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify({ name: 'Sample', manifest_version: 3, version: '1' }))
    const ctx = await launchAppWithWorkspaces([{ id: 'quota', name: 'Quota', path: root, sessions: [] }], {
        noTerminals: true,
        settings: { showHomeWorkspace: false },
        env: {
            HOME: root, CLIMANAGER_HOME: path.join(root, 'clim'), CLAUDE_CONFIG_DIR: path.join(root, '.claude'),
            CODEX_HOME: path.join(root, '.codex'), CLIMANAGER_TEST_EXTENSION_FOLDER: source
        }
    })
    try {
        await ctx.page.locator('[data-browser-button]').click()
        const result = await ctx.page.evaluate(async limit => {
            const browser = window.api.browser
            for (let i = 0; i < limit; i++) await browser.extensions('private')
            const review = (await browser.extensions('choose')).ok!.review!
            const response = await browser.extensions('enable', review.id)
            return { response, count: (await browser.state()).ok!.tabs.filter(tab => tab.isPrivate).length }
        }, BROWSER_TAB_LIMIT)
        expect(result.count).toBe(BROWSER_TAB_LIMIT)
        expect(result.response.error).toBeUndefined()
        expect(result.response.ok?.installed[0]?.enabled).toBe(true)
    } finally {
        await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('T1765 — private settings cleanup only accepts valid IDs and keeps a failed removal blocked', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-cleanup-'))
    const partition = path.join(root, 'Partitions', PRIVATE_BROWSER_PARTITION.slice('persist:'.length))
    const extensionId = 'b'.repeat(32)
    const retained = 'c'.repeat(32)
    const id = randomUUID()
    const source = 'Chrome · Default'
    const file = path.join(root, 'browser-extensions-enabled.json')
    const stores = ['Local Extension Settings', 'Sync Extension Settings', 'Managed Extension Settings']
    try {
        for (const store of stores) {
            for (const entry of [extensionId, retained]) fs.mkdirSync(path.join(partition, store, entry), { recursive: true })
        }
        const mark = (key: string) => fs.writeFileSync(file, JSON.stringify({ [id]: { extensionId: key, source, removing: true } }))
        mark('../Local Extension Settings')
        const invalid = new ExtensionStorage(root, root)
        expect(invalid.block(id, extensionId, source)).toBeTruthy()
        expect(fs.existsSync(path.join(partition, stores[0], extensionId))).toBe(true)
        mark(extensionId)
        const storage = new ExtensionStorage(root, root)
        for (const store of stores) {
            expect(fs.existsSync(path.join(partition, store, extensionId))).toBe(false)
            expect(fs.existsSync(path.join(partition, store, retained))).toBe(true)
        }
        const unclaimed = storage.missingCopies(new Set())
        expect(unclaimed.map(([, row]) => row.extensionId)).toEqual([retained])
        expect(storage.block(randomUUID(), retained, source)).toMatch(/remove/i)
        await storage.finishRemovals({ clearStorageData: async () => { throw new Error('Unavailable') } } as unknown as Electron.Session, root)
        expect(storage.block(randomUUID(), extensionId, source)).toMatch(/restart/i)
        expect(JSON.parse(fs.readFileSync(file, 'utf8'))[id].removing).toBe(true)
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})
