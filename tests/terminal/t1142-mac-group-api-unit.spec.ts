import { appLogin } from '../../src/shared/macGroup'
import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { GroupNet } from './fixtures/group-net'
import { GroupSshNet } from './fixtures/group-ssh-net'

/** T1142 — the Control API makes the Mac group and takes a Mac out (decision 0035, amended 2026-12-25). Real MacGroups over real ssh to throwaway sshds; no Electron. */

let net: GroupSshNet
test.beforeEach(() => { net = new GroupSshNet() })
test.afterEach(async () => { await net.close() })

function api(name: string): ControlApiService {
    const { group, hosts } = net.macs.get(name)!
    const quiet = new Proxy({}, { get: () => () => false })
    return new ControlApiService({
        store: { get: () => [], set: () => undefined }, terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }), mirror: quiet, broadcast: () => undefined,
        hookStatus: () => null, relations: quiet, sessionFolders: { list: () => [] }, inbox: quiet, checklists: quiet, remoteHosts: () => hosts.list(),
        macGroup: { info: () => group.info(), holds: () => false, takesFrom: () => true, view: () => group.view(), join: (ids: string[]) => group.joinByCall(ids), removePlan: (id: string) => group.removePlan(id), remove: (id: string) => group.remove(id) }
    } as unknown as ControlApiDeps)
}
const mcp = async (name: string, tool: string, args: unknown, forwarded = false): Promise<{ failed: boolean; text: string }> => {
    const answer = (await handleMcpBody(api(name), JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }), '0.0.0', 'test', new AbortController().signal, undefined, forwarded)) as { error?: { message: string }; result?: { isError?: boolean; content: Array<{ text: string }> } }
    return { failed: !!answer.error || !!answer.result?.isError, text: answer.error?.message ?? answer.result!.content[0].text }
}
const lines = (name: string): number => (keys(name) ?? '').split('climanager-group:').length - 1
const twoWays = (...names: string[]): void => { for (const from of names) for (const to of names) if (from !== to) net.own(from, to) }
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

test('registered Macs become a group by name or id; sent again it says so; one is taken out everywhere, and comes back once it is registered again', async () => {
    test.setTimeout(90_000)
    for (const name of all) await net.add(name)
    twoWays('Book', 'Office')
    twoWays('Office', 'Studio')
    net.own('Book', 'Studio', { defaultCwd: '~/proj', claudeAccount: { mode: 'fixed', name: 'work' } })
    net.own('Studio', 'Book')
    await net.round(3)
    const before = all.map(keys)
    const book = api('Book')
    expect(book.macGroup()).toMatchObject({ group: null, members: null, leaving: [] })
    expect(book.macGroup().candidates.map((mac) => mac.name).sort()).toEqual(['Office', 'Studio'])
    for (const body of [{}, { macs: [] }, { macs: 'Office' }, { macs: [''] }, { macs: [5] }, { macs: ['Office'], makeLogins: true }]) expect(await refused(() => book.addToMacGroup(body)), JSON.stringify(body)).toEqual([400, 'bad_request'])
    expect(await refused(() => book.addToMacGroup({ macs: ['Office', 'Nobody'] }))).toEqual([404, 'unknown_mac'])
    expect(await refused(() => book.addToMacGroup({ macs: ['Office'] }, true))).toEqual([403, 'forwarded_call'])
    expect((await mcp('Book', 'group_add_macs', { macs: ['Office'] }, true)).failed).toBe(true)
    expect(net.macs.get('Book')!.group.group, 'none of these changed anything').toBeNull()

    expect(await book.addToMacGroup({ macs: ['office', net.id('Office')] })).toMatchObject({ added: ['Office'], already: [], leftOut: ['Studio'] })
    expect(await book.addToMacGroup({ macs: ['Office', 'Studio', 'Book'] })).toMatchObject({ added: ['Studio'], already: ['Office', 'Book'], leftOut: [] })
    expect(await book.addToMacGroup({ macs: ['Studio'] })).toMatchObject({ added: [], already: ['Studio'], leftOut: [] })
    await net.round(3)
    for (const name of all) expect(net.macs.get(name)!.group.members(), name).toHaveLength(3)

    expect(await refused(() => book.removeFromMacGroup('Book'))).toEqual([409, 'this_mac'])
    expect(await refused(() => book.removeFromMacGroup(net.id('Book')))).toEqual([409, 'this_mac'])
    expect(await refused(() => book.removeFromMacGroup('Nobody'))).toEqual([404, 'unknown_mac'])
    expect(await refused(() => book.removeFromMacGroup('Studio', true))).toEqual([403, 'forwarded_call'])
    const { plan } = book.macRemoval('Studio')
    expect(plan).toMatchObject({ name: 'Studio', from: ['Book', 'Office'], madeLogins: false, entries: [{ name: 'Studio', defaultCwd: '~/proj', claudeAccount: { mode: 'fixed', name: 'work' } }] })
    expect(plan.effects.join(' ')).toContain('with their folder and Claude account')
    const slip = await mcp('Book', 'group_remove_mac', { mac: 'Studio', dryRun: true })
    expect([slip.failed, slip.text.includes('dryRun')], 'a misspelt dry run takes nobody out').toEqual([true, true])
    expect(JSON.parse((await mcp('Book', 'group_remove_mac', { mac: 'Studio', dry_run: true })).text)).toEqual({ plan })
    expect(net.macs.get('Book')!.group.members()).toHaveLength(3)

    expect(book.removeFromMacGroup('Studio')).toEqual({ removed: true, plan })
    await net.round(8)
    for (const name of ['Book', 'Office']) {
        expect(net.macs.get(name)!.group.members(), name).toHaveLength(2)
        expect(net.macs.get(name)!.hosts.list().map((host) => host.name), name).not.toContain('Studio')
    }
    expect(net.macs.get('Studio')!.group.group).toBeNull()
    expect(net.macs.get('Studio')!.hosts.list()).toEqual([])
    expect(all.map(keys), 'logins of the person\'s own').toEqual(before)
    expect(await refused(() => book.addToMacGroup({ macs: ['Studio'] }))).toEqual([404, 'unknown_mac'])
    for (const name of ['Book', 'Office']) {
        net.own(name, 'Studio')
        net.own('Studio', name)
    }
    await net.round(8)
    expect((await book.addToMacGroup({ macs: ['Studio'] })).added).toEqual(['Studio'])
    await net.round(3)
    for (const name of all) expect(net.macs.get(name)!.group.members(), name).toHaveLength(3)
    expect(all.map(lines)).toEqual([0, 0, 0])
})

test('only the Macs that are asked for count, and a login that is missing is the person\'s to agree to', async () => {
    test.setTimeout(90_000)
    for (const name of all) await net.add(name)
    twoWays('Book', 'Office')
    net.own('Book', 'Studio')
    await net.round(3)
    const before = all.map(keys)
    const book = api('Book')
    const no = await mcp('Book', 'group_add_macs', { macs: ['Office', 'Studio'] })
    expect(no.failed).toBe(true)
    expect(no.text).toContain('Studio cannot open Book')
    expect(net.macs.get('Book')!.group.group).toBeNull()
    expect(await book.addToMacGroup({ macs: ['Office'] })).toMatchObject({ added: ['Office'], leftOut: ['Studio'] })
    expect(await refused(() => book.addToMacGroup({ macs: ['Studio'] }))).toEqual([409, 'needs_logins'])
    await net.round(3)
    expect(all.map(keys)).toEqual(before)
    // agreed to in the window: it gets them with the Mac that came in by a call too, and the API takes them back
    expect(await net.macs.get('Book')!.group.confirm([net.id('Studio')])).toEqual({ ok: true })
    await net.round(12)
    expect(lines('Book')).toBe(1)
    expect(lines('Office'), 'neither Studio nor Office could open the other').toBe(1)
    expect(lines('Studio')).toBe(1)
    const { plan } = book.removeFromMacGroup('Studio')
    expect(plan.madeLogins).toBe(true)
    expect(plan.effects.join(' ')).toContain('connections open over them are closed')
    await net.round(12)
    expect(all.map(lines)).toEqual([0, 0, 0])
})

for (const where of ['on one Mac', 'on two members']) {
    test(`added at the same moment ${where}, one with logins and one without: none is made between Macs that had their own`, async () => {
        test.setTimeout(120_000)
        const four = ['Book', 'Air', 'Office', 'Studio']
        for (const name of four) await net.add(name)
        twoWays('Book', 'Air', 'Studio')
        twoWays('Office', 'Studio')
        twoWays('Air', 'Office')
        net.own('Book', 'Office')
        await net.round(3)
        expect((await api('Book').addToMacGroup({ macs: ['Air'] })).added).toEqual(['Air'])
        await net.round(3)
        const [book, air] = [net.macs.get('Book')!.group, net.macs.get('Air')!.group]
        const both = await Promise.all([book.confirm([net.id('Office')]), (where === 'on one Mac' ? book : air).joinByCall([net.id('Studio')])])
        expect(both.map((answer) => answer.ok)).toEqual([true, true])
        await net.round(12)
        for (const name of four) expect(net.macs.get(name)!.group.members(), name).toHaveLength(4)
        // the one login that was missing and agreed to: Office into Book
        expect(Object.fromEntries(four.map((name) => [name, lines(name)]))).toEqual({ Book: 1, Air: 0, Office: 0, Studio: 0 })
    })
}

test('what the person agreed to in the window is the list they saw: another one by its turn, or Cancel, and nothing is written', async () => {
    test.setTimeout(120_000)
    const four = ['Book', 'Air', 'Office', 'Studio']
    for (const name of four) await net.add(name)
    twoWays('Book', 'Air', 'Office')
    for (const name of ['Book', 'Air']) {
        net.own(name, 'Studio')
        net.own('Studio', name)
    }
    await net.round(3)
    const { group } = net.macs.get('Book')!
    expect((await api('Book').addToMacGroup({ macs: ['Air'] })).added).toEqual(['Air'])
    await net.round(2)
    const before = four.map(keys)
    const shown = (): { members: string[]; logins: Array<{ from: string; to: string }> } => {
        const view = group.view()
        return { members: view.macs!.map((mac) => mac.id), logins: view.candidates.filter((mac) => mac.name === 'Office').flatMap((mac) => mac.needs).map((login) => ({ from: login.fromId, to: login.toId })) }
    }
    const fresh = net.newMac('Studio')
    let letGo: () => void = () => undefined
    net.askHeld = new Promise((resolve) => { letGo = resolve })
    const byCall = api('Book').addToMacGroup({ macs: ['Studio'] })
    const seen = shown()
    expect(seen.members).toEqual([net.id('Air')])
    let isWanted = true
    const pressed = group.confirm([net.id('Office')], undefined, { shown: seen })
    const cancelled = group.confirm([net.id('Office')], undefined, { shown: seen, isWanted: () => isWanted })
    isWanted = false
    net.askHeld = null
    letGo()
    expect((await byCall).added).toEqual(['Studio'])
    expect(await pressed).toMatchObject({ ok: false, message: expect.stringContaining('not the ones listed') })
    expect(await cancelled).toMatchObject({ ok: false, message: expect.stringContaining('Cancelled') })
    await net.round(4)
    expect(group.members()).toHaveLength(3)
    expect(four.map(keys)).toEqual(before)
    // «Add a Mac» is told the same way
    expect(await group.confirm([], { ...fresh, id: 'mac-another-1', name: 'Another' }, { shown: seen })).toMatchObject({ ok: false, message: expect.stringContaining('not the ones listed') })
    // the new list says which logins that means, and agreed to, they are made
    const now = shown()
    expect(now.logins).toHaveLength(2)
    expect(await group.confirm([net.id('Office')], undefined, { shown: { ...now, logins: [] } })).toMatchObject({ ok: false })
    // «Add a Mac» lists this Mac among them
    expect(await group.confirm([net.id('Office')], undefined, { shown: { ...now, members: [net.id('Book'), ...now.members] } })).toEqual({ ok: true })
    await net.round(12)
    expect(Object.fromEntries(four.map((name) => [name, lines(name)]))).toEqual({ Book: 0, Air: 0, Office: 1, Studio: 1 })
})

test('a call adds nobody while a Mac of the group is too old for it or does not say; the window does as before', async () => {
    test.setTimeout(120_000)
    for (const name of all) await net.add(name)
    twoWays(...all)
    net.macs.get('Office')!.is162 = true
    await net.round(3)
    const book = api('Book')
    const why = async (macs: string[]): Promise<unknown> => book.addToMacGroup({ macs }).then(() => 'taken', (error) => [error.code, error.details])
    expect(await why(['Office'])).toEqual(['needs_update', { update: ['Office'], silent: [] }])
    expect(net.macs.get('Book')!.group.group).toBeNull()
    expect(await net.macs.get('Book')!.group.confirm([net.id('Office')])).toEqual({ ok: true })
    await net.round(3)
    expect(await why(['Studio']), 'an old one that is a member already').toEqual(['needs_update', { update: ['Office'], silent: [] }])
    // updated, and nothing else about it changed: it is asked again
    net.macs.get('Office')!.is162 = false
    net.macs.get('Office')!.sim.down = true
    await net.round(1)
    expect(await why(['Studio'])).toEqual(['needs_update', { update: [], silent: ['Office'] }])
    net.macs.get('Office')!.sim.down = false
    await net.round(3)
    expect((await book.addToMacGroup({ macs: ['Studio'] })).added).toEqual(['Studio'])
    await net.round(3)
    for (const name of all) expect(net.macs.get(name)!.group.members(), name).toHaveLength(3)
    expect(all.map(lines)).toEqual([0, 0, 0])
})

test('a registered Mac that cannot be added yet is not called unknown: the answer says what to do', async () => {
    test.setTimeout(60_000)
    for (const name of all) await net.add(name)
    net.own('Office', 'Book')
    net.own('Book', 'Office', { runsCliManager: false })
    const { hosts } = net.macs.get('Book')!
    const [{ id }] = hosts.list()
    const book = api('Book')
    const add = (ref = 'Office') => refused(() => book.addToMacGroup({ macs: [ref] }))
    await net.round(3)
    expect([await add(), await add(id), await add('Nobody')]).toEqual([[409, 'not_cli_manager'], [409, 'not_cli_manager'], [404, 'unknown_mac']])
    expect((await mcp('Book', 'group_add_macs', { macs: ['Office'] })).text).toContain('runs_cli_manager')
    hosts.update(id, { ...hosts.list()[0], runsCliManager: true, enabled: false } as never)
    expect(await add()).toEqual([409, 'host_disabled'])
    hosts.update(id, { ...hosts.list()[0], enabled: true } as never)
    expect(await add(), 'on, and not asked yet').toEqual([409, 'not_heard_yet'])
    expect(net.macs.get('Book')!.group.group, 'none of these changed anything').toBeNull()
    await net.round(3)
    expect(await book.addToMacGroup({ macs: [id] }), 'by the id of its entry').toMatchObject({ added: ['Office'] })
    // whoever lost the answer sends the same again
    const { target } = hosts.list().find((host) => host.id === id)!
    for (const ref of [id, target, net.id('Office')]) expect(await book.addToMacGroup({ macs: [ref] }), ref).toMatchObject({ added: [], already: ['Office'] })
    twoWays('Office', 'Studio')
    net.own('Studio', 'Book')
    net.own('Book', 'Studio')
    await net.round(3)
    expect(await book.addToMacGroup({ macs: [id, 'Studio'] }), 'with a new one').toMatchObject({ added: ['Studio'], already: ['Office'] })
})

test('a Mac with a login of the app\'s, added by a call before it heard that it was taken out: refused, no login is made unasked', async () => {
    test.setTimeout(60_000)
    for (const name of ['Book', 'Studio']) await net.add(name)
    net.own('Book', 'Studio')
    await net.round(3)
    const { group } = net.macs.get('Book')!
    const studio = net.macs.get('Studio')!
    expect(await group.confirm([net.id('Studio')])).toEqual({ ok: true })
    await net.round(5)
    studio.sim.down = true
    await net.round(1)
    group.remove(net.id('Studio'))
    await net.round(8)
    net.own('Book', 'Studio')
    studio.sim.down = false
    await net.net.round()
    expect(studio.group.members(), 'it has not heard').toHaveLength(2)
    const before = keys('Book')
    expect(await refused(() => api('Book').addToMacGroup({ macs: ['Studio'] }))).toEqual([409, 'needs_logins'])
    expect([keys('Book'), group.group]).toEqual([before, null])
})

test('an app that makes no logins shows none, and takes the yes for what it showed', async () => {
    const plain = new GroupNet()
    try {
        for (const name of ['Book', 'Mini']) plain.add(name)
        // Mini does not have Book in its own Remote hosts
        plain.link('Book', 'Mini')
        await plain.round(3)
        const { group } = plain.macs.get('Book')!
        const { candidates } = group.view()
        expect(candidates.map((mac) => [mac.name, mac.needs])).toEqual([['Mini', []]])
        expect(group.needs([plain.id('Mini')]), 'a login is missing all the same').not.toEqual([])
        expect(await group.confirm([plain.id('Mini')], undefined, { shown: { members: [], logins: [] } })).toEqual({ ok: true })
    } finally {
        plain.close()
    }
})

for (const order of [['group-aaaa', 'group-bbbb'], ['group-bbbb', 'group-aaaa']]) {
    test(`a Mac that did not hear that it was taken out is added again by a call: every Mac has all, and no login is made (${order[0] < order[1] ? 'the old id stays' : 'the new id stays'})`, async () => {
        const plain = new GroupNet()
        const names = ['Book', 'Office', 'Studio']
        try {
            for (const name of names) plain.add(name)
            let made = 0
            for (const { group } of plain.macs.values()) (group as unknown as { deps: { newGroupId: () => string } }).deps.newGroupId = () => order[made++]
            plain.linkAll(...names)
            await plain.round(3)
            const book = plain.macs.get('Book')!.group
            expect(await plain.confirm('Book', 'Studio')).toMatchObject({ ok: true })
            await plain.round(3)
            const studio = plain.macs.get('Studio')!
            studio.sim.down = true
            await plain.round(1)
            expect(book.remove(plain.id('Studio'))).toEqual({ ok: true })
            await plain.round(3)
            expect(await book.joinByCall([plain.id('Office')])).toMatchObject({ ok: true })
            await plain.round(3)
            plain.link('Book', 'Studio')
            studio.sim.down = false
            // it asks nobody and is told nothing before the call
            await plain.net.round()
            expect(plain.members('Studio'), 'it has not heard').toEqual(['Book', 'Studio'])
            expect(await book.joinByCall([plain.id('Studio')])).toMatchObject({ ok: true, joined: [plain.id('Studio')] })
            await plain.round(12)
            for (const name of names) {
                expect(plain.members(name), name).toEqual(names)
                const { group } = plain.macs.get(name)!
                for (const from of names) for (const to of names) expect(appLogin(group.group!, plain.id(from), plain.id(to)), `${from} into ${to}`).toBe(false)
            }
        } finally {
            plain.close()
        }
    })
}

test('a Mac that has another name here than its own is the same Mac: what was shown is what is made', async () => {
    test.setTimeout(90_000)
    for (const name of all) await net.add(name)
    net.own('Book', 'Office', { name: 'desk' })
    net.own('Office', 'Book', { name: 'laptop' })
    net.own('Book', 'Studio', { name: 'lab' })
    net.own('Studio', 'Book')
    await net.round(3)
    const book = api('Book')
    const { group } = net.macs.get('Book')!
    expect((await book.addToMacGroup({ macs: ['desk'] })).added).toEqual(['desk'])
    await net.round(3)
    expect(group.group!.rows.map((row) => row.name).sort(), 'its own name is in the group').toEqual(['Book', 'Office'])
    const { macs, candidates } = group.view()
    expect(candidates.map((mac) => mac.name)).toEqual(['lab'])
    // read with the names the person gave, told apart by id
    expect(candidates[0].needs.map(({ from, to }) => `${from} > ${to}`).sort()).toEqual(['desk > lab', 'lab > desk'])
    const shown = { members: macs!.map((mac) => mac.id), logins: candidates[0].needs.map((login) => ({ from: login.fromId, to: login.toId })) }
    expect(shown.logins).toContainEqual({ from: net.id('Office'), to: net.id('Studio') })
    expect(await refused(() => book.addToMacGroup({ macs: ['lab'] }))).toEqual([409, 'needs_logins'])
    expect(await group.confirm([net.id('Studio')], undefined, { shown: { ...shown, logins: shown.logins.slice(1) } })).toMatchObject({ ok: false, message: expect.stringContaining('not the ones listed') })
    expect(await group.confirm([net.id('Studio')], undefined, { shown })).toEqual({ ok: true })
    await net.round(12)
    expect(all.map(lines)).toEqual([0, 1, 1])
    expect(book.macRemoval('desk').plan.name).toBe('desk')
})

for (const way of ['the window', 'a call'] as const) {
    test(`a Mac whose word changes while it is asked, by ${way}: taken when it answers, refused when it does not or is in another group by then`, async () => {
        type Ask = (host: { target: string }) => Promise<unknown>
        const run = async (meanwhile: (plain: GroupNet, answer: () => Promise<unknown>, time: number) => Promise<unknown>): Promise<{ ok: boolean; message?: string; asks: number; group: unknown }> => {
            const plain = new GroupNet()
            try {
                for (const name of all) plain.add(name)
                plain.linkAll(...all)
                await plain.round(3)
                const { group } = plain.macs.get('Book')!
                const { deps } = group as unknown as { deps: { ask: Ask; macs: () => Array<{ id: string; mark: string }> } }
                const mark = (): string => deps.macs().find((mac) => mac.id === plain.id('Office'))!.mark
                const ask = deps.ask
                const before = mark()
                let asks = 0
                deps.ask = (host) => meanwhile(plain, () => ask(host), ++asks)
                const ids = [plain.id('Office')]
                const answer = await (way === 'a call' ? group.joinByCall(ids) : group.confirm(ids))
                expect(mark(), 'the exchange brought another mark meanwhile').not.toBe(before)
                return { ...answer, asks, group: group.group }
            } finally {
                plain.close()
            }
        }
        const exchanged = async (plain: GroupNet): Promise<void> => {
            await plain.net.round()
            await plain.net.round()
        }
        // what it says of itself changes, and the exchange brings the new mark here
        const changes = async (plain: GroupNet, time: number): Promise<void> => {
            plain.add(`New${time}`)
            plain.link('Office', `New${time}`)
            await exchanged(plain)
        }
        const refused = { ok: false, group: null }

        expect(await run(async (plain, answer, time) => { const said = await answer(); if (time === 1) await changes(plain, time); return said })).toMatchObject({ ok: true, asks: 2 })
        expect(await run(async (plain, answer, time) => { const said = await answer(); await changes(plain, time); return said }), 'it never rests').toMatchObject({ ok: true })
        const silent = { ...refused, message: expect.stringContaining('Office did not answer when it was asked') }
        expect(await run(async (plain, _answer, time) => { await changes(plain, time); throw new Error('ssh: timed out') })).toMatchObject(silent)
        expect(await run(async (plain, answer, time) => { if (time > 1) throw new Error('ssh: timed out'); const said = await answer(); await changes(plain, time); return said }), 'it answered before the change only').toMatchObject(silent)
        expect(await run(async (plain, answer, time) => {
            const said = await answer()
            if (time === 1) {
                expect(await plain.confirm('Office', 'Studio')).toMatchObject({ ok: true })
                await exchanged(plain)
            }
            return said
        }), 'in a group with another Mac since it answered').toMatchObject({ ...refused, message: expect.stringContaining('Office is in a group with Studio') })
    })
}
