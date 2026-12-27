import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RemoteTranscripts } from '../../../src/main/RemoteTranscripts'
import { TranscriptReader } from '../../../src/main/TranscriptReader'
import { opencodeTerminalTitles } from '../../../src/main/transcript/opencodeTranscript'
import { shQuote } from '../../../src/shared/remoteSession'
import { sandbox } from '../fixtures/fake-ssh-host'

export async function remoteTexts(database: string, project: string, id: string, title: string): Promise<string[]> {
    const box = sandbox({ tmux: false })
    try {
        const sessionId = 'gold'
        writeFileSync(join(box.bin, 'ps'), '#!/bin/sh\necho "10 1 10 10 opencode --standalone"\n', { mode: 0o755 })
        writeFileSync(join(box.bin, 'lsof'), `#!/bin/sh\nprintf '%s\\n' p10 fcwd ${shQuote('n' + project)} f8 ${shQuote('n' + database)}\n`, { mode: 0o755 })
        const remote = new RemoteTranscripts({
            sessions: () => [{ sessionId, pid: 10, title: opencodeTerminalTitles(title)[0], target: { host: 'fakehost' } }],
            onConversation: () => {},
            dir: join(box.root, 'copies'),
            controlDir: join(box.root, 'cm'),
            sshBinary: join(box.bin, 'ssh')
        })
        await remote.tick()
        const reader = new TranscriptReader({
            claudeConfigDir: () => '',
            codexHome: () => '',
            pinnedFile: (conversation, key) => remote.fileFor(conversation, key),
            opencodeStore: () => null
        })
        const turns = reader.read(sessionId, 'opencode', id)?.turns ?? []
        return turns.flatMap(turn => turn.parts.flatMap(part => part.kind === 'text' ? [part.text] : []))
    } finally {
        rmSync(box.root, { recursive: true, force: true })
    }
}
