import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ConversationPart, ConversationTurn } from '../../src/shared/conversation'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { turnSegments, workBlockStartsOpen } from '../../src/renderer/src/components/ChatView/workBlocks'

/**
 * T535 — PR #384's red «Turn failed» over a turn's life (fb-1217-chat W4). The record shapes are the ones real Claude
 * transcripts on this Mac hold around `isApiErrorMessage` (143 files, 453 error records, counted 2026-12-17 — words
 * not copied): the error right after a tool's result, after thinking, two in a row, then the person sends again and
 * gets an answer.
 *
 *  1. After a tool: the tool stays a tool, the error is the turn's last text, marked; nothing else is. The Chat draws it
 *     as the turn's answer (the red notice), not inside the folded work block above it.
 *  2. Error → the person sends again → an answer: only the first turn's text is an error.
 *  3. Two errors in a row (each its own prompt), then an answer: two marked texts, the answer plain.
 *  4. Read as it grows (the reader's increments) — the tool, then the error, then the next turn: the error is in the
 *     turns once at every step, and a fresh reader (a reconnect, a reload) reads the same turns.
 */

const at = (s: number): string => new Date(Date.UTC(2026, 11, 17, 3, 0, s)).toISOString()
const line = (record: object): string => JSON.stringify(record)
const ERROR_TEXT = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"

const user = (uuid: string, parent: string | null, s: number, text: string): string =>
    line({ type: 'user', uuid, parentUuid: parent, timestamp: at(s), message: { role: 'user', content: text } })
const answer = (uuid: string, parent: string, s: number, text: string): string =>
    line({ type: 'assistant', uuid, parentUuid: parent, timestamp: at(s), message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn' } })
const thinking = (uuid: string, parent: string, s: number): string =>
    line({ type: 'assistant', uuid, parentUuid: parent, timestamp: at(s), message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'checking the folder' }] } })
const toolUse = (uuid: string, parent: string, s: number): string =>
    line({ type: 'assistant', uuid, parentUuid: parent, timestamp: at(s), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_t535', name: 'Bash', input: { command: 'ls' } }] } })
const toolResult = (uuid: string, parent: string, s: number): string =>
    line({ type: 'user', uuid, parentUuid: parent, timestamp: at(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_t535', content: 'a.txt' }] } })
const apiError = (uuid: string, parent: string, s: number, kind = 'connection_failed'): string =>
    line({
        type: 'assistant', uuid, parentUuid: parent, timestamp: at(s), isApiErrorMessage: true, apiError: kind,
        message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: ERROR_TEXT }], stop_reason: 'stop_sequence' }
    })

type Text = { text: string; error: boolean }
const texts = (turns: ConversationTurn[]): Text[] =>
    turns
        .filter((turn) => turn.role === 'assistant')
        .flatMap((turn) => turn.parts)
        .filter((part): part is Extract<ConversationPart, { kind: 'text' }> => part.kind === 'text')
        .map((part) => ({ text: part.text, error: part.error === true }))
const tools = (turns: ConversationTurn[]): number => turns.flatMap((turn) => turn.parts).filter((part) => part.kind === 'tool').length

test.describe('T535 a Claude turn that ended on an API error, over its life', () => {
    test('after a tool: the tool stays, the error is the last text, marked', () => {
        const turns = parseClaudeTranscript([user('u1', null, 0, '파일 봐줘'), toolUse('a1', 'u1', 2), toolResult('r1', 'a1', 3), apiError('e1', 'r1', 9)].join('\n'))
        expect(tools(turns)).toBe(1)
        expect(texts(turns)).toEqual([{ text: ERROR_TEXT, error: true }])
        const segments = turnSegments(turns.find((turn) => turn.role === 'assistant')!.parts)
        expect(segments.map((segment) => segment.kind)).toEqual(['work', 'answer'])
        expect(segments[1].parts).toEqual([expect.objectContaining({ text: ERROR_TEXT, error: true })])
        expect(workBlockStartsOpen({ live: false, waiting: false, last: false }, segments[0].parts, true)).toBe(false)
    })

    test('after thinking: the error is marked, the thinking is not a text', () => {
        const turns = parseClaudeTranscript([user('u1', null, 0, '진행'), thinking('t1', 'u1', 1), apiError('e1', 't1', 4, 'computer_slept')].join('\n'))
        expect(texts(turns)).toEqual([{ text: ERROR_TEXT, error: true }])
    })

    test('error, then sent again, then an answer: only the failed turn is red', () => {
        const turns = parseClaudeTranscript([user('u1', null, 0, '진행'), apiError('e1', 'u1', 4), user('u2', 'e1', 30, '진행'), answer('a2', 'u2', 40, '다 했습니다.')].join('\n'))
        expect(texts(turns)).toEqual([{ text: ERROR_TEXT, error: true }, { text: '다 했습니다.', error: false }])
    })

    test('two errors in a row, then an answer', () => {
        const turns = parseClaudeTranscript(
            [user('u1', null, 0, '진행'), apiError('e1', 'u1', 4), user('u2', 'e1', 30, '다시'), apiError('e2', 'u2', 34), user('u3', 'e2', 60, '다시'), answer('a3', 'u3', 70, '됐습니다.')].join('\n')
        )
        expect(texts(turns)).toEqual([{ text: ERROR_TEXT, error: true }, { text: ERROR_TEXT, error: true }, { text: '됐습니다.', error: false }])
    })

    test('read as it grows: the error is there once at every step, and a fresh reader reads the same', () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t535-'))
        try {
            const id = '00000000-0000-4000-8000-0000000c5350'
            const dir = path.join(home, 'projects', 'p')
            fs.mkdirSync(dir, { recursive: true })
            const file = path.join(dir, `${id}.jsonl`)
            const reader = new TranscriptReader({ claudeConfigDir: () => home, codexHome: () => home })
            fs.writeFileSync(file, [user('u1', null, 0, '파일 봐줘'), toolUse('a1', 'u1', 2), toolResult('r1', 'a1', 3)].join('\n') + '\n')
            expect(texts(reader.read('s', 'claude', id)!.turns)).toEqual([])
            fs.appendFileSync(file, apiError('e1', 'r1', 9) + '\n')
            const failed = reader.read('s', 'claude', id)!
            expect(failed.changed).toBe(true)
            expect(texts(failed.turns)).toEqual([{ text: ERROR_TEXT, error: true }])
            expect(reader.read('s', 'claude', id)!.changed).toBe(false)
            fs.appendFileSync(file, [user('u2', 'e1', 30, '다시'), answer('a2', 'u2', 40, '목록입니다.')].join('\n') + '\n')
            const grown = reader.read('s', 'claude', id)!
            expect(texts(grown.turns)).toEqual([{ text: ERROR_TEXT, error: true }, { text: '목록입니다.', error: false }])
            expect(tools(grown.turns)).toBe(1)
            const fresh = new TranscriptReader({ claudeConfigDir: () => home, codexHome: () => home }).read('s2', 'claude', id)!
            expect(JSON.stringify(texts(fresh.turns))).toBe(JSON.stringify(texts(grown.turns)))
            expect(fresh.turns.length).toBe(grown.turns.length)
        } finally {
            fs.rmSync(home, { recursive: true, force: true })
        }
    })
})
