import { test, expect } from '@playwright/test'
import { OtherMacTextHooks } from '../../src/main/otherMacTextHooks'
import type { OwnerCallResult } from '../../src/main/OwnerCalls'

/** T1802 — another Mac's hooks, only to look at (decision 0040): what this Mac makes of that Mac's answer. No Electron. */

const HOOK = {
    id: 'h-1', createdAt: 1, name: 'Before asking', enabled: true, when: ['start', 'compact'], target: { bots: ['cli'] }, text: 'Ask only these five.\n@~/rules.md',
    change: { what: 'added', via: 'api', by: 'talk', at: 5 }, files: [{ path: '~/rules.md', characters: 12 }, { path: '~/gone.md', problem: 'is not there' }],
    characters: 40, tooLong: false, leftOut: 0, sessions: 1, added: { week: 6, last: { at: 9, when: 'compact', session: 'cli' } }, canUndo: true
}
const asked: string[] = []
const list = (answer: OwnerCallResult) => new OtherMacTextHooks({ read: async (mac, path) => { asked.push(`${mac} ${path}`); return answer }, nameOf: () => 'June' }).list('mac-june')

test('T1802 its hooks come whole, without an Undo that would act here', async () => {
    const answer = await list({ ok: true, body: { hooks: [HOOK], removed: [{ ...HOOK, id: 'h-0' }] } })
    expect(asked).toEqual(['mac-june /v1/hooks'])
    expect(answer).toEqual({ ok: true, hooks: [{ ...HOOK, canUndo: false }], unread: 0 })
})

test('T1802 what is not a hook is counted, not shown; what is odd in one does not take the others along', async () => {
    const newer = { ...HOOK, id: 'h-2', when: ['question'] }
    const odd = { ...HOOK, id: 'h-3', files: 'x', characters: 'many', sessions: -4, added: { week: null, last: { at: 1, when: 'later' } } }
    const answer = await list({ ok: true, body: { hooks: [newer, null, odd, HOOK], problem: 'The settings file is broken.' } })
    expect(answer).toMatchObject({ ok: true, unread: 2, problem: 'The settings file is broken.' })
    expect(answer.ok && answer.hooks.map(({ id, files, characters, sessions, added }) => ({ id, files, characters, sessions, added }))).toEqual([
        { id: 'h-3', files: [], characters: 0, sessions: 0, added: { week: 0 } },
        { id: 'h-1', files: HOOK.files, characters: 40, sessions: 1, added: HOOK.added }
    ])
})

test('T1802 no answer, an older app and an answer that is no list are said', async () => {
    expect(await list({ ok: false, why: 'unreachable', message: "June can't be reached." })).toEqual({ ok: false, message: "June can't be reached." })
    expect(await list({ ok: false, why: 'refused', code: 'no_route', status: 404, message: 'June: No route' })).toEqual({ ok: false, message: 'CLI Manager on June is from before hooks — update it there.' })
    for (const body of [null, [], { hooks: 'x' }]) expect(await list({ ok: true, body })).toEqual({ ok: false, message: 'June answered something this version cannot read.' })
})

test('T1802 no word of the answer reaches the window with a key in it, and what a hook said before is not sent', async () => {
    const key = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_')
    const short = ['sk', 'ant', 'A1b2C3d4E5f6G7h8I9j0'].join('-')
    const hook = {
        ...HOOK, name: `Push ${key}`, text: `Push with ${key}\nThen say so.`, target: { tags: [short] }, change: { what: 'changed', via: 'api', by: `by ${key}`, at: 5 },
        before: { name: `Old ${key}`, enabled: true, when: ['start'], target: { all: true }, text: `Was ${key}` },
        files: [{ path: `~/${key}.md`, problem: `${key} is not there` }, { path: `~/${'a'.repeat(1_970)} ${key}` }], added: { week: 1, last: { at: 9, when: 'compact', session: `cli ${key}` } }
    }
    const answer = await list({ ok: true, body: { hooks: [hook], problem: `Broken at ${key}` } })
    const sent = JSON.stringify(answer)
    expect(sent).not.toContain(key.slice(0, 12))
    expect(sent).not.toContain(short)
    expect(answer).toMatchObject({ ok: true, unread: 0, hooks: [{ text: 'Push with [REDACTED]\nThen say so.' }] })
    expect(answer.ok && 'before' in answer.hooks[0]).toBe(false)
    const failed = await list({ ok: false, why: 'refused', code: 'internal', status: 500, message: `June: ${key}` })
    expect(failed).toEqual({ ok: false, message: 'June: [REDACTED]' })
})

test('T1802 a hook that does not say whether it is on, or when, is not shown as on at both times', async () => {
    const { enabled: _on, ...noSwitch } = HOOK
    const { when: _when, ...noTime } = HOOK
    expect(await list({ ok: true, body: { hooks: [noSwitch, noTime] } })).toEqual({ ok: true, hooks: [], unread: 2 })
})
