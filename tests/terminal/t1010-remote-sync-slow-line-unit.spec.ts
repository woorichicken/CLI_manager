import { test, expect } from '@playwright/test'
import { appendFileSync, readFileSync, writeFileSync } from 'fs'
import { line, slowHost } from './fixtures/slow-host'

/**
 * T1010 — remote Chat copies over a slow line with many sessions on one host (2026-12-24: 48 sessions at 1.2 MB/s never
 * got past the first request). The ssh here passes the host's answer on at a given speed. Electron-less.
 */

const MB = 1024 * 1024

for (const python of [true, false]) {
    const how = python ? 'python' : 'no python on the host'

    test(`T1010 a slow line moves on with every request, the watched session first (${how})`, async () => {
        test.setTimeout(60_000)
        const host = slowHost(24, MB, python)
        const last = host.ids.length - 1
        const remote = host.start(host.ids[last])
        try {
            // one request for everything would take 24 s: past the 20 s an ssh may be silent or, before, take in all
            host.speed({ bytesPerSecond: MB })
            remote.start()
            await expect.poll(() => host.same(remote, last), { timeout: 8_000, intervals: [50] }).toBe(true)
            appendFileSync(host.transcript(last), line(last, 9_999, 300))
            await expect.poll(() => host.same(remote, last), { timeout: 6_000, intervals: [50] }).toBe(true)
            const before = host.copied(remote)
            await expect.poll(() => host.copied(remote), { timeout: 6_000, intervals: [50] }).toBeGreaterThan(before + MB)
        } finally {
            remote.stop()
            await host.remove()
        }
    })

    test(`T1010 a short session is not held behind the others' long backlog (${how})`, async () => {
        test.setTimeout(60_000)
        const host = slowHost(4, 6 * MB, python)
        writeFileSync(host.transcript(3), line(3, 0, 100))
        const remote = host.start()
        try {
            host.speed({ bytesPerSecond: 2 * MB })
            remote.start()
            await expect.poll(() => host.same(remote, 3), { timeout: 20_000, intervals: [50] }).toBe(true)
            host.speed({ bytesPerSecond: MB / 2 })
            appendFileSync(host.transcript(3), line(3, 1, 100))
            await expect.poll(() => host.same(remote, 3), { timeout: 8_000, intervals: [50] }).toBe(true)
            expect(host.same(remote, 2)).toBe(false)
        } finally {
            remote.stop()
            await host.remove()
        }
    })

    test(`T1010 what came whole before the line was cut is kept (${how})`, async () => {
        const host = slowHost(3, MB / 4, python)
        const remote = host.start()
        try {
            host.speed({ bytesPerSecond: 100 * MB, cutAfter: 600 * 1024 })
            await remote.tick()
            expect([0, 1, 2].map((n) => host.same(remote, n))).toEqual([true, true, false])
            await expect.poll(async () => { await remote.tick(); return host.same(remote, 2) }).toBe(true)
        } finally {
            await host.remove()
        }
    })

    test(`T1010 after a restart the copies go on from where they were, and one that is no longer the start of its file begins again (${how})`, async () => {
        const host = slowHost(5, MB / 2, python)
        const first = host.start()
        try {
            host.speed({ bytesPerSecond: 100 * MB })
            await expect.poll(async () => { await first.tick(); return host.ids.every((_, n) => host.same(first, n)) },
                { timeout: 15_000, message: 'the first copies, on a busy Mac too' }).toBe(true)
            const before = host.receivedBytes()
            appendFileSync(host.transcript(0), line(0, 9_999, 300))
            const whole = readFileSync(host.transcript(2), 'utf8')
            const again = host.start()
            host.ids.forEach((id, n) => again.remember(id, host.conversation(n)))
            await again.tick()
            expect(host.same(again, 0), 'new lines').toBe(true)
            expect(host.same(again, 1), 'nothing new').toBe(true)
            expect(host.receivedBytes() - before, 'only the ends came').toBeLessThan(64 * 1024)

            // written anew while this app was away: longer, as long, and shorter by less than what is compared
            writeFileSync(host.transcript(2), Array.from({ length: 80 }, (_, i) => line(2, i + 5, 8192)).join(''))
            writeFileSync(host.transcript(3), readFileSync(host.transcript(3), 'utf8').slice(0, -3000) + '#'.repeat(3000))
            writeFileSync(host.transcript(4), readFileSync(host.transcript(4), 'utf8').slice(0, -100))
            const third = host.start()
            host.ids.forEach((id, n) => third.remember(id, host.conversation(n)))
            await third.tick()
            expect(readFileSync(third.copyPath(host.ids[2]), 'utf8'), 'never two files in one copy').toBe(whole)
            await expect.poll(async () => { await third.tick(); return host.ids.every((_, n) => host.same(third, n)) }).toBe(true)
        } finally {
            await host.remove()
        }
    })
}
