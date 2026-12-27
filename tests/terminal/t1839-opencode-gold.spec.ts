import { test } from '@playwright/test'
import { live, until } from './opencode-gold/live'
import { reply } from './opencode-gold/provider'

test.skip(!process.env.GOLD_OUT, 'Opt in with the OpenCode gold runner')

test('T1839 OpenCode Stop after the first chunk', () => live('partial', async g => {
    const text = 'partial-stop'
    const first = reply(text).slice(0, -6)
    await g.send(text)
    const active = await until(async () => {
        const screen = await g.screen()
        return screen.includes(first) && screen.includes('esc interrupt')
    })
    await g.capture('streaming')
    const stop = g.chat.getByTestId('chat-stop')
    const clicked = active && await until(() => stop.isVisible())
    if (clicked) await stop.click()
    const quiet = await until(async () => !await g.working.isVisible() && (await g.output()).session.state === 'idle')
    const stopped = await g.capture('stopped')
    const saved = g.rows().filter(r => r.type === 'assistant').at(-1)?.parts.find(p => p.type === 'text')?.text
    const displayed = !!saved && (await g.chat.innerText()).includes(saved)
    const outcome = g.session().idle_outcome
    const pass = clicked && quiet && g.count(text) === 1 && outcome === 'interrupted' && saved === first && displayed &&
        stopped.text.includes(first) && !await g.chat.getByTestId('chat-api-error').isVisible()
    g.score('partial-stop', text, 'Stop during stream preserves partial answer in Chat without reporting failure', pass,
        'clicked=' + clicked + ', idle=' + quiet + ', outcome=' + outcome + ', partial=' + (saved === first) + ', visible=' + displayed)
}))
