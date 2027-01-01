import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { CODEX_SKILL_LIMITS, codexRolloutCwd, codexSkillsScript, parseCodexSkills, RemoteCommands, REMOTE_COMMANDS_CACHE_MS, REMOTE_COMMANDS_RETRY_MS } from '../../src/main/RemoteCommands'
import { FIND_PYTHON } from '../../src/main/remoteCodexSkillsProbe'
import { remoteSyncScript, RemoteTranscripts } from '../../src/main/RemoteTranscripts'
import { createChatCommandLister } from '../../src/main/chatCommands'
import { ConversationService } from '../../src/main/ConversationService'
import type { ChatCommand } from '../../src/shared/conversation'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'

/**
 * T300 — a remote session's `/` menu lists the host's skills and command files (decision 0018, 2026-12-04).
 * The fake host (fixtures/fake-ssh-host.ts) runs the host script here as sshd would: the list must be what this
 * Mac's own lister (chatCommands.ts) makes of the same folder — the same rules, read there — with host text
 * cleaned (control characters, keys, home folders). One ssh per host, kept 10 minutes, 30 s after a failure;
 * a host that does not answer leaves the built-ins and a notice row. Electron-free.
 */

const HOST = 'fakehost'
const CODEX_ID = '4c0e7ae0-1e7a-4f54-b912-4050c488d294'
// a made-up Mac home, built so the publish check does not read it as a real one
const MAC_HOME = ['', 'Users', 'macperson'].join('/')
const SECRET = ['sk', 'ant', 'api03', 'T300abcdefghijklmnopqrstuvwxyz0123'].join('-')

function file(path: string, text: string): void {
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, text)
}

/** A ~/.claude with every case the Mac's lister has a rule for. */
function seedClaude(home: string): string {
    const config = join(home, '.claude')
    const skills = join(config, 'skills')
    file(join(skills, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha does a thing\n---\n# Alpha\nbody\n')
    file(join(skills, 'beta', 'SKILL.md'), '---\nname: beta\ndescription: Only the agent calls it\nuser-invocable: false\n---\n')
    file(join(skills, 'gamma', 'SKILL.md'), '# Gamma\n\nThe body says what it is\n')
    file(join(skills, 'folder-name', 'SKILL.md'), '---\nname: delta\ndescription: >\n  Folded over\n  two lines\n---\n')
    file(join(skills, 'synced', 'SKILL.md'), '---\nname: synced\ndescription: not a skill\n---\n')
    file(join(skills, 'no-skill-file', 'README.md'), 'nothing\n')
    file(join(home, 'elsewhere', 'linked', 'SKILL.md'), '---\nname: linked\ndescription: Through a folder link\n---\n')
    symlinkSync(join(home, 'elsewhere', 'linked'), join(skills, 'linked'))
    symlinkSync(join(home, 'gone'), join(skills, 'broken'))
    mkdirSync(join(skills, 'fifo'))
    execFileSync('mkfifo', [join(skills, 'fifo', 'SKILL.md')])
    // over 16 KB of description: only the head is read, on both sides
    file(join(skills, 'huge', 'SKILL.md'), `---\nname: huge\ndescription: ${'x'.repeat(20_000)}\n---\n`)
    const commands = join(config, 'commands')
    file(join(commands, 'deploy.md'), '---\ndescription: Deploy it\n---\n')
    file(join(commands, 'plain.md'), 'Run the plain one\n')
    file(join(commands, 'ns', 'sub', 'x.md'), '---\ndescription: Nested\n---\n')
    file(join(commands, 'a', 'b', 'c', 'e.md'), '---\ndescription: Three deep\n---\n')
    file(join(commands, 'a', 'b', 'c', 'd', 'f.md'), '---\ndescription: Four deep, not listed\n---\n')
    file(join(commands, 'hidden-off.md'), '---\nuser-invocable: false\n---\n')
    return config
}

/** What this Mac's lister makes of the folder: its skills and command files (no built-ins), descriptions as shown. */
function localList(home: string): Array<Pick<ChatCommand, 'name' | 'description' | 'source'>> {
    const list = createChatCommandLister({ home, claudeConfigDir: () => join(home, '.claude'), codexHome: () => join(home, '.codex') })('claude', undefined)
    return list.filter((c) => c.source !== 'builtin').map(({ name, description, source }) => ({ name, description, source }))
}

const sshCount = (box: Sandbox): number => (readFileSync(box.log, 'utf8').match(/^ssh /gm) ?? []).length

test.describe('T300 host skills in a remote session\'s / menu', () => {
    let box: Sandbox
    test.beforeEach(() => {
        box = sandbox({ tmux: false })
    })
    test.afterEach(() => rmSync(box.root, { recursive: true, force: true }))

    test('the host\'s list is what this Mac\'s lister makes of the same folder — the same rules, read there', async () => {
        seedClaude(box.home)
        const remote = await new RemoteCommands({ sshBinary: join(box.bin, 'ssh'), controlDir: join(box.root, 'cm') }).forHost(HOST)
        expect(remote.unavailable).toBeUndefined()
        const local = localList(box.home)
        // the rules: user-invocable:false, synced, no SKILL.md, a broken link, a FIFO and the 4th command level are out
        expect(local.map((c) => c.name).sort()).toEqual(['a:b:c:e', 'alpha', 'delta', 'deploy', 'gamma', 'huge', 'linked', 'ns:sub:x', 'plain'])
        // names and sources the same (skills before command files on both sides; a folder's order is the file system's)
        const pairs = (list: Array<Pick<ChatCommand, 'name' | 'source'>>): string[] => list.map((c) => `${c.source}:${c.name}`)
        expect(pairs(remote.commands).sort()).toEqual(pairs(local).sort())
        expect(remote.commands.findIndex((c) => c.source === 'command')).toBe(remote.commands.filter((c) => c.source === 'skill').length)
        // a description the same where nothing in it is cut or masked
        for (const command of remote.commands.filter((c) => c.name !== 'huge')) {
            expect(command.description).toBe(local.find((c) => c.name === command.name)!.description)
        }
        expect(remote.commands.find((c) => c.name === 'delta')!.description).toBe('Folded over two lines')
        expect(remote.commands.find((c) => c.name === 'gamma')!.description).toBe('# Gamma')
        // a description is one short line
        expect(remote.commands.find((c) => c.name === 'huge')!.description.length).toBeLessThanOrEqual(300)
        expect(sshCount(box)).toBe(1)
    })

    test('host text is cleaned: keys and home folders masked, control characters gone, a name with a space dropped', async () => {
        const skills = join(box.home, '.claude', 'skills')
        file(join(skills, 'leaky', 'SKILL.md'), `---\nname: leaky\ndescription: Uses ${SECRET} from ${box.home}/notes and ${MAC_HOME}/x \u001b[31mred\u001b[0m\n---\n`)
        file(join(skills, 'two words', 'SKILL.md'), '# no name field, a folder with a space\n')
        file(join(skills, 'named', 'SKILL.md'), '---\nname: has space\ndescription: x\n---\n')
        const remote = await new RemoteCommands({ sshBinary: join(box.bin, 'ssh'), controlDir: join(box.root, 'cm'), macHome: MAC_HOME }).forHost(HOST)
        expect(remote.commands.map((c) => c.name)).toEqual(['leaky'])
        const text = remote.commands[0].description
        expect(text).not.toContain(SECRET)
        expect(text).toContain('[REDACTED]')
        expect(text).not.toContain(box.home)
        expect(text).toContain('~/notes')
        expect(text).not.toContain(MAC_HOME)
        expect(text).not.toMatch(/[\u0000-\u001f]/)
    })

    test('a login profile that prints first is skipped; CLAUDE_CONFIG_DIR on the host is the folder read', async () => {
        file(join(box.home, 'other-config', 'skills', 'from-env', 'SKILL.md'), '---\nname: from-env\ndescription: e\n---\n')
        file(join(box.home, '.claude', 'skills', 'from-home', 'SKILL.md'), '---\nname: from-home\ndescription: h\n---\n')
        // the fake login shell: a profile that prints, and sets the config folder (as a host's .zprofile would)
        writeFileSync(join(box.bin, 'fakeshell'), [
            '#!/bin/sh',
            'printf "Welcome to the host\\n@@ S 3 fake\\n"',
            `export CLAUDE_CONFIG_DIR=${JSON.stringify(join(box.home, 'other-config'))}`,
            'if [ "$1" = "-lc" ]; then shift; exec /bin/sh -c "$1"; fi',
            'exec /bin/sh "$@"',
            ''
        ].join('\n'))
        const remote = await new RemoteCommands({ sshBinary: join(box.bin, 'ssh'), controlDir: join(box.root, 'cm') }).forHost(HOST)
        expect(remote.commands.map((c) => c.name)).toEqual(['from-env'])
    })

    test('one ssh per host, kept 10 minutes; a host that fails or does not answer says so and is asked again after 30 s', async () => {
        file(join(box.home, '.claude', 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: a\n---\n')
        let now = 1_000_000
        // a generous timeout here: a first read that timed out under load is kept 30 s, not 10 minutes (seen flaky at 1.5 s)
        const lister = new RemoteCommands({ sshBinary: join(box.bin, 'ssh'), controlDir: join(box.root, 'cm'), now: () => now, timeoutMs: 20_000 })
        // two menus at once share one ssh
        const [a, b] = await Promise.all([lister.forHost(HOST), lister.forHost(HOST)])
        expect(a).toBe(b)
        expect(sshCount(box)).toBe(1)
        now += REMOTE_COMMANDS_CACHE_MS - 1
        await lister.forHost(HOST)
        expect(sshCount(box)).toBe(1)
        expect(lister.peek(HOST).map((c) => c.name)).toEqual(['alpha'])
        now += 2
        await lister.forHost(HOST)
        expect(sshCount(box)).toBe(2)

        // ssh fails (255): built-ins only, with a line saying why; not asked again before 30 s
        writeFileSync(join(box.root, 'fail-hosts'), 'deadhost\n')
        const dead = await lister.forHost('deadhost')
        expect(dead.commands).toEqual([])
        expect(dead.unavailable).toBe('Host skills unavailable: could not read them on deadhost.')
        await lister.forHost('deadhost')
        expect(sshCount(box)).toBe(3)
        now += REMOTE_COMMANDS_RETRY_MS + 1
        await lister.forHost('deadhost')
        expect(sshCount(box)).toBe(4)

        // the host holds the answer: the menu does not wait past the timeout
        writeFileSync(join(box.root, 'ssh-hold'), '')
        const short = new RemoteCommands({ sshBinary: join(box.bin, 'ssh'), controlDir: join(box.root, 'cm'), timeoutMs: 1_500 })
        const started = Date.now()
        const slow = await short.forHost('slowhost')
        expect(slow.unavailable).toBe('Host skills unavailable: slowhost did not answer.')
        expect(Date.now() - started).toBeLessThan(5_000)
        rmSync(join(box.root, 'ssh-hold'))
        // a destination ssh would read as an option is never run
        expect((await lister.forHost('-oProxyCommand=x')).unavailable).toBe('Host skills unavailable.')
    })
})

test.describe('T300 the menu\'s list for a remote session', () => {
    const builtins: ChatCommand[] = [
        { name: 'clear', description: 'Clear', source: 'builtin' },
        { name: 'alpha', description: 'a built-in the host skill replaces', source: 'builtin' }
    ]
    const local: ChatCommand[] = [{ name: 'mac-only', description: "this Mac's skill", source: 'skill' }, ...builtins]
    function service(read: () => Promise<{ commands: ChatCommand[]; unavailable?: string }>, cached: ChatCommand[] = [], waitMs?: number, remoteHost = HOST) {
        return new ConversationService({
            session: (id: string) => (id === 'remote' ? { remoteHost, cliToolName: 'claude', cliSessionId: '1f4e7ae0-1e7a-4f54-b912-4050c488d8c8' } : { cwd: '/tmp', cliToolName: 'claude', cliSessionId: '2f4e7ae0-1e7a-4f54-b912-4050c488d8c8' }),
            listCommands: () => local,
            remoteCommands: { read: (_id: string) => read(), cached: () => cached, ...(waitMs !== undefined ? { waitMs } : {}) },
            mirror: {}
        } as never)
    }

    test('the host\'s skills, then the built-ins it does not replace — never this Mac\'s skills', async () => {
        const host: ChatCommand[] = [{ name: 'alpha', description: 'host alpha', source: 'skill' }, { name: 'deploy', description: 'd', source: 'command' }]
        const s = service(async () => ({ commands: host }), host)
        expect((await s.commandsFor('remote')).map((c) => `${c.source}:${c.name}`)).toEqual(['skill:alpha', 'command:deploy', 'builtin:clear'])
        // what main asks without the menu (a queued command): the list read last, no ssh
        expect((await s.listCommands('remote')).map((c) => c.name)).toEqual(['alpha', 'deploy', 'clear'])
        // a local session is as before
        expect((await s.commandsFor('local')).map((c) => c.name)).toEqual(['mac-only', 'clear', 'alpha'])
    })

    test('a host `$` skill or `@` agent named like a built-in keeps the built-in', async () => {
        const host: ChatCommand[] = [
            { name: 'alpha', description: 'host alpha', source: 'skill', trigger: '$' },
            { name: 'clear', description: 'host clear', source: 'command', trigger: '@' }
        ]
        const s = service(async () => ({ commands: host }), host)
        expect((await s.commandsFor('remote')).map((c) => `${c.trigger ?? '/'}${c.name}`)).toEqual(['$alpha', '@clear', '/clear', '/alpha'])
    })

    test('a host that does not answer: a notice row first, then the built-ins', async () => {
        const s = service(async () => ({ commands: [], unavailable: 'Host skills unavailable: fakehost did not answer.' }))
        const list = await s.commandsFor('remote')
        expect(list[0]).toEqual({ name: '', description: 'Host skills unavailable: fakehost did not answer.', source: 'notice' })
        expect(list.slice(1).map((c) => c.name)).toEqual(['clear', 'alpha'])
    })

    test('a cold host: past the wait the menu has the built-ins (and the list kept from before) and a «Reading…» line; the next ask has the host\'s', async () => {
        const host: ChatCommand[] = [{ name: 'deploy', description: 'd', source: 'command' }]
        let answer: (value: { commands: ChatCommand[] }) => void = () => undefined
        const slow = new Promise<{ commands: ChatCommand[] }>((resolve) => { answer = resolve })
        const kept: ChatCommand[] = [{ name: 'old', description: 'kept', source: 'skill' }]
        const s = service(() => slow, kept, 50, 'ssh://bob@fakehost:2200')
        const started = Date.now()
        const first = await s.commandsFor('remote')
        expect(Date.now() - started).toBeLessThan(1_000)
        // a host given as an ssh URI (decision 0021) is named as the rest of the app names it
        expect(first[0]).toEqual({ name: '', description: 'Reading skills on fakehost…', source: 'notice' })
        expect(first.slice(1).map((c) => c.name)).toEqual(['old', 'clear', 'alpha'])
        answer({ commands: host })
        expect((await s.commandsFor('remote')).map((c) => c.name)).toEqual(['deploy', 'clear', 'alpha'])
    })

    test('T1984 an answer about the conversation before is not given out for the one there now', async () => {
        const skill = (name: string): ChatCommand => ({ name, description: name, source: 'skill', trigger: '$' })
        const answers = new Map<string, (value: { commands: ChatCommand[] }) => void>()
        let conversation = 'a'
        let agent = 'codex'
        const s = new ConversationService({
            session: () => ({ remoteHost: HOST, cliToolName: agent, cliSessionId: CODEX_ID }),
            listCommands: () => builtins,
            remoteCommands: { read: () => new Promise((resolve) => answers.set(conversation, resolve)), cached: () => [], key: () => conversation, waitMs: 5_000 },
            mirror: {}
        } as never)
        const asked = s.commandsFor('remote')
        conversation = 'b'
        answers.get('a')!({ commands: [skill('of-a')] })
        await expect.poll(() => answers.has('b')).toBe(true)
        answers.get('b')!({ commands: [skill('of-b')] })
        expect((await asked).map((c) => c.name)).toEqual(['of-b', 'clear', 'alpha'])
        // Claude and OpenCode have one list for a host and its folder: asked once, whatever the key
        for (agent of ['claude', 'opencode']) {
            answers.clear()
            conversation = 'c'
            const once = s.commandsFor('remote')
            conversation = 'd'
            answers.get('c')!({ commands: [skill('host')] })
            expect((await once)[0].name).toBe('host')
            expect([...answers.keys()]).toEqual(['c'])
        }
    })

    test('a notice names an ssh URI host by its host name', () => {
        expect(RemoteCommands.notConnected('ssh://bob@fakehost:2200').unavailable).toBe('Host skills unavailable: not connected to fakehost.')
        expect(RemoteCommands.notConnected('bob@fakehost').unavailable).toBe('Host skills unavailable: not connected to fakehost.')
    })
})

function seedCodexSkill(root: string, rel: string, text: string): void {
    file(join(root, rel, 'SKILL.md'), text)
}

function localCodexList(home: string, cwd?: string, codexHome = join(home, '.codex')): Array<Pick<ChatCommand, 'name' | 'description' | 'source' | 'trigger'>> {
    const list = createChatCommandLister({ home, claudeConfigDir: () => join(home, '.claude'), codexHome: () => codexHome })('codex', cwd)
    return list.filter((c) => c.source !== 'builtin').map(({ name, description, source, trigger }) => ({ name, description, source, trigger }))
}

function clearCodexHomeShell(box: Sandbox, extra = ''): void {
    writeFileSync(join(box.bin, 'fakeshell'), [
        '#!/bin/sh',
        'unset CODEX_HOME',
        extra,
        'if [ "$1" = "-lc" ]; then shift; exec /bin/sh -c "$1"; fi',
        'exec /bin/sh "$@"',
        ''
    ].filter(Boolean).join('\n'))
}

test.describe('T300 Codex skills on a remote host', () => {
    let box: Sandbox
    test.beforeEach(() => {
        box = sandbox({ tmux: false })
        clearCodexHomeShell(box)
    })
    test.afterEach(() => rmSync(box.root, { recursive: true, force: true }))

    test('remote Codex skills match createChatCommandLister(codex) rules, precedence, and trigger', async () => {
        const repo = join(box.home, 'work', 'repo')
        const cwd = join(repo, 'apps', 'web')
        mkdirSync(join(repo, '.git'), { recursive: true })
        mkdirSync(cwd, { recursive: true })

        seedCodexSkill(join(cwd, '.agents', 'skills'), 'prio-cwd', '---\nname: prio-cwd\ndescription: From cwd .agents\n---\n')
        seedCodexSkill(join(cwd, '.codex', 'skills'), 'prio-cwd', '---\nname: prio-cwd\ndescription: Shadowed by cwd .agents\n---\n')
        seedCodexSkill(join(cwd, '.codex', 'skills'), 'prio-cwd-codex', '---\nname: prio-cwd-codex\ndescription: From cwd .codex\n---\n')
        seedCodexSkill(join(repo, '.agents', 'skills'), 'prio-cwd-codex', '---\nname: prio-cwd-codex\ndescription: Shadowed by deeper cwd\n---\n')
        seedCodexSkill(join(repo, '.agents', 'skills'), 'prio-repo', '---\nname: prio-repo\ndescription: From repo .agents\n---\n')
        seedCodexSkill(join(repo, '.codex', 'skills'), 'prio-repo', '---\nname: prio-repo\ndescription: Shadowed by repo .agents\n---\n')
        seedCodexSkill(join(repo, '.codex', 'skills'), 'prio-repo-codex', '---\nname: prio-repo-codex\ndescription: From repo .codex\n---\n')
        seedCodexSkill(join(box.home, '.agents', 'skills'), 'prio-repo-codex', '---\nname: prio-repo-codex\ndescription: Shadowed by repo .codex\n---\n')
        seedCodexSkill(join(box.home, '.agents', 'skills'), 'prio-home', '---\nname: prio-home\ndescription: From home .agents\n---\n')
        seedCodexSkill(join(box.home, '.codex', 'skills'), 'prio-home', '---\nname: prio-home\ndescription: Shadowed by home .agents\n---\n')
        seedCodexSkill(join(box.home, '.codex', 'skills'), 'prio-codex', '---\nname: prio-codex\ndescription: From home .codex\n---\n')
        seedCodexSkill(join(box.home, '.codex', 'skills', '.system'), 'prio-codex', '---\nname: prio-codex\ndescription: Shadowed by home .codex\n---\n')
        seedCodexSkill(join(box.home, '.codex', 'skills', '.system'), 'sys-only', '---\nname: sys-only\ndescription: Bundled system skill\n---\n')

        seedCodexSkill(join(box.home, '.agents', 'skills'), 'fallback-win', '---\nname: fallback-win\n---\nBody only here\n')
        seedCodexSkill(join(box.home, '.codex', 'skills'), 'fallback-win', '---\nname: fallback-win\ndescription: Lower root with description wins\n---\n')

        const codexSkills = join(box.home, '.codex', 'skills')
        seedCodexSkill(codexSkills, 'd1/d2/d3/d4/d5/d6', '---\nname: depth-six\ndescription: Allowed at depth 6\n---\n')
        seedCodexSkill(codexSkills, 'd1/d2/d3/d4/d5/d6-b/d7', '---\nname: depth-seven\ndescription: Too deep at depth 7\n---\n')
        seedCodexSkill(codexSkills, '.dot-dir', '---\nname: dot-dir\ndescription: Hidden dot folder\n---\n')
        seedCodexSkill(codexSkills, 'synced', '---\nname: synced-lower\ndescription: Synced folder skipped\n---\n')
        seedCodexSkill(codexSkills, 'Synced', '---\nname: synced-upper\ndescription: Synced folder skipped\n---\n')
        seedCodexSkill(codexSkills, 'parent-skill', '---\nname: parent-skill\ndescription: Stops descent\n---\n')
        seedCodexSkill(codexSkills, 'parent-skill/nested', '---\nname: nested-under-skill\ndescription: Must not be discovered\n---\n')
        seedCodexSkill(codexSkills, 'off-parent', '---\nname: off-parent\ndescription: Hidden\nuser-invocable: false\n---\n')
        seedCodexSkill(codexSkills, 'off-parent/child', '---\nname: child-under-off\ndescription: Must not be discovered\n---\n')
        seedCodexSkill(codexSkills, 'body-only', '# Heading\n\nBody text is not description for Codex\n')
        seedCodexSkill(codexSkills, 'empty-desc', '---\nname: empty-desc\ndescription:\n---\nFallback body\n')
        seedCodexSkill(join(box.home, '.agents', 'skills'), 'indented', '---\nname: indented\ndescription: |2-\n---\n')
        seedCodexSkill(join(box.home, '.codex', 'skills'), 'indented', '---\nname: indented\ndescription: The one with words\n---\n')
        seedCodexSkill(codexSkills, 'folder-rename', '---\nname: renamed-skill\ndescription: >\n  Folded over\n  two lines\n---\n')

        seedCodexSkill(join(box.home, 'elsewhere'), 'linked-dir', '---\nname: linked-dir\ndescription: Followed linked folder\n---\n')
        symlinkSync(join(box.home, 'elsewhere', 'linked-dir'), join(codexSkills, 'linked-dir'))
        file(join(box.home, 'elsewhere', 'linked-skill.md'), '---\nname: linked-file\ndescription: Symlinked SKILL.md is skipped\n---\n')
        mkdirSync(join(codexSkills, 'linked-file'), { recursive: true })
        symlinkSync(join(box.home, 'elsewhere', 'linked-skill.md'), join(codexSkills, 'linked-file', 'SKILL.md'))
        symlinkSync(join(box.home, 'missing-target'), join(codexSkills, 'broken-link'))
        mkdirSync(join(codexSkills, 'fifo-skill'), { recursive: true })
        execFileSync('mkfifo', [join(codexSkills, 'fifo-skill', 'SKILL.md')])

        file(join(box.home, '.claude', 'skills', 'claude-only', 'SKILL.md'), '---\nname: claude-only\ndescription: Must stay out of Codex\n---\n')
        file(join(box.home, '.claude', 'commands', 'claude-cmd.md'), '---\ndescription: Must stay out of Codex\n---\n')

        const remote = await new RemoteCommands({ sshBinary: join(box.bin, 'ssh'), controlDir: join(box.root, 'cm'), macHome: MAC_HOME })
            .forHost(HOST, { agent: 'codex', cwd })
        expect(remote.unavailable).toBeUndefined()
        const local = localCodexList(box.home, cwd)
        expect(local.map((c) => c.name).sort()).toEqual([
            'depth-six', 'fallback-win', 'indented', 'linked-dir', 'parent-skill', 'prio-codex',
            'prio-cwd', 'prio-cwd-codex', 'prio-home', 'prio-repo', 'prio-repo-codex',
            'renamed-skill', 'sys-only'
        ])
        expect(remote.commands).toEqual(local)
        expect(remote.commands.every((c) => c.source === 'skill' && c.trigger === '$')).toBe(true)
        expect(sshCount(box)).toBe(1)

        const outside = join(box.home, 'no-repo', 'leaf')
        seedCodexSkill(join(box.home, 'no-repo', '.agents', 'skills'), 'parent-outside', '---\nname: parent-outside\ndescription: Outside repo parent\n---\n')
        seedCodexSkill(join(outside, '.agents', 'skills'), 'leaf-only', '---\nname: leaf-only\ndescription: Leaf folder only\n---\n')
        const remoteOutside = await new RemoteCommands({ sshBinary: join(box.bin, 'ssh'), controlDir: join(box.root, 'cm') })
            .forHost(HOST, { agent: 'codex', cwd: outside })
        expect(remoteOutside.commands).toEqual(localCodexList(box.home, outside))
        expect(remoteOutside.commands.map((c) => c.name)).toContain('leaf-only')
        expect(remoteOutside.commands.map((c) => c.name)).not.toContain('parent-outside')
    })

    test('host CODEX_HOME override is read and host text is masked', async () => {
        const customCodex = join(box.home, 'custom-codex')
        seedCodexSkill(join(box.home, '.codex', 'skills'), 'default-only', '---\nname: default-only\ndescription: Default codex home\n---\n')
        seedCodexSkill(join(customCodex, 'skills'), 'from-env', `---\nname: from-env\ndescription: Key ${SECRET} at ${box.home}/p and ${MAC_HOME}/q \u001b[31mred\u001b[0m\n---\n`)
        seedCodexSkill(join(customCodex, 'skills', '.system'), 'env-sys', '---\nname: env-sys\ndescription: System under CODEX_HOME\n---\n')
        seedCodexSkill(join(box.home, '.agents', 'skills'), 'from-agents', '---\nname: from-agents\ndescription: From home agents\n---\n')
        clearCodexHomeShell(box, `printf "Banner\\n"\nexport CODEX_HOME=${JSON.stringify(customCodex)}`)
        const remote = await new RemoteCommands({ sshBinary: join(box.bin, 'ssh'), controlDir: join(box.root, 'cm'), macHome: MAC_HOME })
            .forHost(HOST, { agent: 'codex' })
        expect(remote.unavailable).toBeUndefined()
        expect(remote.commands.map((c) => c.name)).toEqual(['from-agents', 'from-env', 'env-sys'])
        const desc = remote.commands.find((c) => c.name === 'from-env')!.description
        expect(desc).not.toContain(SECRET)
        expect(desc).toContain('[REDACTED]')
        expect(desc).not.toContain(box.home)
        expect(desc).toContain('~/p')
        expect(desc).not.toContain(MAC_HOME)
        expect(desc).not.toMatch(/[\u0000-\u001f]/)
    })

    test('cache keys keep Claude, Codex per cwd, and OpenCode separate on the same host', async () => {
        const cwdA = join(box.home, 'proj-a')
        const cwdB = join(box.home, 'proj-b')
        file(join(box.home, '.claude', 'skills', 'claude-skill', 'SKILL.md'), '---\nname: claude-skill\ndescription: Claude skill\n---\n')
        seedCodexSkill(join(box.home, '.codex', 'skills'), 'codex-home', '---\nname: codex-home\ndescription: Codex home skill\n---\n')
        seedCodexSkill(join(cwdA, '.agents', 'skills'), 'only-a', '---\nname: only-a\ndescription: Project A skill\n---\n')
        seedCodexSkill(join(cwdB, '.codex', 'skills'), 'only-b', '---\nname: only-b\ndescription: Project B skill\n---\n')
        file(join(box.home, '.config', 'opencode', 'skills', 'oc-skill', 'SKILL.md'), '---\nname: oc-skill\ndescription: OpenCode skill\n---\n')

        let now = 2_000_000
        const lister = new RemoteCommands({ sshBinary: join(box.bin, 'ssh'), controlDir: join(box.root, 'cm'), now: () => now, timeoutMs: 20_000 })

        const claude = await lister.forHost(HOST)
        expect(claude.commands.map((c) => `${c.trigger ?? '/'}${c.name}`)).toEqual(['/claude-skill'])
        expect(lister.peek(HOST, { agent: 'codex', cwd: cwdA })).toEqual([])
        expect(lister.peek(HOST, { cwd: cwdA })).toEqual([])

        const [codexA1, codexA2] = await Promise.all([
            lister.forHost(HOST, { agent: 'codex', cwd: cwdA }),
            lister.forHost(HOST, { agent: 'codex', cwd: cwdA })
        ])
        expect(codexA1).toBe(codexA2)
        expect(codexA1.commands.map((c) => `${c.trigger ?? '/'}${c.name}`)).toEqual(['$only-a', '$codex-home'])
        expect(lister.peek(HOST).map((c) => c.name)).toEqual(['claude-skill'])
        expect(lister.peek(HOST, { agent: 'codex', cwd: cwdB })).toEqual([])
        expect(sshCount(box)).toBe(2)

        const codexB = await lister.forHost(HOST, { agent: 'codex', cwd: cwdB })
        expect(codexB.commands.map((c) => `${c.trigger ?? '/'}${c.name}`)).toEqual(['$only-b', '$codex-home'])
        const openCode = await lister.forHost(HOST, { cwd: cwdA })
        expect(openCode.commands.every((c) => c.trigger === '@')).toBe(true)
        expect(lister.peek(HOST).map((c) => c.name)).toEqual(['claude-skill'])
        expect(lister.peek(HOST, { agent: 'codex', cwd: cwdA }).map((c) => c.name)).toEqual(['only-a', 'codex-home'])
        expect(sshCount(box)).toBe(4)

        now += REMOTE_COMMANDS_CACHE_MS - 1
        await lister.forHost(HOST, { agent: 'codex', cwd: cwdA })
        expect(sshCount(box)).toBe(4)
        now += 2
        await lister.forHost(HOST, { agent: 'codex', cwd: cwdA })
        expect(sshCount(box)).toBe(5)
    })

    test('duplicate skills across ~/.agents and ~/.codex do not cut off .system and finish fast', async () => {
        const shared = join(box.home, 'shared-skills')
        for (let i = 0; i < 320; i++) {
            const name = `dup-link-${String(i).padStart(3, '0')}`
            seedCodexSkill(shared, name, `---\nname: ${name}\ndescription: Shared skill ${i}\n---\n`)
            mkdirSync(join(box.home, '.agents', 'skills'), { recursive: true })
            mkdirSync(join(box.home, '.codex', 'skills'), { recursive: true })
            symlinkSync(join(shared, name), join(box.home, '.agents', 'skills', name))
            symlinkSync(join(shared, name), join(box.home, '.codex', 'skills', name))
        }
        for (let i = 0; i < 5; i++) {
            seedCodexSkill(join(box.home, '.codex', 'skills', '.system'), `sys-${i}`, `---\nname: sys-${i}\ndescription: System ${i}\n---\n`)
        }
        const started = Date.now()
        const linked = await new RemoteCommands({ sshBinary: join(box.bin, 'ssh'), controlDir: join(box.root, 'cm') })
            .forHost(HOST, { agent: 'codex' })
        const linkedMs = Date.now() - started
        expect(linked.unavailable).toBeUndefined()
        expect(linked.commands).toHaveLength(325)
        for (let i = 0; i < 5; i++) expect(linked.commands.map((c) => c.name)).toContain(`sys-${i}`)
        expect(linkedMs).toBeLessThan(15_000)

        const copyBox = sandbox({ tmux: false })
        try {
            clearCodexHomeShell(copyBox)
            for (let i = 0; i < 320; i++) {
                const name = `dup-copy-${String(i).padStart(3, '0')}`
                const text = `---\nname: ${name}\ndescription: Copied skill ${i}\n---\n`
                seedCodexSkill(join(copyBox.home, '.agents', 'skills'), name, text)
                seedCodexSkill(join(copyBox.home, '.codex', 'skills'), name, text)
            }
            seedCodexSkill(join(copyBox.home, '.codex', 'skills', '.system'), 'sys-tail', '---\nname: sys-tail\ndescription: Tail system skill\n---\n')
            const copyStart = Date.now()
            const copied = await new RemoteCommands({ sshBinary: join(copyBox.bin, 'ssh'), controlDir: join(copyBox.root, 'cm') })
                .forHost(HOST, { agent: 'codex' })
            const copiedMs = Date.now() - copyStart
            expect(copied.unavailable).toBeUndefined()
            expect(copied.commands).toHaveLength(321)
            expect(copied.commands.map((c) => c.name)).toContain('sys-tail')
            expect(copiedMs).toBeLessThan(15_000)
            console.log(`[T300 codex dup] symlinks(320x2+5): ${linkedMs} ms, copies(320x2+1): ${copiedMs} ms`)
        } finally {
            rmSync(copyBox.root, { recursive: true, force: true })
        }
    })

    const lister = (now?: () => number): RemoteCommands =>
        new RemoteCommands({ sshBinary: join(box.bin, 'ssh'), controlDir: join(box.root, 'cm'), timeoutMs: 20_000, ...(now ? { now } : {}) })
    const incomplete = 'Some skills on fakehost could not be read.'

    test('T1980 a long description, a tab, a line break or U+2028 in a folder name: what this Mac lists, the host list has', async () => {
        const cwd = join(box.home, 'two\nlines', 'it\'s "한글"')
        const codexSkills = join(box.home, '.codex', 'skills')
        seedCodexSkill(join(cwd, '.agents', 'skills'), 'in-project', '---\nname: in-project\ndescription: Below a folder with a line break\n---\n')
        seedCodexSkill(codexSkills, 'long', `---\nname: long\ndescription: ${'가'.repeat(3_000)}\nuser-invocable: true\n---\n`)
        seedCodexSkill(codexSkills, 'long-off', `---\nname: long-off\ndescription: ${'가'.repeat(3_000)}\nuser-invocable: false\n---\n`)
        seedCodexSkill(codexSkills, 'a\u2028path', '---\nname: line-separator\ndescription: U+2028\n---\n')
        seedCodexSkill(codexSkills, 'a\tpath', '---\nname: tab\ndescription: Tab\n---\n')
        seedCodexSkill(codexSkills, 'a\npath', '---\nname: line-break\ndescription: Line break\n---\n')
        seedCodexSkill(codexSkills, 'crlf', '---\r\nname: crlf\r\ndescription: "Quoted: yes"\r\n---\r\nbody\r\n')
        seedCodexSkill(codexSkills, 'z-last', '---\nname: z-last\ndescription: Last\n---\n')
        const remote = await lister().forHost(HOST, { agent: 'codex', cwd })
        expect(remote.unavailable).toBeUndefined()
        const names = (list: Array<Pick<ChatCommand, 'name'>>): string[] => list.map((c) => c.name).sort()
        expect(names(remote.commands)).toEqual(names(localCodexList(box.home, cwd)))
        expect(names(remote.commands)).toEqual(['crlf', 'in-project', 'line-break', 'line-separator', 'long', 'tab', 'z-last'])
        expect(remote.commands.find((c) => c.name === 'crlf')!.description).toBe('Quoted: yes')
    })

    test('T1981 past its bounds the host stops looking, and the short list says so and is asked for again after 30 s', async () => {
        const codexSkills = join(box.home, '.codex', 'skills')
        seedCodexSkill(join(box.home, '.agents', 'skills'), 'first', '---\nname: first\ndescription: Before the many\n---\n')
        for (let i = 0; i < CODEX_SKILL_LIMITS.entries; i++) mkdirSync(join(codexSkills, `empty-${i}`), { recursive: true })
        seedCodexSkill(join(codexSkills, '.system'), 'after', '---\nname: after\ndescription: After the many\n---\n')
        let now = 1_000_000
        const host = lister(() => now)
        const short = await host.forHost(HOST, { agent: 'codex' })
        expect(short).toEqual({ commands: [{ name: 'first', description: 'Before the many', source: 'skill', trigger: '$' }], unavailable: incomplete })
        now += REMOTE_COMMANDS_RETRY_MS + 1
        rmSync(codexSkills, { recursive: true })
        seedCodexSkill(join(codexSkills, '.system'), 'after', '---\nname: after\ndescription: After the many\n---\n')
        const whole = await host.forHost(HOST, { agent: 'codex' })
        expect(whole.unavailable).toBeUndefined()
        expect(whole.commands.map((c) => c.name)).toEqual(['first', 'after'])
    })

    test('T1981 each bound ends the look by itself: skills, bytes, time', () => {
        for (let i = 0; i < 4; i++) seedCodexSkill(join(box.home, '.codex', 'skills'), `s${i}`, `---\nname: s${i}\ndescription: ${'d'.repeat(400)}\n---\n`)
        const read = (limits: Partial<typeof CODEX_SKILL_LIMITS>) => {
            const script = codexSkillsScript('MARK', { agent: 'codex' }, { ...CODEX_SKILL_LIMITS, ...limits })
            const list = parseCodexSkills(execFileSync('/bin/sh', ['-c', script], { env: { PATH: process.env.PATH, HOME: box.home } }), 'MARK')!
            return [list.commands.length, list.whole]
        }
        expect(read({})).toEqual([4, true])
        expect(read({ skills: 2 })).toEqual([2, false])
        expect(read({ bytes: 1_000 })).toEqual([2, false])
        expect(read({ seconds: 0 })).toEqual([0, false])
    })

    test('T1981 a folder or a skill the host may not read is said, a link that leads nowhere is not', async () => {
        const codexSkills = join(box.home, '.codex', 'skills')
        seedCodexSkill(codexSkills, 'open', '---\nname: open\ndescription: Readable\n---\n')
        symlinkSync('loop', join(codexSkills, 'loop'))
        symlinkSync('/nowhere/at/all', join(codexSkills, 'gone'))
        symlinkSync('.', join(codexSkills, 'itself'))
        const readable = await lister().forHost(HOST, { agent: 'codex' })
        expect(readable.unavailable).toBeUndefined()
        expect(readable.commands.map((c) => c.name)).toEqual(['open'])
        seedCodexSkill(codexSkills, 'closed', '---\nname: closed\ndescription: Not readable\n---\n')
        chmodSync(join(codexSkills, 'closed', 'SKILL.md'), 0)
        const closed = await lister().forHost(HOST, { agent: 'codex' })
        expect(closed.commands.map((c) => c.name)).toEqual(['open'])
        expect(closed.unavailable).toBe(incomplete)
    })

    test('T1981 without a Python that runs, the list is unavailable, not short', async () => {
        seedCodexSkill(join(box.home, '.codex', 'skills'), 'there', '---\nname: there\ndescription: There\n---\n')
        writeFileSync(join(box.bin, 'python3'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
        expect(await lister().forHost(HOST, { agent: 'codex' }))
            .toEqual({ commands: [], unavailable: 'Host skills unavailable: could not read them on fakehost.' })
    })

    for (const answer of ['null', '["/home", true, [null]]']) {
        test(`T1981 an answer of another shape (${answer}) is unavailable, and asked for again after 30 s`, async () => {
            let now = 1_000_000
            const skills = lister(() => now)
            seedCodexSkill(join(box.home, '.codex', 'skills'), 'there', '---\nname: there\ndescription: There\n---\n')
            const python = join(box.bin, 'python3')
            writeFileSync(python, `#!/bin/sh\nmark=\${5#??}\nprintf '%s\\n%s\\n' "\${mark%%\\"*}" '${answer}'\n`, { mode: 0o755 })
            expect(await skills.forHost(HOST, { agent: 'codex' }))
                .toEqual({ commands: [], unavailable: 'Host skills unavailable: could not read them on fakehost.' })
            rmSync(python)
            now += 30_001
            expect((await skills.forHost(HOST, { agent: 'codex' })).commands.map((command) => command.name)).toEqual(['there'])
        })
    }

    test('T1986 a Mac without the developer tools is not asked to run /usr/bin/python3: it would open an install dialog there', () => {
        test.skip(process.platform !== 'darwin' || !existsSync('/usr/bin/python3'), 'macOS only')
        symlinkSync('/usr/bin/python3', join(box.bin, 'python3'))
        const sh = (script: string): string => execFileSync('/bin/sh', ['-c', script], { env: { PATH: `${box.bin}:/usr/bin:/bin`, HOME: box.home }, encoding: 'utf8' })
        const found = `${FIND_PYTHON}\nprintf %s "$py"`
        // a session whose process is gone: only the sh reading, taken without a Python, has a frame for it
        const sync = remoteSyncScript([{ sessionId: 's1', tmux: { socket: 'default', name: 'x' }, pid: 999_999, known: '-', offset: 0 }], 'MARK')
        expect(sync).toContain(FIND_PYTHON)
        expect(codexSkillsScript('MARK', { agent: 'codex' })).toContain(FIND_PYTHON)

        writeFileSync(join(box.bin, 'xcode-select'), '#!/bin/sh\nexit 2\n', { mode: 0o755 })
        expect(sh(found)).toBe('')
        expect(sh(sync)).toContain('@@ s1 ')

        file(join(box.root, 'tools', 'usr', 'bin', 'python3'), '')
        chmodSync(join(box.root, 'tools', 'usr', 'bin', 'python3'), 0o755)
        writeFileSync(join(box.bin, 'xcode-select'), `#!/bin/sh\necho ${JSON.stringify(join(box.root, 'tools'))}\n`, { mode: 0o755 })
        expect(sh(found)).toBe(join(box.bin, 'python3'))
    })

    test('T1983 a session with a CODEX_HOME of its own has that one\'s skills, kept apart from the login shell\'s', async () => {
        const own = join(box.home, 'work "profile" 한글')
        const linked = join(box.home, 'linked')
        seedCodexSkill(join(box.home, '.codex', 'skills'), 'usual', '---\nname: usual\ndescription: Login shell\n---\n')
        seedCodexSkill(join(own, 'skills', '.system'), 'own', '---\nname: own\ndescription: The session\'s\n---\n')
        mkdirSync(join(box.home, '.codex', 'sessions'))
        mkdirSync(linked)
        const host = lister()
        const names = async (codexHome?: string): Promise<string[]> => (await host.forHost(HOST, { agent: 'codex', codexHome })).commands.map((c) => c.name)
        expect(await names()).toEqual(['usual'])
        expect(await names(own)).toEqual(['own'])
        expect(host.peek(HOST, { agent: 'codex' }).map((c) => c.name)).toEqual(['usual'])

        const log = join(own, 'sessions', '2026', '12', '29', `rollout-2026-12-29T00-00-00-${CODEX_ID}.jsonl`)
        file(log, `${JSON.stringify({ type: 'session_meta', payload: { id: CODEX_ID, cwd: '/h' } })}\n`)
        writeFileSync(join(box.bin, 'ps'), '#!/bin/sh\necho "10 1 10 10 codex"\n', { mode: 0o755 })
        writeFileSync(join(box.bin, 'lsof'), `#!/bin/sh\ncat <<'END'\np10\nf8\nn${log}\nEND\n`, { mode: 0o755 })
        const remote = new RemoteTranscripts({
            sessions: () => [{ sessionId: 'cx', pid: 10, target: { host: HOST } }], onConversation: () => undefined,
            dir: join(box.root, 'copies'), controlDir: join(box.root, 'cm'), sshBinary: join(box.bin, 'ssh')
        })
        await remote.tick()
        expect(remote.fileFor(CODEX_ID, 'cx')).toBeTruthy()
        expect(remote.codexHomeOf('cx')).toBe(own)
        remote.forget('cx')
        expect(remote.codexHomeOf('cx')).toBeUndefined()

        // the login shell's own home, whose sessions are a link into another one, is the one that log belongs to
        seedCodexSkill(join(linked, 'skills'), 'linked', '---\nname: linked\ndescription: Its sessions are a link\n---\n')
        symlinkSync(join(box.home, '.codex', 'sessions'), join(linked, 'sessions'))
        clearCodexHomeShell(box, `export CODEX_HOME=${JSON.stringify(linked)}`)
        expect((await lister().forHost(HOST, { agent: 'codex', codexHome: join(box.home, '.codex') })).commands.map((c) => c.name)).toEqual(['linked'])
    })

    test('codexRolloutCwd reads host cwd from copied rollout session_meta without local realpath', () => {
        const normal = join(box.root, 'rollout-normal.jsonl')
        writeFileSync(normal, `${JSON.stringify({ timestamp: '2026-12-28T00:00:00Z', type: 'session_meta', payload: { id: 'abc', cwd: '/h/projects/app' } })}\n`)
        expect(codexRolloutCwd(normal)).toBe('/h/projects/app')

        // T1982: another log under the same name, and a folder whose name holds a line break
        writeFileSync(normal, `${JSON.stringify({ type: 'session_meta', payload: { id: 'abc', cwd: '/h/two\nlines' } })}\n`)
        expect(codexRolloutCwd(normal)).toBe('/h/two\nlines')

        const huge = join(box.root, 'rollout-huge.jsonl')
        writeFileSync(huge, `{"timestamp":"2026-12-28T00:00:00Z","type":"session_meta","payload":{"id":"abc","cwd":"/h/work/deep","base_instructions":"${'x'.repeat(300_000)}"}}\n`)
        expect(codexRolloutCwd(huge)).toBe('/h/work/deep')

        const invalid = join(box.root, 'rollout-invalid.jsonl')
        writeFileSync(invalid, `${JSON.stringify({ type: 'other', payload: { cwd: '/h/x' } })}\n`)
        expect(codexRolloutCwd(invalid)).toBeUndefined()

        const badPath = join(box.root, 'rollout-bad.jsonl')
        writeFileSync(badPath, `${JSON.stringify({ type: 'session_meta', payload: { cwd: 'relative/path' } })}\n`)
        expect(codexRolloutCwd(badPath)).toBeUndefined()

        expect(codexRolloutCwd(join(box.root, 'missing.jsonl'))).toBeUndefined()
    })
})

/**
 * Opt-in: `REAL_REMOTE_HOST=<ssh alias>` reads a real host's list through real ssh and the app's ControlMaster
 * folder. Read only — nothing is written there. 2026-12-04 macmini: 256 skills · 44 commands, 823 ms warm.
 */
test.describe('T300 real host (REAL_REMOTE_HOST)', () => {
    const real = process.env.REAL_REMOTE_HOST
    test.skip(!real, 'set REAL_REMOTE_HOST=<ssh alias> to read a real host')

    test('the host\'s skills and commands come back cleaned, once per host', async () => {
        test.setTimeout(60_000)
        const lister = new RemoteCommands({ controlDir: join('/tmp', `climanager-ssh-${process.getuid?.() ?? 0}`), macHome: process.env.HOME })
        const started = Date.now()
        const result = await lister.forHost(real!)
        const took = Date.now() - started
        expect(result.unavailable).toBeUndefined()
        const skills = result.commands.filter((c) => c.source === 'skill').length
        const commands = result.commands.filter((c) => c.source === 'command').length
        console.log(`[T300 real] ${real}: ${skills} skills · ${commands} commands in ${took} ms`)
        expect(result.commands.length).toBeGreaterThan(0)
        for (const c of result.commands) {
            expect(c.name).toMatch(/^[^\s\x00-\x1f\x7f]{1,100}$/)
            expect(c.description.length).toBeLessThanOrEqual(300)
            // no home folder of either machine in the menu's text
            expect(c.description).not.toMatch(/\/(Users|home)\/[^/\s]+/)
            expect(c.description).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f]/)
        }
        const again = Date.now()
        expect(await lister.forHost(real!)).toBe(result)
        expect(Date.now() - again).toBeLessThan(50)
    })
})
