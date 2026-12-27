import { expect, test } from '@playwright/test'
import { live, until } from './opencode-gold/live'
import { observe } from './opencode-gold/observe'
import { duringCompletion, outcome, prepare, word } from './opencode-gold/completion'

test.skip(!process.env.GOLD_OUT, 'Opt in with the OpenCode gold runner')

const press = '\x1b[<0;9;3M'
const release = '\x1b[<0;9;3m'
const dialog = 'Search actions'

for (const route of ['Chat', 'API']) {
    for (const lag of [0, 200, 400]) {
        test('T1877 OpenCode mouse button during completion ' + route + ' ' + lag + 'ms', () => live('report-button-' + route + '-' + lag, async g => {
            const stats = await observe(g, lag)
            await g.key(press, 15)
            await g.key(release, 15)
            if (!await until(async () => (await g.screen()).includes(dialog))) throw new Error('No dialog')
            const { lines } = await g.output()
            const row = lines.findIndex(line => line.includes('Revert'))
            const over = '\x1b[<35;' + (lines[row].indexOf('Revert') + 3) + ';' + (row + 1) + 'M'
            await g.key('\x1b', lag + 350)
            expect(await g.screen()).not.toContain(dialog)
            await stats()
            const start = g.rows().length
            const status = await duringCompletion(g, route, lag, press, release, over)
            const result = await outcome(g, 'button', lag, start)
            const { data } = await stats()
            for (const key of [press, release, over]) expect(data).toContain(key)
            const enters = (data.match(/\r/g) ?? []).length
            const ok = result.dialog && !result.reverted && result.runs === 0 && enters === 1 && status === 'unconfirmed' && result.kept
            g.score('button', route + ' ' + lag + 'ms ' + word, 'Press Enter once, revert nothing, keep the command and report unconfirmed', ok,
                'runs=' + result.runs + ', Enter=' + enters + ', reply=' + status + ', reverted=' + result.reverted + ', draft=' + result.kept)
            expect(ok).toBe(true)
        }, prepare))
    }
}
