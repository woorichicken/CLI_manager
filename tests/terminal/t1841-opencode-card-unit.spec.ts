import { test, expect } from '@playwright/test'
import { ConversationService, type ConversationMirror } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { readOpencodePrompt, openCodeKeys } from '../../src/main/opencodePrompt'
import { screens } from './fixtures/opencode/2.5.1/permissions.json'
import { screens as questions } from './fixtures/opencode/2.5.1/questions.json'

function read(rows: string[], session = 's', selected = 'Allow once') {
    return readOpencodePrompt(rows, (row, offset) => ({
        bg: rows[row].startsWith(selected, offset) ? 'active' : 'normal',
        bold: rows[row].startsWith('Colour', offset)
    }), session)
}

test('T1841 an incomplete, ambiguous, or stale panel cannot give permission', () => {
    expect(read(screens.first.slice(0, -2))).toBeNull()
    expect(read(screens.first, 's', 'unknown')).toBeNull()
    expect(read(screens.first.map(row => row.replace('$ printf', '$ other')))).toBeNull()
    expect(read(screens.first.map(row => row.replace('first-sample', '…')))).toBeNull()
    expect(read(screens.first, 'other')?.menu.signature).not.toEqual(read(screens.first)?.menu.signature)
    expect(read(questions.typed)?.menu.answerable).toBe(false)
    const menu = read(questions.custom)!.menu
    expect(() => openCodeKeys(menu, { signature: menu.signature, customText: 'word\r' + 'more' })).toThrow()
})

test('T1841 a move to Always allow cannot confirm the project permission', () => {
    const before = read(screens.always)!.menu
    const preview = read(screens.pattern, 's', 'Always allow')!.menu
    expect(openCodeKeys(before, { signature: before.signature, optionIndex: 1 }).map(k => k.data)).toEqual(['\x1b[C'])
    expect(preview.context).toContain('- printf *')
    expect(preview.signature).not.toBe(before.signature)
    expect(openCodeKeys(preview, { signature: preview.signature, optionIndex: 1 }).map(k => k.data)).toEqual(['\r'])
})

function harness() {
    let rows = screens.first
    let mark = 1
    let parsed: (id: string) => void = () => {}
    const writes: string[] = []
    const show = (next: string[]) => {
        rows = next
        mark++
        parsed('s')
    }
    const mirror: ConversationMirror = {
        screen: () => rows, flush: async () => true, lastOutputAt: () => mark, hasExited: () => false,
        showsAwaitingInput: () => true, inputBox: () => null, codexInput: () => null,
        opencodePrompt: (_, session) => read(rows, session), onParsed: fn => { parsed = fn; return () => {} }
    }
    const service = new ConversationService({
        session: () => ({ cwd: '/project', cliToolName: 'opencode' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror, hasTerminal: () => true, writeInput: (_, data) => { writes.push(data); show(screens.second) },
        type: async () => true, onChange: () => {}
    })
    return { service, show, writes, mirror }
}

test('T1841 a different request between the arrow and Enter receives no key', async () => {
    const { service, writes } = harness()
    try {
        const { signature } = (await service.getConversation('s')).prompt!
        expect(await service.answerPrompt('s', { signature, optionIndex: 2 })).toMatchObject({ reason: 'prompt_changed' })
        expect(writes).toEqual(['\x1b[D'])
    } finally { service.forget('s') }
})

test('T1841 reject a stale click even when an identical request returns', async () => {
    const { service, show, writes, mirror } = harness()
    try {
        const { signature } = (await service.getConversation('s')).prompt!
        show([])
        show(screens.first)
        expect(await service.answerPrompt('s', { signature, optionIndex: 0 })).toMatchObject({ reason: 'prompt_changed' })
        const fresh = (await service.getConversation('s')).prompt!
        expect(fresh.signature).not.toBe(signature)
        mirror.flush = async () => false
        expect(await service.answerPrompt('s', { signature: fresh.signature, optionIndex: 0 })).toMatchObject({ reason: 'not_answerable' })
        expect(writes).toEqual([])
    } finally { service.forget('s') }
})
