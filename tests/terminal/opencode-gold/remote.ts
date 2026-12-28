import { execFileSync } from 'node:child_process'
import { renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RemoteTranscripts } from '../../../src/main/RemoteTranscripts'
import { TranscriptReader } from '../../../src/main/TranscriptReader'
import { opencodeTerminalTitles } from '../../../src/main/transcript/opencodeTranscript'
import { shQuote } from '../../../src/shared/remoteSession'
import { sandbox, type Sandbox } from '../fixtures/fake-ssh-host'
import type { Gold } from './live'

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

/** Runs the session through a mock ssh host with the real OpenCode behind it. */
export function useRemote(g: Gold, host: Sandbox): void {
    // The mock tmux has no title or separate process group. Report its single
    // pane to the real remote transcript probe using this run's PID and database.
    const binary = execFileSync('/usr/bin/which', ['opencode'], { env: g.env, encoding: 'utf8' }).trim()
    const script = (file: string, ...lines: string[]) =>
        writeFileSync(join(host.bin, file), ['#!/bin/sh', ...lines, ''].join('\n'), { mode: 0o755 })
    script('opencode', 'export SHELL=/bin/zsh HOME=' + shQuote(g.env.HOME), 'exec ' + shQuote(binary) + ' "$@"')
    const pane = 'p=$(cat "$HOME"/.fake-tmux/*/*) || exit 1'
    script('ps', '[ "$1" = -axww ] || exec /bin/ps "$@"', pane, 'echo "$p 1 $p $p opencode --standalone"')
    script('lsof', pane, 'printf "%s\\n" "p$p" fcwd ' + shQuote('n' + g.project) + ' f8 ' + shQuote('n' + g.database))
    renameSync(join(host.bin, 'tmux'), join(host.bin, 'mock-tmux'))
    script('tmux', 'case "$*" in *pane_title*)',
        '  p=$(mock-tmux "$@") || exit 1',
        '  title=$(sqlite3 -readonly ' + shQuote(g.database) + ' "SELECT title FROM session_v2 LIMIT 1") || exit 1',
        '  echo "1 $p OC | $title" ;;',
        '  *) exec mock-tmux "$@" ;;', 'esac')
    g.env.CLIMANAGER_TEST_SSH = join(host.bin, 'ssh')
    g.remote = { host: 'fakehost', cwd: g.project, command: 'opencode --standalone' }
}
