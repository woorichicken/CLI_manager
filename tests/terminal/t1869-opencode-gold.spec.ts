import { test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { live, until, type Gold } from './opencode-gold/live'
import { observe, send } from './opencode-gold/observe'
import { reply } from './opencode-gold/provider'

test.skip(!process.env.GOLD_OUT, 'Opt in with the OpenCode gold runner')

function prepare(g: Gold) {
    const root = join(g.project, '.opencode/command')
    mkdirSync(join(root, 'ops'), { recursive: true })
    writeFileSync(join(root, 'ops/rotate.md'), 'Rotate sample\n')
    writeFileSync(join(root, 'goldreview.md'), 'Review sample\n')
}

for (const route of ['Chat', 'API']) {
    for (const lag of [0, 200, 400]) {
        test('T1869 OpenCode slash replies ' + route + ' ' + lag + 'ms', () => live('replies-' + route + '-' + lag, async g => {
            await g.key('/ops/rotate ')
            await g.key('\r')
            const native = () => g.rows().filter(row => row.type === 'user')[1]?.text
            if (!await until(() => !!native()) || !native()?.includes('Rotate sample')) throw new Error('No native nested command')
            const expanded = native()!
            if (!await until(async () => (await g.screen()).includes(reply(expanded)))) throw new Error('Missing native response')
            await g.capture('native')
            const stats = await observe(g, lag)
            const inputs = { hosts: '/etc/hosts', log: '/tmp/build.log', api: '/api/users', nested: '/ops/rotate',
                suffix: '/rotate', upper: '/GOLDREVIEW', undo: '/undo' }
            for (const [name, text] of Object.entries(inputs)) {
                const undo = name === 'undo'
                const upper = name === 'upper'
                const rotate = name === 'suffix' || name === 'nested'
                if (undo) {
                    await g.key('undo-sample')
                    await g.key('\r')
                    if (!await until(async () => (await g.screen()).includes(reply('undo-sample')))) throw new Error('Missing undo target')
                }
                await stats()
                const before = g.rows().filter(row => row.type === 'user').length
                const status = await send(g, route, text)
                await delay(lag + 650)
                const { text: screen } = await g.capture(name)
                const { data, frames } = await stats()
                if (!frames || !data.includes(text)) throw new Error('No PTY observation for ' + name)
                const enters = (data.match(/\r/g) ?? []).length
                const users = g.rows().filter(row => row.type === 'user').slice(before)
                const reverted = /┃\s+1 message reverted/.test(screen) && /┃\s+undo-sample\s*$/m.test(screen)
                const runs = undo ? Number(reverted) : users.length
                const correct = undo ? reverted && !users.length : upper ? !runs : runs === 1 && users[0].text === (rotate ? expanded : text)
                const expected = upper ? 'Do not execute a different spelling or report it sent'
                    : undo ? 'Undo once without resending the restored text and report sent'
                        : 'Record the ' + (rotate ? 'native nested expansion' : 'literal path') + ' once and report sent'
                g.score(name, route + ' ' + lag + 'ms ' + text, expected,
                    correct && (upper ? status !== 'sent' : status === 'sent') && enters === (name === 'suffix' ? 2 : 1),
                    'runs=' + runs + ', users=' + users.length + ', Enter=' + enters + ', reply=' + status)
                if (!runs && !undo) await g.key('\x15', lag + 350)
            }
        }, prepare))
    }
}
