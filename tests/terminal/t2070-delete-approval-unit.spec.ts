import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { maskSnapshot } from '../../src/main/phone/phoneApi'
import { readPrompt } from '../../src/main/promptScreen'

const recorded = (name: string) => readFileSync(join(__dirname, 'fixtures/prompts', `claude-2.1.357-${name}.txt`), 'utf8').trimEnd().split('\n')

for (const width of [56, 110]) {
    test(`T2070 only a cut delete needs the terminal explanation at ${width} columns`, () => {
        const rows = recorded(`timed-rm-${width}`)
        const full = readPrompt(rows, 'claude')!
        expect(full.answerable).toBe(true)
        expect(full.deleteCommandCut).toBeUndefined()

        const tail = rows.slice(rows.findLastIndex(row => row.startsWith(' D=$(printf')))
        const cut = readPrompt(tail, 'claude')!
        expect(cut.answerable).toBe(false)
        expect(cut.deleteCommandCut).toBe(true)
        expect(cut.context).toContain(tail[0].trim())
    })
}

test('T2070 a delete beyond the card limit stays blocked even with its top edge visible', () => {
    const rows = recorded('timed-rm-110').flatMap(row => row.startsWith(' D=$(printf')
        ? [...Array.from({ length: 61 }, (_, i) => ' │ echo ' + i), row] : [row])
    const menu = readPrompt(rows, 'claude')!
    expect(menu.answerable).toBe(false)
    expect(menu.deleteCommandCut).toBe(true)
})

test('T2070 an ordinary long command keeps its actions and has no delete warning', () => {
    const menu = readPrompt(recorded('bash-60-lines'), 'claude')!
    expect(menu.answerable).toBe(true)
    expect(menu.deleteCommandCut).toBeUndefined()
})

test('T2070 a missing top edge alone changes the reason and notifies the views in both directions', async () => {
    const rows = recorded('timed-rm-110').map(row => row.replace('❯ 1. Yes', '  1. Yes'))
    const full = rows.slice(rows.findLastIndex(row => /^─{8,}/.test(row)))
    const cut = full.slice(1)
    let screen = full
    let count = 1
    const changes: number[] = []
    const service = new ConversationService({
        session: () => ({ cwd: '/w', cliToolName: 'claude' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror: {
            screen: () => screen, flush: async () => true, lastOutputAt: () => count, outputCount: () => count,
            hasExited: () => false, showsAwaitingInput: () => false, inputBox: () => ({ typed: '' }), codexInput: () => null
        },
        hasTerminal: () => true, writeInput: () => undefined, type: async () => true,
        onChange: (_id, revision) => changes.push(revision)
    })
    service.subscribe('s')
    try {
        const original = await service.getConversation('s')
        expect(original.prompt?.answerable).toBe(false)
        expect(original.prompt?.deleteCommandCut).toBeUndefined()
        changes.length = 0
        for (const next of [cut, full]) {
            screen = next
            count++
            const snapshot = await service.getConversation('s')
            expect(snapshot.prompt).toEqual(next === cut ? { ...original.prompt, deleteCommandCut: true } : original.prompt)
            expect(maskSnapshot(snapshot, line => line).prompt).toEqual(snapshot.prompt)
            count++
            expect((await service.getConversation('s')).revision).toBe(snapshot.revision)
        }
        expect(changes).toEqual([original.revision + 1, original.revision + 2])
    } finally {
        service.unsubscribe('s')
    }
})
