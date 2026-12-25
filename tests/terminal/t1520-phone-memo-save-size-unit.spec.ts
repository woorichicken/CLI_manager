import { test, expect } from '@playwright/test'
import { memoSaveFitsKeepalive } from '../../src/renderer/src/phone/PhoneMemoPanel'

/**
 * T1520 — which of the phone's memo saves go with `keepalive`, unit. A browser refuses such a request when its body
 * is over 64 KB, counted in bytes: a long Korean memo was sent with it and never left the phone.
 */

const BROWSER_LIMIT_BYTES = 64 * 1024
const saveOf = (page: string): string => JSON.stringify({ pages: [page], revision: 'f'.repeat(32) })

test('T1520 no save that a browser would refuse goes with keepalive, whatever it is written in', () => {
    for (const letter of ['a', 'é', '가', '🙂']) {
        for (let letters = 1_000; letters <= 70_000; letters += 1_000) {
            const body = saveOf(letter.repeat(letters))
            if (memoSaveFitsKeepalive(body)) expect(Buffer.byteLength(body), `${letters} × ${letter}`).toBeLessThanOrEqual(BROWSER_LIMIT_BYTES)
        }
    }
})

test('T1520 a memo of the usual length still goes with it', () => {
    expect(memoSaveFitsKeepalive(saveOf(''))).toBe(true)
    expect(memoSaveFitsKeepalive(saveOf('a'.repeat(50_000)))).toBe(true)
    expect(memoSaveFitsKeepalive(saveOf('가'.repeat(15_000)))).toBe(true)
})
