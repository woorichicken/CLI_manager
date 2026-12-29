import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { checklistRow, pickChecklist } from './fixtures/checklists-view'
import { activateSession, closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T1579 — the checklists as a tab, in the app: the header's chip and ⌘⇧J open it and send it back, it stays in the tab row
 * until it is closed, and the keyboard goes back to the session. A question is answered from it and its row says so; the
 * maker's name goes to that session. Nothing of it is outside the window or cut at 1200, 900 and 390 wide.
 * T1579_SHOTS=<folder> and T1579_LABEL save captures; T1579_BEFORE=1 only opens what the chip opens, for an older build.
 */

const LEAD = 's-t1579-lead'
const WORKER = 's-t1579-worker'
const TAB = '[data-page-tab="app:checklists"]'

const dayFromToday = (offset: number): string => {
    const date = new Date()
    date.setDate(date.getDate() + offset)
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

async function shot(page: Page, name: string): Promise<void> {
    if (!process.env.T1579_SHOTS) return
    fs.mkdirSync(process.env.T1579_SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(process.env.T1579_SHOTS, `${name}-${process.env.T1579_LABEL ?? 'run'}.png`) })
}

const focusedSession = (page: Page): Promise<string | null> => page.evaluate(() => document.activeElement?.closest('[data-session-id]')?.getAttribute('data-session-id') ?? null)
const cutOff = (page: Page): Promise<string[]> => page.evaluate(() => {
    const parts = ['checklist-list', 'checklist-detail', 'checklist-new', 'checklist-title', 'checklist-add-input', 'checklist-copy-agent', 'checklist-delete', 'checklist-row']
    return parts.flatMap((id) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)).flatMap((part) => {
        const box = part.getBoundingClientRect()
        const wide = id !== 'checklist-title' && part.scrollWidth > part.clientWidth + 1 && part.tagName !== 'INPUT'
        return box.left < 0 || box.right > window.innerWidth + 0.5 || box.width < 1 || wide ? [`${id} ${Math.round(box.left)}–${Math.round(box.right)}${wide ? ' overflows' : ''}`] : []
    }))
})

test('T1579 the checklists open as a tab from the header, and go behind the session again', async () => {
    test.setTimeout(150_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1579-home-'))
    const work = ['a', 'b'].map((name) => fs.mkdtempSync(path.join(os.tmpdir(), `climanager-t1579-${name}-`)))
    let ctx: LaunchResult | undefined
    try {
        ctx = await launchAppWithWorkspaces([
            { id: 'ws-shop', name: '온라인 서점', path: work[0], sessions: [{ id: LEAD, name: '서점 팀장' }, { id: WORKER, name: '결제 화면' }] },
            { id: 'ws-app', name: '예약 앱', path: work[1], sessions: [{ id: 's-t1579-app', name: '알림 문자' }] }
        ], { settings: { controlApi: { enabled: true, port: 0 }, showHomeWorkspace: false, portMonitorEnabled: false }, env: { CLIMANAGER_HOME: home, CODEX_HOME: path.join(home, 'codex') } })
        const { app, page } = ctx
        await resizeMainWindow(app, 1200, 800)
        await activateSession(page, '서점 팀장')
        const file = path.join(home, 'control-api.json')
        await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
        const { url, token } = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
        const api = async (method: string, route: string, body?: unknown, caller?: string): Promise<any> => {
            const res = await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't1579', ...(caller ? { 'X-Caller-Session': caller } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
            const json = await res.json()
            expect(res.status, JSON.stringify(json)).toBeLessThan(300)
            return json
        }
        const make = async (body: object, caller?: string): Promise<string> => (await api('POST', '/v1/checklists', body, caller)).checklist.id
        const release = await make({ title: '온라인 서점 1.4 배포', project: 'ws-shop', due: dayFromToday(1), items: ['버전 올리고 릴리즈 노트 쓰기', '결제 화면 확인', '환불 문구를 어느 쪽으로 할까요?', '스토어 설명 바꾸기', '배포 뒤 첫 주문 확인'] }, WORKER)
        const move = await make({ title: '사무실 이사', due: dayFromToday(-1), items: ['상자 주문', '인터넷 옮기기'] })
        await make({ title: '예약 앱 알림 문자', project: 'ws-app', due: dayFromToday(4), items: ['문구 정하기', '보내는 시각', '시험 발송'] })
        await make({ title: '강의 자료 정리', items: ['목차', '그림', '예제'] })
        const old = await make({ title: '1.3 배포', project: 'ws-shop', items: ['빌드', '공개'] })
        for (const [id, n] of [[old, 1], [old, 2], [move, 1], [release, 1], [release, 2]] as const) await api('POST', `/v1/checklists/${id}/items/${n}`, { done: true })
        await api('POST', `/v1/checklists/${release}/items/3`, { assignee: `session:${WORKER}`, ask: { text: '환불 문구를 「영업일 3일」로 할까요, 「최대 5일」로 할까요?', replies: ['영업일 3일', '최대 5일'] } })
        await api('POST', `/v1/checklists/${release}/items/4`, { assignee: `session:${WORKER}`, status: 'working' })

        const chip = page.getByTestId('checklist-chip')
        const panel = page.getByTestId('checklist-panel')
        const terminal = page.locator(`[data-session-id="${LEAD}"] .xterm-helper-textarea`)
        await expect(chip).toHaveAttribute('data-progress', '2/5')
        await terminal.focus()
        await chip.click()
        await expect(panel).toBeVisible()
        if (process.env.T1579_BEFORE === '1') return shot(page, 'checklists-1200')

        await expect(page.locator(TAB)).toHaveAttribute('data-active', 'true')
        await expect(chip).toHaveAttribute('aria-pressed', 'true')
        await expect(page.locator('[data-checklist-section="open"]').getByTestId('checklist-row')).toContainText(['사무실 이사', '온라인 서점 1.4 배포', '예약 앱 알림 문자', '강의 자료 정리'])
        await page.getByRole('button', { name: /^Done \d/ }).click()
        await expect(page.locator('[data-checklist-section="done"]').getByTestId('checklist-row')).toContainText(['1.3 배포'])
        await expect(page.getByTestId('checklist-title')).toHaveText('온라인 서점 1.4 배포')
        await expect(checklistRow(page, '온라인 서점 1.4 배포').getByTestId('checklist-row-needs-you')).toHaveText('1')
        await expect(checklistRow(page, '예약 앱 알림 문자').getByTestId('checklist-row-due')).toHaveText('in 4d')
        for (const width of [1200, 900]) {
            await resizeMainWindow(app, width, 800)
            expect(await cutOff(page), `${width} wide`).toEqual([])
            await shot(page, `checklists-${width}`)
        }
        await resizeMainWindow(app, 1200, 800)

        await page.getByTestId('checklist-item-reply').filter({ hasText: '최대 5일' }).click()
        await expect.poll(async () => (await api('GET', `/v1/checklists/${release}`)).checklist.items[2].answer?.text).toBe('최대 5일')
        await expect(checklistRow(page, '온라인 서점 1.4 배포').getByTestId('checklist-row-needs-you')).toHaveCount(0)

        await chip.click()
        await expect(panel).toHaveCount(0)
        await expect(page.locator(TAB)).toBeVisible()
        await expect(chip).toHaveAttribute('aria-pressed', 'false')
        await page.keyboard.press('Meta+Shift+J')
        await expect(panel).toBeVisible()
        await expect(page.getByTestId('checklist-add-input')).toBeFocused()
        await page.keyboard.press('Meta+Shift+J')
        await expect(panel).toHaveCount(0)
        await expect.poll(() => focusedSession(page)).toBe(LEAD)

        await page.locator(TAB).click()
        await pickChecklist(page, '사무실 이사')
        await expect(page.getByTestId('checklist-title')).toHaveText('사무실 이사')
        await expect(chip).toHaveAttribute('data-checklist-id', move)
        await pickChecklist(page, '온라인 서점 1.4 배포')
        await page.getByTestId('checklist-maker').click()
        await expect(panel).toHaveCount(0)
        await expect(page.locator(`[data-session-item="${WORKER}"]`)).toBeVisible()
        await expect.poll(() => page.evaluate(() => Array.from(document.querySelectorAll('[data-session-id]')).filter((el) => getComputedStyle(el).visibility === 'visible').map((el) => el.getAttribute('data-session-id')))).toEqual([WORKER])

        await page.locator('button[title^="Close Sidebar"]').click()
        await resizeMainWindow(app, 390, 800)
        await chip.click()
        await expect(panel).toHaveAttribute('data-stacked', 'true')
        expect(await cutOff(page), '390 wide').toEqual([])
        await shot(page, 'checklists-390')
        await resizeMainWindow(app, 1200, 800)
        await page.keyboard.press('Meta+w')
        await expect(page.locator(TAB)).toHaveCount(0)
        await expect(panel).toHaveCount(0)
        expect(ctx.pageErrors).toEqual([])
    } finally {
        if (ctx) await closeApp(ctx)
        for (const dir of [home, ...work]) fs.rmSync(dir, { recursive: true, force: true })
    }
})
