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
const remember = (notes: Record<string, unknown>): void => fs.writeFileSync(path.join(home, '.climanager', 'hook-state.json'), JSON.stringify(notes, null, 2))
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
    remember({ claudeStatusLineOriginal: FULL.command })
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
    remember({ ...notes, claudeStatusLineOriginal: '/usr/local/bin/other-hud' })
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

/**
 * One start of 1.62.0 with the hooks on, as far as Codex's file goes: the first line that begins with `notify =` becomes
 * ours, in a text or not, and its words are remembered when they are JSON; without one our line goes to the top.
 */
function start1620(installer: HookInstaller): void {
    const notes = path.join(home, '.climanager')
    const backup = path.join(notes, 'backups', 'codex-config.toml.original')
    fs.mkdirSync(path.dirname(backup), { recursive: true })
    if (!fs.existsSync(backup)) fs.copyFileSync(codexFile(), backup)
    const lines = fs.readFileSync(codexFile(), 'utf8').split('\n')
    const table = lines.findIndex((line) => /^\s*\[/.test(line))
    const at = lines.slice(0, table === -1 ? undefined : table).findIndex((line) => /^\s*notify\s*=/.test(line))
    if (at === -1) lines.splice(lines.findIndex((line) => !/^\s*(#|$)/.test(line)), 0, OURS(installer))
    else {
        let words: string[] = []
        try { words = JSON.parse(lines[at].slice(lines[at].indexOf('=') + 1)) } catch { /* not remembered */ }
        if (words.length > 0 && !words.includes(installer.codexNotifyScriptPath)) remember({ codexNotifyOriginal: words })
        lines[at] = OURS(installer)
    }
    fs.writeFileSync(codexFile(), lines.join('\n'))
}
const edit = (change: (file: string) => string): void => fs.writeFileSync(codexFile(), change(fs.readFileSync(codexFile(), 'utf8')))

const IN_A_TEXT = 'notify = ["afplay", "/x/Glass.aiff"]'
const textWith = (line: string): string => `developer_instructions = """\nTo be told of a turn, put this in config.toml:\n${line}\n"""\n`
const TEXT = textWith(IN_A_TEXT)
/** 1.62.0 writes over these words without remembering them. */
const UNREAD_TEXT = textWith("notify = ['afplay', '/x/Glass.aiff']")

for (const [which, before] of [
    ['no notifier', `${TEXT}model = "m"\n\n[tui]\ntheme = "dark"\n`],
    ['a notifier below', `${TEXT}${PERSONS}\n\n[tui]\ntheme = "dark"\n`]
] as const) for (const starts of [0, 1, 2]) test(`T1440 words that 1.62.0 took out of a text go back into it, with ${which}, ${starts ? `after ${starts} start(s) of this version` : 'when it is turned off at once'}`, () => {
    const installer = new HookInstaller()
    fs.writeFileSync(codexFile(), before)
    start1620(installer)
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

/** What our script on `notify` still runs when a turn ends: the lines the person's program wrote. */
function endTurn(installer: HookInstaller): string {
    const heard = path.join(home, 'heard')
    fs.rmSync(heard, { force: true })
    execFileSync('/bin/sh', [installer.codexNotifyScriptPath, '{"type":"agent-turn-complete"}'], { env: { ...process.env, CLIMANAGER_SPOOL: installer.spoolDir } })
    return fs.existsSync(heard) ? fs.readFileSync(heard, 'utf8') : ''
}
const writesTurn = (name: string): string[] => ['/bin/sh', '-c', `echo ${name} >> ${path.join(home, 'heard')}`]
const lineOf = (words: string[]): string => `notify = [${words.map((word) => JSON.stringify(word)).join(', ')}]`

/** Our line is on `notify` and in a text, and whose words are remembered cannot be known: nothing is written, nothing forgotten. */
function expectToldAndLeft(installer: HookInstaller): void {
    const file = fs.readFileSync(codexFile(), 'utf8')
    const notes = remembered()
    const { error } = installer.uninstall().codexNotify
    // Settings shows both places the command may be in, and not the command
    expect(error).toContain('~/.climanager/hook-state.json')
    expect(error).toContain('~/.climanager/backups/codex-config.toml.original')
    expect(error).not.toMatch(/some-tool|afplay|echo/)
    expect(error).toMatch(/Write it on one line, as the notify that is not in the text, then turn this on and off once\.$/)
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(file)
    expect(remembered()).toEqual(notes)
}

/** The copy from before the hooks were first turned on, made long ago. */
function olderCopy(file: string): void {
    const backups = path.join(home, '.climanager', 'backups')
    fs.mkdirSync(backups, { recursive: true })
    fs.writeFileSync(path.join(backups, 'codex-config.toml.original'), file)
}

/** Ways to our line in both places. `now` is the notifier the person has last; `remembers` what the notes hold in the end. */
const BOTH: Array<[string, (installer: HookInstaller, now: string[]) => void, 'theirs' | 'words of the text']> = [
    ['a notifier written above the text while 1.62.0 was on', (installer, now) => {
        fs.writeFileSync(codexFile(), TEXT)
        start1620(installer)
        edit((file) => `${lineOf(now)}\n${file}`)
        start1620(installer)
    }, 'theirs'],
    ['a notifier written above a text that 1.62.0 could not read', (installer, now) => {
        fs.writeFileSync(codexFile(), UNREAD_TEXT)
        start1620(installer)
        edit((file) => `${lineOf(now)}\n${file}`)
        installer.install(ALL)
    }, 'theirs'],
    ['a notifier below such a text, changed while 1.62.0 was on', (installer, now) => {
        fs.writeFileSync(codexFile(), `${UNREAD_TEXT}${PERSONS}\n`)
        start1620(installer)
        edit((file) => file.replace(PERSONS, lineOf(now)))
        installer.install(ALL)
    }, 'theirs'],
    ['a notifier changed after going back to 1.62.0 and here again', (installer, now) => {
        fs.writeFileSync(codexFile(), `${UNREAD_TEXT}${PERSONS}\n`)
        installer.install(ALL)
        edit((file) => file.replace(OURS(installer), lineOf(now)))
        installer.install(ALL)
        start1620(installer)
    }, 'theirs'],
    ['a notifier changed while the hooks were off, and a text that 1.62.0 could not read above it later', (installer, now) => {
        fs.writeFileSync(codexFile(), `${PERSONS}\n`)
        installer.install(ALL)
        installer.uninstall()
        fs.writeFileSync(codexFile(), `${lineOf(now)}\n`)
        installer.install(ALL)
        edit((file) => `${UNREAD_TEXT}${file}`)
        start1620(installer)
    }, 'theirs'],
    ['a notifier below such a text, with a copy from before it', (installer, now) => {
        olderCopy('model = "m"\n')
        fs.writeFileSync(codexFile(), `${UNREAD_TEXT}${lineOf(now)}\n`)
        start1620(installer)
        installer.install(ALL)
    }, 'theirs'],
    ['a first notifier written below such a text while 1.62.0 was on', (installer, now) => {
        fs.writeFileSync(codexFile(), UNREAD_TEXT)
        start1620(installer)
        edit((file) => `${file}${lineOf(now)}\n`)
        installer.install(ALL)
    }, 'theirs'],
    ['a text that quotes our line, with a copy that has another notifier', (installer, now) => {
        olderCopy(`${PERSONS}\n`)
        fs.writeFileSync(codexFile(), `${textWith(OURS(installer))}${lineOf(now)}\n`)
        installer.install(ALL)
    }, 'theirs'],
    ['a text written above the notifier, whose words 1.62.0 remembers instead', (installer, now) => {
        fs.writeFileSync(codexFile(), `${lineOf(now)}\n`)
        start1620(installer)
        edit((file) => `${TEXT}${file}`)
        start1620(installer)
    }, 'words of the text']
]
for (const [what, arrive, remembers] of BOTH) test(`T1440 ${what}: turning off says that it cannot tell, and loses nothing`, () => {
    const installer = new HookInstaller()
    const now = writesTurn('now')
    arrive(installer, now)
    const both = fs.readFileSync(codexFile(), 'utf8')
    expect(both.split(OURS(installer))).toHaveLength(3)
    expect(remembered().codexNotifyOriginal).toEqual(remembers === 'theirs' ? now : ['afplay', '/x/Glass.aiff'])

    // turned off, started, turned off again and on, any number of times
    expectToldAndLeft(installer)
    installer.install(ALL)
    installer.install(ALL)
    expectToldAndLeft(installer)
    if (remembers === 'theirs') expect(endTurn(installer)).toBe('now\n')

    // Codex alone is turned off: it is told. Another one is turned off: Codex is on, and nothing is said of it
    expect(installer.change({ ...ALL, codexNotify: false }).codexNotify.error).toContain('hook-state.json')
    expect(installer.change({ ...ALL, claudeHooks: false }).codexNotify).toEqual({ installed: true, wrapped: expect.anything() })
    expect(installer.change(ALL).codexNotify.error).toBeUndefined()
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(both)
    expectToldAndLeft(installer)
    if (remembers === 'theirs') expect(endTurn(installer)).toBe('now\n')

    // the person does what the words say
    edit((file) => file.split('\n').map((line, i, all) => (line === OURS(installer) && !all[i - 1]?.startsWith('To be told') ? lineOf(now) : line)).join('\n'))
    expect(installer.change(ALL).codexNotify.error).toBeUndefined()
    expect(installer.uninstall().codexNotify.error).toBeUndefined()
    expect(notifies().filter((line) => line === lineOf(now)).length).toBeGreaterThan(0)
    expect(fs.readFileSync(codexFile(), 'utf8')).not.toContain('codex-notify.sh')
    expect(fs.readFileSync(codexFile(), 'utf8').replace(/"""[^]*?"""/g, '')).toContain(lineOf(now))
})

for (const starts of [1, 2]) test(`T1440 the person writes the words of the text back over our line: they do not become a notifier, after ${starts} start(s)`, () => {
    const before = `${TEXT}model = "m"\n`
    const installer = new HookInstaller()
    fs.writeFileSync(codexFile(), before)
    start1620(installer)
    fs.writeFileSync(codexFile(), before)
    for (let i = 0; i < starts; i++) installer.install(ALL)
    expect.soft(fs.readFileSync(installer.codexNotifyScriptPath, 'utf8')).not.toContain('afplay')
    installer.uninstall()
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(before)
    expect(remembered()).toEqual({})
})

for (const [how, touch] of [
    ['indented', (file: string, line: string) => file.replace(line, `    ${line}`)],
    ['followed by blanks', (file: string, line: string) => file.replace(line, `${line}  `)],
    ['followed by a comment', (file: string, line: string) => file.replace(line, `${line} # a sound`)],
    ['in a file saved with CRLF', (file: string) => file.replace(/\n/g, '\r\n')]
] as const) for (const starts of [0, 1]) test(`T1440 our line in the text, ${how} by the person, gives the words back and no notifier, after ${starts} start(s)`, () => {
    const before = `${TEXT}model = "m"\n`
    const installer = new HookInstaller()
    fs.writeFileSync(codexFile(), before)
    start1620(installer)
    edit((file) => touch(file, OURS(installer)))
    for (let i = 0; i < starts; i++) installer.install(ALL)
    installer.uninstall()
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(touch(before, IN_A_TEXT))
})

for (const starts of [0, 1, 2]) test(`T1440 a text with the same line twice, of which 1.62.0 took the first, is as it was after ${starts} start(s) and turning off`, () => {
    const before = `developer_instructions = """\nFirst:\n${IN_A_TEXT}\nAnd again:\n${IN_A_TEXT}\n"""\nmodel = "m"\n`
    const installer = new HookInstaller()
    fs.writeFileSync(codexFile(), before)
    start1620(installer)
    for (let i = 0; i < starts; i++) installer.install(ALL)
    installer.uninstall()
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(before)
    expect(remembered()).toEqual({})
})

test('T1440 when the person takes our line out of the text, there is one place left and the notifier goes back to it', () => {
    const installer = new HookInstaller()
    BOTH[0][1](installer, ['/opt/some-tool/notifier', 'turn-ended'])
    expectToldAndLeft(installer)
    edit(() => `${OURS(installer)}\n${TEXT}`)
    expect(installer.uninstall().codexNotify.error).toBeUndefined()
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(`${PERSONS}\n${TEXT}`)
    expect(remembered()).toEqual({})
})

for (const starts of [0, 1]) test(`T1440 a text that quotes our line, and our line on notify written over: the new notifier stays, the quote gets the old words, after ${starts} start(s)`, () => {
    const mine = 'notify = ["my-new-notifier"]'
    const installer = new HookInstaller()
    fs.writeFileSync(codexFile(), `${textWith(OURS(installer))}${PERSONS}\n`)
    installer.install(ALL)
    edit((file) => file.replace(`"""\n${OURS(installer)}`, `"""\n${mine}`))
    for (let i = 0; i < starts; i++) installer.install(ALL)
    expect(installer.uninstall().codexNotify.error).toBeUndefined()
    // a quote and a line that 1.62.0 wrote there read the same. The words in a text run nothing
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(`${textWith(PERSONS)}${mine}\n`)
})

test('T1440 our line written into a text by the hand of the person: it is told as well', () => {
    const installer = new HookInstaller()
    fs.writeFileSync(codexFile(), `${textWith(OURS(installer))}${PERSONS}\n`)
    installer.install(ALL)
    expectToldAndLeft(installer)
    expect(remembered().codexNotifyOriginal).toEqual(['/opt/some-tool/notifier', 'turn-ended'])
})

for (const [how, gone] of [
    ['deleted', (file: string, ours: string) => file.replace(`${ours}\n`, '')],
    ['commented out', (file: string, ours: string) => file.replace(ours, `# ${ours}`)]
] as const) for (const text of ['', TEXT]) test(`T1440 our line ${how} by the person comes back at the next start, and turning off gives back the notifier from before${text && ', below a text'}`, () => {
    const installer = new HookInstaller()
    fs.writeFileSync(codexFile(), `${text}${PERSONS}\nmodel = "m"\n`)
    installer.install(ALL)
    edit((file) => gone(file, OURS(installer)))
    installer.install(ALL)
    expect.soft(notifies()).toContain(OURS(installer))
    expect(installer.uninstall().codexNotify.error).toBeUndefined()
    expect(notifies()).toEqual(text ? [PERSONS, IN_A_TEXT] : [PERSONS])
    expect(remembered()).toEqual({})
})

test('T1440 a file that 1.62.0 left with two notifiers is mended when the app starts, and is as it was after turning off', () => {
    const before = `developer_instructions = """\n[Style]\nShort answers.\n"""\n${PERSONS}\n`
    const installer = new HookInstaller()
    fs.writeFileSync(codexFile(), before)
    start1620(installer)
    expect.soft(installer.install(ALL).codexNotify.installed).toBe(true)
    expect.soft(notifies()).toEqual([OURS(installer)])
    expect.soft(fs.readFileSync(installer.codexNotifyScriptPath, 'utf8')).toContain('/opt/some-tool/notifier')
    installer.uninstall()
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(before)
})

for (const starts of [1, 2, 3]) test(`T1440 the upper of two notifiers that 1.62.0 left, written over by the person, is there after ${starts} start(s) and turning off`, () => {
    const mine = 'notify = ["my-new-notifier"]'
    const before = `developer_instructions = """\n[Style]\nShort answers.\n"""\n${PERSONS}\n`
    const installer = new HookInstaller()
    fs.writeFileSync(codexFile(), before)
    start1620(installer)
    edit((file) => file.replace(OURS(installer), mine))
    for (let i = 0; i < starts; i++) installer.install(ALL)
    expect.soft(notifies()).toEqual([OURS(installer), PERSONS])
    expect.soft(remembered().codexNotifyOriginal).toEqual(['my-new-notifier'])
    installer.uninstall()
    // which of the two is meant is the person's to say: both are left, as 1.62.0 leaves them
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(`${mine}\n${before}`)
})

for (const starts of [0, 1]) test(`T1440 the person's own notifier with its key in quotes, below the line that 1.62.0 added, is left too, after ${starts} start(s)`, () => {
    const quoted = '"notify" = ["my-new-notifier"]'
    const installer = new HookInstaller()
    fs.writeFileSync(codexFile(), `model = "m"\n${PERSONS}\n`)
    installer.install(ALL)
    edit((file) => file.replace(OURS(installer), quoted))
    start1620(installer)
    for (let i = 0; i < starts; i++) installer.install(ALL)
    installer.uninstall()
    // the remembered one comes back above it: 1.62.0 leaves the same two
    expect(fs.readFileSync(codexFile(), 'utf8')).toBe(`${PERSONS}\nmodel = "m"\n${quoted}\n`)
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
