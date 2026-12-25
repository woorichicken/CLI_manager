import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import type { ConversationSnapshot } from '../../src/shared/conversation'
import { ClaudeSessionSync } from '../../src/main/ClaudeSessionSync'
import { isPartOf, readPlanFile } from '../../src/main/planFile'
import { answerSteps, asksToProceed, readPrompt, withPlanText } from '../../src/main/promptScreen'
import { maskSnapshot } from '../../src/main/phone/phoneApi'
import { maskSecretLines } from '../../src/main/maskSecrets'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'

/**
 * T1420 — Claude Code's plan approval: the card shows the plan it asks about, and an answer goes to that plan only.
 * Screens recorded from Claude Code 2.1.358 (2026-12-25; two plans of one conversation, inline and fullscreen, at 100,
 * 60 and 44 columns; folders and ids masked at their length). `long`: a plan of about 100 lines. `rich`: Markdown with a
 * table, a link, a code block and a quote; its file is beside it. `typed-list`: a numbered list typed as feedback.
 */

const RECORDED = path.join(__dirname, 'fixtures', 'prompts', 'claude-2.1.358-plan')
const recorded = (name: string): string[] => fs.readFileSync(path.join(RECORDED, `${name}.txt`), 'utf8').replace(/\n$/, '').split('\n')
const menuOf = (screen: string[]) => readPrompt(screen, 'claude')!
const LAYOUTS = ['inline', 'fullscreen'] as const
const LONG = ['inline-long-100', 'inline-long-44', 'fullscreen-long-100', 'fullscreen-long-44', 'fullscreen-long-scrolled-100']
/** the conversation the recorded hint rows end with, and its plan's file */
const CONVERSATION = '00000000-0000-0000-0000-000000000000'
const fileOf = (name: string): string => {
    const end = menuOf(recorded(name)).plan!.fileNameEnd!
    return end.endsWith(`-${CONVERSATION}.md`) ? `an-${end}` : `a-plan-of-${CONVERSATION}.md`
}
const [DOWN, ENTER] = ['\x1b[B', '\r']

for (const layout of LAYOUTS) {
    for (const width of [100, 60, 44]) {
        test.describe(`T1420 ${layout}, ${width} columns`, () => {
            const hello = recorded(`${layout}-hello-${width}`)
            const bye = recorded(`${layout}-bye-${width}`)
            // Claude says a row is out of sight (the dialog's own edge): the plan is then read from its file
            const cut = layout === 'inline' && width === 44

            test('the card shows the plan, and nothing drawn around it', () => {
                const menu = menuOf(hello)
                expect([menu.kind, menu.question, menu.answerable]).toEqual(['plan', 'Would you like to proceed?', !cut])
                expect(withPlanText(menu, null).answerable).toBe(!cut)
                expect(menu.context[0]).toMatch(/^Plan: create and (check|verify) hello\.txt$/)
                expect(menu.context.at(-1)).toBe('The read in step 2 shows hi.')
                expect(menu.context.join('\n')).not.toMatch(/Ready to code|Here is Claude|Would you like|to preview|[▔╌─]{3}/)
            })

            test('another plan is another question', () => {
                expect(menuOf(bye).context[0]).toMatch(/bye\.txt$/)
                expect(menuOf(bye).signature).not.toBe(menuOf(hello).signature)
                expect(menuOf([...hello]).signature).toBe(menuOf(hello).signature)
            })

            test('a plan that differs in one word is another question', () => {
                const changed = hello.map((row) => row.replace('shows hi.', 'shows ho.'))
                expect(changed).not.toEqual(hello)
                expect(menuOf(changed).signature).not.toBe(menuOf(hello).signature)
            })

            test('«Tell Claude what to change» takes words', () => {
                const menu = withPlanText(menuOf(hello), menuOf(hello).plan!.rows.map((row) => row.trim()).join('\n\n'))
                expect(menu.options.map((option) => [option.label, option.custom ?? false])).toEqual([
                    ['Yes, and use auto mode', false],
                    ['Yes, manually approve edits', false],
                    ['Tell Claude what to change', true]
                ])
                expect(answerSteps(menu, { signature: menu.signature, customText: 'name it third.txt' })).toEqual([{ key: DOWN }, { key: DOWN }, { text: 'name it third.txt' }, { key: ENTER }])
            })
        })
    }
}

const planFileOf = (name: string): string => fs.readFileSync(path.join(RECORDED, `${name}.md`), 'utf8')
const HIDDEN = '99. A step scrolled away'
/** What a plan's file could hold for the long screens: a line for every row they show, and one they do not. */
const fileShowing = (name: string, hidden = HIDDEN): string => {
    const { rows, last } = menuOf(recorded(name)).plan!
    const seen = rows.map((row) => row.trim())
    return (last ? [hidden, ...seen] : [...seen, hidden]).join('\n\n')
}

test.describe('T1420 a plan longer than the screen', () => {
    for (const name of LONG) {
        test(`${name}: read as a plan, not answered from what is on screen alone`, () => {
            const menu = menuOf(recorded(name))
            expect([menu.kind, menu.answerable, menu.plan?.whole]).toEqual(['plan', false, false])
            expect(menu.plan?.fileNameEnd).toMatch(/0{8}\.md$/)
            expect(menu.context.join('\n')).not.toMatch(/[↑↓]/)

            const unread = withPlanText(menu, null)
            expect([unread.answerable, 'plan' in unread, unread.context.at(-1)]).toEqual([false, false, expect.stringContaining('could not be checked')])
        })
    }

    test('given its text, the card shows all of it and names that text', () => {
        const menu = menuOf(recorded('inline-long-100'))
        const file = fileShowing('inline-long-100')
        const card = withPlanText(menu, file)
        expect([card.answerable, 'plan' in card]).toEqual([true, false])
        expect(card.context).toEqual(file.split('\n').filter(Boolean))
        expect(withPlanText(menu, file).signature).toBe(card.signature)
        expect(withPlanText(menu, fileShowing('inline-long-100', '99. Another step')).signature).not.toBe(card.signature)
    })

    test('scrolled in the terminal, it is the same plan', () => {
        const menu = menuOf(recorded('inline-rich-long-100'))
        const file = planFileOf('inline-rich-long')
        const middle = { ...menu, plan: { ...menu.plan!, rows: menu.plan!.rows.slice(4, 20), last: false } }
        expect(withPlanText(middle, file)).toMatchObject({ answerable: true, signature: withPlanText(menu, file).signature })
    })

    test('a plan longer than the card is answered in the terminal', () => {
        const menu = menuOf(recorded('inline-long-100'))
        const steps = (count: number): string => [...Array.from({ length: count }, (_, at) => `- step ${at}`), fileShowing('inline-long-100')].join('\n')
        const most = 400 - fileShowing('inline-long-100').split('\n').filter(Boolean).length
        expect(withPlanText(menu, steps(most)).answerable).toBe(true)
        const longer = withPlanText(menu, steps(most + 1))
        expect([longer.answerable, longer.context.length, longer.context.at(-1)]).toEqual([false, 401, expect.stringContaining('longer than this card')])
    })

    test('the title’s words inside a plan do not cut it', () => {
        const at = (screen: string[]) => screen.findIndex((row) => row.trim() === 'Context')
        for (const layout of LAYOUTS) {
            const screen = recorded(`${layout}-hello-100`)
            const quoting = screen.map((row, index) => (index === at(screen) ? row.replace('Context', 'Ready to code?') : row))
            expect(menuOf(quoting).context.slice(0, 2)).toEqual([menuOf(screen).context[0], 'Ready to code?'])
        }
    })
})

test.describe('T1420 words typed as feedback', () => {
    for (const name of ['inline-typed-list-100', 'inline-typed-list-44', 'fullscreen-typed-list-on3-100']) {
        test(`${name}: a numbered list in them is not the dialog’s options`, () => {
            const menu = menuOf(recorded(name))
            expect([menu.kind, menu.question, menu.options.length]).toEqual(['plan', 'Would you like to proceed?', 3])
            expect(menu.options.map((option) => option.label)).toEqual(['Yes, and use auto mode', 'Yes, manually approve edits', 'please change two things'])
            expect(menu.context[0]).toMatch(/^Plan: .*hello\.txt/)
            const changed = recorded(name).map((row) => row.replace(/(Plan: .*)hello\.txt/, '$1bye.txt'))
            expect(menuOf(changed).signature).not.toBe(menu.signature)
        })
    }

    test('a file they name is not the plan’s', () => {
        const screen = recorded('inline-long-100')
        const typed = screen.map((row) => row.replace('Tell Claude what to change', 'follow docs/another-plan.md instead'))
        expect(typed).not.toEqual(screen)
        expect(menuOf(typed).plan?.fileNameEnd).toBe(menuOf(screen).plan?.fileNameEnd)
    })

    test('a plan approval that is not read as one is not answered from the card', () => {
        const screen = recorded('inline-hello-100').map((row) => row.replace('Would you like to proceed?', 'Shall we go on with this?'))
        const menu = menuOf(screen)
        expect([menu.kind === 'plan', menu.answerable]).toEqual([false, false])
    })

    test('with another key for the editor it is the same card', () => {
        for (const name of ['inline-hello-100', 'fullscreen-hello-60']) {
            const other = recorded(name).map((row) => row.replace('ctrl+g to edit', 'ctrl+e to edit'))
            expect(other).not.toEqual(recorded(name))
            expect(menuOf(other)).toEqual(menuOf(recorded(name)))
        }
    })

    test('«Would you like to proceed?» with no plan read is answered in the terminal', () => {
        const permission = fs.readFileSync(path.join(__dirname, 'fixtures/prompts/claude-2.1.357-timed-rm-110.txt'), 'utf8').replace(/\n$/, '')
        expect(menuOf(permission.split('\n')).answerable).toBe(true)
        const menu = menuOf(permission.replace('Do you want to proceed?', 'Would you like to proceed?').split('\n'))
        expect([menu.question, menu.kind === 'plan', menu.answerable]).toEqual(['Would you like to proceed?', false, false])
    })

    test('another question that offers ctrl+g keeps its card', () => {
        const asked = fs.readFileSync(path.join(__dirname, 'fixtures/prompts/claude-2.1.348-ask-single-typed.txt'), 'utf8')
        expect(asked).toContain('ctrl+g to edit')
        expect(menuOf(asked.replace(/\n$/, '').split('\n'))).toMatchObject({ question: expect.not.stringContaining('proceed'), answerable: true })
    })
})

test.describe('T1420 the plan on screen and its file', () => {
    const WHOLE = ['inline-rich-100', 'inline-rich-60', 'inline-rich-44', 'fullscreen-rich-100', 'fullscreen-rich-44']
    for (const name of WHOLE) {
        test(`${name}: all of it on screen, the card is the screen, whatever a file says`, () => {
            const menu = menuOf(recorded(name))
            const { plan, ...card } = menu
            expect(plan!.whole).toBe(true)
            for (const file of [null, '', planFileOf(name.replace(/-\d+$/, '')), '# Another plan']) expect(withPlanText(menu, file)).toEqual(card)
            expect(card.answerable).toBe(true)
        })
    }

    for (const name of ['inline-rich-long-100', 'inline-rich-long-44']) {
        test(`${name}: cut off, the file Claude drew is that plan`, () => {
            const menu = menuOf(recorded(name))
            expect(menu.plan).toMatchObject({ whole: false, first: false, last: true })
            expect(withPlanText(menu, planFileOf('inline-rich-long')).answerable).toBe(true)
        })

        test(`${name}: a file that differs in any line on screen is another plan`, () => {
            const { plan } = menuOf(recorded(name))
            const lines = planFileOf('inline-rich-long').trimEnd().split('\n')
            const from = lines.findIndex((line) => line.startsWith(/^\s*(\d+\.)/.exec(plan!.rows[0])![1] + ' ') && line.includes(name.endsWith('100') ? 'standard output' : 'exact command'))
            expect(from).toBeGreaterThan(20)
            for (let at = from; at < lines.length; at++) {
                for (const other of [[], [`${lines[at]} Then more.`], [lines[at], 'Then more.'], [lines[at].replace(/\w+(?=\W*$)/, 'elsewhere')]]) {
                    const file = [...lines.slice(0, at), ...other, ...lines.slice(at + 1)].join('\n')
                    const card = withPlanText({ ...menuOf(recorded(name)) }, file)
                    expect([card.answerable, card.context.at(-1)], `${lines[at]} → ${other.join(' / ')}`).toEqual([false, expect.stringContaining('could not be checked')])
                }
            }
        })
    }

    const part = (rows: string[], first = false, last = false) => ({ rows, first, last })

    test('marks that are not Markdown count', () => {
        const file = ['Start', 'Run `rm -rf ./tmp > out.txt` at 10.5', 'End'].join('\n\n')
        expect(isPartOf(file, part(['Start', 'Run rm -rf ./tmp > out.txt at 10.5', 'End']))).toBe(true)
        for (const row of ['Run rm -rf /tmp > out.txt at 10.5', 'Run rm -rf ./tmp >> out.txt at 10.5', 'Run rm -rf ./tmp > out.txt at 105', 'Run rm -rf . /tmp > out.txt at 10.5'])
            expect(isPartOf(file, part(['Start', row, 'End'])), row).toBe(false)
    })

    test('rows that begin or end the plan are where the file begins or ends', () => {
        const file = ['# One', '- two', '**three**', 'four', 'five'].join('\n')
        expect(isPartOf(file, part(['One', '- two', 'three'], true))).toBe(true)
        expect(isPartOf(file, part(['- two', 'three', 'four'], true))).toBe(false)
        expect(isPartOf(file, part(['three', 'four', 'five'], false, true))).toBe(true)
        expect(isPartOf(file, part(['- two', 'three', 'four'], false, true))).toBe(false)
        expect(isPartOf(file, part(['four', 'five'], false, true)), 'too few rows to tell').toBe(false)
    })

    test('a line the screen shows only a part of is not checked', () => {
        const file = ['one', 'two', 'three and the rest of it', 'four'].join('\n')
        expect(isPartOf(file, part(['one', 'two', 'three and']))).toBe(false)
        expect(isPartOf(file, part(['the rest of it', 'four', 'five']))).toBe(false)
        expect(isPartOf(file, part(['two', 'three and', 'the rest of it', 'four']))).toBe(true)
    })

    test('a code block in a list or a quote is known by its code, not by its fence', () => {
        const file = ['# Plan', '', '1. ```bash', '   pnpm build', '   ```', '', '> ```ts', '> const a = 1', '> ```', 'Done'].join('\n')
        expect(isPartOf(file, part([' Plan', ' 1. pnpm build', ' ▎ const a = 1', ' Done']))).toBe(true)
        expect(isPartOf(file, part([' Plan', ' 1. pnpm build', ' ▎ const b = 1', ' Done']))).toBe(false)
    })
})

test.describe('T1420 all of a plan is on screen', () => {
    const screens = fs.readdirSync(RECORDED).filter((file) => file.endsWith('.txt')).map((file) => file.slice(0, -4))
    const wholeOf = (screen: string[]): boolean | undefined => readPrompt(screen, 'claude')?.plan?.whole
    const titleAt = (screen: string[]): number => screen.findIndex((row) => row.includes('Ready to code?'))

    test('not once any row of its dialog has scrolled away', () => {
        for (const name of screens) {
            const screen = recorded(name)
            for (let gone = Math.max(1, titleAt(screen)); gone < screen.length; gone++) expect(wholeOf(screen.slice(gone)) ?? false, `${name}, ${gone} rows gone`).toBe(false)
        }
    })

    test('not when it is cut, even with the marks that say so left out', () => {
        const cut = screens.filter((name) => wholeOf(recorded(name)) === false)
        expect(cut).toEqual(expect.arrayContaining([...LONG, 'inline-hello-44', 'inline-bye-44', 'inline-rich-long-100', 'inline-rich-long-44', 'fullscreen-rich-long-scrolled-100']))
        for (const name of cut) {
            const unmarked = recorded(name).filter((row) => !/↑ \d+ more lines?/.test(row)).map((row) => row.replace(/\s{2,}[↑↓]\s*$/, ''))
            expect(unmarked, name).not.toEqual(recorded(name))
            expect(wholeOf(unmarked), name).toBe(false)
        }
    })

    for (const layout of LAYOUTS) {
        test(`${layout}: arrows that are the plan's own, or in the conversation above it, do not say it is cut`, () => {
            const screen = recorded(`${layout}-hello-100`)
            const at = screen.findIndex((row) => row.trim() === 'Verification')
            const drawing = ['   read', '     ↓', '   write  ↓', '   done']
            const own = [...screen.slice(0, at), ...drawing, ...screen.slice(at)]
            const above = ['  first', '    ↓', '  then  ↑', ...screen]
            expect(wholeOf(own)).toBe(true)
            expect(menuOf(own).answerable).toBe(true)
            expect(menuOf(own).context).toEqual(expect.arrayContaining(['↓', 'write  ↓']))
            expect([wholeOf(above), menuOf(above).signature]).toEqual([true, menuOf(screen).signature])
        })

        test(`${layout}: not when the plan quotes such a dialog, whose edges are not its own`, () => {
            const screen = recorded(`${layout}-hello-100`)
            const [open, close] = screen.flatMap((row, at) => (/^\s*╌{6,}\s*$/.test(row) ? [at] : []))
            const first = '   A first step'
            const quoting = [...screen.slice(0, open + 1), first, ...screen.slice(titleAt(screen) - 1, close), ...screen.slice(close)]
            const rest = quoting.slice(open + 2)
            // as Claude marks a plan scrolled to its end: under the dialog's edge in fullscreen, over its key hint inline
            const scrolled = layout === 'fullscreen'
                ? [screen[titleAt(screen) - 1], `${first.padEnd(97)}↑`, ...rest]
                : rest.flatMap((row) => (row.includes('ctrl+g to edit') ? [' ↑ 5 more lines', row] : [row]))
            expect(scrolled.join('\n')).toMatch(/↑/)
            for (const shown of [quoting, scrolled]) expect(withPlanText(menuOf(shown), null).answerable).toBe(false)
        })
    }
})

test.describe('T1420 a plan approval is a question, however narrow the pane', () => {
    async function mirrorShowing(rows: string[]): Promise<TerminalMirror> {
        const events = new EventEmitter()
        const size = { cols: 120, rows: Math.max(24, rows.length) }
        const mirror = new TerminalMirror({ events, getSize: () => size, hasTerminal: () => true } as never)
        events.emit('created', 's', size.cols, size.rows)
        events.emit('output', 's', rows.join('\r\n'))
        await mirror.flush('s')
        return mirror
    }
    const narrower = (rows: string[], width: number): string[] =>
        rows.flatMap((row) => row.trim().split(/\s+/).reduce<string[]>((made, word) => {
            const last = made.at(-1)
            if (last === undefined || (last && last.length + 1 + word.length > width)) return [...made, word]
            return [...made.slice(0, -1), last ? `${last} ${word}` : word]
        }, []))

    for (const name of ['inline-hello-44', 'inline-bye-44', 'inline-long-44', 'fullscreen-hello-44', 'inline-hello-100', 'fullscreen-long-100']) {
        test(name, async () => {
            for (const rows of [recorded(name), narrower(recorded(name), 28)]) {
                const mirror = await mirrorShowing(rows)
                expect([mirror.showsAwaitingInput('s'), mirror.showsAwaitingInput('s', 'status'), mirror.asksQuestion('s')]).toEqual([true, true, true])
            }
        })
    }

    test('with rows of something else drawn under it', async () => {
        for (const name of ['inline-hello-44', 'fullscreen-hello-44', 'inline-long-44']) {
            const mirror = await mirrorShowing([...recorded(name), '  main · 3 files changed', '  42% of context used', '  2 notices'])
            expect([mirror.showsAwaitingInput('s'), mirror.showsAwaitingInput('s', 'status'), mirror.asksQuestion('s')], name).toEqual([true, true, true])
        }
    })

    for (const [what, feedback] of [
        ['long feedback', Array.from({ length: 14 }, (_, at) => `      and also mind part ${at} of it`)],
        ['a rule in the feedback', ['      from the log:', '      ────────────', '      it failed here']]
    ] as const) {
        test(`with ${what} being typed in its third option`, async () => {
            const rows = recorded('inline-typed-list-44')
            const at = rows.findIndex((row) => /3\. please change two things/.test(row))
            expect(at).toBeGreaterThan(0)
            const typed = [...rows.slice(0, at + 1), ...feedback, ...rows.slice(rows.findIndex((row) => /shift\+tab to approve/.test(row)))]
            const mirror = await mirrorShowing(typed)
            expect([asksToProceed(typed), mirror.showsAwaitingInput('s'), mirror.asksQuestion('s')]).toEqual([true, true, true])
        })
    }

    test('its words in an answer above the input box ask nothing', async () => {
        const quoted = ['⏺ It asks:', '  Would you like to proceed?', '  ❯ 1. Yes', '    2. No', '', '─'.repeat(60), '❯ ', '─'.repeat(60), '  ? for shortcuts']
        const mirror = await mirrorShowing(quoted)
        expect([mirror.showsAwaitingInput('s'), mirror.asksQuestion('s')]).toEqual([false, false])
    })

    test('its words in the text of a program with no input box ask nothing either', async () => {
        const said = ['I would end it with:', '  Would you like to proceed?', '  1. Yes', '  2. No, press Esc', '', ...Array.from({ length: 12 }, (_, at) => `line ${at} of what came next`), '', '› ']
        for (const rows of [said, said.slice(0, 4), said.map((row) => row.replace('  1. Yes', '  ❯ 1. Yes'))]) {
            const mirror = await mirrorShowing(rows)
            expect([mirror.showsAwaitingInput('s'), mirror.showsAwaitingInput('s', 'status'), mirror.asksQuestion('s')], rows[2]).toEqual([false, false, false])
        }
    })

    test('a dialog quoted whole, its keys too, asks nothing once more has been printed under it', async () => {
        const mirror = await mirrorShowing([...recorded('inline-hello-44'), ...Array.from({ length: 20 }, (_, at) => `line ${at} of what came next`), '› '])
        expect([mirror.showsAwaitingInput('s'), mirror.showsAwaitingInput('s', 'status'), mirror.asksQuestion('s')]).toEqual([false, false, false])
    })

    test('its words in an answer, with a line that starts with a number being typed in the box below', async () => {
        const mirror = await mirrorShowing(['⏺ It asks:', '  Would you like to proceed?', '  1. Yes', '  2. No', '', '✻ Working… (12s · esc to interrupt)', '─'.repeat(60), '❯ 1. go ahead', '─'.repeat(60), '  auto mode on (shift+tab to cycle)'])
        expect([mirror.showsAwaitingInput('s'), mirror.screenStatus('s').busy, mirror.screenStatus('s').question]).toEqual([false, true, null])
    })
})

test('T1420 a key of several lines in a plan does not reach a phone', () => {
    const edge = (word: string): string => ['-----', word, ' PRIVATE KEY-----'].join('')
    const middle = 'bm90IGEga2V5IGp1c3Qgd29yZHM'
    const prompt = { ...withPlanText(menuOf(recorded('inline-hello-100')), null), context: ['Plan', edge('BEGIN'), middle, edge('END'), 'Last step'] }
    const lines = (all: string[]): string[] => maskSecretLines(all, { joinLines: false }).lines
    const sent = maskSnapshot({ prompt } as ConversationSnapshot, (line) => lines([line])[0], lines)
    expect(sent.prompt!.context[0]).toBe('Plan')
    expect(sent.prompt!.context.at(-1)).toBe('Last step')
    expect(JSON.stringify(sent)).not.toContain(middle)
})

test.describe('T1420 the plan’s file', () => {
    let folder: string
    test.beforeEach(() => {
        folder = fs.mkdtempSync(path.join(os.tmpdir(), 't1420-'))
    })
    test.afterEach(() => fs.rmSync(folder, { recursive: true, force: true }))

    const [MINE, OTHER] = ['aaaaaaaa-0000-4000-8000-00000000aaaa', 'bbbbbbbb-0000-4000-8000-00000000aaaa']

    test('the one named for the conversation running there, by as much of its name as the hint shows', () => {
        fs.writeFileSync(path.join(folder, `greet-of-${MINE}.md`), 'mine')
        fs.writeFileSync(path.join(folder, `greet-of-${OTHER}.md`), 'other')
        for (const end of ['0000aaaa.md', `-of-${MINE}.md`, `greet-of-${MINE}.md`]) expect(readPlanFile(folder, end, MINE)?.text, end).toBe('mine')
        for (const end of [`-of-${OTHER}.md`, '0000bbbb.md', `other-of-${MINE}.md`, `../x/greet-of-${MINE}.md`]) expect(readPlanFile(folder, end, MINE), end).toBeNull()
        expect(readPlanFile(folder, '0000aaaa.md', '')).toBeNull()
        expect(readPlanFile(path.join(folder, 'missing'), '0000aaaa.md', MINE)).toBeNull()
        fs.writeFileSync(path.join(folder, `bye-of-${MINE}.md`), 'mine too')
        expect(readPlanFile(folder, '0000aaaa.md', MINE)).toBeNull()
    })

    test('the conversation is that of the one live Claude in the terminal', async () => {
        fs.mkdirSync(path.join(folder, 'sessions'))
        const register = (pid: number, sessionId: string): void => fs.writeFileSync(path.join(folder, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId, startedAt: pid, kind: 'interactive', entrypoint: 'cli' }))
        const sync = new ClaudeSessionSync({
            configDir: () => folder,
            ptyPids: () => new Map([[50, 'one'], [60, 'two']]),
            onConversation: () => undefined,
            processes: async () => new Map([[process.pid, { ppid: 50, argv: 'claude' }], [process.ppid, { ppid: 50, argv: 'claude' }], [50, { ppid: 1, argv: '-zsh' }], [60, { ppid: 1, argv: '-zsh' }]])
        })
        expect(sync.conversationOf('one')).toBeNull()
        register(process.pid, MINE)
        await sync.tick()
        expect([sync.conversationOf('one'), sync.conversationOf('two')]).toEqual([MINE, null])
        register(process.ppid, OTHER)
        await sync.tick()
        expect(sync.conversationOf('one'), 'two of them').toBeNull()
        fs.rmSync(path.join(folder, 'sessions', `${process.pid}.json`))
        await sync.tick()
        expect(sync.conversationOf('one')).toBe(OTHER)
        fs.rmSync(path.join(folder, 'sessions', `${process.ppid}.json`))
        await sync.tick()
        expect(sync.conversationOf('one')).toBeNull()
    })
})

test.describe('T1420 the answer', () => {
    let folder: string
    test.beforeEach(() => {
        folder = fs.mkdtempSync(path.join(os.tmpdir(), 't1420-'))
    })
    test.afterEach(() => fs.rmSync(folder, { recursive: true, force: true }))

    /** A session whose screen the test sets; `onKey` runs after each key typed into it. */
    function session(first: string[], { remoteHost, onKey, output, live = CONVERSATION }: { remoteHost?: string; onKey?: (key: string) => void; output?: number; live?: string | null } = {}) {
        const typed: string[] = []
        const shown = { screen: first, output: output ?? Date.now(), live }
        const deps: ConversationServiceDeps = {
            session: () => ({ cwd: '/w', cliSessionId: 'c1', cliToolName: 'claude', ...(remoteHost ? { remoteHost } : {}) }),
            reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
            planFolder: () => folder,
            liveConversation: () => shown.live,
            mirror: {
                screen: () => shown.screen,
                flush: async () => undefined,
                lastOutputAt: () => shown.output,
                hasExited: () => false,
                showsAwaitingInput: () => true,
                inputBox: () => null,
                codexInput: () => null
            },
            hasTerminal: () => true,
            writeInput: (_id, key) => {
                typed.push(key)
                onKey?.(key)
            },
            type: async () => true,
            onChange: () => undefined
        }
        const show = (screen: string[]): void => {
            shown.screen = screen
            shown.output += 1
        }
        const conversations = new ConversationService(deps)
        return { conversations, typed, show, shown, card: async () => (await conversations.getConversation('s')).prompt! }
    }
    const writePlan = (name: string, text: string): void => fs.writeFileSync(path.join(folder, fileOf(name)), text)

    for (const layout of LAYOUTS) {
        test(`${layout}: goes to the plan of the card`, async () => {
            const { conversations, typed, card } = session(recorded(`${layout}-hello-100`))
            expect(await conversations.answerPrompt('s', { signature: (await card()).signature, optionIndex: 0 })).toEqual({ status: 'answered' })
            expect(typed).toEqual([ENTER])
        })

        test(`${layout}: is refused, and types nothing, once another plan is on screen`, async () => {
            const { conversations, typed, show, card } = session(recorded(`${layout}-hello-100`))
            const { signature } = await card()
            show(recorded(`${layout}-bye-100`))
            expect(await conversations.answerPrompt('s', { signature, optionIndex: 0 })).toMatchObject({ status: 'rejected', reason: 'prompt_changed' })
            expect(typed).toEqual([])
            expect((await card()).context[0]).toMatch(/bye\.txt$/)
        })

        test(`${layout}: stops before Enter when the plan changes under its arrows`, async () => {
            const onSecond = (screen: string[]): string[] => screen.map((row) => row.replace('❯ 1.', '  1.').replace('  2. Yes', '❯ 2. Yes'))
            const terminal = session(recorded(`${layout}-hello-100`), { onKey: () => terminal.show(onSecond(recorded(`${layout}-bye-100`))) })
            const { signature } = await terminal.card()
            expect(await terminal.conversations.answerPrompt('s', { signature, optionIndex: 1 })).toMatchObject({ status: 'rejected', reason: 'prompt_changed' })
            expect(terminal.typed).toEqual([DOWN])
        })
    }

    for (const name of LONG) {
        test(`${name}: the card has the whole plan, and its answer goes`, async () => {
            writePlan(name, fileShowing(name))
            const { conversations, typed, card } = session(recorded(name))
            const shown = await card()
            expect(shown.context).toContain(HIDDEN)
            expect([shown.answerable, 'plan' in shown]).toEqual([true, false])
            expect(await conversations.answerPrompt('s', { signature: shown.signature, optionIndex: 0 })).toEqual({ status: 'answered' })
            expect(typed).toEqual([ENTER])
        })

        test(`${name}: no answer once its file changed under the dialog, until another approval`, async () => {
            writePlan(name, fileShowing(name))
            const { conversations, typed, show, card } = session(recorded(name))
            conversations.subscribe('s')
            const { signature } = await card()
            writePlan(name, fileShowing(name, '99. A step nobody was shown'))
            expect(await conversations.answerPrompt('s', { signature, optionIndex: 0 })).toMatchObject({ status: 'rejected', reason: 'prompt_changed' })
            const next = await card()
            expect(next.answerable).toBe(false)
            expect(await conversations.answerPrompt('s', { signature: next.signature, optionIndex: 0 })).toMatchObject({ status: 'rejected' })
            expect(typed).toEqual([])

            show(['─'.repeat(40), '❯ ', '─'.repeat(40)])
            expect(await card()).toBeNull()
            show(recorded(name))
            expect(await card()).toMatchObject({ answerable: true })
            conversations.unsubscribe('s')
        })
    }

    test('no answer once its file changed under the dialog, scrolled by a row or not', async () => {
        const name = 'inline-rich-long-100'
        const file = planFileOf('inline-rich-long')
        writePlan(name, file)
        const { conversations, typed, show, card } = session(recorded(name))
        conversations.subscribe('s')
        expect(await card()).toMatchObject({ answerable: true })
        writePlan(name, file.replace('regular file', 'large file'))
        show(recorded(name).slice(1))
        const next = await card()
        expect([next.kind, next.answerable]).toEqual(['plan', false])
        expect(await conversations.answerPrompt('s', { signature: next.signature, optionIndex: 0 })).toMatchObject({ status: 'rejected', reason: 'not_answerable' })
        expect(typed).toEqual([])
        writePlan(name, file)
        show(recorded(name))
        expect(await card()).toMatchObject({ answerable: true })
        conversations.unsubscribe('s')
    })

    test('a file written after the dialog was drawn is not the plan of the card', async () => {
        writePlan('inline-long-100', fileShowing('inline-long-100'))
        const later = new Date(Date.now() + 60_000)
        fs.utimesSync(path.join(folder, fileOf('inline-long-100')), later, later)
        expect(await session(recorded('inline-long-100')).card()).toMatchObject({ answerable: false })
    })

    test('a long plan is not read from a file of no known conversation, and is once that is known', async () => {
        writePlan('inline-long-100', fileShowing('inline-long-100'))
        for (const live of [null, 'bbbbbbbb-0000-4000-8000-000000000000']) {
            const { conversations, typed, shown, card } = session(recorded('inline-long-100'), { live })
            conversations.subscribe('s')
            const { signature, answerable } = await card()
            expect(answerable).toBe(false)
            expect(await conversations.answerPrompt('s', { signature, optionIndex: 0 })).toMatchObject({ status: 'rejected', reason: 'not_answerable' })
            expect(typed).toEqual([])
            shown.live = CONVERSATION
            expect(await card()).toMatchObject({ answerable: true })
            conversations.unsubscribe('s')
        }
    })

    test('taken over with the dialog open, nothing printed since: a plan on screen and a cut one are answered', async () => {
        writePlan('inline-long-100', fileShowing('inline-long-100'))
        for (const name of ['inline-hello-100', 'inline-long-100']) {
            const { conversations, typed, card } = session(recorded(name), { output: 0 })
            const shown = await card()
            expect(shown.answerable, name).toBe(true)
            expect(await conversations.answerPrompt('s', { signature: shown.signature, optionIndex: 0 })).toEqual({ status: 'answered' })
            expect(typed).toEqual([ENTER])
        }
    })

    test('the next plan drawn in the same place, with its file, is a card of its own', async () => {
        const name = 'inline-long-100'
        writePlan(name, fileShowing(name))
        const { conversations, typed, show, card } = session(recorded(name))
        conversations.subscribe('s')
        const { signature } = await card()
        const word = /[A-Za-z]{6,}/.exec(menuOf(recorded(name)).plan!.rows.join('\n'))![0]
        const [screen, file] = [recorded(name).map((row) => row.replaceAll(word, 'Zzzzzz')), fileShowing(name).replaceAll(word, 'Zzzzzz')]
        writePlan(name, file)
        show(screen)
        const next = await card()
        expect([next.answerable, next.signature === signature]).toEqual([true, false])
        expect(await conversations.answerPrompt('s', { signature, optionIndex: 0 })).toMatchObject({ status: 'rejected', reason: 'prompt_changed' })
        expect(await conversations.answerPrompt('s', { signature: next.signature, optionIndex: 0 })).toEqual({ status: 'answered' })
        expect(typed).toEqual([ENTER])
        conversations.unsubscribe('s')
    })

    for (const [where, remoteHost] of [['is not on this Mac', undefined], ['is on another Mac', 'mini']] as const) {
        test(`a long plan whose file ${where} is answered in the terminal`, async () => {
            if (remoteHost) writePlan('inline-long-100', fileShowing('inline-long-100'))
            const { conversations, typed, card } = session(recorded('inline-long-100'), { remoteHost })
            const shown = await card()
            expect([shown.answerable, shown.context.at(-1)]).toEqual([false, expect.stringContaining('could not be checked')])
            expect(await conversations.answerPrompt('s', { signature: shown.signature, optionIndex: 0 })).toMatchObject({ status: 'rejected', reason: 'not_answerable' })
            expect(typed).toEqual([])
        })
    }
})
