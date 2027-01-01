import { expect, test } from '@playwright/test'
import { OtherMacResources } from '../../src/main/resources/otherMacs'
import { newerVersion, readAppVersion } from '../../src/shared/appVersion'

/** T2252 — versions as other Macs say them, and which of them is behind. Electron-less. */

test('T2252 only the newest counts, by number and not by letter', () => {
    expect(newerVersion('1.9.0', ['1.9.0', '1.73.0', '1.10.2'])).toBe('1.73.0')
    expect(newerVersion('1.73.0', ['1.73.0', '1.72.9'])).toBeNull()
    expect(newerVersion('2.0.0', ['1.99.99', '2.0.0'])).toBeNull()
    expect(newerVersion('1.73.0', [])).toBeNull()
    expect(newerVersion('1.73.0-beta.1', ['1.73.0'])).toBeNull()
})

test('T2252 what is not a version is not shown as one', () => {
    for (const odd of [null, undefined, 173, '', '1.73', 'latest', '1.73.0 <b>', `1.73.${'0'.repeat(40)}`]) expect(readAppVersion(odd)).toBeNull()
    expect(readAppVersion('v1.73.0')).toBe('1.73.0')
})

test('T2252 another Mac is asked for its health, which every version answers', async () => {
    const asked: string[] = []
    const of = (answer: unknown) => new OtherMacResources({ nameOf: () => 'Mini', read: async (macId, path) => { asked.push(`${macId} ${path}`); return answer as never } }).appVersion('mini')
    expect(await of({ ok: true, body: { ok: true, version: '1.50.0' } })).toBe('1.50.0')
    expect(asked).toEqual(['mini /v1/health'])
    expect(await of({ ok: true, body: { ok: true } })).toBeNull()
    expect(await of({ ok: true, body: 'hello' })).toBeNull()
    expect(await of({ ok: false, message: 'off' })).toBeNull()
})
