import { expect, test } from '@playwright/test'
import { live } from './opencode-gold/live'
import { observe } from './opencode-gold/observe'
import { duringCompletion, outcome, prepare, word } from './opencode-gold/completion'

test.skip(!process.env.GOLD_OUT, 'Opt in with the OpenCode gold runner')

// A fresh PTY for each report so an earlier command cannot change the input state.
for (const [name, key] of Object.entries({ answer: '\x1b[?1;2c', mouse: '\x1b[<0;9;3m', wheel: '\x1b[<65;9;3M' })) {
    test('T1873 OpenCode submission after terminal report ' + name, () => live('report-' + name, async g => {
        const stats = await observe(g, 0)
        const start = g.rows().length
        const status = await duringCompletion(g, 'Chat', 0, key)
        const { runs, reverted, kept } = await outcome(g, name, 0, start)
        const { data, frames } = await stats()
        expect(frames).toBeGreaterThan(0)
        expect(data).toContain(key)
        expect(data).toContain(word)
        const enters = (data.match(/\r/g) ?? []).length
        const ok = !reverted && (name === 'mouse'
            ? runs === 0 && enters === 1 && status === 'unconfirmed' && kept
            : runs === 1 && enters === 2 && status === 'sent' && g.count('Review ') + g.count('Review') === 1)
        g.score(name, word + ' ' + name, name === 'mouse'
            ? 'Press Enter once, keep the command and report unconfirmed'
            : 'Run once and report sent despite a terminal report', ok,
            'runs=' + runs + ', Enter=' + enters + ', reply=' + status + ', reverted=' + reverted + ', draft=' + kept)
        expect(ok).toBe(true)
    }, prepare))
}
