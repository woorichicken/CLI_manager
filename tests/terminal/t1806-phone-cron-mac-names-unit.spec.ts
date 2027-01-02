import { expect, test } from '@playwright/test'
import type { HostCatalog } from '../../src/main/HostCatalog'
import { phoneOwnerMac } from '../../src/main/phone/phoneInboxRows'
import { jobGroups } from '../../src/renderer/src/phone/phoneJobsView'
import type { PhoneJob } from '../../src/shared/phoneJobs'
import { CatalogNet, sharedItems } from './fixtures/host-catalog-net'

let net: CatalogNet
test.beforeEach(() => { net = new CatalogNet() })
test.afterEach(() => net.close())

const catalog = (name: string) => net.macs.get(name)!.catalog as HostCatalog
const id = (name: string) => catalog(name).me.id
function phone(name: string) {
    const here = catalog('Here')
    const owner = here.otherMacs().find((mac) => mac.id === id(name))!
    return phoneOwnerMac(owner, here.state().hosts, [])
}

for (const alias of [false, true]) {
    test(`T1806 moving ${alias ? 'the first of two aliases' : 'the only entry'} cannot rename the old Mac's jobs`, async () => {
        const here = net.add('Here')
        net.add('West', { items: sharedItems('West', { crons: 1, items: 0 }) })
        const east = net.add('East', { items: sharedItems('East', { crons: 1, items: 0 }) })
        net.link('Here', 'West')
        here.hosts[0].name = 'Workshop'
        if (alias) {
            net.link('Here', 'Backup')
            const exchange = net.exchange.bind(net)
            net.exchange = (from, host, request) => exchange(from, host.target === 'Backup' ? { ...host, target: 'West' } : host, request)
            net.macOf = (target) => net.macs.get(target === 'Backup' ? 'West' : target)
        }
        await net.round()
        await net.round()
        const local = catalog('Here')
        const owners = () => local.items('cron').map((entry) => entry.owner)
        expect(owners()).toEqual([id('West')])
        expect(phone('West').name).toBe('Workshop')

        east.down = true
        here.hosts[0] = { ...here.hosts[0], target: 'East', name: 'Studio' }
        const expected = alias ? 'Backup' : 'West'
        expect(phone('West')).toMatchObject({ name: expected, reachable: alias })
        await net.round()
        expect(owners()).toEqual([id('West')])
        expect(phone('West')).toMatchObject({ name: expected, reachable: alias, why: expect.stringContaining(expected) })
        expect(local.nameOf(id('West'))).toBe(expected)

        east.down = false
        await net.round()
        await net.round()
        expect(owners().sort()).toEqual((alias ? [id('West'), id('East')] : [id('East')]).sort())
        if (alias) expect(phone('West').name).toBe('Backup')
        expect(phone('East')).toMatchObject({ name: 'Studio', reachable: true })
        expect(local.nameOf(id('East'))).toBe('Studio')
    })
}

test('T1806 renaming an entry takes effect before another reply, even offline', async () => {
    const here = net.add('Here')
    const west = net.add('West')
    net.link('Here', 'West')
    await net.round()
    west.down = true
    await net.round()
    here.hosts[0].name = 'Workshop'
    expect(phone('West')).toMatchObject({ name: 'Workshop', reachable: false })
    expect(catalog('Here').nameOf(id('West'))).toBe('Workshop')
})

test('T1806 an indirect Mac keeps its own name and groups stay separate even with matching names', async () => {
    net.extras = (mac) => ({ macName: () => mac.name === 'West' || mac.name === 'East' ? 'Node' : mac.name })
    const here = net.add('Here')
    for (const name of ['West', 'East', 'Studio']) net.add(name)
    net.link('Here', 'West')
    net.link('Here', 'East')
    net.link('East', 'Studio')
    here.hosts[0].name = 'Office'
    here.hosts[1].name = 'Studio'
    for (let i = 0; i < 3; i++) await net.round()
    expect(catalog('Here').hostsOf(id('Studio'))).toEqual([])
    expect(catalog('Here').nameOf(id('Studio'))).toBe('Studio')
    const jobs = ['West', 'East', 'Studio'].map((name): PhoneJob => ({
        id: 'daily', name: 'Daily', about: null, mac: { ...phone(name), readOnly: null },
        enabled: false, schedule: '0 8 * * *', mode: 'new', runs: 'agent', tidy: false, nextRunAt: null, lastRun: null, problem: null
    }))
    expect(jobGroups(jobs, 'Here').map(({ key, title }) => [key, title])).toEqual([
        [id('West'), 'Office'], [id('East'), 'Studio'], [id('Studio'), 'Studio']
    ])
})
