import { test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { live, until, type Gold } from './opencode-gold/live'
import { reply } from './opencode-gold/provider'

test.skip(!process.env.GOLD_OUT, 'Opt in with the OpenCode gold runner')

// Count the real PTY writes after setup. Each live() has its own Electron process.
async function observe(g: Gold) {
    const app = g.app!.app
    await app.evaluate(({ app }) => {
        const load = process.getBuiltinModule('node:module')!.createRequire(app.getAppPath() + '/package.json')
        const terminal = load('node-pty/lib/terminal').Terminal.prototype
        const write = terminal.write
        const writes: string[] = []
        Object.assign(globalThis, { goldWrites: writes })
        terminal.write = function (data: string) {
            writes.push(String(data))
            return write.call(this, data)
        }
    })
    return () => app.evaluate(() => (globalThis as typeof globalThis & { goldWrites: string[] }).goldWrites.join(''))
}

const commands = {
    new: 'open a fresh home',
    redo: 'restore the previous answer',
    mod: 'open the model picker',
    compact: 'record one compaction',
    und: 'undo the first message',
    find: 'observe the native /btw completion in this short session',
    q: 'exit OpenCode',
    quit: 'exit OpenCode'
}

type Word = keyof typeof commands

function executed(word: Word, text: string, g: Gold) {
    switch (word) {
        case 'new': return text.includes('Ask anything') && !text.includes('first-message')
        case 'redo': return text.includes('first-message') && text.includes(reply('first-message')) && !text.includes('/redo to restore')
        case 'mod': return text.includes('Search models')
        case 'compact': return g.rows().filter(row => row.type === 'compaction').length === 1
        case 'und': return text.includes('/redo to restore') && text.includes('first-message')
        // In OpenCode 2.5.1 /find is conditional. With a single short turn the menu
        // resolves it to /btw. A second Enter would submit that different command.
        case 'find': return /┃\s*\/btw\s*$/m.test(text)
        case 'q':
        case 'quit': return text.includes('GOLD-OPENCODE-EXIT-0') && !text.includes('Alpha Gold')
    }
}

for (const word of Object.keys(commands) as Word[]) {
    const input = '/' + word
    test('T1867 OpenCode screen ' + input, () => live('screen-' + word, async g => {
        if (word === 'redo') {
            await g.key('/undo')
            await g.key('\r', 700)
            if (!await until(async () => (await g.screen()).includes('/redo to restore'))) throw new Error('Undo failed')
            await g.key('\x03', 500)
        }
        const before = await g.capture('before')
        if (!before.text.includes('Alpha Gold') || executed(word, before.text, g)) throw new Error('Unexpected initial screen')
        const writes = await observe(g)
        // Await the Chat sender through any retries, including when the UI changes view.
        const result = await g.page.evaluate(text => window.api.sendChatMessage('t1830', text), input)
        const status = result.status === 'rejected' ? result.reason : result.notice ? 'unconfirmed' : result.status
        await until(async () => executed(word, await g.screen(), g))
        const after = await g.capture('after')
        const ran = executed(word, after.text, g)
        const data = await writes()
        const enters = (data.match(/\r/g) ?? []).length
        const unexpected = g.rows().filter(row => row.type === 'user' && row.text !== 'first-message').length
        g.score(word, input, 'Send one Enter through Chat and ' + commands[word] + ' without a new user message',
            data.includes(input) && enters === 1 && ran && !unexpected,
            'Enter=' + enters + ', retries=' + Math.max(0, enters - 1) + ', observed=' + ran + ', extra users=' + unexpected + ', Chat=' + status)
    }, g => {
        if (word !== 'q' && word !== 'quit') return
        // Never hand a retry to an interactive shell after OpenCode exits. Keep the
        // terminal open for the capture, discarding any further lines without evaluation.
        writeFileSync(join(g.env.HOME, '.zshrc'), [
            "PROMPT='gold> '",
            'opencode() {',
            '  command opencode "$@"',
            '  print -r -- "GOLD-OPENCODE-EXIT-$?"',
            '  while IFS= read -r line; do :; done',
            '  exit',
            '}', ''
        ].join('\n'))
    }))
}
