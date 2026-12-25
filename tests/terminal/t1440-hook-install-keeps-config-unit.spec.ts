import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { HookInstaller } from '../../src/main/HookInstaller'

/**
 * T1440 — turning the official hooks on keeps what the person had, and turning them off gives it back (decision 0002).
 * $HOME is a temporary folder: no real settings file is read or written.
 */

const ALL = { enabled: true, claudeHooks: true, claudeStatusLine: true, codexNotify: true }
const PAYLOAD = JSON.stringify({ model: { display_name: 'Opus' }, cwd: '/w' })

let home: string
let kept: { HOME?: string; CLIMANAGER_HOME?: string }
const claudeFile = (): string => path.join(home, '.claude', 'settings.json')
const codexFile = (): string => path.join(home, '.codex', 'config.toml')
const readClaude = (): Record<string, any> => JSON.parse(fs.readFileSync(claudeFile(), 'utf8'))
const remembered = (): Record<string, unknown> => JSON.parse(fs.readFileSync(path.join(home, '.climanager', 'hook-state.json'), 'utf8'))

test.beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 't1440-'))
    fs.mkdirSync(path.join(home, '.claude'))
    fs.mkdirSync(path.join(home, '.codex'))
    fs.writeFileSync(claudeFile(), '{}')
    fs.writeFileSync(codexFile(), 'model = "m"\n')
    kept = { HOME: process.env.HOME, CLIMANAGER_HOME: process.env.CLIMANAGER_HOME }
    process.env.HOME = home
    process.env.CLIMANAGER_HOME = path.join(home, '.climanager')
    // the installer finds the settings files through os.homedir(): go no further with the real one
    if (os.homedir() !== home || !home.startsWith(os.tmpdir())) throw new Error('T1440 needs a temporary home folder')
})
test.afterEach(() => {
    for (const [name, value] of Object.entries(kept)) if (value === undefined) delete process.env[name]
    else process.env[name] = value
    fs.rmSync(home, { recursive: true, force: true })
})

test('T1440 the status line keeps its other options while wrapped, and has them back afterwards', () => {
    const statusLine = { type: 'command', command: '/usr/local/bin/my-hud', padding: 2 }
    fs.writeFileSync(claudeFile(), JSON.stringify({ statusLine }))
    const installer = new HookInstaller()
    installer.install(ALL)
    expect.soft(readClaude().statusLine).toMatchObject({ padding: 2 })
    installer.uninstall()
    expect(readClaude().statusLine).toEqual(statusLine)
})

const FULL = { type: 'command', command: '/usr/local/bin/my-hud', padding: 2, refreshInterval: 5, hideVimModeIndicator: true, somethingNewer: { a: [1] } }

test('T1440 a status line has every option back after turning off, those the app does not know too', () => {
    fs.writeFileSync(claudeFile(), JSON.stringify({ model: 'opus', statusLine: FULL }))
    const installer = new HookInstaller()
    installer.install(ALL)
    installer.install(ALL)
    // every refresh would write a file that nobody reads while the app is closed
    expect.soft(readClaude().statusLine).not.toHaveProperty('refreshInterval')
    installer.change({ ...ALL, codexNotify: false })
    installer.uninstall()
    expect(readClaude()).toEqual({ model: 'opus', statusLine: FULL })
    expect(remembered()).toEqual({})
})

test('T1440 an option written while the hooks are on is kept as well', () => {
    fs.writeFileSync(claudeFile(), JSON.stringify({ statusLine: FULL }))
    const installer = new HookInstaller()
    installer.install(ALL)
    const settings = readClaude()
    fs.writeFileSync(claudeFile(), JSON.stringify({ statusLine: { ...settings.statusLine, padding: 0, refreshInterval: 9 } }))
    installer.uninstall()
    expect(readClaude().statusLine).toEqual({ ...FULL, padding: 0, refreshInterval: 9 })
})

test('T1440 the options are still remembered after turning off failed', () => {
    fs.writeFileSync(claudeFile(), JSON.stringify({ statusLine: FULL }))
    const installer = new HookInstaller()
    installer.install(ALL)
    const readable = fs.readFileSync(claudeFile(), 'utf8')
    fs.writeFileSync(claudeFile(), `${readable},`)
    installer.uninstall()
    fs.writeFileSync(claudeFile(), readable)
    installer.uninstall()
    expect(readClaude().statusLine).toEqual(FULL)
})

test('T1440 what 1.62.0 remembered is only the command, and it is put back', () => {
    const installer = new HookInstaller()
    installer.install(ALL)
    fs.writeFileSync(path.join(home, '.climanager', 'hook-state.json'), JSON.stringify({ claudeStatusLineOriginal: FULL.command }))
    installer.install(ALL)
    installer.uninstall()
    expect(readClaude().statusLine).toEqual({ type: 'command', command: FULL.command })
})

test('T1440 1.62.0 finds the command where it looks for it, and its newer note is the one that counts', () => {
    fs.writeFileSync(claudeFile(), JSON.stringify({ statusLine: FULL }))
    const installer = new HookInstaller()
    installer.install(ALL)
    const notes = remembered()
    expect(notes.claudeStatusLineOriginal).toBe(FULL.command)
    // 1.62.0 was run again: it takes the options off our line, and one that the person changed meanwhile it notes in its own way
    const ours = readClaude().statusLine.command
    fs.writeFileSync(claudeFile(), JSON.stringify({ statusLine: { type: 'command', command: ours } }))
    installer.uninstall()
    expect.soft(readClaude().statusLine).toEqual(FULL)

    fs.writeFileSync(claudeFile(), JSON.stringify({ statusLine: { type: 'command', command: ours } }))
    fs.writeFileSync(path.join(home, '.climanager', 'hook-state.json'), JSON.stringify({ ...notes, claudeStatusLineOriginal: '/usr/local/bin/other-hud' }))
    installer.uninstall()
    expect(readClaude().statusLine).toEqual({ type: 'command', command: '/usr/local/bin/other-hud' })
})

const NAME = `sed -n 's/.*"display_name":"\\([^"]*\\)".*/\\1/p'`
for (const [what, command] of [
    ['a program', NAME],
    ['a line that reads its input first', `data=$(cat); printf '%s' "$data" | ${NAME}`],
    ['a line that changes folder first', `cd / && ${NAME}`],
    ['a pattern that ends in a dollar sign', `grep -o '"/w"}$'`]
] as const) test(`T1440 a status line written as ${what} prints the same when wrapped`, () => {
    const alone = execFileSync('/bin/sh', ['-c', command], { input: PAYLOAD, encoding: 'utf8' })
    expect(alone.trim()).not.toBe('')
    fs.writeFileSync(claudeFile(), JSON.stringify({ statusLine: { type: 'command', command } }))
    const installer = new HookInstaller()
    installer.install(ALL)
    let wrapped = ''
    try {
        wrapped = execFileSync('/bin/sh', [installer.claudeStatusLineScriptPath], {
            input: PAYLOAD, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, CLIMANAGER_SPOOL: installer.spoolDir }
        })
    } catch { /* the script did not run at all */ }
    expect(wrapped.trim()).toBe(alone.trim())
})

for (const [what, notify] of [
    ['single quotes', "notify = ['/opt/some-tool/notifier', 'turn-ended']"],
    ['a comment after it', 'notify = ["/opt/some-tool/notifier", "turn-ended"]  # my notifier'],
    ['a comma at the end', 'notify = ["/opt/some-tool/notifier", "turn-ended",]']
] as const) test(`T1440 a Codex notifier written with ${what} is chained or left alone, and is there afterwards`, () => {
    const before = `model = "m"\n${notify}\n\n[tui]\ntheme = "dark"\n`
    fs.writeFileSync(codexFile(), before)
    const installer = new HookInstaller()
    const state = installer.install(ALL)
    if (state.codexNotify.installed) expect.soft(fs.readFileSync(installer.codexNotifyScriptPath, 'utf8')).toContain('/opt/some-tool/notifier')
    installer.uninstall()
    expect(fs.readFileSync(codexFile(), 'utf8')).toContain('/opt/some-tool/notifier')
})

const PERSONS = 'notify = ["/opt/some-tool/notifier", "turn-ended"]'
const OURS = (installer: HookInstaller): string => `notify = ["/bin/sh", "${installer.codexNotifyScriptPath}"]`

for (const [where, written] of [
    ['above it', (ours: string) => `# ${ours}\n${PERSONS}\n`],
    ['after it', (ours: string) => `${PERSONS}  # was ${ours}\n`]
] as const) test(`T1440 a Codex notifier with our own line left as a comment ${where} still runs, and is there afterwards`, () => {
    const installer = new HookInstaller()
    fs.writeFileSync(codexFile(), written(OURS(installer)))
    installer.uninstall()
    const state = installer.install(ALL)
    if (state.codexNotify.installed) expect.soft(fs.readFileSync(installer.codexNotifyScriptPath, 'utf8')).toContain('/opt/some-tool/notifier')
    else expect.soft(fs.readFileSync(codexFile(), 'utf8')).toMatch(/^notify = \["\/opt\/some-tool\/notifier"/m)
    expect.soft(installer.verify().codexNotify.installed, 'what Settings says when it is opened again').toBe(state.codexNotify.installed)
    installer.uninstall()
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(written(OURS(installer)))
})

for (const [what, edit] of [
    ['got a comment after it', (ours: string) => `${ours}  # CLI Manager`],
    ['was commented out', (ours: string) => `# ${ours}`]
] as const) test(`T1440 control: when our own Codex line ${what} by hand, turning off still puts the person's notifier back`, () => {
    fs.writeFileSync(codexFile(), `${PERSONS}\nmodel = "m"\n`)
    const installer = new HookInstaller()
    installer.install(ALL)
    const ours = OURS(installer)
    const connected = fs.readFileSync(codexFile(), 'utf8')
    expect(connected).toContain(ours)
    fs.writeFileSync(codexFile(), connected.replace(ours, edit(ours)))
    installer.uninstall()
    const lines = fs.readFileSync(codexFile(), 'utf8').split('\n')
    expect(lines.filter((line) => /^\s*notify\s*=/.test(line))).toEqual([PERSONS])
})

test('T1440 a notifier below a long text with a bracketed line is found, not written a second time', () => {
    fs.writeFileSync(codexFile(), 'developer_instructions = """\n[Style]\nShort answers.\n"""\nnotify = ["/opt/some-tool/notifier"]\n')
    new HookInstaller().install(ALL)
    expect(fs.readFileSync(codexFile(), 'utf8').match(/^\s*notify\s*=/gm)).toHaveLength(1)
})

test('T1440 a notifier between two one-line strings that hold three quotes is replaced, not doubled', () => {
    fs.writeFileSync(codexFile(), `a = '"""'\nnotify = ["/opt/some-tool/notifier"]\nb = '"""'\n`)
    new HookInstaller().install(ALL)
    expect(fs.readFileSync(codexFile(), 'utf8').match(/^\s*notify\s*=/gm)).toHaveLength(1)
})

const LISTS = 'grid = [\n  [1, 2], # ]\n  ["]"],\n]\n'
const notifies = (): string[] => fs.readFileSync(codexFile(), 'utf8').split('\n').filter((line) => /^\s*["']?notify["']?\s*=/.test(line))

for (const [what, before] of [
    ['below a list of lists over several lines', `${LISTS}${PERSONS}\n[tui]\ntheme = "dark"\n`],
    ['with its key in quotes', `model = "m"\n${PERSONS.replace('notify', '"notify"')}\n`]
] as const) test(`T1440 a notifier ${what} is found, not written a second time`, () => {
    fs.writeFileSync(codexFile(), before)
    const installer = new HookInstaller()
    installer.install(ALL)
    installer.install(ALL)
    expect.soft(notifies()).toEqual([OURS(installer)])
    expect.soft(installer.verify().codexNotify.installed).toBe(true)
    installer.uninstall()
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(before.replace('"notify"', 'notify'))
})

for (const [what, before, after] of [
    ["ours and the person's", (ours: string) => `${ours}\n${LISTS}${PERSONS}\n`, `${LISTS}${PERSONS}\n`],
    ['two of ours', (ours: string) => `${ours}\n${LISTS}${ours}\n`, LISTS]
] as const) test(`T1440 turning off mends a file that was left with ${what}`, () => {
    const installer = new HookInstaller()
    fs.writeFileSync(codexFile(), before(OURS(installer)))
    installer.uninstall()
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(after)
})

for (const [what, broken] of [
    ['is never closed', 'grid = [\n  1,\n'],
    ['is closed twice', 'grid = [\n  1 ]\n]\n']
] as const) test(`T1440 control: a notifier above and one below a list that ${what} are read as before`, () => {
    const installer = new HookInstaller()
    for (const before of [`${PERSONS}\n${broken}[tui]\n`, `${broken}${PERSONS}\n[tui]\n${OURS(installer)}\n`]) {
        fs.writeFileSync(codexFile(), before)
        installer.install(ALL)
        expect.soft(notifies().filter((line) => line === PERSONS)).toEqual([])
        installer.uninstall()
        expect(fs.readFileSync(codexFile(), 'utf8')).toBe(before)
    }
})

/** The file and the notes 1.62.0 left when it was turned on: it took the first line that begins with `notify =`, in a text or not. */
function leftBy1620(installer: HookInstaller, before: string, taken: string | null): void {
    const notes = path.join(home, '.climanager')
    fs.mkdirSync(path.join(notes, 'backups'), { recursive: true })
    fs.writeFileSync(path.join(notes, 'backups', 'codex-config.toml.original'), before)
    fs.writeFileSync(path.join(notes, 'hook-state.json'), JSON.stringify(taken === null ? {} : { codexNotifyOriginal: JSON.parse(taken.slice(taken.indexOf('['))) }, null, 2))
    fs.writeFileSync(codexFile(), taken === null ? `${OURS(installer)}\n${before}` : before.replace(taken, OURS(installer)))
}
const IN_A_TEXT = 'notify = ["afplay", "/x/Glass.aiff"]'
const TEXT = `developer_instructions = """\nTo be told of a turn, put this in config.toml:\n${IN_A_TEXT}\n"""\n`

for (const [which, before] of [
    ['no notifier', `${TEXT}model = "m"\n\n[tui]\ntheme = "dark"\n`],
    ['a notifier below', `${TEXT}${PERSONS}\n\n[tui]\ntheme = "dark"\n`]
] as const) for (const starts of [0, 1, 2]) test(`T1440 words that 1.62.0 took out of a text go back into it, with ${which}, ${starts ? `after ${starts} start(s) of this version` : 'when it is turned off at once'}`, () => {
    const installer = new HookInstaller()
    leftBy1620(installer, before, IN_A_TEXT)
    for (let i = 0; i < starts; i++) {
        expect.soft(installer.install(ALL).codexNotify.installed).toBe(true)
        expect.soft(notifies()).toEqual(which === 'no notifier' ? [OURS(installer), IN_A_TEXT] : [IN_A_TEXT, OURS(installer)])
        const script = fs.readFileSync(installer.codexNotifyScriptPath, 'utf8')
        expect.soft([script.includes('afplay'), script.includes('/opt/some-tool/notifier')]).toEqual([false, which === 'a notifier below'])
    }
    installer.uninstall()
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(before)
    expect(remembered()).toEqual({})
})

test('T1440 a text that has our own line in it, by the hand of the person, keeps it, and the notifier goes back to its place', () => {
    const installer = new HookInstaller()
    const text = TEXT.replace(IN_A_TEXT, OURS(installer))
    leftBy1620(installer, `${text}${PERSONS}\n`, PERSONS)
    installer.install(ALL)
    expect.soft(fs.readFileSync(installer.codexNotifyScriptPath, 'utf8')).toContain('/opt/some-tool/notifier')
    installer.uninstall()
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(`${text}${PERSONS}\n`)
})

test('T1440 words that 1.62.0 took from a text written after it was turned on do not become the notifier', () => {
    const installer = new HookInstaller()
    leftBy1620(installer, `${PERSONS}\n`, PERSONS)
    // the text is put above, and the next start takes its line as well
    fs.writeFileSync(codexFile(), `${TEXT.replace(IN_A_TEXT, OURS(installer))}${OURS(installer)}\n`)
    fs.writeFileSync(path.join(home, '.climanager', 'hook-state.json'), JSON.stringify({ codexNotifyOriginal: ['afplay', '/x/Glass.aiff'] }))
    installer.install(ALL)
    installer.uninstall()
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(TEXT)
})

for (const starts of [0, 1, 2]) test(`T1440 a notifier written above such a text while 1.62.0 was on is there again, turned off after ${starts} start(s) of this version`, () => {
    const installer = new HookInstaller()
    leftBy1620(installer, TEXT, IN_A_TEXT)
    // the notifier is put above the text, and the next start of 1.62.0 takes that line, the first there is now
    fs.writeFileSync(codexFile(), `${OURS(installer)}\n${fs.readFileSync(codexFile(), 'utf8')}`)
    fs.writeFileSync(path.join(home, '.climanager', 'hook-state.json'), JSON.stringify({ codexNotifyOriginal: ['/opt/some-tool/notifier', 'turn-ended'] }))
    for (let i = 0; i < starts; i++) {
        installer.install(ALL)
        expect.soft(fs.readFileSync(installer.codexNotifyScriptPath, 'utf8')).toContain('/opt/some-tool/notifier')
    }
    installer.uninstall()
    // 1.62.0 forgot the words of the text at that start: our line is all that is left there
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(`${PERSONS}\n${TEXT.replace(IN_A_TEXT, OURS(installer))}`)
    expect(remembered()).toEqual({})
})

test('T1440 a file that 1.62.0 left with two notifiers is mended when the app starts, and is as it was after turning off', () => {
    const before = `developer_instructions = """\n[Style]\nShort answers.\n"""\n${PERSONS}\n`
    const installer = new HookInstaller()
    leftBy1620(installer, before, null)
    expect.soft(installer.install(ALL).codexNotify.installed).toBe(true)
    expect.soft(notifies()).toEqual([OURS(installer)])
    expect.soft(fs.readFileSync(installer.codexNotifyScriptPath, 'utf8')).toContain('/opt/some-tool/notifier')
    installer.uninstall()
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(before)
})

test('T1440 turning off while the settings file cannot be read does not forget the status line', () => {
    fs.writeFileSync(claudeFile(), JSON.stringify({ statusLine: { type: 'command', command: '/usr/local/bin/my-hud' } }))
    const installer = new HookInstaller()
    installer.install(ALL)
    const readable = fs.readFileSync(claudeFile(), 'utf8')
    fs.writeFileSync(claudeFile(), `${readable},`)
    expect(installer.uninstall().claudeStatusLine.error).toBeTruthy()
    fs.writeFileSync(claudeFile(), readable)
    installer.uninstall()
    expect(readClaude().statusLine?.command).toBe('/usr/local/bin/my-hud')
})

test('T1440 turning off while our Codex line cannot be taken out does not forget the notifier', () => {
    const before = `${PERSONS}\nmodel = "m"\n`
    fs.writeFileSync(codexFile(), before)
    const installer = new HookInstaller()
    installer.install(ALL)
    const connected = fs.readFileSync(codexFile(), 'utf8')
    // an editor put the list on lines of its own
    fs.writeFileSync(codexFile(), connected.replace(OURS(installer), OURS(installer).replace('[', '[\n  ').replace(', ', ',\n  ').replace(']', '\n]')))
    expect(installer.uninstall().codexNotify.error).toContain('spans multiple lines')
    fs.writeFileSync(codexFile(), connected)
    installer.uninstall()
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(before)
})

test('T1440 one connection turned off: what could not be taken out is told, and the others are on', () => {
    const installer = new HookInstaller()
    installer.install(ALL)
    const connected = fs.readFileSync(codexFile(), 'utf8')
    fs.writeFileSync(codexFile(), connected.replace(OURS(installer), OURS(installer).replace('[', '[\n  ').replace(']', '\n]')))
    const left = installer.change({ ...ALL, codexNotify: false })
    expect(left.codexNotify).toEqual({ installed: false, error: expect.stringContaining('spans multiple lines') })
    expect([left.claudeHooks, left.claudeStatusLine].map((target) => [target.installed, target.error])).toEqual([[true, undefined], [true, undefined]])

    fs.writeFileSync(codexFile(), connected)
    expect(installer.change({ ...ALL, codexNotify: false }).codexNotify).toEqual({ installed: false })
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe('model = "m"\n')
    expect(installer.change(ALL).codexNotify.installed).toBe(true)
})

test('T1440 turning off names only what is still in a file that cannot be changed', () => {
    const installer = new HookInstaller()
    const breakClaudeFile = (): void => fs.writeFileSync(claudeFile(), `${fs.readFileSync(claudeFile(), 'utf8')},`)
    installer.install({ ...ALL, claudeHooks: false, claudeStatusLine: false })
    breakClaudeFile()
    const codexOnly = installer.uninstall()
    expect.soft([codexOnly.claudeHooks.error, codexOnly.claudeStatusLine.error]).toEqual([undefined, undefined])
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe('model = "m"\n')

    fs.writeFileSync(claudeFile(), '{}')
    installer.install({ ...ALL, claudeHooks: false })
    breakClaudeFile()
    const usageOnly = installer.uninstall()
    expect(usageOnly.claudeStatusLine.error).toBeTruthy()
    expect(usageOnly.claudeHooks.error).toBe(undefined)
})
