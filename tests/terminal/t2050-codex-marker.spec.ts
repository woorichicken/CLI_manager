import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { parseCodexTranscript } from '../../src/main/transcript/codexTranscript'
import { AgentHookBridge } from '../../src/main/AgentHookBridge'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { findStarredTurn, wordsOf } from '../../src/shared/stars'
import { REPLY_HEAD_MAX } from '../../src/shared/replyTo'
import { answerOpening, answerText } from '../../src/renderer/src/components/ChatView/threadTurns'
import { replyTurnIndex } from '../../src/renderer/src/components/ChatView/chatLib'
import { openComponentPage } from './fixtures/component-page'

const marker = '\ue200genui\ue202{"display_automation":{"automation_id":"sample"}}\ue201'
const other = marker.replace('automation_id', 'jawbone_id')
const code = ['~~~json', other, '~~~', '````text', '```', marker, '````', '`' + marker + '`'].join('\n')
const answer = 'Saved.\n\n' + marker + '\n' + other + 'Next.'
const timestamp = '2026-01-01T00:00:00Z'
const response = (content: string, role = 'assistant') => JSON.stringify({
    timestamp, type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text: content }] }
})
const event = (message: string) => JSON.stringify({ timestamp, type: 'event_msg', payload: { type: 'agent_message', message } })
const parsed = (text: string, role?: string) => parseCodexTranscript(response(text, role))[0]
const entry = `
import { createRoot } from 'react-dom/client'
import { ChatTurn } from '@r/components/ChatView/ChatTurn'
import '@r/components/ChatView/chat.css'
const copied = []
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => copied.push(value) } })
window.copied = copied
const turns = ${JSON.stringify([parsed(answer), parsed(code), parsed(marker, 'user'),
    {role:'assistant', parts:[{kind:'text',text:marker}], ts:timestamp}, parsed('genui{"example":1}'), parsed(marker.slice(0, -1))])}
createRoot(document.getElementById('root')).render(<div className="chat-view">
    {turns.map((turn, index) => <ChatTurn key={index} index={index} agent={index === 3 ? 'claude' : 'codex'} turn={turn}
        sessionId="sample" sessionName="Sample" answerNumber={index + 1} answerTotal={turns.length}
        working={false} waiting={false} last={false} />)}
</div>)
`

test('T2050 Codex answers and copies omit display markers but preserve code and user words', async () => {
    const { page, close } = await openComponentPage(entry, { appStyles: true })
    try {
        const turns = page.getByTestId('chat-turn')
        const first = turns.first()
        if (process.env.T2050_SHOTS) {
            for (const width of [1200, 900, 640]) {
                await page.setViewportSize({ width, height: 860 })
                await first.screenshot({ path: join(process.env.T2050_SHOTS, 'answer-' + width + '.png') })
            }
        }
        const shown = first.getByTestId('chat-answer')
        expect.soft(await shown.innerText()).not.toContain('genui')
        await expect(shown).toContainText('Saved.')
        await expect(shown).toContainText('Next.')
        for (const kind of ['markdown', 'text', 'for-agent']) await first.getByTestId('chat-copy-' + kind).click()
        const copies = await page.evaluate(() => (window as unknown as { copied: string[] }).copied)
        expect(copies).toHaveLength(3)
        for (const value of copies) {
            expect.soft(value).not.toContain('genui')
            expect(value).toContain('Saved.')
            expect(value).toContain('Next.')
        }
        await turns.nth(1).getByTestId('chat-copy-markdown').click()
        expect(await page.evaluate(() => (window as unknown as { copied: string[] }).copied.at(-1))).toBe(code)
        for (const index of [2, 3, 4, 5]) await expect(turns.nth(index)).toContainText('genui')
    } finally {
        await close()
    }
})

test('T2050 Codex hides only complete display markers in assistant prose before pairing records', () => {
    for (const line of [event(marker), response(other), response('  ' + marker)]) {
        expect(parseCodexTranscript(line)).toEqual([])
    }
    const turns = parseCodexTranscript(event('Done.') + '\n' + response('Done.' + other))
    expect(turns[0].parts).toEqual([{ kind: 'text', text: 'Done.' }])
    for (const text of [code, marker.slice(0, -1), marker.replace('display_automation', 'example')]) {
        expect(parsed(text).parts).toEqual([{ kind: 'text', text }])
    }
    expect(parsed(marker, 'user').parts).toEqual([{ kind: 'text', text: marker }])
})

test('T2050 a hook identifies the rollout and a remote copy agrees on first read, tail and append', async ({}, info) => {
    const id = '00000000-0000-4000-8000-000000000001'
    const home = info.outputPath('sample')
    const day = join(home, 'sessions', '2026', '01', '01')
    mkdirSync(day, { recursive: true })
    const file = join(day, 'rollout-' + id + '.jsonl')
    const copy = join(home, 'copy.jsonl')
    const reader = new TranscriptReader({ codexHome: () => home, claudeConfigDir: () => home,
        pinnedFile: (_, key) => key === 'remote' ? copy : undefined })
    const bridge = new AgentHookBridge(home)
    const ids: string[] = []
    bridge.on('agent-event', event => {
        if (event.tool === 'codex' && event.kind === 'turn-end' && event.cliSessionId) ids.push(event.cliSessionId)
    })
    writeFileSync(join(home, 'ev-test'), JSON.stringify({ climanager: { source: 'codex-notify' },
        payload: { type: 'agent-turn-complete', 'thread-id': id, 'last-assistant-message': 'First' + marker } }))
    try {
        bridge.start()
        await expect.poll(() => ids).toEqual([id])
    } finally {
        bridge.stop()
    }
    for (const [key, path, thread] of [['local', file, ids[0]], ['remote', copy, id]]) {
        writeFileSync(path, response('First' + marker) + '\n')
        expect(reader.read(key, 'codex', thread)?.turns).toMatchObject([parsed('First')])
        appendFileSync(path, event('Second' + other))
        const expected = parseCodexTranscript(response('First') + '\n' + event('Second'))
        const turns = reader.read(key, 'codex', thread)?.turns
        expect(turns).toMatchObject(expected)
        expect(turns?.[0].codexOriginalWords).toEqual(wordsOf({role:'assistant', ts:timestamp, parts:[
            { kind: 'text', text: 'First' + marker }, { kind: 'text', text: 'Second' + other }
        ]}))
        appendFileSync(path, '\n')
        expect(reader.read(key, 'codex', thread)?.turns).toEqual(turns)
        expect(reader.statusTurns(key, 'codex', thread)).toEqual(turns)
    }
})

test('T2050 an old star finds only the answer with its original marker fingerprint', () => {
    for (const text of [answer, 'Done. ' + marker, 'Long answer. '.repeat(2000) + other]) {
        const turn = parsed(text)
        const old = wordsOf({ role: 'assistant', ts: timestamp, parts: [{ kind: 'text', text }] })
        const twin = parsed(text.replaceAll('sample', 'different'))
        const read = { turns: [twin, parsed('Continue', 'user'), turn], totalTurns: 3, truncated: false }
        const star = { role: turn.role, turnTs: turn.ts, turnIndex: 0, words: old }
        expect(wordsOf(turn)).not.toEqual(old)
        expect(findStarredTurn(star, read)).toBe(2)
        expect(findStarredTurn({ ...star, mayGrow: true }, read)).toBe(2)
        expect(findStarredTurn(star, { ...read, turns: [twin], totalTurns: 1 })).toBe(-1)
        expect(findStarredTurn({ ...star, words: wordsOf(turn), turnIndex: 2 }, read)).toBe(2)
    }
})

test('T2050 an inline code marker identifies the quoted answer even without a time', () => {
    const turn = parsed('Use `' + marker + '` to show the card.')
    const plain = parsed('Use `` to show the card.')
    const quote = answerOpening(answerText(turn), REPLY_HEAD_MAX)
    expect(quote).toContain(marker)
    expect.soft(replyTurnIndex([turn], { at: timestamp, quote }, false)).toBe(0)
    expect.soft(replyTurnIndex([plain, turn], { at: null, quote }, true)).toBe(1)
    expect(replyTurnIndex([plain, turn, turn], { at: null, quote }, true)).toBe(-1)
})

test('T2050 an old reply does not go to another answer that keeps the marker as code', () => {
    const quoted = parsed('Saved.\n\n' + marker)
    const code = parsed('Saved. Use `' + marker + '` to show the card.')
    const quote = 'Saved.\n\n' + marker
    expect(replyTurnIndex([quoted], { at: null, quote }, true)).toBe(0)
    expect(replyTurnIndex([quoted, code], { at: null, quote }, true)).toBe(-1)
})

test('T2050 an old reply finds its answer after formatting and a cut inside a marker', () => {
    for (const text of [answer, '**Saved.** See [the list](https://example.com/a).\n\n' + marker, 'Saved. '.repeat(38) + other]) {
        const turn = parsed(text)
        const before = { ...turn, parts: [{ kind: 'text' as const, text }] }
        const quote = answerOpening(answerText(before), REPLY_HEAD_MAX)
        expect(quote).toContain('\ue200genui\ue202')
        if (text.length > REPLY_HEAD_MAX) expect(quote.endsWith('…')).toBe(true)
        const reply = { at: before.end_ts ?? before.ts, quote }
        const unrelated = parsed('Cancelled. ' + marker)
        expect.soft(replyTurnIndex([unrelated, turn], reply, false)).toBe(1)
        expect(replyTurnIndex([unrelated], reply, false)).toBe(-1)
        expect(replyTurnIndex([turn, parsed(text.replaceAll('sample', 'different'))], reply, false)).toBe(-1)
    }
})
