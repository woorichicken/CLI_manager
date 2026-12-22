import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, type LaunchResult, type SeedSession } from './helpers'
import { wordsOf } from '../../src/shared/stars'
import { inputHash } from '../../src/main/ApiInputLog'
import { chat, conversation, mockAgent, resize, rows, showChat, starOf, storedStars, turnWith, writeClaude } from './fixtures/starred'

/**
 * T852 — stars where a message is not simply in its session's chat (2f128ff1 · c899d111).
 *
 *  - Codex: its messages are starred and found the same way.
 *  - A thread copied its parent's turns with their times: the parent's star is not on the copy.
 *  - Another window: a star made there shows here, and the same message starred in both is one star.
 *  - A message gone from the conversation (rewound), or hidden in Chat: the kept text, never another message.
 *  - The session went on to another conversation: its star reads Closed and asks before opening a new session.
 *  - ★ and Threads take each other's place; the search and a chosen view put the sessions back.
 */

let result: LaunchResult | null = null
let home = ''
let claudeDir = ''
let project = ''
test.beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t852-')))
    claudeDir = path.join(home, 'claude')
    project = path.join(home, 'project')
    fs.mkdirSync(project)
})
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    fs.rmSync(home, { recursive: true, force: true })
})

const A = '85200000-0000-4000-8000-00000000b001'
const B = '85200000-0000-4000-8000-00000000b002'
const claudeSession = (id: string, name: string, n: number, file: string): SeedSession =>
    ({ id, name, cliSessionId: conversation(n), cliToolName: 'claude', cliCommand: mockAgent(path.join(home, 'bin', String(n)), file) })

async function launch(sessions: SeedSession[], config: Record<string, unknown> = {}, env: Record<string, string> = {}, userDataFiles: Record<string, string> = {}): Promise<Page> {
    result = await launchAppWithWorkspaces([{ id: 'w-t852', name: 'T852 project', path: project, sessions }], {
        config, userDataFiles, settings: { showSessionStatus: false },
        env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim'), ...env }
    })
    await resize(result.app, 1200, 800)
    await chooseSidebarView(result.page, 'list')
    return result.page
}

test('T852: Codex messages are starred, listed and found', async () => {
    test.setTimeout(90_000)
    const id = '01900000-0000-7000-8000-000000000852'
    const folder = path.join(home, 'codex', 'sessions', '2026', '12', '22')
    fs.mkdirSync(folder, { recursive: true })
    const file = path.join(folder, `rollout-2026-12-22T01-00-00-${id}.jsonl`)
    const start = Date.now() - 7_200_000
    const line = (minute: number, type: string, payload: unknown): string => JSON.stringify({ timestamp: new Date(start + minute * 60_000).toISOString(), type, payload }) + '\n'
    let body = line(0, 'session_meta', { id, cwd: project, timestamp: new Date(start).toISOString() })
    for (let n = 1; n <= 30; n++) {
        const asks = n % 2 === 1
        body += line(n, 'response_item', { type: 'message', role: asks ? 'user' : 'assistant', content: [{ type: asks ? 'input_text' : 'output_text', text: asks ? `Codex question ${n}?` : `Codex answer ${n}.` }] })
        if (asks) body += line(n, 'event_msg', { type: 'user_message', message: `Codex question ${n}?` })
    }
    fs.writeFileSync(file, body)
    const page = await launch([{ id: A, name: 'Codex one', cliSessionId: id, cliToolName: 'codex', cliCommand: mockAgent(path.join(home, 'bin', 'x'), file, 'codex') }])
    await showChat(page, A)
    await starOf(page, 'Codex answer 2.').click()
    await starOf(page, 'Codex question 3?').click()
    await expect.poll(() => storedStars(result!).map((star) => [star.agent, star.conversationId, star.text])).toEqual([['codex', id, 'Codex question 3?'], ['codex', id, 'Codex answer 2.']])
    await page.getByTestId('sidebar-starred-toggle').click()
    await expect(page.getByTestId('sidebar-starred-where').nth(1)).toHaveText('Codex · Codex one · T852 project')
    await rows(page).nth(1).click()
    await expect(turnWith(page, 'Codex answer 2.')).toHaveClass(/chat-turn-found/)
})

test('T852: a thread\'s copy of a starred message is not starred, and ★ and Threads take turns', async () => {
    test.setTimeout(90_000)
    const said = ['Which cache?', 'The image cache.', 'And then?', 'Then deploy.']
    const parent = writeClaude(claudeDir, project, conversation(1), said, 600_000)
    const copy = writeClaude(claudeDir, project, conversation(2), said)
    fs.writeFileSync(copy, fs.readFileSync(parent, 'utf8').replaceAll(conversation(1), conversation(2)))
    const at = JSON.parse(fs.readFileSync(parent, 'utf8').split('\n')[3]).timestamp
    const page = await launch([claudeSession(A, 'Deploy', 1, parent), claudeSession(B, 'Deploy · copy', 2, copy)],
        { sessionRelations: [{ from: A, to: B, kind: 'opened', at: Date.now() - 1000 }] })
    await showChat(page, A)
    await starOf(page, 'The image cache.').click()
    await expect(starOf(page, 'The image cache.')).toHaveAttribute('aria-pressed', 'true')
    await showChat(page, B)
    expect(await turnWith(page, 'Then deploy.').count()).toBe(1)
    expect(JSON.parse(fs.readFileSync(copy, 'utf8').split('\n')[3]).timestamp).toBe(at)
    await expect(starOf(page, 'The image cache.')).toHaveAttribute('aria-pressed', 'false')
    await starOf(page, 'The image cache.').click()
    await expect.poll(() => storedStars(result!).map((star) => star.conversationId)).toEqual([conversation(2), conversation(1)])

    const star = page.getByTestId('sidebar-starred-toggle')
    const threads = page.getByTestId('all-sessions-threads')
    await star.click()
    await expect(rows(page)).toHaveCount(2)
    await rows(page).nth(1).click()
    await expect(chat(page)).toHaveAttribute('data-session-id', A)
    await threads.click()
    await expect(star).toHaveAttribute('aria-pressed', 'false')
    await expect(rows(page)).toHaveCount(0)
    await star.click()
    await expect(threads).toHaveAttribute('aria-pressed', 'false')
    await chooseSidebarView(page, 'list')
    await expect(page.locator(`[data-session-item="${A}"]`)).toBeVisible()
})

test('T852: a star on a turn a thread copied unfolds what came before and goes there', async () => {
    test.setTimeout(90_000)
    const said = ['Which cache?', 'The image cache.', 'And then?', 'Then deploy.']
    const parent = writeClaude(claudeDir, project, conversation(1), said, 600_000)
    const copy = writeClaude(claudeDir, project, conversation(2), said)
    const records = fs.readFileSync(parent, 'utf8').replaceAll(conversation(1), conversation(2)).split('\n')
    fs.writeFileSync(copy, records.join('\n'))
    const anchor = JSON.parse(records[1]).timestamp
    const forkedAt = Date.parse(JSON.parse(records[2]).timestamp) - 1000
    const page = await launch([claudeSession(A, 'Deploy', 1, parent), claudeSession(B, 'Deploy · thread', 2, copy)],
        { sessionRelations: [{ from: A, to: B, kind: 'opened', at: forkedAt, anchor: { turnTs: anchor } }] })
    const ref = { conversationId: conversation(2), turnIndex: 1, turnTs: anchor, role: 'assistant', words: wordsOf({ role: 'assistant', ts: anchor, parts: [{ kind: 'text', text: 'The image cache.' }] }) }
    expect(await page.evaluate(([id, at]) => (window as any).api.starMessage(id, at), [B, ref] as const)).toEqual({ ok: true })
    await page.getByTestId('sidebar-starred-toggle').click()
    await rows(page).click()
    await expect(chat(page)).toHaveAttribute('data-session-id', B)
    await expect(turnWith(page, 'The image cache.')).toHaveClass(/chat-turn-found/, { timeout: 15_000 })
    await expect(page.getByTestId('chat-thread-origin')).toHaveAttribute('data-shows-copied', 'true')
    await expect(page.getByTestId('star-window')).toHaveCount(0)
})

test('T852: two answers of the same time, the starred one before the page: goes to it, not to the other (review 1)', async () => {
    test.setTimeout(90_000)
    const said = Array.from({ length: 240 }, (_, k) => (k % 2 ? `Answer ${k}.` : `Question ${k}?`))
    said[1] = 'Done.'
    said[229] = 'Done. But this is another answer.'
    const file = writeClaude(claudeDir, project, conversation(1), said)
    const records = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    records[229].timestamp = records[1].timestamp
    fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n')
    const page = await launch([claudeSession(A, 'Long', 1, file)])
    const turns = (await page.evaluate((id) => (window as any).api.getConversation(id, 2000), A)).turns
    expect(turns[229].ts).toBe(turns[1].ts)
    const star = (turnIndex: number) => page.evaluate(([id, ref]) => (window as any).api.starMessage(id, ref), [A, { conversationId: conversation(1), turnIndex, turnTs: turns[turnIndex].ts, role: 'assistant', words: wordsOf(turns[turnIndex]) }] as const)
    expect(await star(1)).toEqual({ ok: true })
    await showChat(page, A)
    await expect(starOf(page, 'Done. But this is another answer.')).toHaveAttribute('aria-pressed', 'false')
    await page.getByTestId('sidebar-starred-toggle').click()
    await rows(page).click()
    await expect(page.locator('.chat-turn-found')).toHaveCount(1, { timeout: 15_000 })
    await expect(page.locator('.chat-turn-found').getByTestId('chat-answer')).toHaveText('Done.')
    expect(await star(229)).toEqual({ ok: true })
    await expect(rows(page)).toHaveCount(2)
})

test('T852: the record changed under the press: the message that is there now is not starred (review 2)', async () => {
    const file = writeClaude(claudeDir, project, conversation(1), ['Ask', 'old visible answer', 'Next'])
    const page = await launch([claudeSession(A, 'Changed', 1, file)])
    const seen = (await page.evaluate((id) => (window as any).api.getConversation(id), A)).turns[1]
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('old visible answer', 'replacement not clicked'))
    const pressed = await page.evaluate(([id, ref]) => (window as any).api.starMessage(id, ref), [A, { conversationId: conversation(1), turnIndex: 1, turnTs: seen.ts, role: 'assistant', words: wordsOf(seen) }] as const)
    expect(pressed).toMatchObject({ ok: false, message: expect.stringContaining('no longer at this place') })
    expect(storedStars(result!)).toEqual([])
})

test('T852: a star from another window, a rewound message, a moved-on session', async () => {
    test.setTimeout(120_000)
    const file = writeClaude(claudeDir, project, conversation(1), ['Keep this one', 'Kept answer.', 'Going back over this', 'An answer rewound later.'], 3_600_000)
    const other = writeClaude(claudeDir, project, conversation(3), ['A new subject', 'Its answer.'], 60_000)
    const page = await launch([claudeSession(A, 'Only one', 1, file)])
    await showChat(page, A)
    const turns = await page.evaluate((id) => (window as any).api.getConversation(id), A)
    const ref = { conversationId: turns.conversationId, turnIndex: 1, turnTs: turns.turns[1].ts, role: 'assistant', words: wordsOf(turns.turns[1]) }
    const elsewhere = result!.app.waitForEvent('window')
    await page.evaluate((id) => (window as any).api.openFullscreenTerminal([id]), A)
    const second = await elsewhere
    await second.waitForFunction(() => Boolean((window as any).api))
    const [mine, theirs] = await Promise.all([page, second].map((window_) => window_.evaluate(([id, at]) => (window as any).api.starMessage(id, at), [A, ref] as const)))
    expect([mine, theirs]).toEqual([{ ok: true }, { ok: true }])
    expect(storedStars(result!)).toHaveLength(1)
    await expect.poll(() => page.evaluate(async () => (await (window as any).api.listStars()).length)).toBe(1)
    await second.close()
    if (await chat(page).count() === 0) await showChat(page, A)
    await expect(starOf(page, 'Kept answer.')).toHaveAttribute('aria-pressed', 'true')
    await starOf(page, 'An answer rewound later.').click()
    await expect.poll(() => storedStars(result!).length).toBe(2)

    const first = JSON.parse(fs.readFileSync(file, 'utf8').split('\n')[1])
    fs.appendFileSync(file, JSON.stringify({ ...first, type: 'user', uuid: 'after-rewind', parentUuid: first.uuid, timestamp: new Date().toISOString(), message: { role: 'user', content: 'Asked another way' } }) + '\n')
    await expect(turnWith(page, 'Asked another way')).toHaveCount(1, { timeout: 20_000 })
    await expect(turnWith(page, 'An answer rewound later.')).toHaveCount(0)
    await page.getByTestId('sidebar-starred-toggle').click()
    await rows(page).nth(0).click()
    const shown = page.getByTestId('star-window')
    await expect(shown).toHaveAttribute('data-why', 'missing')
    await expect(shown.getByTestId('star-window-text')).toHaveText('An answer rewound later.')
    await page.keyboard.press('Escape')

    fs.renameSync(file, `${file}.away`)
    await page.reload()
    await page.getByTestId('sidebar-starred-toggle').click()
    await rows(page).nth(1).click()
    await expect(shown).toHaveAttribute('data-why', 'no-record')
    await expect(shown.getByTestId('star-window-text')).toHaveText('Kept answer.')
    await page.keyboard.press('Escape')
    fs.renameSync(`${file}.away`, file)

    expect(await page.evaluate(([id, other_]) => (window as any).api.updateSessionCliInfo('w-t852', id, other_, 'claude'), [A, conversation(3)])).toBe(true)
    expect(fs.existsSync(other)).toBe(true)
    await page.reload()
    await page.getByTestId('sidebar-starred-toggle').click()
    await expect(page.locator('[data-closed]')).toHaveCount(2)
    await rows(page).nth(1).click()
    await expect(shown).toHaveAttribute('data-kind', 'reopen')
    await expect(shown).toContainText('This conversation is closed')
    await expect(shown).toContainText('«Only one» is on another conversation now.')
    await shown.getByRole('button', { name: 'Cancel' }).click()
    await expect(shown).toHaveCount(0)
})

test('T852: a starred message Chat hides says so instead of going to another one', async () => {
    test.setTimeout(90_000)
    const file = writeClaude(claudeDir, project, conversation(1), ['Mine', 'Yours.', 'Sent by the lead', 'Done for the lead.'], 600_000)
    const sentAt = Date.parse(JSON.parse(fs.readFileSync(file, 'utf8').split('\n')[2]).timestamp)
    const apiInputs = JSON.stringify({ version: 1, sessions: { [A]: [{ h: inputHash('Sent by the lead'), at: sentAt - 500, fromName: 'Lead', client: 'clim' }] } })
    const page = await launch([claudeSession(A, 'Worker', 1, file)], {}, {}, { 'api-inputs.json': apiInputs })
    await showChat(page, A)
    await starOf(page, 'Sent by the lead').click()
    await expect(starOf(page, 'Sent by the lead')).toHaveAttribute('aria-pressed', 'true')
    await page.getByTestId('chat-hide-agents').click()
    await expect(turnWith(page, 'Sent by the lead')).toHaveCount(0)
    await page.getByTestId('sidebar-starred-toggle').click()
    await expect(page.getByTestId('sidebar-starred-where')).toHaveText('Lead · Worker · T852 project')
    await rows(page).click()
    await expect(page.getByTestId('star-window')).toHaveAttribute('data-why', 'hidden')
    await expect(page.locator('.chat-turn-found')).toHaveCount(0)
    await expect(page.getByTestId('chat-hide-agents')).toHaveAttribute('aria-pressed', 'true')
})
