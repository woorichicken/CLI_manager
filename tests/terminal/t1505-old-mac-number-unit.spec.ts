import { test, expect } from '@playwright/test'
import { CatalogNet, sessionRows } from './fixtures/host-catalog-net'
import type { HostCatalogState } from '../../src/shared/hostCatalog'

/**
 * T1505 — a Mac answers where another one did before (decision 0030). Under the old one's name it is that Mac after its
 * store was lost, and the old number goes, or it is a second Mac of that name, and the first one is still shown. Only a
 * session both list tells which.
 */

let net: CatalogNet
test.beforeEach(() => { net = new CatalogNet() })
test.afterEach(() => { net.close() })

const rounds = async (count: number): Promise<void> => { for (let i = 0; i < count; i += 1) await net.round() }
const ids = (host: HostCatalogState['hosts'][number] | undefined): string[] | undefined => host?.rows.map((row) => row.id).sort()
const shown = (viewer: string): { listed: string[] | undefined; passedOn: Array<string[] | undefined> } => {
    const { hosts } = net.macs.get(viewer)!.catalog.state()
    return { listed: ids(hosts.find((host) => !host.passedOn)), passedOn: hosts.filter((host) => host.passedOn).map(ids) }
}

/** `b` lists the address «a»; from the returned call on, a second Mac that is called «a» too answers there. */
async function addressOfA(rows: { x: number }): Promise<() => void> {
    net.extras = (mac) => (mac.name === 'x' ? { macName: () => 'a' } : {})
    net.add('b')
    net.add('a', { rows: sessionRows('a', 2) })
    net.add('x', { rows: sessionRows('x', rows.x) })
    net.link('b', 'a')
    net.link('x', 'a')
    await rounds(3)
    expect(shown('b').listed).toEqual(['a-s0000', 'a-s0001'])
    const reach = net.exchange.bind(net)
    let moved = false
    net.exchange = (from, host, request) => reach(from, moved && from.name === 'b' ? { ...host, target: 'x' } : host, request)
    return () => { moved = true }
}

test('T1505 the address leads to another Mac of the same name: the one that sleeps is still shown', async () => {
    const move = await addressOfA({ x: 3 })
    net.macs.get('a')!.down = true
    move()
    await rounds(6)
    expect(shown('b')).toEqual({ listed: ['x-s0000', 'x-s0001', 'x-s0002'], passedOn: [['a-s0000', 'a-s0001']] })
})

test('T1505 that other Mac lists no session yet: the one that sleeps is still shown', async () => {
    const move = await addressOfA({ x: 0 })
    net.macs.get('a')!.down = true
    move()
    await rounds(6)
    expect(shown('b')).toEqual({ listed: [], passedOn: [['a-s0000', 'a-s0001']] })
})

test('T1505 a Mac whose store was lost lists its sessions only later: its old number goes then', async () => {
    const a = net.add('a', { rows: sessionRows('a', 2) })
    net.add('b')
    net.add('c')
    net.link('b', 'a')
    net.link('c', 'a')
    net.link('b', 'c')
    net.link('c', 'b')
    await rounds(3)
    const { rows } = a
    a.rows = []
    net.restart('a', { lose: true })
    await rounds(3)
    a.rows = rows.slice(1)
    await rounds(4)
    for (const viewer of ['b', 'c']) {
        const { hosts } = net.macs.get(viewer)!.catalog.state()
        expect(hosts.filter((host) => host.name === 'a').map(ids), viewer).toEqual([['a-s0001']])
    }
})
