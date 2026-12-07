import { test, expect } from '@playwright/test'
import { activeTrigger, composerPieces, rankCommands } from '../../src/renderer/src/components/ChatView/chatLib'
import type { ChatCommand } from '../../src/shared/conversation'

/**
 * T393 — the agy Chat composer's `/` rule (75c9209c r2, fb-1206b): agy 1.5.25 runs a built-in only opening the
 * message, but a skill anywhere after a space or a line break (print mode measured 2026-12-07: `please run
 * /probe-zebra now` and `hello there` ↵ `/probe-zebra` both ran the skill, agy reading its SKILL.md). So the
 * menu opens at offset 0 with everything, and for any other `/` after whitespace with skills only; the blue paint
 * follows the same rule. A path (`src/a`, `~/x`) is never after whitespace. Claude's rule is unchanged.
 */

const COMMANDS: ChatCommand[] = [
    { name: 'help', description: 'Show help', source: 'builtin' },
    { name: 'credits', description: 'Show credits', source: 'builtin' },
    { name: 'pitch-deck', description: 'Make a pitch deck', source: 'skill' },
    { name: 'project-skill', description: 'This project', source: 'project' }
]

const agyAt = (text: string) => activeTrigger(text, text.length, false, true)

function menuNames(text: string): string[] {
    const trigger = agyAt(text)
    if (!trigger || trigger.kind !== 'slash') return []
    return rankCommands(COMMANDS, trigger, {}).map((command) => command.name)
}

const painted = (text: string, agy = true) =>
    composerPieces(text, { commands: COMMANDS, codex: false, builtinsAtStartOnly: agy })
        .filter((piece) => piece.kind === 'command')
        .map((piece) => piece.text)

test.describe('T393 agy `/` menu', () => {
    test('offset 0: built-ins and skills', () => {
        expect(agyAt('/')).toEqual({ kind: 'slash', prefix: '/', query: '', start: 0 })
        expect(menuNames('/')).toEqual(expect.arrayContaining(['help', 'credits', 'pitch-deck', 'project-skill']))
        expect(menuNames('/cre')).toEqual(['credits'])
    })

    test('the second line and after words: skills only', () => {
        expect(agyAt('hello\n/pit')).toEqual({ kind: 'slash', prefix: '/', query: 'pit', start: 6, inline: true })
        expect(menuNames('hello\n/pit')).toEqual(['pitch-deck'])
        expect(menuNames('hello\n/')).toEqual(expect.arrayContaining(['pitch-deck', 'project-skill']))
        expect(menuNames('hello\n/')).not.toContain('help')
        expect(menuNames('please run /pit')).toEqual(['pitch-deck'])
        expect(menuNames('hello\t/pro')).toEqual(['project-skill'])
        // a built-in is words there: its name finds nothing, so no menu
        expect(menuNames('hello /cre')).toEqual([])
        expect(menuNames(' /help')).toEqual([])
    })

    test('a path or a picked word is no menu', () => {
        for (const text of ['src/a', 'see src/a', 'open ~/x', 'cd ./pit', 'a/b', 'http://x', '/pitch-deck ', 'hello /pitch-deck '])
            expect(agyAt(text), text).toBeNull()
        expect(agyAt('$eli5')).toBeNull()
        expect(agyAt('use $eli5')).toBeNull()
    })

    test('the caret decides: a `/` before it still completes', () => {
        const text = 'hello\n/pit and more'
        expect(activeTrigger(text, 10, false, true)).toEqual({ kind: 'slash', prefix: '/', query: 'pit', start: 6, inline: true })
        expect(activeTrigger(text, text.length, false, true)).toBeNull()
    })
})

test.describe('T393 agy blue paint', () => {
    test('a skill anywhere after whitespace, a built-in at offset 0 only', () => {
        expect(painted('/help')).toEqual(['/help'])
        expect(painted('/pitch-deck from notes')).toEqual(['/pitch-deck'])
        expect(painted('hello there\n/pitch-deck')).toEqual(['/pitch-deck'])
        expect(painted('please run /pitch-deck now and /project-skill')).toEqual(['/pitch-deck', '/project-skill'])
        expect(painted('hello /help')).toEqual([])
        expect(painted('hello\n/help')).toEqual([])
        expect(painted(' /help')).toEqual([])
        expect(painted('see /usr/bin and src/pitch-deck')).toEqual([])
        expect(painted('hello /unknown-skill')).toEqual([])
    })

    test('the pieces keep every character', () => {
        const text = 'hello there\n/pitch-deck from notes'
        expect(composerPieces(text, { commands: COMMANDS, codex: false, builtinsAtStartOnly: true }).map((piece) => piece.text).join('')).toBe(text)
    })

    test('Claude is unchanged: a line start opens built-ins too', () => {
        expect(activeTrigger('hello\n/he', 9, false)).toEqual({ kind: 'slash', prefix: '/', query: 'he', start: 6 })
        expect(painted('hello\n/help', false)).toEqual([])
        expect(painted(' /help', false)).toEqual(['/help'])
        expect(painted('hello /help', false)).toEqual([])
    })
})
