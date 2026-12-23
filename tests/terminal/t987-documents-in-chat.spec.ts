import { test, expect, type Frame, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T987 — HTML documents an answer names are drawn in the Chat (65d6475e, decision 0013 «In the chat»). Off by default:
 * links only, no frame. Settings › Chat turns it on. A table of four documents → three folded cards and «Show 1 more»; a relative
 * path, a `:line` and a missing file draw nothing (the missing one is its header line with why).
 * Folded: the wheel goes to the chat, a page that keeps taking the focus never gets the message box's, its `alert` and
 * `confirm` do not open. Unfolded: the page is clicked and scrolled; words typed in it keep it up and say they go with the chat.
 * A conversation of 60 answers with a document each: few pages are up at once wherever it is scrolled, its height does
 * not change as they load, a missing one shrinks to its line only off the screen, and the place is kept across sessions.
 *
 * Fails on the code before this change: there is no setting and no `chat-doc`.
 * T987_SHOTS=<folder> + T987_LABEL save <screen>-<label>.png; T987_BEFORE=1 only takes them (an older build).
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const SHOTS = process.env.T987_SHOTS ?? ''
const LABEL = process.env.T987_LABEL ?? 'after'
const BEFORE = process.env.T987_BEFORE === '1'
const DOCS_ID = '00000000-0000-4000-8000-000000009870'
const LONG_ID = '00000000-0000-4000-8000-000000009871'
const LONG_TURNS = 60

let ctx: LaunchResult | null = null
let root = ''
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (root) fs.rmSync(root, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await expect(page.getByTestId('draft-handoff-notice')).toHaveCount(0, { timeout: 15_000 })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

const report = (title: string, accent: string, rows: string[][], extra = ''): string => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${title}</title><style>
body{font:15px/1.6 -apple-system,sans-serif;margin:0;color:#1f2937;background:#fff}header{background:${accent};color:#fff;padding:18px 26px}h1{margin:0;font-size:22px}main{padding:18px 26px}
.cards{display:flex;gap:12px;margin-bottom:16px}.cards div{flex:1;border:1px solid #e5e7eb;border-radius:10px;padding:10px 14px}.cards b{display:block;font-size:22px;color:${accent}}td,th{border-bottom:1px solid #eee;padding:7px 10px;text-align:left}table{width:100%;border-collapse:collapse}
</style></head><body><header><h1 id="title">${title}</h1></header><main><div class="cards"><div><b>12</b>끝난 일</div><div><b>3</b>기다리는 일</div><div><b>1</b>정할 것</div></div>
<table>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</table>${extra}</main></body></html>`

const ROWS = Array.from({ length: 40 }, (_, i) => [`${i + 1}`, ['행사장 예약', '참가 신청 확인', '안내문 보내기', '다과 준비'][i % 4], ['끝남', '하는 중', '기다림'][i % 3]])

function writeTranscript(claudeDir: string, project: string, id: string, turns: Array<{ ask: string; answer: string }>): string {
    const file = path.join(claudeDir, 'projects', project.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    let n = 0
    const at = (): string => new Date(Date.UTC(2026, 11, 20, 1, 0, 0) + ++n * 30_000).toISOString()
    const lines = turns.flatMap(({ ask, answer }) => [
        { type: 'user', uuid: `u-${id}-${n}`, timestamp: at(), message: { role: 'user', content: ask } },
        { type: 'assistant', uuid: `a-${id}-${n}`, timestamp: at(), message: { role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: answer }] } }
    ])
    fs.writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n')
    return file
}

async function launch(settings: Record<string, unknown>): Promise<{ page: Page; docs: string }> {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't987-')))
    const project = path.join(root, 'project')
    const docs = path.join(root, 'reports')
    const claudeDir = path.join(root, 'claude')
    fs.mkdirSync(project)
    fs.mkdirSync(docs)
    fs.writeFileSync(path.join(docs, 'weekly.html'), report('이번 주 모임 준비', '#2563eb', ROWS, `<p><button id="press" onclick="this.textContent='눌림 '+(++window.n)">누르기</button> <textarea id="note" rows="2"></textarea></p>
<script>window.n=0;setInterval(function(){document.getElementById('note').focus()},200);window.asked=String(confirm('leave?'));alert('hello')</script>`))
    fs.writeFileSync(path.join(docs, 'budget.html'), report('예산 정리', '#059669', ROWS.slice(0, 8)))
    fs.writeFileSync(path.join(docs, 'survey.html'), report('설문 결과', '#d97706', ROWS.slice(0, 12)))
    fs.writeFileSync(path.join(docs, 'photos.html'), report('사진 고르기', '#db2777', ROWS.slice(0, 6)))
    for (let i = 0; i < LONG_TURNS; i++) if (i % 10 !== 5) fs.writeFileSync(path.join(docs, `day-${i}.html`), report(`${i}일째 기록`, '#4f46e5', ROWS.slice(0, 10)))
    const main = writeTranscript(claudeDir, project, DOCS_ID, [
        { ask: '화면 코드도 봐줘', answer: '`src/index.html` 과 `' + docs + '/weekly.html:12` 을 봤습니다.' },
        { ask: '정리한 문서 보여줘', answer: ['정리했습니다. 문서는 네 개입니다.', '', '| 문서 | 내용 |', '|---|---|', `| \`${docs}/weekly.html\` | 이번 주 할 일과 진행 |`, `| \`${docs}/budget.html\` | 예산 |`, `| \`${docs}/survey.html\` | 설문 |`, `| \`${docs}/photos.html\` | 사진 |`].join('\n') }
    ])
    const long = writeTranscript(claudeDir, project, LONG_ID, Array.from({ length: LONG_TURNS }, (_, i) => ({ ask: `${i}일째 어땠어?`, answer: `${i}일째 기록입니다.\n\n\`${docs}/day-${i}.html\`` })))
    const mock = (file: string): string => `node ${MOCK} --transcript ${file} --continue --mode-row none`
    ctx = await launchAppWithWorkspaces([{ id: 'w-t987', name: '모임 준비', path: project, sessions: [
        { id: 't987-docs', name: '이벤트 문서', cliSessionId: DOCS_ID, cliToolName: 'claude', cliCommand: mock(main) },
        { id: 't987-long', name: '매일 기록', cliSessionId: LONG_ID, cliToolName: 'claude', cliCommand: mock(long) }
    ] }] as never, { settings: { showHomeWorkspace: false, portMonitorEnabled: false, ...settings }, env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_HOME: path.join(root, 'climanager'), CODEX_HOME: path.join(root, 'codex'), ARTIFACT_DOCK_SOCKET: path.join(root, 'no-dock.sock') } } as never)
    await resizeMainWindow(ctx.app, 1200, 800)
    return { page: ctx.page, docs }
}

async function showChat(page: Page, id: string) {
    await page.locator(`[data-session-item="${id}"]`).first().click()
    const view = page.locator(`[data-testid="chat-view"][data-session-id="${id}"]:visible`)
    if (!(await view.isVisible().catch(() => false))) await page.getByTestId('view-toggle-chat').click()
    await expect(view.getByTestId('chat-turn').first()).toBeVisible({ timeout: 20_000 })
    return view
}

const frameOf = (page: Page, name: string): Frame | undefined => page.frames().find((frame) => frame.url().endsWith(`/${name}`))

test('T987 off by default; turned on, an answer\'s documents are drawn under it, folded, then used', async () => {
    test.setTimeout(150_000)
    const { page, docs } = await launch({})
    let view = await showChat(page, 't987-docs')
    await expect(view.locator('.chat-file-link', { hasText: 'weekly.html' }).last()).toBeVisible()
    if (BEFORE) return shot(page, 'chat')
    await page.waitForTimeout(600)
    expect(await view.getByTestId('chat-doc').count()).toBe(0)
    expect(await page.locator('iframe').count()).toBe(0)

    // Settings › Chat
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-settings', { detail: 'chat' })))
    const toggle = page.getByTestId('chat-setting-documents')
    await expect(toggle).toBeVisible()
    await toggle.scrollIntoViewIfNeeded()
    await toggle.click()
    await shot(page, 'setting')
    await page.getByRole('button', { name: 'Save', exact: true }).last().click()
    view = page.locator('[data-testid="chat-view"][data-session-id="t987-docs"]:visible')

    const cards = view.getByTestId('chat-doc')
    await expect(cards).toHaveCount(3)
    expect(await cards.evaluateAll((all) => all.map((card) => card.getAttribute('data-path')!.split('/').pop()))).toEqual(['weekly.html', 'budget.html', 'survey.html'])
    const weekly = cards.first()
    await expect(weekly).toHaveAttribute('data-up', 'true', { timeout: 15_000 })
    await expect.poll(() => frameOf(page, 'weekly.html')?.evaluate(() => document.getElementById('title')?.textContent).catch(() => null)).toBe('이번 주 모임 준비')
    await expect(weekly.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts allow-forms')
    // confirm() answered no by itself, and alert() let the script go on
    expect(await frameOf(page, 'weekly.html')!.evaluate(() => (window as unknown as { asked: string }).asked)).toBe('false')
    await weekly.scrollIntoViewIfNeeded()
    await shot(page, 'chat')

    // folded: the keys stay in the message box though the page asks for the focus five times a second
    const box = view.getByTestId('chat-composer')
    await box.click()
    await page.keyboard.type('안녕', { delay: 250 })
    await page.waitForTimeout(500)
    expect(await box.evaluate((el) => document.activeElement === el || el.contains(document.activeElement))).toBe(true)
    // …and the wheel over it scrolls the chat
    const scroller = view.getByTestId('chat-scroll')
    const at = await weekly.locator('.chat-doc-body').boundingBox()
    const before = await scroller.evaluate((el) => el.scrollTop)
    await page.mouse.move(at!.x + 100, at!.y + 60)
    await page.mouse.wheel(0, 120)
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).not.toBe(before)

    await view.getByTestId('chat-docs-more').click()
    await expect(cards).toHaveCount(4)

    // unfolded: all of it, its Fold button too, fits what the chat shows
    const survey = cards.nth(2)
    await survey.getByTestId('chat-doc-toggle').click()
    await expect(survey).toHaveAttribute('data-up', 'true')
    await expect.poll(async () => {
        const [whole, seen] = [await survey.boundingBox(), await scroller.boundingBox()]
        return whole!.y >= seen!.y - 1 && whole!.y + whole!.height <= seen!.y + seen!.height + 1 && whole!.height > 300
    }).toBe(true)
    await shot(page, 'chat-unfolded')
    await survey.getByTestId('chat-doc-toggle').click()

    // pressed and typed in
    await weekly.scrollIntoViewIfNeeded()
    await weekly.getByTestId('chat-doc-cover').click()
    await expect(weekly).toHaveAttribute('data-state', 'expanded')
    const inner = weekly.frameLocator('iframe')
    await inner.locator('#press').click()
    await expect(inner.locator('#press')).toHaveText('눌림 1')
    await inner.locator('#note').click()
    await page.keyboard.type('memo')
    await expect(weekly.getByTestId('chat-doc-unsaved')).toBeVisible()
    await weekly.getByTestId('chat-doc-toggle').click()
    await expect(weekly).toHaveAttribute('data-state', 'folded')
    // still there with the words, however far the chat is scrolled
    await scroller.evaluate((el) => { el.scrollTop = 0 })
    await expect(weekly.getByTestId('chat-doc-unsaved')).toBeAttached()
    expect(await frameOf(page, 'weekly.html')!.evaluate(() => (document.getElementById('note') as HTMLTextAreaElement).value)).toContain('memo')

    // large: the app's preview, as a press on the link
    await weekly.getByTestId('chat-doc-large').click()
    const large = page.getByTestId('chat-file-preview')
    await expect(large).toHaveAttribute('data-path', `${docs}/weekly.html`)
    await expect(large.frameLocator('iframe').locator('#title')).toBeVisible()
})

test('T987 a long conversation: few pages up at once, nothing jumps, the place is kept', async () => {
    test.setTimeout(150_000)
    const { page } = await launch({ showDocumentsInChat: true })
    const view = await showChat(page, 't987-long')
    const scroller = view.getByTestId('chat-scroll')
    const frames = view.locator('iframe')
    await expect(view.getByTestId('chat-doc')).toHaveCount(LONG_TURNS)
    await expect.poll(() => frames.count(), { timeout: 15_000 }).toBeGreaterThan(0)
    expect(await scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(4)

    // up through all of it, a screen at a time: what is being read stays where the wheel left it
    let most = 0
    let worst = 0
    for (let step = 0; step < 60; step++) {
        const reading = await scroller.evaluate((el) => {
            el.scrollTop -= 500
            const top = el.getBoundingClientRect().top
            const turn = Array.from(el.querySelectorAll<HTMLElement>('[data-turn-index]')).find((node) => node.getBoundingClientRect().top >= top + 40)
            return turn ? { index: turn.dataset.turnIndex!, y: turn.getBoundingClientRect().top, top: el.scrollTop } : null
        })
        await page.waitForTimeout(260)
        most = Math.max(most, await frames.count())
        if (!reading) break
        const now = await scroller.evaluate((el, index) => el.querySelector(`[data-turn-index="${index}"]`)!.getBoundingClientRect().top, reading.index)
        worst = Math.max(worst, Math.abs(now - reading.y))
        if (reading.top <= 0) break
    }
    console.log(`T987 pages up at once: ${most} · largest move of the line being read: ${worst.toFixed(1)}px`)
    expect(worst, 'a card shrank while the line under it was being read').toBeLessThanOrEqual(2)
    expect(most).toBeLessThanOrEqual(16)
    expect(await view.locator('[data-testid="chat-doc"][data-state="refused"]').count()).toBe(LONG_TURNS / 10)
    await expect(view.getByTestId('chat-doc-refused').first()).toHaveText('File not found')

    await scroller.evaluate((el) => { el.scrollTop = 4000 })
    await page.waitForTimeout(600)
    const left = await scroller.evaluate((el) => [el.scrollTop, el.scrollHeight])
    await showChat(page, 't987-docs')
    await showChat(page, 't987-long')
    await expect.poll(() => scroller.evaluate((el) => [el.scrollTop, el.scrollHeight])).toEqual(left)
    await page.waitForTimeout(700)
    expect(await scroller.evaluate((el) => [el.scrollTop, el.scrollHeight])).toEqual(left)
    await shot(page, 'long')
})
