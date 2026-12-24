import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { buildShellPeek, maskStyledLines, restyle, SHELL_PEEK_LINES } from '../../src/main/shellPeek'
import { ANSI_COLORS, lineText, paletteColor, rgbColor, runStyle, TERMINAL_BACKGROUND, TERMINAL_FOREGROUND, type CellStyle, type StyledLine } from '../../src/shared/terminalStyle'
import { buildFeedbackTerminalContext } from '../../src/main/feedbackTerminalContext'
import { shellTailLines } from '../../src/renderer/src/utils/sessionPeek'

/**
 * T464 — 「터미널이면 터미널에 맞는 화면 나와야할듯함」 (fb-1212 260eb956), the parts without Electron.
 *
 * A shell beside the Board or the Map shows its last lines as its terminal drew them: colours (16, 256, 24-bit,
 * bold-bright, inverse, hidden) and marks read from a real TerminalMirror's cells, wrapped rows joined as the plain tail
 * joins them. Masking reads whole lines as the feedback report's tail does — a key drawn in two colours is masked, and a
 * line the mask changed loses its colours; rows the mask joins send every line plain. Expected colours are built from
 * xterm.js's palette formula here, not typed in.
 * Fails on the code before this change: `shellPeek`, `terminalStyle` and `styledLogicalTail` do not exist.
 */

const ID = 's1'

/** The coloured ends the mirror reads (all of a short line). */
const runsOf = (mirror: TerminalMirror, count: number): StyledLine[] => mirror.styledLogicalTail(ID, count).map(line => line.runs)
const ESC = '\x1b'

function fakeTerminals(cols = 60) {
    const events = new EventEmitter()
    return { events, getSize: () => ({ cols, rows: 20 }), hasTerminal: () => true }
}

async function mirrorWith(output: string, cols = 60): Promise<TerminalMirror> {
    const terminals = fakeTerminals(cols)
    const mirror = new TerminalMirror(terminals as never)
    terminals.events.emit('created', ID, cols, 20)
    terminals.events.emit('output', ID, output)
    await mirror.flush(ID)
    return mirror
}

const plainStyle = (patch: Partial<CellStyle> = {}): CellStyle => ({
    fg: { kind: 'default' }, bg: { kind: 'default' }, bold: false, italic: false, dim: false, underline: false, strike: false, inverse: false, invisible: false, ...patch
})

/** xterm.js's 256-colour table, written out from its definition. */
function expectedPalette(index: number): string {
    const hex = (v: number): string => v.toString(16).padStart(2, '0')
    if (index < 16) return ANSI_COLORS[index]
    if (index < 232) {
        const steps = [0, 95, 135, 175, 215, 255]
        const n = index - 16
        return `#${hex(steps[Math.floor(n / 36)])}${hex(steps[Math.floor(n / 6) % 6])}${hex(steps[n % 6])}`
    }
    const grey = 8 + (index - 232) * 10
    return `#${hex(grey)}${hex(grey)}${hex(grey)}`
}

test.describe('T464 a shell beside the Board or the Map keeps its colours (fb-1212 260eb956)', () => {
    test('the palette is xterm.js\'s: 16 colours, the 6×6×6 cube, 24 greys', () => {
        for (let i = 0; i < 256; i++) expect(paletteColor(i), `index ${i}`).toBe(expectedPalette(i))
        expect(rgbColor(0x12ab9f)).toBe('#12ab9f')
    })

    test('a cell style: bold brightens the first eight, inverse swaps, hidden takes the background', () => {
        expect(runStyle(plainStyle())).toEqual({})
        expect(runStyle(plainStyle({ fg: { kind: 'palette', index: 1 }, bold: true }))).toEqual({ fg: ANSI_COLORS[9], bold: true })
        expect(runStyle(plainStyle({ fg: { kind: 'palette', index: 9 }, bold: true }))).toEqual({ fg: ANSI_COLORS[9], bold: true })
        expect(runStyle(plainStyle({ inverse: true }))).toEqual({ fg: TERMINAL_BACKGROUND, bg: TERMINAL_FOREGROUND })
        expect(runStyle(plainStyle({ fg: { kind: 'rgb', value: 0x102030 }, bg: { kind: 'palette', index: 4 }, inverse: true })))
            .toEqual({ fg: ANSI_COLORS[4], bg: '#102030' })
        expect(runStyle(plainStyle({ bg: { kind: 'palette', index: 2 }, invisible: true }))).toEqual({ fg: ANSI_COLORS[2], bg: ANSI_COLORS[2] })
    })

    test('the mirror\'s cells come back as runs: colours, marks, text as the plain tail reads it', async () => {
        const mirror = await mirrorWith([
            `${ESC}[32muser@host${ESC}[0m ${ESC}[1;34m~/proj${ESC}[0m % ls`,
            `${ESC}[38;5;208morange${ESC}[0m ${ESC}[38;2;18;171;159mteal${ESC}[0m ${ESC}[7minv${ESC}[0m ${ESC}[2;3;4;9mmarks${ESC}[0m`,
            `${ESC}[41m red bg ${ESC}[0m   `,
            'plain 한글 wide',
            '',
            ''
        ].join('\r\n'))
        const lines = runsOf(mirror, 50)
        expect(lines.map(lineText)).toEqual(mirror.logicalTail(ID, 50).map((text, i) => (i === 2 ? lineText(lines[2]) : text)))
        expect(lines[0]).toEqual([
            { text: 'user@host', fg: ANSI_COLORS[2] },
            { text: ' ' },
            { text: '~/proj', fg: ANSI_COLORS[12], bold: true },
            { text: ' % ls' }
        ])
        expect(lines[1]).toEqual([
            { text: 'orange', fg: expectedPalette(208) },
            { text: ' ' },
            { text: 'teal', fg: '#12ab9f' },
            { text: ' ' },
            { text: 'inv', fg: TERMINAL_BACKGROUND, bg: TERMINAL_FOREGROUND },
            { text: ' ' },
            { text: 'marks', dim: true, italic: true, underline: true, strike: true }
        ])
        // a coloured background keeps its spaces; the plain spaces after it are trimmed
        expect(lines[2]).toEqual([{ text: ' red bg ', bg: ANSI_COLORS[1] }])
        // a wide character is one run character, not two
        expect(lineText(lines[3])).toBe('plain 한글 wide')
        expect(lines).toHaveLength(4)
    })

    test('rows the terminal wrapped are one line, as in the plain tail', async () => {
        const long = `${ESC}[33m${'y'.repeat(25)}${ESC}[0m${'n'.repeat(20)}`
        const mirror = await mirrorWith(long, 30)
        const lines = runsOf(mirror, 10)
        expect(lines).toEqual([[{ text: 'y'.repeat(25), fg: ANSI_COLORS[3] }, { text: 'n'.repeat(20) }]])
        expect(lines.map(lineText)).toEqual(mirror.logicalTail(ID, 10))
    })

    test('the last `count` lines, as the plain tail keeps them', async () => {
        const mirror = await mirrorWith(Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\r\n'))
        expect(runsOf(mirror, 5).map(lineText)).toEqual(mirror.logicalTail(ID, 5))
        expect(mirror.styledLogicalTail(ID, 5).map(l => l.text)).toEqual(mirror.logicalTail(ID, 5))
        expect(mirror.styledLogicalTail('nobody', 5)).toEqual([])
    })

    test('masking reads whole lines: a key in two colours is masked; what the mask wrote is plain, the rest keeps its colours', () => {
        const key = `sk-ant-api03-${'A'.repeat(40)}`
        const styled: StyledLine[] = [
            [{ text: '/Users/someone/work', fg: ANSI_COLORS[6] }],
            [{ text: 'ok ', fg: ANSI_COLORS[2] }, { text: 'line.' }],
            [{ text: 'TOKEN=', fg: ANSI_COLORS[3] }, { text: key.slice(0, 20), fg: ANSI_COLORS[1] }, { text: key.slice(20), fg: ANSI_COLORS[4] }]
        ]
        const out = maskStyledLines(styled, { homeDir: '/Users/someone', username: 'someone' })
        expect(out).toHaveLength(3)
        expect(out[0]).toEqual([{ text: '~' }, { text: '/work', fg: ANSI_COLORS[6] }])
        expect(out[1]).toEqual(styled[1])
        expect(out[2][0]).toEqual({ text: 'TOKEN=', fg: ANSI_COLORS[3] })
        expect(lineText(out[2])).toContain('[REDACTED]')
        for (const run of out[2]) if (run.text.includes('REDACTED')) expect(run.fg).toBeUndefined()
        expect(JSON.stringify(out)).not.toContain(key.slice(20, 40))
    })

    test('what leaves main is the masked text exactly, whatever the mask joined', async () => {
        const { maskSecretLines } = await import('../../src/main/maskSecrets')
        const key = `ghp_${'D'.repeat(36)}`
        const cases: StyledLine[][] = [
            [[{ text: 'a', fg: ANSI_COLORS[1] }], [{ text: `x ${key.slice(0, 10)}` }], [{ text: key.slice(10), fg: ANSI_COLORS[2] }], [{ text: 'b' }]],
            [[{ text: `${key.slice(0, 8)}` }], [{ text: `${key.slice(8)}`, fg: ANSI_COLORS[3] }], [{ text: `y ${key.slice(0, 12)}` }], [{ text: key.slice(12) }], [{ text: 'z', fg: ANSI_COLORS[4] }]],
            [[{ text: 'nothing to mask', fg: ANSI_COLORS[6] }]]
        ]
        for (const styled of cases) {
            const out = maskStyledLines(styled, {})
            expect(out.map(lineText)).toEqual(maskSecretLines(styled.map(lineText)).lines)
            expect(JSON.stringify(out)).not.toContain(key.slice(10, 30))
        }
    })

    test('the default prompt keeps its colours around the account and home the mask replaces (#358 review 3)', async () => {
        const { maskSecretLines } = await import('../../src/main/maskSecrets')
        const styled: StyledLine[] = [[
            { text: 'someone@MacBook-Pro', fg: ANSI_COLORS[2], bold: true },
            { text: ' ' },
            { text: '/Users/someone/projects/demo', fg: ANSI_COLORS[4] },
            { text: ' % ls' }
        ]]
        const mask = { homeDir: '/Users/someone', username: 'someone' }
        const out = maskStyledLines(styled, mask)
        expect(out.map(lineText)).toEqual(maskSecretLines(styled.map(lineText), mask).lines)
        expect(lineText(out[0])).not.toContain('someone')
        const run = (needle: string) => out[0].find(r => r.text.includes(needle))
        expect(run('MacBook-Pro')).toMatchObject({ fg: ANSI_COLORS[2], bold: true })
        expect(run('/projects/demo')).toMatchObject({ fg: ANSI_COLORS[4] })
    })

    test('a stretch shorter than three letters does not borrow a colour from the secret it hides', () => {
        const styled: StyledLine[] = [[{ text: 'TOKEN=', fg: ANSI_COLORS[3] }, { text: `sk-ant-api03-${'RED'.repeat(15)}`, fg: ANSI_COLORS[1] }]]
        const out = maskStyledLines(styled, {})
        for (const r of out[0]) if (r.fg === ANSI_COLORS[1]) expect(r.text.length).toBeGreaterThanOrEqual(3)
        expect(lineText(out[0])).toContain('[REDACTED]')
    })

    test('a line the mask changed is matched alone before any join: an empty row after it stays its own (#358 review 2nd B)', async () => {
        const { maskSecretLines } = await import('../../src/main/maskSecrets')
        const key = `sk-ant-api03-${'B'.repeat(48)}`
        const styled: StyledLine[] = [
            [{ text: 'TOKEN=', fg: ANSI_COLORS[3] }, { text: `ghp_${'E'.repeat(36)}` }],
            [],
            [{ text: `export KEY=${key.slice(0, 30)}`, fg: ANSI_COLORS[3] }],
            [{ text: key.slice(30), fg: ANSI_COLORS[4] }],
            [{ text: '$ after.', fg: ANSI_COLORS[5] }]
        ]
        const expected = maskSecretLines(styled.map(lineText), {}).lines
        const out = maskStyledLines(styled, {})
        expect(out.map(lineText)).toEqual(expected)
        expect(out[1]).toEqual([])
        expect(out[0][0]).toEqual({ text: 'TOKEN=', fg: ANSI_COLORS[3] })
        expect(out[out.length - 1]).toEqual(styled[4])
    })

    test('a changed line right before joined rows: every line lands on its own row (#358 review 2)', async () => {
        const { maskSecretLines } = await import('../../src/main/maskSecrets')
        const key = `sk-ant-api03-${'B'.repeat(48)}`
        const other = `ghp_${'E'.repeat(36)}`
        const styled: StyledLine[] = [
            [{ text: 'TOKEN=', fg: ANSI_COLORS[3] }, { text: `${other} done.` }],
            [{ text: `export KEY=${key.slice(0, 30)}`, fg: ANSI_COLORS[3] }],
            [{ text: key.slice(30), fg: ANSI_COLORS[4] }],
            [{ text: '$ cd ', fg: ANSI_COLORS[5] }, { text: '/Users/someone/proj', fg: ANSI_COLORS[6] }]
        ]
        const mask = { homeDir: '/Users/someone', username: 'someone' }
        const expected = maskSecretLines(styled.map(lineText), mask).lines
        expect(expected).toHaveLength(3)
        const out = maskStyledLines(styled, mask)
        expect(out.map(lineText)).toEqual(expected)
        // the first line is restyled from itself, the last from the last — not from a neighbour
        expect(out[0][0]).toEqual({ text: 'TOKEN=', fg: ANSI_COLORS[3] })
        expect(out[1]).toHaveLength(1)
        expect(out[2].find(r => r.text.includes('/proj'))).toMatchObject({ fg: ANSI_COLORS[6] })
        expect(out[2][0]).toEqual({ text: '$ cd ', fg: ANSI_COLORS[5] })
    })

    test('a line wrapped over many rows: whole text for the mask, colours only for its end (#358 review 1)', async () => {
        const words = Array.from({ length: 4000 }, (_, i) => `w${i}`).join(' ')
        const mirror = await mirrorWith(`${ESC}[32m${words}${ESC}[0m`, 50)
        const [read] = mirror.styledLogicalTail(ID, 5)
        expect(read.text).toBe(words)
        expect(lineText(read.runs).length).toBeGreaterThanOrEqual(4096)
        expect(lineText(read.runs).length).toBeLessThanOrEqual(4096 + 2 * 50)
        expect(words.endsWith(lineText(read.runs))).toBe(true)
        expect(read.runs[0].fg).toBe(ANSI_COLORS[2])
        const [shown] = (await buildShellPeek(ID, { mirror, mask: {} })).lines
        expect(shown[0]).toEqual({ text: '…', dim: true })
        expect(Array.from(lineText(shown)).length).toBe(4096 + 1)
        expect(words.endsWith(lineText(shown).slice(1))).toBe(true)
        expect(shown[1].fg).toBe(ANSI_COLORS[2])
    })

    test('a long line is masked whole before it is cut: a key name before the cut still hides the value after it (#358 review 2nd A)', async () => {
        const cols = 50
        const length = 6000
        /** Where the code before this review cut a line this long: the start of its last ceil(4096 / cols) rows. */
        const cut = (Math.ceil(length / cols) - Math.ceil(4096 / cols)) * cols
        const lineWith = (secret: string, keyStartsBeforeCut: number): string => {
            const front = `${'a '.repeat(Math.floor((cut - keyStartsBeforeCut) / 2))}`.padEnd(cut - keyStartsBeforeCut, ' ')
            const rest = length - front.length - secret.length
            return front + secret + ' b'.repeat(Math.ceil(rest / 2)).slice(0, rest)
        }
        const token = 'Q7xkP2mZ9wLr4TbN8vYc1HsJ6dFg3QeA5uKi0oPl'
        const cases: Array<[string, string, number]> = [
            ['password: hunter2-T464-value', 'hunter2-T464-value', 4],
            ['DB_PASSWORD=hunter2-T464-value', 'hunter2-T464-value', 5],
            [`Authorization: Bearer ${token}`, token, 3],
            [`Authorization: Bearer ${token}`, token, 18]
        ]
        for (const [secret, value, before] of cases) {
            const line = lineWith(secret, before)
            expect(line).toHaveLength(length)
            const { maskSecretLines } = await import('../../src/main/maskSecrets')
            expect(maskSecretLines([line]).lines[0], `${secret} is masked on the whole line`).not.toContain(value)
            const mirror = await mirrorWith(line, cols)
            const peek = await buildShellPeek(ID, { mirror, mask: {} })
            expect(JSON.stringify(peek), `${secret} cut ${before} letters into its key`).not.toContain(value)
        }
    })

    test('a changed line too long to compare is plain before anything is built per letter (#358 review 3rd C)', () => {
        let opened = 0
        const run = (text: string) => new Proxy({ text, fg: ANSI_COLORS[2] }, { ownKeys: (target) => (opened++, Reflect.ownKeys(target)) })
        const line: StyledLine = Array.from({ length: 2000 }, () => run('word '))
        const text = lineText(line).replace('word', '[REDACTED]')
        expect(restyle(line, text)).toEqual([{ text }])
        expect(opened).toBe(0)
        // a short changed line is still compared
        expect(restyle([run('TOKEN=abc def')], 'TOKEN=[REDACTED] def')[0]).toMatchObject({ text: 'TOKEN=', fg: ANSI_COLORS[2] })
    })

    test('a long line with no secret name is masked in linear time (#358 review 3rd D)', async () => {
        const { maskSecretLines } = await import('../../src/main/maskSecrets')
        const line = '1.'.repeat(100_000)
        let started = performance.now()
        expect(maskSecretLines([line], { joinLines: false }).lines[0]).toBe(line)
        const withoutName = performance.now() - started
        expect(withoutName).toBeLessThan(1000)
        // a secret name in the line still masks what follows it
        expect(maskSecretLines([`${'1.'.repeat(1000)} password=hunter2-T464`], { joinLines: false }).lines[0]).toBe(`${'1.'.repeat(1000)} password=[REDACTED]`)
        started = performance.now()
        maskSecretLines([`token ${'1.'.repeat(10_000)}`], { joinLines: false })
        console.log(`T464 mask '1.'×100000 without a name: ${withoutName.toFixed(0)}ms · with 'token' in front, '1.'×10000: ${(performance.now() - started).toFixed(0)}ms`)
    })

    test('a huge word with no space shows its end; the read stops at its letter budget', async () => {
        const mirror = await mirrorWith('x'.repeat(20000), 50)
        const [shown] = (await buildShellPeek(ID, { mirror, mask: {} })).lines
        expect(lineText(shown)).toBe(`…${'x'.repeat(4096)}`)
    })

    test('one read stops at its cell budget even when every line is long', async () => {
        const long = (i: number): string => `${i} ${'y '.repeat(3000)}`
        const mirror = await mirrorWith(Array.from({ length: 60 }, (_, i) => long(i)).join('\r\n'), 100)
        const lines = runsOf(mirror, 200)
        const cells = lines.reduce((sum, l) => sum + lineText(l).length, 0)
        expect(cells).toBeLessThanOrEqual(65536 + 4096)
        expect(lines.length).toBeLessThan(60)
    })

    test('rows the mask joins come back as one plain line, the lines around them keep their colours', () => {
        const key = `sk-ant-api03-${'B'.repeat(48)}`
        const styled: StyledLine[] = [
            [{ text: 'before.', fg: ANSI_COLORS[2] }],
            [{ text: `export KEY=${key.slice(0, 30)}`, fg: ANSI_COLORS[3] }],
            [{ text: key.slice(30), fg: ANSI_COLORS[4] }]
        ]
        styled.push([{ text: '$ after.', fg: ANSI_COLORS[5] }])
        const out = maskStyledLines(styled, {})
        expect(out).toHaveLength(3)
        expect(out[0]).toEqual(styled[0])
        expect(out[1]).toHaveLength(1)
        expect(out[1][0].fg).toBeUndefined()
        expect(lineText(out[1])).toContain('[REDACTED]')
        expect(out[2]).toEqual(styled[3])
        expect(JSON.stringify(out)).not.toContain(key.slice(30))
    })

    test('buildShellPeek: flushed, masked, at most SHELL_PEEK_LINES; a bad id or an unknown session gives nothing', async () => {
        const mirror = await mirrorWith([...Array.from({ length: SHELL_PEEK_LINES + 20 }, (_, i) => `row ${i}`), `${ESC}[31mTOKEN=sk-ant-api03-${'C'.repeat(40)}${ESC}[0m`].join('\r\n'), 80)
        const peek = await buildShellPeek(ID, { mirror, mask: {} })
        expect(peek.lines.length).toBeLessThanOrEqual(SHELL_PEEK_LINES)
        expect(lineText(peek.lines[peek.lines.length - 1])).toContain('[REDACTED]')
        expect(JSON.stringify(peek)).not.toContain('C'.repeat(40))
        expect(await buildShellPeek('nobody', { mirror, mask: {} })).toEqual({ lines: [] })
        expect(await buildShellPeek(42, { mirror, mask: {} })).toEqual({ lines: [] })
        expect(await buildShellPeek('x'.repeat(200), { mirror, mask: {} })).toEqual({ lines: [] })
    })

    test('the panel keeps the last 40 non-blank-ended lines of styled lines too', () => {
        const lines: StyledLine[] = [...Array.from({ length: 50 }, (_, i) => [{ text: `l${i}` }]), [{ text: '   ' }], []]
        const tail = shellTailLines(lines)
        expect(tail).toHaveLength(40)
        expect(lineText(tail[0])).toBe('l10')
        expect(lineText(tail[tail.length - 1])).toBe('l49')
    })

    test('reading the last 200 lines × 200 columns of a full mirror stays cheap', async () => {
        const row = (i: number): string => `${ESC}[3${i % 8}m${'x'.repeat(90)}${ESC}[0m ${ESC}[1m${'y'.repeat(100)}${ESC}[0m`
        const mirror = await mirrorWith(Array.from({ length: 2200 }, (_, i) => row(i)).join('\r\n'), 200)
        expect(mirror.lineCount(ID)).toBeGreaterThan(1900)
        const times: number[] = []
        for (let i = 0; i < 9; i++) {
            const start = performance.now()
            await buildShellPeek(ID, { mirror, mask: {} })
            times.push(performance.now() - start)
        }
        times.sort((a, b) => a - b)
        console.log(`T464 shell peek 200×200 of ${mirror.lineCount(ID)} rows: median ${times[4].toFixed(2)}ms, min ${times[0].toFixed(2)}ms`)
        expect(times[4]).toBeLessThan(100)

        // every line a prompt the mask rewrites (account and home), compared letter by letter
        const prompt = (i: number): string => `${ESC}[1;32msomeone@MacBook-Pro${ESC}[0m ${ESC}[34m/Users/someone/projects/${'deep/'.repeat(20)}${i}${ESC}[0m % ls`
        const prompts = await mirrorWith(Array.from({ length: 2200 }, (_, i) => prompt(i)).join('\r\n'), 200)
        const masked: number[] = []
        for (let i = 0; i < 9; i++) {
            const start = performance.now()
            await buildShellPeek(ID, { mirror: prompts, mask: { homeDir: '/Users/someone', username: 'someone' } })
            masked.push(performance.now() - start)
        }
        masked.sort((a, b) => a - b)
        console.log(`T464 shell peek, 200 masked prompts: median ${masked[4].toFixed(2)}ms`)
        expect(masked[4]).toBeLessThan(100)
    })
})

test.describe('T464 the lines shown start inside a private key', () => {
    const BODY = Array.from({ length: 30 }, (_, row) => `${row}`.padStart(2, '0').repeat(32))
    const KEY = ['-----BEGIN ' + 'RSA PRIVATE KEY-----', ...BODY, '-----END RSA PRIVATE KEY-----']
    const after = Array.from({ length: SHELL_PEEK_LINES - 10 }, (_, row) => `after ${row}.`)

    test('its rest is hidden and what follows it is not, beside the Board and in a report', async () => {
        const mirror = await mirrorWith([...KEY, ...after].join('\r\n'), 100)
        const peek = (await buildShellPeek(ID, { mirror, mask: {} })).lines.map(lineText)
        const report = await buildFeedbackTerminalContext(ID, {
            terminals: { hasTerminal: () => true } as never, mirror, log: { events: () => [], appEvents: () => [] } as never, agentStatus: () => null, mask: {}
        })
        for (const lines of [peek, report.terminal!.recentLines]) {
            expect(lines).toHaveLength(SHELL_PEEK_LINES)
            for (const row of BODY) expect(lines.join('\n')).not.toContain(row)
            expect(lines.filter((line) => line.startsWith('after '))).toEqual(after)
        }
    })

    test('a first line alone, before what is shown, hides none of it', async () => {
        const words = Array.from({ length: SHELL_PEEK_LINES + 50 }, (_, row) => `line ${row}.`)
        const mirror = await mirrorWith([`notes.md: ${KEY[0]}`, ...words].join('\r\n'), 100)
        expect((await buildShellPeek(ID, { mirror, mask: {} })).lines.map(lineText)).toEqual(words.slice(-SHELL_PEEK_LINES))
    })
})
