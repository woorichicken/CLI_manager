import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { groupAlias } from '../../src/shared/macGroup'
import { AddMac } from '../../src/main/group/AddMac'
import { groupSshArgs } from '../../src/main/group/groupFiles'
import { GroupSshNet } from './fixtures/group-ssh-net'
import { ownLogin, sshRun } from './fixtures/ssh-box'

/**
 * T1502 — a Mac that was taken out while nothing reached it still says it is in the group. «Add a Mac» takes it in again
 * at its new address (decision 0035); one that is in a group of its own is refused as before. Real ssh, no Electron.
 */

let net: GroupSshNet
test.beforeEach(() => { net = new GroupSshNet() })
test.afterEach(() => net.close())

/** «Add a Mac» on `on`, wired as the app does it. */
function addMac(on: string, to: string): AddMac {
    const { group, box } = net.macs.get(on)!
    const there = net.macs.get(to)!
    return new AddMac({
        sshBinary: box.ssh, controlDir: box.controlDir, dir: box.groupDir, knownHosts: path.join(box.home, '.ssh', 'known_hosts'), spawnPty: () => { throw new Error('its key lets this Mac in') },
        ask: async () => JSON.parse(JSON.stringify(there.group.info())), isOpen: async () => true, waitsForSignIn: (id) => group.waitsForSignIn(id), signedInAgain: (id, hostKey, door, own) => group.signedInAgain(id, hostKey, door, own),
        cannotAdd: () => group.cannotAdd(), leftOut: () => group.leftOut(), isInAnotherGroup: (id: string, theirs: Parameters<typeof group.isInAnotherGroup>[1]) => group.isInAnotherGroup(id, theirs), me: () => net.catalog(on).me,
        macs: () => group.members().map((id) => ({ id, name: id, off: false })), confirm: (added) => group.confirm([], added), onData: () => undefined, onSignedIn: () => undefined
    })
}
const opens = (from: string, to: string): string => {
    const alias = groupAlias(net.id(to))
    return sshRun(net.macs.get(from)!.box, [...groupSshArgs(alias, net.macs.get(from)!.box.groupDir), alias, 'echo in']).text
}
const lines = (name: string): number => {
    const { keysFile } = net.macs.get(name)!.box
    return fs.existsSync(keysFile) ? fs.readFileSync(keysFile, 'utf8').split('climanager-group:').length - 1 : 0
}

for (const names of [['Book', 'Studio'], ['Book', 'Office', 'Studio']]) {
    test(`taken out while it was away, and added again: it is a member with working logins (${names.length} Macs)`, async () => {
        test.setTimeout(120_000)
        for (const name of names) await net.add(name)
        for (const from of names) for (const to of names) if (from !== to) net.own(from, to)
        await net.round(3)
        const { group } = net.macs.get('Book')!
        expect(await group.confirm(names.slice(1).map((name) => net.id(name)))).toEqual({ ok: true })
        await net.round(3)
        const studio = net.macs.get('Studio')!
        studio.sim.down = true
        await net.round(1)
        expect(group.remove(net.id('Studio'))).toEqual({ ok: true })
        await net.round(3)
        expect(studio.group.members(), 'it has not heard').toHaveLength(names.length)

        studio.sim.down = false
        ownLogin(net.macs.get('Book')!.box, studio.box, { alias: 'studio-moved' })
        const adding = addMac('Book', 'Studio')
        expect(await adding.start('studio-moved')).toMatchObject({ step: 'confirm', plan: { name: 'Studio' } })
        expect(await adding.confirm()).toEqual({ ok: true })
        await net.round(12)
        for (const name of names) expect(net.macs.get(name)!.group.members(), name).toHaveLength(names.length)
        for (const name of names.slice(0, -1)) {
            expect(opens(name, 'Studio'), `${name} into Studio`).toBe('in')
            expect(opens('Studio', name), `Studio into ${name}`).toBe('in')
        }
        expect(lines('Studio')).toBe(names.length - 1)
    })
}

test('a Mac in a group with others is refused as before, and nothing is changed', async () => {
    test.setTimeout(60_000)
    for (const name of ['Book', 'Studio', 'Other']) await net.add(name)
    for (const [from, to] of [['Studio', 'Other'], ['Other', 'Studio']]) net.own(from, to)
    await net.round(3)
    expect(await net.macs.get('Studio')!.group.confirm([net.id('Other')])).toEqual({ ok: true })
    await net.round(2)
    ownLogin(net.macs.get('Book')!.box, net.macs.get('Studio')!.box, { alias: 'studio-moved' })
    expect(await addMac('Book', 'Studio').start('studio-moved')).toEqual({ step: 'error', message: 'Studio is in a group with Other. Take it out there first.' })
    expect(net.macs.get('Book')!.group.group).toBeNull()
})
