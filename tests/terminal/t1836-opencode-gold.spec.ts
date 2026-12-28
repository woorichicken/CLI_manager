import { expect, test, type Locator } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import { openCodeKeys, OPENCODE_TERMINAL_ANSWER } from '../../src/main/opencodePrompt'
import { setTimeout as delay } from 'node:timers/promises'
import { live, until, type Gold } from './opencode-gold/live'

test.skip(!process.env.GOLD_OUT, 'Opt in with the OpenCode gold runner')

const enter = '\r'
const down = '\x1b[B'
const right = '\x1b[C'
const terminal = 't1830'
const card = (g: Gold) => g.chat.getByTestId('chat-prompt-card')
const option = (g: Gold, label: RegExp) => card(g).getByTestId('chat-prompt-option').filter({ hasText: label }).first()
const available = (button: Locator) => until(async () => await button.isVisible() && await button.isEnabled(), 1500)
const shellMenu = (word: string) => new RegExp('Permission required[\\s\\S]*\\$ printf ' + word + '[\\s\\S]*Allow once')
const prompt = (g: Gold) => g.page.evaluate(async id => (await window.api.getConversation(id))?.prompt, terminal)

async function snapshot(g: Gold, name: string, match: RegExp) {
    if (!await until(async () => match.test(await g.screen()))) throw new Error('Missing OpenCode screen: ' + name)
    await delay(250)
    const snap = await g.capture(name)
    if (!match.test(snap.text)) throw new Error('OpenCode screen changed: ' + name)
    return snap
}

async function press(g: Gold, keys: string[]) {
    for (const key of keys) await g.key(key, 350)
}

async function choose(g: Gold, label: RegExp, native: string[]) {
    const button = option(g, label)
    const ready = await available(button)
    if (ready) await button.click()
    else await press(g, native)
    return ready
}

function toolsAfter(g: Gold, input: string) {
    const rows = g.rows()
    const start = rows.findIndex(r => r.type === 'user' && r.text === input)
    return start < 0 ? [] : rows.slice(start + 1).flatMap(r => r.parts).filter(p => p.type === 'tool')
}

async function answered(g: Gold, input: string, ...expected: string[]) {
    const done = await g.visibleAnswer(input)
    const tools = toolsAfter(g, input)
    const result = tools.flatMap(p => p.state?.content ?? []).map(p => p.text).join('\n')
    await g.capture(input + '-answered')
    return done && g.count(input) === 1 && tools.length > 0 && tools.every(p => p.state?.status === 'completed') &&
        expected.every(word => result.includes(word))
}

test('T1836 OpenCode question tabs, checkboxes and free text', () => live('questions', async g => {
    await g.send('two-questions')
    await snapshot(g, 'colour', /Which sample colour\?[\s\S]*enter confirm/)
    const blue = await choose(g, /Blue/, [enter])
    await snapshot(g, 'shape', /Which sample shape\?[\s\S]*enter confirm/)
    const square = await choose(g, /Square/, [down, enter])
    await snapshot(g, 'review', /Colour: Blue[\s\S]*Shape: Square[\s\S]*enter submit/)
    const submit = await choose(g, /Submit/i, [enter])
    const both = await answered(g, 'two-questions', 'Blue', 'Square')
    g.score('two-questions', 'two-questions → Blue → Square → Submit', 'Both answers reviewed and submitted from Chat',
        blue && square && submit && both, 'cards=' + [blue, square, submit] + ', recorded=' + both)

    await press(g, ['many-options', enter])
    await snapshot(g, 'checkboxes', /Which sample colour\?[\s\S]*enter toggle/)
    const multi = card(g).getByTestId('chat-prompt-multi-submit')
    const check = await until(() => multi.isVisible(), 1500)
    if (check) {
        await option(g, /Blue/).click()
        await option(g, /Red/).click()
        await multi.click()
    } else {
        await press(g, [enter, down, enter])
        await snapshot(g, 'checked', /\[✓\] Blue[\s\S]*\[✓\] Red/)
        await g.key(right)
    }
    await snapshot(g, 'selection', /Colour: Blue, Red[\s\S]*enter submit/)
    const submitted = await choose(g, /Submit/i, [enter])
    const selected = await answered(g, 'many-options', 'Blue, Red')
    g.score('many-options', 'many-options → Blue + Red → Submit', 'Both selected options reach the same answer after review',
        check && submitted && selected, 'checkboxes=' + check + ', submit=' + submitted + ', recorded=' + selected)

    await press(g, ['custom-answer', enter])
    await snapshot(g, 'custom', /Which sample shape\?[\s\S]*Type your own answer[\s\S]*enter submit/)
    const field = card(g).getByTestId('chat-prompt-custom-input')
    const custom = await available(field)
    if (custom) {
        await field.fill('Triangle')
        await card(g).getByTestId('chat-prompt-custom-send').click()
    } else {
        await press(g, [down, down, enter])
        await snapshot(g, 'editing', /enter submit\s+esc close/)
        await g.key('Triangle')
        await snapshot(g, 'typed', /3\. Triangle[\s\S]*esc close/)
        await g.key(enter)
    }
    const typed = await answered(g, 'custom-answer', 'Triangle')
    g.score('custom-answer', 'custom-answer → Triangle', 'Chat sends a custom answer to the tool', custom && typed, 'field=' + custom + ', recorded=' + typed)
}))

function permissions(g: Gold) {
    const db = new DatabaseSync(g.database, { readOnly: true })
    try {
        return Number(db.prepare('SELECT count(*) AS count FROM permission').get()!.count)
    } finally {
        db.close()
    }
}

test('T1837 OpenCode permissions, changed question and Always allow in Terminal', () => live('permissions', async g => {
    expect(permissions(g)).toBe(0)
    await g.send('reject-command')
    await snapshot(g, 'reject', shellMenu('rejected-sample'))
    const reject = await choose(g, /Reject/i, [right, right, enter])
    const interrupted = await until(() => g.session().idle_outcome === 'interrupted')
    const denied = toolsAfter(g, 'reject-command')
    await g.capture('rejected')
    expect(reject && interrupted).toBe(true)
    expect(permissions(g)).toBe(0)
    g.score('reject', 'reject-command → Reject', 'Chat rejects the shell tool without executing it',
        reject && interrupted && denied.length === 1 && denied[0].state?.status === 'error' && !denied[0].state.content?.length,
        'card=' + reject + ', interrupted=' + interrupted)

    await until(async () => !await card(g).isVisible())
    await g.send('successive-permissions')
    await snapshot(g, 'first', shellMenu('first-sample'))
    await until(async () => (await prompt(g))?.answerable === true, 1200)
    const first = await prompt(g)
    const once = await choose(g, /Allow once/i, [enter])
    await snapshot(g, 'second', shellMenu('second-sample'))
    await until(async () => (await prompt(g))?.signature !== first?.signature, 1200)
    const next = await prompt(g)
    const old = first?.options.find(item => /Allow once/i.test(item.label))
    const stale = first && old ? await g.page.evaluate(({ id, answer }) => window.api.answerPrompt(id, answer), {
        id: terminal, answer: { signature: first.signature, optionIndex: old.index }
    }) : null
    await delay(450)
    const unchanged = shellMenu('second-sample').test((await g.capture('after-stale')).text)
    const refused = stale?.status === 'rejected' && stale.reason === 'prompt_changed'
    g.score('stale', 'Allow once on first card after second appears', 'Old signature rejected and second request stays open',
        refused && unchanged && !!next?.answerable && first?.signature !== next.signature,
        'first card=' + !!first + ', rejected=' + refused + ', waiting=' + unchanged)
    const twice = unchanged && await choose(g, /Allow once/i, [enter])
    const completed = await answered(g, 'successive-permissions', 'first-sample', 'second-sample')
    g.score('successive', 'successive-permissions → Allow once twice', 'Separate approvals run the two commands in order',
        once && twice && completed && toolsAfter(g, 'successive-permissions').length === 2, 'cards=' + [once, twice] + ', recorded=' + completed)

    expect(once && twice && completed).toBe(true)
    expect(permissions(g)).toBe(0)
    await g.send('always-command')
    await snapshot(g, 'always', shellMenu('allowed-sample'))
    const buttons = card(g).getByTestId('chat-prompt-option')
    await expect(buttons).toHaveText([/Allow once/, /Reject/])
    await expect(card(g)).toContainText(/Always allow.*Terminal/)
    const initial = (await prompt(g))!
    const answer = (signature: string, optionIndex: number) => g.page.evaluate(({ id, answer }) =>
        window.api.answerPrompt(id, answer), { id: terminal, answer: { signature, optionIndex } })
    expect(await answer(initial.signature, 1)).toMatchObject({ status: 'rejected', reason: 'bad_answer' })
    await g.key(right)
    const pending = await snapshot(g, 'pattern', /This will always allow/)
    expect(pending.waiting).toBe(true)
    await expect(card(g)).toHaveAttribute('data-answerable', 'false')
    await expect(card(g).getByTestId('chat-prompt-question')).toHaveText(OPENCODE_TERMINAL_ANSWER)
    await expect(buttons).toHaveCount(0)
    await expect(card(g).getByTestId('chat-prompt-context')).toHaveCount(0)
    await expect(card(g).getByTestId('chat-prompt-terminal')).toBeVisible()
    const current = (await prompt(g))!
    expect(current.signature).not.toBe(initial.signature)
    for (const optionIndex of [0, 1, 2]) {
        expect(await answer(initial.signature, optionIndex)).toMatchObject({ status: 'rejected', reason: 'prompt_changed' })
        expect(await answer(current.signature, optionIndex)).toMatchObject({ status: 'rejected', reason: 'not_answerable' })
        expect(() => openCodeKeys(current, { signature: current.signature, optionIndex })).toThrow()
        expect(permissions(g)).toBe(0)
    }
    expect(await g.page.evaluate(id => window.api.sendChatMessage(id, 'still-waiting'), terminal))
        .toMatchObject({ status: 'rejected', reason: 'awaiting_input' })
    expect((await g.output()).session.awaitingInput).toBe(true)
    expect(permissions(g)).toBe(0)
    expect(g.count('still-waiting')).toBe(0)
    await g.key(enter)
    await expect(card(g)).toHaveCount(0)
    const allowed = await answered(g, 'always-command', 'allowed-sample')
    expect(permissions(g)).toBeGreaterThan(0)
    await g.send('followup-command')
    const repeated = await answered(g, 'followup-command', 'followup-sample')
    g.score('always', 'always-command → Terminal → followup-command',
        'Always allow is answered in Terminal', allowed && repeated, 'allowed=' + allowed + ', followup=' + repeated)
    expect(allowed && repeated).toBe(true)
}))

test('T1838 OpenCode prompts in sixty columns', () => live('narrow', async g => {
    await g.page.evaluate(id => window.api.resizeTerminal(id, 60, 32), terminal)
    const width = async () => ((await g.output()) as { cols?: number }).cols
    if (!await until(async () => await width() === 60)) throw new Error('Terminal did not resize')
    for (const name of ['question', 'permission']) {
        const ask = name === 'question'
        await g.send(name)
        const screen = await snapshot(g, name, ask ? /Which sample colour\?[\s\S]*enter submit/ : shellMenu('sample-output'))
        const cols = await width()
        const shown = await choose(g, ask ? /Blue/ : /Allow once/i, [enter])
        const stored = await answered(g, name, ask ? 'Blue' : 'sample-output')
        g.score('narrow-' + name, '60 columns → ' + name, 'Detect the request and answer through Chat in 60 columns',
            cols === 60 && screen.waiting && shown && stored, 'cols=' + cols + ', waiting=' + screen.waiting + ', card=' + shown + ', recorded=' + stored)
    }
}))
