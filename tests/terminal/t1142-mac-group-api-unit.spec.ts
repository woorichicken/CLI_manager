import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { GroupSshNet } from './fixtures/group-ssh-net'

/** T1142 — the Control API makes the Mac group and takes a Mac out (decision 0035, amended 2026-12-25). Real MacGroups over real ssh to throwaway sshds; no Electron. */

let net: GroupSshNet
test.beforeEach(() => { net = new GroupSshNet() })
test.afterEach(() => net.close())

function api(name: string): ControlApiService {
    const { group } = net.macs.get(name)!
    const quiet = new Proxy({}, { get: () => () => false })
    return new ControlApiService({
        store: { get: () => [], set: () => undefined }, terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }), mirror: quiet, broadcast: () => undefined,
        hookStatus: () => null, relations: quiet, sessionFolders: { list: () => [] }, inbox: quiet, checklists: quiet,
        macGroup: { info: () => group.info(), holds: () => false, takesFrom: () => true, view: () => group.view(), confirm: (ids: string[], may: boolean) => group.confirm(ids, undefined, may), removePlan: (id: string) => group.removePlan(id), remove: (id: string) => group.remove(id) }
    } as unknown as ControlApiDeps)
}
const refused = async (run: () => unknown): Promise<unknown[]> => {
    try {
        await run()
    } catch (error) {
        const { status, code } = error as { status: number; code: string }
        return [status, code]
    }
    return ['not refused']
}
const keys = (name: string): string | null => {
    const file = net.macs.get(name)!.box.keysFile
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
}
const all = ['Book', 'Office', 'Studio']

test('registered Macs become a group by name or id, once; one is taken out everywhere, and can come back', async () => {
    test.setTimeout(90_000)
    for (const name of all) await net.add(name)
    for (const from of all) for (const to of all) if (from !== to) net.own(from, to)
    await net.round(3)
    const before = all.map(keys)
    const book = api('Book')
    expect(book.macGroup()).toMatchObject({ group: null, members: null, leaving: [] })
    expect(book.macGroup().candidates.map((mac) => mac.name).sort()).toEqual(['Office', 'Studio'])
    for (const macs of [undefined, [], 'Office', [''], [5]]) expect(await refused(() => book.addToMacGroup({ macs })), JSON.stringify(macs)).toEqual([400, 'bad_request'])
    expect(await refused(() => book.addToMacGroup({ macs: ['Office', 'Nobody'] }))).toEqual([404, 'unknown_mac'])
    expect(net.macs.get('Book')!.group.group, 'one unknown name: none of them joins').toBeNull()

    expect(await book.addToMacGroup({ macs: ['office', net.id('Office')] })).toMatchObject({ added: ['Office'], leftOut: ['Studio'] })
    expect((await book.addToMacGroup({ macs: ['Studio'] })).leftOut).toEqual([])
    await net.round(3)
    for (const name of all) expect(net.macs.get(name)!.group.members(), name).toHaveLength(3)
    expect(book.macGroup().members!.map((mac) => mac.name).sort()).toEqual(['Office', 'Studio'])

    expect(await refused(() => book.removeFromMacGroup('Book'))).toEqual([409, 'this_mac'])
    expect(await refused(() => book.removeFromMacGroup(net.id('Book')))).toEqual([409, 'this_mac'])
    expect(await refused(() => book.removeFromMacGroup('Nobody'))).toEqual([404, 'unknown_mac'])
    const { plan } = book.macRemoval('Studio')
    expect(plan).toMatchObject({ name: 'Studio', from: ['Book', 'Office'], madeLogins: false })
    expect(net.macs.get('Book')!.group.members(), 'the plan changes nothing').toHaveLength(3)
    expect(book.removeFromMacGroup('Studio')).toEqual({ removed: true, plan })
    await net.round(8)
    for (const name of ['Book', 'Office']) expect(net.macs.get(name)!.group.members(), name).toHaveLength(2)
    expect(net.macs.get('Studio')!.group.group).toBeNull()
    expect(all.map(keys), 'logins of the person\'s own').toEqual(before)
})

test('only the Macs that are asked for count: another one that would need logins does not stop them', async () => {
    test.setTimeout(90_000)
    for (const name of all) await net.add(name)
    net.own('Book', 'Office')
    net.own('Office', 'Book')
    net.own('Book', 'Studio')
    await net.round(3)
    const book = api('Book')
    expect(await refused(() => book.addToMacGroup({ macs: ['Office', 'Studio'] }))).toEqual([409, 'needs_logins'])
    expect(await book.addToMacGroup({ macs: ['Office'] })).toMatchObject({ added: ['Office'], leftOut: ['Studio'] })
    expect(await refused(() => book.addToMacGroup({ macs: ['Studio'], makeLogins: false }))).toEqual([409, 'needs_logins'])
    expect(net.macs.get('Book')!.group.members()).toHaveLength(2)
})

test('where ssh logins have to be written, nothing happens until the caller says so', async () => {
    test.setTimeout(90_000)
    for (const name of ['Book', 'Office']) await net.add(name)
    net.own('Book', 'Office')
    await net.round(3)
    const before = ['Book', 'Office'].map(keys)
    const call = async (args: unknown): Promise<{ isError?: boolean; text: string }> => {
        const { result } = (await handleMcpBody(api('Book'), JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'group_add_macs', arguments: args } }), '0.0.0', 'test', new AbortController().signal)) as { result: { isError?: boolean; content: Array<{ text: string }> } }
        return { isError: result.isError, text: result.content[0].text }
    }
    const no = await call({ macs: ['Office'] })
    expect(no.isError).toBe(true)
    expect(no.text).toContain('Office cannot open Book')
    await net.round(3)
    expect(net.macs.get('Book')!.group.group).toBeNull()
    expect(['Book', 'Office'].map(keys)).toEqual(before)
    expect((await call({ macs: ['Office'], make_logins: true })).isError).toBeFalsy()
    await net.round(8)
    expect(keys('Book')).toContain('climanager-group:')
    expect(net.macs.get('Office')!.group.members()).toHaveLength(2)
})
