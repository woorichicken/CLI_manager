import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, LaunchResult, resizeMainWindow } from './helpers'

/**
 * T341 — fb-1205b 갈래 B (사이드바·탭 줄·분할 칸 머리) 화면 회귀 시험:
 *   - 27732bb7: Tree 보기 가운데 접기가 이모지(서로게이트 쌍·grapheme)를 반으로 자르지 않음
 *   - 7c7a40a3: 좁은 창(640)에서 활성 앱 탭(System Monitor 등)이 탭 줄 안으로 스크롤됨
 *   - 48eced07: 4칸 분할 900·640 에서 폴더·프로젝트부터 줄여 세션 이름이 남고 닫기 × 가 칸 안
 *   - d95846c6: Folders 보기에서 펼친 워크스페이스를 끄는 동안 배경·그림자가 있어 아래 줄과 안 겹침
 *   - ecad684c: Tab 으로 사이드바를 걸을 때 숨은(opacity 0) Delete 버튼에 멈추지 않고 세션 줄이 Tab·Enter 로 열림
 *
 * `T341_SHOTS=<dir>` · `T341_LABEL=before|after` 로 `<id8>-<label>.png` 를 남긴다.
 * origin/main 빌드(`CLIMANAGER_TEST_APP_ROOT`)에서 5건 모두 실패해야 한다.
 */

const SHOTS = process.env.T341_SHOTS
const LABEL = process.env.T341_LABEL ?? 'after'

const LONE_SURROGATE = /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/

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

async function openAppTab(page: Page, tab: 'board' | 'map'): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator(`[data-view-tab="${tab}"]`).click()
    await expect(page.locator(tab === 'board' ? '[data-board-page]' : '[data-map-page]')).toHaveAttribute('data-active', 'true')
}

test('27732bb7: Tree view middle-truncation keeps emoji and grapheme clusters intact', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t341-emoji-'))
    temps.push(folder)
    ctx = await launchAppWithWorkspaces(
        [{
            id: 'ws-alpha',
            name: '알파 프로젝트',
            path: folder,
            sessions: [
                { id: 's-lead', name: '총괄 세션' },
                { id: 's-emoji', name: '이모지 🚀 세션' },
                { id: 's-flag', name: '배포 🇰🇷 서버' },
                { id: 's-zwj', name: '작업 👨‍👩‍👧‍👦 완료' }
            ]
        }],
        { settings: { showHomeWorkspace: false, showSessionStatus: false } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1200)
    await chooseSidebarView(page, 'tree')
    await expect(page.locator('[data-session-item="s-emoji"] [data-testid="session-name"]')).toBeVisible()

    await shot(page, '27732bb7')

    for (const [id, expected] of [
        ['s-emoji', '이모지 🚀 세션'],
        ['s-flag', '배포 🇰🇷 서버'],
        ['s-zwj', '작업 👨‍👩‍👧‍👦 완료']
    ] as const) {
        const parts = await page.locator(`[data-session-item="${id}"] [data-testid="session-name"]`).evaluate((el) => {
            const spans = el.querySelectorAll(':scope > span')
            const head = spans[0]?.textContent ?? ''
            const tail = spans[1]?.textContent ?? ''
            return { head, tail, full: head + tail }
        })
        expect.soft(parts.full, `${id} combined text`).toBe(expected)
        expect.soft(LONE_SURROGATE.test(parts.head), `${id} head has lone surrogate: ${JSON.stringify(parts.head)}`).toBe(false)
        expect.soft(LONE_SURROGATE.test(parts.tail), `${id} tail has lone surrogate: ${JSON.stringify(parts.tail)}`).toBe(false)
        // Flag (🇰🇷) and ZWJ family (👨‍👩‍👧‍👦) must not be cut in half across head/tail either.
        if (id === 's-flag') {
            expect.soft(parts.head.includes('🇰🇷') || parts.tail.includes('🇰🇷'), 'flag kept whole').toBe(true)
        }
        if (id === 's-zwj') {
            expect.soft(parts.head.includes('👨‍👩‍👧‍👦') || parts.tail.includes('👨‍👩‍👧‍👦'), 'ZWJ family kept whole').toBe(true)
        }
    }
})

test('7c7a40a3: active app tab (System Monitor) scrolls into view in a narrow 640px window', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t341-apptab-'))
    temps.push(folder)
    ctx = await launchAppWithWorkspaces(
        [{
            id: 'ws-tab',
            name: '알파 프로젝트',
            path: folder,
            sessions: [{ id: 's-one', name: '이모지 🚀 세션' }]
        }],
        { settings: { showHomeWorkspace: false, showSessionStatus: false } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 640, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(640)

    await page.locator('[data-session-item="s-one"]').click()
    await expect(page.locator('[data-session-tab="s-one"]')).toBeVisible()
    await openAppTab(page, 'board')
    await openAppTab(page, 'map')
    await page.locator('button[title="System Monitor"]').click()
    await expect(page.locator('[data-page-tab="app:monitor"]')).toHaveAttribute('data-active', 'true')
    await page.waitForTimeout(250)

    await shot(page, '7c7a40a3')

    const geometry = await page.evaluate(() => {
        const bar = document.querySelector<HTMLElement>('[data-testid="session-tab-bar"]')!
        const tab = document.querySelector<HTMLElement>('[data-page-tab="app:monitor"]')!
        const close = document.querySelector<HTMLElement>('[data-page-tab-close="app:monitor"]')!
        const barRect = bar.getBoundingClientRect()
        const tabRect = tab.getBoundingClientRect()
        const closeRect = close.getBoundingClientRect()
        return {
            scrollLeft: bar.scrollLeft,
            scrollWidth: bar.scrollWidth,
            clientWidth: bar.clientWidth,
            barLeft: barRect.left,
            barRight: barRect.right,
            tabLeft: tabRect.left,
            tabRight: tabRect.right,
            closeRight: closeRect.right
        }
    })
    expect.soft(geometry.scrollWidth, 'tab bar actually overflows at 640px').toBeGreaterThan(geometry.clientWidth)
    expect.soft(geometry.scrollLeft, 'tab bar scrolled right to reveal System Monitor').toBeGreaterThan(0)
    expect.soft(geometry.tabRight, 'System Monitor tab right inside tab bar').toBeLessThanOrEqual(geometry.barRight + 1)
    expect.soft(geometry.closeRight, 'System Monitor close button inside tab bar').toBeLessThanOrEqual(geometry.barRight + 1)
    expect.soft(geometry.tabLeft, 'System Monitor tab left inside tab bar').toBeGreaterThanOrEqual(geometry.barLeft - 1)

    // Cycling back to the first session tab and forward again via Cmd+Shift+. keeps the active tab in view.
    await page.locator('[data-session-tab="s-one"]').click({ force: true })
    await expect(page.locator('[data-session-tab="s-one"]')).toHaveAttribute('data-active', 'true')
    await page.waitForTimeout(150)
    const sessionGeom = await page.evaluate(() => {
        const bar = document.querySelector<HTMLElement>('[data-testid="session-tab-bar"]')!
        const tab = document.querySelector<HTMLElement>('[data-session-tab="s-one"]')!
        return { barLeft: bar.getBoundingClientRect().left, tabLeft: tab.getBoundingClientRect().left }
    })
    expect.soft(sessionGeom.tabLeft).toBeGreaterThanOrEqual(sessionGeom.barLeft - 1)

    // Jump to Map then Cmd+Shift+. to System Monitor
    await page.locator('[data-page-tab="app:map"]').click({ force: true })
    await expect(page.locator('[data-page-tab="app:map"]')).toHaveAttribute('data-active', 'true')
    await page.keyboard.press('Meta+Shift+Period')
    await expect(page.locator('[data-page-tab="app:monitor"]')).toHaveAttribute('data-active', 'true')
    await page.waitForTimeout(150)
    const afterCycle = await page.evaluate(() => {
        const bar = document.querySelector<HTMLElement>('[data-testid="session-tab-bar"]')!
        const tab = document.querySelector<HTMLElement>('[data-page-tab="app:monitor"]')!
        return { barRight: bar.getBoundingClientRect().right, tabRight: tab.getBoundingClientRect().right }
    })
    expect.soft(afterCycle.tabRight, 'System Monitor inside tab bar after Cmd+Shift+.').toBeLessThanOrEqual(afterCycle.barRight + 1)
})

test('48eced07: 4-pane split at 900px and 640px keeps session name visible and close button inside pane', async () => {
    const folderA = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t341-split-a-'))
    const folderB = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t341-split-b-'))
    temps.push(folderA, folderB)
    ctx = await launchAppWithWorkspaces(
        [
            {
                id: 'ws-a',
                name: '알파 프로젝트',
                path: folderA,
                sessions: [
                    { id: 's-1', name: '총괄 본부', cliToolName: 'claude' },
                    { id: 's-2', name: '이벤트 팀장', cliToolName: 'claude' },
                    { id: 's-3', name: '결제 팀장', cliToolName: 'claude' }
                ]
            },
            {
                id: 'ws-b',
                name: 'beta-backend',
                path: folderB,
                sessions: [
                    { id: 's-4', name: 'API lead', cliToolName: 'claude' }
                ]
            }
        ],
        { settings: { showHomeWorkspace: false, showSessionStatus: false } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1200)

    await chooseSidebarView(page, 'list')
    for (const id of ['s-1', 's-2', 's-3', 's-4']) {
        await page.locator(`[data-session-item="${id}"]`).hover()
        await page.locator(`[data-session-select="${id}"]`).click()
    }
    await page.getByTestId('session-selection-split').click()
    await expect(page.locator('.pane-header')).toHaveCount(4)

    const measurePanes = async () =>
        page.locator('.pane-header').evaluateAll((headers) =>
            headers.map((header) => {
                const h = header as HTMLElement
                const hRect = h.getBoundingClientRect()
                const session = h.querySelector<HTMLElement>('[data-crumb="session"]')
                const close = h.querySelector<HTMLElement>('button[title="Remove from split"]')
                const grid = h.querySelector<HTMLElement>('button[title="Open in Grid Window"]')
                const git = h.querySelector<HTMLElement>('button[title="Git Panel"]')
                const search = h.querySelector<HTMLElement>('button[title="Search Files"]')
                const settings = h.querySelector<HTMLElement>('button[title="Settings"]')
                const sRect = session?.getBoundingClientRect()
                const cRect = close?.getBoundingClientRect()
                const gridRect = grid?.getBoundingClientRect()
                const gitRect = git?.getBoundingClientRect()
                return {
                    id: h.getAttribute('data-pane-header'),
                    headerWidth: Math.round(hRect.width),
                    headerRight: Math.round(hRect.right),
                    headerOverflow: h.scrollWidth > h.clientWidth + 1,
                    sessionText: session?.textContent ?? '',
                    sessionWidth: sRect ? Math.round(sRect.width) : 0,
                    closeRight: cRect ? Math.round(cRect.right) : 0,
                    closeWidth: cRect ? Math.round(cRect.width) : 0,
                    gridWidth: gridRect ? Math.round(gridRect.width) : 0,
                    gridRight: gridRect ? Math.round(gridRect.right) : 0,
                    gitWidth: gitRect ? Math.round(gitRect.width) : 0,
                    gitRight: gitRect ? Math.round(gitRect.right) : 0,
                    hasSearch: Boolean(search),
                    hasSettings: Boolean(settings)
                }
            })
        )

    // 900px width
    await resizeMainWindow(app, 900, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(900)
    await page.waitForTimeout(300)
    await shot(page, '48eced07-900')
    const at900 = await measurePanes()
    for (const pane of at900) {
        expect.soft(pane.sessionWidth, `900px pane ${pane.id} (${pane.sessionText}) session width > 20`).toBeGreaterThan(20)
        expect.soft(pane.closeRight, `900px pane ${pane.id} close inside pane`).toBeLessThanOrEqual(pane.headerRight + 1)
        expect.soft(pane.headerOverflow, `900px pane ${pane.id} header no overflow`).toBe(false)
    }

    // 640px width
    await resizeMainWindow(app, 640, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(640)
    await page.waitForTimeout(300)
    await shot(page, '48eced07')
    const at640 = await measurePanes()
    for (const pane of at640) {
        expect.soft(pane.sessionWidth, `640px pane ${pane.id} (${pane.sessionText}) session width > 16`).toBeGreaterThan(16)
        expect.soft(pane.closeRight, `640px pane ${pane.id} close inside pane (closeRight=${pane.closeRight}, headerRight=${pane.headerRight})`).toBeLessThanOrEqual(pane.headerRight + 1)
        expect.soft(pane.closeWidth, `640px pane ${pane.id} close button full width`).toBeGreaterThanOrEqual(16)
        expect.soft(pane.headerOverflow, `640px pane ${pane.id} header no overflow`).toBe(false)
        // PR #300 review: Git and Grid have no shortcuts in split view, so tight hides only Search/Settings.
        expect.soft(pane.gridWidth, `640px pane ${pane.id} Grid button kept visible`).toBeGreaterThanOrEqual(14)
        expect.soft(pane.gridRight, `640px pane ${pane.id} Grid button inside pane`).toBeLessThanOrEqual(pane.headerRight + 1)
        expect.soft(pane.gitWidth, `640px pane ${pane.id} Git button kept visible`).toBeGreaterThanOrEqual(14)
        expect.soft(pane.gitRight, `640px pane ${pane.id} Git button inside pane`).toBeLessThanOrEqual(pane.headerRight + 1)
        expect.soft(pane.hasSearch, `640px tight pane ${pane.id} hides Search`).toBe(false)
        expect.soft(pane.hasSettings, `640px tight pane ${pane.id} hides Settings`).toBe(false)
    }
})

test('d95846c6: dragging an expanded workspace in Folders view gives it an opaque background and shadow', async () => {
    const folderA = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t341-drag-a-'))
    const folderB = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t341-drag-b-'))
    temps.push(folderA, folderB)
    ctx = await launchAppWithWorkspaces(
        [
            {
                id: 'ws-a',
                name: '알파 프로젝트',
                path: folderA,
                sessions: [
                    { id: 's-a1', name: '총괄 본부' },
                    { id: 's-a2', name: '이벤트 팀장' },
                    { id: 's-a3', name: '결제 팀장' }
                ]
            },
            {
                id: 'ws-b',
                name: 'beta-backend',
                path: folderB,
                sessions: [
                    { id: 's-b1', name: 'API lead' },
                    { id: 's-b2', name: '로그 보기' },
                    { id: 's-b3', name: 'Hand pair' }
                ]
            }
        ],
        { settings: { showHomeWorkspace: false, showSessionStatus: false } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1200)
    await chooseSidebarView(page, 'folders')

    // Ensure both workspaces are expanded
    for (const [wsId, sessId] of [['ws-a', 's-a1'], ['ws-b', 's-b1']] as const) {
        const visible = await page.locator(`[data-session-item="${sessId}"]`).isVisible()
        if (!visible) {
            await page.locator(`[data-workspace-item="${wsId}"]`).first().click()
            await expect(page.locator(`[data-session-item="${sessId}"]`)).toBeVisible()
        }
    }

    const wsB = page.locator('[data-workspace-item="ws-b"]')
    const wsA = page.locator('[data-workspace-item="ws-a"]')
    const wsABox = (await wsA.boundingBox())!
    const handle = wsB.locator('..').locator('div[title="Drag to reorder workspace"]')
    await wsB.hover()
    const handleBox = (await handle.boundingBox())!

    const startX = handleBox.x + handleBox.width / 2
    const startY = handleBox.y + handleBox.height / 2
    // Drag upward so beta-backend overlaps 알파 프로젝트 mid-drag
    const midY = wsABox.y + 18

    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.mouse.move(startX, startY - 12, { steps: 4 })
    await page.mouse.move(startX, midY, { steps: 14 })
    await page.waitForTimeout(300)

    await shot(page, 'd95846c6')

    const midStyle = await wsB.evaluate((el) => {
        const li = el.closest('li') as HTMLElement | null
        const target = li ?? (el as HTMLElement)
        const cs = getComputedStyle(target)
        return {
            draggingAttr: target.getAttribute('data-dragging'),
            backgroundColor: cs.backgroundColor,
            boxShadow: cs.boxShadow
        }
    })

    await page.mouse.up()
    await page.waitForTimeout(250)

    const afterStyle = await wsB.evaluate((el) => {
        const li = el.closest('li') as HTMLElement | null
        const target = li ?? (el as HTMLElement)
        const cs = getComputedStyle(target)
        return {
            draggingAttr: target.getAttribute('data-dragging'),
            backgroundColor: cs.backgroundColor
        }
    })

    // Background must be opaque (not transparent rgba(0, 0, 0, 0)) and have shadow while dragging
    expect.soft(midStyle.backgroundColor, 'dragging workspace block has opaque background').not.toMatch(/^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)$/)
    expect.soft(midStyle.backgroundColor, 'dragging workspace block not transparent').not.toBe('transparent')
    expect.soft(midStyle.boxShadow, 'dragging workspace block has shadow').not.toBe('none')
    // After release, drag background must not stick
    expect.soft(afterStyle.draggingAttr, 'dragging attribute cleared on drop').toBeNull()
    expect.soft(afterStyle.backgroundColor, 'background cleared on drop').toMatch(/^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)$/)
})

test('ecad684c: Tab walk through sidebar skips invisible Delete buttons and opens sessions with Enter', async () => {
    const folderA = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t341-kbd-a-'))
    const folderB = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t341-kbd-b-'))
    temps.push(folderA, folderB)
    ctx = await launchAppWithWorkspaces(
        [
            {
                id: 'ws-a',
                name: 'proj',
                path: folderA,
                sessions: [
                    { id: 's-1', name: 'Release prep' },
                    { id: 's-2', name: 'verify-shell' },
                    { id: 's-3', name: 'api-shell' }
                ]
            },
            {
                id: 'ws-b',
                name: '한글프로젝트',
                path: folderB,
                sessions: [
                    { id: 's-4', name: '배포 준비' }
                ]
            }
        ],
        { settings: { showHomeWorkspace: false, showSessionStatus: false } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1200)
    await chooseSidebarView(page, 'folders')

    // Ensure both workspaces expanded and first session is active
    for (const [wsId, sessId] of [['ws-a', 's-1'], ['ws-b', 's-4']] as const) {
        if (!(await page.locator(`[data-session-item="${sessId}"]`).isVisible())) {
            await page.locator(`[data-workspace-item="${wsId}"]`).first().click()
            await expect(page.locator(`[data-session-item="${sessId}"]`)).toBeVisible()
        }
    }
    await page.locator('[data-session-item="s-1"]').click()
    await expect(page.locator('[data-session-breadcrumb] [data-crumb="session"]')).toHaveText('Release prep')
    // Clicking a session row (first time or when already active) must hand focus to its terminal input,
    // never leaving focus trapped on the tabIndex=0 sidebar row.
    await expect.poll(() => page.evaluate(() => document.activeElement?.className ?? '')).toContain('xterm-helper-textarea')
    await page.locator('[data-session-item="s-1"]').click()
    await expect.poll(() => page.evaluate(() => document.activeElement?.className ?? '')).toContain('xterm-helper-textarea')
    // Move pointer away from the sidebar so hover states do not affect keyboard walk or focus checks.
    await page.mouse.move(900, 400)
    await page.waitForTimeout(200)

    // Spy on dialog.showMessageBox so accidental Delete confirmation cannot block the test
    await app.evaluate(({ dialog }) => {
        const g = globalThis as unknown as { __t341DialogCalls?: number }
        g.__t341DialogCalls = 0
        dialog.showMessageBox = async () => {
            g.__t341DialogCalls = (g.__t341DialogCalls ?? 0) + 1
            return { response: 0, checkboxChecked: false }
        }
    })

    // Exact QA repro: Cmd+Shift+S -> Esc -> walk Tab
    await page.keyboard.press('Meta+Shift+S')
    await page.keyboard.press('Escape')

    type StepInfo = {
        step: number
        inSidebar: boolean
        tag: string
        role: string | null
        title: string | null
        sessionId: string | null
        effectiveOpacity: number
        focusVisible: boolean
        text: string
    }
    const stops: StepInfo[] = []
    let captured = false
    let landedOnVerifyShell = false

    for (let step = 1; step <= 14; step++) {
        await page.keyboard.press('Tab')
        const info = await page.evaluate((s) => {
            const el = document.activeElement as HTMLElement | null
            if (!el) return { step: s, inSidebar: false, tag: 'NONE', role: null, title: null, sessionId: null, effectiveOpacity: 0, focusVisible: false, text: '' }
            let eff = 1
            let cur: HTMLElement | null = el
            while (cur) {
                const op = parseFloat(getComputedStyle(cur).opacity)
                if (!Number.isNaN(op)) eff *= op
                cur = cur.parentElement
            }
            const item = el.closest('[data-session-item]') as HTMLElement | null
            return {
                step: s,
                inSidebar: Boolean(el.closest('.glass-sidebar')),
                tag: el.tagName,
                role: el.getAttribute('role'),
                title: el.getAttribute('title'),
                sessionId: item?.getAttribute('data-session-item') ?? null,
                effectiveOpacity: eff,
                focusVisible: el.matches(':focus-visible'),
                text: (el.textContent ?? '').trim().slice(0, 40)
            }
        }, step)
        stops.push(info)

        // Capture screenshot at the key moment:
        // - on fixed build: when focused on session row s-2 ("verify-shell")
        // - on old build: when focused on invisible Delete session button
        if (!captured && ((info.sessionId === 's-2' && info.title !== 'Delete session') || info.title === 'Delete session')) {
            await shot(page, 'ecad684c')
            captured = true
        }

        if (info.sessionId === 's-2' && info.title !== 'Delete session') {
            landedOnVerifyShell = true
            // Held-key repeat Enter on a session row must be ignored so repeats do not leak into the terminal.
            await page.evaluate(() => {
                document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, repeat: true }))
            })
            await page.waitForTimeout(100)
            expect.soft(
                await page.locator('[data-session-breadcrumb] [data-crumb="session"]').textContent(),
                'repeat Enter on session row is ignored'
            ).toBe('Release prep')
            // Press real Enter on the focused session row -> should open s-2, NOT trigger Delete!
            await page.keyboard.press('Enter')
            break
        }
    }
    if (!captured) await shot(page, 'ecad684c')

    const invisibleStops = stops.filter((s) => s.inSidebar && s.effectiveOpacity < 0.1)
    const deleteStops = stops.filter((s) => s.title === 'Delete session')
    expect.soft(invisibleStops, `No Tab stop may be invisible (opacity 0): ${JSON.stringify(invisibleStops)}`).toHaveLength(0)
    expect.soft(deleteStops, `Tab walk must skip hover-only Delete session buttons: ${JSON.stringify(deleteStops)}`).toHaveLength(0)
    expect.soft(landedOnVerifyShell, `Tab walk must reach verify-shell session row (stops: ${JSON.stringify(stops)})`).toBe(true)

    if (landedOnVerifyShell) {
        await expect(page.locator('[data-session-breadcrumb] [data-crumb="session"]')).toHaveText('verify-shell')
        await expect.poll(() => page.evaluate(() => document.activeElement?.className ?? '')).toContain('xterm-helper-textarea')
    }
    const dialogCalls = await app.evaluate(() => (globalThis as unknown as { __t341DialogCalls?: number }).__t341DialogCalls ?? 0)
    expect.soft(dialogCalls, 'no delete confirmation dialog triggered').toBe(0)

    // PR #300 review: focusing a workspace hover button (as a mouse click does) must not pin its action bar visible
    // after the pointer leaves the row.
    await page.mouse.move(900, 400)
    await page.evaluate(() => {
        const btn = document.querySelector<HTMLButtonElement>('[data-workspace-item="ws-a"] button[title="Open in editor"]')
        btn?.focus()
    })
    await page.waitForTimeout(250)
    const wsActionOpacity = await page.evaluate(() => {
        const btn = document.querySelector<HTMLButtonElement>('[data-workspace-item="ws-a"] button[title="Open in editor"]')
        return btn ? parseFloat(getComputedStyle(btn.parentElement!).opacity) : -1
    })
    expect.soft(wsActionOpacity, 'workspace hover action bar stays hidden when button has focus without hover').toBe(0)
})
