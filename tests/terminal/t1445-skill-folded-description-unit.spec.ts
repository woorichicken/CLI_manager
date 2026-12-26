import { test, expect } from '@playwright/test'
import { descriptionOf, frontmatterFields } from '../../src/main/chatCommands'

/** T1445 — The `/` menu shows a skill's description without the sign that says how its lines are read, and with its own quotes. */

const shown = (description: string): string => descriptionOf(frontmatterFields(`---\nname: a\ndescription: ${description}\n---\nBody\n`))

for (const sign of ['>', '>-', '>+', '|', '|-', '|+', '>2-']) test(`T1445 description: ${sign}`, () => {
    expect(shown(`${sign}\n  Fix the build\n  and the tests`)).toBe('Fix the build and the tests')
})

for (const [written, text] of [
    ['Say "hi"', 'Say "hi"'],
    ['"Fix the build"', 'Fix the build'],
    ["'Fix the build'", 'Fix the build'],
    ['"Fix the build\n  and the tests"', 'Fix the build and the tests'],
    ['> Fix the build', 'Fix the build'],
    ['- a list', '- a list']
]) test(`T1445 description: ${JSON.stringify(written)}`, () => {
    expect(shown(written)).toBe(text)
})
