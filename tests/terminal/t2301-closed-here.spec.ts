import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import type { Workspace } from '../../src/shared/types'
import { withTwoMacs, type Pair } from './fixtures/two-macs'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { APP_ROOT, chooseSidebarView, termText, type LaunchResult } from './helpers'

const config = ({ userDataDir }: LaunchResult) => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')) as {
    workspaces: Workspace[]
    closedMemos: { sessionId: string; pages: string[] }[]
    hostSessions?: { dismissed: Record<string, string[]> }
}

const settings = { undoSessionEnd: false, showHomeWorkspace: false, portFilter: { enabled: true, minPort: 65000, maxPort: 65005 } }
test.setTimeout(90_000)

function removals({ userDataDir }: LaunchResult, id: string) {
    const dir = path.join(userDataDir, 'app-log')
    return fs.readdirSync(dir).flatMap(name => fs.readFileSync(path.join(dir, name), 'utf8').split('\n')
        .filter(Boolean).map(line => JSON.parse(line)).filter(line => line.event === 'remote-session-removed' && line.session === id.slice(0, 8)))
}

async function chat({ mac, miniSession: id, macSession, macCall }: Pair, side?: string) {
    const { page, app } = mac
    await app.evaluate(({ dialog }) => {
        dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as unknown as typeof dialog.showMessageBox
    })
    const row = (key: string) => page.locator(`[data-session-item="${key}"]`).first()
    const view = (key: string) => page.locator(`[data-testid="chat-view"][data-session-id="${key}"]:visible`)
    const composer = view(macSession).getByTestId('chat-composer')
    const links = view(macSession).getByTestId('chat-session-link')
    await chooseSidebarView(page, 'list')
    if (side) await row(side).click()
    await row(macSession).click()
    await expect.poll(() => termText(page, macSession), { timeout: 15_000 }).toContain('Claude Code (mock)')
    await page.getByTestId('view-toggle-chat').click()
    const uri = `climanager://session/${id.slice(0, 8)}`
    await composer.fill(side ? `${uri} climanager://session/${side},${id} climanager://session/deadbeefdead` : `LINK ${id}`)
    await composer.press('Enter')
    await expect(links.first()).toHaveText(uri, { timeout: 15_000 })
    const remove = async () => {
        await row(macSession).click()
        expect((await macCall('DELETE', `/v1/sessions/${id}`)).status).toBe(200)
        await expect(row(id)).toHaveCount(0)
    }
    return { page, app, row, composer, links, link: links.first(), away: view(id), remove, notice: page.getByTestId('session-link-notice') }
}

test('T2301 short Chat link and sidebar restore from a Mac listed twice', () => withTwoMacs(undefined, async pair => {
    const { mac, mini, miniCall, miniSession: id, macSession } = pair
    const remote = () => config(mac).workspaces.flatMap(w => w.sessions).find(s => s.id === id)
    await expect.poll(() => remote()?.remote?.conversation?.agent, { timeout: 25_000 }).toBe('claude')
    const words = 'Check the release notes'
    expect((await miniCall('POST', `/v1/sessions/${id}/input`, { text: words, submit: true })).status).toBe(200)
    const { page, row, away, link } = await chat(pair)
    const toggle = page.getByTestId('sidebar-closed-here-toggle')
    await row(id).click()
    const answer = away.getByTestId('chat-answer')
    await expect(answer).toContainText(words, { timeout: 15_000 })
    const note = 'Review the offline case'
    const memoToggle = `[data-session-memo-toggle="${id}"]`
    const memo = `[data-session-memo-panel="${id}"] textarea`
    await mini.page.locator(`[data-session-item="${id}"]`).first().click()
    await mini.page.locator(memoToggle).click()
    await mini.page.locator(memo).fill(note)
    await expect.poll(() => remote()?.memo, { timeout: 15_000 }).toBe(note)
    expect(await page.evaluate(([from, to]) => window.api.addSessionRelation(from, to), [macSession, id])).toBe(true)
    const draft = 'Keep this for the next review'
    await away.getByTestId('chat-composer').fill(draft)
    for (const via of ['link', 'sidebar']) {
        await row(id).hover()
        await row(id).getByTitle('Delete session').click()
        await expect(row(id)).toHaveCount(0)
        await expect.poll(() => config(mac).hostSessions?.dismissed).toMatchObject({ 'mini-host': [id], 'mini-address': [id] })
        const saved = config(mac).closedMemos.find(memo => memo.sessionId === id)
        expect(saved?.pages).toEqual([note])
        expect(saved).not.toHaveProperty('mac')
        await row(macSession).click()
        if (via === 'link') await link.click()
        else {
            await toggle.click()
            const item = page.locator(`[data-closed-here="${id}"]`)
            await expect(page.locator('[data-closed-here]')).toHaveCount(1)
            await expect(item.getByText('Mini lead', { exact: true })).toBeVisible()
            await expect(item.getByText(/^Mini( by address)?$/)).toBeVisible()
            await item.getByTestId('sidebar-closed-here-show').click()
        }
        await expect(away).toBeVisible({ timeout: 10_000 })
        await expect(answer).toContainText(words, { timeout: 15_000 })
        await expect(away.getByTestId('chat-composer')).toHaveValue(draft)
        await page.locator(memoToggle).click()
        await expect(page.locator(memo)).toHaveValue(note, { timeout: 15_000 })
        await page.getByLabel('Close memo').click()
        await expect(toggle).toHaveCount(0)
        expect(config(mac).hostSessions?.dismissed ?? {}).toEqual({})
        if (via === 'link') expect(removals(mac, id)).toEqual([
            { at: expect.any(String), event: 'remote-session-removed', session: id.slice(0, 8), source: 'window' }
        ])
    }
    await page.locator(`[data-related-button="${id}"]`).click()
    await expect(page.locator(`[data-related-list] [data-related-row="${macSession}"]`)).toBeVisible()
}, { macSettings: { ...settings, newSessionView: undefined } }))

test('T2301 Undo and API restoration without taking focus', () => withTwoMacs(undefined, async pair => {
    const { mac, miniCall, macCall, miniSession: id } = pair
    const { page, row, link, notice, remove } = await chat(pair)
    const band = page.locator(`[data-ended-session="${id}"]`)
    const list = async () => (await macCall('GET', '/v1/closed-here')).json.sessions
    await row(id).hover()
    await row(id).getByTitle('Delete session').click()
    await expect(band).toBeVisible()
    await link.click()
    await expect(notice).toContainText('Undo')
    const alertBox = await notice.boundingBox()
    expect(alertBox!.y + alertBox!.height).toBeLessThanOrEqual((await band.boundingBox())!.y)
    expect(await list()).toEqual([])
    expect((await macCall('POST', '/v1/closed-here', { id })).status).toBe(404)
    await band.getByTestId('undo-session-end').click()
    await expect(row(id)).toBeVisible()
    expect(removals(mac, id)).toEqual([])
    await remove()
    expect(await list()).toMatchObject([{ id, mac: expect.any(String), name: 'Mini lead' }])
    expect(await macCall('POST', '/v1/closed-here', { id })).toEqual({ status: 200, json: { ok: true } })
    await expect(row(id)).toBeVisible()
    await expect(link).toBeVisible()
    expect(await list()).toEqual([])
    expect((await miniCall('DELETE', `/v1/sessions/${id}`)).status).toBe(200)
    await expect(row(id)).toHaveCount(0, { timeout: 10_000 })
    expect(await list()).toEqual([])
    expect(removals(mac, id).map(line => line.source)).toEqual(['api', 'cleanup'])
}, { macSettings: { ...settings, undoSessionEnd: true }, macEnv: { CLIMANAGER_TEST_UNDO_END_MS: '10000' } }))

test('T2301 visible links and out-of-order replies preserve the latest choice', () => withTwoMacs(undefined, async pair => {
    const { macCall, miniSession: id } = pair
    const other = await macCall('POST', '/v1/sessions', { workspaceId: 'ws-mac', name: 'Second view', command: 'zsh', focus: true })
    const side = other.json.session.id
    const { page, app, row, composer, links, link, notice, remove } = await chat(pair, side)
    const tab = (session: string) => page.locator(`[data-session-tab="${session}"]`)
    await app.evaluate(({ ipcMain }) => {
        const handlers = Reflect.get(ipcMain, '_invokeHandlers') as Map<string, (...args: unknown[]) => unknown>
        const channel = 'session-link-targets'
        const read = handlers.get(channel)!
        const replies: (() => void)[] = []
        Reflect.set(globalThis, 'replies', replies)
        handlers.set(channel, async (...args) => {
            const result = await read(...args)
            await new Promise<void>(resume => replies.push(resume))
            return { ...result as object, incomplete: true } // another Mac is offline
        })
    })
    const pending = () => app.evaluate(() => Reflect.get(globalThis, 'replies').length)
    const release = (index = 0) => app.evaluate((_, i) => Reflect.get(globalThis, 'replies').splice(i, 1)[0](), index)
    const lookup = async (target = link) => {
        await remove()
        await target.click()
        await expect.poll(pending).toBe(1)
    }
    await link.click()
    await expect(tab(id)).toHaveAttribute('data-active', 'true')
    expect(await pending()).toBe(0)
    await lookup(links.filter({ hasText: side }).first())
    await expect.soft(tab(side)).toHaveAttribute('data-active', 'true', { timeout: 1000 })
    await release()
    await expect.soft(notice).toHaveText('Mini lead is back in the sidebar.', { timeout: 2000 })
    const split = page.locator('[data-split-grid]')
    await expect.soft(split).toHaveCount(0, { timeout: 500 })
    await lookup()
    await links.filter({ hasText: 'deadbeefdead' }).first().click()
    await expect.poll(pending).toBe(2)
    await release(1)
    await expect(notice).toContainText('deadbeefdead')
    await release()
    await expect(row(id)).toBeVisible()
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    await expect.soft(notice).toContainText('deadbeefdead', { timeout: 500 })
    await lookup()
    await expect.soft(notice).toContainText('Looking for this session', { timeout: 1000 })
    await composer.focus()
    await page.keyboard.type('still here')
    await release()
    await expect.soft(notice).toContainText('is back in the sidebar', { timeout: 2000 })
    await expect.soft(composer).toBeFocused({ timeout: 1000 })
    await expect(composer).toHaveValue('still here')
    await lookup()
    const [{ mac }] = (await macCall('GET', '/v1/closed-here')).json.sessions
    await page.evaluate(([owner, session]) => window.api.openInboxElsewhere(owner, session), [mac, id])
    await expect(row(id)).toBeVisible()
    await release()
    await expect.soft(tab(id)).toHaveAttribute('data-active', 'true', { timeout: 2000 })
    await expect.soft(notice).toHaveCount(0, { timeout: 500 })
    await lookup()
    await tab(side).click({ button: 'right' })
    await page.locator('[data-tab-menu-item="side-by-side"]').click()
    await expect(split).toContainText('Second view')
    await release()
    await expect.soft(notice).toContainText('is back in the sidebar', { timeout: 2000 })
    await expect.soft(split).toContainText('MacBook lead', { timeout: 500 })
    await expect.soft(split).toContainText('Second view', { timeout: 500 })
}, { macSettings: { ...settings, previewSessionTabs: false } }))

test('T2301 cached dismissal and a new match on the daemon', () => withTwoMacs(undefined, async pair => {
    const { mini, miniSession: id } = pair
    const { row, link, composer, remove, notice } = await chat(pair)
    await remove()
    const second = id.slice(0, -1) + (id.endsWith('1') ? '2' : '1')
    const daemon = new PtyDaemonClient(ptyDaemonPaths(mini.userDataDir), {
        execPath: require('electron') as string, entry: path.join(APP_ROOT, 'out/main/ptyDaemon.js')
    })
    let other: Awaited<ReturnType<typeof daemon.spawn>> | undefined
    try {
        other = await daemon.spawn({
            id: second, file: '/bin/cat', args: [], cwd: mini.userDataDir, cols: 80, rows: 24,
            env: { TERM: 'xterm' }, meta: { name: 'New match' }
        })
        await expect(row(second)).toHaveCount(0)
        await link.click()
        await expect(notice).toContainText('longer id', { timeout: 7000 })
        await expect(row(id)).toHaveCount(0)
        await expect(row(second)).toBeVisible()
        await expect(composer).toBeVisible()
    } finally {
        other?.kill()
        daemon.disconnect()
    }
}, { macSettings: settings, macEnv: { CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '60000' } }))
