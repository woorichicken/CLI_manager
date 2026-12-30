import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { skipWaits } from './fixtures/skip-waits'
import { AgentStatusResolver } from '../../src/main/AgentStatusResolver'
import { settleHookAwaiting } from '../../src/main/hookRunning'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { TerminalMirror } from '../../src/main/TerminalMirror'

skipWaits()

const FIXTURES = path.join(__dirname, 'fixtures')
const read = (file: string): string[] => readFileSync(path.join(FIXTURES, file), 'utf8').trimEnd().split('\n')
const QUOTED = readdirSync(path.join(FIXTURES, 'quoted-questions'))
const RULE = '─'.repeat(98)
const QUESTION = read('prompts/claude-2.1.319-permission-bash.txt').slice(-16)

const clearHook = () => ({ terminalId: 's', source: 'hook', status: 'ready', awaitingInput: false, at: Date.now() - 100 })

async function shows(lines: string[], after: (data: string) => string[] | null = () => null, hookStatus: (id: string, mode?: 'raw') => object | null = () => null) {
    const events = new EventEmitter()
    const size = { cols: 200, rows: Math.max(40, lines.length + 1) }
    const mirror = new TerminalMirror({ events, getSize: () => size, hasTerminal: () => true } as never, () => Date.now() - 500)
    events.emit('created', 's', size.cols, size.rows)
    const draw = (rows: string[]) => events.emit('output', 's', `\x1b[?2004h\x1b[2J\x1b[H${rows.join('\r\n')}`)
    draw(lines)
    await mirror.flush('s')
    const written: string[] = []
    const session = { id: 's', name: 's', cwd: '/', cliToolName: 'claude', initialCommand: 'claude' }
    const data: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'w', path: '/', sessions: [session] }] }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
    const type = (text: string): boolean => {
        written.push(text)
        const rows = after(text)
        if (rows) draw(rows)
        return true
    }
    const service = new ControlApiService({
        store, checklists: new ChecklistStore(store as never), remoteHosts: () => [],
        broadcast() {}, hookStatus, relations: { recordOpened() {} }, mirror,
        terminals: { events, hasTerminal: () => true, hasChildProcess: () => true, attachedPty: () => null, foregroundBotProcess: async () => '42:10', foregroundProgram: async () => '42', writeInput: (_id: string, text: string) => type(text) }
    } as unknown as ControlApiDeps)
    return { mirror, service, written, session }
}

test('T1180 the example screens are here', () => expect(QUOTED).toHaveLength(4))

for (const file of QUOTED) test(`T1180 without hooks, ignore quoted words above the input box in ${file}`, async () => {
    const lines = read(`quoted-questions/${file}`)
    const { mirror, service, written } = await shows(lines, data =>
        data === '\r' ? lines : lines.map(row => row.trim() === '❯' ? '❯ ' + data : row))
    expect(mirror.showsAwaitingInput('s')).toBe(true)
    expect(service.getSession('s').awaitingInput).toBe(false)
    await service.sendInput('s', { text: 'go on', refuseDraft: true })
    expect(written).toEqual(['go on', '\r'])
})

test('T1180 a complete Antigravity input box alone cannot dismiss a permission menu', async () => {
    const { mirror, service } = await shows([...QUESTION, ...read('agy/agy-1.5.16-idle.txt').slice(-4)])
    expect(mirror.showsAwaitingInput('s')).toBe(true)
    expect(service.getSession('s').awaitingInput).toBe(true)
})

test('T1180 every recorded question the status reads is one for the API too', async () => {
    const missed: string[] = []
    let asked = 0
    for (const folder of ['prompts', 'agy', 'opencode', 'codex-178']) for (const file of readdirSync(path.join(FIXTURES, folder)).filter((name) => /\.(txt|ansi?)$/.test(name))) {
        const { mirror, service } = await shows(read(`${folder}/${file}`))
        if (file.startsWith('claude-') && mirror.showsAwaitingInput('s')) {
            expect(service.getSession('s').awaitingInput, file).toBe(true)
        }
        if (mirror.showsAwaitingInput('s')) asked++
        else if (mirror.asksQuestion('s')) missed.push(`${folder}/${file}`)
        mirror.disposeAll()
    }
    expect(missed).toEqual([])
    expect(asked).toBeGreaterThanOrEqual(64)
})

for (const [where, lines] of [
    ['in place of the box, under an answer that quotes one', [...read('quoted-questions/claude-answer-quotes-hint.txt').slice(0, -6), RULE, ...QUESTION]],
    ['under a message of the person between two rules', [RULE, '❯ go on', RULE, ...QUESTION]],
    ['under the input box', ['● Done.', RULE, '❯ ', RULE, ...QUESTION]],
    ['over a draft', ['⏺ It said “Esc to cancel”.', RULE, '❯ tomorrow', RULE]],
    ['above a box with too much output below', ['⏺ It said “Esc to cancel”.', RULE, '❯', RULE, 'one', 'two', 'three', 'four', 'five']],
    ['under an empty box with a quote above', ['⏺ It said “Esc to cancel”.', RULE, '❯', RULE, 'Enter to confirm']],
    ['over a box whose lower rule is not drawn yet', [...QUESTION, RULE, '❯ ']]
] as Array<[string, string[]]>) {
    test(`T1180 a real question is one: ${where}`, async () => {
        const { mirror, service, written } = await shows(lines)
        expect(mirror.showsAwaitingInput('s')).toBe(true)
        expect(await service.sendInput('s', { text: 'go on' }).then(() => 'sent', (error) => error.code)).toBe('awaiting_input')
        expect(written).toEqual([])
    })
}

test('T1180 a permission question still being drawn over the empty box lets nothing in', async () => {
    const above = read('prompts/claude-2.1.319-permission-bash.txt')
    const upToQuestion = above.slice(0, above.findIndex((row) => row.includes('Do you want to proceed?')) + 1)
    const { service, written } = await shows([...upToQuestion, '', RULE, '❯ ', RULE])
    expect(service.getSession('s').awaitingInput).toBe(true)
    expect(await service.sendInput('s', { text: 'go on' }).then(() => 'sent', (error) => error.code)).toBe('awaiting_input')
    expect(written).toEqual([])
})

test('T1180 nor may a long one whose first rows left the screen', async () => {
    const above = read('prompts/claude-2.1.357-bash-60-lines.txt')
    const upToQuestion = above.slice(0, above.findIndex((row) => row.includes('Do you want to proceed?')) + 1)
    const { service, written } = await shows([...upToQuestion, '⏺ Done.', '', RULE, '❯ ', RULE])
    expect(service.getSession('s').awaitingInput).toBe(true)
    expect(await service.sendInput('s', { text: 'go on' }).then(() => 'sent', (error) => error.code)).toBe('awaiting_input')
    expect(written).toEqual([])
})

test('T1180 a long checklist answer goes in under a quoted question, though the box folds it', async () => {
    const above = read('quoted-questions/claude-answer-quotes-hint.txt').slice(0, -6)
    const empty = [...above, RULE, '❯ ', RULE]
    const answer = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ')
    const folded = [...above, `${'─'.repeat(50)} ↑ 9 more ${'─'.repeat(38)}`, '  word116 word117', '  word118 word119', RULE]
    const { service, written } = await shows(empty, (data) => (data === '\r' ? empty : data.includes('word119') ? folded : null), clearHook)
    service.createChecklist({ title: 'Trip', items: [{ text: 'Pick', assignee: 'session:s' }], client: 't1180' })
    service.updateChecklistItem('Trip', 1, { ask: { text: 'Which words?' } })
    service.answerChecklistItem('Trip', 1, answer, 't1180')
    const wake = await service.wakeAfterAnswer('Trip', 1, 't1180')
    expect(wake?.status, wake?.note ?? undefined).toBe('typed')
    expect(written.at(-1)).toBe('\r')
})

for (const [file, widths] of [
    ['prompts/claude-2.1.319-permission-bash.txt', [44, 110]],
    ['prompts/claude-2.1.351-plan-approval.txt', [44]],
    ['prompts/claude-2.1.351-ask-long-44.txt', [44, 110]],
    ['prompts/claude-2.1.319-multi-only.txt', [110]],
    ['agy/agy-1.5.16-trust.txt', [44, 110]],
    ['agy/agy-1.5.16-permission.txt', [44, 110]],
    ['agy/agy-1.5.16-question.txt', [44, 110]]
] as const) for (const cols of widths) {
    test(`T1180 pending menu above the input at ${cols} columns before and after resize in ${file}`, async () => {
        const events = new EventEmitter()
        const size = { cols, rows: 32 }
        const mirror = new TerminalMirror({ events, getSize: () => size, hasTerminal: () => true } as never)
        events.emit('created', 's', cols, size.rows)
        const rule = '─'.repeat(cols - 1)
        const menu = read(file).slice(-16)
        const box = [rule, file.startsWith('agy/') ? '> ' : '❯ ', rule]
        const draw = (lines: string[]) => events.emit('output', 's', '\x1b[2J\x1b[H' + lines.join('\r\n'))
        draw(menu)
        await mirror.flush('s')
        for (const rows of [18, 32]) {
            size.rows = rows
            events.emit('resized', 's', cols, rows)
            await mirror.flush('s')
        }
        draw([...menu, ...box])
        for (const rows of [32, 18]) {
            if (rows !== size.rows) {
                size.rows = rows
                events.emit('resized', 's', cols, rows)
            }
            expect(await mirror.flush('s')).toBe(true)
            expect.soft(mirror.showsAwaitingInput('s'), String(rows)).toBe(true)
            expect.soft(mirror.showsAwaitingInput('s', 'status'), String(rows)).toBe(true)
        }
        mirror.disposeAll()
    })
}

test('T1180 an open menu above an empty box remains pending', async () => {
    const { service, written } = await shows([...QUESTION, RULE, '❯ ', RULE], undefined, clearHook)
    await expect(service.sendInput('s', { text: 'go on' })).rejects.toMatchObject({ code: 'awaiting_input' })
    expect(written).toEqual([])
})

for (const awaitingInput of [false, true]) test(`T1180 separated fragments above Enter do not hide a new question with hook waiting ${awaitingInput}`, async () => {
    const text = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ')
    const folded = [...QUESTION, `${'─'.repeat(46)} ↑ 9 more ${'─'.repeat(34)}`, '  word100 word101 word102', '  word118 word119', RULE]
    let asking = false
    const { service, written } = await shows([RULE, '❯ ', RULE], data => {
        if (data !== text) return null
        asking = true
        return folded
    }, () => ({ ...clearHook(), awaitingInput: asking && awaitingInput }))
    await expect(service.sendInput('s', { text, submit: false, keys: ['enter'] })).rejects.toMatchObject({ code: 'awaiting_input' })
    expect(written).toEqual([text])
})

test('T1180 an unused input box under a permission menu does not allow closing a hidden session', async () => {
    const lines = [...QUESTION.map(row => ' ' + row), RULE, '❯ ', RULE]
    const { service, mirror, session } = await shows(lines)
    Object.assign(session, { hidden: true })
    expect(mirror.showsUnusedInputBox('s')).toBe(true)
    expect(await service.closeIfUntouched('s')).toBe(false)
})

const quoted = read('quoted-questions/claude-answer-quotes-hint.txt')
const echo = (lines: string[], placeholder?: string) => (data: string) =>
    data === '\r' ? lines : lines.map(row => row.trim() === '❯' ? '❯ ' + (placeholder ?? data) : row)

const box = [RULE, '❯ ', RULE, '  ? for shortcuts']
const menuQuote = ['⏺ The screen said:', '', '    Do you want to proceed?', '    ❯ 1. Yes', '      2. No', '', '  I left it alone.', '', '✻ Worked for 3s', '', ...box]
const hint = ['❯ 1. fix the login 2. add a test', '', '⏺ Done. The footer reads "Esc to cancel" now.', '', '✻ Worked for 3s', '', ...box]
const explanation = '⏺ It asks "Do you want to proceed?" before a command runs.'

const numbered = ['❯ 1. explain the dialog', '', explanation, '', ...box]

for (const [name, lines] of [['quoted menu', menuQuote], ['numbered prompt and quoted question', numbered]] as const) {
    test('T1180 Chat submits under a ' + name, async () => {
        const { service, written } = await shows(lines, echo(lines))
        expect(await service.typeForChat('s', 'go on')).toBe(true)
        expect(written).toEqual(['go on', '\r'])
    })

    test('T1180 forced input confirms submission under a ' + name, async () => {
        const { service, written } = await shows(lines, echo(lines))
        expect((await service.sendInput('s', { text: 'go on', force: true })).submitted).not.toBe(false)
        expect(written).toEqual(['go on', '\r'])
    })
}

test('T1180 a text that ends in a rule is refused before it is typed under a quoted question', async () => {
    const text = 'one\n' + '─'.repeat(20)
    const after = (data: string) => data === '\r' ? numbered : [...numbered.slice(0, -box.length), RULE, '❯ one', '  ' + '─'.repeat(20), ...box.slice(2)]
    const { service, written } = await shows(numbered, after)
    const answer = await service.sendInput('s', { text }).then(() => 'sent', (error) => [error.code, error.details?.written])
    expect(answer).toEqual(['awaiting_input', false])
    expect(written).toEqual([])
})

const chat = Array.from({ length: 24 }, (_, i) => `  line ${i}`)
/** The box grows by a row for a second line, and a row leaves the top of a full screen; the sent text moves up the same way. */
const fullScreen = (quote: string[]) => {
    const lines = [...chat, ...quote]
    const above = lines.slice(1, -box.length)
    return { lines, after: (data: string) => data === '\r' ? [...above.slice(1), '❯ one', '  two', ...box] : [...above, RULE, '❯ one', '  two', ...box.slice(2)] }
}
for (const [name, quote] of [['quoted menu', menuQuote], ['numbered prompt and quoted question', numbered]] as const) {
    test('T1180 Chat submits two lines that scroll a full screen under a ' + name, async () => {
        const { lines, after } = fullScreen(quote)
        const { service, written } = await shows(lines, after)
        expect(await service.typeForChat('s', 'one\ntwo')).toBe(true)
        expect(written.at(-1)).toBe('\r')
    })

    test('T1180 forced input that scrolls a full screen is confirmed under a ' + name, async () => {
        const { lines, after } = fullScreen(quote)
        const { service, written } = await shows(lines, after)
        expect((await service.sendInput('s', { text: 'one\ntwo', force: true })).submitted).not.toBe(false)
        expect(written.at(-1)).toBe('\r')
    })
}

test('T1180 a dim suggestion leaves the box empty under a quoted question', async () => {
    const above = [explanation, '', '✻ Worked for 3s', '']
    const lines = [...above, RULE, '❯ \x1b[7mn\x1b[27m\x1b[2mow add the test\x1b[22m', RULE, '  ? for shortcuts']
    const { service, mirror, written } = await shows(lines, echo([...above, ...box]))
    expect(mirror.inputBox('s')).toMatchObject({ typed: '', suggestion: 'now add the test' })
    expect.soft(service.getSession('s').awaitingInput).toBe(false)
    await service.sendInput('s', { text: 'go on', refuseDraft: true })
    expect(written).toEqual(['go on', '\r'])
})

for (const [name, lines] of [['hint', hint], ['question', numbered]] as const) {
    test('T1180 a numbered instruction before the answer quoting a ' + name + ' is history', async () => {
        const { service, written } = await shows(lines, echo(lines))
        expect.soft(service.getSession('s').awaitingInput).toBe(false)
        await service.sendInput('s', { text: 'go on', refuseDraft: true })
        expect(written).toEqual(['go on', '\r'])
    })
}

for (const force of [false, true]) test(`T1180 folded multiline paste under quoted words, force=${force}`, async () => {
    const text = 'First line\nSecond line\nThird line\nFourth line'
    const { service, written } = await shows(quoted, echo(quoted, '[Pasted text #1 +3 lines]'), clearHook)
    await service.sendInput('s', { text, refuseDraft: true, force })
    expect(written).toEqual([`\x1b[200~${text}\x1b[201~`, '\r'])
})

test('T1180 an idle notification after a turn no longer blocks the next message', async () => {
    const resolver = new AgentStatusResolver(() => [{ terminalId: 's', cwd: '/', cliSessionId: 'c' }])
    for (const [kind, ago] of [['turn-start', 110000], ['turn-end', 90000], ['notification', 30000]] as const) {
        resolver.applyEvent({ tool: 'claude', kind, cliSessionId: 'c', cwd: '/', at: Date.now() - ago })
    }
    expect(resolver.getStatus('s')?.awaitingInput).toBe(true)
    const { service, mirror, written } = await shows(quoted, echo(quoted), (id, mode): object | null => mode === 'raw'
        ? resolver.getStatus(id)
        : settleHookAwaiting(resolver.getStatus(id), () => ({ busy: mirror.screenStatus(id).busy, idleBox: mirror.showsIdleInputBox(id) }), Date.now()))
    expect(service.getSession('s').awaitingInput).toBe(false)
    expect((await service.peekSessions(['s']))[0].awaitingInput).toBe(false)
    await service.sendInput('s', { text: 'go on', refuseDraft: true })
    expect(written).toEqual(['go on', '\r'])
})

test('T1180 a fresh question hook takes precedence over the previous answer', async () => {
    const { service, written } = await shows(quoted, echo(quoted), () => ({ ...clearHook(), awaitingInput: true }))
    expect(service.getSession('s').awaitingInput).toBe(true)
    expect((await service.peekSessions(['s']))[0].awaitingInput).toBe(true)
    await expect(service.sendInput('s', { text: 'go on' })).rejects.toMatchObject({ code: 'awaiting_input', details: { written: false } })
    expect(written).toEqual([])
})

for (const isQuoted of [true, false]) test(`T1180 a question hook that comes after the text ${isQuoted ? 'under a quote stops Enter' : 'in a plain empty box is left to the screen, as before'}`, async () => {
    let asking = false
    const lines = isQuoted ? quoted : [RULE, '❯ ', RULE]
    const typed = echo(lines)
    const { service, written } = await shows(lines, data => {
        asking = true
        return typed(data)
    }, () => ({ ...clearHook(), awaitingInput: asking }))
    const sent = service.sendInput('s', { text: 'go on' })
    if (isQuoted) await expect(sent).rejects.toMatchObject({ code: 'awaiting_input', details: { written: true } })
    else await sent
    expect(written).toEqual(isQuoted ? ['go on'] : ['go on', '\r'])
})

test('T1180 a status redraw after the last hook is harmless', async () => {
    const { service, written } = await shows(quoted, echo(quoted), () => ({ ...clearHook(), at: Date.now() - 800 }))
    await service.sendInput('s', { text: 'go on', refuseDraft: true })
    expect(written).toEqual(['go on', '\r'])
})

test('T1180 a short answer still shows the previous prompt', async () => {
    const lines = ['❯ What did it ask?', '', '⏺ It asked “Do you want to proceed?”', '', '✻ Worked for 3s', RULE, '❯ ', RULE, '  ? for shortcuts']
    const { service, written } = await shows(lines, echo(lines), clearHook)
    expect(service.getSession('s').awaitingInput).toBe(false)
    await service.sendInput('s', { text: 'go on', refuseDraft: true })
    expect(written).toEqual(['go on', '\r'])
})

for (const agent of ['codex', 'agy', 'opencode']) test(`T1180 no exception for ${agent} even with a Claude-shaped box`, async () => {
    const { service, session, written } = await shows(quoted, undefined, clearHook)
    session.cliToolName = agent
    expect(service.getSession('s').awaitingInput).toBe(true)
    await expect(service.sendInput('s', { text: 'go on' })).rejects.toMatchObject({ code: 'awaiting_input' })
    expect(written).toEqual([])
})

test('T1180 a question replacing the box after a paste stops Enter', async () => {
    const { service, written } = await shows(quoted, () => QUESTION)
    await expect(service.sendInput('s', { text: 'one\ntwo' })).rejects.toMatchObject({ code: 'awaiting_input', details: { written: true } })
    expect(written).toHaveLength(1)
})
