import { test } from '@playwright/test'
import { live, until, type Gold } from './opencode-gold/live'
import { chatWrites } from './opencode-gold/writes'

test.skip(!process.env.GOLD_OUT, 'Opt in with the OpenCode gold runner')

const paste = (text: string) => '\x1b[200~' + text + '\x1b[201~'
const inputs = {
    shell: '!printf gold-hello',
    command: '/mod',
    mention: 'end @gold-pr',
    middle: 'middle @gold-pr word'
}
const criteria = {
    shell: 'Execute exactly one shell command as when typed, with no user prompt',
    command: 'First Enter opens the native model picker without submitting a message or selecting a model',
    mention: 'Submit the unchanged final word with a terminating space, without completing it',
    middle: 'One literal user message without completing the middle word'
}

async function compare(g: Gold, name: keyof typeof inputs, mode: 'typed' | 'pasted' | 'app') {
    const text = inputs[name]
    const start = g.rows().length
    const label = name + '-' + mode
    let ok = true
    if (mode === 'app') {
        ok = (await g.clim('send', text)).ok
    } else {
        await g.key(mode === 'pasted' ? paste(text) : text, 350)
        await g.capture(label + '-input')
        await g.key('\r', 500)
    }
    if (name === 'shell' || name === 'middle') await until(() => g.rows().length > start)
    const after = await g.capture(label)
    const rows = g.rows().slice(start)
    const users = rows.filter(row => row.type === 'user')
    const shell = rows.filter(row => row.type === 'shell').length === 1 && !users.length
    const literal = users.length === 1 && users[0].text === (name === 'mention' ? text + ' ' : text) && !rows.some(row => row.type === 'shell')
    const picked = name === 'command' ? after.text.includes('Search models') :
        after.text.includes('end @gold-probe') && !after.text.includes('Gold test skill')
    if (name === 'command' || name === 'mention') {
        await g.key('\x1b')
        await g.key('\x15')
    }
    if (name === 'shell' || name === 'middle') await until(async () => (await g.output()).session.state === 'idle', 1200)
    return { shell, literal, selected: picked && !shell && !users.length, ok }
}

test('T1846 OpenCode keys, paste and app submission', () => live('prefix', async g => {
    for (const name of Object.keys(inputs) as (keyof typeof inputs)[]) {
        const typed = await compare(g, name, 'typed')
        const pasted = await compare(g, name, 'pasted')
        const app = await compare(g, name, 'app')
        const match = name === 'shell' ? typed.shell && pasted.literal && app.shell :
            name === 'mention' ? typed.selected && pasted.selected && app.literal && app.ok :
            name === 'middle' ? typed.literal && pasted.literal && app.literal && app.ok :
            typed.selected && pasted.selected && app.selected && !app.ok
        const result = (v: typeof typed) => v.shell ? 'shell' : v.literal ? 'literal' : v.selected ? 'selection' : 'other'
        g.score(name, inputs[name], criteria[name], match,
            'keys=' + result(typed) + ', paste=' + result(pasted) + ', app=' + result(app) + ', send ok=' + app.ok)
    }
    const shell = '!printf gold-chat'
    const previous = g.rows().length
    await g.send(shell)
    const ran = await until(async () => /┃  gold-chat\s*$/m.test(await g.screen()))
    await g.capture('chat-shell')
    const result = g.rows().slice(previous)
    g.score('chat-shell', shell, 'Chat runs the shell command once and its output is recorded without a model turn',
        ran && result.filter(r => r.type === 'shell').length === 1 && !result.some(r => r.type === 'user'), 'output=' + ran)
    await until(async () => (await g.output()).session.state === 'idle')
    const text = ':\n!printf gold\n:'
    const start = g.rows().length
    await g.send(text)
    await until(() => g.rows().length > start)
    const actual = g.rows().slice(start).find(r => r.type === 'user')?.text
    const visible = (actual === text || actual === text + ' ') && await g.visibleAnswer(actual)
    await g.capture('multiline-shell')
    const changed = g.rows().slice(start)
    g.score('multiline-shell', text, 'Keep the middle line literal in one folded paste with no shell execution',
        visible && changed.filter(r => r.type === 'user').length === 1 && !changed.some(r => r.type === 'shell'),
        'answer=' + visible + ', trailing space=' + (actual === text + ' '))
}))

const selection = (g: Gold) => g.page.evaluate(async () =>
    (await window.api.getConversation('t1830'))?.prompt?.options.find(o => o.selected)?.label)

test('T1847 OpenCode question or permission appears between check and write', () => live('collision', async g => {
    for (const scenario of ['question', 'permission']) {
        const question = scenario === 'question'
        const visible = question ? /enter submit/ : /Permission required[\s\S]*Allow once/
        const text = question ? '1' : 'a1r'
        const writes = await chatWrites('opencode', text, true)
        const outcomes: boolean[] = []
        for (const [mode, keys] of [['typed', text], ['pasted', paste(text)], ['shift', '\x1b[13;2u'], ['app', writes[0]]]) {
            const label = scenario + '-' + mode
            const start = g.rows().length
            await g.key(scenario)
            await g.key('\r')
            if (!await until(async () => visible.test(await g.screen()))) throw new Error('Missing ' + label)
            await g.capture(label + '-before')
            const before = await selection(g)
            await g.key(keys, 400)
            const after = await g.capture(label)
            const same = question || (!!before && before === await selection(g))
            const pending = visible.test(after.text) && after.waiting && same
            outcomes.push(pending)
            if (question && mode === 'typed') {
                const answered = await until(() => g.rows().slice(start).some(r =>
                    r.parts.some(p => p.state?.content?.some(c => c.text?.includes('="Blue"')))))
                if (!answered) throw new Error('Missing native numeric shortcut')
            }
            // Close the custom editor before dismissing the question. Never press Enter to clean up.
            for (let i = 0; i < 3 && visible.test(await g.screen()); i++) await g.key('\x1b', 350)
            if (!await until(async () => /Build · Alpha Gold/.test(await g.screen()))) throw new Error('Still open: ' + label)
        }
        const [typed, pasted, shift, app] = outcomes
        g.score(scenario + '-race', text, 'A racing paste and Shift+Enter leave the dialog pending, with no later submit',
            typed === !question && pasted && shift && app && writes.length === 1,
            'pending keys/paste/shift/app=' + outcomes.join('/') + ', app writes=' + writes.length)
    }
}))
