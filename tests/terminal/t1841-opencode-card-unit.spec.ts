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

test('T1841 Chat offers Allow once and Reject', () => {
    const once = read(screens.always)!.menu
    const reject = read(screens.always, 's', 'Reject')!.menu
    expect(once.options.map(o => [o.index, o.label])).toEqual([[0, 'Allow once'], [2, 'Reject']])
    expect(reject.options.find(o => o.selected)?.index).toBe(2)
    const keys = (menu: typeof once, optionIndex: number) => openCodeKeys(menu, { signature: menu.signature, optionIndex })
    expect(keys(once, 0).map(k => k.data)).toEqual(['\r'])
    expect(keys(reject, 2).map(k => k.data)).toEqual(['\r'])
    const toReject = keys(once, 2)
    expect(toReject.map(k => k.data)).toEqual(['\x1b[D', '\r'])
    expect(toReject[1].ready({ menu: reject })).toBe(true)
    expect(keys(reject, 0).map(k => k.data)).toEqual(['\x1b[C', '\r'])
    for (const menu of [once, reject]) expect(() => keys(menu, 1)).toThrow()
})

test('T1841 Always allow is answered in Terminal', () => {
    const before = read(screens.always)!.menu
    const terminal = read(screens.pattern, 's', 'Always allow')!.menu
    expect(terminal).toMatchObject({ kind: 'permission', answerable: false, options: [], context: [], question: 'Answer this question in the terminal.' })
    expect(terminal.signature).not.toBe(before.signature)
    const redraw = screens.pattern.map(line => line.replace(/[\u2800-\u28ff]/g, '⠙'))
    expect(read(redraw, 's', 'Always allow')?.menu.signature).toBe(terminal.signature)
    for (const optionIndex of [0, 1, 2]) {
        expect(() => openCodeKeys(terminal, { signature: terminal.signature, optionIndex })).toThrow()
    }
    const old = { ...before, options: ['Allow once', 'Always allow', 'Reject'].map((label, index) => ({
        label, index, number: null, selected: index === 1
    })) }
    expect(() => openCodeKeys(old, { signature: old.signature, optionIndex: 1 })).toThrow()
    const enter = openCodeKeys(before, { signature: before.signature, optionIndex: 2 })[1]
    expect(enter.ready({ menu: terminal })).toBe(false)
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
        opencodePrompt: (_, session) => read(rows, session, rows === screens.pattern ? 'Always allow' : 'Allow once'), onParsed: fn => { parsed = fn; return () => {} }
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

test('T1841 Chat waits while Always allow is answered in Terminal', async () => {
    const { service, show, writes } = harness()
    try {
        show(screens.always)
        const first = (await service.getConversation('s')).prompt!
        show(screens.pattern)
        const current = await service.getConversation('s')
        expect(current).toMatchObject({ working: false, prompt: { answerable: false, kind: 'permission' } })
        expect(await service.send('s', 'sample')).toMatchObject({ status: 'rejected', reason: 'awaiting_input' })
        for (const optionIndex of [0, 1, 2]) {
            expect(await service.answerPrompt('s', { signature: first.signature, optionIndex })).toMatchObject({ reason: 'prompt_changed' })
            expect(await service.answerPrompt('s', { signature: current.prompt!.signature, optionIndex })).toMatchObject({ reason: 'not_answerable' })
        }
        expect(writes).toEqual([])
    } finally { service.forget('s') }
})
