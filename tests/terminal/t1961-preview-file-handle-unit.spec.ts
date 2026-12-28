import { test, expect } from '@playwright/test'
import fs from 'fs'
import fsPromises, { type FileHandle } from 'fs/promises'
import os from 'os'
import path from 'path'
import { DocPreviewTokens, openDocPreview, serveDocPreview } from '../../src/main/docPreview'
import { PluginPanelTokens, pluginPanelUrl, servePluginPanel } from '../../src/main/plugins/pluginPanel'

const PAGE_BYTES = 300 * 1024
const realOpen = fsPromises.open
let dir = ''
let opened: { handle: FileHandle; fd: number }[] = []

const isClosed = (fd: number): boolean => {
    try {
        fs.fstatSync(fd)
        return false
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EBADF'
    }
}

test.beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't1961-')))
    opened = []
    fsPromises.open = async (...args: Parameters<typeof realOpen>) => {
        const handle = await realOpen(...args)
        opened.push({ handle, fd: handle.fd })
        return handle
    }
})

test.afterEach(async () => {
    fsPromises.open = realOpen
    for (const { handle, fd } of opened) if (!isClosed(fd)) await handle.close()
    fs.rmSync(dir, { recursive: true, force: true })
})

const documentPage = async (): Promise<() => Promise<Response>> => {
    const home = path.join(dir, 'home')
    const page = path.join(home, 'work', 'page.html')
    fs.mkdirSync(path.dirname(page), { recursive: true })
    fs.writeFileSync(page, 'A'.repeat(PAGE_BYTES))
    const tokens = new DocPreviewTokens()
    const result = await openDocPreview(page, tokens, home)
    if (result.status !== 'ok') throw new Error(result.reason)
    return () => serveDocPreview(result.url, 'GET', tokens)
}

const pluginPage = async (): Promise<() => Promise<Response>> => {
    fs.writeFileSync(path.join(dir, 'panel.html'), 'A'.repeat(PAGE_BYTES))
    const tokens = new PluginPanelTokens()
    const url = pluginPanelUrl(tokens.mint({ pluginId: 'demo', root: dir, entry: 'panel.html', network: [] }))
    return () => servePluginPanel(url, 'GET', tokens)
}

for (const [name, page] of [['document', documentPage], ['plugin panel', pluginPage]] as const) {
    test(`T1961 ${name}: the file is closed when the page is dropped before it is read`, async () => {
        const serve = await page()
        opened = []
        await (await serve()).body!.cancel()
        expect(opened).toHaveLength(1)
        await expect.poll(() => isClosed(opened[0].fd)).toBe(true)
    })

    test(`T1961 ${name}: the file is closed when the page is dropped halfway`, async () => {
        const serve = await page()
        opened = []
        const reader = (await serve()).body!.getReader()
        await reader.read()
        await reader.read()
        await reader.cancel()
        await expect.poll(() => isClosed(opened[0].fd)).toBe(true)
    })

    test(`T1961 ${name}: a page read to the end is whole and its file is closed`, async () => {
        const serve = await page()
        opened = []
        const text = await (await serve()).text()
        expect(text.endsWith('A'.repeat(PAGE_BYTES))).toBe(true)
        await expect.poll(() => isClosed(opened[0].fd)).toBe(true)
    })
}
