import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { OwnerCalls } from '../../src/main/OwnerCalls'
import { RemoteControlApi } from '../../src/main/RemoteControlApi'
import { SharedChecklists } from '../../src/main/SharedChecklists'
import { checklistRev } from '../../src/main/sharedWorkRows'
import { sandbox } from './fixtures/fake-ssh-host'
import { findInChecklist } from '../../src/renderer/src/components/Checklists/useChecklistFind'
import { workHighlights, workWords } from '../../src/renderer/src/utils/workSearch'
import { memory, owner } from './fixtures/owner-mac'

/** T2065 — a delete that says which revision was seen takes that checklist and no other, an empty one is none; and how words are found and marked. */

const make = (store: ChecklistStore, title: string, items: string[] = []) => store.create({ title, items: items.map((text) => ({ text })), client: 'app' })!.checklist

test('T2065 on another Mac: one named like the id of the one that is gone is neither shown as it nor deleted', async () => {
    const box = sandbox({ tmux: false, apiForward: true })
    const mini = await owner(box)
    try {
        const api = new RemoteControlApi({ sshBinary: path.join(box.bin, 'ssh'), controlDir: path.join(box.root, 'control'), thisMac: 'Book', timeoutMs: 8_000 })
        const calls = new OwnerCalls({
            hostOf: () => ({ host: { target: 'mini', hostId: 'h', name: 'Mini' }, reachable: true, older: false }), nameOf: () => 'Mini', apiOn: () => true, readAgain: async () => true,
            call: (host, request) => api.forward(host.target, host.name, { client: 'shared', ...request, contentType: 'application/json' })
        })
        const shared = new SharedChecklists({ ask: (mac, request) => calls.ask(mac, request), read: (mac, route) => calls.read(mac, route), copies: () => [] })
        const gone = make(mini.checklists, 'Workshop', ['Chairs', 'Notes'])
        const seen = checklistRev(gone)
        expect(await shared.whole('m', gone.id)).toMatchObject({ ok: true, value: { revs: { rev: seen } } })
        mini.checklists.addItems(gone.id, ['Lights', 'Floor'])
        expect(await shared.edit('m', gone.id, { kind: 'remove' }, seen)).toMatchObject({ ok: false, changed: true })
        mini.checklists.remove(gone.id)
        const other = make(mini.checklists, gone.id, ['Keep me'])
        expect(await shared.edit('m', gone.id, { kind: 'remove' }, seen)).toMatchObject({ ok: false })
        expect(await shared.whole('m', gone.id)).toMatchObject({ ok: false })
        expect(mini.checklists.get(other.id)).not.toBeNull()
        // the same title and nothing on either: not even their revisions tell them apart
        const twin = make(mini.checklists, 'Twin')
        mini.checklists.update(twin.id, { title: twin.id })
        const twinSeen = checklistRev(mini.checklists.get(twin.id)!)
        mini.checklists.remove(twin.id)
        const left = make(mini.checklists, twin.id)
        expect(checklistRev(left)).toBe(twinSeen)
        expect(await shared.edit('m', twin.id, { kind: 'remove' }, twinSeen)).toMatchObject({ ok: false, message: expect.stringContaining('No checklist') })
        expect(mini.checklists.get(left.id)).not.toBeNull()
        // without a revision a title is still a name for it
        expect(await shared.edit('m', twin.id, { kind: 'remove' }, undefined)).toMatchObject({ ok: true })
        expect(mini.checklists.get(left.id)).toBeNull()
    } finally {
        await mini.stop()
        fs.rmSync(box.root, { recursive: true, force: true })
    }
})

test('T2065 an empty revision is none: the title still names the checklist', async () => {
    const box = sandbox({ tmux: false, apiForward: true })
    const mini = await owner(box)
    try {
        const api = new RemoteControlApi({ sshBinary: path.join(box.bin, 'ssh'), controlDir: path.join(box.root, 'control'), thisMac: 'Book', timeoutMs: 8_000 })
        const call = (method: string, route: string, body?: unknown) => api.forward('mini', 'Mini', { client: 'clim', method, path: `/v1/checklists/${route}`, body: body && JSON.stringify(body), contentType: 'application/json' } as never)
        const { id } = make(mini.checklists, 'Workshop', ['Chairs'])
        // one that is there is looked at, though an empty one came first
        expect(await call('POST', 'Workshop?rev=&rev=not-this-one', { due: '2026-12-30' })).toMatchObject({ status: 409 })
        expect(await call('DELETE', `${id}?rev=&rev=not-this-one`)).toMatchObject({ status: 409 })
        expect(await call('POST', 'Workshop?rev=', { due: '2026-12-31' })).toMatchObject({ status: 200 })
        expect(await call('DELETE', 'Workshop?rev=not-this-one')).toMatchObject({ status: 404 })
        expect(mini.checklists.list()).toMatchObject([{ title: 'Workshop', due: '2026-12-31' }])
        expect(await call('DELETE', 'Workshop?rev=')).toMatchObject({ status: 200 })
        expect(mini.checklists.list()).toEqual([])
    } finally {
        await mini.stop()
        fs.rmSync(box.root, { recursive: true, force: true })
    }
})

test('T2065 words are found as in Work; a text longer in lower case is found and not marked', () => {
    const find = (text: string, query: string) => findInChecklist({ title: '', items: [{ id: 'a', text, createdAt: 1 }] }, workWords(query))
    const marked = (text: string, query: string) => workHighlights(text, workWords(query)).filter((part) => part.hit).map((part) => part.text)
    expect(find('İstanbul', 'İst')).toEqual({ item: 'İstanbul' })
    expect(find('Istanbul', 'İst')).toBeNull()
    expect(find('İ needle', 'needle')).toEqual({ item: 'İ needle' })
    expect(marked('İ needle', 'needle')).toEqual([])
    expect(workHighlights('İ needle', ['needle']).map((part) => part.text).join('')).toBe('İ needle')
    expect(marked('A Needle', 'needle')).toEqual(['Needle'])
})
