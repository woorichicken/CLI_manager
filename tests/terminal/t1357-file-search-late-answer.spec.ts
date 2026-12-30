import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1357 — File search shows, and Enter opens, what the words in the box found. A search of a big folder can take
 * seconds: its answer, come after the next one's, must not take its place.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { FileSearch } from '@r/components/FileSearch'

const waiting = new Map<string, () => void>()
const asked: string[] = []
const opened: string[] = []
const ended: string[] = []
const wait = (query: string) => { asked.push(query); return new Promise<void>((go) => waiting.set(query, go)) }
Object.assign(window, {
    asked, opened, ended, answer: (query: string) => waiting.get(query)!(),
    api: {
        cancelContentSearch: () => { ended.push(asked[asked.length - 1]) },
        searchFiles: async (_: string, query: string) => { await wait(query); return { success: true, files: [{ path: '/w/' + query + '.ts', relativePath: query + '.ts', name: query + '.ts' }] } },
        searchContent: async (_: string, query: string) => { await wait('text ' + query); return { success: true, method: 'rg', results: [{ path: '/w/' + query + '.ts', relativePath: query + '.ts', line: 3, column: 0, text: query, matches: [] }] } }
    }
})
function Page() {
    return <FileSearch isOpen onClose={() => {}} workspacePath="/w" onFileSelect={(path) => opened.push(path)} />
}
createRoot(document.getElementById('root')!).render(<Page />)
`

type Probe = { asked: string[]; opened: string[]; ended: string[]; answer: (query: string) => void }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
})
test.afterAll(async () => view.close())

const box = () => view.page.getByPlaceholder(/Search/)
const list = (name: 'asked' | 'opened' | 'ended'): Promise<string[]> => view.page.evaluate((key) => (window as unknown as Probe)[key], name)
const answer = (query: string): Promise<void> => view.page.evaluate((words) => (window as unknown as Probe).answer(words), query)

test('a slow answer to the words before does not replace what the words in the box found', async () => {
    await box().fill('a')
    await expect.poll(() => list('asked')).toEqual(['a'])
    await box().fill('app')
    await expect.poll(() => list('asked')).toEqual(['a', 'app'])
    await answer('app')
    await expect(view.page.getByText('app.ts').first()).toBeVisible()
    await answer('a')
    await view.page.waitForTimeout(200)
    await box().press('Enter')
    expect(await list('opened')).toEqual(['/w/app.ts'])
    await expect(view.page.getByText('Searching...')).toHaveCount(0)
})

test('in Content, where a slow search really is overtaken, the same', async () => {
    await view.page.getByRole('button', { name: 'Content' }).click()
    await box().fill('a')
    await expect.poll(() => list('asked')).toEqual(['text a'])
    await box().fill('app')
    await expect.poll(() => list('asked')).toEqual(['text a', 'text app'])
    await answer('text app')
    await expect(view.page.getByText('app.ts:3')).toBeVisible()
    await answer('text a')
    await view.page.waitForTimeout(200)
    await expect(view.page.getByText('app.ts:3')).toBeVisible()
    await box().press('Enter')
    expect(await list('opened')).toEqual(['/w/app.ts'])
})

test('it says Searching until the words in the box are answered', async () => {
    await box().fill('a')
    await expect.poll(() => list('asked')).toEqual(['a'])
    await box().fill('app')
    await expect.poll(() => list('asked')).toEqual(['a', 'app'])
    await answer('a')
    await view.page.waitForTimeout(200)
    await expect(view.page.getByText('Searching...')).toBeVisible()
    await expect(view.page.getByText('a.ts')).toHaveCount(0)
    await answer('app')
    await expect(view.page.getByText('app.ts').first()).toBeVisible()
    await expect(view.page.getByText('Searching...')).toHaveCount(0)
})

test('an emptied box stays empty when its search answers', async () => {
    await box().fill('a')
    await expect.poll(() => list('asked')).toEqual(['a'])
    await box().fill('')
    await answer('a')
    await view.page.waitForTimeout(200)
    await expect(view.page.getByText('a.ts')).toHaveCount(0)
    await expect(view.page.getByText('Searching...')).toHaveCount(0)
})

test('a Content search is ended as soon as its words change, and when the box goes back to Files', async () => {
    await view.page.getByRole('button', { name: 'Content' }).click()
    await box().fill('a')
    await expect.poll(() => list('asked')).toEqual(['text a'])
    expect(await list('ended')).toEqual([])
    await box().fill('')
    await expect.poll(() => list('ended')).toEqual(['text a'])
    await box().fill('app')
    await expect.poll(() => list('asked')).toEqual(['text a', 'text app'])
    await view.page.getByRole('button', { name: 'Files' }).click()
    await expect.poll(() => list('ended')).toEqual(['text a', 'text app'])
})
