import './fixtures/memory-local-storage'
import { EventEmitter } from 'node:events'
import { expect, test } from '@playwright/test'
import { ConversationService } from '../../src/main/ConversationService'
import { answerSteps, KEYS, readPrompt } from '../../src/main/promptScreen'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { answersOnCard } from '../../src/renderer/src/utils/work'
import { rowAnswerChoices } from '../../src/renderer/src/phone/rowAnswer'
import { quickApprovalOptions } from '../../src/renderer/src/components/ChatView/quickApprovals'

/**
 * T2079 — Codex's usage-limit menu as a card in the Chat. The rows are those of a real 0.171 screen (T160) and of
 * Codex's own snapshot of this menu at 80 columns; the two narrower ones follow its public source (0.178).
 */

const TITLE = '  Approaching rate limits'
const ASKS = '  Switch to gpt-6-luna for lower credit usage?'
const KEYS_ROW = '  enter select · esc back'
const CHEAP = 'Fast and affordable model for easier tasks.'
const HIDE = 'Hide future rate limit reminders about switching models'
const LABELS = ['Switch to gpt-6-luna', 'Keep current model', 'Keep current model (never show again)']
const TALK = ['› Register it and report back', '', '• Registered. The report is in.', '']

/** The option rows of a wide pane with the cursor on `at`. */
const rows = (at = 0, labels = LABELS): string[] => labels.map((label, index) =>
    `${index === at ? '›' : ' '} ${index + 1}. ${label.padEnd(39)}${[CHEAP, '', HIDE][index]}`.trimEnd())
const wide = (at = 0, labels = LABELS): string[] => [...TALK, '', TITLE, ASKS, '', '', ...rows(at, labels), '', KEYS_ROW]
const at80 = [...TALK, TITLE, ASKS, '', '',
    '› 1. Switch to gpt-6-luna                   Fast and affordable model for easier',
    '                                            tasks.',
    '  2. Keep current model',
    '  3. Keep current model (never show again)  Hide future rate limit reminders',
    '                                            about switching models',
    '', KEYS_ROW]
const at60 = [...TALK, TITLE, ASKS, '', '', '› 1. Switch to gpt-6-luna', '  2. Keep current model', '  3. Keep current model (never show again)', '', KEYS_ROW]
const at36 = [...TALK, TITLE, '  Switch to gpt-6-luna for lower', '  credit usage?', '', '', '› 1. Switch to gpt-6-luna', '  2. Keep current model', '  3. Keep current model (never show', '     again)', '', KEYS_ROW]

const read = (screen: string[]) => readPrompt(screen, 'codex')

test.describe('T2079 the menu as a card', () => {
    for (const [name, screen, described] of [['wide', wide(), true], ['80 columns', at80, true], ['60 columns', at60, false], ['36 columns', at36, false]] as const) {
        test(`${name}: title, question, three options and Cancel`, () => {
            const menu = read([...screen])!
            expect(menu).toMatchObject({ agent: 'codex', kind: 'menu', question: ASKS.trim(), context: [TITLE.trim()], answerable: true, multi: false })
            expect(menu.options.map((option) => [option.number, option.label, option.description, option.selected])).toEqual([
                [1, LABELS[0], described ? CHEAP : undefined, true],
                [2, LABELS[1], undefined, false],
                [3, LABELS[2], described ? HIDE : undefined, false],
                [null, 'Cancel', undefined, false]
            ])
        })
    }

    test('without the blank rows, as 0.171 was recorded', () => {
        expect(read(wide().filter(Boolean))?.options).toHaveLength(4)
    })

    test('each option from each place of the cursor: arrows to it, then Enter; Cancel is Esc alone', () => {
        for (const from of [0, 1, 2]) {
            const menu = read(wide(from))!
            for (const to of [0, 1, 2]) {
                const move = { key: to > from ? KEYS.down : KEYS.up }
                expect(answerSteps(menu, { signature: menu.signature, optionIndex: to })).toEqual([...Array(Math.abs(to - from)).fill(move), { key: KEYS.enter }])
            }
            expect(answerSteps(menu, { signature: menu.signature, optionIndex: 3 })).toEqual([{ key: KEYS.esc }])
        }
    })

    test('another model or another highlighted row is not the card the person saw', () => {
        const other = wide(0, ['Switch to gpt-6-mini', ...LABELS.slice(1)]).map((row) => row.replace('Switch to gpt-6-luna for', 'Switch to gpt-6-mini for'))
        expect(new Set([read(wide())!.signature, read(wide(1))!.signature, read(other)!.signature]).size).toBe(3)
    })

    test('it is answered in the Chat only: no buttons on Work, on a phone row, or as a quick approval', () => {
        const menu = read(wide())!
        expect(answersOnCard(menu)).toBe(false)
        expect(rowAnswerChoices(menu)).toEqual([])
        expect(quickApprovalOptions(menu)).toBeNull()
    })
})

test.describe('T2079 no card when it is not surely that menu', () => {
    const without = (row: string): string[] => wide().filter((line) => line !== row)
    const cases: Record<string, string[]> = {
        'an answer quoting it over the composer': [...wide().map((row) => `  ${row}`), '', '› Ask Codex to do anything', '', '  GPT-6-Sol medium · ~/work'],
        'an answer quoting it, last on the screen': wide().map((row) => `  ${row}`),
        'an answer quoting it whose key row reads like the real one': [...wide().slice(0, -1).map((row) => `  ${row}`), KEYS_ROW],
        'a row drawn under it': [...wide(), '• Model changed to gpt-6-luna'],
        'a shell prompt under it': [...wide(), '$ '],
        'two options': wide().filter((row) => !row.includes('never show again')),
        'the first options scrolled off': wide().filter((row) => !row.includes('1. Switch')),
        'a fourth option': [...wide().slice(0, -2), '  4. Switch account', '', KEYS_ROW],
        'other words on an option': wide(0, [LABELS[0], 'Keep the model', LABELS[2]]),
        'the option names another model than the question': wide(0, ['Switch to gpt-6-mini', ...LABELS.slice(1)]),
        'a label cut by the pane': wide(0, [LABELS[0], LABELS[1], 'Keep current model (never s…']),
        'no highlighted option': wide(-1),
        'two highlighted options': wide().map((row) => row.replace('  2. ', '› 2. ')),
        'other keys in its last row': [...wide().slice(0, -1), '  ctrl+j select · esc back'],
        'no title': without(TITLE),
        'no question': without(ASKS),
        'a line between its options': wide().flatMap((row) => (row.includes('2. Keep') ? [row, '  Uses fewer credits'] : [row])),
        'the recovery notice Codex puts in its place': [...TALK, '  You’re no longer close to your usage limit.', '  Dismissing in 4 seconds…', '', '› 1. Dismiss', '', KEYS_ROW]
    }
    for (const [name, screen] of Object.entries(cases)) test(name, () => expect(read(screen)).toBeNull())

    test('not even one asking what the conversation above it asked', () => {
        const asked = ['• Do you want to proceed?', '', ...cases['two options']]
        expect(read(asked)).toBeNull()
    })

    test('Codex’s other menus stay without one', () => {
        expect(read(['  Select Model and Effort', '', '› 1. gpt-6-sol (current)  Latest frontier model.', '  2. gpt-6-luna           Fast and affordable model.', '', KEYS_ROW])).toBeNull()
        expect(read(['  Select Reasoning Level for GPT-6-Sol', '  1. Low               Fast responses', '› 2. Medium (default)  Balances speed', '  enter default · s session · esc back'])).toBeNull()
        expect(read(['  ✨ Update available! 0.171.0 -> 0.178.0', '', '› 1. Update now', '  2. Skip', '  3. Skip until next version', '', '  enter continue · esc skip'])).toBeNull()
    })

    test('a Claude screen showing the same rows', () => expect(readPrompt(wide(), 'claude')).toBeNull())
})

/** Codex's list as its source has it: the arrows go round the three, Enter picks, Esc closes. `onKey` may change the screen first. */
async function codex(onKey: (key: string, keys: string[]) => string[] | null = () => null) {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 110, rows: 40 }), hasTerminal: () => true } as never)
    const show = (screen: string[]): void => void events.emit('output', 's1', `\x1b[2J\x1b[H${screen.join('\r\n')}`)
    events.emit('created', 's1', 110, 40)
    const idle = [...TALK, '› Ask Codex to do anything', '', '  GPT-6-Sol medium · ~/work']
    let at = 0
    let chosen: string | null = null
    const keys: string[] = []
    const service = new ConversationService({
        session: () => ({ cwd: '/w', cliSessionId: 'c1', cliToolName: 'codex' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror,
        hasTerminal: () => true,
        attachedPty: () => 'pty',
        writeInput: (_id: string, key: string) => {
            keys.push(key)
            const instead = onKey(key, keys)
            if (instead) show(instead)
            else if (key === KEYS.down || key === KEYS.up) show(wide((at = (at + (key === KEYS.down ? 1 : 2)) % 3)))
            else {
                chosen = key === KEYS.esc ? 'esc' : key === KEYS.enter ? LABELS[at] : `typed ${key}`
                show(idle)
            }
            return true
        },
        type: async () => {
            throw new Error('nothing may be typed over the menu')
        },
        onChange: () => undefined,
        agentProcess: async () => '4242'
    } as never)
    show(wide())
    await mirror.flush('s1')
    const card = async () => (await service.getConversation('s1')).prompt
    return { service, show, keys, card, chosen: () => chosen, flush: () => mirror.flush('s1') }
}

test.describe('T2079 answering it', () => {
    for (const [index, result] of [...LABELS, 'esc'].entries()) {
        test(`the card's «${index < 3 ? LABELS[index] : 'Cancel'}» does that and nothing else`, async () => {
            const session = await codex()
            const card = (await session.card())!
            expect(await session.service.answerPrompt('s1', { signature: card.signature, optionIndex: index })).toEqual({ status: 'answered' })
            expect(session.chosen()).toBe(result)
            expect(session.keys).toEqual(index === 3 ? [KEYS.esc] : [...Array(index).fill(KEYS.down), KEYS.enter])
            await session.flush()
            expect(await session.card()).toBeNull()
        })
    }

    test('reading the card, watching it and a message from the Chat press no key', async () => {
        const session = await codex()
        for (let i = 0; i < 3; i++) await session.card()
        expect(await session.service.send('s1', 'go on')).toMatchObject({ status: 'rejected', reason: 'awaiting_input' })
        expect(session.keys).toEqual([])
    })

    test('the highlight moved in the terminal since: no key', async () => {
        const session = await codex()
        const card = (await session.card())!
        session.show(wide(2))
        expect(await session.service.answerPrompt('s1', { signature: card.signature, optionIndex: 0 })).toMatchObject({ status: 'rejected', reason: 'prompt_changed' })
        expect(session.keys).toEqual([])
    })

    for (const [name, next] of [
        ['Codex’s own notice', ['  You’re no longer close to your usage limit.', '  Dismissing in 5 seconds…', '', '› 1. Dismiss', '', KEYS_ROW]],
        ['the menu for another model', wide(1, ['Switch to gpt-6-mini', ...LABELS.slice(1)]).map((row) => row.replace('luna for', 'mini for'))],
        ['a highlight that went elsewhere', wide(2)]
    ] as const) {
        test(`${name} in its place after the arrow: no Enter`, async () => {
            const session = await codex((key) => (key === KEYS.down ? [...next] : null))
            const card = (await session.card())!
            expect(await session.service.answerPrompt('s1', { signature: card.signature, optionIndex: 1 })).toMatchObject({ status: 'rejected', reason: 'prompt_changed' })
            expect(session.keys).toEqual([KEYS.down])
            expect(session.chosen()).toBeNull()
        })
    }
})
