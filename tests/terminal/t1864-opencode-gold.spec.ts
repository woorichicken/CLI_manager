import { test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { live, until, type Gold } from './opencode-gold/live'
import { reply } from './opencode-gold/provider'

test.skip(!process.env.GOLD_OUT, 'Opt in with the OpenCode gold runner')

// Send the literal draft even when Chat could instead choose an autocomplete row.
async function send(g: Gold, text: string) {
    await g.composer.fill(text)
    await g.chat.getByTestId('chat-send').click()
}

test('T1864 OpenCode empty shell inputs', () => live('emptyShell', async g => {
    // Replace the whole PTY writer inside this disposable Electron process. Even Enter
    // is captured. A blank bracketed paste reads a dummy marker only in this sink.
    const app = g.app!.app
    await app.evaluate(({ app }) => {
        const load = process.getBuiltinModule('node:module')!.createRequire(app.getAppPath() + '/package.json')
        const writes: string[] = []
        Object.assign(globalThis, { goldWrites: writes })
        load('node-pty/lib/terminal').Terminal.prototype.write = (data: string) => {
            writes.push(data.replace(/\x1b\[200~\s*\x1b\[201~/g, '<fake-clipboard>'))
        }
    })
    const drain = () => app.evaluate(() => (globalThis as typeof globalThis & { goldWrites: string[] }).goldWrites.splice(0))
    await g.key('gold-sink', 2600)
    if ((await drain()).join('') !== 'gold-sink') throw new Error('No isolated PTY sink')
    for (const [name, text] of [['bang', '!'], ['space', '! '], ['tab', '!\t']]) {
        await send(g, text)
        await delay(700)
        await until(() => g.chat.getByTestId('chat-composer-note').isVisible(), 1300)
        const draft = await g.composer.inputValue() === text
        const notice = await g.chat.getByText('Type a command after !', { exact: false }).isVisible()
        const chat = await drain()
        const cli = await g.clim('send', text)
        const refused = !cli.ok && 'timedOut' in cli && !cli.timedOut
        const control = await drain()
        await g.capture(name)
        const writes = chat.concat(control)
        g.score(name, text, 'Chat restores the draft with guidance. Chat and clim refuse without writing any key',
            draft && notice && refused && !writes.length,
            'Chat writes=' + chat.length + ', clim writes=' + control.length + ', marker=' + writes.join('').includes('<fake-clipboard>') +
            ', draft=' + draft + ', notice=' + notice + ', clim refused=' + refused)
    }
}))

for (const word of ['redo', 'red']) {
    test('T1864 OpenCode undo then ' + word, () => live(word, async g => {
        await g.key('/undo')
        await g.key('\r', 700)
        if (!await until(async () => (await g.screen()).includes('/redo to restore'))) throw new Error('Undo failed')
        await g.key('\x03', 500)
        await g.capture('undone')
        const text = '/' + word
        let picked = ''
        if (word === 'redo') {
            await g.composer.fill(text)
            if (await until(() => g.chat.getByTestId('chat-complete-row').first().isVisible(), 700)) {
                await g.composer.press('Enter')
                await delay(150)
                picked = await g.composer.inputValue()
            }
        }
        // Also exercise the exact sender independently of the selected Chat suggestion.
        await send(g, text)
        await until(async () => (await g.screen()).includes(reply('first-message')))
        const after = await g.capture('after')
        const restored = after.text.includes('first-message') && after.text.includes(reply('first-message'))
        const sent = g.rows().some(row => row.type === 'user' && row.text !== 'first-message')
        g.score(word, '/undo → clear → ' + text, 'Restore the original answer without a new prompt. Exact /redo wins over a related skill',
            restored && !sent && (word !== 'redo' || picked === '/redo '),
            'restored=' + restored + ', new prompt=' + sent + ', Chat choice=' + (picked || 'none'))
    }, g => {
        const dir = join(g.env.HOME, '.claude/skills/redo-worktree')
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'SKILL.md'), '---\nname: redo-worktree\ndescription: Gold test skill\n---\nSample.\n')
    }))
}

for (const [name, text] of [['twoLines', 'look at this\n@notes.txt'], ['at', '@'], ['mail', 'mail me @'], ['digit', '1']]) {
    test('T1864 OpenCode literal ' + name, () => live(name, async g => {
        await send(g, text)
        const expected = name === 'digit' ? text : text + ' '
        await until(() => g.rows().some(row => row.type === 'user' && row.text !== 'first-message'), 8500)
        await delay(300)
        await g.capture(name)
        const users = g.rows().filter(row => row.type === 'user' && row.text !== 'first-message')
        g.score(name, text, 'One user row, no unwanted completion, one terminating space only after a mention',
            users.length === 1 && users[0].text === expected, 'rows=' + JSON.stringify(users.map(row => row.text?.replaceAll('\n', '↵'))))
    }, g => writeFileSync(join(g.project, 'notes.txt'), 'sample')))
}

test('T1864 OpenCode literal slash', () => live('slash', async g => {
    await send(g, '/')
    await delay(3800)
    const screen = await g.capture('slash')
    const users = g.rows().filter(row => row.type === 'user')
    const menu = /Select agent|Switch agent|Search agents/i.test(screen.text)
    g.score('slash', '/', 'Open the native agent picker without sending a model prompt', menu && users.length === 1,
        'agent picker=' + menu + ', user rows=' + users.length)
}))

test('T1864 OpenCode unknown slash draft', () => live('unmatched', async g => {
    const text = '/gold-probe'
    await send(g, text)
    await until(() => g.chat.getByTestId('chat-composer-note').isVisible(), 14000)
    const screen = await g.capture('unmatched')
    const draft = await g.composer.inputValue() === text
    const intact = screen.text.includes('No matching commands') && screen.text.includes(text)
    g.score('unmatched', text, 'Unmatched literal slash command stays in Terminal and returns to Chat without submission',
        draft && intact && !g.count(text), 'draft=' + draft + ', retained=' + intact + ', rows=' + g.count(text))
}))
