import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText, writeToTerminal } from './helpers'
import type { ConversationTurn } from '../../src/shared/conversation'
import { ApiInputLog, CLOCK_SKEW_MS, inputHash, isApiMessage, markApiTurns, MATCH_WINDOW_MS, MAX_PER_SESSION, turnHashCount, type ApiInputEntry } from '../../src/main/ApiInputLog'
import { createClaudeTranscriptParser } from '../../src/main/transcript/claudeTranscript'
import { apiReplyTurns } from '../../src/renderer/src/components/ChatView/chatLib'

/**
 * T203 — fb-1128 efa3932b: «Mine» leaves out what other sessions sent. The agent's record does not say who typed a
 * prompt; the app now keeps a hash of each message the Control API types (ApiInputLog) and marks the matching user
 * turn. Chat shows «From <session>» over it, and «Mine» hides it — the person's own words (typed in the terminal or
 * sent from the Chat) stay. r2 (people 11-29: «from 세션 이름 붙고, 흐리게 보이고 + 대답까지 … 설정으로»): the message and
 * the agent's answer to it are faded; Settings › Chat «Messages from other sessions» Hide leaves both out (the phone
 * gets it through /me).
 *
 * T203_SHOTS=<dir> (+ T203_LABEL) saves captures before the checks.
 */

const LEAD = 't203-lead'
const WORKER = 't203-worker'
const CLAUDE_ID = '00000000-0000-4000-8000-00000000f203'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const LABEL = process.env.T203_LABEL ?? 'run'
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

const at = (ms: number): string => new Date(ms).toISOString()
const user = (text: string, ms: number): ConversationTurn => ({ role: 'user', ts: at(ms), parts: [{ kind: 'text', text }] })
const reply = (ms: number): ConversationTurn => ({ role: 'assistant', ts: at(ms), parts: [{ kind: 'text', text: 'ok' }] })
const entry = (text: string, ms: number, extra: Partial<ApiInputEntry> = {}): ApiInputEntry => ({ h: inputHash(text), at: ms, ...extra })
const T0 = Date.parse('2026-11-28T09:00:00Z')

test.describe('T203 unit: which user turns the API typed', () => {
    test('an entry takes the first later turn with its words; the rest are the person\'s', () => {
        const turns = [user('ok', T0), reply(T0 + 1), user('ok', T0 + 60_000), reply(T0 + 60_001), user('ok', T0 + 120_000)]
        // the API sent «ok» once, at +50s: the person's «ok» before it and after it stay theirs
        const marked = markApiTurns(turns, [entry('ok', T0 + 50_000, { from: 'lead', client: 'clim' })], (id) => (id === 'lead' ? 'Event lead' : undefined))
        expect(marked.map((turn) => turn.via ?? null)).toEqual([null, null, { kind: 'api', from: 'Event lead', client: 'clim' }, null, null])
        // the turns given are not changed
        expect(turns.every((turn) => turn.via === undefined)).toBe(true)
    })
    test('a message typed while the agent works is recorded late: still matched within the window, not past it', () => {
        const late = [user('status please', T0 + 25 * 60_000)]
        expect(markApiTurns(late, [entry('status please', T0)])[0].via?.kind).toBe('api')
        const tooLate = [user('status please', T0 + MATCH_WINDOW_MS + 1)]
        expect(markApiTurns(tooLate, [entry('status please', T0)])[0].via).toBeUndefined()
    })
    test('spacing is not the words; a paste\'s lines match its one-line send; clock skew is allowed', () => {
        const turns = [user('line one\nline two', T0 - 1_500)]
        expect(markApiTurns(turns, [entry('  line one  line two ', T0)])[0].via?.kind).toBe('api')
        expect(markApiTurns([user('x', T0 - 60_000)], [entry('x', T0)])[0].via).toBeUndefined()
        // review r2 #3: same machine, 2 s — a person's identical turn 5 s before the send stays theirs
        expect(CLOCK_SKEW_MS).toBe(2_000)
        expect(markApiTurns([user('ok', T0 - 5_000)], [entry('ok', T0)])[0].via).toBeUndefined()
    })
    test('review r2 #1: turns no entry could take are not hashed; a re-read of fresh copies hashes nothing new', () => {
        const outside = [user('long ago', T0 - 60_000), user('much later', T0 + MATCH_WINDOW_MS + 60_000)]
        const before = turnHashCount()
        markApiTurns(outside, [entry('x', T0)])
        expect(turnHashCount()).toBe(before)
        // inside the window: hashed once, then a structuredClone of the same turns (the reader's snapshot) hits the cache
        const inside = [user('in the window', T0 + 1_000)]
        markApiTurns(inside, [entry('x', T0)])
        expect(turnHashCount()).toBe(before + 1)
        markApiTurns(structuredClone(inside), [entry('x', T0)])
        expect(turnHashCount()).toBe(before + 1)
    })
    test('review r2 #2: only words that left the input box are the API\'s — not left in the box, not forced into a menu', () => {
        expect(isApiMessage({ text: 'status please' }, true)).toBe(true)
        expect(isApiMessage({ text: 'status please' }, false)).toBe(false)
        expect(isApiMessage({ text: 'status please', force: true }, true)).toBe(false)
        expect(isApiMessage({ text: 'status please', submit: false }, true)).toBe(false)
        expect(isApiMessage({ text: '   ' }, true)).toBe(false)
        expect(isApiMessage({ keys: ['enter'] } as { text?: string }, true)).toBe(false)
    })
    test('two sends of the same words take two turns, a third turn is the person\'s', () => {
        const turns = [user('go on', T0 + 1000), reply(T0 + 2000), user('go on', T0 + 3000), reply(T0 + 4000), user('go on', T0 + 5000)]
        const marked = markApiTurns(turns, [entry('go on', T0), entry('go on', T0 + 2500)])
        expect(marked.map((turn) => turn.via?.kind ?? '-')).toEqual(['api', '-', 'api', '-', '-'])
    })
    test('the name of the sending session is read now; the one kept at send time when it is gone; none without a sender', () => {
        const turns = [user('a', T0 + 1), user('b', T0 + 2), user('c', T0 + 3)]
        const marked = markApiTurns(turns, [entry('a', T0, { from: 'gone', fromName: 'Old lead' }), entry('b', T0, { from: 'live', fromName: 'Before rename' }), entry('c', T0, { client: 'autocron' })], (id) => (id === 'live' ? 'Renamed lead' : undefined))
        expect(marked.map((turn) => turn.via)).toEqual([{ kind: 'api', from: 'Old lead' }, { kind: 'api', from: 'Renamed lead' }, { kind: 'api', client: 'autocron' }])
    })
    // Measured (lead, real Claude Code 2.1.332, `clim send` of 31 lines): the record wraps a paste as
    // "\n\n<pasted_content id=\"d93e\">\n<the words>\n</pasted_content id=\"d93e\">\n" — the id 4 hex, the same on both tags
    test('a long paste Claude Code recorded inside <pasted_content> still matches what the API sent', () => {
        const sent = Array.from({ length: 31 }, (_, i) => `line ${i + 1}: check the release ${i % 3 === 0 ? '— notes' : 'items'}`).join('\n')
        const wrapped = `\n\n<pasted_content id="d93e">\n${sent}\n</pasted_content id="d93e">\n`
        const mixed = `my own words first\n\n<pasted_content id="a1b2">\n${sent}\n</pasted_content id="a1b2">\n`
        for (const content of [wrapped, [{ type: 'text', text: wrapped }]]) {
            const parser = createClaudeTranscriptParser()
            parser.write(JSON.stringify({ type: 'user', uuid: 'u1', parentUuid: null, timestamp: at(T0 + 2000), message: { role: 'user', content } }) + '\n')
            const turns = parser.snapshot()
            expect(turns).toHaveLength(1)
            expect(markApiTurns(turns, [entry(sent, T0)])[0].via?.kind).toBe('api')
        }
        // a paste inside the person's own words is the person's: not matched
        const parser = createClaudeTranscriptParser()
        parser.write(JSON.stringify({ type: 'user', uuid: 'u2', parentUuid: null, timestamp: at(T0 + 2000), message: { role: 'user', content: mixed } }) + '\n')
        expect(markApiTurns(parser.snapshot(), [entry(sent, T0)])[0].via).toBeUndefined()
        // and the wrapped text as it stands in the record, unparsed, must not slip through either way
        expect(markApiTurns([user(wrapped, T0 + 2000)], [entry(sent, T0)])[0].via?.kind).toBe('api')
        expect(markApiTurns([user(mixed, T0 + 2000)], [entry(sent, T0)])[0].via).toBeUndefined()
    })
    test('the log keeps hashes only, survives a restart, caps each session, forgets closed sessions', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t203-unit-'))
        const file = path.join(dir, 'api-inputs.json')
        let now = T0
        const log = new ApiInputLog(file, () => now)
        log.note('s1', 'the secret plan words', { callerId: 'lead', callerName: 'Lead', client: 'clim' })
        log.note('s1', '   ')
        log.note('s1', 'echo', { callerId: 's1' })
        for (let i = 0; i < MAX_PER_SESSION + 5; i++) { now++; log.note('s2', `n${i}`) }
        log.flush()
        const text = fs.readFileSync(file, 'utf8')
        expect(text).not.toContain('secret plan')
        expect((fs.statSync(file).mode & 0o777).toString(8)).toBe('600')
        const again = new ApiInputLog(file)
        expect(again.entries('s1')).toEqual([{ h: inputHash('the secret plan words'), at: T0, from: 'lead', fromName: 'Lead', client: 'clim' }, { h: inputHash('echo'), at: T0 }])
        expect(again.entries('s2')).toHaveLength(MAX_PER_SESSION)
        expect(again.entries('s2')[0].h).toBe(inputHash('n5'))
        again.forget('s1')
        again.prune(['s2', 's3'])
        again.flush()
        expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).sessions)).toEqual(['s2'])
        // written beside, then swapped: no temp file left, still 0600 (review r2 #4)
        expect(fs.existsSync(`${file}.tmp`)).toBe(false)
        expect((fs.statSync(file).mode & 0o777).toString(8)).toBe('600')
        // a hand-edited entry whose name is not text is dropped on load, the good ones kept (review r2 #5)
        fs.writeFileSync(file, JSON.stringify({ version: 1, sessions: { s4: [{ h: 'a', at: 1, from: { x: 1 } }, { h: 'b', at: 2, client: 7 }, { h: 'c', at: '3' }, { h: 'd', at: 4, fromName: 'Lead' }] } }))
        expect(new ApiInputLog(file).entries('s4')).toEqual([{ h: 'd', at: 4, fromName: 'Lead' }])
        fs.rmSync(dir, { recursive: true, force: true })
    })
})

test('T203 unit r2: the answer to another session\'s message goes with it — every turn up to the next prompt', () => {
    const via = (text: string, ms: number): ConversationTurn => ({ ...user(text, ms), via: { kind: 'api', from: 'Lead' } })
    const notice: ConversationTurn = { role: 'user', ts: at(T0 + 3), parts: [{ kind: 'notice', text: 'compacted', source: 'informational' }] }
    const turns = [user('mine', T0), reply(T0 + 1), via('status please', T0 + 2), notice, reply(T0 + 4), reply(T0 + 5), user('mine again', T0 + 6), reply(T0 + 7)]
    expect([...apiReplyTurns(turns)]).toEqual([3, 4, 5])
    // two API messages in a row, then the person: both answers dim, the person's answer not
    expect([...apiReplyTurns([via('a', T0), reply(T0 + 1), via('b', T0 + 2), reply(T0 + 3), user('c', T0 + 4), reply(T0 + 5)])]).toEqual([1, 3])
    expect([...apiReplyTurns([user('a', T0), reply(T0 + 1)])]).toEqual([])
})

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T203_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

test('T203 efa3932b: a message another session sent is marked «From …», and «Mine» hides it', async () => {
    test.setTimeout(150_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t203-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t203', name: 'T203 project', path: project, sessions: [
            { id: WORKER, name: 'T203 Worker', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300` },
            { id: LEAD, name: 'T203 Event lead' }
        ] }],
        {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, WORKER, 'Claude Code (mock)', 20_000)
    const discoveryPath = path.join(home, 'clim', 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as { url: string; token: string }
    const send = async (text: string): Promise<number> => {
        const res = await fetch(`${discovery.url}/v1/sessions/${WORKER}/input`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't203', 'X-Caller-Session': LEAD },
            body: JSON.stringify({ text })
        })
        return res.status
    }

    // the person types in the terminal, the event lead sends through the API, the person sends from the Chat
    await writeToTerminal(page, WORKER, 'typed by the person\r')
    await waitForBufferText(page, WORKER, 'ANSWER[1]: typed by the person', 10_000)
    await waitForBufferText(page, WORKER, 'Echo: typed by the person', 10_000)
    expect(await send('[Event lead] status please')).toBe(200)
    await waitForBufferText(page, WORKER, 'ANSWER[2]: [Event lead] status please', 10_000)
    await waitForBufferText(page, WORKER, 'Echo: [Event lead] status please', 10_000)

    await page.getByText('T203 Worker', { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const chat = page.locator('[data-testid="chat-view"][data-session-id]:visible')
    const composer = chat.getByTestId('chat-composer')
    await expect(composer).toBeVisible({ timeout: 15_000 })
    await composer.fill('sent from the chat')
    await composer.press('Enter')
    await waitForBufferText(page, WORKER, 'ANSWER[3]: sent from the chat', 10_000)

    const bubble = (words: string) => chat.locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: words })
    await expect(bubble('sent from the chat')).toHaveCount(1, { timeout: 10_000 })
    await expect(bubble('[Event lead] status please')).toHaveCount(1)
    // off: everything shows; the API's message says who sent it, the person's say nothing
    await expect(bubble('[Event lead] status please').getByTestId('chat-api-mark')).toHaveText('From T203 Event lead')
    await expect(bubble('typed by the person').getByTestId('chat-api-mark')).toHaveCount(0)
    await expect(bubble('sent from the chat').getByTestId('chat-api-mark')).toHaveCount(0)
    // r2: faded — the message and the agent's answer to it; the person's turns and their answers are not
    const answerTo = (words: string) => chat.locator('[data-testid="chat-turn"][data-role="assistant"]').filter({ hasText: `Echo: ${words}` })
    const opacity = (locator: ReturnType<typeof bubble>) => locator.evaluate((element) => Number(getComputedStyle(element).opacity))
    await expect(bubble('[Event lead] status please')).toHaveAttribute('data-other-session', 'true')
    await expect(answerTo('[Event lead] status please')).toHaveAttribute('data-other-session', 'true')
    await page.mouse.move(2, 2)
    expect(await opacity(bubble('[Event lead] status please'))).toBeLessThan(0.7)
    expect(await opacity(answerTo('[Event lead] status please'))).toBeLessThan(0.7)
    await expect(bubble('typed by the person')).not.toHaveAttribute('data-other-session', 'true')
    await expect(answerTo('typed by the person')).not.toHaveAttribute('data-other-session', 'true')
    expect(await opacity(answerTo('typed by the person'))).toBe(1)
    await shot(page, 't203-1-all')

    // Mine: only the person's (before: the API's message stayed as one of «mine»)
    await chat.getByTestId('chat-only-mine').click()
    await expect(bubble('typed by the person')).toHaveCount(1)
    await expect(bubble('sent from the chat')).toHaveCount(1)
    await expect(bubble('[Event lead] status please')).toHaveCount(0)
    await expect(chat.locator('[data-testid="chat-turn"][data-role="assistant"]')).toHaveCount(0)
    await shot(page, 't203-2-mine')

    // a send the API refused (a question on screen, 409) leaves no entry: the person's same words later stay theirs
    await chat.getByTestId('chat-only-mine').click()
    await writeToTerminal(page, WORKER, 'ASK\r')
    await waitForBufferText(page, WORKER, 'Do you want to proceed?', 10_000)
    expect(await send('hold on please')).toBe(409)
    await writeToTerminal(page, WORKER, '\r')
    await waitForBufferText(page, WORKER, 'CHOSE:', 10_000)
    await page.waitForTimeout(800)
    await writeToTerminal(page, WORKER, 'hold on please\r')
    await waitForBufferText(page, WORKER, 'Echo: hold on please', 20_000)
    await expect(bubble('hold on please')).toHaveCount(1, { timeout: 10_000 })
    await expect(bubble('hold on please').getByTestId('chat-api-mark')).toHaveCount(0)

    // r2: Settings › Chat «Messages from other sessions» → Hide: the message and its answer leave the chat
    await page.keyboard.press('Meta+Comma')
    await page.getByTestId('settings-category-chat').click()
    const choice = page.getByTestId('chat-setting-other-sessions')
    await choice.scrollIntoViewIfNeeded()
    await expect(page.getByTestId('chat-setting-other-sessions-dim')).toHaveAttribute('aria-checked', 'true')
    await shot(page, 't203-3-setting')
    await page.getByTestId('chat-setting-other-sessions-hide').click()
    await expect(page.getByTestId('chat-setting-other-sessions-hide')).toHaveAttribute('aria-checked', 'true')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(composer).toBeVisible()
    await expect(bubble('[Event lead] status please')).toHaveCount(0, { timeout: 5000 })
    await expect(answerTo('[Event lead] status please')).toHaveCount(0)
    await expect(bubble('typed by the person')).toHaveCount(1)
    await expect(answerTo('typed by the person')).toHaveCount(1)
    await shot(page, 't203-4-hidden')
    const config = JSON.parse(fs.readFileSync(path.join(result.userDataDir, 'config.json'), 'utf8')) as { settings?: { chat?: { otherSessionMessages?: string } } }
    expect(config.settings?.chat?.otherSessionMessages).toBe('hide')

    // the app keeps no words, only hashes
    const kept = path.join(result.userDataDir, 'api-inputs.json')
    await expect.poll(() => fs.existsSync(kept), { timeout: 5000 }).toBe(true)
    expect(fs.readFileSync(kept, 'utf8')).not.toContain('status please')
})
