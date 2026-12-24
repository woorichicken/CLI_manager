import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { forkFirstMessage, forkSessionName, EXCERPT_TURN_MAX_CHARS } from '../../src/main/chatFork'
import type { ConversationTurn } from '../../src/shared/conversation'
import { cutText } from '../../src/shared/cutText'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'
import { parseCodexTranscript } from '../../src/main/transcript/codexTranscript'
import { createAgyTranscriptParser } from '../../src/main/transcript/agyTranscript'
import { opencodeTurns } from '../../src/main/transcript/opencodeTranscript'
import { OMO_TASK_RESULT_MAX } from '../../src/main/transcript/records'
import { AgentConversations } from '../../src/main/agentConversations'
import { claudeProjectSlug } from '../../src/main/TranscriptReader'
import { checkInboxInput, INBOX_TEXT_MAX } from '../../src/main/InboxStore'
import { cleanText } from '../../src/main/ChecklistStore'
import { readHostCatalogRows } from '../../src/shared/hostCatalog'
import { readSharedItem, SHARED_NAME_MAX } from '../../src/shared/sharedWork'

/**
 * T1136 — text cut to a length must not end on half an emoji (a lone surrogate, shown as «�»): thread names,
 * tool summaries and outputs, notices and excerpts. An emoji that ends exactly at the limit stays whole,
 * and plain text is cut at the same length as before.
 */

const row = (value: unknown): string => `${JSON.stringify(value)}\n`
const reply = (text: string): ConversationTurn => ({ role: 'assistant', ts: '2026-11-10T10:00:05.000Z', parts: [{ kind: 'text', text, phase: 'final_answer' }] })
const claudeTool = (command: string, output = 'ok') => parseClaudeTranscript(
    row({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command } }] } }) +
    row({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: output }] } })
)[0]?.parts.find((part) => part.kind === 'tool')

test('T1136: cutText drops only a lone high surrogate at the cut', () => {
    expect(cutText('👍🏽x', 3)).toBe('👍')
    expect(cutText(`${'x'.repeat(70)}🚀`, 72)).toBe(`${'x'.repeat(70)}🚀`)
    expect(cutText('abc', 3)).toBe('abc')
})

test('T1136: a thread name cut at an emoji drops its half and the space before it', () => {
    expect(forkSessionName('가'.repeat(70) + '🚀 배포')).toBe('가'.repeat(70) + ' · thread')
    expect(forkSessionName('가'.repeat(69) + ' ' + '🚀 배포')).toBe('가'.repeat(69) + ' · thread')
    expect(forkSessionName('p'.repeat(90))).toBe('p'.repeat(71) + ' · thread')
})

test('T1136: a Claude tool row and its cut output stay whole', () => {
    const tool = claudeTool(`echo ${'가'.repeat(114)}🚀`, 'x'.repeat(3999) + '🚀 done')
    if (tool?.kind !== 'tool') throw new Error('no tool')
    expect(tool.summary).toBe(`echo ${'가'.repeat(114)}`)
    expect(tool.output).toBe('x'.repeat(3999) + '\n… trimmed')
    expect(tool.output_size).toBe(4006)
})

test('T1136: Codex, agy and OpenCode tool summaries stay whole', () => {
    const command = 'c'.repeat(119) + '🚀 tail'
    const [codexTurn] = parseCodexTranscript(row({
        type: 'response_item',
        timestamp: '2026-11-10T10:00:00.000Z',
        payload: { type: 'function_call', name: 'shell', call_id: 'call_1', arguments: JSON.stringify({ cmd: command }) }
    }))
    const codexTool = codexTurn?.parts.find((part) => part.kind === 'tool')
    if (codexTool?.kind !== 'tool') throw new Error('no codex tool')
    expect(codexTool.summary).toBe('c'.repeat(119))

    const agy = createAgyTranscriptParser()
    agy.write(row({ step_index: 0, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-10T10:00:00.000Z', content: '', thinking: '', tool_calls: [{ name: 'run', args: { CommandLine: command } }] }))
    const agyTool = agy.snapshot()[0]?.parts.find((part) => part.kind === 'tool')
    if (agyTool?.kind !== 'tool') throw new Error('no agy tool')
    expect(agyTool.summary).toBe('c'.repeat(119))

    const [openTurn] = opencodeTurns([{
        id: 'msg_1',
        data: { role: 'assistant', time: { created: 1, completed: 2 }, finish: 'stop' },
        parts: [{ type: 'tool', tool: 'websearch', state: { status: 'completed', input: { query: command }, output: 'ok', metadata: {} } }]
    }])
    const openTool = openTurn?.parts.find((part) => part.kind === 'tool')
    if (openTool?.kind !== 'tool') throw new Error('no opencode tool')
    expect(openTool.summary).toBe('c'.repeat(119))
})

test('T1136: a fork excerpt cut at an emoji stays whole and keeps its cut mark', () => {
    const answer = 'x'.repeat(EXCERPT_TURN_MAX_CHARS - ' … (cut)'.length - 1) + '🚀 tail' + 'y'.repeat(20)
    const text = forkFirstMessage({ turns: [reply(answer)], turnIndex: 0, agent: 'claude', sourceName: 's', scope: 'excerpt', message: '', quote: false })
    expect(text.isWellFormed()).toBe(true)
    expect(text.includes(`${'x'.repeat(EXCERPT_TURN_MAX_CHARS - ' … (cut)'.length - 1)} … (cut)`)).toBe(true)
})

test('T1136: a capped Claude notice stays whole, and joining another notice adds no second ellipsis', () => {
    const content = 'n'.repeat(3999) + '🚀 tail'
    const at = '2026-11-10T10:00:00.000Z'
    const turns = parseClaudeTranscript(
        row({ type: 'system', subtype: 'informational', content, timestamp: at }) +
        row({ type: 'system', subtype: 'informational', content: 'next line', timestamp: '2026-11-10T10:00:00.500Z' })
    )
    const notice = turns.find((turn) => turn.parts.some((part) => part.kind === 'notice' && part.source === 'informational'))?.parts[0]
    if (notice?.kind !== 'notice') throw new Error('no notice')
    expect(notice.text).toBe('n'.repeat(3999) + '…')
    expect(notice.text.endsWith('……')).toBe(false)
})

test('T1136: an emoji ending exactly at the limit is kept whole', () => {
    expect(forkSessionName('가'.repeat(69) + '🚀 배포')).toBe('가'.repeat(69) + '🚀 · thread')

    const tool = claudeTool(`echo ${'가'.repeat(113)}🚀 done`, 'x'.repeat(3998) + '🚀 done')
    if (tool?.kind !== 'tool') throw new Error('no tool')
    expect(tool.summary).toBe(`echo ${'가'.repeat(113)}🚀`)
    expect(tool.summary.length).toBe(120)
    expect(tool.output).toBe('x'.repeat(3998) + '🚀\n… trimmed')
})

test('T1136: plain text is cut at exactly the same length as before', () => {
    const tool = claudeTool('c'.repeat(130), 'x'.repeat(4001))
    if (tool?.kind !== 'tool') throw new Error('no tool')
    expect(tool.summary).toBe('c'.repeat(120))
    expect(tool.output).toBe('x'.repeat(4000) + '\n… trimmed')
})

test('T1136: the cut result of an OmO task card stays whole', () => {
    const kept = 'x'.repeat(OMO_TASK_RESULT_MAX - 1)
    const report = `task completion name:scan id:st_1 agent:explore(m) status:completed duration:4.2s\nresult:"${kept}🚀 done"\nnext:Use task_send({ to: "st_1", message: "..." }) to continue.`
    const parts = parseClaudeTranscript(row({ type: 'user', promptSource: 'sdk', entrypoint: 'sdk-ts', message: { role: 'user', content: [{ type: 'text', text: report }] } })).flatMap((turn) => turn.parts)
    const card = JSON.stringify(parts)
    expect(card).toContain('"result_cut":true')
    expect(card).toContain(`"result":"${kept}"`)
})

test('T1136: inbox, checklist, other-Mac rows and shared items stay whole', () => {
    const cutAt = (max: number): string => 'x'.repeat(max - 1) + '🚀 tail'
    const inbox = checkInboxInput({ text: cutAt(INBOX_TEXT_MAX) })
    expect(inbox.ok && inbox.text).toBe('x'.repeat(INBOX_TEXT_MAX - 1))
    expect(cleanText(cutAt(200))).toBe('x'.repeat(199))
    expect(readHostCatalogRows([{ id: 'a', name: cutAt(300), tags: [cutAt(32)] }])[0]).toMatchObject({ name: 'x'.repeat(299), tags: ['x'.repeat(31)] })
    const shared = (text: string) => readSharedItem({ kind: 'inbox', id: 'a', rev: '0'.repeat(16), sessionId: 's', wants: 'login', text, url: null, at: 1 })
    expect(shared(cutAt(SHARED_NAME_MAX))).toMatchObject({ text: 'x'.repeat(SHARED_NAME_MAX - 1), cut: true })
    // spaces folded away leave the end of what was read inside the limit
    expect(shared('x' + ' '.repeat(SHARED_NAME_MAX - 2) + '🚀 tail')).toMatchObject({ text: 'x', cut: true })
})

test('T1136: the first message in the list of earlier conversations stays whole', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1136-'))
    try {
        const cwd = path.join(root, 'work')
        const id = '00000000-0000-0000-0000-000000001136'
        const dir = path.join(root, 'claude/projects', claudeProjectSlug(cwd))
        fs.mkdirSync(cwd)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, `${id}.jsonl`), row({ type: 'user', cwd, sessionId: id, timestamp: new Date().toISOString(), uuid: id, message: { role: 'user', content: 'x'.repeat(199) + '🚀 tail' } }))
        const service = new AgentConversations({
            sessions: () => [{ id: 'terminal', name: 'Terminal', cwd, type: 'regular' }],
            foreground: async () => ({ kind: 'shell', runningId: null, startedAt: null }),
            update: () => {},
            write: () => {},
            codexHome: () => path.join(root, 'codex'),
            claudeConfigDir: () => path.join(root, 'claude'),
            beforeResume: async () => {},
            waitForAgent: async () => true
        } as unknown as ConstructorParameters<typeof AgentConversations>[0])
        expect(JSON.stringify(await service.list('terminal'))).toContain(`"firstMessage":"${'x'.repeat(199)}"`)
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})
