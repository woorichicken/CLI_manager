import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { readFileSync } from 'fs'
import { join } from 'path'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { screenShowsBusy } from '../../src/main/screenLines'

/**
 * T176 — Antigravity CLI (agy) screens, without Electron.
 *
 * The screens in fixtures/agy are copies of a real agy 1.5.16 session (recorded 2026-11-25 at
 * 110×36 in a scratch folder, Gemini 3.8 Flash low; the account and the folder are masked). Before
 * this, agy's working footer `esc to cancel` matched the Claude dialog pattern «Esc to cancel»: a
 * working agy read as waiting on the person, and the Control API refused its input (backlog 11-20 —
 * `clim open --agent agy` exited 3 while the screen showed work).
 */

const COLS = 110
const ROWS = 36

function fixture(name: string): string[] {
    return readFileSync(join(__dirname, 'fixtures', 'agy', `agy-1.5.16-${name}.txt`), 'utf8').replace(/\n$/, '').split('\n')
}

async function mirrorShowing(rows: string[]): Promise<TerminalMirror> {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: ROWS }), hasTerminal: () => true } as never)
    events.emit('created', 's1', COLS, ROWS)
    events.emit('output', 's1', rows.join('\r\n'))
    await mirror.flush('s1')
    return mirror
}

test.describe('T176 agy screens', () => {
    for (const name of ['working-generating', 'working-running']) {
        test(`${name}: busy, no question, the API does not see a waiting prompt`, async () => {
            const mirror = await mirrorShowing(fixture(name))
            expect(mirror.screenStatus('s1')).toEqual({ busy: true, question: null })
            expect(mirror.showsBusy('s1')).toBe(true)
            expect(mirror.showsAwaitingInput('s1')).toBe(false)
            expect(mirror.asksQuestion('s1')).toBe(false)
        })
    }

    for (const name of ['idle', 'idle-after-question']) {
        test(`${name}: neither busy nor waiting`, async () => {
            const mirror = await mirrorShowing(fixture(name))
            expect(mirror.screenStatus('s1')).toEqual({ busy: false, question: null })
            expect(mirror.showsAwaitingInput('s1')).toBe(false)
        })
    }

    test('question dialog: waiting, with the question line', async () => {
        const mirror = await mirrorShowing(fixture('question'))
        expect(mirror.screenStatus('s1')).toEqual({ busy: false, question: 'Question 1/1: Which color do you like?' })
        expect(mirror.showsAwaitingInput('s1')).toBe(true)
    })

    test('permission dialog: waiting', async () => {
        const mirror = await mirrorShowing(fixture('permission'))
        const status = mirror.screenStatus('s1')
        expect(status.busy).toBe(false)
        expect(status.question).toBe('Run this command?')
        expect(mirror.showsAwaitingInput('s1')).toBe(true)
    })

    test('folder trust dialog: waiting', async () => {
        const mirror = await mirrorShowing(fixture('trust'))
        expect(mirror.screenStatus('s1')).toEqual({ busy: false, question: 'Do you trust the contents of this project?' })
        expect(mirror.showsAwaitingInput('s1')).toBe(true)
    })

    test('the spinner alone, or the footer alone, is not work', () => {
        const working = fixture('working-generating')
        expect(screenShowsBusy(working)).toBe(true)
        // a shell with a braille progress row (npm) and no agy footer
        expect(screenShowsBusy(['$ pnpm install', '⠋ Resolving packages...'])).toBe(false)
        // a dialog keeps the footer but draws no spinner
        expect(screenShowsBusy(fixture('permission'))).toBe(false)
        // Claude's capitalised hint mid-row is not agy's footer
        expect(screenShowsBusy(['⡿ x', 'Enter to select · ↑/↓ to navigate · Esc to cancel'])).toBe(false)
    })

    test("the empty box's grey hint is not typed text; what is typed is (raw recordings)", async () => {
        // the bytes agy wrote, account and folder masked: the hint is SGR 90 (bright black), not dim
        const read = async (name: string) => {
            const events = new EventEmitter()
            const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: ROWS }), hasTerminal: () => true } as never)
            events.emit('created', 's1', COLS, ROWS)
            events.emit('output', 's1', readFileSync(join(__dirname, 'fixtures', 'agy', `agy-1.5.16-${name}.ansi`), 'utf8'))
            await mirror.flush('s1')
            return mirror.inputBox('s1')
        }
        expect((await read('idle'))?.typed).toBe('')
        expect((await read('typed'))?.typed).toBe('Reply with exactly one word: hi')
        expect((await read('answered'))?.typed).toBe('')
    })

    // recorded 2026-12-31 at 104×36 (agy 1.6.5, account and folder masked): `● [15:58:33] sleep 70 running` and one more
    // rule under the box, for as long as the command runs
    for (const [name, typed] of [['task', ''], ['task-typed', 'half a draft']] as const) {
        test(`${name}: the row of a running background command is not text in the input box`, async () => {
            const events = new EventEmitter()
            const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 104, rows: ROWS }), hasTerminal: () => true } as never)
            events.emit('created', 's1', 104, ROWS)
            events.emit('output', 's1', readFileSync(join(__dirname, 'fixtures', 'agy', `agy-1.6.5-${name}.ansi`), 'utf8'))
            await mirror.flush('s1')
            expect(mirror.inputBox('s1')?.typed).toBe(typed)
            expect(mirror.screenStatus('s1')).toEqual({ busy: false, question: null })
        })
    }

    test('several background commands: the box is still found, and an answer above it that lists choices is no question', async () => {
        const rule = '─'.repeat(COLS)
        const box = [rule, '>', rule]
        const tasks = ['  ● [15:58:33] sleep 70 running', '  ○ [15:59:43] pnpm test running', rule]
        const answer = ['  Do you want to proceed?', '  ❯ 1. Yes', '    2. No', '']
        const plain = await mirrorShowing([...answer, ...box, '? for shortcuts'])
        const mirror = await mirrorShowing([...answer, ...box, ...tasks, '? for shortcuts'])
        expect(mirror.inputBox('s1')?.typed).toBe('')
        expect(mirror.screenStatus('s1')).toEqual(plain.screenStatus('s1'))
        expect(mirror.showsAwaitingInput('s1')).toBe(plain.showsAwaitingInput('s1'))
    })

    test('a draft whose pasted rows look like an agy command under a rule is still a draft', async () => {
        const rule = '─'.repeat(COLS)
        const mirror = await mirrorShowing([rule, '>', `  ${'─'.repeat(20)}`, '  ● [12:34:56] broke', rule, '? for shortcuts'])
        expect(mirror.inputBox('s1')?.typed).toContain('[12:34:56] broke')
    })

    test('a draft that ends in a pasted rule, over a background command, is still a draft', async () => {
        const rule = '─'.repeat(COLS)
        const mirror = await mirrorShowing([rule, '> notes', `  ${'─'.repeat(20)}`, rule, '  ● [15:58:33] sleep 70 running', rule, '? for shortcuts'])
        expect(mirror.inputBox('s1')?.typed).toContain('notes')
    })

    test('rows between two rules that are not agy commands stay what the box holds', async () => {
        const rule = '─'.repeat(COLS)
        const mirror = await mirrorShowing([rule, '> old', rule, '> [15:58:33] is when it broke', rule, '? for shortcuts'])
        expect(mirror.inputBox('s1')?.typed).toBe('[15:58:33] is when it broke')
    })

    // herdr manifests/antigravity.toml (Apache-2.0, ee5bfb5) — its rules as cases: «some captures hold only
    // the two footer rows, so dialog rules must not require the question text», and the 1.1.28–1.2.16 hints
    for (const hint of ['↑/↓ Navigate · tab Amend · ctrl+g edit/expand command', '↑/↓ Navigate · tab Amend · f full diff', '↑/↓ Navigate · enter Select · esc Skip', '↑/↓ Navigate · enter Confirm']) {
        test(`herdr: a dialog captured as its two footer rows only is waiting — ${hint}`, async () => {
            const mirror = await mirrorShowing(['', `  ${hint}`, 'esc to cancel                                    auto · Gemini 3.8 Flash · low'])
            expect(mirror.screenStatus('s1').question).not.toBeNull()
            expect(mirror.showsAwaitingInput('s1')).toBe(true)
        })
    }

    test("agy's slash menu is no question", async () => {
        const rows = [...fixture('idle').slice(0, -3), '> /', '  /help   Show help', '  ↑/↓ Navigate · enter Select · tab Complete', '? for shortcuts']
        const mirror = await mirrorShowing(rows)
        expect(mirror.screenStatus('s1').question).toBeNull()
    })
})
