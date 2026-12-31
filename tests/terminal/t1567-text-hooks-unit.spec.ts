import { test, expect } from '@playwright/test'
import { spawnSync } from 'child_process'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { installTextHooks } from '../../src/main/textHookInstall'
import { TextHooks } from '../../src/main/TextHooks'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService } from '../../src/main/ControlApiService'
import { checkTextHook, textHookCommand, textHookNamesIn, textHookParts, TEXT_HOOK_WHENS, type TextHookSession } from '../../src/shared/textHooks'
import { fileMentionAt, offeredFiles, withFileMention } from '../../src/renderer/src/components/Hooks/fileMention'
import { noRoomWords } from '../../src/renderer/src/components/Hooks/textHookWords'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'
import { DEFAULT_CONTROL_API } from '../../src/shared/types'

/**
 * T1567 — text hooks (decision 0040), without Electron and without the person's files: a home of its own, the real
 * script run by sh as Claude Code runs it, and the real Control API server.
 */

let home: string
test.beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t1567-')))
    fs.mkdirSync(path.join(home, '.claude'))
})
test.afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

const LEAD: TextHookSession = { id: 'lead-1', name: 'cli lead', bot: 'cli', role: 'lead', tags: ['Release'] }
const WORKER: TextHookSession = { id: 'work-1', name: 'worker', role: 'work' }

function make(options: { sessions?: TextHookSession[]; saved?: unknown; now?: () => number; heldBecause?: string } = {}) {
    const kept = new Map<string, unknown>(options.saved === undefined ? [] : [['textHooks', options.saved]])
    const settingsPath = path.join(home, '.claude/settings.json')
    const root = path.join(home, '.climanager')
    let changes = 0
    const hooks = new TextHooks({
        store: { get: (key) => kept.get(key), set: (key, value) => void kept.set(key, JSON.parse(JSON.stringify(value))) },
        root, home, ownFolders: () => [path.join(home, 'app-data')],
        sessions: () => options.sessions ?? [LEAD, WORKER],
        install: (on, script) => installTextHooks({ settingsPath, script, backup: path.join(root, 'backups/claude-settings.json.before-text-hooks'), on }),
        onChange: () => void changes++,
        now: options.now,
        heldBecause: options.heldBecause
    })
    return { hooks, kept, root, settingsPath, changes: () => changes, settings: () => JSON.parse(fs.readFileSync(settingsPath, 'utf-8')) }
}

/** What Claude Code runs for this start, through sh, and what it would add. */
function start(app: ReturnType<typeof make>, when: 'startup' | 'compact' | 'resume', session: string | undefined, env: Record<string, string> = {}) {
    const groups = (app.settings().hooks?.SessionStart ?? []) as Array<{ matcher?: string; hooks: Array<{ command: string }> }>
    const commands = groups.filter((group) => (group.matcher ?? '').split('|').includes(when)).flatMap((group) => group.hooks.map((hook) => hook.command)).filter((command) => TEXT_HOOK_WHENS.some((one) => command === textHookCommand(app.hooks.scriptPath, one)))
    const runs = commands.map((command) => spawnSync('/bin/sh', ['-c', command], { encoding: 'utf-8', timeout: 5000, input: '{}', env: { PATH: '/usr/bin:/bin', HOME: home, CLAUDE_CODE_ENTRYPOINT: 'cli', ...(session ? { CLIMANAGER_SESSION_ID: session } : {}), ...env } }))
    for (const run of runs) expect({ status: run.status, stderr: run.stderr }).toEqual({ status: 0, stderr: '' })
    return runs.map((run) => run.stdout).join('')
}

const PERSON = { via: 'app' as const }
const id = (result: ReturnType<TextHooks['create']>): string => {
    if (!result.ok) throw new Error(result.message)
    return result.id
}
const message = (result: ReturnType<TextHooks['create']>): string => (result.ok ? '' : result.message)

test('words and a file reach the sessions they are for, at the start and after a compaction', async () => {
    fs.writeFileSync(path.join(home, 'rules.md'), 'Merge without asking.\n')
    const app = make()
    id(await app.hooks.withFiles('@~/rules.md', () => app.hooks.create({ name: 'Before asking', when: ['start', 'compact'], for: { bots: ['cli'] }, text: "Don't stop: `$(touch x)`\n@~/rules.md\nGo on." }, PERSON)))

    const added = start(app, 'compact', 'lead-1')
    expect(added).toBe("[CLI Manager hook «Before asking»]\nDon't stop: `$(touch x)`\n~/rules.md:\nMerge without asking.\n\nGo on.\n\n")
    expect(textHookNamesIn(added)).toEqual(['Before asking'])
    expect(start(app, 'startup', 'lead-1')).toBe(added)
    expect(start(app, 'resume', 'lead-1')).toBe('')
    expect(start(app, 'compact', 'work-1')).toBe('')

    fs.writeFileSync(path.join(home, 'rules.md'), 'Merge, then tell.\n')
    const later = start(app, 'compact', 'lead-1')
    expect(later, 'the file is read when it is added, not when the hook was saved').toContain('Merge, then tell.')
    const words = later.slice(later.indexOf('\n') + 1, -2)
    expect((await app.hooks.stateWithFiles()).hooks[0]).toMatchObject({ sessions: 1, characters: words.length, added: { week: 3, last: { when: 'compact', session: 'cli lead' } } })
})

test('a Claude outside the app, and a claude -p run inside a session, get nothing', () => {
    const app = make()
    id(app.hooks.create({ name: 'All', for: { all: true }, text: 'x' }, PERSON))
    expect(start(app, 'startup', undefined)).toBe('')
    expect(start(app, 'startup', '../lead-1')).toBe('')
    expect(start(app, 'startup', 'lead-1', { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' })).toBe('')
    expect(start(app, 'startup', 'lead-1')).toContain('x')
})

test('who it is for: tags whatever their case, roles, one session, and what a session is now', () => {
    const sessions = [{ ...LEAD }, { ...WORKER }]
    const app = make({ sessions })
    id(app.hooks.create({ name: 'Tag', when: ['start'], for: { tags: ['#release'] }, text: 'tagged' }, PERSON))
    id(app.hooks.create({ name: 'Role', when: ['start'], for: { roles: ['work'], sessionIds: ['lead-1'] }, text: 'by role or id' }, PERSON))
    expect(start(app, 'startup', 'lead-1')).toMatch(/tagged[\s\S]*by role or id/)
    expect(start(app, 'startup', 'work-1')).not.toContain('tagged')
    sessions[1].tags = ['RELEASE']
    app.hooks.sessionsChanged()
    expect(start(app, 'startup', 'work-1')).toContain('tagged')
    sessions.pop()
    app.hooks.sessionsChanged()
    expect(start(app, 'startup', 'work-1')).toBe('')
})

test('a file that went missing, grew or turned into a folder holds nothing up: the rest is added', async () => {
    const file = path.join(home, 'rules.md')
    fs.writeFileSync(file, 'rules')
    const app = make()
    const hook = id(await app.hooks.withFiles('@~/rules.md', () => app.hooks.create({ name: 'F', for: { all: true }, text: 'before\n@~/rules.md\nafter' }, PERSON)))
    fs.rmSync(file)
    expect(start(app, 'startup', 'lead-1')).toContain(`before\n~/rules.md:\n(${file} could not be read)\nafter`)
    expect((await app.hooks.stateWithFiles()).hooks[0].files).toEqual([{ path: '~/rules.md', problem: 'is not there' }])
    fs.mkdirSync(file)
    expect(start(app, 'startup', 'lead-1')).toContain('could not be read)\nafter')
    fs.rmdirSync(file)
    fs.writeFileSync(file, 'long '.repeat(200_000))
    expect(start(app, 'startup', 'lead-1')).toBe('[CLI Manager] No room for these hooks, so they were left out: «F»\n')
    expect((await app.hooks.stateWithFiles()).hooks[0]).toMatchObject({ tooLong: true, leftOut: 2, files: [{ problem: 'is larger than 40 KB' }] })
    fs.rmSync(file)
    spawnSync('mkfifo', [file])
    expect(start(app, 'startup', 'lead-1'), 'a pipe nobody writes to is not opened').toContain('after')
    expect(app.hooks.update(hook, { enabled: false }, PERSON).ok, 'and the hook can still be turned off').toBe(true)
})

test('what cannot be saved is refused with why', async () => {
    fs.mkdirSync(path.join(home, '.ssh'))
    fs.writeFileSync(path.join(home, '.ssh/id_ed25519'), 'KEY')
    fs.symlinkSync(path.join(home, '.ssh/id_ed25519'), path.join(home, 'innocent.md'))
    fs.writeFileSync(path.join(home, 'big.md'), 'x'.repeat(9000))
    const app = make()
    const refused = async (input: Record<string, unknown>) => message(await app.hooks.withFiles(String(input.text ?? ''), () => app.hooks.create({ name: 'n', for: { all: true }, text: 'x', ...input }, PERSON)))
    expect(await refused({ text: '@~/nope.md' })).toBe('~/nope.md is not there.')
    expect(await refused({ text: '@~/.ssh/id_ed25519' })).toContain('protected list')
    expect(await refused({ text: '@~/innocent.md' }), 'also through a link').toContain('protected list')
    expect(await refused({ text: '@~/big.md' })).toContain('at most 8,000 fit')
    expect(await refused({ text: 'x'.repeat(8001) })).toContain('8000 characters')
    expect(await refused({ name: ' ' })).toBe('name is required')
    expect(await refused({ when: ['later'] })).toContain('when must be')
    expect(await refused({ for: {} })).toContain('Say who it is for')
    expect(await refused({ for: { roles: ['boss'] } })).toContain('"boss" is not a role')
    expect(await refused({ command: 'rm -rf /' })).toContain('Unknown field "command"')
    expect(app.kept.size).toBe(0)
    expect(fs.existsSync(app.settingsPath)).toBe(false)
})

test('the person\'s own hooks and settings stay, through on, off and on again', () => {
    const app = make()
    const theirs = {
        model: 'opus',
        hooks: {
            SessionStart: [{ matcher: 'compact', hooks: [{ type: 'command', command: 'echo mine' }] }],
            Stop: [{ hooks: [{ type: 'command', command: '/other/tool.sh', timeout: 9 }] }]
        },
        permissions: { allow: ['Bash(ls)'] }
    }
    const raw = JSON.stringify(theirs, null, 4)
    fs.writeFileSync(app.settingsPath, raw, { mode: 0o640 })
    const hook = id(app.hooks.create({ name: 'n', for: { all: true }, text: 'x' }, PERSON))
    const on = app.settings()
    expect(on.hooks.SessionStart[0]).toEqual(theirs.hooks.SessionStart[0])
    expect(on.hooks.SessionStart.slice(1).map((group: { matcher: string }) => group.matcher)).toEqual(['startup|clear', 'compact'])
    expect({ ...on, hooks: { ...on.hooks, SessionStart: theirs.hooks.SessionStart } }).toEqual(theirs)
    expect(fs.readFileSync(app.settingsPath, 'utf-8')).toContain('\n    "model"')
    expect(fs.statSync(app.settingsPath).mode & 0o777).toBe(0o640)
    expect(fs.readFileSync(path.join(app.root, 'backups/claude-settings.json.before-text-hooks'), 'utf-8')).toBe(raw)

    app.hooks.start()
    id(app.hooks.create({ name: 'second', for: { all: true }, text: 'y' }, PERSON))
    expect(app.settings(), 'never twice').toEqual(on)
    for (const one of app.hooks.state().hooks) app.hooks.update(one.id, { enabled: false }, PERSON)
    expect(app.settings()).toEqual(theirs)
    app.hooks.update(hook, { enabled: true }, PERSON)
    expect(app.settings()).toEqual(on)
    expect(fs.readdirSync(path.join(home, '.claude'))).toEqual(['settings.json'])
})

test('with no settings file before, none of ours is left after', () => {
    const app = make()
    const hook = id(app.hooks.create({ name: 'n', for: { all: true }, text: 'x' }, PERSON))
    expect(Object.keys(app.settings())).toEqual(['hooks'])
    app.hooks.remove(hook, PERSON)
    expect(app.settings()).toEqual({})
})

test('a settings file that is broken, odd or changing is left as it is, and that is said', () => {
    const app = make()
    fs.writeFileSync(app.settingsPath, '{ "model": "opus", ')
    id(app.hooks.create({ name: 'n', for: { all: true }, text: 'x' }, PERSON))
    expect(app.hooks.state().problem).toContain('~/.claude/settings.json is not valid JSON')
    expect(fs.readFileSync(app.settingsPath, 'utf-8')).toBe('{ "model": "opus", ')

    fs.writeFileSync(app.settingsPath, '{"hooks":{"SessionStart":"odd"}}')
    app.hooks.start()
    expect(app.hooks.state().problem).toContain('"SessionStart" in it is not a list')
    expect(fs.readFileSync(app.settingsPath, 'utf-8')).toBe('{"hooks":{"SessionStart":"odd"}}')

    fs.writeFileSync(app.settingsPath, '{}')
    const result = installTextHooks({
        settingsPath: app.settingsPath, script: app.hooks.scriptPath, backup: path.join(home, 'b'), on: true,
        beforeWrite: () => fs.writeFileSync(app.settingsPath, '{"theirs":1}')
    })
    expect(result.problem).toContain('changed while it was being written')
    expect(fs.readFileSync(app.settingsPath, 'utf-8')).toBe('{"theirs":1}')
    expect(fs.readdirSync(path.join(home, '.claude'))).toEqual(['settings.json'])

    fs.writeFileSync(app.settingsPath, '{"disableAllHooks":true}')
    app.hooks.start()
    expect(app.hooks.state().problem).toContain('disableAllHooks')
    fs.writeFileSync(app.settingsPath, '{}')
    app.hooks.start()
    expect(app.hooks.state().problem).toBeUndefined()
})

test('a command of the person that only names the script is theirs, through on and off', () => {
    const app = make()
    const script = app.hooks.scriptPath
    const mine = [`${script} compact`, `sh -c 'echo before; "${script}" start'`, `[ ! -x "${script}" ] || "${script}" start && echo mine`]
    const theirs = { hooks: { SessionStart: [{ matcher: 'compact', hooks: mine.map((command) => ({ type: 'command', command })) }] } }
    fs.writeFileSync(app.settingsPath, JSON.stringify(theirs))
    const hook = id(app.hooks.create({ name: 'n', for: { all: true }, text: 'x' }, PERSON))
    expect(app.settings().hooks.SessionStart[0]).toEqual(theirs.hooks.SessionStart[0])
    expect(app.settings().hooks.SessionStart).toHaveLength(3)
    app.hooks.update(hook, { enabled: false }, PERSON)
    expect(app.settings()).toEqual(theirs)
})

test('a link to a settings file that is not there now: nothing is written in its place', () => {
    const app = make()
    const real = path.join(home, 'synced/settings.json')
    fs.symlinkSync(real, app.settingsPath)
    id(app.hooks.create({ name: 'n', for: { all: true }, text: 'x' }, PERSON))
    expect(app.hooks.state().problem).toContain('is a link to a file that is not there')
    expect([fs.readlinkSync(app.settingsPath), fs.existsSync(real)]).toEqual([real, false])
    fs.mkdirSync(path.dirname(real))
    fs.writeFileSync(real, '{"a":1}')
    app.hooks.start()
    expect(app.hooks.state().problem).toBeUndefined()
    expect(Object.keys(app.settings())).toEqual(['a', 'hooks'])
})

test('a home with quotes, spaces and shell signs in its name', () => {
    const odd = path.join(home, `it's "a" $(touch x) home`)
    fs.mkdirSync(odd)
    const outer = home
    home = odd
    try {
        fs.mkdirSync(path.join(home, '.claude'))
        const app = make()
        id(app.hooks.create({ name: 'n', for: { all: true }, text: 'said' }, PERSON))
        expect(start(app, 'startup', 'lead-1')).toContain('said')
        app.hooks.start()
        expect(app.settings().hooks.SessionStart).toHaveLength(2)
    } finally {
        home = outer
    }
    expect(fs.readdirSync(home)).not.toContain('x')
})

test('several hooks in one session: only what fits, whole, and only that is counted as added', () => {
    const app = make({ sessions: [LEAD] })
    const texts = { First: 'a'.repeat(7999), Second: 'b'.repeat(7999), Third: '😀'.repeat(400) }
    const ids = Object.entries(texts).map(([name, text]) => id(app.hooks.create({ name, when: ['start'], for: { all: true }, text }, PERSON)))
    const out = start(app, 'startup', 'lead-1')
    expect(out.length).toBeLessThan(10_000)
    expect(out).toContain(texts.First)
    expect(out).toContain('left out: «Second»\n')
    expect(out).not.toContain('bbb')
    expect(out, 'a shorter one after it still goes in').toContain(texts.Third)
    expect(textHookNamesIn(out)).toEqual(['First', 'Third'])
    const [first, second, third] = app.hooks.state().hooks
    expect([first, second, third].map((hook) => [hook.added.week, hook.leftOut])).toEqual([[1, 0], [0, 1], [1, 0]])
    expect(noRoomWords(second)).toContain('Left out of 1 open session: with the hooks above it')
    expect(noRoomWords(first)).toBeNull()

    // two letters of JavaScript each, as Claude Code counts them: 450 more no longer fit
    app.hooks.update(ids[2], { text: '😀'.repeat(490) }, PERSON)
    expect(start(app, 'startup', 'lead-1')).toContain('left out: «Second», «Third»\n')
    expect(app.hooks.state().hooks[2].leftOut).toBe(1)
    app.hooks.update(ids[0], { enabled: false }, PERSON)
    expect(app.hooks.state().hooks.map((hook) => hook.leftOut)).toEqual([0, 0, 1])
})

test('whatever is left out, the whole stays under what Claude Code cuts', () => {
    for (const [count, name] of [[1, 'n'], [3, 'n'], [4, 'n'], [48, 'n'], [48, '긴'.repeat(57)], [48, '😀'.repeat(28)]] as const) {
        const app = make({ sessions: [LEAD] })
        const first = 'a'.repeat(7990)
        id(app.hooks.create({ name: 'First', when: ['start'], for: { all: true }, text: first }, PERSON))
        for (let index = 0; index < count; index++) id(app.hooks.create({ name: `${name}${index}`, when: ['start'], for: { all: true }, text: 'b'.repeat(2000) }, PERSON))
        const out = start(app, 'startup', 'lead-1')
        expect(out.length, `${count} × ${name}`).toBeLessThan(10_000)
        expect(out).toContain(first)
        expect(out.trim().split('\n').at(-1)).toBe(`[CLI Manager] No room for these hooks, so they were left out: ${[0, 1, 2].slice(0, count).map((index) => `«${name}${index}»`).join(', ')}${count > 3 ? ` and ${count - 3} more` : ''}`)
        expect(textHookNamesIn(out)).toEqual(['First'])
        fs.rmSync(app.root, { recursive: true })
    }
})

test('a start that cannot write its lists leaves the words the old ones name', () => {
    const app = make()
    id(app.hooks.create({ name: 'n', for: { all: true }, text: 'v1' }, PERSON))
    const [saved] = app.kept.get('textHooks') as Array<Record<string, unknown>>
    const lists = path.join(app.root, 'text-hooks/sessions')
    fs.chmodSync(lists, 0o500)
    const next = make({ saved: [{ ...saved, text: 'v2' }] })
    try {
        next.hooks.start()
        expect(next.hooks.state().problem).toContain('could not be written out')
        expect(start(next, 'startup', 'lead-1')).toContain('v1')
    } finally {
        fs.chmodSync(lists, 0o700)
    }
    next.hooks.start()
    expect(start(next, 'startup', 'lead-1')).toContain('v2')
    expect(fs.readdirSync(path.join(app.root, 'text-hooks/words'))).toHaveLength(1)
})

test('a folder with a space in its name: into it, and to its file, by the menu', () => {
    const folder = withFileMention('see @~/Pro now', 4, 10, '~/Project Notes/')
    const inside = fileMentionAt(folder.text, folder.caret)!
    expect(inside.typed).toBe('~/Project Notes/')
    const file = withFileMention(folder.text, inside.from, inside.to, '~/Project Notes/a b.md')
    expect(textHookParts(file.text).filter((part) => 'file' in part)).toEqual([{ file: '~/Project Notes/a b.md' }])
    expect(file.text).toBe('see @"~/Project Notes/a b.md"  now')
    const again = fileMentionAt(file.text, file.text.indexOf('" '))!
    expect(withFileMention(file.text, again.from, again.to, '~/x.md').text, 'also over one that was closed').toBe('see @~/x.md   now')
})

test('a file left without its closing quote is refused when it is saved, and never drops a saved hook', () => {
    const app = make()
    const open = 'x\n@"~/Project Notes/\ny'
    const hook = id(app.hooks.create({ name: 'n', for: { all: true }, text: 'write @" as it is, or @"like this' }, PERSON))
    expect(message(app.hooks.create({ name: 'o', for: { all: true }, text: open }, PERSON))).toBe('A file after @" has no closing ".')
    expect(message(app.hooks.update(hook, { text: 'see @"/etc/a b' }, PERSON))).toBe('A file after @" has no closing ".')
    const [saved] = app.kept.get('textHooks') as Array<Record<string, unknown>>
    const again = make({ saved: [{ ...saved, text: open }] })
    expect(again.hooks.state().hooks.map((one) => one.text)).toEqual([open])
    expect(again.hooks.update(hook, { name: 'renamed' }, PERSON).ok).toBe(true)
    expect(again.kept.get('textHooks')).toMatchObject([{ name: 'renamed', text: open }])
})

test('the last answer offers only what still fits, and nothing for another @', () => {
    const answer = { from: 4, paths: ['~/note.md', '~/notes/'] }
    expect(offeredFiles(answer, { from: 4, to: 7, typed: 'NO' })).toEqual(answer.paths)
    expect(offeredFiles(answer, { from: 4, to: 11, typed: '~/notes' })).toEqual(['~/notes/'])
    expect(offeredFiles(answer, { from: 9, to: 12, typed: 'no' })).toEqual([])
})

test('the @ menu writes over the @ it was opened for, and a chosen file is always one', () => {
    const text = 'see @~/no and the rest'
    const mention = fileMentionAt(text, 'see @~/no'.length)!
    expect(mention).toEqual({ from: 4, to: 9, typed: '~/no' })
    expect(withFileMention(text, mention.from, mention.to, '~/note.md').text).toBe('see @~/note.md  and the rest')
    expect(fileMentionAt(text, text.length)).toBeNull()
    expect(fileMentionAt('me@~/no', 7)).toBeNull()
    for (const before of ['word', 'word ', 'line\n', '']) {
        const next = withFileMention(`${before}tail`, before.length, before.length, '~/two words.md')
        expect(textHookParts(next.text).filter((part) => 'file' in part), JSON.stringify(before)).toEqual([{ file: '~/two words.md' }])
        expect(next.text.slice(next.caret)).toBe('tail')
    }
})

test('with no hook, the app leaves the settings file byte for byte, an empty SessionStart of the person included', () => {
    const app = make()
    for (const raw of ['{"hooks":{"SessionStart":[]}}', '{ "hooks": {} }', '{"hooks":{"Stop":[]},"a":1}']) {
        fs.writeFileSync(app.settingsPath, raw)
        app.hooks.start()
        expect(fs.readFileSync(app.settingsPath, 'utf-8')).toBe(raw)
    }
})

test('what was deleted from outside while the app runs is there again at the next change of the sessions', () => {
    const app = make()
    id(app.hooks.create({ name: 'n', for: { all: true }, text: 'back again' }, PERSON))
    for (const gone of ['text-hooks/sessions', 'text-hooks/words', 'text-hooks', 'hooks']) {
        fs.rmSync(path.join(app.root, gone), { recursive: true })
        app.hooks.sessionsChanged()
        expect(start(app, 'startup', 'lead-1'), gone).toContain('back again')
    }
})

test('words of earlier versions do not pile up: a start keeps only what the hooks say now', () => {
    const app = make()
    const hook = id(app.hooks.create({ name: 'n', for: { all: true }, text: 'v0' }, PERSON))
    for (const text of ['v1', 'v2', 'v3']) app.hooks.update(hook, { text }, PERSON)
    const words = () => fs.readdirSync(path.join(app.root, 'text-hooks/words'))
    expect(words()).toHaveLength(4)
    app.hooks.start()
    expect(words()).toHaveLength(1)
    expect(start(app, 'startup', 'lead-1')).toContain('v3')
})

test('a test run without a home of its own writes nothing', () => {
    const app = make({ heldBecause: 'held' })
    app.hooks.start()
    id(app.hooks.create({ name: 'n', for: { all: true }, text: 'x' }, PERSON))
    app.hooks.sessionsChanged()
    expect(app.hooks.state().problem).toBe('held')
    expect([fs.existsSync(app.root), fs.existsSync(app.settingsPath)]).toEqual([false, false])
})

test('a linked settings file stays a link', () => {
    const app = make()
    const real = path.join(home, 'dotfiles.json')
    fs.writeFileSync(real, '{"a":1}')
    fs.symlinkSync(real, app.settingsPath)
    id(app.hooks.create({ name: 'n', for: { all: true }, text: 'x' }, PERSON))
    expect(fs.lstatSync(app.settingsPath).isSymbolicLink()).toBe(true)
    expect(Object.keys(JSON.parse(fs.readFileSync(real, 'utf-8')))).toEqual(['a', 'hooks'])
})

test('what is left behind by a deleted app says nothing and fails nothing', () => {
    const app = make()
    id(app.hooks.create({ name: 'n', for: { all: true }, text: 'x' }, PERSON))
    fs.rmSync(path.join(app.root, 'text-hooks'), { recursive: true })
    expect(start(app, 'startup', 'lead-1')).toBe('')
    fs.rmSync(app.root, { recursive: true })
    expect(start(app, 'startup', 'lead-1')).toBe('')
    const gone = spawnSync('/bin/sh', ['-c', textHookCommand('/nowhere/x.sh', 'start')], { encoding: 'utf-8' })
    expect([gone.status, gone.stdout, gone.stderr]).toEqual([0, '', ''])
})

test('undo: a change, a new hook and a removed one, also after a restart', () => {
    let now = Date.UTC(2026, 11, 26)
    const app = make({ now: () => now })
    const hook = id(app.hooks.create({ name: 'n', for: { all: true }, text: 'one' }, PERSON))
    app.hooks.update(hook, { text: 'two' }, { via: 'api', by: 'content lead' })
    expect(app.hooks.state().hooks[0]).toMatchObject({ text: 'two', canUndo: true, change: { what: 'changed', via: 'api', by: 'content lead' } })
    const again = make({ saved: app.kept.get('textHooks'), now: () => now })
    again.hooks.undo(hook, PERSON)
    expect(again.hooks.state().hooks[0]).toMatchObject({ text: 'one', change: { what: 'undone', via: 'app' } })

    again.hooks.remove(hook, { via: 'api', by: 'x' })
    again.hooks.start()
    expect(start(again, 'startup', 'lead-1')).toBe('')
    again.hooks.undo(hook, PERSON)
    expect(start(again, 'startup', 'lead-1')).toContain('one')

    const added = id(again.hooks.create({ name: 'new', for: { all: true }, text: 'z' }, { via: 'api', by: 'x' }))
    again.hooks.undo(added, PERSON)
    expect(again.hooks.state().hooks.find((one) => one.id === added)?.change.what).toBe('removed')
    now += 8 * 24 * 60 * 60 * 1000
    expect(make({ saved: again.kept.get('textHooks'), now: () => now }).hooks.state().hooks.map((one) => one.id), 'a week later it is gone').toEqual([hook])
})

test('damaged saved hooks are left out, whole ones stay', () => {
    const app = make()
    const hook = id(app.hooks.create({ name: 'n', for: { all: true }, text: 'x' }, PERSON))
    const saved = app.kept.get('textHooks') as unknown[]
    expect(make({ saved: [null, 3, { id: '../x', name: 'a', text: 'b', when: ['start'], target: { all: true } }, { id: 'a' }, ...saved] }).hooks.state().hooks.map((one) => one.id)).toEqual([hook])
    expect(make({ saved: 'odd' }).hooks.state()).toEqual({ hooks: [] })
})

test('files in the text: only a path after a space or at the start is one', () => {
    const files = (text: string) => textHookParts(text).flatMap((part) => ('file' in part ? [part.file] : []))
    expect(files('see @~/a.md and @/b/c.md\n@"~/two words.md" end')).toEqual(['~/a.md', '/b/c.md', '~/two words.md'])
    expect(files('mail me@~/x.y, ask @june, @here')).toEqual([])
    expect(checkTextHook({ name: 'n', for: { all: true }, text: 'a' })).toMatchObject({ ok: true, value: { when: ['start', 'compact'], enabled: true } })
})

test('the @ menu: home by default, folders with a slash, no secrets', async () => {
    for (const folder of ['notes', '.ssh', '.config']) fs.mkdirSync(path.join(home, folder))
    fs.writeFileSync(path.join(home, 'notes/rules.md'), '')
    fs.writeFileSync(path.join(home, 'note.md'), '')
    const { hooks } = make()
    expect(await hooks.suggestFiles('no')).toEqual(['~/note.md', '~/notes/'])
    expect(await hooks.suggestFiles('~/notes/R')).toEqual(['~/notes/rules.md'])
    expect(await hooks.suggestFiles('~/.')).not.toContain('~/.ssh/')
    expect(await hooks.suggestFiles('~/nowhere/x')).toEqual([])
    expect(hooks.shorten(path.join(home, 'note.md'))).toBe('~/note.md')
})

test('any agent over REST and MCP: add, change and remove a hook of the person, and who did it stays', async () => {
    const app = make()
    const theirs = id(app.hooks.create({ name: 'Mine', for: { all: true }, text: 'mine' }, PERSON))
    const values = new Map<string, unknown>([['workspaces', [{ id: 'w', name: 'w', path: home, sessions: [{ id: 'lead-1', name: 'cli lead' }] }]]])
    const store = { get: (key: string) => values.get(key), set: (key: string, value: unknown) => void values.set(key, value) }
    const service = new ControlApiService({ store, textHooks: app.hooks, broadcast: () => undefined, terminals: { events: new EventEmitter() } } as never)
    const server = new ControlApiServer({ service, store, appVersion: 't1567', homeDir: app.root } as never)
    const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
    expect(state.running, state.error).toBe(true)
    try {
        const { url, token } = JSON.parse(fs.readFileSync(path.join(app.root, 'control-api.json'), 'utf-8')) as { url: string; token: string }
        const call = async (method: string, route: string, body?: unknown, headers: Record<string, string> = { Authorization: `Bearer ${token}`, 'X-Caller-Session': 'lead-1' }) => {
            const response = await fetch(url + route, { method, headers: { 'Content-Type': 'application/json', 'X-Client-Name': 't1567', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
            return { status: response.status, json: (await response.json()) as Record<string, any> }
        }
        expect((await call('GET', '/v1/hooks', undefined, {})).status).toBe(401)
        expect((await call('POST', '/v1/hooks', { name: 'x', for: { all: true }, text: 'y' }, {})).status).toBe(401)
        const made = await call('POST', '/v1/hooks', { name: 'Agent', when: ['compact'], for: { roles: ['lead'] }, text: 'from an agent' })
        expect(made.status).toBe(201)
        expect(made.json.hook.change).toMatchObject({ what: 'added', via: 'api', by: 'cli lead' })
        expect(start(app, 'compact', 'lead-1')).toContain('from an agent')
        expect((await call('PATCH', `/v1/hooks/${theirs}`, { text: 'changed' })).json.hook).toMatchObject({ text: 'changed', change: { by: 'cli lead' } })
        expect((await call('POST', `/v1/hooks/${theirs}/undo`)).json.hook.text).toBe('mine')
        expect((await call('PATCH', `/v1/hooks/${theirs}`, { text: '@~/nope' })).json.error).toMatchObject({ code: 'bad_request', message: '~/nope is not there.' })
        expect((await call('DELETE', '/v1/hooks/none')).status).toBe(404)
        expect((await call('DELETE', `/v1/hooks/${theirs}`)).status).toBe(200)
        expect((await call('GET', '/v1/hooks')).json).toMatchObject({ hooks: [{ name: 'Agent' }], removed: [{ id: theirs }] })

        const mcp = async (name: string, args: Record<string, unknown>) => (await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).json.result
        expect(JSON.parse((await mcp('undo_hook', { hook_id: theirs })).content[0].text).hook.name).toBe('Mine')
        expect(JSON.parse((await mcp('add_hook', { name: 'M', text: 'over mcp', bots: ['cli'] })).content[0].text).hook.target).toEqual({ bots: ['cli'] })
        expect((await mcp('add_hook', { name: 'M', text: 'x' })).isError).toBe(true)
    } finally {
        await server.stop()
    }
})

test('Chat reads what the hook added as its own row, not as the person\'s words, and no other hook\'s output', () => {
    let records = 0
    const record = (command: string, content: string, event = 'SessionStart') => ({ type: 'attachment', uuid: `u${++records}`, parentUuid: null, timestamp: '2026-12-26T00:00:00.000Z', attachment: { type: 'hook_success', hookName: `${event}:compact`, hookEvent: event, content, command } })
    const ours = textHookCommand('/h/.climanager/hooks/climanager-text-hooks.sh', 'compact')
    const mention = 'echo /h/.climanager/hooks/climanager-text-hooks.sh'
    const turns = parseClaudeTranscript([record(mention, 'not ours'), record(ours, '[CLI Manager hook «Before asking»]\nrules'), record('/other.sh', 'other'), record(ours, ''), record(ours, 'x', 'Stop')].map((line) => JSON.stringify(line)).join('\n'))
    expect(turns).toEqual([{ role: 'user', ts: '2026-12-26T00:00:00.000Z', parts: [{ kind: 'hook', text: '[CLI Manager hook «Before asking»]\nrules' }] }])
})
