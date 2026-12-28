import { expect, test } from '@playwright/test'
import { workTest } from './fixtures/work-list'
import { orderWorkTrees, workMatch, workWords, workHighlights } from '../../src/renderer/src/utils/workSearch'

const item = { id: 'df102345-4466', names: ['Release', '출시'], leads: ['Art'], tags: ['설계'] }

test('T1925 NFC, all terms, name first, and a prefix or a pasted session link', () => {
    const rank = (query: string) => workMatch(workWords(query), item)
    expect(rank('RELEASE 출시'.normalize('NFD'))).toBe(0)
    expect(rank('Art #설계 dF102'.normalize('NFD'))).toBe(1)
    expect(rank('art other')).toBe(-1)
    expect(rank('102345')).toBe(-1)
    expect(rank('climanager://session/DF102345')).toBe(1)
    expect(rank('climanager://session/00000000,df102345')).toBe(1)
    expect(rank('climanager://session/00000000')).toBe(-1)
})

test('T1925 short words can match a name but only a valid ID prefix can match an ID', () => {
    expect(workMatch(workWords('a'), item)).toBe(0)
    expect(workMatch(workWords('DF10'), item)).toBe(1)
    for (const prefix of ['d', 'df', 'df1', '2', '23', 'xyz0']) {
        expect(workMatch(workWords('art ' + prefix), { ...item, id: prefix + '3456' })).toBe(-1)
    }
})

test('T1926 highlights repeated literal and overlapping terms without losing characters', () => {
    expect(workHighlights('출시 [a] 출시'.normalize('NFD'), ['출시', '[a]']).filter(p => p.hit).map(p => p.text)).toEqual(['출시', '[a]', '출시'])
    expect(workHighlights('ABCD', ['abc', 'bcd'])).toEqual([{ text: 'ABCD', hit: true }])
})

workTest('T1927 descendants match their bot and tags even when tags are hidden', async ({ work: { app, page } }) => {
    await app.evaluate(({ ipcMain }) => {
        const h = (ipcMain as any)._invokeHandlers
        const original = h.get('get-workspaces')
        h.set('get-workspaces', async (...args: unknown[]) => {
            const list = await original(...args)
            for (const w of list) for (const s of w.sessions) if (s.id === 'child') s.tags = ['광고']
            return list
        })
    })
    await page.reload()
    await page.getByTestId('sidebar-view-menu').click()
    await page.locator('[data-view-tab="board"]').click()
    await page.locator('[data-board-bar] input').fill('기획 #광고'.normalize('NFD'))
    await expect(page.locator('[data-work-tree-row="child"] mark')).toContainText('광고')
    await expect(page.locator('[data-work-tree-row="studio"] mark')).toContainText('기획')
    await expect(page.locator('[data-work-tree-row="9bad8765"]')).toHaveCount(0)
    await page.locator('[data-board-bar] input').fill('s')
    await expect(page.locator('[data-work-tree-row="studio"] mark').first()).toHaveText('s')
    await expect(page.locator('[data-work-tree-row="studio"] [data-board-card-id]')).toHaveCount(0)
})

workTest('T1928 Status shows the pinned match above the lead’s other sessions', async ({ work: { page } }) => {
    await page.locator('[data-work-scope="all"]').click()
    await page.locator('[data-board-menu="group"]').click()
    await page.locator('[data-board-menu-item="status"]').click()
    await page.locator('[data-board-card="child"]').hover()
    await page.locator('[data-work-pin="child"]').click()
    const field = page.locator('[data-board-bar] input')
    await field.fill('기획')
    await expect(page.locator('[data-work-section="pinned"] [data-board-card-lead] mark')).toHaveText('기획')
    await expect(page.locator('[data-board-column] [data-board-card]').first()).toHaveAttribute('data-board-card', 'studio')
    await field.fill('9ba')
    await expect(page.locator('[data-board-card="9bad8765"]')).toHaveCount(0)
    await field.fill('9BAD')
    await expect(page.locator('[data-work-section="pinned"]')).toHaveCount(0)
    await expect(page.locator('[data-board-card="9bad8765"] mark')).toHaveText('9bad')
})

test('T1926 a name hit in a child outranks a tag hit in a different root, unless filtered out', () => {
    const roots = [{ id: 'tag', children: [] }, { id: 'root', children: [{ id: 'name', children: [] }] }]
    const rank = (id: string) => id === 'name' ? 0 : id === 'tag' ? 1 : 2
    expect(orderWorkTrees(roots, rank)[0].id).toBe('root')
    expect(orderWorkTrees(roots, id => id === 'name' ? 2 : rank(id))[0].id).toBe('tag')
})
