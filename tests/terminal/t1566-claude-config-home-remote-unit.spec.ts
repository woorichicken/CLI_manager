import { expect, test } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { RemoteTranscripts } from '../../src/main/RemoteTranscripts'
import { sandbox } from './fixtures/fake-ssh-host'

/**
 * T1566 on another Mac — the conversation of a Claude that runs there with a configuration folder of its own is found in that
 * folder. `ps` is a script: the list as macOS prints it, and behind `eww` the process's command with its environment.
 */
test('T1566 a Claude on an account of its own on another Mac', async () => {
    const box = sandbox()
    const id = '15661566-3333-4333-8333-000000000001'
    const account = path.join(box.home, 'my accounts', '2-me_x.com')
    try {
        for (const made of ['sessions', 'projects/p']) fs.mkdirSync(path.join(account, made), { recursive: true })
        fs.mkdirSync(path.join(box.home, '.claude/sessions'), { recursive: true })
        fs.writeFileSync(path.join(account, 'sessions/20.json'), JSON.stringify({ pid: 20, sessionId: id, entrypoint: 'cli' }))
        fs.writeFileSync(path.join(account, 'projects/p', `${id}.jsonl`), '{"type":"user"}\n')
        fs.writeFileSync(path.join(box.bin, 'ps'), `#!/bin/sh
echo "$*" >> '${box.root}/ps-calls'
case "$1" in eww) echo "/x/claude --model opus A=1 CLAUDE_CONFIG_DIR=${account} KEY=not-for-anyone";; *) echo "20 1 20 20 /x/claude --model opus";; esac
`, { mode: 0o755 })
        const found: Array<string | undefined> = []
        const remote = new RemoteTranscripts({
            sessions: () => [{ sessionId: 's', pid: 20, target: { host: 'fakehost' } }],
            onConversation: (_, next) => void found.push(next?.id),
            dir: path.join(box.root, 'copies'), controlDir: path.join(box.root, 'cm'), sshBinary: path.join(box.bin, 'ssh')
        })
        await remote.tick()
        expect(found).toEqual([id])
        expect(fs.readFileSync(remote.fileFor(id, 's')!, 'utf8')).toBe('{"type":"user"}\n')
        expect(fs.readFileSync(box.log, 'utf8')).not.toContain('not-for-anyone')

        // one of the usual folder is not asked for its environment
        fs.rmSync(path.join(box.root, 'ps-calls'))
        fs.writeFileSync(path.join(box.home, '.claude/sessions/20.json'), JSON.stringify({ pid: 20, sessionId: id, entrypoint: 'cli' }))
        await remote.tick()
        expect(fs.readFileSync(path.join(box.root, 'ps-calls'), 'utf8')).not.toContain('eww')
    } finally {
        fs.rmSync(box.root, { recursive: true, force: true })
    }
})
