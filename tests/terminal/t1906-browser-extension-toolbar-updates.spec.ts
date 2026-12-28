import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PRIVATE_BROWSER_PARTITION } from '../../src/shared/browser'
import { closeApp, launchAppWithWorkspaces } from './helpers'

type ToolbarReadOrder = {
    holdBrowserState: boolean
    releaseFirst?: () => void
    deliverBrowserState?: () => void
    reads: number
}

async function activeTabs(page: Page) {
    return page.evaluate(async () => {
        const activeId = (await window.api.browser.state()).ok!.activeId
        return {
            main: activeId,
            row: document.querySelector('[data-browser-tab][aria-selected="true"]')?.getAttribute('data-browser-tab'),
            shown: Array.from(document.querySelectorAll('[data-browser-webview]'))
                .find(view => getComputedStyle(view).pointerEvents === 'auto')?.getAttribute('data-browser-webview')
        }
    })
}

async function expectActive(page: Page, id: string) {
    await expect.poll(() => activeTabs(page)).toEqual({ main: id, row: id, shown: id })
}

const tabTitle = (page: Page, id: string) => page.locator(`[data-browser-tab="${id}"] [data-browser-tab-title]`)

async function openBrowser(page: Page) {
    await page.locator('[data-browser-button]').click()
    const first = (await page.locator('[data-browser-tab]').getAttribute('data-browser-tab'))!
    await expectActive(page, first)
    return first
}

test('T1906 — a toolbar change overtakes an earlier empty reply on the same tab', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-toolbar-order-'))
    const source = path.join(root, 'fixture')
    fs.mkdirSync(source)
    fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify({
        name: 'Toolbar order fixture', version: '1', manifest_version: 3,
        action: { default_popup: 'popup.html' }
    }))
    fs.writeFileSync(path.join(source, 'popup.html'), '<title>Toolbar order fixture</title>')
    const ctx = await launchAppWithWorkspaces([{ id: 'toolbar-order', name: 'Toolbar order', path: root, sessions: [] }], {
        noTerminals: true,
        env: {
            HOME: root, CLIMANAGER_HOME: path.join(root, '.climanager'),
            CLAUDE_CONFIG_DIR: path.join(root, '.claude'), CODEX_HOME: path.join(root, '.codex'),
            CLIMANAGER_TEST_EXTENSION_FOLDER: source
        }
    })
    try {
        const { app, page } = ctx
        await page.locator('[data-browser-button]').click()
        await app.evaluate(({ ipcMain, BrowserWindow }) => {
            const state = globalThis as unknown as { __toolbarReadOrder: ToolbarReadOrder }
            const order: ToolbarReadOrder = { holdBrowserState: false, reads: 0 }
            state.__toolbarReadOrder = order
            const host = BrowserWindow.getAllWindows().find(window => !window.getParentWindow())!.webContents
            const send = host.send.bind(host)
            host.send = (channel: string, ...args: unknown[]) => {
                if (channel === 'browser-state' && order.holdBrowserState) {
                    order.deliverBrowserState = () => {
                        order.holdBrowserState = false
                        send(channel, ...args)
                    }
                } else send(channel, ...args)
            }
            const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
            const original = handlers.get('browser-extensions')!
            handlers.set('browser-extensions', async (...args: unknown[]) => {
                const firstToolbarRead = args[1] === 'toolbar' && ++order.reads === 1
                const reply = await original(...args)
                if (firstToolbarRead) await new Promise<void>(resolve => { order.releaseFirst = resolve })
                return reply
            })
        })
        const open = await page.evaluate(() => window.api.browser.extensions('private'))
        expect(open.error).toBeUndefined()
        await expect.poll(() => app.evaluate(() => Boolean(
            (globalThis as unknown as { __toolbarReadOrder: ToolbarReadOrder }).__toolbarReadOrder.releaseFirst
        ))).toBe(true)
        const selected = page.locator('[data-browser-tab][aria-selected="true"]')
        await expect(page.locator('[data-browser-private-lock]')).toBeVisible()
        const shownTab = await selected.getAttribute('data-browser-tab')
        await app.evaluate(() => {
            (globalThis as unknown as { __toolbarReadOrder: ToolbarReadOrder }).__toolbarReadOrder.holdBrowserState = true
        })

        const enabled = await page.evaluate(async () => {
            const browser = window.api.browser
            const item = (await browser.extensions('choose')).ok!.review!
            return browser.extensions('enable', item.id)
        })
        expect(enabled.error).toBeUndefined()
        const icon = page.getByRole('button', { name: 'Toolbar order fixture', exact: true })
        await expect(icon).toBeVisible()
        await expect(selected).toHaveAttribute('data-browser-tab', shownTab!)
        await app.evaluate(() => {
            (globalThis as unknown as { __toolbarReadOrder: ToolbarReadOrder }).__toolbarReadOrder.releaseFirst!()
        })
        await page.evaluate(async () => {
            await window.api.browser.state()
            await window.api.browser.state()
        })
        await expect(icon).toBeVisible()
        const enabledTab = (await activeTabs(page)).main!
        expect(enabledTab).not.toBe(shownTab)
        await app.evaluate(() => {
            (globalThis as unknown as { __toolbarReadOrder: ToolbarReadOrder }).__toolbarReadOrder.deliverBrowserState!()
        })
        await expectActive(page, enabledTab)
    } finally {
        await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('T1906 — the current main selection wins over a skipped and a late snapshot', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-toolbar-select-'))
    const ctx = await launchAppWithWorkspaces([{ id: 'toolbar-select', name: 'Toolbar selection', path: root, sessions: [] }], {
        noTerminals: true,
        env: {
            HOME: root, CLIMANAGER_HOME: path.join(root, '.climanager'),
            CLAUDE_CONFIG_DIR: path.join(root, '.claude'), CODEX_HOME: path.join(root, '.codex')
        }
    })
    try {
        const { app, page } = ctx
        const first = await openBrowser(page)
        const second = await page.evaluate(async () => (await window.api.browser.open('about:blank')).ok!.id)
        await expectActive(page, second)
        await app.evaluate(({ BrowserWindow }) => {
            const host = BrowserWindow.getAllWindows().find(window => !window.getParentWindow())!.webContents
            const send = host.send.bind(host)
            const held = new Map<string, unknown[]>()
            host.send = (channel: string, ...args: unknown[]) => {
                const active = (args[0] as { activeId?: string } | undefined)?.activeId
                if (channel === 'browser-state' && active) held.set(active, args)
                else send(channel, ...args)
            }
            const scope = globalThis as unknown as { deliverBrowserSelection: (id: string) => void }
            scope.deliverBrowserSelection = id => send('browser-state', ...held.get(id)!)
        })
        const deliver = (id: string) => app.evaluate((_electron, tabId) => {
            const scope = globalThis as unknown as { deliverBrowserSelection: (id: string) => void }
            scope.deliverBrowserSelection(tabId)
        }, id)
        await tabTitle(page, first).click()
        await expect.poll(async () => (await activeTabs(page)).main).toBe(first)
        await page.evaluate(id => window.api.browser.select(id), second)
        await deliver(second)
        await expectActive(page, second)
        await deliver(first)
        await page.evaluate(async () => {
            await window.api.browser.state()
            await new Promise(requestAnimationFrame)
            await new Promise(requestAnimationFrame)
        })
        await expectActive(page, second)
    } finally {
        await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true })
    }
})

type AttachOrder = {
    holdNext: boolean
    release?: () => Promise<void>
    attached: string[]
}

test('T1906 — a late private guest cannot replace a clicked or newly opened tab', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-toolbar-attach-'))
    const ctx = await launchAppWithWorkspaces([{ id: 'toolbar-attach', name: 'Toolbar attach', path: root, sessions: [] }], {
        noTerminals: true,
        env: {
            HOME: root, CLIMANAGER_HOME: path.join(root, '.climanager'),
            CLAUDE_CONFIG_DIR: path.join(root, '.claude'), CODEX_HOME: path.join(root, '.codex')
        }
    })
    try {
        const { app, page } = ctx
        await app.evaluate(({ ipcMain, session, webContents }, partition) => {
            const state = globalThis as unknown as { __attachOrder: AttachOrder }
            const order: AttachOrder = { holdNext: false, attached: [] }
            state.__attachOrder = order
            const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
            const attach = handlers.get('browser-attach')!
            handlers.set('browser-attach', (...args: unknown[]) => {
                if (webContents.fromId(Number(args[2]))?.session !== session.fromPartition(partition)) return attach(...args)
                const register = async () => {
                    const result = await attach(...args)
                    if ((result as { ok?: boolean }).ok === true) order.attached.push(String(args[1]))
                    return result
                }
                if (!order.holdNext) return register()
                order.holdNext = false
                return new Promise(resolve => {
                    order.release = async () => resolve(await register())
                })
            })
        }, PRIVATE_BROWSER_PARTITION)
        const openPrivate = async () => {
            const id = await page.evaluate(async () => {
                const browser = window.api.browser
                const result = await browser.extensions('private')
                if (result.error) throw Error(result.error)
                return (await browser.state()).ok!.activeId!
            })
            await expectActive(page, id)
            return id
        }
        const waitForAttach = (id: string) => expect.poll(() => app.evaluate((_electron, tabId) =>
            (globalThis as unknown as { __attachOrder: AttachOrder }).__attachOrder.attached.includes(tabId), id)).toBe(true)
        const delayNextAttach = () => app.evaluate(() => {
            const order = (globalThis as unknown as { __attachOrder: AttachOrder }).__attachOrder
            order.holdNext = true
            order.release = undefined
        })
        const waitForDelayedAttach = () => expect.poll(() => app.evaluate(() =>
            Boolean((globalThis as unknown as { __attachOrder: AttachOrder }).__attachOrder.release))).toBe(true)
        const attachDelayedGuest = () => app.evaluate(() =>
            (globalThis as unknown as { __attachOrder: AttachOrder }).__attachOrder.release!())

        await openBrowser(page)
        const first = await openPrivate()
        await waitForAttach(first)
        await delayNextAttach()
        const second = await openPrivate()
        await waitForDelayedAttach()
        await tabTitle(page, first).click()
        await expectActive(page, first)
        await attachDelayedGuest()
        await waitForAttach(second)
        await expectActive(page, first)

        await delayNextAttach()
        const third = await openPrivate()
        await waitForDelayedAttach()
        const fourth = await openPrivate()
        await waitForAttach(fourth)
        await attachDelayedGuest()
        await waitForAttach(third)
        await expectActive(page, fourth)
    } finally {
        await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true })
    }
})

type LoadGate = { release?: () => void }

test('T1906 — enabling an extension leaves a later person selection in front', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-toolbar-enable-'))
    const source = path.join(root, 'fixture')
    fs.mkdirSync(source)
    fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify({
        name: 'Delayed extension', version: '1', manifest_version: 3,
        action: { default_popup: 'popup.html' }
    }))
    fs.writeFileSync(path.join(source, 'popup.html'), '<title>Delayed extension</title>')
    const ctx = await launchAppWithWorkspaces([{ id: 'toolbar-enable', name: 'Toolbar enable', path: root, sessions: [] }], {
        noTerminals: true,
        env: {
            HOME: root, CLIMANAGER_HOME: path.join(root, '.climanager'),
            CLAUDE_CONFIG_DIR: path.join(root, '.claude'), CODEX_HOME: path.join(root, '.codex'),
            CLIMANAGER_TEST_EXTENSION_FOLDER: source
        }
    })
    try {
        const { app, page } = ctx
        const first = await openBrowser(page)
        const second = await page.evaluate(async () => (await window.api.browser.open('about:blank')).ok!.id)
        await expectActive(page, second)
        await app.evaluate(({ session }, partition) => {
            const extensions = session.fromPartition(partition).extensions
            const load = extensions.loadExtension.bind(extensions)
            const gate: LoadGate = {}
            const state = globalThis as unknown as { __loadGate: LoadGate }
            state.__loadGate = gate
            extensions.loadExtension = async (...args: Parameters<typeof load>) => {
                await new Promise<void>(resolve => { gate.release = resolve })
                return load(...args)
            }
        }, PRIVATE_BROWSER_PARTITION)
        const enable = page.evaluate(async () => {
            const browser = window.api.browser
            const review = (await browser.extensions('choose')).ok!.review!
            return browser.extensions('enable', review.id)
        })
        await expect.poll(() => app.evaluate(() =>
            Boolean((globalThis as unknown as { __loadGate: LoadGate }).__loadGate.release))).toBe(true)
        await tabTitle(page, first).click()
        await expectActive(page, first)
        await app.evaluate(() => (globalThis as unknown as { __loadGate: LoadGate }).__loadGate.release!())
        expect((await enable).error).toBeUndefined()
        const privateTab = page.locator('[data-browser-tab]:has([data-private-tab-lock])')
        await expect(privateTab).toHaveCount(1)
        await expect(privateTab).toHaveAttribute('aria-selected', 'false')
        await expectActive(page, first)
    } finally {
        await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true })
    }
})
