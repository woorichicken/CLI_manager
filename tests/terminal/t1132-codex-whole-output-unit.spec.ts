import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { TranscriptReader, claudeProjectSlug } from '../../src/main/TranscriptReader'
import type { ToolPart } from '../../src/shared/conversation'

/**
 * T1132 — «Show all» on a cut Codex tool output: the whole is the same text the cut one began. Codex records an output as
 * a string or as text blocks; the chat put a line break between the blocks and «Show all» did not, so its lines ran
 * together. Claude's blocks are joined with nothing in both, and stay so. Electron-less.
 */

const ID = '00000000-0000-4000-8000-000000001072'
const AT = '2026-12-24T01:00:00.000Z'
const LONG = 'x'.repeat(5000)
const CUT = '\n… trimmed'

const homes: string[] = []
test.afterEach(() => {
    for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true })
})

function readerOf(file: (home: string) => string, rows: unknown[]): TranscriptReader {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't1132-'))
    homes.push(home)
    const target = file(home)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, rows.map((row) => JSON.stringify(row) + '\n').join(''))
    return new TranscriptReader({ claudeConfigDir: () => home, codexHome: () => home })
}

async function shown(reader: TranscriptReader, agent: 'claude' | 'codex', cwd?: string): Promise<{ tool: ToolPart; whole: string | null }> {
    const tool = reader.read('s1', agent, ID, cwd)!.turns.flatMap((turn) => turn.parts).find((part): part is ToolPart => part.kind === 'tool')!
    return { tool, whole: await reader.toolOutput('s1', tool.output_ref ?? tool.call_id!) }
}

const codex = (output: unknown, kind: 'custom_tool_call' | 'function_call' = 'custom_tool_call') => shown(readerOf(
    (home) => path.join(home, 'sessions/2026/12/24', `rollout-2026-12-24T01-00-00-${ID}.jsonl`),
    [
        { timestamp: AT, type: 'session_meta', payload: { id: ID } },
        { timestamp: AT, type: 'response_item', payload: { type: kind, call_id: 'call_1', name: 'exec', ...(kind === 'function_call' ? { arguments: '{"cmd":"rg x"}' } : { input: 'text(1); text(2)' }) } },
        { timestamp: AT, type: 'response_item', payload: { type: `${kind}_output`, call_id: 'call_1', output } }
    ]
), 'codex')

const claude = (content: unknown) => shown(readerOf(
    (home) => path.join(home, 'projects', claudeProjectSlug('/w'), `${ID}.jsonl`),
    [
        { type: 'user', uuid: 'u1', timestamp: AT, message: { role: 'user', content: 'run it' } },
        { type: 'assistant', uuid: 'a1', timestamp: AT, message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'rg x' } }] } },
        { type: 'user', uuid: 'r1', timestamp: AT, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content }] } }
    ]
), 'claude', '/w')

/** The cut one is the start of the whole, and the size it names is the whole's. */
function goesOn({ tool, whole }: { tool: ToolPart; whole: string | null }): void {
    expect(tool.output.endsWith(CUT)).toBe(true)
    expect(whole!.startsWith(tool.output.slice(0, -CUT.length))).toBe(true)
    expect(whole!.length).toBe(tool.output_size)
}

const texts = (...parts: string[]) => parts.map((text) => ({ type: 'input_text', text }))

for (const kind of ['custom_tool_call', 'function_call'] as const) {
    test(`T1132 a Codex ${kind} output of several blocks keeps its line breaks when shown whole`, async () => {
        const read = await codex(texts('Script completed', 'src/a.ts:1: first', 'src/b.ts:2: second', LONG), kind)
        expect(read.whole).toBe(`Script completed\nsrc/a.ts:1: first\nsrc/b.ts:2: second\n${LONG}`)
        goesOn(read)
    })
}

test('T1132 a picture between Codex text blocks adds no empty line', async () => {
    const [first, second] = texts('before', LONG)
    const read = await codex([first, { type: 'input_image', image_url: 'data:image/png;base64,AAAA' }, second])
    expect(read.whole).toBe(`before\n${LONG}`)
    goesOn(read)
})

test('T1132 a Codex output of one string or one block is handed back as it is', async () => {
    const text = `\n  first\n\nsecond  \n${LONG}\n\n`
    for (const output of [text, texts(text)]) {
        const read = await codex(output)
        expect(read.whole).toBe(text)
        goesOn(read)
    }
})

test('T1132 a Codex output that holds no text list is still not found', async () => {
    expect((await codex(undefined)).whole).toBeNull()
    expect((await codex({ success: true })).whole).toBeNull()
})

test('T1132 Claude blocks stay joined with nothing between them', async () => {
    const read = await claude([{ type: 'text', text: 'one ' }, { type: 'text', text: 'line\n' }, { type: 'text', text: LONG }])
    expect(read.whole).toBe(`one line\n${LONG}`)
    goesOn(read)
})
