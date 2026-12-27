import { expect, test } from '@playwright/test'
import { skipWaits } from './fixtures/skip-waits'
import { chatWrites } from './opencode-gold/writes'

skipWaits()

const paste = (s: string) => '\x1b[200~' + s + '\x1b[201~'

test('T1865 refuse the empty OpenCode shell switch before writing even when paste is unavailable', async () => {
    for (const text of ['!', '! ', '!\t', '!\u3000', '! \r\n']) {
        for (const enabled of [false, true]) {
            await expect(chatWrites('opencode', text, false, enabled)).rejects.toMatchObject({
                code: 'bad_request', message: 'Type a command after !', details: { written: false }
            })
        }
    }
})

test('T1865 OpenCode never wraps whitespace in a paste or types raw control keys', async () => {
    const spaces = ' '.repeat(200)
    expect(await chatWrites('opencode', spaces)).toEqual([spaces, '\r'])
    await expect(chatWrites('opencode', ' \n\t ')).rejects.toMatchObject({ details: { written: false } })
})

for (const agent of ['claude', 'codex']) {
    test('T1868 ' + agent + ' preserves nonempty whitespace in a paste as on main', async () => {
        for (const text of [' \n\t ', '\r\n ', '\n\n ']) {
            expect(await chatWrites(agent, text)).toEqual([paste(text.replaceAll('\r\n', '\n')), '\r'])
        }
        const spaces = ' '.repeat(200)
        expect(await chatWrites(agent, spaces)).toEqual([agent === 'codex' ? paste(spaces) : spaces, '\r'])
        expect(await chatWrites(agent, '')).toEqual(['\r'])
    })
}

test('T1865 pure space chunks keep their width and do not request a clipboard paste', async () => {
    const left = 'a'.repeat(60)
    const spaces = ' '.repeat(120)
    expect(await chatWrites('opencode', left + spaces + 'b')).toEqual([paste(left) + spaces + paste('b'), '\r'])
    const mention = 'a'.repeat(56) + ' @ab'
    expect(await chatWrites('opencode', mention)).toEqual([paste(mention) + ' ', '\r'])
})

test('T1865 mentions at a line boundary and bare at signs close before the first Enter', async () => {
    for (const text of ['look at this\n@notes.txt', '@', 'mail me @']) {
        expect(await chatWrites('opencode', text)).toEqual([paste(text + ' '), '\r'])
    }
})
