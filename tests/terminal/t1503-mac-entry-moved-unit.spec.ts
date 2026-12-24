import { test, expect } from '@playwright/test'
import { GroupSshNet } from './fixtures/group-ssh-net'

/**
 * T1503 — a Remote hosts entry whose address the person changed is no longer the Mac that answered at the old one: taking
 * that Mac out of the group (decision 0035) leaves the entry, and nothing is told to the machine that is there now.
 */

let net: GroupSshNet
test.beforeEach(async () => {
    net = new GroupSshNet()
    for (const name of ['Book', 'Office', 'Studio']) await net.add(name)
    for (const [from, to] of [['Book', 'Office'], ['Office', 'Book'], ['Book', 'Studio'], ['Studio', 'Book'], ['Office', 'Studio'], ['Studio', 'Office']]) net.own(from, to, { defaultCwd: '~/proj' })
    await net.round(3)
    expect(await net.macs.get('Book')!.group.confirm([net.id('Office'), net.id('Studio')])).toEqual({ ok: true })
    await net.round(3)
})
test.afterEach(() => net.close())
const listed = (): string[] => net.macs.get('Book')!.hosts.list().map((host) => `${host.name}=${host.target}`).sort()
const move = (target: string): void => {
    const { hosts } = net.macs.get('Book')!
    hosts.update(hosts.list().find((host) => host.name === 'Office')!.id, { target })
}

for (const when of ['at the next look', 'at once', 'and the app was started again']) {
    test(`its address was changed to a machine that does not answer (${when}): the entry stays when the old Mac is taken out`, async () => {
        test.setTimeout(90_000)
        const office = net.id('Office')
        const { group } = net.macs.get('Book')!
        move('linux-box')
        if (when === 'at the next look') await net.round(1)
        if (when === 'at once') net.catalog('Book').hostsChanged()
        if (when === 'and the app was started again') net.net.restart('Book')
        if (when === 'and the app was started again') net.catalog('Book').hostsChanged()
        expect(group.members()).toContain(office)
        expect(group.removePlan(office)).toMatchObject({ names: 0, off: true })
        expect(group.remove(office)).toEqual({ ok: true })
        await net.round(4)
        expect(listed()).toEqual(['Office=linux-box', 'Studio=Studio'])
        expect(net.macs.get('Book')!.hosts.list().find((host) => host.name === 'Office')!.defaultCwd).toBe('~/proj')
        // it has no way there from here, and hears from the other member
        expect(net.macs.get('Office')!.group.group).toBeNull()
        expect(net.macs.get('Studio')!.group.members()).toHaveLength(2)
    })
}

test('an entry that was not changed goes with its Mac, also when that Mac is off; one changed to the same Mac is found again', async () => {
    test.setTimeout(90_000)
    const { group } = net.macs.get('Book')!
    const studio = net.id('Studio')
    net.macs.get('Studio')!.sim.down = true
    await net.round(1)
    expect(group.remove(studio)).toEqual({ ok: true })
    await net.round(2)
    expect(listed()).toEqual(['Office=Office'])
    const { hosts } = net.macs.get('Book')!
    hosts.update(hosts.list()[0].id, { name: 'Desk' })
    await net.round(2)
    expect(group.view().macs!.find((mac) => mac.id === net.id('Office'))).toMatchObject({ name: 'Desk', off: null })
})
