import { test, expect } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { opencodeAwaitsSecondEsc } from '../../src/main/screenLines'

// Real OpenCode 2.4.3 with Big Pickle, recorded at 110×36 on 2026-12-01 from isolated XDG
// directories. The ANSI captures preserve the cell colours; the scratch directory name is replaced.
const COLS = 110
const ROWS = 36
const ID = 'opencode-v2'

async function screen(name: string, kind: 'ansi' | 'txt' = 'ansi'): Promise<TerminalMirror> {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: ROWS }), hasTerminal: () => true } as never)
    events.emit('created', ID, COLS, ROWS)
    const fixture = readFileSync(join(__dirname, 'fixtures', 'opencode', `opencode-2.4.3-${name}.${kind}`), 'utf8')
    events.emit('output', ID, kind === 'txt' ? fixture.trimEnd().replaceAll('\n', '\r\n') : fixture)
    await mirror.flush(ID)
    return mirror
}

test('T220 v2 home hint leaves the input empty with and without colours', async () => {
    for (const kind of ['ansi', 'txt'] as const) {
        const mirror = await screen('idle-home', kind)
        expect(mirror.screenStatus(ID)).toEqual({ busy: false, question: null })
        expect(mirror.opencodeInput(ID)).toEqual({ typed: '', typedRows: 0, suggestion: '' })
        mirror.disposeAll()
    }
})

test('T220 v2 question replaces the composer and its history is idle after an answer', async () => {
    const question = await screen('question')
    expect(question.screenStatus(ID)).toEqual({ busy: false, question: 'Which colour do you prefer?' })
    expect(question.showsAwaitingInput(ID)).toBe(true)
    expect(question.opencodeInput(ID)).toBeNull()
    question.disposeAll()

    const answered = await screen('answered')
    expect(answered.screenStatus(ID)).toEqual({ busy: false, question: null })
    expect(answered.opencodeInput(ID)?.typed).toBe('')
    answered.disposeAll()
})

test('T220 v2 stays busy after one Esc and restores the draft after the second', async () => {
    for (const name of ['working', 'esc-again']) {
        const mirror = await screen(name)
        expect(mirror.screenStatus(ID)).toEqual({ busy: true, question: null })
        expect(mirror.showsAwaitingInput(ID)).toBe(false)
        expect(opencodeAwaitsSecondEsc(mirror.screen(ID))).toBe(name === 'esc-again')
        mirror.disposeAll()
    }
    const interrupted = await screen('interrupted')
    expect(interrupted.screenStatus(ID)).toEqual({ busy: false, question: null })
    expect(interrupted.opencodeInput(ID)).toEqual({
        typed: 'Run the bash tool using exactly sleep 20 and then say done.',
        typedRows: 1,
        suggestion: ''
    })
    interrupted.disposeAll()
})

test('T220 v2 typed draft is read as typed', async () => {
    const mirror = await screen('typed')
    expect(mirror.opencodeInput(ID)).toEqual({ typed: 'hello there', typedRows: 1, suggestion: '' })
    mirror.disposeAll()
})
