import { expect, test } from '@playwright/test'
import { Terminal } from '@xterm/headless'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readPrompt } from '../../src/main/promptScreen'
import { quickApprovalOptions } from '../../src/renderer/src/components/ChatView/quickApprovals'

const folder = join(__dirname, 'fixtures/prompts')
const pairs: Record<string, number[]> = {
    'claude-2.1.312-permission.txt': [1, 4],
    'claude-2.1.319-permission-bash.txt': [1, 4],
    'claude-2.1.351-permission-report-hint.txt': [1, 4],
    'claude-2.1.357-bash-12-lines.txt': [1, 4],
    'claude-2.1.357-bash-60-lines.txt': [1, 4],
    'claude-2.1.357-timed-rm-110.txt': [1, 2],
    'claude-2.1.357-timed-rm-56.txt': [1, 2],
    'codex-0.166-exec-approval.txt': [1, 3],
    'codex-0.166-patch-approval.txt': [1, 3]
}
const mcp = ['claude-2.1.319-mcp-elicitation.txt', 'claude-2.1.319-mcp-elicitation-decline.txt']
const screens = readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter(file => /\.(txt|ans)$/.test(file))

async function screenRows(file: string): Promise<string[]> {
    const data = readFileSync(join(folder, file), 'utf8')
    if (file.endsWith('.txt')) return data.trimEnd().split('\n')
    const terminal = new Terminal({ cols: 110, rows: 36, allowProposedApi: true })
    try {
        await new Promise<void>(resolve => terminal.write(data, resolve))
        return Array.from({ length: terminal.rows }, (_, i) => terminal.buffer.active.getLine(i)!.translateToString(true))
    } finally {
        terminal.dispose()
    }
}

test('T2059 all recorded approval examples are present', () => {
    expect(screens).toEqual(expect.arrayContaining([...Object.keys(pairs), ...mcp]))
})

for (const file of screens) {
    const expected = pairs[file] ?? []
    const labels = mcp.includes(file) ? ['Accept', 'Decline', 'Cancel'] : expected.length ? ['Yes', 'No'] : []
    const title = labels.map((label, i) => expected[i] ? label + ' ' + expected[i] : label).join(', ')
    test(`T2059 ${file} → ${title || 'no actions'}`, async () => {
        const screen = await screenRows(file)
        const prompt = readPrompt(screen, file.startsWith('codex-') ? 'codex' : 'claude')
        const actions = prompt && quickApprovalOptions(prompt)
        expect(actions?.map(action => action.label) ?? []).toEqual(labels)
        if (mcp.includes(file)) expect(actions?.map(action => action.option.index)).toEqual([0, 1, 2])
        else expect(actions?.map(action => action.option.number) ?? []).toEqual(expected)
    })
}
