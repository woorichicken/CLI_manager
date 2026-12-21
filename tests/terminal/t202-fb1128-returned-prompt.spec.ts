import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'
import type { ConversationTurn } from '../../src/shared/conversation'
import { lastPersonTurnTs, returnedPromptTurns, settleReturnedDraft, stoppedPromptTurns } from '../../src/renderer/src/components/ChatView/chatLib'

/**
 * T202 — fb-1128 f49af50a: Stop before Claude answered. Claude Code puts the prompt back in its input box and Chat's
 * Stop takes it into the message box (682ea4de, T156) — so the prompt is no sent message any more. r2 (people 11-29:
 * «창에 돌아와야할거 같고, 아예 숨겨야할듯 기존 안쓰는 말은»): its turn is not shown at all — no bubble, no line — and
 * stays hidden after the words are sent again (read from the record: a prompt the next prompt followed with no answer
 * between). Both record shapes: with the «[Request interrupted by user]» marker (older Claude, chat-mock) and without it
 * (2.1.3xx — chat-mock --quiet-stop). A prompt over several rows comes back whole too (chat-mock --wrap-box: the box as
 * 2.1.332 draws it, Ctrl+U clearing one row — measured 11-29). A turn that was answered stays a bubble.
 *
 * T202_SHOTS=<dir> (+ T202_LABEL) saves captures before the checks.
 */

const ID = 't202-claude'
const CLAUDE_ID = '00000000-0000-4000-8000-00000000f202'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const LABEL = process.env.T202_LABEL ?? 'run'
const PROMPT = 'good, then ship that one'
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T202_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

const user = (text: string): ConversationTurn => ({ role: 'user', ts: null, parts: [{ kind: 'text', text }] })
const answer = (text: string): ConversationTurn => ({ role: 'assistant', ts: null, parts: [{ kind: 'text', text }] })
const MARKER = '[Request interrupted by user]'

test('T202 unit: which turns fold — the unanswered last prompt with the returned words, and markers after it', () => {
    const asked = [user('first'), answer('ok'), user(PROMPT)]
    expect(returnedPromptTurns(asked, PROMPT)).toEqual({ prompt: 2, markers: [] })
    expect(returnedPromptTurns([...asked, user(MARKER)], PROMPT)).toEqual({ prompt: 2, markers: [3] })
    // spacing and line breaks are not the words
    expect(returnedPromptTurns(asked, `  good,  then\nship that one `)).toEqual({ prompt: 2, markers: [] })
    // nothing returned, other words, or an answer after it: nothing folds
    expect(returnedPromptTurns(asked, null)).toBeNull()
    expect(returnedPromptTurns(asked, 'something else')).toBeNull()
    expect(returnedPromptTurns([...asked, answer('done')], PROMPT)).toBeNull()
    // a stop after part of an answer (marker after the answer) is no returned prompt
    expect(returnedPromptTurns([...asked, answer('half'), user(MARKER)], PROMPT)).toBeNull()
    // only the conversation's last prompt: an older one with the same words stays
    expect(returnedPromptTurns([user(PROMPT), answer('ok'), user('later')], PROMPT)).toBeNull()
    // bound to the stopped turn's time: the same words sent again later are a new turn, not folded
    const stopped = { ...user(PROMPT), ts: '2026-11-28T01:00:00.000Z' }
    const again = { ...user(PROMPT), ts: '2026-11-28T01:05:00.000Z' }
    expect(returnedPromptTurns([answer('ok'), stopped], PROMPT, stopped.ts)).toEqual({ prompt: 1, markers: [] })
    expect(returnedPromptTurns([answer('ok'), stopped, user(MARKER), again], PROMPT, stopped.ts)).toBeNull()
})

test('T202 unit: which turns the record hides — a prompt the next prompt followed with no answer between', () => {
    // stopped, then sent again: the first is hidden, with its marker
    expect([...stoppedPromptTurns([user('first'), answer('ok'), user(PROMPT), user(MARKER), user(PROMPT), answer('done')])]).toEqual([2, 3])
    // no marker (2.1.3xx): the same
    expect([...stoppedPromptTurns([user(PROMPT), user(`${PROMPT} now`), answer('done')])]).toEqual([0])
    // an answer came — even part of one: nothing hidden
    expect([...stoppedPromptTurns([user(PROMPT), answer('half'), user(MARKER), user('next'), answer('ok')])]).toEqual([])
    // the last prompt is not the record's to hide (it may still be working): Stop's latch covers it
    expect([...stoppedPromptTurns([answer('ok'), user(PROMPT)])]).toEqual([])
    expect([...stoppedPromptTurns([answer('ok'), user(PROMPT), user(MARKER)])]).toEqual([])
    // a /command gets no model turn; a message the Control API typed is not the person's prompt
    expect([...stoppedPromptTurns([user('/config'), user('next'), answer('ok')])]).toEqual([])
    expect([...stoppedPromptTurns([{ ...user('from the lead'), via: { kind: 'api', from: 'Lead' } }, user('next'), answer('ok')])]).toEqual([])
    // what follows must be a prompt: a notice or a compaction between is not one
    expect([...stoppedPromptTurns([user(PROMPT), { role: 'user', ts: null, parts: [{ kind: 'compact', text: 'summary' }] }, user('next')])]).toEqual([])
})

test('T202 unit: a latch made before the record caught up — bound by the next person\'s turn, dropped by other words', () => {
    const before = [user('first'), answer('ok')]
    before[0] = { ...before[0], ts: '2026-11-28T01:00:00.000Z' }
    const latch = { text: PROMPT, ts: null, after: lastPersonTurnTs(before) }
    expect(latch.after).toBe('2026-11-28T01:00:00.000Z')
    // nothing new yet: the same latch
    expect(settleReturnedDraft(before, latch)).toBe(latch)
    // the stopped prompt shows up: bound to its time, and folds
    const stopped = { ...user(PROMPT), ts: '2026-11-28T01:01:00.000Z' }
    const bound = settleReturnedDraft([...before, stopped], latch)
    expect(bound).toEqual({ text: PROMPT, ts: stopped.ts })
    expect(returnedPromptTurns([...before, stopped], PROMPT, bound!.ts)).toEqual({ prompt: 2, markers: [] })
    // a person's turn with other words came first (sent from the terminal, the inbox): the latch ends
    expect(settleReturnedDraft([...before, { ...user('something else'), ts: '2026-11-28T01:02:00.000Z' }], latch)).toBeNull()
    // a bound latch is left as it is
    expect(settleReturnedDraft([...before, stopped], bound!)).toBe(bound)
})

async function launch(home: string, flags: string): Promise<{ page: Page; transcript: string }> {
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t202', name: 'T202 project', path: project, sessions: [
            { id: ID, name: 'T202 Claude', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --restore-on-esc ${flags} --work-ms 8000` }
        ] }],
        { env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, ID, 'Claude Code (mock)', 20_000)
    await page.getByText('T202 Claude', { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    return { page, transcript }
}

for (const shape of ['marker', 'quiet'] as const) {
    test(`T202 f49af50a (${shape}): the prompt Stop sent back leaves the chat — and stays out once sent again`, async () => {
        test.setTimeout(120_000)
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t202-'))
        const { page } = await launch(home, shape === 'quiet' ? '--quiet-stop' : '')
        const chat = page.locator('[data-testid="chat-view"][data-session-id]:visible')
        const composer = chat.getByTestId('chat-composer')
        const userBubbles = chat.locator('[data-testid="chat-turn"][data-role="user"]')
        await expect(composer).toBeVisible({ timeout: 15_000 })
        // The composer can appear while the saved transcript is still loading.
        await expect(userBubbles.first()).toBeVisible({ timeout: 15_000 })
        const answered = await userBubbles.count()
        expect(answered).toBeGreaterThan(0)

        await composer.fill(PROMPT)
        await composer.press('Enter')
        await waitForBufferText(page, ID, `ANSWER[1]: ${PROMPT}`, 10_000)
        await expect(userBubbles.filter({ hasText: PROMPT })).toHaveCount(1, { timeout: 10_000 })
        await chat.getByTestId('chat-stop').click({ timeout: 10_000 })
        await waitForBufferText(page, ID, 'INTERRUPTED', 10_000)
        // the words are back in the message box (T156) …
        await expect(composer).toHaveValue(PROMPT, { timeout: 6000 })
        await shot(page, `t202-${shape}-after-stop`)
        // … and the stopped prompt is not in the chat at all: no bubble, no folded line (r1 had the line), no marker
        await expect(userBubbles.filter({ hasText: PROMPT })).toHaveCount(0, { timeout: 5000 })
        await expect(chat.getByTestId('chat-returned-prompt')).toHaveCount(0)
        await expect(chat.getByTestId('chat-stopped')).toHaveCount(0)
        await expect(userBubbles).toHaveCount(answered)

        // sent again as it came back: one bubble — the new turn; the stopped one stays out (the record rule)
        await composer.press('Enter')
        await waitForBufferText(page, ID, `ANSWER[2]: ${PROMPT}`, 10_000)
        await waitForBufferText(page, ID, `Echo: ${PROMPT}`, 20_000)
        await expect(chat.getByTestId('chat-answer').filter({ hasText: `Echo: ${PROMPT}` })).toHaveCount(1, { timeout: 10_000 })
        await expect(userBubbles.filter({ hasText: PROMPT })).toHaveCount(1)
        await shot(page, `t202-${shape}-sent-again`)

        // a next message: still one — a remount-free history read keeps the stopped turn out
        await composer.fill('just list them')
        await composer.press('Enter')
        await waitForBufferText(page, ID, 'ANSWER[3]: just list them', 10_000)
        await expect(userBubbles.filter({ hasText: 'just list them' })).toHaveCount(1, { timeout: 10_000 })
        await expect(userBubbles.filter({ hasText: PROMPT })).toHaveCount(1)
        await expect(userBubbles).toHaveCount(answered + 2)
    })
}

test('T202 f49af50a r2: a prompt over several rows comes back whole, and the box is empty for the next send', async () => {
    test.setTimeout(120_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t202-wrap-'))
    const { page } = await launch(home, '--quiet-stop --wrap-box')
    const chat = page.locator('[data-testid="chat-view"][data-session-id]:visible')
    const composer = chat.getByTestId('chat-composer')
    const userBubbles = chat.locator('[data-testid="chat-turn"][data-role="user"]')
    await expect(composer).toBeVisible({ timeout: 15_000 })
    // longer than the terminal is wide, and with a line break: three rows or more in the box
    const LONG = `${'please read the release notes and tell me which of these changes a person would notice first, '.repeat(2).trim()}\nthen list them`
    await composer.fill(LONG)
    await composer.press('Enter')
    await waitForBufferText(page, ID, 'ANSWER[1]: lines=2', 10_000)
    await chat.getByTestId('chat-stop').click({ timeout: 10_000 })
    await waitForBufferText(page, ID, 'INTERRUPTED', 10_000)
    // before r2 the rows stayed in the terminal and the message box stayed empty
    await expect(composer).toHaveValue(LONG, { timeout: 6000 })
    await expect(userBubbles.filter({ hasText: 'then list them' })).toHaveCount(0)
    await shot(page, 't202-wrap-after-stop')
    // the terminal's box was emptied row by row: the next send is not refused as «text in the input line»
    await composer.press('Enter')
    await waitForBufferText(page, ID, 'ANSWER[2]: lines=2', 10_000)
})
