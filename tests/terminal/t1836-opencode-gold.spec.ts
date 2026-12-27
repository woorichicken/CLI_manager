import { test, type Locator } from '@playwright/test'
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

test('T1837 OpenCode permissions, changed question and project pattern', () => live('permissions', async g => {
    await g.send('reject-command')
    await snapshot(g, 'reject', shellMenu('rejected-sample'))
    const reject = await choose(g, /Reject/i, [right, right, enter])
    const interrupted = await until(() => g.session().idle_outcome === 'interrupted')
    const denied = toolsAfter(g, 'reject-command')
    await g.capture('rejected')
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

    await g.send('always-command')
    await snapshot(g, 'always', shellMenu('allowed-sample'))
    const inspect = await choose(g, /Always allow/i, [right])
    const preview = await until(async () => (await g.screen()).includes('printf *'), 2200)
    await g.capture('pattern')
    const scope = preview && await until(async () => {
        if (!await card(g).isVisible()) return false
        const text = await card(g).innerText()
        return text.includes('printf *') && /project/i.test(text)
    }, 1500)
    const pending = toolsAfter(g, 'always-command').some(p => p.state?.status === 'running')
    const confirm = preview && await choose(g, /Confirm always allow/i, [enter])
    const allowed = await answered(g, 'always-command', 'allowed-sample')
    await g.send('followup-command')
    const repeated = await answered(g, 'followup-command', 'followup-sample')
    g.score('always', 'always-command → Always allow → Confirm always allow → followup-command',
        'Show the project pattern before explicit confirmation, then allow a matching command without another prompt',
        inspect && scope && pending && confirm && allowed && repeated, 'preview=' + scope + ', pending=' + pending + ', confirm=' + confirm + ', followup=' + repeated)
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
