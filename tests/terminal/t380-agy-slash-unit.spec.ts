import { test, expect } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createChatCommandLister } from '../../src/main/chatCommands'
import { ConversationService } from '../../src/main/ConversationService'
import { activeTrigger, composerPieces } from '../../src/renderer/src/components/ChatView/chatLib'
import type { ChatCommand } from '../../src/shared/conversation'

/**
 * T380 — the Chat's `/` menu in an Antigravity CLI (agy) session (75c9209c, fb-1206). agy 1.5.25 was read on
 * 2026-12-06 in a scratch folder, typing only (no prompt sent): its menu lists 48 built-ins
 * (fixtures/agy/agy-1.5.25-slash-builtins.txt, in its order), then skills from the project's `.agents` · `.agent` ·
 * `_agents` · `_agent` `skills/` folders (up to the repository root; a project skill shadows a global one of the
 * same name), `~/.gemini/config/skills`, `~/.agents/skills` and four of its bundled skills. A skill is named by its
 * frontmatter `name`, shown with no description when it has none, hidden by `disable-slash-command: true` and
 * shown all the same with `user-invocable: false`. Its menu opens only for a `/` opening the message — not after
 * words, not on a later line — and a `/name ` with the space shuts it (Enter then sends). Electron-free.
 */

const FIXTURE = join(__dirname, 'fixtures', 'agy', 'agy-1.5.25-slash-builtins.txt')

let root = ''
test.beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 't380-'))
})
test.afterEach(() => {
    rmSync(root, { recursive: true, force: true })
})

function skill(folder: string, fields: Record<string, string>, body = 'body line'): void {
    mkdirSync(folder, { recursive: true })
    const head = Object.entries(fields).map(([key, value]) => `${key}: ${value}`).join('\n')
    writeFileSync(join(folder, 'SKILL.md'), `---\n${head}\n---\n${body}\n`)
}

function lister(home: string, agyHome?: string) {
    return createChatCommandLister({
        home,
        claudeConfigDir: () => join(home, '.claude'),
        codexHome: () => join(home, '.codex'),
        ...(agyHome ? { agyHome: () => agyHome } : {})
    })
}

/** A home and a repository as agy reads them; the session runs in `repo/sub`. */
function world() {
    const home = join(root, 'home')
    const agyHome = join(home, '.gemini', 'antigravity-cli')
    const repo = join(root, 'repo')
    mkdirSync(join(repo, '.git'), { recursive: true })
    mkdirSync(join(repo, 'sub'), { recursive: true })
    skill(join(home, '.gemini', 'config', 'skills', 'pitch-deck'), { name: 'pitch-deck', description: 'Make a pitch deck' })
    skill(join(home, '.gemini', 'config', 'skills', 'shared'), { name: 'shared', description: 'from gemini config' })
    skill(join(home, '.gemini', 'config', 'skills', 'eli5'), { name: 'eli5', description: 'global eli5' })
    skill(join(home, '.agents', 'skills', 'shared'), { name: 'shared', description: 'from agents' })
    skill(join(home, '.agents', 'skills', 'agents-only'), { name: 'agents-only', description: 'only in ~/.agents' })
    skill(join(home, '.agents', 'skills', 'not-for-people'), { name: 'not-for-people', description: 'agent only', 'user-invocable': 'false' })
    skill(join(home, '.agents', 'skills', 'no-slash'), { name: 'no-slash', description: 'hidden', 'disable-slash-command': 'true' })
    skill(join(repo, '.agents', 'skills', 'eli5'), { name: 'eli5', description: 'project eli5' })
    skill(join(repo, '.agents', 'skills', 'folder-name'), { name: 'renamed', description: 'named by frontmatter' })
    skill(join(repo, '.agents', 'skills', 'bare'), { name: 'bare' }, 'a body line is no description to agy')
    skill(join(repo, '.agent', 'skills', 'dot-agent'), { name: 'dot-agent', description: '.agent' })
    skill(join(repo, '_agents', 'skills', 'under-agents'), { name: 'under-agents', description: '_agents' })
    // agy reads `.agents` only: a project's Claude or Gemini skills folder is not on its menu
    skill(join(repo, '.claude', 'skills', 'claude-project'), { name: 'claude-project', description: 'x' })
    skill(join(repo, '.gemini', 'skills', 'gemini-project'), { name: 'gemini-project', description: 'x' })
    // bundled: run-workflow is on the menu, automation and conversations are not
    skill(join(agyHome, 'builtin', 'skills', 'run-workflow'), { name: 'run-workflow', description: 'Write a workflow' })
    skill(join(agyHome, 'builtin', 'skills', 'automation'), { name: 'automation', description: 'not on the menu' })
    skill(join(agyHome, 'builtin', 'skills', 'conversations'), { name: 'conversations', description: 'x', 'disable-slash-command': 'true' })
    return { home, agyHome, repo, cwd: join(repo, 'sub') }
}

test.describe('T380 agy `/` list', () => {
    test('the built-ins are agy 1.5.25\'s, in its order, and only the panels open the terminal', () => {
        const { home, agyHome, cwd } = world()
        const list = lister(home, agyHome)('agy', cwd)
        const recorded = readFileSync(FIXTURE, 'utf8').trim().split('\n')
        const builtins = list.filter((command) => command.source === 'builtin')
        expect(builtins.map((command) => command.name)).toEqual(recorded)
        const terminal = (name: string) => builtins.find((command) => command.name === name)?.terminal
        for (const name of ['help', 'skills', 'mcp', 'projects', 'keybindings', 'context', 'changelog']) expect(terminal(name), name).toBe('always')
        for (const name of ['model', 'effort', 'theme']) expect(terminal(name), name).toBe('bare')
        // these print one line and the prompt comes back (2026-12-06), or go to the model
        for (const name of ['copy', 'btw', 'rename', 'add-dir', 'open', 'goal', 'plan', 'compact']) expect(terminal(name), name).toBeUndefined()
    })

    test('skills from the folders agy reads, by its rules, the first of a name winning', () => {
        const { home, agyHome, cwd } = world()
        const list = lister(home, agyHome)('agy', cwd)
        const skills = list.filter((command) => command.source !== 'builtin')
        const byName = new Map(skills.map((command) => [command.name, command]))
        expect(skills.map((command) => `${command.source}:${command.name}`).sort()).toEqual(
            [
                'project:bare', 'project:dot-agent', 'project:eli5', 'project:renamed', 'project:under-agents',
                'skill:agents-only', 'skill:not-for-people', 'skill:pitch-deck', 'skill:run-workflow', 'skill:shared'
            ].sort()
        )
        expect(byName.get('eli5')?.description).toBe('project eli5')
        expect(byName.get('shared')?.description).toBe('from gemini config')
        expect(byName.get('bare')?.description).toBe('')
        expect(byName.get('run-workflow')?.description).toBe('Write a workflow')
        // no folder of agy's own: none of its bundled skills
        expect(lister(home)('agy', cwd).some((command) => command.name === 'run-workflow')).toBe(false)
    })

    test('Claude and Codex lists are as before: no agy built-in, no ~/.gemini skill', () => {
        const { home, agyHome, cwd } = world()
        const claude = lister(home, agyHome)('claude', cwd).map((command) => command.name)
        expect(claude).toContain('compact')
        for (const name of ['credits', 'projects', 'pitch-deck', 'run-workflow', 'renamed']) expect(claude).not.toContain(name)
        const codex = lister(home, agyHome)('codex', cwd)
        expect(codex.some((command) => command.name === 'credits' || command.name === 'pitch-deck')).toBe(false)
        // Codex reads ~/.agents/skills itself (its `$` skills, with a description)
        expect(codex.find((command) => command.name === 'agents-only')?.trigger).toBe('$')
    })

    test('ConversationService keeps agy commands separate from OpenCode commands and remote agy', async () => {
        const { home, agyHome, cwd } = world()
        const list = lister(home, agyHome)
        const sessions: Record<string, object> = {
            agy: { cwd, cliToolName: 'agy', cliSessionId: '00000000-0000-4000-8000-000000000380' },
            opencode: { cwd, cliToolName: 'opencode', cliSessionId: 'ses_t380' },
            remote: { cwd, cliToolName: 'agy', remoteHost: 'fakehost', cliSessionId: '00000000-0000-4000-8000-000000000381' },
            shell: { cwd }
        }
        const service = new ConversationService({ session: (id: string) => sessions[id] ?? null, listCommands: list, mirror: {} } as never)
        const names = (await service.commandsFor('agy')).map((command: ChatCommand) => command.name)
        expect(names).toContain('help')
        expect(names).toContain('pitch-deck')
        const openCode = await service.commandsFor('opencode')
        expect(openCode.find(item => item.name === 'agents-only')?.trigger).toBe('@')
        expect(openCode.some(item => item.source === 'builtin' && item.name === 'models')).toBe(true)
        expect(openCode.some(item => item.name === 'pitch-deck' || item.name === 'credits')).toBe(false)
        expect(await service.commandsFor('remote')).toEqual([])
        expect(await service.commandsFor('shell')).toEqual([])
    })

    test('on this Mac: the list is what agy\'s own menu showed (opt-in AGY_MENU_NAMES=<file>, AGY_MENU_CWD)', () => {
        const file = process.env.AGY_MENU_NAMES
        test.skip(!file, 'AGY_MENU_NAMES not set')
        const names = readFileSync(file as string, 'utf8').trim().split('\n')
        const home = process.env.HOME as string
        const list = lister(home, join(home, '.gemini', 'antigravity-cli'))('agy', process.env.AGY_MENU_CWD)
        const seen = new Set<string>()
        const ours = list.filter((command) => (seen.has(command.name) ? false : (seen.add(command.name), true))).map((command) => command.name)
        expect([...ours].sort()).toEqual([...names].sort())
    })
})

test.describe('T380 agy composer: built-ins only opening the message', () => {
    test('offset 0 completes everything, a later `/` after whitespace skills only (T393 has the rest)', () => {
        const at = (text: string) => activeTrigger(text, text.length, false, true)
        expect(at('/')).toEqual({ kind: 'slash', prefix: '/', query: '', start: 0 })
        expect(at('/pitch')).toEqual({ kind: 'slash', prefix: '/', query: 'pitch', start: 0 })
        expect(at('/pitch-deck ')).toBeNull()
        expect(at('hello /pitch')).toEqual({ kind: 'slash', prefix: '/', query: 'pitch', start: 6, inline: true })
        expect(at('hello\n/pitch')).toEqual({ kind: 'slash', prefix: '/', query: 'pitch', start: 6, inline: true })
        expect(at(' /pitch')).toEqual({ kind: 'slash', prefix: '/', query: 'pitch', start: 1, inline: true })
        expect(at('$eli5')).toBeNull()
        // `@` still completes files and sessions anywhere
        expect(at('see @rep')).toEqual({ kind: 'file', query: 'rep', start: 4 })
        // Claude is as before: a line's start and after a space
        expect(activeTrigger('hello\n/pitch', 12, false)).toMatchObject({ kind: 'slash', query: 'pitch' })
        expect(activeTrigger('hello /pitch', 12, false)).toMatchObject({ kind: 'slash', query: 'pitch', inline: true })
    })

    test('a built-in is painted at offset 0 only, a skill after any whitespace', () => {
        const commands: ChatCommand[] = [
            { name: 'pitch-deck', description: '', source: 'skill' },
            { name: 'help', description: '', source: 'builtin' }
        ]
        const painted = (text: string, agy: boolean) =>
            composerPieces(text, { commands, codex: false, builtinsAtStartOnly: agy }).filter((piece) => piece.kind === 'command').map((piece) => piece.text)
        expect(painted('/pitch-deck make one', true)).toEqual(['/pitch-deck'])
        expect(painted('hello\n/pitch-deck', true)).toEqual(['/pitch-deck'])
        expect(painted('hello /pitch-deck', true)).toEqual(['/pitch-deck'])
        // the same opening as the menu: offset 0 (agy opens no menu for ` /zz` either, 2026-12-07)
        expect(painted(' /help', true)).toEqual([])
        expect(painted(' /help', false)).toEqual(['/help'])
        // Claude paints a mid-message skill, as before
        expect(painted('hello /pitch-deck', false)).toEqual(['/pitch-deck'])
    })
})

test.describe('T380 agy list cost (opt-in AGY_LIST_PERF=1)', () => {
    test('first read on this Mac and a home that fills the folder budget', () => {
        test.skip(!process.env.AGY_LIST_PERF, 'AGY_LIST_PERF not set')
        const time = (run: () => ChatCommand[]) => {
            const start = process.hrtime.bigint()
            const list = run()
            return { ms: Number(process.hrtime.bigint() - start) / 1e6, list }
        }
        const home = process.env.HOME as string
        const cwd = process.env.AGY_LIST_CWD ?? process.cwd()
        const mac = [0, 1, 2].map(() => time(() => lister(home, join(home, '.gemini', 'antigravity-cli'))('agy', cwd)))
        const folders = (root: string) => {
            try {
                return require('fs').readdirSync(root).length as number
            } catch {
                return 0
            }
        }
        // 3000 skill folders across the global roots: the budget runs out (AGY_MAX_FOLDERS)
        const fake = join(root, 'perf-home')
        for (let i = 0; i < 1600; i++) skill(join(fake, '.gemini', 'config', 'skills', `g-${i}`), { name: `g-${i}`, description: `skill ${i}` })
        for (let i = 0; i < 1600; i++) skill(join(fake, '.agents', 'skills', `a-${i}`), { name: `a-${i}`, description: `skill ${i}` })
        const full = [0, 1, 2].map(() => time(() => lister(fake)('agy', join(root, 'perf-cwd'))))
        const report = {
            mac: {
                ms: mac.map((run) => Math.round(run.ms * 10) / 10),
                commands: mac[0].list.length,
                skills: mac[0].list.filter((command) => command.source !== 'builtin').length,
                folders: { geminiConfig: folders(join(home, '.gemini', 'config', 'skills')), agents: folders(join(home, '.agents', 'skills')) }
            },
            budget: { ms: full.map((run) => Math.round(run.ms * 10) / 10), skillFolders: 3200, listed: full[0].list.length - 48 }
        }
        console.log(JSON.stringify(report))
        expect(report.budget.listed).toBeLessThan(3200)
    })
})
