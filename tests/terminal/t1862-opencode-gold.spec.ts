import { test } from '@playwright/test'
import { live, until } from './opencode-gold/live'

test.skip(!process.env.GOLD_OUT, 'Opt in with the OpenCode gold runner')

test('T1862 OpenCode keeps unsupported custom answers out of the terminal', () => live('customReject', async g => {
    const card = g.chat.getByTestId('chat-prompt-card')
    const field = card.getByTestId('chat-prompt-custom-input')
    const submit = card.getByTestId('chat-prompt-custom-send')
    const error = card.getByTestId('chat-prompt-error')
    const panel = (text: string) => text.slice(text.lastIndexOf('┃  Questions')).replace(/ +$/gm, '').trimEnd()
    const resize = async (cols: number) => {
        await g.page.evaluate(width => window.api.resizeTerminal('t1830', width, 36), cols)
        if (!await until(async () => (await g.output() as { cols?: number }).cols === cols)) throw new Error('Terminal did not resize')
    }
    async function reject(name: string, text: string) {
        if (!await until(() => field.isVisible())) return false
        const before = await g.capture(name + '-before')
        await field.fill(text)
        await submit.click()
        const refused = await until(async () => await submit.isVisible() && await submit.isEnabled() &&
            await error.isVisible() && (await error.innerText()).includes('in the terminal'), 2000)
        const after = await g.capture(name)
        const unchanged = panel(before.text).includes('Type your own answer') && after.waiting && panel(before.text) === panel(after.text)
        const retained = await field.isVisible() && await field.inputValue() === text
        // On an old build, close the editor left open by the failed attempt before measuring the next answer.
        if (after.text.includes('esc close')) await g.key('\x1b')
        return refused && unchanged && retained
    }

    await resize(80)
    await g.key('custom-answer')
    await g.key('\r')
    const english = 'I would rather have a deep teal colour with a little grey in it, because the blue one looks too bright on the wall'
    const korean = '한'.repeat(34)
    const long = await reject('english', english)
    const wide = await reject('korean', korean)
    g.score('custom-overflow', '80 columns → ' + english + ' / ' + korean,
        'Keep wrapped answers in Chat, direct the user to Terminal and leave the OpenCode question unchanged',
        long && wide, 'english=' + long + ', korean=' + wide)

    await resize(120)
    const ellipsis = await reject('ellipsis', 'Green… maybe')
    const short = '삼각형'
    let recorded = false
    if (await until(() => field.isVisible())) {
        await field.fill(short)
        await submit.click()
        if (await g.visibleAnswer('custom-answer')) {
            const results = g.rows().flatMap(row => row.parts).filter(part => part.name === 'question')
            recorded = results.length === 1 && results[0].state?.status === 'completed' &&
                results[0].state.content?.[0]?.text?.includes('"Which sample shape?"="' + short + '"') === true
        }
    }
    g.score('custom-ellipsis', '120 columns → Green… maybe → ' + short,
        'Refuse the ellipsis before typing, preserve the question and accept one short replacement',
        ellipsis && recorded, 'ellipsis=' + ellipsis + ', replacement=' + recorded)
}))
