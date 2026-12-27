import { test } from '@playwright/test'
import { live, until } from './opencode-gold/live'

test.skip(!process.env.GOLD_OUT, 'Opt in with the OpenCode gold runner')

for (const [cols, rows, count, width] of [[60, 30, 4, 50], [120, 30, 7, 55], [160, 20, 8, 0], [160, 14, 8, 0]]) {
    const size = cols + 'x' + rows
    test('T1857 OpenCode Chat ' + size, () => live('pane' + size, async g => {
        await g.page.evaluate(([x, y]) => window.api.resizeTerminal('t1830', x, y), [cols, rows])
        const sized = async () => {
            const screen = await g.output() as { cols?: number; rows?: number }
            return screen.cols === cols && screen.rows === rows
        }
        if (!await until(sized)) throw new Error('Terminal did not resize to ' + size)
        const long = '가나다라마바사아자차 '.repeat(80).trim()
        await g.send(long)
        const exact = await until(() => g.count(long) === 1)
        await g.capture('long')
        g.score('long', long, 'One identical long line in SQLite at ' + size,
            exact && await sized() && g.count(long) === 1, 'exact rows=' + g.count(long))
        await until(async () => (await g.output()).session.state === 'idle')
        const lines = Array.from({ length: count }, (_, i) =>
            width ? i + ' ' + '가나다라마바사아자차'.repeat(6).slice(0, width) : 'item ' + i).join('\n')
        const users = () => g.rows().filter(r => r.type === 'user')
        const before = users().length
        await g.key('\x1b[200~' + lines + '\x1b[201~', 350)
        await g.key('\r')
        if (!await until(() => users().length > before && g.session().idle_outcome === 'succeeded')) throw new Error('Native paste missing')
        const native = users()[before].text
        if (native !== lines && native !== lines + ' ') throw new Error('Native paste lost text')
        await g.capture('native')
        await until(async () => (await g.output()).session.state === 'idle')
        await g.send(lines)
        await until(() => users().length > before + 1)
        await g.capture('chat')
        const actual = users().slice(before + 1)
        g.score('lines', lines, 'All lines submitted once as in a single native paste at ' + size,
            await sized() && actual.length === 1 && actual[0].text === native,
            'rows=' + actual.length + ', lines=' + (actual[0]?.text?.split('\n').length ?? 0) + '/' + count +
            ', native length=' + native.length + ', Chat length=' + (actual[0]?.text?.length ?? 0))
    }))
}
