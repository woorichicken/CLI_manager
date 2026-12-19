import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import type { TerminalMirror } from '../../src/main/TerminalMirror'
import { remoteChatPath } from '../../src/main/RemoteFiles'

/**
 * T703 — a remote session's Chat names a host file as `~/…` (12-19: «CLI 피드백 june», a daemon session on
 * macmini-june, answered `~/Downloads/_batches/…/review/CLImanger/index.html`). The click asks RemoteFiles for that
 * path; RemoteFiles opens only what `remoteMentionedPaths` lists. That list must hold the same `~/…` path the click
 * asks for — it held none, so every `~/…` link was refused as «not named».
 */

const HOST_CWD = '/Users/june/Downloads/CLImanger'
let counter = 0
let parent: string | null = null
function record(fields: Record<string, unknown>): string {
    const uuid = `70300000-0000-4000-8000-${String(++counter).padStart(12, '0')}`
    const line = JSON.stringify({ uuid, parentUuid: parent, timestamp: new Date(Date.UTC(2026, 11, 19, 1, 0, counter)).toISOString(), sessionId: 's', ...fields })
    parent = uuid
    return line
}

test.describe('T703 a remote chat\'s ~/ links', () => {
    test('the paths the chat names are the paths a click on them asks for', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t703-'))
        try {
            const file = path.join(dir, 'copy.jsonl')
            const answer = [
                'The review page is `~/Downloads/_batches/june-feedback-1218/review/CLImanger/index.html` (28 items) and',
                '~/Downloads/_batches/june-feedback-1218/review/solhun-web-page/index.html',
                'Notes in `docs/notes.md` and /Users/june/Downloads/_batches/table.json.'
            ].join('\n')
            fs.writeFileSync(file, [
                record({ type: 'user', message: { role: 'user', content: 'where is the review page?' } }),
                record({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: answer }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } } })
            ].join('\n') + '\n')
            const service = new ConversationService({
                session: () => ({ remoteHost: 'macmini-june', cliToolName: 'claude', cliSessionId: '08de813d-822f-4245-855a-59749b6c9fa7' }),
                reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent', pinnedFile: () => file }),
                mirror: {} as TerminalMirror,
                hasTerminal: () => true,
                writeInput: () => undefined,
                type: async () => true,
                onChange: () => undefined
            })
            const named = await service.remoteMentionedPaths('s1', HOST_CWD)
            for (const raw of [
                '~/Downloads/_batches/june-feedback-1218/review/CLImanger/index.html',
                '~/Downloads/_batches/june-feedback-1218/review/solhun-web-page/index.html',
                'docs/notes.md',
                '/Users/june/Downloads/_batches/table.json'
            ]) {
                expect(named.has(remoteChatPath(raw, HOST_CWD)), raw).toBe(true)
            }
            expect(named.has(remoteChatPath('~/.ssh/id_rsa', HOST_CWD))).toBe(false)
            expect([...named].some((p) => p.startsWith(`${HOST_CWD}/Downloads/`))).toBe(false)
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })
})
