import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { TerminalMirror } from '../../src/main/TerminalMirror'

/**
 * T2135 — Claude Code 2.1.358 draws the decomposed letters (NFD) of a Mac file name composed (NFC): a prompt of two
 * rows that Stop put back in its box was not known as the one sent, and stayed in the terminal.
 */

const ID = 's1'
const COLS = 60
const RULE = '─'.repeat(COLS)
const HIDDEN_ABOVE = `${'─'.repeat(24)} ↑ 3 more ${'─'.repeat(24)}`
const ONE_ROW = '회사소개서 파일을 읽어 줘'
const TWO_ROWS = ['회사소개서와 사업계획서를 차례로 읽고 서로 다른', '숫자가 적힌 곳을 모두 찾아서 표로 정리해 주세요']
const CUT_NAME = ['이 파일을 읽어 줘 /Volumes/Work/reports/26/회사소개서와사', '업계획서와견적서와계약서초안.pdf']
const apart = (text: string): string => text.normalize('NFD')

async function stopped(rows: string[], returned: string, { agent = 'claude', top = RULE } = {}) {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: 24 }), hasTerminal: () => true } as never)
    events.emit('created', ID, COLS, 24)
    let box = [...rows]
    let keys = 0
    const draw = (): void => {
        const body = (box.length ? box : ['']).map((row, i) => `${i ? '  ' : '❯ '}${row}`)
        events.emit('output', ID, `\x1b[2J\x1b[H${[top, ...body, RULE].join('\r\n')}`)
    }
    draw()
    const chat = new ConversationService({
        session: () => ({ cliToolName: agent }), reader: { forget: () => undefined }, mirror, hasTerminal: () => true,
        writeInput: (_id: string, key: string) => {
            keys++
            if (key === '\x15') box = [...box.slice(0, -1), '']
            else if (key === '\x7f' && box.at(-1) === '') box = box.slice(0, -1)
            draw()
        },
        type: async () => true, onChange: () => undefined
    } as unknown as ConversationServiceDeps)
    const result = await chat.takeTerminalDraft(ID, undefined, returned)
    chat.forget(ID)
    mirror.disposeAll()
    return { result, keys, left: box.join(' ').trim() }
}

test.describe('T2135 a stopped prompt in decomposed letters comes back to the Chat as it was sent', () => {
    const cases: [name: string, rows: string[], sent: string][] = [
        ['one row', [ONE_ROW], ONE_ROW],
        ['two rows', TWO_ROWS, TWO_ROWS.join(' ')],
        ['two lines', TWO_ROWS, TWO_ROWS.join('\n')],
        ['a file name cut between rows', CUT_NAME, CUT_NAME.join('')]
    ]
    for (const [name, rows, sent] of cases) {
        test(name, async () => {
            expect(await stopped(rows, apart(sent))).toMatchObject({ result: { status: 'moved', text: apart(sent) }, left: '' })
        })
        test(`guard: ${name} in composed letters`, async () => {
            expect(await stopped(rows, sent)).toMatchObject({ result: { status: 'moved', text: sent }, left: '' })
        })
    }
})

test.describe('T2135 guards: what is not the sent prompt stays in the terminal', () => {
    const edited: [name: string, rows: string[]][] = [
        ['words added', [...TWO_ROWS, '그리고 이것도 봐 줘']],
        ['a word taken out', [TWO_ROWS[0], '숫자가 적힌 곳을 찾아서 표로 정리해 주세요']],
        ['one letter changed', [TWO_ROWS[0], TWO_ROWS[1].replace('표로', '포로')]]
    ]
    for (const [name, rows] of edited) {
        test(name, async () => {
            expect(await stopped(rows, apart(TWO_ROWS.join(' ')))).toEqual({ result: { status: 'left', reason: 'several_lines' }, keys: 0, left: rows.join(' ') })
        })
    }

    test('a screen that keeps the letters as sent', async () => {
        const sent = apart(TWO_ROWS.join(' '))
        expect(await stopped(TWO_ROWS.map(apart), sent)).toMatchObject({ result: { status: 'moved', text: sent }, left: '' })
    })

    for (const rows of [TWO_ROWS, [ONE_ROW]]) {
        for (const [letters, sent] of [['decomposed', apart(rows.join(' '))], ['composed', rows.join(' ')]]) {
            test(`${rows.length} rows that match under hidden ones, sent in ${letters} letters`, async () => {
                expect(await stopped(rows, sent, { top: HIDDEN_ABOVE })).toEqual({ result: { status: 'left', reason: 'several_lines' }, keys: 0, left: rows.join(' ') })
            })
        }
    }

    for (const agent of ['codex', 'opencode']) {
        test(`${agent}: nothing is taken`, async () => {
            expect(await stopped(TWO_ROWS, apart(TWO_ROWS.join(' ')), { agent })).toMatchObject({ result: { status: 'unsupported' }, keys: 0 })
        })
    }
})
