import { test, expect } from '@playwright/test'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TextHooks } from '../../src/main/TextHooks'
import type { HookGroup, HookReceipt } from '../../src/main/TextHookGroup'

const who = { via: 'app' as const }
const local = { name: 'Rule', for: { all: true }, text: 'Local' }
const shared = { ...local, text: 'Shared', macs: 'group' }
let home: string
test.beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'hooks-recovery-')) })
test.afterEach(() => rmSync(home, { recursive: true, force: true }))

function mac(id: string) {
    const file = join(home, id + '.json')
    writeFileSync(file, '{}')
    const read = () => JSON.parse(readFileSync(file, 'utf8'))
    const write = (value: unknown) => writeFileSync(file, JSON.stringify(value))
    const commit = (value: Record<string, unknown>) => write({ ...read(), ...value })
    const group: HookGroup = { id: 'g', members: ['book','mini','work'] }
    const receipts: Record<string, HookReceipt> = {}
    const me = { id, mismatch: false }
    const launch = () => new TextHooks({
        store: { get: key => read()[key], set: (key, value) => commit({ [key]: value }) }, commit,
        group: { group: () => group, me: () => me.id, receipts: () => receipts, problem: () => me.mismatch ? 'Other copies are newer' : undefined },
        home, root: join(home, id), sessions: () => [], install: () => ({}), ownFolders: () => [], onChange: () => {}
    })
    return { launch, read, write, group, receipts, me }
}

test('T1902 a local edit in 1.66.0 strips newer fields. Reopen local edits and preserve the unchanged shared audience', () => {
    const a = mac('book')
    const hooks = a.launch()
    hooks.create(local, who)
    hooks.create({ ...shared, macs: ['mini'] }, who)
    const saved = a.read()
    expect(saved.textHooks).toHaveLength(1)
    expect(saved.textHooks[0].text).toBe('Local')
    expect(saved.textGroupHooks[0].macs).toEqual(['mini'])
    saved.textHooks = saved.textHooks.map(({ id, name, createdAt, change, text, enabled, when, target }: any) =>
        ({ id, name, createdAt, change: { via: change.via, what: change.what, at: change.at }, text, enabled, when, target }))
    saved.textHooks[0].text = 'Changed in an older app'
    a.write(saved)
    const again = a.launch()
    expect(again.state().recovery).toBeUndefined()
    expect(again.state().hooks[0].text).toBe('Changed in an older app')
    expect(again.update(saved.textHooks[0].id, { name: 'Now' }, who).ok).toBe(true)
    expect(again.snapshot('mini')?.hooks.map(hook => hook.text)).toEqual(['Shared'])
    expect(a.launch().state().recovery).toBeUndefined()
})

test('T1902 a broken row or missing list leaves local hooks editable, a stale confirmation cannot publish', () => {
    const a = mac('book')
    const hooks = a.launch()
    hooks.create(local, who)
    hooks.create(shared, who)
    const saved = a.read()
    saved.textGroupHooks.push({ broken: true })
    a.write(saved)
    const again = a.launch()
    const first = again.state().recovery!
    expect(first?.count).toBe(1)
    expect(again.snapshot('mini')).toBeNull()
    expect(again.update(saved.textHooks[0].id, { text: 'Local changed' }, who).ok).toBe(true)
    expect(again.remove(saved.textHooks[0].id, who).ok).toBe(true)
    expect(again.change({ change: 'recover', input: first }, who)).toMatchObject({ ok: false, status: 409 })
    const third = a.launch()
    expect(third.snapshot('mini')).toBeNull()
    const token = third.state().recovery!.token
    expect(third.change({ change: 'recover', input: { token } }, who).ok).toBe(true)
    expect(a.launch().snapshot('mini')?.hooks).toHaveLength(1)
    const missing = a.read()
    delete missing.textGroupHooks
    a.write(missing)
    const lost = a.launch()
    expect(lost.create(local, who).ok).toBe(true)
    expect(a.launch().snapshot('mini')).toBeNull()
    expect(lost.state().recovery?.count).toBe(0)
})

test('T1902 restoring an older config requires confirmation and only replaces the exact previous receipt', () => {
    const a = mac('book'), b = mac('mini')
    const owner = a.launch(), receiver = b.launch()
    owner.create(shared, who)
    const backup = a.read()
    const old = owner.snapshot('mini')!
    owner.update(old.hooks[0].id, { text: 'New words' }, who)
    const newer = owner.snapshot('mini')!
    expect(receiver.accept('book', newer)).toBe(true)
    a.write(backup)
    a.me.mismatch = true
    a.receipts.mini = receiver.receipt('book')!
    const restored = a.launch()
    expect(restored.create(local, who).ok).toBe(true)
    expect(receiver.accept('book', old)).toBe(false)
    const token = restored.state().recovery!.token
    expect(restored.change({ change: 'recover', input: { token } }, who).ok).toBe(true)
    a.me.mismatch = false
    const fresh = a.launch().snapshot('mini')!
    expect(fresh.generation).not.toBe(newer.generation)
    expect(receiver.accept('book', { ...fresh, replace: undefined })).toBe(false)
    expect(receiver.accept('book', { ...fresh, replace: { ...fresh.replace, version: 0 } })).toBe(false)
    expect(receiver.accept('book', fresh)).toBe(true)
    expect(b.launch().state().hooks[0].text).toBe('Shared')
    expect(receiver.accept('book', newer)).toBe(false)
    expect(receiver.accept('book', fresh)).toBe(false)
})

test('T1902 renamed member IDs move selected Macs, the before list and the local mute without moving outsiders', () => {
    const a = mac('book'), b = mac('mini')
    const owner = a.launch(), receiver = b.launch()
    owner.create({ ...shared, macs: ['mini'] }, who)
    const packet = owner.snapshot('mini')!
    const id = packet.hooks[0].id
    expect(receiver.accept('book', packet)).toBe(true)
    receiver.setMuted('book', id, true)
    owner.update(id, { text: 'Changed' }, who)
    for (const side of [a,b]) {
        side.group.members = ['air','desk','work']
        side.group.moves = { book: 'air', mini: 'desk' }
    }
    a.me.id = 'air'
    b.me.id = 'desk'
    owner.rangeChanged()
    receiver.rangeChanged()
    delete b.group.moves
    expect(b.launch().state().hooks[0].muted).toBe(true)
    expect(owner.snapshot('mini')).toBeNull()
    expect(owner.snapshot('desk')!.hooks[0]?.macs).toEqual(['desk'])
    expect(owner.undo(id, who).ok).toBe(true)
    expect(receiver.accept('air', owner.snapshot('desk'))).toBe(true)
    expect(b.launch().state().hooks[0]).toMatchObject({ id, text: 'Shared', muted: true, ownerId: 'air', macs: ['desk'] })
    expect(receiver.setMuted('air', id, false)).toBe(true)
    expect(b.launch().state().hooks[0].muted).toBe(false)
})

test('T1902 a confirmed empty list clears a previous copy, while the local hook stays local', () => {
    const a = mac('book'), b = mac('mini')
    const owner = a.launch(), receiver = b.launch()
    owner.create(shared, who)
    const packet = owner.snapshot('mini')!
    expect(receiver.accept('book', packet)).toBe(true)
    a.receipts.mini = receiver.receipt('book')!
    const saved = a.read()
    delete saved.textGroupHooks
    a.write(saved)
    const restored = a.launch()
    restored.create(local, who)
    expect(restored.snapshot('mini')).toBeNull()
    expect(receiver.state().hooks[0].text).toBe('Shared')
    const { token, count } = restored.state().recovery!
    expect(count).toBe(0)
    expect(restored.change({ change: 'recover', input: { token } }, who).ok).toBe(true)
    expect(receiver.accept('book', restored.snapshot('mini'))).toBe(true)
    expect(b.launch().state().hooks).toEqual([])
    expect(receiver.accept('book', packet)).toBe(false)
    expect(a.launch().state().hooks[0].text).toBe('Local')
})

test('T1902 damage confined to an old local row does not disturb group delivery', () => {
    const a = mac('book')
    const owner = a.launch()
    owner.create(shared, who)
    const saved = a.read()
    saved.textHooks = [{ broken: true }]
    a.write(saved)
    const again = a.launch()
    expect(again.state().recovery).toBeUndefined()
    expect(again.snapshot('mini')?.hooks[0].text).toBe('Shared')
    expect(again.create(local, who).ok).toBe(true)
    expect(a.read().textHooks).toHaveLength(1)
})

test('T1902 two revisions at the same generation and sequence have distinct fingerprints', () => {
    const a = mac('book')
    const owner = a.launch()
    const result = owner.create(shared, who)
    if (!result.ok) throw Error(result.message)
    const saved = a.read()
    owner.update(result.id, { text: 'First' }, who)
    const first = owner.snapshot('mini')!
    a.write(saved)
    const again = a.launch()
    again.update(result.id, { text: 'Second' }, who)
    const second = again.snapshot('mini')!
    expect(first.generation).toBe(second.generation)
    expect(first.version).toBe(second.version)
    expect(first.revision).toBeTruthy()
    expect(first.revision).not.toBe(second.revision)
})

test('T1902 narrowing to local keeps the previous shared words out of the old app’s Undo', () => {
    const a = mac('book')
    const owner = a.launch()
    const result = owner.create({ ...shared, macs: ['mini'] }, who)
    if (!result.ok) throw Error(result.message)
    owner.update(result.id, { text: 'Here', macs: 'local' }, who)
    expect(JSON.stringify(a.read().textHooks)).not.toContain('Shared')
    const next = a.launch()
    expect(next.undo(result.id, who).ok).toBe(true)
    expect(next.snapshot('mini')?.hooks[0].text).toBe('Shared')
    expect(a.read().textHooks).toEqual([])
})
