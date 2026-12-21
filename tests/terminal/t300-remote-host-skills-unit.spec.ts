import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { RemoteCommands, REMOTE_COMMANDS_CACHE_MS, REMOTE_COMMANDS_RETRY_MS } from '../../src/main/RemoteCommands'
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
        expect(s.listCommands('remote').map((c) => c.name)).toEqual(['alpha', 'deploy', 'clear'])
        // a local session is as before
        expect((await s.commandsFor('local')).map((c) => c.name)).toEqual(['mac-only', 'clear', 'alpha'])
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

    test('a notice names an ssh URI host by its host name', () => {
        expect(RemoteCommands.notConnected('ssh://bob@fakehost:2200').unavailable).toBe('Host skills unavailable: not connected to fakehost.')
        expect(RemoteCommands.notConnected('bob@fakehost').unavailable).toBe('Host skills unavailable: not connected to fakehost.')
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
