import { expect, test } from '@playwright/test'
import { chatWrites } from './opencode-gold/writes'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { screenRetry } from '../../src/main/screenLines'
import { retryWords } from '../../src/shared/conversation'

const dir = join(__dirname, 'fixtures/opencode/2.5.1')
const { retry, error }: Record<string, string[]> = JSON.parse(readFileSync(join(dir, 'retry.json'), 'utf8')).screens
const cases: { name: string; input: string }[] = JSON.parse(readFileSync(join(dir, 'chat.json'), 'utf8')).cases
const multiline = cases.find(entry => entry.name === 'multiline')!.input

test('T1840 read the live OpenCode retry reason and attempt without inventing a total', () => {
    const row = retry.find(line => line.includes('⚠ Retrying'))!
    const [, count, reason] = row.split(' · ')
    const attempt = Number(count.split(' ').at(-1))
    const parsed = screenRetry(retry)
    expect(parsed).toEqual({ reason, attempt })
    expect(retryWords(parsed!)).toBe(`Retrying ${attempt} — ${reason}`)
    expect(screenRetry(retry.map(line => line.replace(/in \d+s/, 'in 1s')))).toEqual(parsed)
})

test('T1840 a retry quoted in history or left above an idle composer is not active', () => {
    expect(screenRetry(error)).toBeNull()
    expect(screenRetry(retry.slice(0, -1))).toBeNull()
    expect(screenRetry(retry.flatMap(line => line.includes('⚠ Retrying') ? [line, '     A later reply'] : [line]))).toBeNull()
    expect(screenRetry(retry.map(line => line.includes('⚠ Retrying') ? '  ┃  ' + line : line))).toBeNull()
})

const paste = (text: string) => '\x1b[200~' + text + '\x1b[201~'
test('T1840 OpenCode submits all lines in one paste even if the draft scrolls', async () => {
    expect(await chatWrites('opencode', multiline.replaceAll('\n', '\r\n'))).toEqual([paste(multiline), '\r'])
})

test('T1840 only the single-line shell switch is a raw key', async () => {
    expect(await chatWrites('opencode', '!printf gold')).toEqual(['!' + paste('printf gold'), '\r'])
    for (const text of ['1', '!first\nsecond', 'plain @middle text', 'mail@example.org']) {
        expect(await chatWrites('opencode', text)).toEqual([paste(text), '\r'])
    }
    expect(await chatWrites('opencode', 'read @notes.txt')).toEqual([paste('read @notes.txt '), '\r'])
    await expect(chatWrites('opencode', '!printf gold', false, true, 'draft')).rejects.toMatchObject({ code: 'input_busy', details: { written: false } })
    await expect(chatWrites('opencode', '!printf gold', false, true, 'question')).rejects.toMatchObject({ code: 'awaiting_input', details: { written: false } })
})

test('T1840 controls and other agents keep bracketed paste', async () => {
    for (const [agent, text] of [['opencode', '\t' + multiline], ['claude', multiline], ['codex', multiline]]) {
        expect(await chatWrites(agent, text)).toEqual(['\x1b[200~' + text + '\x1b[201~', '\r'])
    }
})

test('T1840 a question after the paste prevents Enter', async () => {
    for (const text of [multiline, '!printf gold', '1']) {
        expect(await chatWrites('opencode', text, true)).toEqual([text[0] === '!' ? '!' + paste(text.slice(1)) : paste(text)])
    }
})

test('T1840 risky OpenCode keys are withheld when paste is unavailable', async () => {
    for (const text of [multiline, '!printf gold', '1']) {
        await expect(chatWrites('opencode', text, false, false)).rejects.toMatchObject({ code: 'input_busy', details: { written: false } })
    }
})

test('T1840 long pasted lines stay in one write and do not split a Unicode code point', async () => {
    const text = '한'.repeat(59) + '🟢' + 'text'.repeat(60)
    const [data, enter] = await chatWrites('opencode', text)
    const parts = [...data.matchAll(/\x1b\[200~(.*?)\x1b\[201~/gu)].map(m => m[1])
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.every(s => Buffer.from(s).toString() === s)).toBe(true)
    expect(parts.join('')).toBe(text)
    expect(enter).toBe('\r')
})
