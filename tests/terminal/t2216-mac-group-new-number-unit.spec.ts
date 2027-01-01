import { test, expect } from '@playwright/test'
import { eachHasTheOther, type GroupData, type GroupRow } from '../../src/shared/macGroup'
import { GroupNet } from './fixtures/group-net'

/**
 * T2216 — The same Macs confirmed on two of them, each while the other was off, become one group also when one of the two
 * has another id by the time they meet (its list of Macs was lost or put back). Found by T1573 (seed 514852141): each side
 * went on with its own group for good, and My Macs on one of them lacked a Mac.
 */

for (const macs of [['Desk', 'Book'], ['Desk', 'Book', 'Office']]) for (const first of ['Desk', 'Book']) {
    test(`T2216 ${macs.length} Macs confirmed on two of them, one under a new id since, ${first} back first: one group`, async () => {
        const net = new GroupNet()
        const down = (names: string[], isDown: boolean): void => { for (const name of names) net.macs.get(name)!.sim.down = isDown }
        const others = (name: string): string[] => macs.filter((mac) => mac !== name)
        try {
            for (const mac of macs) net.add(mac)
            net.linkAll(...macs)
            await net.round(2)
            down(['Book'], true)
            await net.round(2)
            expect(await net.confirm('Desk', ...others('Desk'))).toEqual({ ok: true })
            await net.round(3)
            down(macs, true)
            down(['Book'], false)
            await net.round(3)
            expect(await net.confirm('Book', ...others('Book'))).toEqual({ ok: true })
            const before = net.id('Book')
            await net.restart('Book', { lose: true })
            expect(net.id('Book')).not.toBe(before)
            await net.round(2)
            down([first], false)
            await net.round(2)
            down(macs, false)
            await net.round(20)
            for (const mac of macs) {
                expect(net.members(mac), mac).toEqual([...macs].sort())
                expect(net.view(mac).macs!.map(({ id, otherGroup }) => ({ id, otherGroup })).sort((a, b) => (a.id < b.id ? -1 : 1)), mac)
                    .toEqual(others(mac).map((other) => ({ id: net.id(other), otherGroup: null })).sort((a, b) => (a.id < b.id ? -1 : 1)))
                expect(net.view(mac).candidates, mac).toEqual([])
            }
            expect(new Set(macs.map((mac) => net.macs.get(mac)!.group.group!.id)).size).toBe(1)
        } finally {
            net.close()
        }
    })
}

test('T2216 a new id counts only by the row that says so: no other Mac stands in for a member', () => {
    const row = (id: string, more: Partial<GroupRow> = {}): GroupRow => ({ id, name: id, version: 1, at: 1, by: 'desk', ...more })
    const group = (id: string, ...rows: GroupRow[]): GroupData => ({ id, rows })
    const desk = group('a', row('desk'), row('book'))
    const moved = row('book', { version: 2, removed: true, now: 'book-2' })
    expect(eachHasTheOther(desk, 'desk', group('b', row('desk'), moved, row('book-2')), 'book-2')).toBe(true)
    expect(eachHasTheOther(group('b', row('desk'), moved, row('book-2')), 'book-2', desk, 'desk')).toBe(true)
    expect(eachHasTheOther(desk, 'desk', group('b', row('desk'), row('book-2')), 'book-2')).toBe(false)
    expect(eachHasTheOther(desk, 'desk', group('b', row('desk'), row('book', { version: 2, removed: true }), row('book-2')), 'book-2')).toBe(false)
    expect(eachHasTheOther(desk, 'desk', group('b', moved, row('book-2'), row('office')), 'book-2')).toBe(false)
    expect(eachHasTheOther(group('a', row('desk'), row('book', { removed: true })), 'desk', group('b', row('desk'), moved, row('book-2')), 'book-2')).toBe(false)
})
