import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, setMainWindowSeen, termText, writeToTerminal } from './helpers'
import { readYourTurn } from './fixtures/your-turn'

/**
 * T1991 — Work on a 390×844 touch phone, from the app that serves it: the tab's name, Tree, Teams and List, a turn that ended
 * unseen answered or checked off there and gone from the Mac's Work too, a question answered in place, finding by name, a
 * phone that only watches. `T1991_SHOTS=<dir>` + `T1991_LABEL` save the screens; `T1991_BEFORE=1` opens the tab and saves
 * what an older build shows there.
 */

const CHAT = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const OWNER = 'owner-t1991@example.com'
const SHOTS = process.env.T1991_SHOTS
const LABEL = process.env.T1991_LABEL ?? 'after'
const BEFORE = process.env.T1991_BEFORE === '1'
const SIZE = { width: 390, height: 844 }
const FINGER = 44

interface Seed { id: string; name: string; says: string; question?: string; working?: true; extra?: Record<string, unknown> }
const LEAD = { role: 'lead' }
const WORK = { role: 'work' }
const WORKSPACES: Array<{ id: string; dir: string; agents: Seed[] }> = [
    { id: 'w-bot', dir: 'bots/guide', agents: [{ id: 's-guide', name: 'guide', says: '두 팀이 돌고 있습니다.', extra: { bot: 'guide' } }] },
    { id: 'w-pay', dir: 'payments-api', agents: [
        { id: 's-lead', name: '환불 개편 팀장', says: '세 갈래로 나눴습니다. 문구는 어느 쪽이 좋을까요?', extra: LEAD },
        { id: 's-ask', name: '운영 DB 이전', says: '옮길 준비가 끝났습니다.', question: '어느 서버부터 옮길까요?|스테이징 먼저|시험 서버에서 먼저 확인합니다|운영 바로|점검 시간 없이 바로 옮깁니다', extra: WORK },
        { id: 's-work', name: '환불 반올림 고치기', says: '고쳤습니다.', working: true, extra: WORK },
        { id: 's-done', name: '검색 색인 다시 만들기', says: '문서 120만 개를 다시 만들었습니다. 옛 색인은 지울까요?', extra: WORK }
    ] },
    { id: 'w-docs', dir: 'docs', agents: [
        { id: 's-dev', name: '요금제 문구 고치기', says: '두 안을 썼습니다.', question: '요금제 이름을 어느 쪽으로 할까요?|Pro|지금 쓰는 이름입니다|Team|여럿이 쓰는 것이 드러납니다' },
        { id: 's-notes', name: '회의록 정리', says: '정리했습니다.', extra: { isPinned: true, tags: ['docs'] } }
    ] }
]
const OPENED = [['s-guide', 's-lead'], ['s-lead', 's-ask'], ['s-lead', 's-work'], ['s-lead', 's-done']]

let ctx: LaunchResult | null = null
let home = ''
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (home) fs.rmSync(home, { recursive: true, force: true })
})

async function launch(): Promise<{ app: ElectronApplication; page: Page; base: string }> {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1991-')))
    const folder = (name: string): string => { const at = path.join(home, name); fs.mkdirSync(at, { recursive: true }); return at }
    for (const bot of ['guide', 'archive']) fs.writeFileSync(path.join(folder(`bots/${bot}`), 'SOUL.md'), `# ${bot}\n`)
    const tailscale = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(tailscale, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    const claudeDir = path.join(home, 'claude')
    let conversation = 0
    const agent = (dir: string, seed: Seed) => {
        const cliSessionId = `00000000-0000-4000-8000-0000000199${String(++conversation).padStart(2, '0')}`
        const project = path.join(claudeDir, 'projects', folder(dir).replace(/[^A-Za-z0-9]/g, '-'))
        fs.mkdirSync(project, { recursive: true })
        const file = path.join(project, `${cliSessionId}.jsonl`)
        const line = (uuid: string, role: string, text: string, parentUuid: string | null): string =>
            JSON.stringify({ type: role, uuid, parentUuid, timestamp: '2026-12-27T01:00:00.000Z', message: { role, content: [{ type: 'text', text }] } })
        fs.writeFileSync(file, `${line('u1', 'user', '시작해 줘', null)}\n${line('a1', 'assistant', seed.says, 'u1')}\n`)
        const flags = `--continue --work-ms ${seed.working ? 600_000 : 1200} --says '${seed.says}'${seed.question ? ` --question '${seed.question}'` : ''}`
        return { id: seed.id, name: seed.name, cliSessionId, cliToolName: 'claude', cliCommand: `node ${CHAT} --transcript ${file} ${flags}`, ...seed.extra }
    }
    ctx = await launchAppWithWorkspaces(WORKSPACES.map(({ id, dir, agents }) => ({ id, name: path.basename(dir), path: folder(dir), sessions: agents.map((seed) => agent(dir, seed)) })) as never, {
        env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: tailscale },
        settings: { showHomeWorkspace: false, showSessionStatus: true, showBots: true, botsFolder: path.join(home, 'bots'), phone: { enabled: true, port: 0 } },
        config: { sessionRelations: OPENED.map(([from, to], i) => ({ from, to, kind: 'opened', at: i + 1 })) }
    } as never)
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    // the person is at none of these sessions: their turns end unseen
    await setMainWindowSeen(ctx, false)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const agents = WORKSPACES.flatMap((workspace) => workspace.agents)
    await Promise.all(agents.map(({ id }) => expect.poll(() => termText(page, id), { timeout: 30_000 }).toContain('Claude Code (mock)')))
    await Promise.all(agents.filter(({ id }) => id !== 's-guide' && id !== 's-notes').map(({ id, question }) => writeToTerminal(page, id, question ? 'QUESTION\r' : '이어서 해 줘\r')))
    return { app, page, base: `http://127.0.0.1:${(await page.evaluate(() => window.api.getPhoneState())).port}` }
}

async function openPhone(app: ElectronApplication, url: string, partition: string, owner = OWNER): Promise<{ phone: Page; tap: (testId: string, within?: string) => Promise<void> }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        if (o.owner) {
            session.fromPartition(o.partition).webRequest.onBeforeSendHeaders((details, callback) =>
                callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } }))
        }
        const win = new BrowserWindow({ ...o.size, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition, owner, size: SIZE })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp: CDPSession = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { ...SIZE, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    const tap = async (testId: string, within = ''): Promise<void> => {
        const target = phone.locator(`${within} [data-testid="${testId}"]`).first()
        await target.scrollIntoViewIfNeeded()
        // what acts takes a press once its row has stood still (usePressGuard)
        if (await target.getAttribute('data-acts') !== null) await phone.waitForTimeout(550)
        const box = (await target.boundingBox())!
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] })
        await phone.waitForTimeout(50)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    return { phone, tap }
}

async function shot(phone: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const theme of ['light', 'dark']) {
        await phone.evaluate((t) => { document.documentElement.dataset.phoneTheme = t; document.documentElement.classList.toggle('dark', t === 'dark') }, theme)
        await phone.waitForTimeout(350)
        await phone.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}-${theme}.png`) })
    }
    await phone.evaluate(() => { document.documentElement.dataset.phoneTheme = 'light'; document.documentElement.classList.remove('dark') })
}

const row = (kind: string, id: string): string => `[data-testid="phone-work-${kind}"][data-session-id="${id}"]`
const ids = (phone: Page, kind: string): Promise<Array<string | null>> => phone.locator(`[data-testid="phone-work-${kind}"]`).evaluateAll((all) => all.map((el) => el.getAttribute('data-session-id')))

/** What is drawn past the screen's sides, and the buttons too small for a finger. */
const misfits = (phone: Page): Promise<string[]> => phone.getByTestId('phone-board-panel').evaluate((panel, finger) => {
    const named = (el: Element): string => el.getAttribute('data-testid') ?? el.className.toString()
    const wide = Array.from(panel.querySelectorAll('*')).filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.right > innerWidth + 0.5 }).map((el) => `wide ${named(el)}`)
    const small = Array.from(panel.querySelectorAll('button, a, input, textarea')).filter((el) => { const r = el.getBoundingClientRect(); return r.height < finger - 0.5 || r.width < finger - 0.5 }).map((el) => `small ${named(el)}`)
    return [...wide, ...small]
}, FINGER)

test('T1991 Work on the phone: what waits first, answered there and gone on the Mac; Tree, Teams, List, find', async () => {
    test.setTimeout(150_000)
    const { app, page, base } = await launch()
    const { phone, tap } = await openPhone(app, `${base}/`, 't1991-phone')
    await expect(phone.getByTestId('phone-board-entry')).toBeVisible({ timeout: 15_000 })
    if (BEFORE) {
        await expect.poll(() => phone.evaluate(async () => (await (await fetch('/api/phone/sessions')).json()).sessions.filter((s: { state: string }) => s.state === 'waiting' || s.state === 'done').length), { timeout: 20_000 }).toBe(4)
        await tap('phone-board-entry')
        await expect(phone.getByTestId('phone-board-panel')).toBeVisible()
        await phone.waitForTimeout(3500)
        await shot(phone, 'work')
        await phone.getByTestId('phone-board-list').evaluate((el) => el.scrollTo(0, el.scrollHeight))
        await shot(phone, 'work-end')
        return
    }
    await expect(phone.getByTestId('phone-board-entry')).toHaveText('Work')
    await tap('phone-board-entry')
    const panel = phone.getByTestId('phone-board-panel')
    await expect(panel).toHaveAttribute('data-work-view', 'tree')

    // the bot's tree: its question and its turns; what waits outside it is a number on Everything
    await expect(panel).toHaveAttribute('data-work-scope', 'bots')
    await expect.poll(() => ids(phone, 'question'), { timeout: 20_000 }).toEqual(['s-ask'])
    await expect.poll(async () => (await ids(phone, 'turn')).sort(), { timeout: 20_000 }).toEqual(['s-done', 's-lead'])
    await expect(phone.getByTestId('phone-work-outside')).toHaveText('1')
    await expect(phone.locator(row('turn', 's-done')).getByTestId('phone-work-words')).toHaveText('문서 120만 개를 다시 만들었습니다. 옛 색인은 지울까요?')
    const inSight = await phone.getByTestId('phone-board-list').evaluate((list) => {
        const [bottom, rows] = [list.getBoundingClientRect().bottom, Array.from(list.querySelectorAll('[data-testid="phone-board-row"]')).map((row) => row.getBoundingClientRect())]
        return { top: Math.round(rows[0].top - list.getBoundingClientRect().top), rows: rows.filter((row) => row.bottom <= bottom + 0.5).length }
    })
    console.log('[T1991] a question and two turns over the tree', JSON.stringify(inSight))
    expect(inSight.rows, 'rows of the tree without a scroll').toBeGreaterThanOrEqual(4)
    expect(await misfits(phone)).toEqual([])
    await expect(phone.getByTestId('phone-droplet'), 'a banner over the buttons of Work').toHaveCount(0)
    await shot(phone, 'tree')
    await tap('phone-work-question-open', row('question', 's-ask'))
    await expect(phone.locator(row('question', 's-ask')).getByTestId('phone-row-answer')).toHaveCount(3)
    expect(await misfits(phone)).toEqual([])
    await shot(phone, 'question')
    await tap('phone-work-turn-open', row('turn', 's-done'))
    await expect(phone.locator('[data-testid="phone-work-question"][data-open]')).toHaveCount(0)
    expect(await misfits(phone)).toEqual([])
    await shot(phone, 'turn')
    await tap('phone-work-turn-open', row('turn', 's-done'))
    await tap('phone-work-view-teams')
    await expect(phone.locator('[data-testid="phone-work-team"][data-session-id="s-lead"]')).toBeVisible()
    expect(await misfits(phone)).toEqual([])
    await shot(phone, 'teams')
    await tap('phone-work-view-list')
    // List of the bots alone has the bots' own questions, as on the Mac
    await expect.poll(() => ids(phone, 'question')).toEqual([])
    await tap('phone-work-scope-all')
    await expect.poll(async () => (await ids(phone, 'question')).sort()).toEqual(['s-ask', 's-dev'])
    await expect(phone.locator('[data-section="pinned"]')).toContainText('회의록 정리')
    expect(await misfits(phone)).toEqual([])
    await shot(phone, 'list')

    // Done on the phone is Done on the Mac
    await tap('phone-work-done', row('turn', 's-done'))
    await expect(phone.locator(row('turn', 's-done'))).toHaveCount(0)
    expect((await readYourTurn(page))['s-done']).toMatchObject({ checked: true })

    // a reply reaches the agent once, and its turn is over on both
    await tap('phone-work-turn-open', row('turn', 's-lead'))
    await phone.locator(`${row('turn', 's-lead')} textarea`).fill('두 번째로 해 주세요')
    await shot(phone, 'reply')
    await tap('phone-work-reply-send', row('turn', 's-lead'))
    await expect(phone.getByTestId('phone-work-notice')).toHaveText('Sent to 환불 개편 팀장.', { timeout: 15_000 })
    await expect.poll(() => termText(page, 's-lead'), { timeout: 15_000 }).toContain('ANSWER[2]: 두 번째로 해 주세요')
    expect((await termText(page, 's-lead')).split('ANSWER[2]').length).toBe(2)

    // answered in place, by an option and in the person's own words
    await tap('phone-work-question-open', row('question', 's-ask'))
    await expect(phone.locator(row('question', 's-ask')).getByTestId('phone-row-answer')).toHaveCount(3)
    expect(await termText(page, 's-ask')).not.toContain('CHOSE')
    await tap('phone-row-answer', row('question', 's-ask'))
    await expect.poll(() => termText(page, 's-ask'), { timeout: 15_000 }).toContain('CHOSE: 스테이징 먼저')
    await tap('phone-work-question-open', row('question', 's-dev'))
    await phone.locator(`${row('question', 's-dev')} textarea`).fill('Studio')
    await tap('phone-work-own-send', row('question', 's-dev'))
    await expect.poll(() => termText(page, 's-dev'), { timeout: 15_000 }).toContain('CHOSE: custom Studio')
    await expect.poll(() => ids(phone, 'question'), { timeout: 15_000 }).toEqual([])

    // the lead said more after the reply: that turn is the person's again, on the Mac's Work as well
    await expect(phone.locator(row('turn', 's-lead'))).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    await expect(page.locator('[data-work-turn="s-lead"]').first()).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('[data-work-turn="s-done"]')).toHaveCount(0)
    await tap('phone-work-done', row('turn', 's-lead'))
    await expect(page.locator('[data-work-turn="s-lead"]')).toHaveCount(0)

    await tap('phone-work-find')
    await phone.getByTestId('phone-work-find-input').fill('#docs')
    await expect(phone.getByTestId('phone-board-row')).toHaveCount(1)
    await expect(phone.getByTestId('phone-board-row')).toContainText('회의록 정리')
    expect(await misfits(phone)).toEqual([])
    await shot(phone, 'find')

    // a row opens its session, Back is Work again with the view it had
    await tap('phone-board-row')
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-session-id', 's-notes', { timeout: 10_000 })
    await phone.goBack()
    await expect(panel).toHaveAttribute('data-work-view', 'list')
    await expect(panel).toHaveAttribute('data-work-scope', 'all')

    // a tablet: the list stays beside Work, nothing past the side
    await (await phone.context().newCDPSession(phone)).send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 2, mobile: false })
    await expect(phone.getByTestId('phone-sidebar')).toBeVisible()
    await expect.poll(() => misfits(phone)).toEqual([])
    await shot(phone, 'wide')
})

test('T1991 a phone that only watches reads Work and has nothing to press but the sessions', async () => {
    test.skip(BEFORE)
    test.setTimeout(120_000)
    const { app, page, base } = await launch()
    await page.locator('[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-phone').click()
    await page.getByTestId('phone-pair-watch').click()
    const code = (await page.getByTestId('phone-pair-code-mac').textContent())!.replace(/\D/g, '')
    const { phone, tap } = await openPhone(app, `${base}/`, 't1991-watch', '')
    await phone.getByTestId('phone-pair-code').fill(code)
    await phone.getByTestId('phone-pair-submit').click()
    await expect(phone.getByTestId('phone-board-entry')).toBeVisible({ timeout: 15_000 })
    await tap('phone-board-entry')
    await expect.poll(async () => (await ids(phone, 'turn')).sort(), { timeout: 25_000 }).toEqual(['s-done', 's-lead'])
    await expect.poll(() => ids(phone, 'question')).toEqual(['s-ask'])
    for (const [kind, id] of [['question', 's-ask'], ['turn', 's-done']]) {
        await tap(`phone-work-${kind}-open`, row(kind, id))
        await expect(phone.locator(row(kind, id)).getByTestId('phone-work-open')).toBeVisible()
        for (const button of ['phone-work-reply-input', 'phone-work-done', 'phone-row-answers', 'phone-work-own-input']) await expect(phone.getByTestId(button)).toHaveCount(0)
    }
    await tap('phone-work-turn-open', row('turn', 's-done'))
    const status = await phone.evaluate(async () => (await fetch('/api/phone/work/done', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ turns: [{ id: 's-done', at: 1 }] }) })).status)
    expect(status).toBe(403)
    expect((await readYourTurn(page))['s-done'].checked).toBeUndefined()
    expect(await misfits(phone)).toEqual([])
    await shot(phone, 'watch')
})
