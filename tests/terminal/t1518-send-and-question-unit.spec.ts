import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { ControlApiService, type ControlApiDeps, type SendInputInput } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { sendOutcome } from '../../src/renderer/src/phone/docMessages'

/**
 * T1518 — what every sender does with a question on the screen, and that words which only read like one are sent.
 * The real typing path and the real Chat over a real screen; `after` is what the terminal shows once the words are typed.
 */
const ID = 's'
const RULE = '─'.repeat(98)
type Agent = 'claude' | 'codex' | 'opencode' | 'agy' | 'shell'
type Rows = string[]

const wrap = (text: string, first: string, next = '  ', width = 90): Rows =>
    text.split('\n').flatMap((line) => line.match(new RegExp(`.{1,${width}}`, 'g')) ?? ['']).map((row, at) => (at ? next : first) + row)

/** Each agent's input with `text` in it, under what it said before. */
const DRAWN: Record<Agent, (text: string, above?: Rows) => Rows> = {
    claude: (text, above = ['⏺ Ready']) => [...above, '', RULE, ...wrap(text, '❯ '), RULE, '  ⏵⏵ accept edits on'],
    agy: (text, above = ['Ready']) => [...above, '', RULE, ...wrap(text, '> '), RULE, '  ? for shortcuts'],
    codex: (text, above = ['• Ready']) => {
        const rows = [...above, '', ...(text ? wrap(text, '› ') : ['› \x1b[2mAsk Codex to do anything\x1b[0m'])]
        const at = rows.length
        return [...rows, '', `  gpt-5.5-codex medium · ~/work\x1b[${at};3H`]
    },
    opencode: (text, above = ['  Ready']) => [...above, '', ...wrap(text, '┃  ', '┃  '), '┃', '┃  Build · Big Pickle OpenCode', `╹${'▀'.repeat(60)}`, '  ctrl+p commands'],
    shell: (text, above = ['done']) => {
        const line = `me@mac work % ${text}`
        const rows = line.match(/.{1,100}/g)!
        return [...above, ...rows.slice(0, -1), rows.at(-1)!]
    }
}
const CLAUDE_MENU = ['⏺ Bash(rm -rf build)', '', RULE, ' Bash command', '   rm -rf build', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend']
const MENUS: Record<Exclude<Agent, 'shell'>, Rows> = {
    claude: CLAUDE_MENU,
    agy: readFileSync(path.join(__dirname, 'fixtures/agy/agy-1.5.16-permission.txt'), 'utf8').trimEnd().split('\n'),
    codex: ['  Would you like to run the following command?', '', '› 1. Yes, proceed (y)', '  2. No (esc)', '', '  Press enter to confirm or esc to cancel'],
    opencode: readFileSync(path.join(__dirname, 'fixtures/opencode/opencode-1.18.15-question.txt'), 'utf8').trimEnd().split('\n')
}

interface Options { above?: Rows; after?: (text: string) => Rows; remote?: true; afterEnter?: (text: string, enters: number) => Rows; idle?: Rows }

async function session(agent: Agent, { above, after, remote, afterEnter, idle = DRAWN[agent]('', above) }: Options = {}) {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => null, hasTerminal: () => true } as never)
    events.emit('created', ID, 100, 40)
    const show = (rows: Rows): void => void events.emit('output', ID, `\x1b[2J\x1b[H${rows.join('\r\n')}`)
    show(idle)
    await mirror.flush(ID)
    const writes: string[] = []
    let typed = ''
    let enters = 0
    const writeInput = (_id: string, data: string): true => {
        writes.push(data)
        if (data === '\r') {
            enters++
            show(afterEnter ? afterEnter(typed, enters) : DRAWN[agent]('', above))
        } else if (!data.startsWith('\x1b') || data.startsWith('\x1b[200~')) {
            typed = (typed + data.replace(/\x1b\[20[01]~/g, '')).replace(/\r/g, '\n')
            show((after ?? ((text) => DRAWN[agent](text, above)))(typed))
        }
        return true
    }
    const cliToolName = agent === 'shell' ? undefined : agent
    const stored = { id: ID, name: 'S', cliToolName, ...(remote ? { remote: { host: 'mini', conversation: { agent, id: 'c-1' } } } : {}) }
    const quiet = new Proxy({}, { get: () => () => false })
    const api = new ControlApiService({
        store: { get: (key: string) => (key === 'workspaces' ? [{ id: 'w', name: 'W', path: '/tmp/w', sessions: [stored] }] : undefined), set: () => {} },
        terminals: {
            events, hasTerminal: () => true, hasChildProcess: () => true, attachedPty: () => null, writeInput, foregroundProgram: async () => '42',
            noticeInterruptedSince: () => false, foregroundReader: async () => 'program', foregroundBotProcess: async () => (remote ? null : '42:1')
        },
        mirror, broadcast: () => {}, hookStatus: () => null, relations: quiet, sessionFolders: { list: () => [] }, inbox: quiet, checklists: quiet,
        remoteHosts: () => [], noteApiInput: () => {}, pendingAgent: () => undefined, remoteForegroundReader: async () => 'program'
    } as unknown as ControlApiDeps)
    const chat = new ConversationService({
        session: () => ({ name: 'S', cliToolName, cliSessionId: 'c-1', ...(remote ? { remoteHost: 'mini' } : {}) }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror, hasTerminal: () => true, writeInput, attachedPty: () => null, agentProcess: async () => '42', agentAgeSeconds: async () => null,
        type: (id: string, text: string, allowed: undefined, kind: string | undefined, options: object) => api.typeForChat(id, text, allowed, kind, options),
        onChange: () => {}
    } as unknown as ConstructorParameters<typeof ConversationService>[0])
    const input = (body: SendInputInput): Promise<unknown> => api.sendInput(ID, { client: 't1518', ...body })
        .then((sent) => (sent.submitted === false ? 'left' : 'sent'), (error) => ({ code: error.code, written: error.details?.written, message: error.message }))
    return { api, chat, input, writes, show, mirror, enters: () => enters, rest: () => new Promise((done) => setTimeout(done, 130)) }
}
type Session = Awaited<ReturnType<typeof session>>
const REQUIRE_AGENT = { requireForeground: 'not-shell', holdFromShell: 'known' } as const
const WORDS = 'please go on'
const refused = (written: boolean) => expect.objectContaining({ code: 'awaiting_input', written })

const SENDERS: Array<[string, (it: Session) => Promise<unknown>, unknown]> = [
    ['the Chat', (it) => it.chat.send(ID, WORDS), expect.objectContaining({ status: 'rejected', reason: 'not_submitted', message: expect.stringContaining('Answer the question first') })],
    ['a notice', async (it) => (await it.rest(), it.chat.deliverNotice(ID, WORDS, 100)), { status: 'unknown' }],
    ['/input', (it) => it.input({ text: WORDS }), refused(true)],
    ['/input with requireAgent', (it) => it.input({ text: WORDS, ...REQUIRE_AGENT }), refused(true)],
    ['/input with force', (it) => it.input({ text: WORDS, force: true }), refused(true)],
    ['a bot\'s wake', (it) => it.input({ text: WORDS, refuseDraft: true, requireForeground: 'not-shell' }), refused(true)],
    ['a webhook', (it) => it.input({ text: WORDS, refuseDraft: true, requireForeground: true }), refused(true)],
    ['a job into a loop', (it) => it.api.typeIntoLoop(ID, WORDS, 'claude'), 'asked']
]
for (const [who, send, answer] of SENDERS) {
    test(`T1518 ${who}: the question is left to the person, and the sender knows its words are there`, async () => {
        const it = await session('claude', { after: () => CLAUDE_MENU })
        expect(await send(it)).toEqual(answer)
        expect(it.writes).toEqual([WORDS])
    })
    test(`T1518 ${who}: without a question the words are sent once`, async () => {
        const it = await session('claude')
        await send(it)
        expect(it.writes).toEqual([WORDS, '\r'])
    })
}

test('T1518 a scheduled run with conditions says that its words were typed', async () => {
    const it = await session('claude', { after: () => CLAUDE_MENU })
    const error = await it.api['typeAndSubmit'](ID, { text: WORDS, submit: true, refuseDraft: true, requireForeground: true, checkCronTarget: () => {} }).catch((e: unknown) => e)
    expect(error).toMatchObject({ name: 'Error', typed: true })
    expect(it.writes).toHaveLength(1)
})

for (const agent of ['claude', 'agy', 'codex', 'opencode'] as const) for (const remote of [undefined, true] as const) {
    test(`T1518 ${agent}${remote ? ' of another Mac' : ''}: its own menu is seen`, async () => {
        for (const send of [(it: Session) => it.input({ text: WORDS }), (it: Session) => it.chat.send(ID, WORDS)]) {
            const it = await session(agent, { after: () => MENUS[agent], remote })
            await send(it)
            expect(it.writes).toEqual([WORDS])
        }
    })
}

test('T1518 a message that waited in the queue is not typed a second time once the question is answered', async () => {
    const it = await session('claude', { after: () => CLAUDE_MENU, idle: DRAWN.claude('', ['✻ Working… (3s · ↓ 12 tokens)']) })
    expect(await it.chat.send(ID, WORDS)).toMatchObject({ status: 'queued' })
    it.show(DRAWN.claude(''))
    await expect.poll(() => it.writes.length, { timeout: 8_000 }).toBe(1)
    await expect.poll(async () => (await it.chat.getConversation(ID)).unsent, { timeout: 3_000 }).toMatchObject([{ text: WORDS, reason: 'not_submitted', message: expect.stringContaining('Answer the question first') }])
    it.show(DRAWN.claude(WORDS))
    await new Promise((done) => setTimeout(done, 2_500))
    expect(it.writes).toEqual([WORDS])
})

/** Words an agent said earlier, or a person writes about, that read like a menu's. */
const ASKING = ['⏺ I asked: Do you want to run the build? Yes, proceed.', '  Then it says «Press enter to continue», and Esc to cancel.']
const QUOTES = 'Change the label «Press enter to continue» to «Do you want to proceed?», and keep the hint Esc to cancel · Tab to amend'
const LONG = `${'word '.repeat(60)}\nDo you want to run it? Yes, proceed\n1. Enter to confirm\n2. Esc to cancel`
const HEALTHY: Array<[string, Agent, string, Options]> = [
    ...(['claude', 'agy', 'codex', 'opencode'] as const).flatMap((agent): Array<[string, Agent, string, Options]> => [
        ['words that quote a menu', agent, QUOTES, {}],
        ['several lines, a list among them', agent, LONG, {}],
        ['a numbered list', agent, '1. Press enter to continue\n2. Esc to cancel', {}],
        ['a key hint alone', agent, 'Esc to cancel', {}],
        ['an input that is drawn late', agent, QUOTES, { after: () => DRAWN[agent]('') }],
        ['a paste shown as a placeholder', agent, LONG, { after: () => DRAWN[agent](agent === 'codex' ? '[Pasted Content 1200 chars]' : '[Pasted text #1 +20 lines]') }]
    ]),
    ['what it said above its input', 'claude', WORDS, { above: ASKING }],
    ['what it said above a placeholder', 'claude', LONG, { above: ASKING, after: () => DRAWN.claude('[Pasted text #1 +20 lines]', ASKING) }],
    ['a draft taller than the screen', 'claude', LONG, { after: (text) => ['─── ↑ 27 more ' + '─'.repeat(70), ...wrap(text, '  ').slice(-6), RULE, '  ⏵⏵ accept edits on'] }],
    ['such a draft without its upper edge', 'claude', LONG, { after: (text) => [...wrap(text, '  ').slice(-6), RULE, '  ⏵⏵ accept edits on'] }],
    ['what it prints above its input meanwhile', 'claude', WORDS, { after: (text) => DRAWN.claude(text, ASKING) }],
    ['what it prints above its input meanwhile', 'codex', WORDS, { after: (text) => DRAWN.codex(text, ASKING) }]
]
for (const [what, agent, text, options] of HEALTHY) for (const remote of [undefined, true] as const) {
    test(`T1518 ${agent}${remote ? ' of another Mac' : ''}, ${what}: sent`, async () => {
        const senders = [
            (it: Session) => it.chat.send(ID, text),
            ...(options.above ? [] : [(it: Session) => it.input({ text }), (it: Session) => it.input({ text, ...REQUIRE_AGENT })])
        ]
        for (const send of senders) {
            const it = await session(agent, { ...options, remote })
            // The real OpenCode TUI enables bracketed paste. Without it newlines would be Enter keys.
            if (agent === 'opencode') it.show(['\x1b[?2004h', ...DRAWN.opencode('')])
            const result = await send(it)
            expect(it.writes.map((data) => (data === '\r' ? 'enter' : 'text')).slice(0, 2), JSON.stringify(result)).toEqual(['text', 'enter'])
        }
    })
}

test('T1518 a command that prints or quotes a question goes into a shell', async () => {
    for (const text of ["echo 'Press enter to continue'", "read -p 'Do you want to proceed? ' x", `git commit -m "${QUOTES}"`, 'Esc to cancel']) {
        const it = await session('shell')
        expect(await it.input({ text })).toBe('sent')
        expect(it.writes).toEqual([text, '\r'])
    }
})

test('T1518 every recorded menu is seen in place of the input, whatever the words quote of it', async () => {
    const missed: string[] = []
    let seen = 0
    for (const [folder, agentOf] of [['prompts', (file: string) => (file.startsWith('codex') ? 'codex' : 'claude')], ['agy', () => 'agy'], ['codex-178', () => 'codex'], ['opencode', () => 'opencode']] as const) {
        const dir = path.join(__dirname, 'fixtures', folder)
        for (const file of readdirSync(dir).filter((name) => /\.(?:txt|ansi)$/.test(name))) {
            const events = new EventEmitter()
            const mirror = new TerminalMirror({ events, getSize: () => null, hasTerminal: () => true } as never)
            const rows = readFileSync(path.join(dir, file), 'utf8').trimEnd().split(/\r?\n/)
            events.emit('created', ID, 200, Math.max(30, rows.length))
            events.emit('output', ID, rows.join('\r\n'))
            await mirror.flush(ID)
            if (!mirror.asksQuestion(ID) || !mirror.showsAwaitingInput(ID)) continue
            seen++
            const shown = mirror.screen(ID).filter((row) => row.trim())
            // one known by its heading alone (the first login, a folder to trust) is not told from a text that holds all of it
            const whole = shown.some((row) => /enter to confirm|esc to cancel/i.test(row)) ? [`${WORDS} ${shown.slice(-6).join('\n')}`] : []
            for (const text of [WORDS, shown.slice(-3).join('\n'), shown.at(-1)!.trim(), ...whole]) {
                if (!mirror.showsAwaitingInput(ID, 'guard', text, { agent: agentOf(file) })) missed.push(`${file}: ${text.slice(0, 60)}`)
            }
        }
    }
    expect(seen).toBeGreaterThan(30)
    expect(missed).toEqual([])
})

test('T1518 force types into the question that was up when it was sent, and says nothing of force when another comes up', async () => {
    const before = await session('claude', { idle: CLAUDE_MENU, after: () => CLAUDE_MENU })
    expect(await before.input({ text: WORDS, force: true })).toBe('sent')
    expect(before.writes).toEqual([WORDS, '\r'])
    const since = await session('claude', { after: () => CLAUDE_MENU })
    expect(((await since.input({ text: WORDS, force: true })) as { message: string }).message).not.toContain('force')
    const behind = await session('claude', { after: () => CLAUDE_MENU })
    behind.mirror.flush = async () => false
    await behind.input({ text: WORDS, force: true })
    expect(behind.writes.slice(0, 2)).toEqual([WORDS, '\r'])
})

test('T1518 a refusal before the first character says that nothing was typed', async () => {
    const asked = await session('claude', { idle: CLAUDE_MENU })
    expect(await asked.input({ text: WORDS })).toEqual({ code: 'awaiting_input', written: false, message: expect.stringContaining('pass force: true') })
    const drafted = await session('claude', { idle: DRAWN.claude('half a thought') })
    expect(await drafted.input({ text: WORDS, refuseDraft: true })).toMatchObject({ code: 'input_busy', written: false })
    expect([...asked.writes, ...drafted.writes]).toEqual([])
    const looped = await session('claude', { idle: CLAUDE_MENU })
    expect(await looped.api.typeIntoLoop(ID, WORDS, 'claude')).toBe('asking')
    expect(looped.writes).toEqual([])
})

test('T2046 Shift+Left sends the terminal sequence for opening a queued Codex question', async () => {
    const it = await session('codex')
    expect(await it.input({ keys: ['shift-left'] })).toBe('sent')
    expect(it.writes).toEqual(['\x1b[1;2D'])
    expect(await it.input({ keys: ['left', 'shift-unknown'] })).toMatchObject({ code: 'bad_key' })
    expect(it.writes).toEqual(['\x1b[1;2D'])
})

test('T1518 the first keys after words that were not submitted are for those words', async () => {
    for (const keys of [['enter'], ['1'], ['tab', 'enter']]) {
        const it = await session('claude', { after: () => CLAUDE_MENU })
        expect(await it.input({ text: WORDS, submit: false, keys })).toEqual(refused(true))
        expect(it.writes).toEqual([WORDS])
    }
    const healthy = await session('claude')
    expect(await healthy.input({ text: QUOTES, submit: false, keys: ['tab', 'enter'] })).toBe('sent')
    expect(healthy.writes).toEqual([QUOTES, '\t', '\r'])
    // a menu that the words themselves open is answered by the keys sent with them
    const opens = await session('claude', { afterEnter: () => CLAUDE_MENU })
    expect(await opens.input({ text: '/model', keys: ['down', 'enter'] })).toBe('sent')
    expect(opens.writes).toHaveLength(4)
})

test('T1518 an Enter that is pressed again goes by the same rule', async () => {
    const menuUnder = (text: string): Rows => [...DRAWN.claude(text), '', ...CLAUDE_MENU.slice(5)]
    const it = await session('claude', { afterEnter: menuUnder })
    expect(await it.input({ text: WORDS })).toEqual(refused(true))
    expect(it.enters()).toBe(1)
    const lost = await session('claude', { afterEnter: (text, enters) => DRAWN.claude(enters === 1 ? text : '') })
    expect(await lost.input({ text: WORDS })).toBe('sent')
    expect(lost.enters()).toBe(2)
})

const RECORDED = ['claude-2.1.319-permission-bash', 'claude-2.1.312-permission', 'claude-2.1.348-ask-single', 'claude-2.1.357-timed-rm-110', 'claude-2.1.351-permission-report-hint']
const recorded = (name: string): Rows => readFileSync(path.join(__dirname, 'fixtures/prompts', `${name}.txt`), 'utf8').trimEnd().split('\n')

/** A message that waited, was typed when its turn came, and met a question before its Enter. */
async function rowMeets(menu: Rows) {
    const it = await session('claude', { after: () => menu, idle: DRAWN.claude('', ['✻ Working… (3s · ↓ 12 tokens)']) })
    it.chat.subscribe(ID)
    expect(await it.chat.send(ID, WORDS)).toMatchObject({ status: 'queued' })
    it.show(DRAWN.claude(''))
    const row = async () => (await it.chat.getConversation(ID)).unsent?.[0]
    await expect.poll(row, { timeout: 8_000 }).toBeTruthy()
    /** Drawn anew each time, as an agent does: every one of them is read. */
    const drawn = async (rows: Rows): Promise<Awaited<ReturnType<typeof row>>> => {
        for (let i = 0; i < 4; i++) {
            it.show(rows)
            await row()
        }
        return row()
    }
    return { it, row, drawn }
}
const ANSWER_FIRST = { reason: 'not_submitted', message: expect.stringContaining('Answer the question first') }
const PRESS_ENTER = { reason: 'not_submitted', message: expect.stringMatching(/^(?!.*question).*Press Enter there/) }

for (const name of RECORDED) {
    test(`T1518 the Not sent row says what is true while ${name} is open, after its answer, and once the words are gone`, async () => {
        const { it, row, drawn } = await rowMeets(recorded(name))
        expect(await row()).toMatchObject(ANSWER_FIRST)
        expect(await drawn(recorded(name))).toMatchObject(ANSWER_FIRST)
        expect(await drawn(DRAWN.claude(WORDS))).toMatchObject(PRESS_ENTER)
        expect(await drawn(recorded(name)), 'another question').toMatchObject(ANSWER_FIRST)
        expect(await drawn(DRAWN.claude(WORDS))).toMatchObject(PRESS_ENTER)
        expect(await drawn(DRAWN.claude('', [`❯ ${WORDS}`]))).toMatchObject({ reason: 'left_input' })
        expect(it.writes).toEqual([WORDS])
    })
}

test('T1518 the Not sent row of a paste: its placeholder is looked for once the question is answered', async () => {
    const { drawn } = await rowMeets(CLAUDE_MENU)
    expect(await drawn(CLAUDE_MENU)).toMatchObject(ANSWER_FIRST)
    expect(await drawn(DRAWN.claude('[Pasted text #1 +20 lines]'))).toMatchObject(PRESS_ENTER)
    expect(await drawn(DRAWN.claude(''))).toMatchObject({ reason: 'left_input' })
})

test('T1518 words that the answer took from the input: the row says so', async () => {
    const { drawn } = await rowMeets(CLAUDE_MENU)
    expect(await drawn(DRAWN.claude(''))).toMatchObject({ reason: 'left_input' })
})

test('T1518 a comment from a phone\'s document says what the Mac said', async () => {
    const it = await session('claude', { after: () => recorded(RECORDED[0]) })
    const result = await it.chat.send(ID, WORDS)
    const outcome = sendOutcome(result, { id: ID, name: 'S', agent: 'claude' } as never)
    expect(outcome).toMatchObject({ kind: 'refused', retry: false, openChat: true, message: expect.stringContaining('Answer the question first') })
})
