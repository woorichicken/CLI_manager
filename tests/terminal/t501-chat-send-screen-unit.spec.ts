import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { readFileSync, readdirSync } from 'fs'
import { gunzipSync } from 'zlib'
import { join } from 'path'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { isBusyRow, isInputBoxRule, screenShowsBusy } from '../../src/main/screenLines'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'

/**
 * T501 — fb-1217-chat W1: the Chat's «working» and «waiting for you» reading of the screen.
 * - A table's separator (`────────  ────────`, Codex 0.166 and answers) read as a named input-box rule.
 * - «esc to interrupt» (or a spinner-like row) quoted in an answer above Claude's idle input box read as a turn in
 *   progress: «Claude is working…», and a sent message waited in the queue for a turn that never ends
 *   (found-defects 149, the probe of the request session).
 * - A dialog the Chat has no card for, drawn under such a quote, read as work: the message was queued, not refused.
 * - The same over Codex's composer: its `›` row, boxed in 0.178 (recorded 2026-12-17, an isolated CODEX_HOME) or not (0.166).
 * - Claude's first-run menus (theme, login method — 2.1.351 recorded with an empty CLAUDE_CONFIG_DIR) asked
 *   nothing: a Chat send typed into the login menu and reported «Sent» (found-defects 238).
 */

const RULE = '─'.repeat(60)
const prompts = (name: string): string[] => readFileSync(join(__dirname, 'fixtures', 'prompts', name), 'utf8').replace(/\n$/, '').split('\n')
const claude345 = (name: string): string[] => readFileSync(join(__dirname, 'fixtures', 'claude-345', name), 'utf8').replace(/\n$/, '').split('\n')
const idleBox = [RULE, '❯ ', RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)']
const codex178 = (name: string): string[] => readFileSync(join(__dirname, 'fixtures', 'codex-178', name), 'utf8').replace(/\n$/, '').split('\n')
const codexBox = [RULE, '› Ask Codex to do anything', RULE, '  GPT-6.3-Astra low · /tmp/fixture/work', '  ← for agents · ? for shortcuts']

function oldScreenShowsBusy(rows: readonly string[]): boolean {
    return rows.some(isBusyRow)
}

async function mirrorShowing(rows: string[], cols = 120, height = 40): Promise<{ mirror: TerminalMirror; show: (next: string[]) => Promise<void> }> {
    const events = new EventEmitter()
    const terminals = { events, getSize: () => ({ cols, rows: height }), hasTerminal: () => true }
    const mirror = new TerminalMirror(terminals as never)
    events.emit('created', 's1', cols, height)
    const show = async (next: string[]): Promise<void> => {
        events.emit('output', 's1', `\x1b[2J\x1b[H${next.join('\r\n')}`)
        await mirror.flush('s1')
    }
    await show(rows)
    return { mirror, show }
}

test('Codex 0.178 Git trust is a question until the input box returns', async () => {
    for (const cols of [40, 60, 100]) {
        const { mirror, show } = await mirrorShowing(codex178(`git-trust-${cols}.txt`), cols)
        expect(mirror.showsAwaitingInput('s1'), String(cols)).toBe(true)
        expect(mirror.showsAwaitingInput('s1', 'status'), String(cols)).toBe(true)
        await show(codexBox)
        expect(mirror.showsAwaitingInput('s1'), String(cols)).toBe(false)
        expect(mirror.showsAwaitingInput('s1', 'status'), String(cols)).toBe(false)
    }
})

function service(mirror: TerminalMirror, typed: string[], agent = 'claude'): ConversationService {
    const deps: ConversationServiceDeps = {
        session: () => ({ cwd: '/w', cliSessionId: 'c1', cliToolName: agent }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror,
        hasTerminal: () => true,
        writeInput: () => undefined,
        type: async (_id, text) => (typed.push(text), true),
        onChange: () => undefined,
        agentProcess: async () => '4242'
    }
    return new ConversationService(deps)
}

test.describe('T501 table separators are no input box', () => {
    test('a table separator is no rule of a box; a named box and OmO\'s working box still are', () => {
        expect(isInputBoxRule('────────  ────────')).toBe(false)
        expect(isInputBoxRule('──────────────  ──────────  ─────')).toBe(false)
        expect(isInputBoxRule('──── my-session ─')).toBe(true)
        expect(isInputBoxRule('── • Running eval (7s • esc to interrupt) ───')).toBe(true)
        expect(isInputBoxRule(RULE)).toBe(true)
    })

    test('a Codex answer\'s table no longer hides a question under its separators', async () => {
        const { mirror } = await mirrorShowing([
            '• Here is the table.',
            '  name      size',
            '  ────────  ────────',
            '  a.txt     12',
            '  ────────  ────────',
            '  b.txt     30',
            '',
            '  Would you like to run the following command?',
            '  › 1. Yes, proceed',
            '    2. No, and tell Codex what to do differently',
            '  Press enter to confirm or esc to cancel'
        ])
        expect(mirror.screenStatus('s1').question).not.toBeNull()
    })
})

test.describe('T501 «esc to interrupt» quoted above Claude\'s idle box is no work', () => {
    test('the request session\'s probe: a quoted hint above an idle composer, a real spinner', () => {
        expect(screenShowsBusy(['The terminal hint says esc to interrupt.', '', ...idleBox])).toBe(false)
        expect(screenShowsBusy(['✻ Working… (8s · ↓ 527 tokens)', ...idleBox])).toBe(true)
    })

    test('quoted in an answer, in a code block, as a spinner row inside the text: idle', () => {
        expect(screenShowsBusy(['⏺ While a turn works the spinner row says (esc to interrupt).', '', ...idleBox])).toBe(false)
        expect(screenShowsBusy(['⏺ The row looks like this:', '  ✻ Working… (12s · esc to interrupt)', '  and then it ends.', '', ...idleBox])).toBe(false)
        expect(screenShowsBusy(['⏺ Done.', '  * 정리 중… (2개 남음)', '', ...idleBox])).toBe(false)
        expect(screenShowsBusy(['❯ explain esc to interrupt', '', '⏺ It stops the turn.', '', ...idleBox])).toBe(false)
    })

    test('a turn in progress still reads as one: spinner rows, its tips and todos, the footer, the mock agents', () => {
        expect(screenShowsBusy(['⏺ text', '', '✳ Galloping… (3s · ↓ 120 tokens)', ...idleBox])).toBe(true)
        expect(screenShowsBusy(['∗ Working… (esc to interrupt)', ...idleBox])).toBe(true)
        expect(screenShowsBusy(['✻ Thinking… (5s · esc to interrupt · ctrl+t to hide todos)', '  ⎿  ☒ read', '     ☐ write', '', ...idleBox])).toBe(true)
        expect(screenShowsBusy(['· Blanching… (1s · ↓ 150 tokens)', '  ⎿  Tip: Use git worktrees', '', ...idleBox])).toBe(true)
        expect(screenShowsBusy(['✽ Deciphering… ', RULE, '❯ ', RULE, '  ⏵⏵ bypass permissions on · esc to interrupt · ← 1 agent'])).toBe(true)
        expect(screenShowsBusy(['⏺ text', '── • Running eval (7s • esc to interrupt) ───', '❯ ', RULE])).toBe(true)
    })

    test('the recorded 2.1.345 screens read as before', () => {
        expect(screenShowsBusy(claude345('working.txt'))).toBe(true)
        expect(screenShowsBusy(claude345('queued-in-claude.txt'))).toBe(true)
        expect(screenShowsBusy(claude345('background-wait-new-turn.txt'))).toBe(true)
        expect(screenShowsBusy(claude345('background-wait.txt'))).toBe(false)
        expect(screenShowsBusy(claude345('interrupted.txt'))).toBe(false)
    })

    test('every frame of the real Claude recordings reads as the old rule read it', async () => {
        const recordings = [
            ...(process.env.T501_EXTRA_RECORDING ? [process.env.T501_EXTRA_RECORDING] : []),
            ...readdirSync(join(__dirname, 'fixtures', 'claude-337-markers')).map((name) => join('claude-337-markers', name)),
            join('claude-345', 'background-wait.jsonl.gz'),
            ...readdirSync(join(__dirname, 'fixtures', 'resize-recordings')).filter((name) => name.endsWith('.jsonl')).map((name) => join('resize-recordings', name))
        ]
        let frames = 0
        let busyFrames = 0
        for (const name of recordings) {
            const raw = readFileSync(name.startsWith('/') ? name : join(__dirname, 'fixtures', name))
            const lines = (name.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
            const meta = lines[0] as { cols: number; rows: number }
            const events = new EventEmitter()
            let size = { cols: meta.cols, rows: meta.rows }
            const mirror = new TerminalMirror({ events, getSize: () => size, hasTerminal: () => true } as never)
            events.emit('created', 'r', meta.cols, meta.rows)
            for (const line of lines.slice(1)) {
                if (line.event === 'resize') {
                    size = { cols: line.cols as number, rows: line.rows as number }
                    events.emit('resized', 'r', size.cols, size.rows)
                    continue
                }
                const data = typeof line.d === 'string' ? line.d : typeof line.b === 'string' ? Buffer.from(line.b, 'base64').toString('utf8') : null
                if (data === null) continue
                events.emit('output', 'r', data)
                await mirror.flush('r')
                const screen = mirror.screen('r')
                frames += 1
                if (oldScreenShowsBusy(screen)) busyFrames += 1
                expect(screenShowsBusy(screen), `${name} @${String(line.t)}\n${screen.join('\n')}`).toBe(oldScreenShowsBusy(screen))
            }
        }
        expect(frames).toBeGreaterThan(50)
        expect(busyFrames).toBeGreaterThan(5)
    })
})

test.describe('T501 «esc to interrupt» quoted above Codex\'s idle composer is no work', () => {
    test('the request session\'s Codex probe and the recorded 0.178 screens', () => {
        expect(screenShowsBusy(['• The hint says esc to interrupt.', '', '› ', '  ? for shortcuts'])).toBe(false)
        expect(screenShowsBusy(codex178('idle.txt'))).toBe(false)
        expect(screenShowsBusy(codex178('working.txt'))).toBe(true)
        expect(screenShowsBusy(codex178('working-queued.txt'))).toBe(true)
        expect(screenShowsBusy(codex178('working-second-turn.txt'))).toBe(true)
        expect(screenShowsBusy(codex178('working-background.txt'))).toBe(true)
    })

    test('quoted in a Codex answer over the boxed or the bare composer: idle', () => {
        expect(screenShowsBusy(['• While it works the row reads Working (6s • esc to interrupt) under the answer.', '', ...codexBox])).toBe(false)
        expect(screenShowsBusy(['• Done. Press esc to interrupt next time.', '  It said (esc to interrupt).', '', '› ', '  ? for shortcuts'])).toBe(false)
        expect(screenShowsBusy(['› explain esc to interrupt', '', '• It stops the turn.', '', ...codexBox])).toBe(false)
    })

    test('a Codex turn in progress still reads as one: its row, the queue under it, the mock agents', () => {
        expect(screenShowsBusy(['• Working (6s • esc to interrupt)', '', '• Queued follow-up inputs', '  ↳ next', '    ⇧← edit last queued message', '', ...codexBox])).toBe(true)
        expect(screenShowsBusy(['✻ Working… (Esc to interrupt)', '› ', '  ? for shortcuts'])).toBe(true)
        expect(screenShowsBusy(['◦ Working (0s • esc to interrupt)', '', '› draft', '  ? for shortcuts'])).toBe(true)
    })

    test('a narrow pane: Codex cuts its row with «…» after the bracket (34 columns) or inside it (30) — still work', () => {
        expect(screenShowsBusy(codex178('working-queued-44cols.txt'))).toBe(true)
        expect(screenShowsBusy(codex178('working-34cols.txt'))).toBe(true)
        expect(screenShowsBusy(codex178('working-30cols.txt'))).toBe(true)
        expect(screenShowsBusy(['• Done. It printed (7s • esc to interrupt)… and then stopped.', '', ...codexBox])).toBe(false)
    })

    test('Codex\'s question (0.166) is no work, its options are no composer', () => {
        for (const name of ['codex-0.166-question-q1.txt', 'codex-0.166-question-single.txt', 'codex-0.166-exec-approval.txt']) {
            expect(screenShowsBusy(prompts(name)), name).toBe(false)
        }
    })
})

test('T501 a live Codex request_user_input confirms progress, a quoted prompt does not', async () => {
    const question = prompts('codex-0.166-question-q1.txt')
    const { mirror, show } = await mirrorShowing(question)
    expect(mirror.screenStatus('s1')).toEqual({ busy: false, question: 'Which color?' })
    await show([...question, ...codexBox])
    expect(mirror.screenStatus('s1').question).toBeNull()
    await show(['tab to add notes | enter to submit all | esc to interrupt'])
    expect(mirror.screenStatus('s1').question).toBeNull()
})

function sessionStatusApi(mirror: TerminalMirror, hookStatus: () => { awaitingInput: boolean } | null = () => null): ControlApiService {
    return new ControlApiService({
        store: { get: () => [{ id: 'ws', sessions: [{ id: 's1', name: 'Codex' }] }] },
        terminals: { events: new EventEmitter(), hasTerminal: () => true },
        mirror,
        hookStatus
    } as unknown as ControlApiDeps)
}

test('T501 Control API ignores past approval text above a working Codex composer and keeps the input guard', async () => {
    const { mirror, show } = await mirrorShowing([])
    let hookQuestion = false
    const api = sessionStatusApi(mirror, () => hookQuestion ? { awaitingInput: true } : null)
    const denied = '• The write was denied by the sandbox.'
    const spinner = '• Working (6s • esc to interrupt)'
    const working = [spinner, '', ...codexBox]
    await show([denied, ...working])
    expect(api.getSession('s1')).toMatchObject({ state: 'busy', awaitingInput: false })

    for (const quote of ['Would you like to make the following edits?', 'Would you like to run the following command?', 'Yes, proceed', 'Press enter to confirm or esc to cancel']) {
        for (const composer of [working, [spinner, '› draft', '  ? for shortcuts']]) {
            await show([quote, denied, ...composer])
            expect(mirror.screenStatus('s1')).toEqual({ busy: true, question: null })
            expect(mirror.showsAwaitingInput('s1')).toBe(true)
            const expected = { state: 'busy', awaitingInput: false }
            expect(api.listSessions({ scope: 'all' })[0], quote).toMatchObject(expected)
            expect((await api.peekSessions(['s1']))[0], quote).toMatchObject(expected)
        }
    }
    hookQuestion = true
    expect(api.getSession('s1')).toMatchObject({ state: 'busy', awaitingInput: true })
})

test('T501 approval text above recorded Codex work with a queue or wrapped footer is history', async () => {
    const { mirror, show } = await mirrorShowing([])
    const api = sessionStatusApi(mirror)
    for (const name of ['working.txt', 'working-queued.txt', 'working-queued-44cols.txt', 'working-background.txt']) {
        const rows = codex178(name)
        const spinner = rows.findIndex(row => row.includes('Working ('))
        expect(spinner, name).toBeGreaterThan(0)
        rows.splice(spinner, 0, '  Yes, proceed')
        await show(rows)
        expect(mirror.showsAwaitingInput('s1'), name).toBe(true)
        expect(api.getSession('s1'), name).toMatchObject({ state: 'busy', awaitingInput: false })
    }
})

test('T501 fresh Codex approvals, trust and question cards still wait even when the API reports busy', async () => {
    const { mirror, show } = await mirrorShowing([])
    const api = sessionStatusApi(mirror)
    for (const name of ['exec-approval', 'patch-approval', 'trust', 'question-q1', 'question-q2', 'question-single']) {
        await show(prompts(`codex-0.166-${name}.txt`))
        expect(api.getSession('s1'), name).toMatchObject({ state: 'busy', awaitingInput: true })
        expect(mirror.showsAwaitingInput('s1'), name).toBe(true)
    }
    const spinner = '• Working (6s • esc to interrupt)'
    for (const rows of [
        [spinner, '› 1. Yes, proceed', '  2. No', '  Press enter to confirm or esc to cancel'],
        ['Would you like to make the following edits?', spinner, RULE, '› 1. Allow', '  2. Deny', RULE],
        [spinner, '  Would you like to run the following command?', ...codexBox],
        [spinner, ...codexBox, '  Would you like to run the following command?'],
        ['Would you like to run the following command?', spinner],
        ['Would you like to run the following command?', ...codexBox]
    ]) {
        await show(rows)
        expect(api.getSession('s1')).toMatchObject({ state: 'busy', awaitingInput: true })
    }
})

test('T501 Control API detects live Codex questions without hooks, including the next page', async () => {
    const { mirror, show } = await mirrorShowing([])
    for (const name of ['q1', 'q2', 'single']) {
        const card = prompts(`codex-0.166-question-${name}.txt`)
        await show(card)
        expect(mirror.showsAwaitingInput('s1'), name).toBe(true)
        await show([...card, ...codexBox])
        expect(mirror.showsAwaitingInput('s1'), name).toBe(false)
    }
    await show(prompts('codex-0.166-question-answered.txt'))
    expect(mirror.showsAwaitingInput('s1')).toBe(false)
    await show(['tab to add notes | enter to submit all | esc to interrupt'])
    expect(mirror.showsAwaitingInput('s1')).toBe(false)
})

test.describe('T501 a question on screen is no work, whatever its words above say', () => {
    test('Claude\'s first-run menus ask (theme, login method — 2.1.351)', async () => {
        for (const name of ['claude-2.1.351-login-method.txt', 'claude-2.1.351-theme-picker.txt']) {
            const { mirror } = await mirrorShowing(prompts(name))
            expect(mirror.asksQuestion('s1'), name).toBe(true)
        }
    })

    test('a Chat send to the login menu is refused, not typed and «Sent»', async () => {
        const { mirror } = await mirrorShowing(prompts('claude-2.1.351-login-method.txt'))
        const typed: string[] = []
        const chat = service(mirror, typed)
        const sent = await chat.send('s1', 'a comment from a document')
        expect(sent).toMatchObject({ status: 'rejected', reason: 'awaiting_input' })
        expect(typed).toEqual([])
    })

    test('a dialog under a quoted spinner row: refused as a question, not queued behind «working»', async () => {
        const quote = ['⏺ The status row reads like this:', '✻ Working… (3m 2s · esc to interrupt)', '']
        const { mirror } = await mirrorShowing([...quote, ...prompts('claude-2.1.351-login-method.txt')])
        expect(mirror.screenStatus('s1')).toMatchObject({ busy: false })
        expect(mirror.asksQuestion('s1')).toBe(true)
        const typed: string[] = []
        const chat = service(mirror, typed)
        chat.subscribe('s1')
        expect((await chat.getConversation('s1')).working).toBe(false)
        expect(await chat.send('s1', 'hello')).toMatchObject({ status: 'rejected', reason: 'awaiting_input' })
        expect(typed).toEqual([])
    })

    test('a message queued during a real turn goes once the box is idle, a quoted hint above it or not', async () => {
        const realNow = Date.now
        let clock = 1_000_000
        Date.now = () => clock
        try {
            const { mirror, show } = await mirrorShowing(['⏺ Reading files', '', '✻ Working… (8s · ↓ 527 tokens)', ...idleBox])
            const typed: string[] = []
            const chat = service(mirror, typed)
            chat.subscribe('s1')
            expect(await chat.send('s1', 'next step')).toEqual({ status: 'queued' })
            await show(['⏺ When it works the row says (esc to interrupt) — and now it is done.', '', ...idleBox])
            clock += 5_000
            const poll = (): Promise<void> => (chat as unknown as { pollRound(): Promise<void> }).pollRound()
            await poll()
            expect(typed).toEqual(['next step'])
        } finally {
            Date.now = realNow
        }
    })

    test('the same for Codex: queued while its row worked, gone once its composer is idle under a quote', async () => {
        const realNow = Date.now
        let clock = 1_000_000
        Date.now = () => clock
        try {
            const emptyBox = [RULE, '› ', RULE, '  GPT-6.3-Astra low · /tmp/fixture/work']
            const { mirror, show } = await mirrorShowing(['• I’ll run sleep 8 now.', '', '• Working (6s • esc to interrupt)', '', ...emptyBox])
            const typed: string[] = []
            const chat = service(mirror, typed, 'codex')
            chat.subscribe('s1')
            expect(await chat.send('s1', 'next step')).toEqual({ status: 'queued' })
            await show(['• DONE — the row said Working (6s • esc to interrupt) meanwhile.', '', ...emptyBox])
            clock += 5_000
            await (chat as unknown as { pollRound(): Promise<void> }).pollRound()
            expect(typed).toEqual(['next step'])
        } finally {
            Date.now = realNow
        }
    })
})

test.describe('T501 a queue held by the terminal\'s draft says why (queueHeld)', () => {
    test('queued during a turn, then text left in the input line: held with input_busy, the draft untouched; gone once it can go', async () => {
        const realNow = Date.now
        let clock = 1_000_000
        Date.now = () => clock
        try {
            const { mirror, show } = await mirrorShowing(['⏺ Reading files', '', '✻ Working… (8s · ↓ 527 tokens)', ...idleBox])
            const typed: string[] = []
            const chat = service(mirror, typed)
            chat.subscribe('s1')
            expect(await chat.send('s1', 'queued message')).toEqual({ status: 'queued' })
            expect((await chat.getConversation('s1')).queueHeld).toBeUndefined()
            await show(['⏺ Done.', '', RULE, '❯ half written by hand', RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)'])
            clock += 5_000
            const poll = (): Promise<void> => (chat as unknown as { pollRound(): Promise<void> }).pollRound()
            await poll()
            expect(typed).toEqual([])
            const held = await chat.getConversation('s1')
            expect(held.queueHeld).toMatchObject({ reason: 'input_busy' })
            expect(held.queued.map((item) => item.text)).toEqual(['queued message'])
            expect(mirror.inputBox('s1')?.typed).toBe('half written by hand')
            await show(['⏺ Done.', '', ...idleBox])
            clock += 5_000
            await poll()
            expect(typed).toEqual(['queued message'])
            expect((await chat.getConversation('s1')).queueHeld).toBeUndefined()
        } finally {
            Date.now = realNow
        }
    })
})
