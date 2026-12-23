import { test, expect } from '@playwright/test'
import { readFileSync } from 'fs'
import path from 'path'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { readPrompt } from '../../src/main/promptScreen'

/**
 * T897 — a card's «Yes» goes only to the approval the card showed (approval-alert review 1). The card names six rows, so
 * two deletes that differ in a row above them had one signature once the countdown was left out of it; in a narrow pane
 * the card named no command at all. Screens recorded from Claude Code 2.1.357 (the long ones ask about `touch`).
 */

const recorded = (name: string): string[] => readFileSync(path.join(__dirname, 'fixtures/prompts', `claude-2.1.357-${name}.txt`), 'utf8').replace(/\n$/, '').split('\n')
const WIDE = recorded('timed-rm-110')
const NARROW = recorded('timed-rm-56')
const menuOf = (screen: string[]) => readPrompt(screen, 'claude')
const countdown = (screen: string[], left: string): string[] => screen.join('\n').replace(/in(\s+)\d:\d\d/, `in$1${left}`).split('\n')
const command = (screen: string[], lines: string[]): string[] => {
    const at = screen.findLastIndex((line) => line.startsWith(' D=$(printf'))
    return [...screen.slice(0, at), ...lines.map((line) => ` │ ${line}`), ...screen.slice(at + 1)]
}
const deleteOf = (dir: string): string[] => [`D=${dir}`, 'cd "$D"', 'ls', 'rm -rf $D/*']
/** The countdown and its reason under another recorded command, as the delete's own dialog draws them. */
const withDeadline = (screen: string[]): string[] => {
    const question = screen.findLastIndex((line) => line.trim() === 'Do you want to proceed?')
    const reason = WIDE.slice(WIDE.findIndex((line) => line.includes('Dangerous rm')), WIDE.findIndex((line) => line.includes('automatically block')) + 1)
    return [...screen.slice(0, question), ...reason, '', ...screen.slice(question)].slice(-screen.length)
}
/** The dialog as Claude draws it in a pane of `width` columns: rules cut, words wrapped one column short of the edge. */
const reflow = (screen: string[], width: number): string[] => {
    const top = screen.findLastIndex((line) => /^─{8,}$/.test(line))
    const joined = screen.slice(top).join('\n').replace(/`rm\n │ -rf/, '`rm -rf').split('\n')
    return joined.flatMap((line) => {
        if (/^[─╌]+$/.test(line)) return [line[0].repeat(width)]
        const indent = line.startsWith(' │ ') ? ' │ ' : ' '
        const rows = ['']
        for (const word of line.trimEnd().split(/(?<=\S) (?=\S)/)) {
            const last = rows[rows.length - 1]
            if (last && last.length + 1 + word.length > width - 1) rows.push(indent + word)
            else rows[rows.length - 1] = last ? `${last} ${word}` : word
        }
        return rows
    })
}

for (const [name, screen] of [['110 columns', WIDE], ['56 columns', NARROW]] as const) {
    test.describe(`T897 a delete in ${name}`, () => {
        test('the card shows the command and can be answered, a second later too', () => {
            const menu = menuOf(countdown(screen, '1:40'))!
            expect(menu.context).toContain('D=$(printf victim); rm -rf $D/*')
            expect(menu.answerable).toBe(true)
            expect(menuOf(countdown(screen, '1:39'))!.signature).toBe(menu.signature)
        })

        test('a delete that differs only in its first line is another one', () => {
            const one = menuOf(command(screen, deleteOf('/tmp/a')))!
            const other = menuOf(command(screen, deleteOf('/Users/me')))!
            expect(one.context).toContain('D=/tmp/a')
            expect(one.signature).not.toBe(other.signature)
            expect(one.signature).toMatch(/^[0-9a-f]{64}$/)
        })

        test('a line break and a blank in a command are not the same', () => {
            const one = menuOf(command(screen, ['rm -rf $D/a', 'b']))!
            expect(menuOf(command(screen, ['rm -rf $D/a b']))!.signature).not.toBe(one.signature)
        })
    })
}

test.describe('T897 the pane and the length', () => {
    test('the same delete in a pane of another width is the same', () => {
        const top = WIDE.findLastIndex((line) => /^─{8,}$/.test(line))
        const trimmed = (screen: string[]): string[] => screen.map((line) => line.trimEnd())
        expect(trimmed(reflow(WIDE, 110))).toEqual(trimmed(WIDE.slice(top)))
        const signature = menuOf(WIDE)!.signature
        for (const width of [100, 80, 70, 56]) expect(menuOf(reflow(WIDE, width))!.signature, `${width} columns`).toBe(signature)
    })

    test('a delete longer than the screen is answered in the terminal, not from a card that cannot show it', () => {
        const long = menuOf(withDeadline(recorded('bash-60-lines')))!
        expect(long.kind).toBe('permission')
        expect(long.answerable).toBe(false)
        expect(menuOf(withDeadline(recorded('bash-12-lines')).slice())!.answerable).toBe(true)
    })

    test('an ordinary approval: all its lines are on the card and in the signature', () => {
        const screen = recorded('bash-12-lines')
        const menu = menuOf(screen)!
        expect(menu.context.filter((line) => /^touch file-\d+\.txt$/.test(line))).toHaveLength(12)
        const firstChanged = screen.map((line) => (line.trimEnd() === ' │ touch file-1.txt' ? ' │ touch /etc/hosts' : line))
        expect(firstChanged).not.toEqual(screen)
        expect(menuOf(firstChanged)!.signature).not.toBe(menu.signature)
        expect(menu.answerable).toBe(true)
        expect(menuOf(recorded('bash-60-lines'))!.answerable).toBe(true)
    })
})

test.describe('T897 the keys', () => {
    function serviceOn(screenAt: (read: number) => string[]) {
        const writes: string[] = []
        let reads = 0
        const deps: ConversationServiceDeps = {
            session: () => ({ cwd: '/w', cliSessionId: 'c1', cliToolName: 'claude' }),
            reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
            mirror: {
                screen: () => screenAt(reads++),
                flush: async () => undefined,
                lastOutputAt: () => 1,
                hasExited: () => false,
                showsAwaitingInput: () => false,
                inputBox: () => ({ typed: '' }),
                codexInput: () => ({ typed: '' })
            },
            hasTerminal: () => true,
            writeInput: (_id, data) => void writes.push(data),
            type: async () => true,
            onChange: () => undefined
        }
        return { service: new ConversationService(deps), writes }
    }
    const ONE = command(WIDE, deleteOf('/tmp/a'))
    const OTHER = command(WIDE, deleteOf('/Users/me'))

    test('Yes on a card a second old is one Enter', async () => {
        const { service, writes } = serviceOn(() => countdown(ONE, '1:39'))
        expect(await service.answerPrompt('s', { signature: menuOf(countdown(ONE, '1:40'))!.signature, optionIndex: 0 })).toEqual({ status: 'answered' })
        expect(writes).toEqual(['\r'])
    })

    test('Yes on a card of another delete types nothing', async () => {
        const { service, writes } = serviceOn(() => countdown(OTHER, '1:59'))
        expect(await service.answerPrompt('s', { signature: menuOf(ONE)!.signature, optionIndex: 0 })).toMatchObject({ status: 'rejected', reason: 'prompt_changed' })
        expect(writes).toEqual([])
    })

    test('another delete drawn between the check and the Enter types nothing', async () => {
        const { service, writes } = serviceOn((read) => (read === 0 ? ONE : OTHER))
        expect(await service.answerPrompt('s', { signature: menuOf(ONE)!.signature, optionIndex: 0 })).toMatchObject({ status: 'rejected', reason: 'prompt_changed' })
        expect(writes).toEqual([])
    })
})
