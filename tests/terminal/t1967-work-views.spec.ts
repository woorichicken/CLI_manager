import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'

const OUT = process.env.T1967_SHOTS
type Row = [id: string, name: string, kind: 'bot' | 'lead' | 'talk' | 'work', state: string, minutes: number, words: string, parent?: string]
const ROWS: Row[] = [
    ['chief', '총괄', 'bot', 'done', 2, '오늘 정하실 것은 두 가지입니다. 아래 표에 적었습니다.'],
    ['plan', '일정 봇', 'bot', 'done', 6, '이번 주 마감 세 건을 달력에 넣었습니다.', 'chief'],
    ['news', '소식 봇', 'bot', 'idle', 40, '새 소식이 없습니다.', 'chief'],
    ['move', '이사 준비 팀장', 'lead', 'done', 11, '업체 세 곳의 견적을 비교했습니다.', 'chief'],
    ['freight', '운송 팀장', 'lead', 'done', 8, '차량 두 대를 예약할까요?', 'move'],
    ['pack', '포장 봇', 'bot', 'idle', 25, '상자 수를 정리했습니다.', 'freight'],
    ['web', '홈페이지 팀', 'bot', 'done', 4, '첫 화면 문구를 바꿨습니다. 확인해 주세요.'],
    ['copy', '콘텐츠 팀', 'bot', 'idle', 25, '이번 달 글 네 편을 예약했습니다.'],
    ['check', '검수 팀', 'bot', 'done', 9, '화면 검토를 마쳤습니다. 고칠 곳은 두 곳입니다.'],
    ['t1', '올해 목표 정리', 'talk', 'idle', 55, '세 가지로 줄여 적었습니다.', 'chief'],
    ['t2', '이사 날짜 의논', 'talk', 'done', 12, '토요일 오전이 가장 쌉니다. 잡을까요?', 'move'],
    ['t3', '첫 화면 의논', 'talk', 'done', 5, '사진을 크게 쓰는 안을 추천합니다. 이대로 할까요?', 'web'],
    ['t4', '문의 양식 의논', 'talk', 'idle', 70, '칸을 다섯 개로 줄였습니다.', 'web'],
    ['t5', '글감 고르기', 'talk', 'done', 18, '후보 여섯 개를 골랐습니다. 어느 것부터 쓸까요?', 'copy'],
    ['w1', '견적 비교', 'work', 'idle', 90, '세 곳을 비교했습니다.', 'move'],
    ['w2', '첫 화면 시안', 'work', 'working', 0, '', 'web'],
    ['w3', '사진 고르기', 'work', 'working', 0, '', 'web'],
    ['w4', '글자 크기 맞추기', 'work', 'idle', 35, '모두 맞췄습니다.', 'web'],
    ['w5', '봄 글 초안', 'work', 'working', 0, '', 'copy'],
    ['w6', '접근성 확인', 'work', 'idle', 28, '키보드로 모두 닿습니다.', 'check'],
    ['w7', '링크 확인', 'work', 'idle', 31, '끊긴 링크가 없습니다.', 'check'],
    ['pin', '월간 일정', 'talk', 'idle', 60, '다음 달 일정을 정리했습니다.'],
    ['other', '회의 기록', 'talk', 'done', 30, '회의록을 공유할까요?']
]
const FACES: Record<string, [string, string]> = { pack: ['#82b88c', '포'], chief: ['#f5b83d', '총'], plan: ['#5b9df5', '일'], news: ['#8f7bf0', '소'], web: ['#39b98a', '홈'], copy: ['#ef7d7d', '콘'], check: ['#4db5c9', '검'] }
const face = (id: string): string => 'data:image/svg+xml;base64,' + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="${FACES[id][0]}"/><text x="48" y="65" font-size="48" font-family="Apple SD Gothic Neo" font-weight="700" text-anchor="middle" fill="#1b1b1f">${FACES[id][1]}</text></svg>`).toString('base64')

test('T1967 Work keeps branches, replies and the side panel across views at both window sizes', async () => {
    test.setTimeout(120_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'work-views-'))
    const bots = ROWS.filter(r => r[2] === 'bot')
    const ctx = await launchAppWithWorkspaces([{ id: 'demo', name: 'Design', path: home, sessions: ROWS.map(([id, name, kind]) => ({ id, name, isPinned: id === 'pin', role: kind === 'bot' ? 'lead' : kind })) }], {
        env: { CLIMANAGER_HOME: home },
        settings: { portFilter: { enabled: true, minPort: 65535, maxPort: 65535 }, showHomeWorkspace: false, showBots: true, botsFolder: path.join(home, 'bots') },
        config: { sessionRelations: ROWS.filter(r => r[6]).map((r, at) => ({ from: r[6], to: r[0], kind: 'opened', at: at + 1 })) }
    })
    try {
        const { app, page } = ctx
        await resizeMainWindow(app, 1200, 860)
        const faces = Object.fromEntries(Object.keys(FACES).map(id => [id, face(id)]))
        await app.evaluate(({ ipcMain }, { rows, bots, faces }) => {
            const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: any[]) => any>
            const workspaces = handlers.get('get-workspaces')!
            const row = new Map(rows.map(r => [r[0], r]))
            const now = Date.now()
            handlers.set('list-remote-bots', () => [{ host: 'studio-mac', hostName: 'Studio Mac', hostId: 'demo-mac', problem: null, bots: bots.map(r => ({ name: r[0], displayName: r[1], picture: '0123456789abcdef', sessionId: r[0], needsYou: 0, openItems: 0 })) }])
            handlers.set('bot-picture', (_: any, __: any, name: string) => faces[name] ?? null)
            handlers.set('get-workspaces', async (...args) => {
                const list = await workspaces(...args)
                for (const w of list) for (const s of w.sessions) if (row.has(s.id)) s.remote = { host: 'studio-mac', via: 'daemon', hostOwned: true, conversation: { agent: 'claude', id: s.id } }
                return list
            })
            handlers.set('peek-sessions', (_: any, ids: string[]) => ids.map(sessionId => ({ sessionId, state: row.get(sessionId)?.[3] === 'working' ? 'working' : 'idle', lastOutputAt: now - (row.get(sessionId)?.[4] ?? 30) * 60000, lastLine: '' })))
            handlers.set('conversation-get', (_: any, id: string) => ({
                sessionId: id, agent: 'claude', conversationId: id, remoteHost: 'studio-mac',
                turns: [{ role: 'assistant', ts: null, parts: [{ kind: 'text', text: row.get(id)?.[5] || '확인하고 있습니다.' }] }],
                working: false, inputShown: true, totalTurns: 1, truncated: false, prompt: null, queued: [], meta: null, revision: 1
            }))
        }, { rows: ROWS, bots, faces })
        await page.reload()
        await page.getByTestId('sidebar-view-menu').click()
        await page.locator('[data-view-tab="board"]').click()
        await page.locator('[data-work-scope="bots"]').click()
        await expect(page.locator('[data-board-scroll]')).toBeVisible()
        await app.evaluate(({ BrowserWindow }, rows) => {
            for (const w of BrowserWindow.getAllWindows()) w.webContents.send('session-screen-status', {
                enabled: true, running: true, reset: false,
                changes: rows.filter(r => r[3] !== 'idle').map(r => ({ sessionId: r[0], state: r[3], ...(r[3] === 'done' ? { unseenSince: Date.now() - r[4] * 60000 } : {}) }))
            })
        }, ROWS)
        await expect(page.locator('[data-board-scroll]')).toContainText('오늘 정하실 것은')
        await expect(page.locator('[data-board-scroll]')).toContainText('이번 달 글 네 편')
        const board = page.locator('[data-board-scroll]')
        const card = (id: string) => board.locator(`[data-board-card="${id}"]`)
        const view = (name: string) => page.locator(`button[data-work-view="${name}"]`)
        const choose = async (name: string) => {
            await view(name).click()
            await expect(view(name)).toHaveAttribute('aria-pressed', 'true')
            expect(await page.evaluate(() => localStorage.getItem('work-view'))).toBe(name)
        }
        const shot = async (name: string, widths = [1200, 900]) => {
            await page.locator('[data-board-page]').focus()
            await page.mouse.move(5, 5)
            for (const width of widths) {
                await resizeMainWindow(app, width, 860)
                await page.evaluate(() => document.fonts.ready.then(() => true))
                if (name === 'teams-other') {
                    await board.evaluate(el => { el.scrollTop = el.scrollHeight })
                    await expect(board.locator('[data-work-turn="other"] [data-work-turn-done]')).toBeInViewport()
                }
                await expect.poll(() => board.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
                await expect(board.locator('button button')).toHaveCount(0)
                await expect(board.locator('[data-board-card-name]').first()).toBeVisible()
                expect(await board.locator('[data-board-card-name]').evaluateAll(names => names.filter(el => {
                    const rect = el.getBoundingClientRect()
                    const parent = el.closest('[data-work-team], [data-board-scroll]')!.getBoundingClientRect()
                    return rect.width < 14 || rect.right <= parent.left || rect.left >= parent.right
                }).map(el => el.textContent)), name + '-' + width).toEqual([])
                if (OUT) {
                    await page.waitForTimeout(350)
                    await page.screenshot({ path: path.join(OUT, `${name}-${width}.png`) })
                }
            }
            await resizeMainWindow(app, 1200, 860)
        }
        if (process.env.T1967_BEFORE === '1') await shot('before')
        await expect(view('tree')).toHaveAttribute('aria-pressed', 'true')
        for (const scope of ['bots', 'all']) {
            await page.locator(`[data-work-scope="${scope}"]`).click()
            for (const name of ['tree', 'teams', 'list']) {
                await choose(name)
                await expect(page.locator('[data-board-menu="group"]')).toHaveCount(scope === 'all' && name === 'list' ? 1 : 0)
                const pinned = board.locator('[data-work-section="pinned"]')
                await expect(pinned).toHaveCount(scope === 'all' ? 1 : 0)
                if (scope === 'all') {
                    await expect(pinned.locator('[data-board-card="pin"]')).toBeVisible()
                    await expect(card('pin')).toHaveCount(1)
                    await expect(card('other')).toBeVisible()
                }
                if (name === 'teams') {
                    const inner = board.locator('[data-work-team="move"]')
                    await expect(inner.locator('[data-board-card="freight"]')).toBeVisible()
                    await expect(inner.locator('[data-board-card="pack"]')).toBeVisible()
                    if (scope === 'all') {
                        const other = board.locator('[data-work-section="loose"] [data-work-turn="other"]')
                        await expect(other.locator('[data-work-turn-reply]')).toBeVisible()
                        await expect(other.locator('[data-work-turn-done]')).toBeEnabled()
                    }
                }
                if (name === 'list') {
                    await expect(board.locator('[data-work-turn="plan"]')).toContainText('총괄')
                } else {
                    await expect(card('plan')).toHaveCount(1)
                    await expect(board.locator('[data-work-section="your-turn"]')).toHaveCount(0)
                    await expect(board.locator('[data-work-team="web"]')).toHaveCount(name === 'teams' ? 1 : 0)
                }
                await shot(name + '-' + scope)
                if (name === 'teams' && scope === 'all') {
                    await shot('teams-other')
                    await board.evaluate(el => { el.scrollTop = 0 })
                }
            }
        }
        await board.evaluate(el => { el.scrollTop = 62 })
        const listPosition = await board.evaluate(el => el.scrollTop)
        expect(listPosition).toBeGreaterThan(0)
        await choose('teams')
        await board.evaluate(el => { el.scrollTop = 0 })
        await choose('list')
        await expect.poll(() => board.evaluate(el => el.scrollTop)).toBe(listPosition)
        await board.evaluate(el => { el.scrollTop = 0 })
        await page.locator('[data-work-scope="bots"]').click()
        await choose('tree')
        const fold = board.locator('[data-work-fold="chief"]')
        await fold.click()
        await expect(card('plan')).toHaveCount(0)
        await fold.click()
        await expect(card('plan')).toBeVisible()
        const bundle = board.locator('[data-work-bundle="web"]')
        await expect(bundle).toContainText('3 work')
        await expect(card('w2')).toHaveCount(0)
        await bundle.click()
        await expect(card('w2')).toBeVisible()
        await bundle.click()
        await card('chief').click()
        const panel = page.locator('[data-session-peek="chief"]')
        await expect(panel).toBeVisible()
        await expect(page.locator('[data-work-tree-bar]')).toHaveCount(0)
        await shot('tree-peek', [1200])
        await choose('teams')
        await expect(panel).toBeVisible()
        await shot('teams-peek', [1200])
        await page.keyboard.press('Escape')
        await expect(panel).toHaveCount(0)
        await card('web').click()
        await expect(page.locator('[data-work-tree-bar="web"]')).toBeVisible()
        await expect(page.locator('[data-session-peek="web"]')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.locator('[data-session-peek]')).toHaveCount(0)
        await page.keyboard.press('Escape')
        await expect(view('teams')).toHaveAttribute('aria-pressed', 'true')
        const find = page.locator('[data-board-bar] input')
        await find.fill('운송')
        await expect(card('freight').locator('mark')).toHaveText('운송')
        await find.clear()
        for (const id of ['freight', 'move', 'web', 't3']) {
            const row = card(id)
            const done = row.locator('..').getByRole('button', { name: 'Done', exact: true })
            const box = () => row.evaluate(el => {
                const { width, height } = el.closest('[data-work-team]')!.getBoundingClientRect()
                return { width, height }
            })
            const before = await box()
            await row.hover()
            await expect(done).toHaveAttribute('title', 'Done')
            await expect(done).toHaveCSS('opacity', '1')
            if (OUT && id === 'freight') await page.screenshot({ path: path.join(OUT, 'teams-done-1200.png') })
            await page.mouse.move(5, 5)
            await expect(done).toHaveCSS('opacity', '0')
            await row.focus()
            await page.keyboard.press('Tab')
            await expect(done).toBeFocused()
            await expect(done).toHaveCSS('opacity', '1')
            await done.press('Enter')
            await expect(done).toHaveCount(0)
            await expect(row).toBeFocused()
            expect(await box()).toEqual(before)
            await expect(page.locator('[data-session-peek]')).toHaveCount(0)
        }
        await find.fill('시안')
        await expect(card('w2').locator('mark')).toHaveText('시안')
        await find.fill('날짜')
        await expect(card('t2').locator('mark')).toHaveText('날짜')
        await expect(card('web')).toHaveCount(0)
        await choose('tree')
        await expect(card('t2').locator('mark')).toHaveText('날짜')
        await expect(card('chief')).toBeVisible()
        await expect(card('plan')).toHaveCount(0)
        await find.fill('nonexistent123')
        await expect(board.locator('[data-board-empty]')).toContainText('No sessions match')
        await find.clear()
        await expect(board.locator('[data-work-turn="chief"]')).toBeVisible()
        await card('chief').focus()
        await page.keyboard.press('ArrowDown')
        await expect(card('plan')).toBeFocused()
        await choose('teams')
        await expect(card('plan')).toBeFocused()
        await choose('tree')
        const turn = board.locator('[data-work-turn="chief"]')
        await turn.locator('[data-work-turn-reply]').click()
        const draft = turn.getByTestId('inbox-reply-input')
        await draft.fill('견적 확인')
        await draft.press('ArrowLeft')
        for (const view of ['list', 'teams', 'tree']) {
            await choose(view)
            await expect(draft).toBeFocused()
            expect(await draft.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(4)
        }
        await expect(draft).toHaveValue('견적 확인')
        expect(ctx.pageErrors).toEqual([])
    } finally {
        await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})
