import { expect, test } from '@playwright/test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createChatCommandLister } from '../../src/main/chatCommands'
import { RemoteCommands } from '../../src/main/RemoteCommands'
import { sandbox } from './fixtures/fake-ssh-host'

test('T1843 OpenCode skills have the same prefix and project precedence on either Mac', async () => {
    const box = sandbox({ tmux: false })
    try {
        const cwd = join(box.home, "project's folder")
        const add = (root: string, name: string, description: string) => {
            const dir = join(root, 'skills', description)
            mkdirSync(dir, { recursive: true })
            writeFileSync(join(dir, 'SKILL.md'), ['---', 'name: ' + name, 'description: ' + description, '---'].join('\n'))
        }
        add(join(box.home, '.config/opencode'), 'probe', 'global')
        add(join(cwd, '.opencode'), 'probe', 'project')
        add(join(box.home, '.agents'), 'shared', 'common')
        add(join(box.home, '.claude'), 'compatible', 'compatibility')
        add(join(box.home, '.codex'), 'unrelated', 'codex')
        const list = createChatCommandLister({ home: box.home, claudeConfigDir: () => join(box.home, '.claude'), codexHome: () => join(box.home, '.codex') })
        const local = list('opencode', cwd)
        const host = new RemoteCommands({ sshBinary: join(box.bin, 'ssh'), controlDir: join(box.root, 'cm') })
        await host.forHost('fakehost')
        expect(host.peek('fakehost', { cwd })).toEqual([])
        const { commands, unavailable } = await host.forHost('fakehost', { cwd })
        expect(unavailable).toBeUndefined()
        expect(local.some(item => item.source === 'builtin' && item.name === 'new')).toBe(true)
        for (const items of [local.filter(item => item.source !== 'builtin'), commands]) {
            expect(items.map(item => item.name).sort()).toEqual(['compatible', 'probe', 'shared'])
            expect(items.every(item => item.trigger === '@')).toBe(true)
            expect(items.find(item => item.name === 'probe')?.description).toBe('project')
        }
        expect(host.peek('fakehost', { cwd: box.home })).toEqual([])
        expect(host.peek('fakehost').map(item => item.name)).toEqual(['compatible'])
    } finally {
        rmSync(box.root, { recursive: true, force: true })
    }
})
