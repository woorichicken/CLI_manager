import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { mkdtempSync, rmSync } from 'fs'
import os from 'os'
import path from 'path'
import type { WebContents } from 'electron'
import { BrowserService } from '../../src/main/browser/BrowserService'

const HOLDER = { key: 'session:lead', label: 'Lead', sessionId: 'lead' }
const URL = 'http://127.0.0.1:3000/next'
const realSetTimeout = globalThis.setTimeout

let dir = ''
test.beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), 'climanager-t1819-')) })
test.afterEach(() => {
    globalThis.setTimeout = realSetTimeout
    rmSync(dir, { recursive: true, force: true })
})

function openTab(loadURL: () => Promise<void>): { browser: BrowserService; id: string; guest: EventEmitter } {
    const host = {} as WebContents
    const browser = new BrowserService({ send: () => undefined, dataDir: dir, sessionName: () => 'Lead', isBrowserSession: () => true, hostContents: () => host })
    const { id } = browser.open({ url: 'http://127.0.0.1:3000/before', opener: { kind: 'api', client: 'mcp' } })
    const guest = Object.assign(new EventEmitter(), {
        isDestroyed: () => false, getType: () => 'webview', hostWebContents: host, getTitle: () => 'Before', getURL: () => 'http://127.0.0.1:3000/before',
        isLoading: () => false, getZoomFactor: () => 1, setZoomFactor: () => undefined, setWindowOpenHandler: () => undefined,
        executeJavaScriptInIsolatedWorld: async () => undefined, close: () => undefined, loadURL
    })
    expect(browser.attach(id, guest as unknown as WebContents)).toBe(true)
    return { browser, id, guest }
}

const failed = (code: string, errno: number) => async (): Promise<void> => { throw Object.assign(new Error(code), { code, errno }) }

test('T1819 an agent hears that the page did not open', async () => {
    const { browser, id } = openTab(failed('ERR_CONNECTION_REFUSED', -102))
    await expect(browser.navigate(id, URL, HOLDER)).rejects.toMatchObject({ status: 409, code: 'page_not_loaded', message: `${URL} did not open: ERR_CONNECTION_REFUSED.` })
})

test('T1819 an agent is answered once the page loaded', async () => {
    let loaded = false
    const { browser, id } = openTab(() => new Promise((resolve) => { realSetTimeout(() => { loaded = true; resolve() }, 50) }))
    await browser.navigate(id, URL, HOLDER)
    expect(loaded).toBe(true)
})

for (const [what, code, errno] of [['a download', 'ERR_FAILED', -2], ['a page that went on elsewhere', '', -3]] as const) test(`T1819 ${what} is no failure`, async () => {
    const { browser, id } = openTab(failed(code, errno))
    expect((await browser.navigate(id, URL, HOLDER)).id).toBe(id)
})

test('T1819 a page that never ends loading holds the answer up to the limit', async () => {
    const { browser, id } = openTab(() => new Promise(() => undefined))
    const waits: number[] = []
    globalThis.setTimeout = ((run: () => void, ms: number) => { waits.push(ms); return realSetTimeout(run, 1) }) as typeof setTimeout
    expect((await browser.navigate(id, URL, HOLDER)).id).toBe(id)
    expect(waits).toContain(10_000)
})

test('T1819 a holder who lost the tab while the page loads is told so, not given the page of the next one', async () => {
    let stop = (_error: Error): void => undefined
    const { browser, id } = openTab(() => new Promise((_, reject) => { stop = reject }))
    const answer = browser.navigate(id, URL, HOLDER)
    await new Promise((resolve) => realSetTimeout(resolve, 20))
    browser.release(id)
    browser.claim(id, { key: 'session:other', label: 'Other', sessionId: 'other' })
    stop(Object.assign(new Error('ERR_ABORTED'), { code: 'ERR_ABORTED', errno: -3 }))
    await expect(answer).rejects.toMatchObject({ status: 409, code: 'tab_in_use', message: 'Other took this tab while the call waited.' })
})

test('T1819 a tab closed while the page still loads is no failure', async () => {
    let finish = (): void => undefined
    const { browser, id } = openTab(() => new Promise((resolve) => { finish = resolve }))
    const answer = browser.navigate(id, URL, HOLDER)
    await new Promise((resolve) => realSetTimeout(resolve, 20))
    browser.close(id)
    finish()
    expect((await answer).id).toBe(id)
})

test('T1819 the person sees the page itself: nothing is thrown at them', async () => {
    const { browser, id } = openTab(failed('ERR_CONNECTION_REFUSED', -102))
    expect((await browser.navigate(id, URL)).id).toBe(id)
})

test('T2182 a page left behind that still moves in itself does not take the place of the address that did not open', () => {
    const { browser, id, guest } = openTab(async () => undefined)
    Object.assign(guest, { navigationHistory: { canGoBack: () => false, canGoForward: () => false } })
    const before = 'http://127.0.0.1:3000/before'
    guest.emit('did-fail-load', {}, -102, 'refused', URL, true)
    guest.emit('did-navigate-in-page', {}, `${before}#late`, true)
    expect(browser.tab(id)).toMatchObject({ url: `${before}#late`, failedUrl: URL })

    guest.emit('did-navigate', {}, `${before}/half`)
    guest.emit('did-fail-load', {}, -354, 'cut off', `${before}/half`, true)
    expect(browser.tab(id).failedUrl).toBe(`${before}/half`)
    guest.emit('did-navigate-in-page', {}, `${before}/next`, true)
    expect(browser.tab(id)).toMatchObject({ url: `${before}/next`, failedUrl: undefined })
})
