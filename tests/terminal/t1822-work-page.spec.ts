import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, writeToTerminal, resizeMainWindow, setMainWindowSeen, termText, LaunchResult, REPO_ROOT } from './helpers'

/**
 * T1822 — the Work tab (`app:board`) with bots, in the real app: Bots first and the yellow number for what waits outside
 * them · a question answered on its card · a turn that ended unseen kept after it was looked at, until Done · an inbox
 * request with its page · a bot opened as a tree with its chat beside it · Everything by lead and by status · waking a
 * bot · the choice kept over a reload · nothing wider than the page at 1440 and 900. Then: an answer being written kept
 * and sent once · a permission answered in the panel only · a bot that wakes late · nothing read behind · a filter that
 * keeps the leads, and the Board's saved choices.
 *
 * `T1822_SHOTS=<dir>` saves each step.
 */

const SHOTS = process.env.T1822_SHOTS
const CHAT = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const LONG_TURN_MS = 600_000

interface Seed { id: string; name: string; says: string; question?: string; working?: true; extra?: Record<string, string> }

let ctx: LaunchResult | null = null
let home = ''
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (home) fs.rmSync(home, { recursive: true, force: true })
})

const LEAD = { role: 'lead' }
const WORKSPACES: Array<{ id: string; dir: string; agents: Seed[]; quiet: Seed[] }> = [
    { id: 'w-pay', dir: 'payments-api', agents: [
        { id: 's-ask', name: '운영 DB 이전', says: '옮길 준비가 끝났습니다.', question: '어느 서버부터 옮길까요?|스테이징 먼저|시험 서버에서 먼저 확인합니다|운영 바로|점검 시간 없이 바로 옮깁니다' },
        { id: 's-work', name: '환불 반올림 고치기', says: '고쳤습니다.', working: true },
        { id: 's-done', name: '검색 색인 다시 만들기', says: '문서 120만 개를 다시 만들었습니다. 옛 색인은 지울까요?' }
    ], quiet: [{ id: 's-lead', name: '환불 개편 팀장', says: '세 갈래로 나눠 열었습니다.', extra: LEAD }, { id: 's-log', name: '로그 정리', says: '30일 지난 로그 41GB를 지웠습니다.' }] },
    { id: 'w-app', dir: 'mobile-app', agents: [
        { id: 's-login', name: '로그인 화면 고르기', says: '두 안을 만들었습니다.', question: '로그인 화면을 어느 안으로 할까요?|한 화면에 모두|입력칸과 간편 로그인을 같이 둡니다|두 단계로|이메일을 먼저 묻습니다' }
    ], quiet: [{ id: 's-app', name: '앱 첫 화면 팀장', says: '로그인 안만 정하면 됩니다.', extra: LEAD }, { id: 's-onb', name: '온보딩 문구', says: '세 화면의 문구를 줄였습니다.' }] },
    { id: 'w-docs', dir: 'docs', agents: [
        { id: 's-dev', name: '요금제 문구 고치기', says: '두 안을 썼습니다.', question: '요금제 이름을 어느 쪽으로 할까요?|Pro|지금 쓰는 이름입니다|Team|여럿이 쓰는 것이 드러납니다' }
    ], quiet: [{ id: 's-new', name: '공모전 팀장', says: '아직 연 세션이 없습니다.', extra: LEAD }, { id: 's-docs', name: '문서 정리 팀장', says: '문서 38개를 정리했습니다.', extra: LEAD }, { id: 's-d1', name: '옛 문서 지우기', says: '안 쓰는 문서 14개를 지웠습니다.' }] },
    { id: 'w-b1', dir: 'bots/chief', agents: [], quiet: [{ id: 's-chief', name: 'chief', says: '두 팀이 돌고 있습니다. 답이 필요한 곳은 두 곳입니다.', extra: { bot: 'chief' } }] },
    { id: 'w-b2', dir: 'bots/content', agents: [{ id: 's-content', name: 'content', says: '소재를 정하면 대본부터 씁니다.', question: '이번 주 영상은 어느 소재로 갈까요?|기억력 실험|반응이 가장 좋았던 소재입니다|배포 실수담|새로 고른 소재입니다', extra: { bot: 'content' } }], quiet: [] },
    { id: 'w-b3', dir: 'bots/release', agents: [{ id: 's-release', name: 'release', says: '1.8.0 시험을 모두 통과했습니다.', question: '1.8.0을 지금 배포할까요?|지금 배포|시험은 모두 통과했습니다|내일 아침에|사람이 있는 시간에 합니다', extra: { bot: 'release' } }], quiet: [] },
    { id: 'w-b4', dir: 'bots/inbox', agents: [{ id: 's-inbox', name: 'inbox', says: '답장 초안 3개를 써 뒀습니다. 보고 알려 주세요.', extra: { bot: 'inbox' } }], quiet: [] }
]
const OPENED = [
    ['s-chief', 's-lead'], ['s-chief', 's-app'], ['s-lead', 's-ask'], ['s-lead', 's-work'], ['s-lead', 's-done'], ['s-lead', 's-log'],
    ['s-app', 's-login'], ['s-app', 's-onb'], ['s-docs', 's-dev'], ['s-docs', 's-d1']
]
const SESSIONS = WORKSPACES.flatMap(workspace => [...workspace.quiet, ...workspace.agents])

async function launch(): Promise<LaunchResult> {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1822-')))
    const folder = (name: string): string => { const at = path.join(home, name); fs.mkdirSync(at, { recursive: true }); return at }
    // a folder is a bot by its SOUL.md; contest has no session: it is asleep
    for (const bot of ['chief', 'content', 'release', 'inbox', 'contest']) fs.writeFileSync(path.join(folder(`bots/${bot}`), 'SOUL.md'), `# ${bot}\n`)
    const claudeDir = path.join(home, 'claude')
    let conversation = 0
    const agent = (dir: string, seed: Seed) => {
        const cliSessionId = `00000000-0000-4000-8000-0000000182${String(++conversation).padStart(2, '0')}`
        const project = path.join(claudeDir, 'projects', folder(dir).replace(/[^A-Za-z0-9]/g, '-'))
        fs.mkdirSync(project, { recursive: true })
        const file = path.join(project, `${cliSessionId}.jsonl`)
        const line = (uuid: string, role: string, text: string, parentUuid: string | null): string =>
            JSON.stringify({ type: role, uuid, parentUuid, timestamp: '2026-12-27T01:00:00.000Z', message: { role, content: [{ type: 'text', text }] } })
        fs.writeFileSync(file, `${line('u1', 'user', '시작해 줘', null)}\n${line('a1', 'assistant', seed.says, 'u1')}\n`)
        const flags = `--continue --work-ms ${seed.working ? LONG_TURN_MS : 1200} --says '${seed.says}'${seed.question ? ` --question '${seed.question}'` : ''}`
        return { id: seed.id, name: seed.name, cliSessionId, cliToolName: 'claude', cliCommand: `node ${CHAT} --transcript ${file} ${flags}`, ...seed.extra }
    }
    return launchAppWithWorkspaces(
        WORKSPACES.map(({ id, dir, agents, quiet }) => ({ id, name: path.basename(dir), path: folder(dir), sessions: [...quiet.map(({ id: sid, name, says, extra }) => ({ id: sid, name, initialCommand: `clear; echo '${says}'; exec cat`, ...extra })), ...agents.map(seed => agent(dir, seed))] })) as never,
        {
            env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claudeDir },
            workView: 'list',
            settings: { showHomeWorkspace: false, showSessionStatus: true, showBots: true, undoSessionEnd: true, botsFolder: path.join(home, 'bots'), controlApi: { enabled: true, port: 0 } },
            config: { sessionRelations: OPENED.map(([from, to], i) => ({ from, to, kind: 'opened', at: i + 1 })) }
        } as never
    )
}

const work = (page: Page) => page.locator('[data-board-page][data-active="true"]')
const section = (page: Page, name: string) => work(page).locator(`[data-work-section="${name}"]`)
const ids = (page: Page, selector: string, attribute: string) => work(page).locator(selector).evaluateAll((all, name) => all.map(el => el.getAttribute(name)), attribute)

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.mouse.move(700, 890)
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

/** Rows and cards drawn past the page's own column, and whether the page scrolls sideways. */
const tooWide = (page: Page): Promise<string[]> => work(page).locator('[data-board-scroll]').evaluate(scroller => {
    const right = scroller.getBoundingClientRect().right
    const past = Array.from(scroller.querySelectorAll<HTMLElement>('[data-board-card], [data-work-question], [data-work-turn]')).filter(el => el.getBoundingClientRect().right > right + 0.5)
    return [...past.map(el => el.outerHTML.slice(0, 80)), ...(scroller.scrollWidth > scroller.clientWidth ? ['sideways scroll'] : [])]
})

async function post(route: string, body: object): Promise<void> {
    const { url, token } = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf8')) as { url: string; token: string }
    const answer = await fetch(`${url}${route}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-Client-Name': 't1822', 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    expect(answer.ok, await answer.text()).toBe(true)
}

test('T1822 the Work tab: bots first, questions answered in place, your turn kept until Done, trees, Everything', async () => {
    test.setTimeout(110_000)
    ctx = await launch()
    const { app, page } = ctx
    await resizeMainWindow(app, 1440, 900)
    await setMainWindowSeen(ctx, true)
    const agents = WORKSPACES.flatMap(workspace => workspace.agents)
    await Promise.all(agents.map(({ id }) => expect.poll(() => termText(page, id), { timeout: 25_000 }).toContain('Claude Code (mock)')))
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    await expect(work(page).locator('[data-board-loading]')).toHaveCount(0, { timeout: 15_000 })
    await expect(page.locator('[data-page-tab="app:board"]')).toContainText('Work')
    // the turns run while the page covers the sessions, so the ones that end were not seen
    await Promise.all(agents.map(({ id, question }) => writeToTerminal(page, id, question ? 'QUESTION\r' : '이어서 해 줘\r')))

    // Bots first: their questions, their turns, their rows — and how many wait outside them (s-dev, under a plain lead)
    await expect(work(page)).toHaveAttribute('data-work-shown', 'bots')
    await expect.poll(async () => (await ids(page, '[data-work-question]', 'data-work-question')).sort(), { timeout: 15_000 }).toEqual(['s-content', 's-release'])
    await expect(work(page).locator('[data-work-outside]')).toHaveText('1', { timeout: 10_000 })
    await expect(work(page).locator('[data-work-scope="bots"]')).toContainText('5')
    await expect(work(page).locator('[data-board-total]')).toHaveText(String(SESSIONS.length))
    await expect.poll(() => ids(page, '[data-work-turn]', 'data-work-turn'), { timeout: 15_000 }).toEqual(['s-inbox'])
    await expect(work(page).locator('[data-work-turn="s-inbox"] [data-work-turn-text]')).toHaveText('답장 초안 3개를 써 뒀습니다. 보고 알려 주세요.', { timeout: 10_000 })
    expect(await ids(page, '[data-work-bot]', 'data-work-bot')).toEqual(['chief', 'content', 'inbox', 'release', 'contest'])
    await expect(work(page).locator('[data-work-bot="contest"]')).toHaveAttribute('data-awake', 'false')
    const chief = work(page).locator('[data-work-bot="chief"]')
    await expect(chief.locator('[data-work-below]')).toHaveAttribute('data-work-below', '8')
    await expect(chief.locator('[data-board-card-line]')).toHaveText('두 팀이 돌고 있습니다. 답이 필요한 곳은 두 곳입니다.')
    await expect(chief.locator('[data-work-below-state="waiting"]')).toHaveText('2')
    await expect(work(page).locator('[data-work-section="leads"], [data-work-section="loose"]')).toHaveCount(0)
    expect(await tooWide(page)).toEqual([])
    await shot(page, 'bots')

    // answered on its card: the terminal took the choice, the card goes
    const release = work(page).locator('[data-work-question="s-release"]')
    await expect(release).toHaveAttribute('data-on-card', 'true')
    await expect(release.locator('[data-work-question-text]')).toHaveText('1.8.0을 지금 배포할까요?')
    await expect(release.locator('[data-work-option]')).toHaveCount(2)
    await expect(release.locator('[data-work-question-context]')).toHaveCount(0)
    await release.locator('[data-work-option]', { hasText: '내일 아침에' }).click()
    await expect(release).toHaveCount(0, { timeout: 10_000 })
    // and in the person's own words
    const content = work(page).locator('[data-work-question="s-content"]')
    await content.locator('[data-work-answer-input]').fill('둘 다 짧게')
    await content.locator('[data-work-answer-send]').click()
    await expect(content).toHaveCount(0, { timeout: 10_000 })
    await expect(section(page, 'waiting')).toHaveCount(0)

    // looked at, the turn is no longer green — and still the person's until Done
    await work(page).locator('[data-work-turn-open="s-inbox"]').click()
    await expect(page.locator('[data-session-peek="s-inbox"]')).toBeVisible()
    expect(await tooWide(page)).toEqual([])
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-session-peek]')).toHaveCount(0)
    await work(page).locator('[data-work-turn-open="s-inbox"]').click({ modifiers: ['Meta'] })
    await expect(page.locator('[data-board-page]')).not.toHaveAttribute('data-active', 'true')
    await page.waitForTimeout(1500)
    await page.locator('[data-page-tab="app:board"]').click()
    await expect(work(page).locator('[data-work-bot="inbox"]')).toHaveAttribute('data-state', 'idle', { timeout: 10_000 })
    await expect(work(page).locator('[data-work-turn="s-inbox"]')).toHaveCount(1)
    await work(page).locator('[data-work-turn="s-inbox"] [data-work-turn-done]').click()
    await expect(work(page).locator('[data-work-turn="s-inbox"]')).toHaveCount(0)

    // an inbox request: its own words and its page, gone with Done
    await post('/v1/inbox', { sessionId: 's-chief', kind: 'login', text: '문자 발송 계정에 로그인해 주세요.', url: 'https://example.com/login' })
    const request = work(page).locator('[data-work-turn="s-chief"][data-turn-kind="request"]')
    await expect(request.locator('[data-work-turn-text]')).toHaveText('문자 발송 계정에 로그인해 주세요.')
    await expect(request.locator('[data-work-turn-page]')).toBeVisible()
    await request.locator('[data-work-turn-done]').click()
    await expect(request).toHaveCount(0)

    // waking: why it could not is said on the row
    await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('open-bot')
        ipcMain.handle('open-bot', () => ({ ok: false, message: 'No agent to wake it with.' }))
    })
    await work(page).locator('[data-work-bot="contest"]').click()
    await expect(work(page).locator('[data-work-bot="contest"] [role="alert"]')).toHaveText('No agent to wake it with.')

    // a bot with sessions opens as a tree, its chat beside it; Esc steps back one at a time
    await chief.click()
    await expect(work(page)).toHaveAttribute('data-work-shown', 'tree')
    await expect(page.locator('[data-session-peek="s-chief"]')).toBeVisible()
    expect(await ids(page, '[data-work-tree-row]', 'data-work-tree-row')).toEqual(['s-chief', 's-lead', 's-ask', 's-work', 's-done', 's-log', 's-app', 's-login', 's-onb'])
    expect((await ids(page, '[data-work-question]', 'data-work-question')).sort()).toEqual(['s-ask', 's-login'])
    expect(await tooWide(page)).toEqual([])
    await shot(page, 'tree')
    await work(page).locator('[data-work-tree-fold="s-lead"]').click()
    await expect(work(page).locator('[data-work-tree-row]')).toHaveCount(5)
    await work(page).locator('[data-board-card="s-login"]').click()
    await expect(page.locator('[data-session-peek="s-login"]')).toBeVisible()
    await work(page).locator('[data-board-card="s-login"]').focus()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-session-peek]')).toHaveCount(0)
    await expect(work(page)).toHaveAttribute('data-work-shown', 'tree')
    await page.keyboard.press('Escape')
    await expect(work(page)).toHaveAttribute('data-work-shown', 'bots')

    // Everything: every question, the leads no bot opened, no yellow number
    await work(page).locator('[data-work-scope="all"]').click()
    await expect(work(page).locator('[data-work-outside]')).toHaveCount(0)
    expect((await ids(page, '[data-work-question]', 'data-work-question')).sort()).toEqual(['s-ask', 's-dev', 's-login'])
    expect((await ids(page, '[data-work-lead]', 'data-work-lead')).sort()).toEqual(['s-docs', 's-new'])
    await expect(work(page).locator('[data-work-turn="s-done"] [data-work-turn-text]')).toHaveText('문서 120만 개를 다시 만들었습니다. 옛 색인은 지울까요?', { timeout: 10_000 })
    expect(await tooWide(page)).toEqual([])
    await shot(page, 'everything')

    // by status, and a state alone — a session inside a tree included
    await work(page).locator('[data-board-menu="group"]').click()
    await page.locator('[data-board-menu-list="group"] [data-board-menu-item="status"]').click()
    expect((await ids(page, '[data-board-column="needs"] [data-board-card]', 'data-board-card')).sort()).toEqual(['s-ask', 's-dev', 's-login'])
    await shot(page, 'status')
    await work(page).locator('[data-board-pill="working"]').click()
    expect(await ids(page, '[data-board-card]', 'data-board-card')).toEqual(['s-work'])

    await resizeMainWindow(app, 900, 800)
    await work(page).locator('[data-board-pill="working"]').click()
    await expect.poll(() => tooWide(page)).toEqual([])
    await shot(page, 'narrow')

    // the choice and the checked-off turn are kept over a reload
    await page.reload()
    await page.getByTestId('sidebar-view-menu').click({ timeout: 20_000 })
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    await expect(work(page)).toHaveAttribute('data-work-shown', 'all', { timeout: 10_000 })
    await expect(work(page)).toHaveAttribute('data-board-group', 'status')
    expect(await page.evaluate(() => (JSON.parse(localStorage.getItem('work-your-turn') ?? '{}') as Record<string, { checked?: boolean }>)['s-inbox']?.checked)).toBe(true)
})

async function openWork(page: Page): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click({ timeout: 20_000 })
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    await expect(work(page).locator('[data-board-loading]')).toHaveCount(0, { timeout: 15_000 })
}

async function ask(page: Page, id: string, prompt: string): Promise<void> {
    await expect.poll(() => termText(page, id), { timeout: 25_000 }).toContain('Claude Code (mock)')
    await writeToTerminal(page, id, `${prompt}\r`)
}

/** Counts the calls of an IPC channel in main from now on, those about `sessionId` only. */
async function countCalls(app: LaunchResult['app'], channel: string, sessionId: string): Promise<() => Promise<number>> {
    await app.evaluate(({ ipcMain }, [channel, sessionId]) => {
        const counts = ((globalThis as { t1822Calls?: Record<string, number> }).t1822Calls ??= {})
        counts[channel] = 0
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const handler = handlers.get(channel)!
        handlers.set(channel, (...args) => {
            if (args[1] === sessionId) counts[channel]++
            return handler(...args)
        })
    }, [channel, sessionId] as const)
    return () => app.evaluate((_electron, channel) => (globalThis as unknown as { t1822Calls: Record<string, number> }).t1822Calls[channel], channel)
}

test('T1822 an answer being written outlives its card, and one press sends it once', async () => {
    test.setTimeout(80_000)
    ctx = await launch()
    const { app, page } = ctx
    await resizeMainWindow(app, 1440, 900)
    await openWork(page)
    await work(page).locator('[data-work-scope="all"]').click()
    await ask(page, 's-ask', 'QUESTION')
    const question = work(page).locator('[data-work-question="s-ask"]')
    const input = question.locator('[data-work-answer-input]')
    await question.locator('[data-work-write]').click({ timeout: 15_000 })
    await input.fill('둘 다')

    // a filter, the other group, the bots alone, the bot's tree
    await work(page).locator('[data-board-pill="waiting"]').click()
    await expect(question).toHaveCount(0)
    await work(page).locator('[data-board-pill="waiting"]').click()
    await expect(input).toHaveValue('둘 다')
    for (const group of ['status', 'lead']) {
        await work(page).locator('[data-board-menu="group"]').click()
        await page.locator(`[data-board-menu-list="group"] [data-board-menu-item="${group}"]`).click()
    }
    await expect(input).toHaveValue('둘 다')
    await work(page).locator('[data-work-scope="bots"]').click()
    await expect(question).toHaveCount(0)
    await work(page).locator('[data-work-bot="chief"]').click()
    await expect(work(page)).toHaveAttribute('data-work-shown', 'tree')
    await expect(input).toHaveValue('둘 다')

    // the Enter that ends a syllable, and one held down since before the words were there, send nothing
    const calls = await countCalls(app, 'prompt-answer', 's-ask')
    await input.focus()
    const keys = await page.context().newCDPSession(page)
    await input.press('End')
    await keys.send('Input.imeSetComposition', { text: '요', selectionStart: 1, selectionEnd: 1 })
    await expect(input).toHaveValue('둘 다요')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(400)
    expect(await calls()).toBe(0)
    await input.fill('')
    await page.keyboard.down('Enter')
    await input.fill('둘 다')
    await page.keyboard.down('Enter')
    await page.keyboard.down('Enter')
    await page.waitForTimeout(400)
    expect(await calls()).toBe(0)
    await page.keyboard.up('Enter')

    // one press, held: once in the app, once in the terminal
    await page.keyboard.down('Enter')
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    await expect(question).toHaveCount(0, { timeout: 10_000 })
    expect(await calls()).toBe(1)
    expect((await termText(page, 's-ask')).match(/CHOSE:.*/g)?.map(line => line.trim())).toEqual(['CHOSE: custom 둘 다'])
    // the next question starts empty
    await ask(page, 's-ask', 'QUESTION')
    await question.locator('[data-work-write]').click({ timeout: 15_000 })
    await expect(input).toHaveValue('')
})

test('T1822 a permission is answered in the panel, a late bot does not take it over, and nothing is read behind', async () => {
    test.setTimeout(80_000)
    ctx = await launch()
    const { app, page } = ctx
    await resizeMainWindow(app, 1440, 900)
    await openWork(page)
    await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('open-bot')
        ipcMain.handle('open-bot', () => new Promise(resolve => {
            Object.assign(globalThis, { t1822Wake: () => resolve({ ok: true, sessionId: 's-inbox' }) })
        }))
    })
    const wakes = (): Promise<void> => app.evaluate(() => (globalThis as unknown as { t1822Wake: () => void }).t1822Wake())
    const contest = work(page).locator('[data-work-bot="contest"]')

    await ask(page, 's-release', 'ASK')
    const permission = work(page).locator('[data-work-question="s-release"]')
    await expect(permission).toBeVisible({ timeout: 15_000 })
    await contest.click()
    await expect(contest).toContainText('Waking')
    await expect(permission).toHaveAttribute('data-on-card', 'false')
    await expect(permission.locator('[data-work-option]')).toHaveCount(0)
    await permission.locator('[data-work-question-panel]').click()
    await expect(page.locator('[data-session-peek="s-release"]')).toBeVisible()
    await wakes()
    await expect(contest).not.toContainText('Waking')
    await page.waitForTimeout(500)
    await expect(page.locator('[data-session-peek="s-release"]')).toBeVisible()
    // with nothing opened meanwhile, the bot's own panel comes
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-session-peek]')).toHaveCount(0)
    await contest.click()
    await expect(contest).toContainText('Waking')
    await wakes()
    await expect(page.locator('[data-session-peek="s-inbox"]')).toBeVisible()
    await page.keyboard.press('Escape')

    await ask(page, 's-content', 'QUESTION')
    const question = work(page).locator('[data-work-question="s-content"]')
    await question.locator('[data-work-answer-input]').fill('쓰던 답', { timeout: 15_000 })
    await work(page).locator('[data-work-bot="chief"]').click({ modifiers: ['Meta'] })
    await expect(page.locator('[data-board-page]')).not.toHaveAttribute('data-active', 'true')
    const reads = await countCalls(app, 'conversation-get', 's-content')
    const project = path.join(home, 'claude/projects', path.join(home, 'bots/content').replace(/[^A-Za-z0-9]/g, '-'))
    const later = { type: 'assistant', uuid: 'later', parentUuid: 'a1', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: '뒤에서 온 글' }] } }
    fs.appendFileSync(path.join(project, fs.readdirSync(project).find(name => name.endsWith('.jsonl'))!), `${JSON.stringify(later)}\n`)
    await page.waitForTimeout(3000)
    expect(await reads()).toBe(0)
    await page.locator('[data-page-tab="app:board"]').click()
    await expect(question.locator('[data-work-answer-input]')).toHaveValue('쓰던 답')
    await expect.poll(reads).toBeGreaterThan(0)
})

test("T1822 the Board's choices are taken over, and a filter keeps the leads", async () => {
    test.setTimeout(80_000)
    ctx = await launch()
    const { app, page } = ctx
    await resizeMainWindow(app, 1440, 900)
    // a reload drops a start that is still being typed
    for (const id of ['s-dev', 's-ask']) await expect.poll(() => termText(page, id), { timeout: 25_000 }).toContain('Claude Code (mock)')
    const old = JSON.stringify({ lastLine: false, sessionId: true })
    await page.evaluate(old => {
        localStorage.setItem('board-display-status', old)
        localStorage.setItem('work-scope', 'all')
        localStorage.setItem('work-your-turn', JSON.stringify({ 's-onb': { at: Date.now() - 90_000 }, 's-d1': { at: 90 } }))
    }, old)
    await page.reload()
    await openWork(page)
    const lead = work(page).locator('[data-work-lead="s-docs"]')
    await expect(lead.locator('[data-board-card-line]')).toHaveText('')
    await expect(lead.locator('[data-board-card-id]')).toHaveCount(1)
    expect(await page.evaluate(() => localStorage.getItem('board-display-status'))).toBe(old)
    await expect.poll(() => ids(page, '[data-work-turn]', 'data-work-turn'), { timeout: 10_000 }).toEqual(['s-onb'])
    await expect(work(page).locator('[data-work-turn="s-onb"] [data-work-turn-text]')).toHaveText('')
    await expect(work(page).locator('[data-work-finished-toggle]')).toHaveAttribute('aria-expanded', 'false')
    await work(page).locator('[data-work-finished-toggle]').click()
    await expect(work(page).locator('[data-work-finished="s-d1"]')).toBeVisible()
    await work(page).locator('[data-work-finished-toggle]').click()

    await ask(page, 's-dev', 'QUESTION')
    await ask(page, 's-ask', 'QUESTION')
    await expect(work(page).locator('[data-board-pill="waiting"]')).toContainText('2', { timeout: 15_000 })
    await work(page).locator('[data-board-pill="waiting"]').click()
    await expect(work(page)).toHaveAttribute('data-board-group', 'lead')
    await expect(work(page).locator('[data-board-group-body="lead"]')).toBeVisible()
    expect(await ids(page, '[data-work-section="bots"] [data-work-tree-row]', 'data-work-tree-row')).toEqual(['s-chief', 's-lead', 's-ask'])
    expect(await ids(page, '[data-work-section="leads"] [data-work-tree-row]', 'data-work-tree-row')).toEqual(['s-docs', 's-dev'])
    expect(await ids(page, '[data-work-tree-row][data-aside]', 'data-work-tree-row')).toEqual(['s-chief', 's-lead', 's-docs'])
    expect(await tooWide(page)).toEqual([])
    await shot(page, 'filtered-by-lead')
    await work(page).locator('[data-board-pill="waiting"]').click()

    // Reset is the person's own choice: the Board's does not come back over it
    await work(page).locator('[data-board-menu="display"]').click()
    await page.locator('[data-board-display-reset]').click()
    await page.reload()
    await openWork(page)
    await expect(lead.locator('[data-board-card-id]')).toHaveCount(0)
    await expect(lead.locator('[data-board-card-line]')).toHaveText('문서 38개를 정리했습니다.')
})

test('T1822 words written for a question that went are not sent to the next one that reads the same', async () => {
    test.setTimeout(60_000)
    ctx = await launch()
    const { page } = ctx
    await resizeMainWindow(ctx.app, 1440, 900)
    await openWork(page)
    await work(page).locator('[data-work-scope="all"]').click()
    await ask(page, 's-ask', 'QUESTION')
    const question = work(page).locator('[data-work-question="s-ask"]')
    const input = question.locator('[data-work-answer-input]')
    const chosen = async (): Promise<string[] | undefined> => (await termText(page, 's-ask')).match(/CHOSE:.*/g)?.map(line => line.trim())
    await question.locator('[data-work-write]').click({ timeout: 15_000 })
    await input.fill('첫 질문에 쓰던 답')
    // answered in its terminal; the same words come up again
    await writeToTerminal(page, 's-ask', '\r')
    await expect(question).toHaveCount(0, { timeout: 10_000 })
    await writeToTerminal(page, 's-ask', 'QUESTION\r')
    await expect(input).toHaveValue('첫 질문에 쓰던 답', { timeout: 10_000 })
    await question.locator('[data-work-answer-send]').dblclick()
    await expect(question.getByRole('alert')).toContainText('The question changed')
    await page.waitForTimeout(500)
    expect(await chosen()).toEqual(['CHOSE: 스테이징 먼저'])
    await input.press('Enter')
    await expect(question).toHaveCount(0, { timeout: 10_000 })
    expect(await chosen()).toEqual(['CHOSE: 스테이징 먼저', 'CHOSE: custom 첫 질문에 쓰던 답'])
})

test('T1822 a bot that wakes leaves an open panel alone: what is typed there meanwhile stays', async () => {
    test.setTimeout(60_000)
    ctx = await launch()
    const { app, page } = ctx
    await resizeMainWindow(app, 1440, 900)
    await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('open-bot')
        ipcMain.handle('open-bot', () => new Promise(resolve => {
            Object.assign(globalThis, { t1822Wake: () => resolve({ ok: true, sessionId: 's-release' }) })
        }))
    })
    await openWork(page)
    await work(page).locator('[data-work-scope="all"]').click()
    await work(page).locator('[data-work-lead="s-new"]').click()
    const input = page.locator('[data-session-peek="s-new"] [data-shell-line] input')
    await expect(input).toBeEnabled()
    const contest = work(page).locator('[data-work-bot="contest"]')
    await contest.click()
    await expect(contest).toContainText('Waking')
    await input.fill('기다리는 동안 입력한 글')
    await app.evaluate(() => (globalThis as unknown as { t1822Wake: () => void }).t1822Wake())
    await expect(contest).not.toContainText('Waking')
    await page.waitForTimeout(500)
    await expect(input).toHaveValue('기다리는 동안 입력한 글')
    await expect(page.locator('[data-session-peek="s-release"]')).toHaveCount(0)
})

test("T1822 Done waits for the turn's own words", async () => {
    test.setTimeout(60_000)
    ctx = await launch()
    const { app, page } = ctx
    await resizeMainWindow(app, 1440, 900)
    await setMainWindowSeen(ctx, true)
    await openWork(page)
    const row = work(page).locator('[data-work-turn="s-inbox"][data-turn-kind="finished"]')
    const words = row.locator('[data-work-turn-text]')
    const done = row.locator('[data-work-turn-done]')
    const turnAt = (): Promise<number> => page.evaluate(() => (JSON.parse(localStorage.getItem('work-your-turn') ?? '{}') as Record<string, { at: number }>)['s-inbox']?.at ?? 0)
    await ask(page, 's-inbox', '첫 번째 시험 턴')
    await expect(words).toHaveText('답장 초안 3개를 써 뒀습니다. 보고 알려 주세요.', { timeout: 15_000 })
    const firstAt = await turnAt()
    await done.click()
    await expect(row).toHaveCount(0)

    // the read of the next turn's words is held up, then fails once it is let go
    await app.evaluate(({ ipcMain }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const get = handlers.get('conversation-get')!
        const reads = { pending: 0, fails: false, release: () => undefined as void }
        const held = new Promise<void>(resolve => { reads.release = resolve })
        Object.assign(globalThis, { t1822Reads: reads })
        handlers.set('conversation-get', async (...args) => {
            if (args[1] !== 's-inbox') return get(...args)
            reads.pending++
            await held
            if (reads.fails) throw new Error('no words')
            const snapshot = await get(...args) as { turns: unknown[] }
            return { ...snapshot, turns: [...snapshot.turns, { role: 'assistant', parts: [{ kind: 'text', text: '두 번째 시험 답변' }] }] }
        })
    })
    type Reads = { pending: number; fails: boolean; release: () => void }
    await writeToTerminal(page, 's-inbox', '두 번째 시험 턴\r')
    await expect.poll(turnAt, { timeout: 15_000 }).toBeGreaterThan(firstAt)
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { t1822Reads: Reads }).t1822Reads.pending)).toBeGreaterThan(0)
    await expect(row).toHaveCount(1)
    await expect(words).toHaveText('')
    await expect(done).toBeDisabled()
    await app.evaluate(() => (globalThis as unknown as { t1822Reads: Reads }).t1822Reads.release())
    await expect(words).toHaveText('두 번째 시험 답변')
    await expect(done).toBeEnabled()

    // no words to be had: Done is there, and nobody else's words
    await app.evaluate(() => { (globalThis as unknown as { t1822Reads: Reads }).t1822Reads.fails = true })
    const secondAt = await turnAt()
    await writeToTerminal(page, 's-inbox', '세 번째 시험 턴\r')
    await expect.poll(turnAt, { timeout: 15_000 }).toBeGreaterThan(secondAt)
    await expect(done).toBeEnabled()
    await expect(words).toHaveText('')
    await done.click()
    await expect(row).toHaveCount(0)
})

test('T1822 an answer being written is still there after its session was ended and Undo brought it back', async () => {
    test.setTimeout(60_000)
    ctx = await launch()
    const { app, page } = ctx
    await resizeMainWindow(app, 1440, 900)
    await openWork(page)
    await work(page).locator('[data-work-scope="all"]').click()
    await ask(page, 's-ask', 'QUESTION')
    const question = work(page).locator('[data-work-question="s-ask"]')
    const input = question.locator('[data-work-answer-input]')
    await question.locator('[data-work-write]').click({ timeout: 15_000 })
    await input.fill('놓치면 안 되는 초안')
    await app.evaluate(({ dialog }) => {
        dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as unknown as typeof dialog.showMessageBox
    })
    await question.locator('[data-work-question-open]').click({ button: 'right' })
    await page.locator('[data-sidebar-menu="session"]').getByRole('button', { name: 'Delete' }).click()
    const ended = page.locator('[data-ended-session="s-ask"]')
    await expect(ended).toBeVisible()
    await expect(question).toHaveCount(0)
    await ended.getByTestId('undo-session-end').click()
    await expect(ended).toHaveCount(0)
    await expect(input).toHaveValue('놓치면 안 되는 초안', { timeout: 15_000 })
    expect(await termText(page, 's-ask')).not.toContain('CHOSE:')
})
