import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { FinishedSessions } from '../../src/main/FinishedSessions'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'

/**
 * T2221 — «[Session finished …]» and the words a person has in the input box of the session it is for.
 * The real teller, Chat and typing path over a real screen; the terminal is a stand-in that draws each agent's box.
 */
const LEAD = 'lead'
const RULE = '─'.repeat(98)
const DRAFT = 'please also check the blue one'
const SUGGESTION = '\x1b[2mrun the tests\x1b[0m'
type Rows = string[]

const wrap = (text: string, first: string, next = '  '): Rows => (text.match(/.{1,90}/g) ?? ['']).map((row, at) => (at ? next : first) + row)
const DRAWN = {
    claude: (text: string, empty = ''): Rows => ['⏺ Ready', '', RULE, ...(text ? wrap(text, '❯ ') : [`❯ ${empty}`]), RULE, '  ⏵⏵ accept edits on'],
    agy: (text: string): Rows => ['Ready', '', RULE, ...(text ? wrap(text, '> ') : ['> \x1b[90mAuto mode: edits & safe commands auto-approved\x1b[0m']), RULE, '  ? for shortcuts'],
    codex: (text: string): Rows => {
        const rows = ['• Ready', '', ...(text ? wrap(text, '› ') : ['› \x1b[2mAsk Codex to do anything\x1b[0m'])]
        return [...rows, '', `  gpt-5.5-codex medium · ~/work\x1b[${rows.length};3H`]
    },
    opencode: (text: string): Rows => ['  Ready', '', ...wrap(text, '┃  ', '┃  '), '┃', '┃  Build · Big Pickle OpenCode', `╹${'▀'.repeat(60)}`, '  ctrl+p commands']
}
type Agent = keyof typeof DRAWN

async function lead(agent: Agent, { name = 'Login fix', answer = 'Done.', rows = 40, draw = DRAWN[agent] as (text: string) => Rows } = {}) {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => null, hasTerminal: () => true } as never)
    events.emit('created', LEAD, 100, rows)
    const box = { text: '', personTyped: false, typedAt: -Infinity, whileLooking: () => {}, onceTyped: () => {} }
    const show = (rows: Rows): void => void events.emit('output', LEAD, `\x1b[2J\x1b[H${rows.join('\r\n')}`)
    const type = (text: string): void => {
        box.text = text
        show(draw(text))
    }
    type('')
    await mirror.flush(LEAD)
    const writes: string[] = []
    const sent: string[] = []
    const writeInput = (_id: string, data: string): true => {
        writes.push(data)
        if (data === '\r') {
            sent.push(box.text)
            type('')
        } else {
            type(box.text + data.replace(/\x1b\[20[01]~/g, ''))
            box.onceTyped()
        }
        return true
    }
    const state = new Map<string, unknown>([['workspaces', [{ id: 'w', name: 'W', path: '/tmp/w', sessions: [{ id: LEAD, name: 'Lead', cliToolName: agent, cliSessionId: 'c-1' }] }]]])
    const store = { get: (key: string) => state.get(key), set: (key: string, value: unknown) => void state.set(key, value) }
    const quiet = new Proxy({}, { get: () => () => false })
    const api = new ControlApiService({
        store, mirror, broadcast: () => {}, hookStatus: () => null, relations: quiet, sessionFolders: { list: () => [] }, inbox: quiet, checklists: quiet,
        terminals: {
            events, hasTerminal: () => true, hasChildProcess: () => true, attachedPty: () => null, writeInput, foregroundProgram: async () => '42',
            personTypedSince: () => box.personTyped, noticeInterruptedSince: (_id: string, at: number) => box.typedAt >= at, foregroundReader: async () => 'program', foregroundBotProcess: async () => '42:1'
        }
    } as unknown as ControlApiDeps)
    const chat = new ConversationService({
        session: () => ({ name: 'Lead', cliToolName: agent, cliSessionId: 'c-1' }), mirror, hasTerminal: () => true, writeInput, attachedPty: () => null,
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        agentProcess: async () => (box.whileLooking(), '42'), agentAgeSeconds: async () => null, type: api.typeForChat.bind(api), onChange: () => {}
    } as unknown as ConstructorParameters<typeof ConversationService>[0])
    const teller = new FinishedSessions({
        store, enabled: () => true, session: (id) => ({ name: id === LEAD ? 'Lead' : name, local: true, agent: true }),
        related: (parent) => parent === LEAD, settle: async () => true, activity: () => ({ state: 'resting', changedAt: 1 }),
        lastWords: async () => ({ text: answer }),
        attempt: (id, text, quietMs, allowedBeforeWrite) => chat.deliverNotice(id, text, quietMs, { appLine: true, allowedBeforeWrite }),
        onTyped: () => {}, tickMs: 3_600_000, quietMs: 0
    })
    teller.noteInput('work', LEAD, Date.now())
    return { api, teller, box, type, writes, sent }
}

const over = (it: Awaited<ReturnType<typeof lead>>): void => it.teller.stop()

/** Nothing typed over the draft; once the box is empty the line goes, and only once. */
async function expectWaitsForTheBox(it: Awaited<ReturnType<typeof lead>>): Promise<void> {
    expect(it.writes).toEqual([])
    expect(await it.teller.tick()).toBe(0)
    expect(it.writes).toEqual([])
    it.type('')
    expect(await it.teller.tick()).toBe(1)
    expect(await it.teller.tick()).toBe(0)
    expect(it.sent).toEqual([expect.stringMatching(/^\[Session finished · Login fix /)])
}

for (const agent of ['claude', 'codex', 'agy', 'opencode'] as const) {
    test(`T2221 ${agent}: words the person just wrote are not sent with the line`, async () => {
        const it = await lead(agent)
        try {
            it.box.whileLooking = () => {
                it.box.whileLooking = () => {}
                it.type(DRAFT)
            }
            expect(await it.teller.tick()).toBe(0)
            expect(it.box.text).toBe(DRAFT)
            await expectWaitsForTheBox(it)
        } finally { over(it) }
    })
}

test('T2221 words written while other input was on its way are not sent with the line', async () => {
    const it = await lead('claude')
    try {
        let done = (): void => {}
        void it.api.inTypingLane(LEAD, () => new Promise<void>((resolve) => { done = resolve }))
        const ticked = it.teller.tick()
        await new Promise((resolve) => setTimeout(resolve, 50))
        it.type(DRAFT)
        done()
        expect(await ticked).toBe(0)
        await expectWaitsForTheBox(it)
    } finally { over(it) }
})

for (const agent of ['claude', 'codex', 'agy', 'opencode'] as const) {
    test(`T2221 ${agent}: words typed and not drawn yet are not sent with the line`, async () => {
        const it = await lead(agent)
        try {
            it.box.whileLooking = () => {
                it.box.whileLooking = () => {}
                it.box.text = DRAFT
                it.box.typedAt = performance.now()
            }
            expect(await it.teller.tick()).toBe(0)
            expect(it.writes).toEqual([])
            it.type(DRAFT)
            await expectWaitsForTheBox(it)
        } finally { over(it) }
    })
}

test('T2221 a draft taller than the screen is not sent with the line', async () => {
    const tall = 'a draft of many rows'
    const it = await lead('claude', { draw: (text) => (text === tall ? [...Array.from({ length: 37 }, (_, row) => `  row ${row}`), RULE, '  ⏵⏵ accept edits on'] : DRAWN.claude(text)) })
    try {
        it.box.whileLooking = () => {
            it.box.whileLooking = () => {}
            it.type(tall)
        }
        expect(await it.teller.tick()).toBe(0)
        await expectWaitsForTheBox(it)
    } finally { over(it) }
})

test('T2221 a line already in the box is sent, not left there', async () => {
    const it = await lead('claude')
    try {
        it.box.onceTyped = () => {
            it.box.onceTyped = () => {}
            it.box.personTyped = true
            it.type(`${it.box.text} ${DRAFT}`)
        }
        expect(await it.teller.tick()).toBe(1)
        expect(it.writes).toHaveLength(2)
        expect(it.sent).toHaveLength(1)
        expect(it.box.text).toBe('')
    } finally { over(it) }
})

const FOLDED = '[Pasted text #1 +4 lines]'
const EMPTY_BOXES: [string, Agent, Parameters<typeof lead>[1]][] = [
    ['a suggestion in the box', 'claude', { draw: (text) => DRAWN.claude(text, SUGGESTION) }],
    ['a long line', 'claude', { answer: 'word '.repeat(80) }],
    ['a line the agent folds', 'claude', { draw: (text) => DRAWN.claude(text && FOLDED) }],
    ['a decomposed Korean name', 'claude', { name: '로그인 고침'.normalize('NFD') }],
    ['a decomposed Korean name', 'codex', { name: '로그인 고침'.normalize('NFD') }],
    ['a terminal of three rows', 'agy', { rows: 3 }]
]
for (const [what, agent, options] of EMPTY_BOXES) {
    test(`T2221 ${agent}: the line goes once with ${what}`, async () => {
        const it = await lead(agent, options)
        try {
            expect(await it.teller.tick()).toBe(1)
            expect(await it.teller.tick()).toBe(0)
            expect(it.sent).toHaveLength(1)
            expect(it.writes.filter((data) => data !== '\r')).toHaveLength(1)
        } finally { over(it) }
    })
}
