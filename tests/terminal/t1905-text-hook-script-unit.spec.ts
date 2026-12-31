import { test, expect } from '@playwright/test'
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { noRoomWords } from '../../src/renderer/src/components/Hooks/textHookWords'
import { perlProblem } from '../../src/main/textHookScript'
import { TextHooks } from '../../src/main/TextHooks'
import { textHookHeading, textHookNamesIn, TEXT_HOOK_MAX_CHARACTERS, TEXT_HOOK_SESSION_CHARACTERS } from '../../src/shared/textHooks'

let home: string
test.beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t1905-')))
})
test.afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

function fixture() {
    const saved = new Map<string, unknown>()
    const hooks = new TextHooks({
        store: { get: key => saved.get(key), set: (key, value) => saved.set(key, value) },
        group: { me: () => 'a', group: () => ({ id: 'g', members: ['a', 'b'] }) },
        home, root: path.join(home, '.climanager'), ownFolders: () => [path.join(home, 'app-data')],
        sessions: () => [{ id: 'work-1', name: 'Worker' }],
        install: () => ({}), onChange: () => undefined
    })
    const add = async (name: string, text: string, macs?: 'group') => {
        expect(await hooks.changeWithFiles({ change: 'create', input: { name, text, ...(macs ? { macs } : {}), for: { all: true } } }, { via: 'app' })).toMatchObject({ ok: true })
    }
    const run = (script = hooks.scriptPath, when = 'compact') => {
        const result = spawnSync('/bin/sh', [script, when], {
            cwd: home, timeout: 5000,
            env: { PATH: '/usr/bin:/bin', HOME: home, CLIMANAGER_SESSION_ID: 'work-1' }
        })
        expect([result.status, result.stderr.toString()]).toEqual([0, ''])
        return result.stdout
    }
    const compare = (when = 'compact') => {
        const previous = run(path.join(__dirname, 'fixtures/text-hooks-v1.66.0.sh'), when)
        const current = run(hooks.scriptPath, when)
        expect(current.equals(previous), 'same bytes as v1.66.0').toBe(true)
        return current
    }
    return { hooks, add, compare, compact: () => run().toString() }
}

test('T1905 a shared file crossing 8,000 UTF-16 units skips just that hook even with room in the session', async () => {
    const file = path.join(home, 'rules.md')
    const body = '😀'.repeat((TEXT_HOOK_MAX_CHARACTERS - '~/rules.md:\n'.length) / 2)
    fs.writeFileSync(file, body)
    const { add, compact, hooks } = fixture()
    await add('Rules', '@~/rules.md', 'group')
    await add('Next', 'keep me')
    expect(textHookNamesIn(compact())).toEqual(['Next', 'Rules'])
    fs.appendFileSync(file, 'x')
    const result = compact()
    expect(textHookNamesIn(result)).toEqual(['Next'])
    expect(result).toContain('left out: «Rules»')
    expect((await hooks.stateWithFiles()).hooks[1]).toMatchObject({ tooLong: true, leftOut: 1, added: { week: 1 } })
    expect((await hooks.stateWithFiles()).hooks[0].added.week).toBe(2)
})

test('T1905 9,000 includes headings and line breaks and a skipped hook costs nothing', async () => {
    const { add, compact } = fixture()
    const first = 'a'.repeat(6000)
    const room = TEXT_HOOK_SESSION_CHARACTERS - first.length - textHookHeading('A').length - textHookHeading('C').length - 6
    await add('A', first)
    await add('B', 'b'.repeat(room + 1))
    await add('C', 'c'.repeat(room))
    await add('D', 'x')
    const words = compact()
    expect(textHookNamesIn(words)).toEqual(['A', 'C'])
    expect(words.indexOf('[CLI Manager] No room')).toBe(TEXT_HOOK_SESSION_CHARACTERS)
    expect(words).toContain('left out: «B», «D»')
})

test('T1905 every read checks the current link, protected locations and file type without losing the other words', async () => {
    const { add, compact } = fixture()
    const link = path.join(home, 'rules.md')
    const target = path.join(home, 'notes.md')
    fs.writeFileSync(target, 'hello')
    fs.symlinkSync(target, link)
    await add('Rules', 'before\n@~/rules.md\nafter')
    expect(compact()).toContain('hello')
    for (const name of ['.SSH/manual', 'notes/.env.local', 'app-data/notes', 'vault/my.PEM', 'credentials.txt', 'binary']) {
        const file = path.join(home, name)
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, name === 'binary' ? 'bad\0bytes' : 'private')
        fs.unlinkSync(link)
        fs.symlinkSync(file, link)
        expect(compact(), name).toBe(`${textHookHeading('Rules')}\nbefore\n~/rules.md:\n(${link} could not be read)\nafter\n\n`)
    }
    fs.unlinkSync(link)
    fs.symlinkSync(target, link)
    expect(compact()).toContain('hello')
})

test('T1905 file names and text with shell syntax remain literal', async () => {
    const { add, compact } = fixture()
    const name = "it's $(touch marker).md"
    fs.writeFileSync(path.join(home, name), '문서 `touch marker`')
    await add('Rules', `@"~/${name}"\n$(touch marker)`)
    expect(compact()).toContain('문서 `touch marker`\n$(touch marker)')
    expect(fs.existsSync(path.join(home, 'marker'))).toBe(false)
})

test('T1905 the link of a group hook must still lead into this Mac’s home when read', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t1905-outside-'))
    try {
        const { add, compact } = fixture()
        const file = path.join(home, 'rules.md')
        fs.writeFileSync(file, 'initial')
        await add('Rules', 'before\n@~/rules.md\nafter', 'group')
        expect(compact()).toContain('initial')
        fs.unlinkSync(file)
        const moved = path.join(outside, 'other.md')
        fs.writeFileSync(moved, 'out of scope')
        fs.symlinkSync(moved, file)
        expect(compact()).toContain(`before\n~/rules.md:\n(${file} could not be read)\nafter`)
    } finally {
        fs.rmSync(outside, { recursive: true, force: true })
    }
})

test('T1905 check the Perl used by the hook, including its modules', async () => {
    expect(perlProblem()).toBeUndefined()
    const fake = path.join(home, 'perl')
    expect(perlProblem(fake)).toContain('/usr/bin/perl')
    fs.writeFileSync(fake, '#!/bin/sh\n/usr/bin/grep -q "use Unicode::Normalize" && exit 2\nexit 0\n', { mode: 0o700 })
    expect(perlProblem(fake)).toContain('modules')
})

test('T1905 invalid UTF-8 in a shared file is refused on save and reported on each later read', async () => {
    const file = path.join(home, 'bad.txt')
    const invalid = Buffer.from([0x80, 0xff])
    const { add, compact, hooks } = fixture()
    fs.writeFileSync(file, invalid)
    const result = await hooks.changeWithFiles({ change: 'create', input: { name: 'Rules', text: '@~/bad.txt', for: { all: true }, macs: 'group' } }, { via: 'app' })
    expect(result).toMatchObject({ ok: false, message: '~/bad.txt is not a UTF-8 text file.' })
    expect((await hooks.stateWithFiles()).hooks).toEqual([])
    fs.writeFileSync(file, '유효한 글자 \uFFFD')
    await add('Rules', 'before\n@~/bad.txt\nafter', 'group')
    expect(compact()).toContain('유효한 글자 \uFFFD')
    for (const bytes of [invalid, Buffer.from([0xed, 0xa0, 0x80]), Buffer.from([0xf4, 0x90, 0x80, 0x80])]) {
        fs.writeFileSync(file, bytes)
        expect((await hooks.stateWithFiles()).hooks[0].files).toEqual([{ path: '~/bad.txt', problem: 'is not a UTF-8 text file' }])
        expect(compact()).toBe(`${textHookHeading('Rules')}\nbefore\n~/bad.txt:\n(${file} could not be read)\nafter\n\n`)
    }
})

test('T1905 local file growth uses the v1.66.0 session limit, including the heading and line breaks', async () => {
    const { hooks, add, compare } = fixture()
    const file = path.join(home, 'live')
    fs.writeFileSync(file, 'initial')
    await add('Local', '@~/live')
    await add('Next', 'short')
    fs.writeFileSync(file, 'a'.repeat(8500))
    expect(textHookNamesIn(compare('start').toString())).toEqual(['Local', 'Next'])
    expect((await hooks.stateWithFiles()).hooks[0]).toMatchObject({ tooLong: false, leftOut: 0 })
    const max = TEXT_HOOK_SESSION_CHARACTERS - textHookHeading('Local').length - 3 - '~/live:\n'.length
    fs.writeFileSync(file, 'x'.repeat(max) + '\n\n')
    expect(textHookNamesIn(compare().toString())).toEqual(['Local'])
    expect((await hooks.stateWithFiles()).hooks.map(h => [h.tooLong, h.leftOut])).toEqual([[false, 0], [false, 1]])
    fs.writeFileSync(file, 'x'.repeat(max + 1))
    expect(textHookNamesIn(compare().toString())).toEqual(['Next'])
    expect((await hooks.stateWithFiles()).hooks[0]).toMatchObject({ tooLong: true, leftOut: 1 })
    expect(noRoomWords((await hooks.stateWithFiles()).hooks[0])).toContain('9,000')
})

test('T1905 local files preserve v1.66.0 bytes and match the v1.66.0 session count', async () => {
    const { hooks, add, compare } = fixture()
    const file = path.join(home, 'bytes')
    const bytes = Buffer.concat([
        Buffer.from('ok\uFFFD\uFFFF'), Buffer.from([0xff, 0x80, 0xed, 0xa0, 0x80]),
        Buffer.from([0xf4, 0x90, 0x80, 0x80]), Buffer.from('끝😀')
    ])
    fs.writeFileSync(file, bytes)
    await add('Local', '@~/bytes')
    expect(compare().includes(bytes)).toBe(true)
    const prefix = '~/bytes:\n'
    const size = 'ok\uFFFD\uFFFF끝😀'.length + (process.platform === 'darwin' ? 1 : 0)
    expect((await hooks.stateWithFiles()).hooks[0].files).toEqual([{ path: '~/bytes', characters: size }])
    const max = TEXT_HOOK_SESSION_CHARACTERS - textHookHeading('Local').length - 3
    fs.appendFileSync(file, 'x'.repeat(max - size - prefix.length))
    expect(compare('start').includes(bytes)).toBe(true)
    expect((await hooks.stateWithFiles()).hooks[0]).toMatchObject({ characters: max, tooLong: false, leftOut: 0 })
    fs.appendFileSync(file, 'x')
    expect(compare().toString()).toContain('left out: «Local»')
    expect((await hooks.stateWithFiles()).hooks[0]).toMatchObject({ tooLong: true, leftOut: 1 })
})

test('T1905 a local hook and a shared hook can read the same changing file', async () => {
    const { hooks, add, compact } = fixture()
    const file = path.join(home, 'live')
    fs.writeFileSync(file, 'initial')
    await add('Local', '@~/live')
    await add('Shared', '@~/live', 'group')
    fs.writeFileSync(file, 'a'.repeat(8100))
    expect(textHookNamesIn(compact())).toEqual(['Local'])
    expect((await hooks.stateWithFiles()).hooks.map(h => [h.tooLong, h.leftOut])).toEqual([[false, 0], [true, 1]])
    fs.writeFileSync(file, Buffer.from([65, 0xff, 66]))
    const text = compact()
    expect(text).toContain('A\uFFFDB')
    expect(text.match(/could not be read/g)).toHaveLength(1)
    expect((await hooks.stateWithFiles()).hooks.map(h => h.files[0].problem)).toEqual([undefined, 'is not a UTF-8 text file'])
})
