import { expect, test } from '@playwright/test'
import { Terminal } from '@xterm/headless'
import { SerializeAddon } from '@xterm/addon-serialize'
import { serializeTerminal } from '../../src/shared/terminalSnapshot'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConversationService } from '../../src/main/ConversationService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'

const capture = (name: string) => readFileSync(join(__dirname, 'fixtures/opencode', name + '.ansi'), 'utf8')
const screens = [
    ['1.x', 'question', 'opencode-1.18.15-question', 'Which colour do you prefer?', 110],
    ['2.x', 'question', '2.5.1/panels/pane160-busy', 'What does esc to interrupt do?', 160],
    ['2.x', 'permission', '2.5.1/panels/permission', 'Permission required', 110]
] as const

for (const [version, kind, fixture, title, cols] of screens) {
    test('T2040 OpenCode ' + version + ' ' + kind + ' appears as a Chat card from a remote daemon snapshot', async () => {
        const events = new EventEmitter()
        const mirror = new TerminalMirror({ events, getSize: () => null, hasTerminal: () => true } as never)
        const service = new ConversationService({
            session: () => ({ cwd: '/nonexistent', cliToolName: 'opencode', remoteHost: 'host' }),
            reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
            mirror, hasTerminal: () => true, writeInput: () => { throw Error('Unexpected key') },
            type: async () => false, onChange: () => {}
        })
        const size = { cols, rows: 36 }
        const host = new Terminal({ ...size, allowProposedApi: true, scrollOnEraseInDisplay: true })
        try {
            const serializer = new SerializeAddon()
            host.loadAddon(serializer)
            await new Promise<void>(done => host.write(capture(fixture), done))
            await mirror.adopt('daemon', size, serializeTerminal(serializer, host))
            expect(mirror.screen('daemon').some(row => row.includes(title))).toBe(true)
            const chat = await service.getConversation('daemon')
            expect(chat.prompt?.kind).toBe(kind)
            expect(chat.working).toBe(false)
        } finally {
            service.forget('daemon')
            mirror.disposeAll()
            host.dispose()
        }
    })
}
