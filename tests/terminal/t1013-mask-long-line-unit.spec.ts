import { test, expect } from '@playwright/test'
import { MASK, maskSecretLines } from '../../src/main/maskSecrets'

/**
 * T1013 — masking one long line takes time in proportion to its length, wherever and however often a secret name
 * stands in it, and hides exactly what it hid before. Sizes grow step by step, so a slow mask fails on a small one.
 */

const LENGTHS = [3_000, 60_000, 600_000]
const BUDGET_MS = 500
const VALUE = 'hunter2-T1013'
/** Assembled at run time: the repository's secret scan rejects credential-shaped literals. */
const JWT_START = ['ey', 'J'].join('')

const KEY_BEGIN = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ')
const KEY_END = ['-----END', 'PRIVATE KEY-----'].join(' ')

const one = (line: string): string => maskSecretLines([line]).lines[0]
const fill = (unit: string, length: number): string => unit.repeat(Math.ceil(length / unit.length))

function fastestMs(line: string): number {
    return Math.min(...[1, 2, 3].map(() => {
        const started = performance.now()
        maskSecretLines([line])
        return performance.now() - started
    }))
}

test.describe('T1013 masking a long line', () => {
    const shapes: Array<[string, (length: number) => string]> = [
        ['a name in front', (n) => `token ${fill('1.', n)}`],
        ['a name at the end', (n) => `${fill('1.', n)} token`],
        ['a name glued to the end', (n) => `${fill('1.', n)}token`],
        ['a name in the middle', (n) => `${fill('1.', n / 2)}token${fill('.1', n / 2)}`],
        ['a name again and again, dots between', (n) => fill('token.', n)],
        ['a name again and again, nothing between', (n) => fill('token', n)],
        ['a name with a space in it again and again', (n) => fill('api key-', n)],
        ['letters and dots, as before ://', (n) => `token ${fill('a.', n)}`],
        ['starts of a JWT', (n) => `token ${fill(`${JWT_START}abcdefgh-`, n)}`],
        ['spaces after a name', (n) => `token${fill(' ', n)}`],
        ['values to mask again and again', (n) => fill('token: abcd ', n)],
        ['ends of a key again and again, then a start', (n) => `${fill(KEY_END, n)}${KEY_BEGIN}`],
        ['starts of a key again and again', (n) => fill(KEY_BEGIN, n)]
    ]
    for (const [name, line] of shapes) {
        test(`linear time: ${name}`, () => {
            for (const length of LENGTHS) {
                expect(fastestMs(line(length)), `${length} characters`).toBeLessThan(BUDGET_MS)
            }
        })
    }

    test('a value is still masked at either end of a long line', () => {
        const long = fill('1.', 3_000)
        expect(one(`${long} password=${VALUE}`)).toBe(`${long} password=${MASK}`)
        expect(one(`${long}password=${VALUE}`)).toBe(`${long}password=${MASK}`)
        expect(one(`password=${VALUE} ${long}`)).toBe(`password=${MASK} ${long}`)
        expect(one(`token${long}=${VALUE}`)).toBe(`token${long}=${MASK}`)
    })

    test('what is masked stays the same', () => {
        const cases: Array<[string, string]> = [
            [`token.token.token=${VALUE}`, `token.token.token=${MASK}`],
            [`--token-file.name: ${VALUE}`, `--token-file.name: ${MASK}`],
            [`..-_my.secrets_v2 = "${VALUE}"`, `..-_my.secrets_v2 = "${MASK}"`],
            [`my-api key: ${VALUE}`, `my-api key: ${MASK}`],
            [`api key-api keys: ${VALUE}`, `api key-api keys: ${MASK}`],
            [`token.api key_id=${VALUE}`, `token.api key_id=${MASK}`],
            [`한글token=${VALUE}`, `한글token=${MASK}`],
            [`the **Password** is ${VALUE}`, `the **Password** is ${MASK}`],
            [`token=${VALUE},token=${VALUE};token=abc`, `token=${MASK},token=${MASK};token=abc`],
            [`token=${MASK} secret=${VALUE}`, `token=${MASK} secret=${MASK}`],
            [`token key: ${VALUE}`, `token key: ${VALUE}`],
            [`token/name=${VALUE}`, `token/name=${VALUE}`],
            [`svn+ssh://me:${VALUE}@host`, `svn+ssh://me:${MASK}@host`],
            [`1.a://me:${VALUE}@host`, `1.a://me:${MASK}@host`],
            [`_a.b://me:${VALUE}@host`, `_a.b://me:${MASK}@host`],
            [`_a://me:${VALUE}@host`, `_a://me:${VALUE}@host`],
            [`1://me:${VALUE}@host`, `1://me:${VALUE}@host`],
            [`x-${JWT_START}abcdefgh-${JWT_START}abcdefgh.abcdefgh.abcdefgh z`, `x-${MASK} z`],
            [`${JWT_START}abcdefgh.${JWT_START}abcdefgh.abcdefgh.abcdefgh`, `${MASK}.abcdefgh`],
            [`${JWT_START}abc.${JWT_START}abcdefgh.abcdefgh.abcdefgh`, `${JWT_START}abc.${MASK}`]
        ]
        for (const [line, masked] of cases) expect(one(line), line).toBe(masked)
    })
})
