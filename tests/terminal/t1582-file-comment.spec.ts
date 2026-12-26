import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { splitReply } from '../../src/shared/replyTo'
import { unwrapPastes } from '../../src/main/transcript/claudeTranscript'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow, waitForBufferText, type LaunchResult } from './helpers'

/**
 * T1582 — 4ca8bede: words picked in a Markdown file's preview get «Comment» and «Copy» under them. Comment closes the
 * preview and stands over the message box with the file's name, its section and the words; what was written and quoted there
 * stays, nothing goes by itself, and the agent is told the file's path. T1582_SHOTS=<folder> and T1582_LABEL save captures;
 * T1582_BEFORE=1 only takes the first, for an older build.
 */

const AGENT = '15820000-0000-4000-8000-000000001582'
const CONVERSATION = '00000000-0000-4000-8000-000000015820'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const PROMISE = '신청을 확인한 뒤 영업일 3일 안에 돌려드립니다.'
const POLICY = `# 환불 정책 초안\n\n## 기간\n\n상품을 받은 날부터 **7일** 안에 신청할 수 있습니다. 포장을 뜯은 책은 교환만 됩니다.\n\n## 처리\n\n- ${PROMISE}\n- 카드 결제는 카드사에 따라 하루 이틀 더 걸릴 수 있습니다.\n\n## 문의\n\n주문 번호를 함께 보내 주세요.\n`
const GUIDE = `# 긴 안내\n\n${Array.from({ length: 90 }, (_, i) => `${i + 1}번째 줄입니다. 천천히 읽어도 되는 예시 문장입니다.`).join('\n\n')}\n`

let result: LaunchResult | null = null
let home = ''
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    if (home) fs.rmSync(home, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    if (!process.env.T1582_SHOTS) return
    fs.mkdirSync(process.env.T1582_SHOTS, { recursive: true })
    await page.waitForTimeout(350)
    await page.screenshot({ path: path.join(process.env.T1582_SHOTS, `${name}-${process.env.T1582_LABEL ?? 'run'}.png`) })
}

async function open(): Promise<{ page: Page; project: string; chat: Locator; sent: () => string[] }> {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1582-'))
    const project = path.join(fs.realpathSync(home), 'shop')
    const claudeDir = path.join(home, 'claude')
    fs.mkdirSync(path.join(claudeDir, 'skills', 'eli5'), { recursive: true })
    fs.writeFileSync(path.join(claudeDir, 'skills', 'eli5', 'SKILL.md'), '---\nname: eli5\ndescription: Explain simply\n---\nbody\n')
    fs.mkdirSync(path.join(project, 'docs'), { recursive: true })
    fs.writeFileSync(path.join(project, 'docs', '환불-정책.md'), POLICY)
    fs.writeFileSync(path.join(project, 'docs', '안내.md'), GUIDE)
    const transcript = path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), `${CONVERSATION}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    const talk = ['무료 배송 기준도 바뀌어야 하나?', '아니요. 무료 배송은 할인 전 금액으로 계산하므로 그대로 둡니다.', '환불 정책도 초안 써 줘', '초안을 썼습니다. `docs/환불-정책.md` 에서 기간과 처리 순서를, `docs/안내.md` 에서 안내 글을 확인해 주세요.']
    const start = Date.now() - 3_600_000
    fs.writeFileSync(transcript, talk.map((text, i) => JSON.stringify({
        type: i % 2 ? 'assistant' : 'user', uuid: `u-${i}`, parentUuid: i ? `u-${i - 1}` : null, timestamp: new Date(start + i * 7_000).toISOString(), sessionId: CONVERSATION, cwd: project,
        message: { role: i % 2 ? 'assistant' : 'user', content: i % 2 ? [{ type: 'text', text }] : text }
    })).join('\n') + '\n')
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t1582', name: '온라인 서점', path: project, sessions: [{ id: AGENT, name: '환불 정책', cliSessionId: CONVERSATION, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --continue` }] }],
        { settings: { showSessionStatus: false, showHomeWorkspace: false, portMonitorEnabled: false }, env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1200, 800)
    await waitForBufferText(page, AGENT, 'Claude Code (mock)', 30_000)
    await page.locator(`[data-session-item="${AGENT}"]`).first().click()
    await page.getByTestId('view-toggle-chat').first().click()
    const chat = page.locator(`[data-testid="chat-view"][data-session-id="${AGENT}"]:visible`)
    await expect(chat.getByTestId('chat-turn')).toHaveCount(4, { timeout: 15_000 })
    await page.waitForTimeout(700)
    const sent = (): string[] => fs.readFileSync(transcript, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { type: string; isMeta?: boolean; message?: { content?: unknown } })
        .flatMap((row) => (row.type === 'user' && !row.isMeta && typeof row.message?.content === 'string' ? [unwrapPastes(row.message.content)] : [])).slice(2)
    return { page, project, chat, sent }
}

async function pick(page: Page, host: Locator, words: string): Promise<{ x: number; y: number; width: number; height: number }> {
    const box = await host.evaluate((element, text) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const at = node.textContent!.indexOf(text)
            if (at < 0) continue
            const range = document.createRange()
            range.setStart(node, at)
            range.setEnd(node, at + text.length)
            const { x, y, width, height } = range.getBoundingClientRect()
            return { x, y, width, height }
        }
        throw new Error(`no «${text}»`)
    }, words)
    await page.mouse.move(box.x + 1, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 8 })
    await page.mouse.up()
    return box
}

const preview = (page: Page): Locator => page.getByTestId('file-preview-window')
const openFile = async (page: Page, chat: Locator, name: string): Promise<Locator> => {
    await chat.getByTestId('chat-file-link').filter({ hasText: name }).first().click()
    await expect(page.getByTestId('file-preview-document')).toBeVisible()
    await page.waitForTimeout(150)
    return page.getByTestId('file-preview-document')
}

test('T1582 words picked in a Markdown file go over the message box as a comment, or to the clipboard', async () => {
    test.setTimeout(150_000)
    const { page, project, chat, sent } = await open()
    const { app } = result!
    const box = chat.getByTestId('chat-composer')
    const menu = page.getByTestId('file-preview-selection')
    const card = chat.getByTestId('chat-comment-card')
    const answer = chat.locator('[data-testid="chat-turn"][data-turn-index="1"]')
    const words = await openFile(page, chat, '환불-정책.md')
    const at = await pick(page, words, PROMISE)
    await shot(page, 'md-picked-1200')
    if (process.env.T1582_BEFORE === '1') return
    await expect(menu).toContainText('Comment')
    await expect(menu).toContainText('Copy')
    const under = (await menu.boundingBox())!
    expect(under.y).toBeGreaterThanOrEqual(at.y + at.height - 1)
    expect(under.y).toBeLessThan(at.y + at.height + 20)
    expect(Math.abs(under.x - at.x)).toBeLessThan(6)

    const before = await app.evaluate(({ clipboard }) => clipboard.readText())
    try {
        await menu.getByTestId('file-preview-copy').click()
        await expect(menu.getByTestId('file-preview-copy')).toHaveText('Copied')
        expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(PROMISE)
    } finally {
        await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), before)
    }
    await expect(preview(page)).toBeVisible()

    // a press on nothing takes the pick, and the buttons with it
    await words.locator('h3').first().click({ position: { x: 300, y: 8 } })
    await expect(menu).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(preview(page)).toHaveCount(0)

    await box.fill('영업일 3일은 짧습니다')
    await answer.hover()
    await answer.getByTestId('chat-reply').click()
    await openFile(page, chat, '환불-정책.md')
    await pick(page, words, PROMISE)
    await menu.getByTestId('file-preview-comment').click()
    await expect(preview(page)).toHaveCount(0)
    await expect(card).toContainText('환불-정책.md · 처리')
    await expect(card).toContainText(PROMISE)
    await expect(chat.getByTestId('chat-reply-card')).toContainText('아니요. 무료 배송은')
    await expect(box).toHaveValue('영업일 3일은 짧습니다')
    await expect(box).toBeFocused()
    await page.waitForTimeout(400)
    expect(sent(), 'nothing goes by itself').toEqual([])

    // one place at a time: the next comment takes its place; each ✕ takes its own quote
    await openFile(page, chat, '환불-정책.md')
    await pick(page, words, '주문 번호를 함께')
    await menu.getByTestId('file-preview-comment').click()
    await expect(card).toHaveCount(1)
    await expect(card).toContainText('환불-정책.md · 문의')
    await openFile(page, chat, '환불-정책.md')
    await pick(page, words, PROMISE)
    await menu.getByTestId('file-preview-comment').click()
    await expect(card).toContainText(PROMISE)
    await chat.getByTestId('chat-reply-remove').click()
    await expect(chat.getByTestId('chat-reply-card')).toHaveCount(0)
    await expect(card).toHaveCount(1)
    await expect(box).toHaveValue('영업일 3일은 짧습니다')

    await page.keyboard.type('. 5일로 바꿔 주세요')
    await shot(page, 'md-comment-1200')
    await resizeMainWindow(app, 900, 800)
    await shot(page, 'md-comment-900')
    await resizeMainWindow(app, 1200, 800)
    await page.keyboard.press('Enter')
    await expect.poll(() => sent().length, { timeout: 15_000 }).toBe(1)
    expect(sent()[0]).toBe(`[Comment] On this part of "${path.join(project, 'docs', '환불-정책.md')}" (under "처리"):\n> ${PROMISE}\n\n영업일 3일은 짧습니다. 5일로 바꿔 주세요`)
    await expect(card).toHaveCount(0)
    const quote = chat.locator('[data-testid="chat-turn"]').getByTestId('chat-comment-quote')
    await expect(quote).toContainText('환불-정책.md · 처리')
    await expect(chat.locator('[data-testid="chat-turn"][data-turn-index="4"]')).not.toContainText('[Comment]')
    await quote.click()
    await expect(page.getByTestId('file-preview-document')).toContainText(PROMISE)
    expect(result!.pageErrors).toEqual([])
})

test('T1582 a skill, several lines, a long pick and the source', async () => {
    test.skip(process.env.T1582_BEFORE === '1')
    test.setTimeout(150_000)
    const { page, chat, sent } = await open()
    const { app } = result!
    const box = chat.getByTestId('chat-composer')
    const menu = page.getByTestId('file-preview-selection')
    const card = chat.getByTestId('chat-comment-card')
    const guide = await openFile(page, chat, '안내.md')

    // dragged out over the window's edge: the words in the file only, cut, and the buttons in sight
    const first = (await guide.locator('p').first().boundingBox())!
    const frame = (await preview(page).boundingBox())!
    await page.mouse.move(first.x + 1, first.y + 5)
    await page.mouse.down()
    await page.mouse.move(first.x + 200, frame.y + frame.height + 30, { steps: 10 })
    await page.waitForTimeout(500)
    await page.mouse.up()
    await expect(menu).toBeVisible()
    const dragged = await page.evaluate(() => window.getSelection()!.toString())
    expect(dragged, 'from where the drag began, down').toMatch(/^1번째 줄입니다/)
    expect(dragged).toContain('5번째 줄입니다')
    expect(dragged).not.toContain('긴 안내')
    const inside = (await menu.boundingBox())!
    expect(inside.y + inside.height).toBeLessThanOrEqual(frame.y + frame.height)
    expect(inside.y).toBeGreaterThanOrEqual(frame.y)
    await page.evaluate(() => { const all = document.querySelector('[data-testid="file-preview-document"]')!; window.getSelection()!.selectAllChildren(all) })
    await expect(menu).toBeVisible()
    await menu.getByTestId('file-preview-comment').click()
    await expect(card).toContainText('안내.md · 긴 안내')
    await box.press('/')
    await page.keyboard.type('eli5 ')
    await page.keyboard.type('쉽게')
    await page.waitForTimeout(400)
    await page.keyboard.press('Enter')
    await expect.poll(() => sent().length, { timeout: 15_000 }).toBe(1)
    expect(sent()[0]).toContain('<command-name>/eli5</command-name>')
    expect(sent()[0]).toMatch(/\[Comment\] On this part of ".*\/docs\/안내\.md"/)
    await expect(chat.locator('[data-testid="chat-turn"]').getByTestId('chat-comment-quote')).toHaveCount(1)

    await openFile(page, chat, '안내.md')
    await page.evaluate(() => { const all = document.querySelector('[data-testid="file-preview-document"]')!; window.getSelection()!.selectAllChildren(all) })
    await menu.getByTestId('file-preview-comment').click()
    await box.fill('첫째 줄\n둘째 줄')
    await page.keyboard.press('Enter')
    await expect.poll(() => sent().length, { timeout: 20_000 }).toBe(2)
    const long = splitReply(sent()[1])
    expect(long.words).toBe('첫째 줄\n둘째 줄')
    expect(long.comment!.quote.length).toBeLessThanOrEqual(1500)
    expect(long.comment!.quote).toMatch(/^긴 안내\n+1번째 줄입니다\.[\s\S]*…$/)

    await openFile(page, chat, '환불-정책.md')
    await page.getByTestId('file-preview-source').click()
    await pick(page, preview(page), '상품을 받은 날부터')
    await menu.getByTestId('file-preview-comment').click()
    await expect(card).toContainText('환불-정책.md')
    await expect(card).toContainText('상품을 받은 날부터')
    await resizeMainWindow(app, 900, 800)
    await openFile(page, chat, '환불-정책.md')
    await pick(page, page.getByTestId('file-preview-document'), PROMISE)
    await expect(menu).toBeVisible()
    await shot(page, 'md-picked-900')
    expect(result!.pageErrors).toEqual([])
})
