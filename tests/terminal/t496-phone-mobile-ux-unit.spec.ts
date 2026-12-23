import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { EventEmitter } from 'events'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { ROW_ANSWER_MAX, rowAnswerChoices, rowAnswerText } from '../../src/renderer/src/phone/rowAnswer'
import type { PromptMenu, PromptOption } from '../../src/shared/conversation'

/**
 * T496 — mobile-ux-1217, the parts without an app.
 *
 * 1. Terminal → Chat on a question screen carries nothing. The phone's capture showed «There is text you were writing
 *    in the terminal (more than one line)» after switching back to Chat on Claude Code 2.1.312's AskUserQuestion
 *    menu: the menu's rows were read as a draft in the input box. A question on screen is not a draft
 *    (the switch the other way already refuses it: placeDraftInTerminal → refused, awaiting_input).
 * 2. The choices a waiting row offers (rowAnswer.ts): a question's choices the Chat card answers with one tap, at most four.
 *    A permission (and a plan, a trust, a menu) stays with the card, which shows the command being allowed: one tap in a
 *    scrolling list must not allow a command unseen, or switch on auto mode.
 */

const COLS = 120
const ROWS = 30
const ASK_SCREEN = fs.readFileSync(path.join(__dirname, 'fixtures/prompts/claude-2.1.312-askuserquestion.txt'), 'utf8').replace(/\n$/, '').split('\n')
const PERMISSION_SCREEN = fs.readFileSync(path.join(__dirname, 'fixtures/prompts/claude-2.1.312-permission.txt'), 'utf8').replace(/\n$/, '').split('\n')

function fakeTerminals() {
    const events = new EventEmitter()
    return { events, getSize: () => ({ cols: COLS, rows: ROWS }), hasTerminal: () => true }
}

/** `cleared`: the screen Ctrl+U leaves (a real box empties; the mirror only sees the redraw) */
async function sessionShowing(lines: string[], cleared?: string[]) {
    const terminals = fakeTerminals()
    const mirror = new TerminalMirror(terminals as never)
    terminals.events.emit('created', 's1', COLS, ROWS)
    terminals.events.emit('output', 's1', lines.join('\r\n'))
    await mirror.flush('s1')
    const writes: string[] = []
    const service = new ConversationService({
        session: () => ({ cwd: '/w', cliSessionId: undefined, cliToolName: 'claude' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror,
        hasTerminal: () => true,
        writeInput: (_id, data) => {
            writes.push(data)
            if (data === '\x15' && cleared) terminals.events.emit('output', 's1', '\x1b[2J\x1b[H' + cleared.join('\r\n'))
        },
        type: async () => true,
        onChange: () => undefined
    })
    return { service, writes }
}

test.describe('T496 Terminal → Chat on a question screen', () => {
    test('AskUserQuestion (2.1.312): nothing moves, nothing is said, no key is pressed', async () => {
        const { service, writes } = await sessionShowing(ASK_SCREEN)
        expect(await service.takeTerminalDraft('s1')).toEqual({ status: 'empty' })
        expect(writes).toEqual([])
    })

    test('the permission question (2.1.312): the same', async () => {
        const { service, writes } = await sessionShowing(PERMISSION_SCREEN)
        expect(await service.takeTerminalDraft('s1')).toEqual({ status: 'empty' })
        expect(writes).toEqual([])
    })

    test('a draft in a plain input box still moves (the guard is the question, not the box)', async () => {
        const rule = '─'.repeat(COLS)
        const { service, writes } = await sessionShowing(['⏺ done', '', rule, '❯ left at the mac', rule, '  ? for shortcuts'], ['⏺ done', '', rule, '❯ ', rule, '  ? for shortcuts'])
        expect(await service.takeTerminalDraft('s1')).toEqual({ status: 'moved', text: 'left at the mac' })
        expect(writes).toEqual(['\x0b', '\x15'])
    })
})

const option = (index: number, label: string, extra: Partial<PromptOption> = {}): PromptOption => ({ index, number: index + 1, label, selected: index === 0, ...extra })
const menu = (options: PromptOption[], extra: Partial<PromptMenu> = {}): PromptMenu => ({
    agent: 'claude',
    kind: 'question',
    question: '어떤 색이 좋아?',
    context: [],
    options,
    multi: false,
    answerable: true,
    dialog: 'dialog-1',
    signature: 'sig-1',
    ...extra
})

test.describe('T496 the choices under a waiting row', () => {
    test('a question: every option but the typed one, in order', () => {
        const choices = rowAnswerChoices(menu([option(0, '빨강'), option(1, '파랑'), option(2, 'Type something.', { custom: true }), option(3, 'Chat about this')]))
        expect(choices.map((o) => o.index)).toEqual([0, 1, 3])
        expect(choices.map(rowAnswerText)).toEqual(['1. 빨강', '2. 파랑', '4. Chat about this'])
    })

    test('a permission, a plan, a folder trust or another menu is left to the card: it shows what is being allowed', () => {
        const plain = [option(0, 'Yes'), option(1, "Yes, and don't ask again"), option(2, 'No')]
        for (const kind of ['permission', 'plan', 'trust', 'menu', 'review'] as const) expect(rowAnswerChoices(menu(plain, { kind })), kind).toEqual([])
        const codex = menu([option(0, 'Yes, proceed'), option(1, 'No, and tell Codex what to do differently (esc)', { escape: true })], { agent: 'codex', kind: 'permission' })
        expect(rowAnswerChoices(codex)).toEqual([])
    })

    test('an unnumbered option says its label only', () => {
        expect(rowAnswerText({ index: 0, number: null, label: 'Submit answers', selected: true })).toBe('Submit answers')
    })

    test('nothing for what the card cannot answer in one tap', () => {
        const plain = [option(0, 'A'), option(1, 'B')]
        expect(rowAnswerChoices(null)).toEqual([])
        expect(rowAnswerChoices(menu(plain, { answerable: false }))).toEqual([])
        expect(rowAnswerChoices(menu(plain, { multi: true }))).toEqual([])
        expect(rowAnswerChoices(menu(plain, { steps: [{ label: 'Color', answered: false }, { label: 'Fruits', answered: false }] }))).toEqual([])
        expect(rowAnswerChoices(menu([option(0, 'Type something.', { custom: true })]))).toEqual([])
        const many = Array.from({ length: ROW_ANSWER_MAX + 1 }, (_, i) => option(i, `o${i}`))
        expect(rowAnswerChoices(menu(many))).toEqual([])
        // one tab (the single question's own title) is not a bar of several
        expect(rowAnswerChoices(menu(plain, { steps: [{ label: 'Color', answered: false }] }))).toHaveLength(2)
    })
})
