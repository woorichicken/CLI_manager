import { test } from '@playwright/test'
import { setTimeout as delay } from 'node:timers/promises'
import { live } from './opencode-gold/live'
import { observe } from './opencode-gold/observe'
import { duringCompletion, prepare, word } from './opencode-gold/completion'

test.skip(!process.env.GOLD_OUT, 'Opt in with the OpenCode gold runner')

const edits = { append: 'keep', clear: '\x03', replace: '\x15' }
for (const route of ['Chat', 'API']) {
    for (const lag of [0, 200, 400]) {
        test('T1871 OpenCode input during completion ' + route + ' ' + lag + 'ms', () => live('edit-' + route + '-' + lag, async g => {
            const stats = await observe(g, lag)
            for (const [name, key] of Object.entries(edits)) {
                await stats()
                const start = g.rows().length
                const status = await duringCompletion(g, route, lag, ...(name === 'replace' ? [key, 'draft'] : [key]))
                await delay(lag + 600)
                const { text } = await g.capture(name)
                const { data, frames } = await stats()
                if (!frames || !data.includes(word) || !data.includes(key)) throw new Error('Missing PTY observation for ' + name)
                const enters = (data.match(/\r/g) ?? []).length
                const users = g.rows().slice(start).filter(row => row.type === 'user')
                const tail = text.split('\n').map(line => line.trimEnd()).filter(Boolean).slice(-6).join('\n')
                const kept = name === 'append' ? /┃\s+\/goldreview\s*keep\s*$/m.test(tail)
                    : name === 'replace' ? /┃\s+draft\s*$/m.test(tail) : /^(?: *┃ *\n){3}/.test(tail)
                g.score(name, route + ' ' + lag + 'ms ' + word + ' ' + name,
                    'Do not submit, keep the edit and report unconfirmed',
                    enters === 1 && !users.length && kept && status === 'unconfirmed',
                    'runs=' + users.length + ', Enter=' + enters + ', reply=' + status + ', draft=' + kept)
                await g.key('\x15', lag + 350)
            }
        }, prepare))
    }
}
