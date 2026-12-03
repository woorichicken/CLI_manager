import { test, expect, type Locator, type Page } from '@playwright/test'
import http from 'http'
import type { AddressInfo } from 'net'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, resizeMainWindow } from './helpers'

/**
 * T281 — Plugins › Browse: Enter on a new search while the previous one is still waiting (report c34dad78, QA 12-03).
 * The Search button was `disabled` while a search ran, and a form whose default button is disabled ignores Enter — the
 * newer words were never sent and the older answer stayed under them. Both places that draw Browse are checked:
 * Settings › Plugins and the Plugins tab (`app:plugins`).
 *
 * A local search server stands in for api.github.com (`CLIMANAGER_TEST_PLUGIN_SEARCH_BASE`). The «slow» answer is held
 * back until the test lets it go (no timer); judged by what reached the server (the «fast» words were sent) and by the rows once the late slow answer has
 * actually been sent (only acme/fast — the late one is dropped by the newest-ticket rule).
 *
 * Fails on the code before this change: no «fast» request reaches the server. T281_SHOTS=<dir> saves captures.
 */

let result: LaunchResult | null = null
let server: http.Server | null = null
test.afterEach(async () => {
    server?.closeAllConnections()
    server?.close()
    server = null
    if (result) await closeApp(result)
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T281_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(dir, `${name}.png`) })
}

interface SearchServer {
    base: string
    /** the typed words of every request, in order */
    words: string[]
    /** how many «slow» answers have been written out */
    slowSent: { count: number }
    /** lets the held «slow» answers go — the test decides when, not a timer */
    releaseSlow: () => void
}

async function searchServer(): Promise<SearchServer> {
    const words: string[] = []
    const slowSent = { count: 0 }
    const held: Array<() => void> = []
    server = http.createServer((request, response) => {
        const typed = (new URL(request.url ?? '/', 'http://localhost').searchParams.get('q') ?? '').split(' ').slice(1).join(' ')
        words.push(typed)
        const name = typed.includes('slow') ? 'slow' : typed.includes('fast') ? 'fast' : 'initial'
        const answer = (): void => {
            if (response.destroyed) return
            response.writeHead(200, { 'content-type': 'application/json' })
            response.end(
                JSON.stringify({
                    total_count: 1,
                    incomplete_results: false,
                    items: [{ full_name: `acme/${name}`, name, owner: { login: 'acme' }, description: name, stargazers_count: 1, pushed_at: '2026-11-30T00:00:00Z' }]
                }),
                () => {
                    if (name === 'slow') slowSent.count++
                }
            )
        }
        if (name === 'slow') held.push(answer)
        else setTimeout(answer, 30)
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const releaseSlow = (): void => {
        for (const answer of held.splice(0)) answer()
    }
    return { base: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, words, slowSent, releaseSlow }
}

/** One round: open Browse, search «slow», and while it waits type «fast» and press Enter. */
async function raceRound(page: Page, browse: Locator, search: SearchServer, label: string): Promise<void> {
    const before = { words: search.words.length, slow: search.slowSent.count }
    await browse.getByTestId('plugin-browse-open').click()
    await expect(browse.locator('[data-browse-repo="acme/initial"]')).toBeVisible()
    const input = browse.getByTestId('plugin-browse-query')
    await input.fill('slow')
    await input.press('Enter')
    await expect.poll(() => search.words.slice(before.words).includes('slow'), { message: `${label}: the slow search reached the server` }).toBe(true)
    await expect(browse.getByTestId('plugin-browse-status'), `${label}: the slow search is still waiting`).toBeVisible()
    // Enter again on the same words while they are on their way asks nothing more (decision 0019: as few requests as can be)
    await input.press('Enter')
    await input.press('Enter')
    await page.waitForTimeout(300)
    expect(search.words.slice(before.words).filter((typed) => typed === 'slow'), `${label}: one request for the same words`).toHaveLength(1)
    await input.fill('fast')
    await input.press('Enter')
    await expect
        .poll(() => search.words.slice(before.words).includes('fast'), { message: `${label}: Enter on «fast» while «slow» waits sends a search`, timeout: 3_000 })
        .toBe(true)
    // now the slow answer goes, after the fast one; once it is really sent, give the renderer a moment to get it
    search.releaseSlow()
    await expect.poll(() => search.slowSent.count, { message: `${label}: the slow answer was sent`, timeout: 5_000 }).toBeGreaterThan(before.slow)
    await page.waitForTimeout(400)
    await expect(browse.locator('[data-browse-repo="acme/fast"]'), `${label}: the newest search's row`).toBeVisible()
    await expect(browse.locator('[data-browse-repo="acme/slow"]'), `${label}: the late answer is dropped`).toHaveCount(0)
    await expect(input).toHaveValue('fast')
    await expect(browse.getByTestId('plugin-browse-search')).toBeEnabled()
    await shot(page, `${label}-after`)
}

test('T281 Browse: Enter while a search waits sends the new words; only the newest answer shows (Settings and the Plugins tab)', async () => {
    test.setTimeout(120_000)
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 't281-'))
    const search = await searchServer()
    result = await launchAppWithWorkspaces([{ id: 'w-t281', name: 'T281 project', path: project, sessions: [{ id: '28100000-0000-4000-8000-000000000001', name: 'T281 shell' }] }], {
        env: { CLIMANAGER_TEST_PLUGIN_SEARCH_BASE: search.base }
    })
    const { app, page } = result
    await resizeMainWindow(app, 1400, 900)

    // ---- Settings › Plugins
    await page.locator('button[title^="Settings"]').first().click()
    const modal = page.locator('.w-\\[800px\\]')
    await modal.getByTestId('settings-category-plugins').click()
    await raceRound(page, modal.getByTestId('plugin-browse'), search, 'settings')

    // ---- the Plugins tab
    await modal.getByTestId('plugins-open-tab').click()
    await expect(page.locator('[data-page-tab="app:plugins"]')).toHaveAttribute('data-active', 'true')
    // Settings may stay open over the tab (it counts an edit elsewhere); Cancel shows the tab either way
    if (await modal.getByTestId('plugins-open-tab-note').isVisible()) await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(modal).toHaveCount(0)
    const pluginsPage = page.locator('[data-plugins-page]')
    await raceRound(page, pluginsPage.getByTestId('plugin-browse'), search, 'tab')

    // the Esc of #261 still holds there: words first, then the tab is left
    const input = pluginsPage.getByTestId('plugin-browse-query')
    await input.focus()
    await page.keyboard.press('Escape')
    await expect(input).toHaveValue('')
    await expect(page.locator('[data-page-tab="app:plugins"]')).toHaveAttribute('data-active', 'true')
})
