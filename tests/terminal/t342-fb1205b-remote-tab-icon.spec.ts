import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, resizeMainWindow, writeToTerminal } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'

/**
 * T342 — fb-1205b ff448922 「탭에서는 아이콘 하나로 표현되면 좋겠는데」:
 *   세션 탭의 원격 호스트 표지는 호스트 이름 글자 없이 아이콘 하나로 보여 준다(연결 색 유지, 툴팁·aria-label 에
 *   호스트 이름). 사이드바 줄은 기존처럼 호스트 이름 글자를 그대로 유지한다.
 *
 * `T342_SHOTS=<dir>` · `T342_LABEL=before|after` 로 `ff448922-<label>.png` 를 남긴다.
 * origin/main 빌드(`CLIMANAGER_TEST_APP_ROOT`)에서 실패해야 한다(탭 표지에 글자 있고 아이콘 없음).
 */

const SHOTS = process.env.T342_SHOTS
const LABEL = process.env.T342_LABEL ?? 'after'

const REMOTE = 't342-remote'
const LOCAL = 't342-local'

let ctx: LaunchResult | null = null
const temps: string[] = []

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

test('ff448922: session tab renders remote host as a single icon with connection colour, tooltip and aria-label', async () => {
    test.setTimeout(120_000)
    const box: Sandbox = sandbox()
    temps.push(box.root)
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t342-ws-'))
    const apiHome = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t342-clim-'))
    temps.push(folder, apiHome)

    ctx = await launchAppWithWorkspaces(
        [{
            id: 'ws-t342',
            name: 'T342 project',
            path: folder,
            sessions: [
                { id: REMOTE, name: 'macmini build', remote: { host: 'fakehost', cwd: '~' } },
                { id: LOCAL, name: 'local shell' }
            ]
        }],
        {
            settings: { showSessionStatus: false, showHomeWorkspace: false },
            env: { CLIMANAGER_HOME: apiHome, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') }
        }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1200)

    const sidebarMark = page.locator(`[data-session-item="${REMOTE}"] [data-session-host]`).first()
    const tabMark = page.locator(`[data-session-tab="${REMOTE}"] [data-session-host]`)

    // Open both tabs (keep the first tab open by double-clicking/pinning or clicking remote + local)
    await page.locator(`[data-session-item="${REMOTE}"]`).click()
    await expect(sidebarMark).toHaveAttribute('data-remote-state', 'connected', { timeout: 20_000 })
    await expect(tabMark).toHaveAttribute('data-remote-state', 'connected', { timeout: 10_000 })
    // Pin REMOTE tab via right-click -> Keep Open so both tabs stay side by side
    await page.locator(`[data-session-tab="${REMOTE}"]`).click({ button: 'right' })
    const keepOpen = page.getByRole('menuitem', { name: /Keep Open/i })
    if (await keepOpen.isVisible().catch(() => false)) {
        await keepOpen.click()
    } else {
        await page.keyboard.press('Escape')
    }
    await page.locator(`[data-session-item="${LOCAL}"]`).click()
    await page.locator(`[data-session-item="${REMOTE}"]`).click()
    await expect(page.locator(`[data-session-tab="${REMOTE}"]`)).toHaveAttribute('data-active', 'true')

    await shot(page, 'ff448922')

    // Tab mark: icon only (no host text, has svg icon, compact width, tooltip & aria-label carry host name)
    const tabInfo = await tabMark.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        return {
            text: (el.textContent ?? '').trim(),
            svgCount: el.querySelectorAll('svg').length,
            title: el.getAttribute('title') ?? '',
            ariaLabel: el.getAttribute('aria-label') ?? '',
            width: Math.round(rect.width),
            color: getComputedStyle(el).color
        }
    })
    expect.soft(tabInfo.text, 'tab remote mark shows no host text').toBe('')
    expect.soft(tabInfo.svgCount, 'tab remote mark renders one icon svg').toBe(1)
    expect.soft(tabInfo.width, 'tab remote mark stays icon-sized').toBeLessThanOrEqual(24)
    expect.soft(tabInfo.title, 'tab tooltip names the host').toContain('fakehost')
    expect.soft(tabInfo.ariaLabel, 'tab aria-label names the host').toContain('fakehost')

    // Local session tab has no remote host mark
    await expect.soft(page.locator(`[data-session-tab="${LOCAL}"] [data-session-host]`)).toHaveCount(0)

    // Sidebar row keeps the host name text unchanged
    await expect.soft(sidebarMark).toHaveText('fakehost')

    // Connection state colour changes when connection drops (waiting -> amber)
    fs.writeFileSync(path.join(box.root, 'ssh-hold'), '')
    await writeToTerminal(page, REMOTE, 'exit 255\r')
    await expect(tabMark).toHaveAttribute('data-remote-state', 'waiting', { timeout: 20_000 })
    const waitingColor = await tabMark.evaluate((el) => getComputedStyle(el).color)
    expect.soft(waitingColor, 'tab icon colour shifts on waiting state').not.toBe(tabInfo.color)
    expect.soft(await tabMark.getAttribute('title')).toContain('reconnecting')
    expect.soft(await tabMark.getAttribute('aria-label')).toContain('fakehost')
})
