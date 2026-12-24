import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import * as mirrorModule from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'

/**
 * T1130 — Stop before Claude answered: the prompt it puts back in its box returns to the Chat. A word longer than
 * the box — an attachment path, a URL, a sentence without spaces — is cut across rows, and still compares as the
 * sent words; text that is not those words, including words different only by a space inside a row, stays put.
 */

const ID = 's1'
const WIDE = /[㐀-䶿一-鿿ᄀ-ᅟ⺀-〾぀-ヿ가-힯豈-﫿︰-﹏＀-｠￠-￦]/

function cells(text: string): number {
    let width = 0
    for (const char of text) width += WIDE.test(char) ? 2 : 1
    return width
}

function takeCells(text: string, limit: number): [string, string] {
    let width = 0
    let at = 0
    for (const char of text) {
        const add = WIDE.test(char) ? 2 : 1
        if (width + add > limit) break
        width += add
        at += char.length
    }
    return [text.slice(0, at), text.slice(at)]
}

function wrapWordsLine(line: string, room: number): string[] {
    if (line === '') return ['']
    const rows: string[] = []
    let row = ''
    for (let word of line.split(' ')) {
        if (row && cells(row) + 1 + cells(word) > room) {
            rows.push(row)
            row = ''
        }
        while (cells(word) > room) {
            const [part, rest] = takeCells(word, room)
            rows.push(part)
            word = rest
        }
        row = row ? `${row} ${word}` : word
    }
    return [...rows, row]
}

function cutInPlaceLine(line: string, room: number): string[] {
    if (line === '') return ['']
    const rows: string[] = []
    let rest = line
    while (rest) {
        const [part, next] = takeCells(rest, room)
        rows.push(part)
        rest = next
    }
    return rows
}

/** Rows of the box: words wrap at spaces, a word longer than a row is cut without splitting a wide letter. */
function boxRows(text: string, room: number, mode: 'words' | 'cut' = 'words'): string[] {
    return text.split('\n').flatMap((line) => mode === 'cut' ? cutInPlaceLine(line, room) : wrapWordsLine(line, room))
}

function claudeScreen(rows: string[], cols: number): string {
    const rule = '─'.repeat(cols)
    const body = (rows.length > 0 ? rows : ['']).map((row, index) => `${index === 0 ? '❯ ' : '  '}${row}`).join('\r\n')
    return `\x1b[2J\x1b[H${rule}\r\n${body}\r\n${rule}\r\n`
}

/** Claude's box with the cursor at its end: Ctrl+U clears that row alone, Backspace on a cleared row goes up to the one above. */
function pressAtEnd(rows: string[], key: string): string[] {
    const above = rows.slice(0, -1)
    const last = rows.at(-1) ?? ''
    if (key === '\x15') return [...above, '']
    if (key !== '\x7f') return rows
    return last === '' && above.length > 0 ? above : [...above, last.slice(0, -1)]
}

function mirrorHarness(cols: number, rows = 24) {
    const events = new EventEmitter()
    const terminals = { events, getSize: () => ({ cols, rows }), hasTerminal: () => true }
    const mirror = new TerminalMirror(terminals as never)
    events.emit('created', ID, cols, rows)
    return { events, mirror }
}

async function draftCase(
    boxText: string,
    returned: string,
    options: { cols?: number; rows?: string[]; mode?: 'words' | 'cut' } = {}
): Promise<{ result: unknown; keys: string[]; rows: string[]; initialRows: string[] }> {
    const cols = options.cols ?? 80
    const harness = mirrorHarness(cols)
    let rows = [...(options.rows ?? boxRows(boxText, cols - 2, options.mode))]
    const initialRows = [...rows]
    const draw = (): void => {
        harness.events.emit('output', ID, claudeScreen(rows, cols))
    }
    draw()
    const keys: string[] = []
    const service = new ConversationService({
        session: () => ({ cliToolName: 'claude' }),
        reader: { forget: () => {} } as never,
        mirror: harness.mirror,
        hasTerminal: () => true,
        writeInput: (_, data) => {
            keys.push(data)
            rows = pressAtEnd(rows, data)
            draw()
        },
        type: async () => true,
        onChange: () => {}
    })
    const result = await service.takeTerminalDraft(ID, undefined, returned)
    service.forget(ID)
    harness.mirror.disposeAll()
    return { result, keys, rows, initialRows }
}

async function expectMoved(boxText: string, returned = boxText, options: Parameters<typeof draftCase>[2] = {}): Promise<void> {
    const run = await draftCase(boxText, returned, options)
    expect(run.result).toEqual({ status: 'moved', text: returned.replace(/\s+$/, '') })
    expect(run.rows.join(' ')).toBe('')
}

async function expectSeveralLinesLeft(boxText: string, returned: string, options: Parameters<typeof draftCase>[2] = {}): Promise<void> {
    const run = await draftCase(boxText, returned, options)
    expect(run.result).toEqual({ status: 'left', reason: 'several_lines' })
    expect(run.keys).toEqual([])
    expect(run.rows).toEqual(run.initialRows)
}

const PATH_PROMPT = '이 화면 봐줘 @/var/folders/qb/hz13f7p17vxcl0nmjbdgcd940000gn/T/climanager-chat/2026-12-24/1766541234567-0a1b2c3d.png'
const URL_PROMPT = '이거 읽어줘 https://example.com/docs/guide/very/long/section/with/many/parts/and/a/query?tab=overview&from=chat#details'

test.describe('T1130 the prompt Stop sent back comes back to the Chat', () => {
    test('a. control: a long prompt of short words', async () => {
        await expectMoved('please read the release notes and tell me which of these changes a person would notice first')
    })

    test('b. an attachment path longer than the box', async () => {
        await expectMoved(PATH_PROMPT)
    })

    test('c. a long URL longer than the box', async () => {
        await expectMoved(URL_PROMPT)
    })

    test('d. a wide-letter sentence without spaces longer than one row', async () => {
        await expectMoved('これはスペースを含まない日本語の文章で、入力欄の幅よりもずっと長く折り返されるかどうかを確かめるためのものです。')
    })

    test('e. the path cut in place: the row is filled, then the word is cut', async () => {
        await expectMoved(`read this ${PATH_PROMPT}`, undefined, { mode: 'cut' })
    })

    test('f. a cut path prompt with a second line after a newline', async () => {
        await expectMoved(`${PATH_PROMPT}\nsecond line here`)
    })
})

test.describe('T1130 a returned prompt taller than a dozen rows comes back whole', () => {
    const sentence = '첨부한 화면에서 버튼이 두 번 눌리는 까닭을 찾아 고치고 같은 문제가 있는 다른 화면도 함께 봐줘. '

    for (const { name, prompt, cols, rows } of [
        { name: 's. 14 rows with a cut path', prompt: `${sentence.repeat(5)}${PATH_PROMPT}`, cols: 50, rows: 14 },
        { name: 't. 13 rows of short words', prompt: Array.from({ length: 13 }, (_, i) => `line ${i + 1}`).join('\n'), cols: 80, rows: 13 },
        { name: 'u. 20 rows', prompt: Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n'), cols: 80, rows: 20 },
        { name: 'v. 12 written rows with blank ones between', prompt: Array.from({ length: 12 }, (_, i) => `line ${i + 1}${i % 3 === 2 ? '\n' : ''}`).join('\n').trimEnd(), cols: 80, rows: 15 }
    ]) {
        test(name, async () => {
            expect(boxRows(prompt, cols - 2)).toHaveLength(rows)
            await expectMoved(prompt, undefined, { cols })
        })
    }

    test('w. a box taller than the screen is not touched', async () => {
        const prompt = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n')
        const run = await draftCase(prompt, prompt)
        expect(run.result).toEqual({ status: 'left', reason: 'several_lines' })
        expect(run.keys).toEqual([])
        expect(run.rows).toEqual(run.initialRows)
    })
})

test.describe('T1130 other several-row text stays in the box', () => {
    test('g. a person’s other text over several rows of the same length kind', async () => {
        await expectSeveralLinesLeft(
            'please compare the release notes and explain which of these changes a person would notice last',
            'please read the release notes and tell me which of these changes a person would notice first'
        )
    })

    test('h. the returned path prompt with extra words added at the end', async () => {
        await expectSeveralLinesLeft(`${PATH_PROMPT} and one more thing`, PATH_PROMPT)
    })

    test('i. a space difference inside a full row, in either direction', async () => {
        const sentSpaced = 'aaaaa ab cd zzzzzz yy12345678901234567890'
        const sentJoined = 'aaaaa abcd zzzzzz yy12345678901234567890'
        await expectSeveralLinesLeft(sentJoined, sentSpaced, { cols: 20 })
        await expectSeveralLinesLeft(sentSpaced, sentJoined, { cols: 20 })
    })

    test('j. short rows split by the person’s own newline are not one word', async () => {
        await expectSeveralLinesLeft('foo bar', 'foobar', { rows: ['foo', 'bar'] })
    })

    test('k. one-row other text still moves as its own words', async () => {
        const run = await draftCase('foo bar', 'foobar')
        expect(run.result).toEqual({ status: 'moved', text: 'foo bar' })
        expect(run.rows.join(' ')).toBe('')
    })
})

async function mirrorAfterOutput(cols: number, output: string): Promise<TerminalMirror> {
    const harness = mirrorHarness(cols)
    harness.events.emit('output', ID, output)
    await harness.mirror.flush(ID)
    return harness.mirror
}

/** The box draws `sent` as `rows`, its first word cut between them. */
function expectCutWords(box: { typed: string; typedWithCuts?: string } | null, rows: string[], sent: string): void {
    expect(box).not.toBeNull()
    const head = sent.slice(0, 16)
    expect(box!.typed).toBe(rows.join(' '))
    expect(box!.typed.includes(head)).toBe(false)
    if (!('holdsWords' in mirrorModule) || mirrorModule.holdsWords === undefined) return
    expect(box!.typedWithCuts).toContain('\n')
    expect(box!.typedWithCuts!.replace(/\n/g, ' ')).toBe(box!.typed)
    expect(mirrorModule.holdsWords(box!, head)).toBe(true)
    expect(mirrorModule.holdsWords(box!, 'other words')).toBe(false)
}

test.describe('T1130 mirror-level cut-word comparisons', () => {
    const PATH_FIRST = '/very/long/attachment/path/for-the-image.png trailing words'

    test('l. Claude inputBox at a narrow width', async () => {
        const cols = 14
        const rows = boxRows(PATH_FIRST, cols - 2)
        const mirror = await mirrorAfterOutput(cols, claudeScreen(rows, cols))
        const box = mirror.inputBox(ID)
        expectCutWords(box, rows, PATH_FIRST)
        mirror.disposeAll()
    })

    test('l. Codex input: › at the left edge, continuation rows indented two', async () => {
        const cols = 14
        const rows = boxRows(PATH_FIRST, cols - 2)
        const output = `\x1b[2J\x1b[H${rows.map((row, index) => `${index === 0 ? '› ' : '  '}${row}`).join('\r\n')}`
        const mirror = await mirrorAfterOutput(cols, output)
        expectCutWords(mirror.codexInput(ID), rows, PATH_FIRST)
        mirror.disposeAll()
    })

    test('l. OpenCode input: ┃ rows, a blank row, the model row and ╹▀▀▀ edge', async () => {
        const cols = 40
        const path = PATH_FIRST.split(' ')[0]
        const rows = [...cutInPlaceLine(path, 11), 'trailing words']
        const output = `\x1b[2J\x1b[H${[
            `  ┃  ${' '.repeat(22)}${rows[0]}`,
            ...rows.slice(1).map((row) => `  ┃  ${row}`),
            '  ┃',
            '  ┃  Build · Big Pickle OpenCode',
            `  ╹${'▀'.repeat(35)}`
        ].join('\r\n')}`
        const mirror = await mirrorAfterOutput(cols, output)
        expectCutWords(mirror.opencodeInput(ID), rows, PATH_FIRST)
        mirror.disposeAll()
    })
})

function controlHarness(text: string, cols: number) {
    const events = new EventEmitter()
    let draft = ''
    let enters = 0
    const draw = (): void => {
        events.emit('output', ID, claudeScreen(boxRows(draft, cols - 2), cols))
    }
    const terminals = Object.assign(new EventEmitter(), {
        events,
        getSize: () => ({ cols, rows: 24 }),
        hasTerminal: () => true,
        writeInput: (_id: string, chunk: string) => {
            if (chunk !== '\r') {
                draft += chunk
                draw()
                return
            }
            enters++
            if (enters > 1) draft = ''
            draw()
        }
    })
    const mirror = new TerminalMirror(terminals as never)
    events.emit('created', ID, cols, 24)
    draw()
    const data: Record<string, unknown> = {
        workspaces: [{ id: 'w1', name: 'W1', path: '/w', sessions: [{ id: ID, name: 'S', cwd: '/w', cliToolName: 'claude', cliSessionId: '00000000-0000-4000-8000-000000107000' }] }]
    }
    const quiet = new Proxy({}, { get: () => () => false })
    const service = new ControlApiService({
        store: { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) },
        terminals,
        mirror,
        broadcast: () => {},
        hookStatus: () => null,
        relations: quiet,
        sessionFolders: { list: () => [] },
        inbox: quiet,
        checklists: quiet
    } as unknown as ControlApiDeps)
    return { send: () => service.typeForChat(ID, text), enters: () => enters, draft: () => draft, mirror }
}

test.describe('T1130 the same comparison in the sending paths', () => {
    test('m. Control API: a lost first Enter is pressed again when the long path is cut in the head', async () => {
        test.setTimeout(30_000)
        const prompt = '/very/long/attachment/path/for-the-image.png please read it'
        const run = controlHarness(prompt, 14)
        expect(await run.send()).toBe(true)
        expect(run.enters()).toBe(2)
        expect(run.draft()).toBe('')
        run.mirror.disposeAll()
    })
})

// ---- «Not sent» rows through a real narrow mirror ---------------------------------------------

const IDLE = ['─'.repeat(20), '❯ ', '─'.repeat(20)]
const WORKING = ['✻ Working… (esc to interrupt)', ...IDLE]

function quietTerminal(first: string[]) {
    let screen = first
    let outputAt = Date.now() - 20_000
    return {
        set(lines: string[]): void {
            screen = lines
            outputAt += 1
        },
        tick(): void {
            outputAt += 1
        },
        screen: (): string[] => screen,
        lastOutputAt: (): number => outputAt
    }
}

const poll = (conversations: ConversationService): Promise<void> =>
    (conversations as unknown as { pollRound(): Promise<void> }).pollRound()

test('n. a Not sent row whose head is cut in a narrow box stays not_submitted across reads', async () => {
    const cols = 14
    const terminal = quietTerminal(WORKING)
    const harness = mirrorHarness(cols)
    const text = '/very/long/attachment/path/for-the-image.png please read it'
    const typed: string[] = []
    const draw = (draft: string): void => {
        harness.events.emit('output', ID, claudeScreen(boxRows(draft, cols - 2), cols))
    }
    draw('')
    const mirror = {
        screen: () => terminal.screen(),
        flush: async () => harness.mirror.flush(ID),
        lastOutputAt: () => terminal.lastOutputAt(),
        hasExited: () => false,
        showsAwaitingInput: () => false,
        inputBox: () => harness.mirror.inputBox(ID),
        codexInput: () => ({ typed: '' })
    }
    const deps: ConversationServiceDeps = {
        session: () => ({ cwd: '/w', cliSessionId: 'c1', cliToolName: 'claude' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror,
        hasTerminal: () => true,
        writeInput: () => undefined,
        type: async (_id, words) => {
            typed.push(words)
            draw(words)
            return false
        },
        onChange: () => undefined,
        agentProcess: async () => '4242'
    }
    const conversations = new ConversationService(deps)
    conversations.subscribe(ID)
    expect(await conversations.send(ID, text)).toEqual({ status: 'queued' })
    terminal.set(IDLE)
    await poll(conversations)
    expect(typed).toEqual([text])
    expect(harness.mirror.inputBox(ID)?.typed.includes(text.slice(0, 16))).toBe(false)
    const [row] = (await conversations.getConversation(ID)).unsent!
    expect(row.reason).toBe('not_submitted')
    for (let read = 0; read < 4; read++) {
        terminal.tick()
        await poll(conversations)
        expect((await conversations.getConversation(ID)).unsent?.map((item) => item.reason)).toEqual(['not_submitted'])
    }
    expect(typed).toEqual([text])
    conversations.unsubscribe(ID)
    harness.mirror.disposeAll()
})
