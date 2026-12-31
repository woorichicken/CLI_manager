import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { TextHooks } from '../../src/main/TextHooks'
import { installTextHooks } from '../../src/main/textHookInstall'
import { textHookNamesIn, type TextHookResult } from '../../src/shared/textHooks'

const person = { via: 'app' as const }
const agent = { via: 'api' as const, by: 'reviewer' }
const input = { name: 'Guide', text: 'Check the build.', for: { all: true } }
const all = { ...input, macs: 'group' }
const idOf = (result: TextHookResult) => {
    if (!result.ok) throw new Error(result.message)
    return result.id
}
let root: string
test.beforeEach(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hook-group-'))) })
test.afterEach(() => fs.rmSync(root, { recursive: true, force: true }))
function mac(id: string) {
    const home = path.join(root, id)
    const settingsPath = path.join(home, '.claude', 'settings.json')
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    const original = { hooks: { SessionStart: [{ hooks: [{ command: 'echo own', type: 'command' }] }] } }
    fs.writeFileSync(settingsPath, JSON.stringify(original))
    const kept = new Map<string, unknown>()
    const group = { id: 'g', members: ['a','b','c'] }
    const launch = () => new TextHooks({
        store: { get: key => kept.get(key), set: (key, value) => { kept.set(key, structuredClone(value)) } },
        group: { me: () => id, group: () => group.members.length ? group : null },
        home, root: path.join(home, '.climanager'), ownFolders: () => [],
        sessions: () => [{ id: 'lead', name: 'Lead', role: 'lead', tags: ['Review'], bot: 'bot' }],
        install: (on, script) => installTextHooks({ on, script, settingsPath, backup: path.join(home, 'backup') }),
        onChange: () => undefined
    })
    const hooks = launch()
    const run = () => execFileSync('/bin/sh', [hooks.scriptPath, 'compact'], { encoding: 'utf8', env: { HOME: home, CLIMANAGER_SESSION_ID: 'lead', PATH: '/bin:/usr/bin' } })
    return { group, home, kept, hooks, launch, run, original, settings: () => JSON.parse(fs.readFileSync(settingsPath,'utf8')) }
}

test('T1902 legacy hooks stay local until widened, only named group members receive the current content', async () => {
    const a = mac('a')
    const id = idOf(a.hooks.create(input, agent))
    expect(a.hooks.snapshot('b')?.hooks).toEqual([])
    expect(a.hooks.snapshot('x')).toBeNull()
    idOf(a.hooks.update(id, { macs: ['b'], text: 'current' }, person))
    const copy = a.hooks.snapshot('b')!.hooks[0]
    expect(copy.createdBy).toMatchObject(agent)
    expect(copy.before).toBeUndefined()
    expect(a.hooks.snapshot('c')!.hooks).toEqual([])
    expect(a.settings()).toEqual(a.original)
    expect(a.launch().snapshot('b')?.hooks).toEqual([copy])
    expect(a.hooks.create({ ...all, for: { roles: ['lead'], sessionIds: ['lead'] } }, person).ok).toBe(false)
    expect(a.hooks.create({ ...all, macs: ['x'] }, person).ok).toBe(false)
    expect((await a.hooks.withFiles('@/etc/hosts', () => a.hooks.create({ ...all, text: '@/etc/hosts' }, person))).ok).toBe(false)
    a.group.members = []
    expect(a.hooks.create(all, person).ok).toBe(false)
    expect(a.hooks.snapshot('b')).toBeNull()
})

test('T1902 a recipient uses its own files and one matching local session even with no owner app', async () => {
    const a = mac('a'), b = mac('b')
    fs.writeFileSync(path.join(a.home, 'notes.md'), 'origin words')
    const id = idOf(await a.hooks.withFiles('@~/notes.md', () => a.hooks.create({ ...all, text: 'first\n@~/notes.md\nlast', for: { bots: ['bot'], roles: ['lead'], tags: ['review'] } }, agent)))
    const packet = a.hooks.snapshot('b')!
    expect(JSON.stringify(packet)).not.toContain('origin words')
    expect(b.hooks.accept('a', packet)).toBe(true)
    expect(b.kept.get('textHooks')).toBeUndefined()
    expect(b.run()).toMatch(/first[\s\S]*could not be read[\s\S]*last/)
    fs.writeFileSync(path.join(b.home,'notes.md'), 'own words')
    const again = b.launch()
    again.start()
    expect(b.run()).toContain('own words')
    expect(textHookNamesIn(b.run())).toEqual(['Guide'])
    expect(again.snapshot('c')?.hooks).toEqual([])
    expect(again.setMuted('a', id, true)).toBe(true)
    expect(b.settings()).toEqual(b.original)
    idOf(a.hooks.update(id, { text: 'new' }, person, packet.hooks[0].rev))
    expect(again.accept('a', a.hooks.snapshot('b'))).toBe(true)
    expect(b.run()).toBe('')
    expect(again.setMuted('a', id, false)).toBe(true)
    expect(b.run()).toContain('new')
    again.setReceiving(false)
    expect(b.settings()).toEqual(b.original)
    expect(b.launch().accept('a', a.hooks.snapshot('b'))).toBe(false)
    expect(fs.readdirSync(path.join(b.home,'.climanager/text-hooks/words'))).toEqual([])
})

test('T1903 latest complete list wins, late packets, incomplete rows and lost originals never clear copies', () => {
    const a = mac('a'), b = mac('b')
    const id = idOf(a.hooks.create(all, person))
    const first = a.hooks.snapshot('b')!
    expect(b.hooks.accept('x', first)).toBe(false)
    expect(b.hooks.accept('a', first)).toBe(true)
    expect(b.hooks.accept('a', { ...first, version: first.version+1, hooks: [{}] })).toBe(false)
    expect(b.hooks.accept('a', { ...first, generation: 'new', hooks: [] })).toBe(false)
    const old = first.hooks[0].rev!
    idOf(a.hooks.update(id, { text: 'edited' }, agent, old))
    expect(a.hooks.remove(id, person, old)).toMatchObject({ ok: false, status: 409 })
    const current = a.hooks.snapshot('b')!
    idOf(a.hooks.remove(id, person, current.hooks[0].rev))
    expect(b.run()).toContain(input.text)
    expect(b.hooks.accept('a', a.hooks.snapshot('b'))).toBe(true)
    expect(b.launch().accept('a', first)).toBe(false)
    expect(b.run()).toBe('')
    idOf(a.hooks.undo(id, person))
    expect(b.hooks.accept('a', a.hooks.snapshot('b'))).toBe(true)
    a.kept.delete('textGroupHooks')
    expect(a.launch().snapshot('b')).toBeNull()
    expect(b.run()).toContain('edited')
    b.group.members = ['b','c']
    b.hooks.rangeChanged()
    expect(b.settings()).toEqual(b.original)
    expect(b.hooks.receipt('a')).toBeNull()
})

test('T1903 local hooks take priority, copies follow owner order irrespective of arrival and keep the original settings', () => {
    const a = mac('a'), b = mac('b'), c = mac('c')
    idOf(c.hooks.create({ ...all, name: 'Small', text: 's'.repeat(2000) }, person))
    idOf(a.hooks.create({ ...all, name: 'Large', text: 'l'.repeat(4000) }, person))
    expect(b.hooks.accept('c', c.hooks.snapshot('b'))).toBe(true)
    expect(b.hooks.accept('a', a.hooks.snapshot('b'))).toBe(true)
    expect(textHookNamesIn(b.run())).toEqual(['Large','Small'])
    idOf(b.hooks.create({ ...input, name: 'Here', text: 'h'.repeat(6000) }, person))
    expect(textHookNamesIn(b.run())).toEqual(['Here', 'Small'])
    expect(b.run()).toContain('left out: «Large»')
    b.hooks.setReceiving(false)
    expect(textHookNamesIn(b.run())).toEqual(['Here'])
    expect(b.settings().hooks.SessionStart).toHaveLength(3)
})

test('T1903 scripts are idempotent, edits on a copy require its current revision and cannot take over local hooks', () => {
    const a = mac('a'), b = mac('b')
    const add = () => a.hooks.change({ change: 'create', input: all }, agent)
    const id = idOf(add())
    expect(idOf(add())).toBe(id)
    const packet = a.hooks.snapshot('b')!
    expect(b.hooks.accept('a', packet)).toBe(true)
    const [row] = b.hooks.state().hooks
    expect(row).toMatchObject({ id, ownerId: 'a', macs: 'group', createdBy: agent })
    const who = { ...agent, macId: 'b' }
    const edit = { change: 'update' as const, ownerId: 'a', id, input: { enabled: false } }
    expect(a.hooks.change(edit, who)).toMatchObject({ ok: false, status: 409 })
    expect(a.hooks.change({ ...edit, rev: row.rev }, who).ok).toBe(true)
    expect(a.hooks.change({ ...edit, rev: row.rev }, who)).toMatchObject({ ok: false, status: 409 })
    expect(a.hooks.state().hooks[0].change).toMatchObject(who)
    const local = idOf(a.hooks.create(input, person))
    expect(a.hooks.change({ ...edit, id: local, rev: a.hooks.state().hooks.find(one => one.id === local)!.rev }, who).ok).toBe(false)
    expect(a.hooks.state().hooks).toHaveLength(2)
})

test('T1903 keep a locally paused rule off through global changes and across a restart', () => {
    const a = mac('a'), b = mac('b')
    const id = idOf(a.hooks.create(all, agent))
    const sync = () => expect(b.hooks.accept('a', a.hooks.snapshot('b'))).toBe(true)
    sync()
    b.hooks.setMuted('a', id, true)
    idOf(a.hooks.update(id, { enabled: false }, agent))
    sync()
    expect(idOf(a.hooks.create(all, agent))).toBe(id)
    idOf(a.hooks.undo(id, person))
    sync()
    const again = b.launch()
    again.start()
    expect(again.state().hooks[0]).toMatchObject({ muted: true, enabled: true })
    expect(b.run()).toBe('')
    again.setMuted('a', id, false)
    expect(b.run()).toContain('Check the build.')
    b.group.id = 'different'
    again.rangeChanged()
    expect(b.settings()).toEqual(b.original)
    expect(again.accept('a', a.hooks.snapshot('b'))).toBe(false)
    expect(JSON.stringify(b.kept.get('textHookCopies'))).not.toContain(input.text)
})

test('T1905 a failed install stays pending, then succeeds once the settings file is repaired', () => {
    const a = mac('a'), b = mac('b')
    idOf(a.hooks.create(all, person))
    const pathB = path.join(b.home, '.claude', 'settings.json')
    fs.writeFileSync(pathB, 'broken')
    const packet = a.hooks.snapshot('b')!
    expect(b.hooks.accept('a', packet)).toBe(true)
    expect(b.hooks.state().problem).toContain('not valid JSON')
    expect(b.hooks.applying()).toBe(false)
    expect(b.hooks.receipt('a')).toMatchObject({ version: packet.version, revision: packet.revision })
    expect(fs.readFileSync(pathB, 'utf8')).toBe('broken')
    fs.writeFileSync(pathB, JSON.stringify(b.original))
    b.hooks.start()
    expect(b.hooks.applying()).toBe(true)
    expect(b.hooks.receipt('a')).toMatchObject({ version: packet.version })
    expect(b.run()).toContain(input.text)
    expect(b.settings().hooks.SessionStart).toHaveLength(3)
})
