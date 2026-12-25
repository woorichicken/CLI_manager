import { test, expect } from '@playwright/test'
import { Terminal } from '@xterm/headless'
import type { ILink, ILinkProvider } from '@xterm/xterm'
import { registerFilePathLinks } from '../../src/renderer/src/utils/filePathLinkProvider'

/**
 * T1551 (unit) — a path that goes on in the row below is one link, and rows that only follow each other stay apart.
 * The links main had before rows were joined are still there.
 */

const COLUMNS = 80
const LONG = '/Users/me/work/project/packages/desktop/renderer/components/panels/'
/** `  <a path>` that ends `spare` cells before the edge. */
const rowEndingWith = (name: string, spare: number): string => {
    const room = COLUMNS - spare - 2 - LONG.length - name.length
    return `  ${LONG}${'x'.repeat(room)}${name}`
}

async function linksAt(rows: string[], line: number, columns = COLUMNS): Promise<string[]> {
    const term = new Terminal({ cols: columns, rows: 60, allowProposedApi: true })
    await new Promise<void>((resolve) => term.write(rows.join('\r\n'), resolve))
    let provider: ILinkProvider | undefined
    registerFilePathLinks(
        { buffer: term.buffer, cols: columns, registerLinkProvider: (one: ILinkProvider) => ((provider = one), { dispose() {} }) } as unknown as Parameters<typeof registerFilePathLinks>[0],
        '/tmp'
    )
    let links: ILink[] = []
    provider!.provideLinks(line, (found) => (links = found ?? []))
    return links.map((link) => link.text)
}

for (const next of ['  and then the build', '  /Users/me/other/b.ts', '  src/b.ts', '  docs/b.md']) {
    test(`a whole path at the edge keeps its link above «${next.trim()}»`, async () => {
        const path = rowEndingWith('a.ts', 1)
        expect(await linksAt([path, next], 1)).toContain(path.trim())
    })
}

test('a word below a whole path is no part of its extension; the rest of one, with nothing after it, is', async () => {
    const path = rowEndingWith('config.js', 0)
    expect(await linksAt([path, '  on the server'], 1)).toEqual([path.trim()])
    expect(await linksAt([path, '  on'], 1)).toEqual([`${path.trim()}on`])
})

test('two whole paths, one a row, are two links', async () => {
    const path = rowEndingWith('a.ts', 1)
    expect(await linksAt([path, '  /Users/me/other/b.ts'], 2)).toContain('/Users/me/other/b.ts')
    expect(await linksAt([path, '  src/b.ts'], 2)).toContain('src/b.ts')
})

test('a list keeps a link in each row when the row above ends at the edge in a file of no known kind', async () => {
    const above = rowEndingWith('log.jsonl', 0)
    expect(await linksAt([above, '  /Users/me/other/b.ts'], 2)).toEqual(['/Users/me/other/b.ts'])
})

test('an extension, a line number or a name cut at the edge is read whole, from either row', async () => {
    for (const [upper, lower] of [['page.ts', 'x is new'], ['page.ts', ':42:7 is new'], ['page-', 'one.png is new'], ['한글-파', '일.pdf 를 봐요']]) {
        const row = rowEndingWith(upper, upper.startsWith('한') ? 3 : 0)
        const whole = row.trim() + lower.split(' ')[0]
        expect(await linksAt([row, `  ${lower}`], 1), whole).toEqual([whole])
        expect(await linksAt([row, `  ${lower}`], 2), whole).toEqual([whole])
    }
})

test('a path that begins behind a bracket or a letter is no link, for a picture and a Korean name too', async () => {
    for (const text of ['app/(site)/logo.png', '보고서(최종)/표.xlsx', '자료/사진.jpg', '~me/사진.jpg', 'my-app/assets/logo.png', '사진-src/a.png']) {
        expect(await linksAt([`열기 ${text} 확인`], 1), text).toEqual([])
    }
    expect(await linksAt(['(/tmp/사진.jpg) 「~/자료/표.xlsx」 (src/화면/a.png)'], 1)).toEqual(['src/화면/a.png', '/tmp/사진.jpg', '~/자료/표.xlsx'])
})

test('the end of a longer name is not the end of the path', async () => {
    expect(await linksAt(['tail /var/log/app.log.1 and src/a.ts.map'], 1)).toEqual([])
    expect(await linksAt(['see /var/log/app.log. Then src/a.ts, src/b.ts.'], 1)).toEqual(['src/a.ts', 'src/b.ts', '/var/log/app.log'])
})

test('a path inside an address is no link, one a bundler names in its own is', async () => {
    expect(await linksAt(['http://localhost:3000/_next/image?url=/assets/logo.png&w=64'], 1)).toEqual([])
    expect(await linksAt(['at Page (rsc://React/Server/webpack-internal:///(rsc)/./src/app/page.tsx?3:12:3)'], 1, 120)).toEqual(['./src/app/page.tsx'])
})

test('a long wrapped line has its links in every row, and none that starts where the reading was cut', async () => {
    const line = `${'word '.repeat(COLUMNS * 40 / 5)}see src/last.ts`
    expect(await linksAt([line], 41)).toEqual(['src/last.ts'])
    // the row above the first one read ends in «my-», the reading starts at «app/src/a.ts»
    const cut = `${'y'.repeat(COLUMNS * 5 - 3)}my-app/src/a.ts ${'word '.repeat(COLUMNS * 25 / 5)}`
    for (let row = 6; row < 32; row++) expect((await linksAt([cut], row)).filter((text) => text !== `${'y'.repeat(3)}my-app/src/a.ts`), `row ${row}`).toEqual([])
})
