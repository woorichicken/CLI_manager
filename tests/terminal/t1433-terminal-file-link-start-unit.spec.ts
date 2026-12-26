import { test, expect } from '@playwright/test'
import { Terminal } from '@xterm/headless'
import type { ILink, ILinkProvider } from '@xterm/xterm'
import { registerFilePathLinks } from '../../src/renderer/src/utils/filePathLinkProvider'

/**
 * T1433 (unit) — ⌘-click on a path in the terminal asks for the path printed there or for none: never for the tail of a
 * longer one, which can name another file (`../shared/types.ts` asked for `./shared/types.ts`).
 */

const CWD = '/repo/packages/web'

async function asked(text: string): Promise<string[]> {
    const term = new Terminal({ cols: 120, rows: 5, allowProposedApi: true })
    await new Promise<void>((resolve) => term.write(text, resolve))
    const opened: string[] = []
    const scope = globalThis as unknown as { window?: unknown }
    const before = scope.window
    scope.window = { api: { openTerminalFileLink: async (file: string) => (opened.push(file), { success: true }) } }
    try {
        let provider: ILinkProvider | undefined
        registerFilePathLinks(
            { buffer: term.buffer, registerLinkProvider: (one: ILinkProvider) => ((provider = one), { dispose() {} }) } as unknown as Parameters<typeof registerFilePathLinks>[0],
            CWD
        )
        let links: ILink[] = []
        provider!.provideLinks(1, (found) => (links = found ?? []))
        for (const link of links) link.activate({ metaKey: true, ctrlKey: false } as MouseEvent, link.text)
    } finally {
        scope.window = before
    }
    return opened
}

for (const file of ['../shared/types.ts', '../../src/index.ts', 'my-app/src/main.ts', 'app/(site)/page.tsx', '~/src/app.ts', '/Users/me/자료/src/app.ts']) {
    test(`${file} asks for itself or for nothing`, async () => {
        expect([[], [file]]).toContainEqual(await asked(`Edited ${file} now`))
    })
}

test('a path under what stands for the project folder is still a link', async () => {
    expect(await asked('at Page (webpack-internal:///(rsc)/./src/app/page.tsx:12:3)')).toEqual(['./src/app/page.tsx'])
    expect(await asked('webpack:///./src/a.ts')).toEqual(['./src/a.ts'])
    expect(await asked('at Page ([project]/src/app/page.tsx:12:3)')).toEqual(['/src/app/page.tsx'])
    expect(await asked('sh $(pwd)/scripts/a.sh && sh ${PWD}/scripts/b.sh')).toEqual(['/scripts/a.sh', '/scripts/b.sh'])
})

test('the paths it knew are still links', async () => {
    expect(await asked('src/a.ts:3 and ./b.ts and (lib/c.ts) and /etc/d.sh')).toEqual(['src/a.ts', './b.ts', 'lib/c.ts', '/etc/d.sh'])
    expect(await asked('https://example.com/src/a.ts')).toEqual([])
})
