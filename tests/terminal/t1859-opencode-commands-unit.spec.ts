import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createChatCommandLister } from '../../src/main/chatCommands'
import { ConversationService } from '../../src/main/ConversationService'
import { REMOTE_COMMANDS_TIMEOUT_MS, RemoteCommands } from '../../src/main/RemoteCommands'
import { activeTrigger, rankCommands } from '../../src/renderer/src/components/ChatView/chatLib'
import { terminalCommand, type ChatCommand } from '../../src/shared/conversation'
import { sandbox } from './fixtures/fake-ssh-host'

// These OpenCode 2.5.1 actions depend on session state (for example /redo needs a previous /undo).
const conditional = ['redo', 'restart', 'find', 'highlights']
const commands = ['new', 'init', 'review', 'models', 'compact', 'goldreview', 'homecmd', 'homeplural', ...conditional]
const capture = JSON.parse(readFileSync(join(__dirname, 'fixtures/opencode/opencode-2.5.1-commands.json'), 'utf8')) as { rows: string[] }
const builtins = [...capture.rows.filter(row => !row.includes('My ')).map(row => row.slice(1).split(' ')[0]), ...conditional].sort()
const list = (home: string) => createChatCommandLister({ home, claudeConfigDir: () => join(home, '.claude'), codexHome: () => join(home, '.codex') })

function checkChoices(items: ChatCommand[]) {
    const usage = Object.fromEntries(items.filter(item => item.trigger === '@').map(item => [item.name, commands.includes(item.name) ? 1 : 9999]))
    for (const name of commands) {
        const trigger = activeTrigger('/' + name, name.length + 1, false)
        if (trigger?.kind !== 'slash') throw new Error('Missing slash trigger')
        const choices = rankCommands(items, trigger, usage, true)
        expect(choices[0]?.name, name).toBe(name)
        expect(choices[0].trigger, name).toBeUndefined()
        expect(choices.some(item => item.name === name && item.trigger === '@'), name).toBe(true)
        if (conditional.includes(name)) expect(choices.some(item => item.name === name + '-helper')).toBe(true)
    }
    const bare = rankCommands(items, { kind: 'slash', query: '', prefix: '/', start: 0 }, {}, true)
    expect(bare.some(item => item.name === 'gold-probe' && item.trigger === '@')).toBe(true)
    expect(terminalCommand('/models', items)).toBe('/models')
    expect(terminalCommand('/review', items)).toBeNull()
}

for (const remote of [false, true]) {
    test(`T1859 OpenCode exact slash wins over a same-name skill and popular longer names on ${remote ? 'another Mac' : 'this Mac'}`, async () => {
        const box = sandbox({ tmux: false })
        try {
            const project = join(box.home, "project's folder")
            const cwd = join(project, 'child')
            const config = join(box.home, '.config/opencode')
            mkdirSync(join(project, '.git'), { recursive: true })
            mkdirSync(cwd)
            for (const name of [...commands, ...conditional.map(name => name + '-helper'), 'gold-probe', 'new-worktree', ...Array.from({ length: 50 }, (_, i) => 'review-' + i)]) {
                const path = join(box.home, '.claude/skills', name)
                mkdirSync(path, { recursive: true })
                writeFileSync(join(path, 'SKILL.md'), '---\nname: ' + name + '\ndescription: Test skill\n---\n')
            }
            const file = (folder: string, name: string, description: string) => {
                mkdirSync(folder, { recursive: true })
                writeFileSync(join(folder, name + '.md'), '---\ndescription: ' + description + '\n---\nSay hello.\n')
            }
            file(join(config, 'command'), 'personal', 'home command')
            file(join(config, 'commands'), 'plural', 'home commands')
            file(join(config, 'command'), 'goldreview', 'home')
            file(join(box.home, '.opencode/command'), 'homecmd', 'home singular')
            file(join(box.home, '.opencode/commands'), 'homeplural', 'home plural')
            file(join(box.home, '.opencode/command'), 'personal', 'duplicate')
            file(join(box.home, '.opencode/commands'), 'goldreview', 'duplicate')
            file(join(project, '.opencode/command'), 'goldreview', 'project')
            file(join(project, '.opencode/commands/tools'), 'deep', 'tools')
            file(join(cwd, '.opencode/commands'), 'near', 'closest')
            file(join(cwd, '.claude/commands'), 'unrelated', 'not OpenCode')
            const host = new RemoteCommands({ sshBinary: join(box.bin, 'ssh'), controlDir: join(box.root, 'cm') })
            const service = new ConversationService({
                session: () => ({ cliToolName: 'opencode', cliSessionId: 'ses_test', ...(remote ? { remoteHost: 'fakehost' } : { cwd }) }),
                listCommands: list(remote ? join(box.root, 'other') : box.home),
                remoteCommands: { waitMs: REMOTE_COMMANDS_TIMEOUT_MS, read: () => host.forHost('fakehost', { cwd }), cached: () => host.peek('fakehost', { cwd }) },
                mirror: {}
            } as never)
            if (remote) expect((await service.listCommands('s')).map(item => item.name).sort()).toEqual(builtins)
            const items = await service.commandsFor('s')
            checkChoices(items)
            expect(items.filter(item => item.source === 'builtin').map(item => item.name).sort()).toEqual(builtins)
            expect(items.filter(item => item.source !== 'builtin' && !item.trigger).map(item => item.name).sort())
                .toEqual(['goldreview', 'homecmd', 'homeplural', 'near', 'personal', 'plural', 'tools/deep'])
            expect(items.filter(item => item.name === 'goldreview' && !item.trigger).map(item => item.description)).toEqual(['project'])
            expect(items.find(item => item.name === 'personal')?.description).toBe('home command')
            const cached = await service.listCommands('s')
            checkChoices(cached)
            expect(cached.filter(item => item.name.startsWith('home') && !item.trigger).map(item => item.description).sort())
                .toEqual(['home plural', 'home singular'])
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })
}

test('T1859 OpenCode commands survive an unavailable host without reading local user commands', async () => {
    const service = new ConversationService({
        session: () => ({ remoteHost: 'fakehost', cliToolName: 'opencode', cliSessionId: 'ses_test' }),
        listCommands: () => [{ source: 'command', name: 'local-only', description: '' }],
        remoteCommands: { read: async () => RemoteCommands.notConnected('fakehost'), cached: () => [] },
        mirror: {}
    } as never)
    const items = await service.commandsFor('s')
    expect(items[0].source).toBe('notice')
    expect(items.slice(1).map(item => item.name).sort()).toEqual(builtins)
})

test('T1859 OpenCode keeps /new ahead of @new-worktree while Claude and Codex keep their usage order', () => {
    const trigger = { kind: 'slash', query: 'new', prefix: '/', start: 0 } as const
    const builtin: ChatCommand = { name: 'new', description: '', source: 'builtin' }
    const longer: ChatCommand = { name: 'new-worktree', description: '', source: 'command' }
    const usage = { 'new-worktree': 100 }
    expect(rankCommands([builtin, { ...longer, trigger: '@' }], trigger, usage, true)[0]).toEqual(builtin)
    expect(rankCommands([builtin, longer], trigger, usage, true)[0]).toEqual(builtin)
    expect(rankCommands([builtin, longer], trigger, usage)[0]).toEqual(longer)
    expect(rankCommands([builtin, longer, { ...longer, trigger: '$' }], trigger, usage)[0]).toEqual(longer)
})
