import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import { CHECKLISTS_VIEW, pickChecklist } from './fixtures/checklists-view'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2077 — Hide done and Delete are up at the checklist's title, after Copy for agent, and «Add an item…» is the last thing.
 * The title keeps 120 px from a side of 240 px on; at every width Delete is not beside nor under Copy for agent, all three can be pressed, the question of Delete
 * and the number of hidden items are words on screen, and nothing that is said moves a button or an item. In the real Checklists tab, on this Mac's lists and on Studio's «Workshop». T2077_TABLE=<file> keeps what was measured.
 */

const LONG = 'Everything that has to be ready before the ferry leaves, from the tickets to the neighbour who waters the ferns'
const PAGE = `
import '@r/design/tokens.css'
import { createRoot } from 'react-dom/client'
${CHECKLISTS_VIEW}
const item = (id, text, more = {}) => ({ id, text, createdAt: 1, ...more })
const list = (id, title, createdAt, items) => ({ id, title, client: 'app', createdAt, updatedAt: 1, items })
const own = [
    list('trip', 'Trip', 1, Array.from({ length: 40 }, (_, i) => item('t' + i, 'Step ' + i, i % 3 ? {} : { doneAt: 5 }))),
    list('ever', ${JSON.stringify(LONG)}, 2, [item('one', 'Book the ferry', { doneAt: 5 }), item('two', 'Pack')]),
    list('empty', 'Nothing yet', 3, []),
    list('open', 'Garden', 4, [item('dig', 'Dig the beds'), item('sow', 'Sow basil')]),
    list('hundred', '바다로 떠나기 전에 모두 함께 챙겨야 하는 준비물과 서류와 연락처를 하나도 빠짐없이 적어 둔 목록', 5, Array.from({ length: 101 }, (_, i) => item('h' + i, 'Thing ' + i, i ? { doneAt: 5 } : {})))
]
const shop = [item('chairs', 'Set out the chairs'), item('notes', 'Print the notes', { doneAt: 4 })]
const listeners = new Set()
const world = { removed: [], reachable: true, changed: () => listeners.forEach((run) => run()) }
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } })
Object.assign(window, { world, api: {
    getChecklists: async () => own, onChecklists: () => () => {}, onHostCatalog: () => () => {},
    removeChecklist: async (id) => { world.removed.push(id); return true },
    getSharedWork: async (kind) => ({ macs: [{ id: 'studio', name: 'Studio', hostIds: ['s'], direct: true, reachable: world.reachable, older: false, asOf: null }], items: kind === 'checklist'
        ? [{ owner: 'studio', item: { id: 'shop', title: 'Workshop', project: null, createdAt: 6, createdBy: 'app', due: null, rev: 'head' } }]
        : shop.map((one, i) => ({ owner: 'studio', item: { ...one, n: i + 1, checklistId: 'shop', status: one.doneAt ? 'done' : 'planned', doneAt: one.doneAt ?? null, assignee: null, wait: null, ask: null, answer: null, due: null, rev: one.id } })) }),
    onSharedWork: (run) => { listeners.add(run); return () => listeners.delete(run) },
    getOwnerChecklist: async () => ({ ok: true, value: { checklist: list('shop', 'Workshop', 6, shop), revs: { rev: 'head', headRev: 'head', itemRevs: { chairs: 'chairs', notes: 'notes' } } } })
} })
document.body.style.cssText = 'margin:0;background:#121216'
createRoot(document.getElementById('root')).render(<HeaderAndTab />)
`

let view: ComponentPage
const by = (id: string) => view.page.getByTestId(id)
const TOOLS = ['checklist-copy-agent', 'checklist-hide-done', 'checklist-delete']
const wide = async (width: number): Promise<void> => {
    await view.page.setViewportSize({ width, height: 800 })
    await expect.poll(() => view.page.evaluate('innerWidth')).toBe(width)
    await view.page.locator('[data-checklists-page]').evaluate((el) => { el.parentElement!.style.width = '100%'; el.parentElement!.style.height = '740px' })
}
const places = (ids = ['checklist-title', ...TOOLS]): Promise<number[][]> => view.page.evaluate((all) => all.map((id) => {
    const { x, y, width, height } = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect()
    return [x, y, width, height]
}), ids)

test.describe.configure({ mode: 'default' })
test.beforeAll(async () => { view = await openComponentPage(PAGE, { appStyles: true }) })
test.afterAll(() => view?.close())
test.beforeEach(async () => {
    await view.page.evaluate(() => localStorage.clear())
    await view.page.reload()
    await by('checklist-chip').click()
})

interface Look {
    width: number
    /** Of the title, Copy for agent, Hide done, Delete and the items: left, top, width. */
    at: number[][]
    faults: string[]
}

/** The checklist's side made this wide, one after the other and in halves of a pixel, as it is now: chosen, hidden, asked. */
const sweep = (from: number, to: number): Promise<Look[]> => view.page.evaluate(([first, last]) => {
    const detail = document.querySelector<HTMLElement>('[data-testid="checklist-detail"]')!
    const find = (id: string): HTMLElement => detail.querySelector<HTMLElement>(`[data-testid="checklist-${id}"]`)!
    const kept = detail.style.cssText
    const words = (button: HTMLElement): { text: string; whole: boolean } => {
        const outer = button.getBoundingClientRect()
        const seen = document.createTreeWalker(button, NodeFilter.SHOW_TEXT)
        let [text, whole] = ['', true]
        while (seen.nextNode()) {
            if (seen.currentNode.parentElement!.closest('.sr-only') && seen.currentNode.parentElement!.getBoundingClientRect().width <= 1) continue
            const range = document.createRange()
            range.selectNodeContents(seen.currentNode)
            const box = range.getBoundingClientRect()
            text += seen.currentNode.textContent
            // a space that is not drawn has no place
            if (box.width) whole &&= box.left >= outer.left + 4 && box.right <= outer.right - 4 && box.height < 20
        }
        return { text: text.trim(), whole }
    }
    const looks = []
    for (let width = first; width <= last; width += 0.5) {
        detail.style.cssText = `flex: none; width: ${width}px; height: 700px`
        const room = detail.getBoundingClientRect()
        const [name, copy, hide, remove, items, add] = ['title', 'copy-agent', 'hide-done', 'delete', 'items', 'add-input'].map((id) => find(id)?.getBoundingClientRect())
        const faults: string[] = []
        const asked = find('delete').dataset.state === 'confirm'
        const [said, count] = [words(find('delete')), words(find('hide-done'))]
        if (said.text !== (asked ? 'Click again' : 'Delete') || !said.whole) faults.push(`Delete says «${said.text}»${said.whole ? '' : ', cut off'}`)
        if (!(find('hide-done').getAttribute('aria-pressed') === 'true' ? /^\d+ hidden$/ : /^Hide done$/).test(count.text) || !count.whole) faults.push(`Hide done says «${count.text}»${count.whole ? '' : ', cut off'}`)
        const row = width - 48
        // under 252 Copy for agent is beside it
        if (name.width < (row < 252 ? Math.min(120, row - 72) : 120) - 0.1 || name.height > 28) faults.push(`the title has ${name.width} by ${name.height}`)
        const [aside, over] = [Math.max(remove.left - copy.right, copy.left - remove.right), Math.min(copy.bottom, remove.bottom) - Math.max(copy.top, remove.top)]
        if (over > 0 ? aside < 44 : aside < -0.1) faults.push(over > 0 ? `Delete is ${aside} beside Copy for agent` : `Delete is under Copy for agent by ${-aside}`)
        const tools = [copy, hide, remove]
        const follows = (first: DOMRect, second: DOMRect): boolean => second.top >= first.bottom + 7.9 || (Math.abs(first.top - second.top) < 0.1 && second.left >= first.right + 7.9)
        const star = find('star').getBoundingClientRect()
        if (!follows(star, copy) || copy.top < name.bottom && copy.left < name.right + 7.9 || !follows(copy, hide) || !follows(hide, remove)) faults.push('they do not follow each other')
        for (const [i, id] of ['copy-agent', 'hide-done', 'delete'].entries()) {
            const { left, right, top, bottom } = tools[i]
            if (left < room.left + 23.9 || right > room.right - 23.9) faults.push(`${id} runs out`)
            if (!find(id).contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))) faults.push(`${id} cannot be pressed`)
        }
        const lines = row >= 518 ? 1 : row >= 188 ? 2 : 3
        const drawn = new Set([star, ...tools].map((box) => Math.round(box.top))).size
        if (drawn !== lines) faults.push(`${drawn} lines, not ${lines}`)
        for (const button of Array.from(detail.querySelectorAll('button'))) if (add && !button.closest('ul') && button.getBoundingClientRect().bottom > add.bottom + 0.5) faults.push('something is under «Add an item…»')
        looks.push({ width, at: [name, copy, hide, remove, items].map((box) => [box.left - room.left, box.top - room.top, box.width]), faults })
    }
    detail.style.cssText = kept
    return looks
}, [from, to])

/** The app's window has no least width. */
const NARROWEST = 160
const LISTS: Array<[title: string, hidden: number]> = [['Trip', 14], ['Everything', 1], ['Nothing yet', 0], ['Garden', 0], ['바다로', 100], ['Workshop', 1]]

for (const [title, hidden] of LISTS) {
    test(`T2077 at every width, also between two pixels: ${title}, ${hidden} hidden — whole, in words, and nothing moves`, async () => {
        await wide(1280)
        await pickChecklist(view.page, title)
        await expect(by('checklist-title')).toHaveText(new RegExp(`^${title}`))
        await expect(by('checklist-delete')).toBeEnabled()
        const looks: Record<string, Look[]> = {}
        for (const hide of [false, true]) {
            if (hide) await by('checklist-hide-done').click()
            await expect(by('checklist-hide-done')).toHaveText(hide ? `${hidden} hidden` : 'Hide done')
            looks[hide ? 'hidden' : 'plain'] = await sweep(NARROWEST, 900)
            await by('checklist-delete').click()
            looks[hide ? 'hidden, asked' : 'asked'] = await sweep(NARROWEST, 900)
            await expect(by('checklist-delete'), 'the question outlasts the measuring').toHaveAttribute('data-state', 'confirm')
            await view.page.keyboard.press('Shift+Tab')
        }
        const wrong = Object.entries(looks).flatMap(([state, all]) => all.flatMap(({ width, at, faults }, i) => [
            ...faults, ...(JSON.stringify(at) === JSON.stringify(looks.plain[i].at) ? [] : ['a button moved'])
        ].map((fault) => `${state} at ${width}: ${fault}`)))
        if (process.env.T2077_TABLE) {
            const shape = ({ width, at: [, copy, hide, remove] }: Look): string => `${new Set([copy[1], hide[1], remove[1]]).size + (width >= 300 && width < 566 ? 1 : 0)}\t${copy[2] > 28 ? 'words' : 'picture'}`
            const changes = looks.plain.filter((look, i, all) => i === 0 || shape(look) !== shape(all[i - 1]))
            fs.appendFileSync(process.env.T2077_TABLE, `# ${title}, ${hidden} hidden: ${wrong.length} faults in ${Object.values(looks).flat().length} looks\nfrom\tlines\tcopy\ttitle\n${changes.map((look) => `${look.width}\t${shape(look)}\t${look.at[0][2].toFixed(0)}`).join('\n')}\n`)
        }
        expect(wrong.length, wrong.slice(0, 12).join('\n')).toBe(0)
    })
}

test('T2077 asking to delete and hiding move no button, at any width, and the question goes after a while', async () => {
    await pickChecklist(view.page, 'Everything')
    for (const width of [541, 700, 900, 1280]) {
        await wide(width)
        const before = await places()
        await by('checklist-delete').click()
        await expect(by('checklist-delete')).toHaveAttribute('data-state', 'confirm')
        await expect(view.page.getByRole('button', { name: 'Click again to delete', exact: true })).toBeFocused()
        await expect(by('checklist-delete')).toHaveAttribute('title', 'Click again to delete')
        expect(await places(), `asked at ${width}`).toEqual(before)
        await by('checklist-hide-done').click()
        await expect(by('checklist-delete')).toHaveAttribute('data-state', 'idle')
        await expect(by('checklist-hide-done')).toHaveText('1 hidden')
        expect(await places(), `hidden at ${width}`).toEqual(before)
        await by('checklist-hide-done').click()
    }
    await by('checklist-delete').click()
    await expect(by('checklist-delete')).toHaveText('Click again to delete')
    await expect(by('checklist-delete')).toHaveText('Delete', { timeout: 4_000 })
    expect(await view.page.evaluate('world.removed')).toEqual([])
    await by('checklist-delete').click()
    await by('checklist-delete').click()
    await expect.poll(() => view.page.evaluate('world.removed')).toEqual(['ever'])
})

test('T2077 Tab goes the way they stand, and Copy for agent keeps its name where only its picture is drawn', async () => {
    await pickChecklist(view.page, 'Trip')
    for (const [width, words] of [[541, false], [600, false], [800, true], [1280, true]] as const) {
        await wide(width)
        await expect.poll(async () => (await places(TOOLS))[0][2] > 28, `words on Copy for agent at ${width}`).toBe(words)
        await by('checklist-star').last().focus()
        for (const name of ['Copy for agent', 'Hide done', 'Delete']) {
            await view.page.keyboard.press('Tab')
            await expect(by('checklist-detail').getByRole('button', { name, exact: true })).toBeFocused()
        }
        await view.page.keyboard.press('Enter')
        await expect(by('checklist-delete')).toHaveAttribute('data-state', 'confirm')
        await view.page.keyboard.press('Tab')
        await expect(by('checklist-delete')).toHaveAttribute('data-state', 'idle')
    }
})

test('T2077 what Copy for agent answers moves nothing, at every width', async () => {
    await pickChecklist(view.page, 'Trip')
    await wide(1280)
    const before = await sweep(NARROWEST, 900)
    for (const answer of ['Copied', 'Could not copy']) {
        await view.page.evaluate((to) => { navigator.clipboard.writeText = async () => { if (to !== 'Copied') throw new Error(to) } }, answer)
        await expect(by('checklist-copy-agent')).toHaveText('Copy for agent')
        await by('checklist-copy-agent').click()
        await expect(by('checklist-copy-agent')).toHaveText(answer)
        const after = await sweep(NARROWEST, 900)
        await expect(by('checklist-copy-agent')).toHaveText(answer, { timeout: 1 })
        expect(after.filter(({ at }, i) => JSON.stringify(at) !== JSON.stringify(before[i].at)).map(({ width }) => width), answer).toEqual([])
    }
})

test('T2077 a screen reader hears how many are hidden once', async () => {
    await pickChecklist(view.page, 'Trip')
    await by('checklist-hide-done').click()
    await expect(by('checklist-detail').getByRole('button', { name: '14 hidden', exact: true })).toHaveAccessibleDescription('Show the done items again')
})

test('T2077 renaming moves neither a button nor an item, at every width', async () => {
    await pickChecklist(view.page, 'Trip')
    await wide(1280)
    const at = (): Promise<number[][]> => view.page.evaluate(([first, ...all]) => {
        const detail = document.querySelector<HTMLElement>(`[data-testid="${first}"]`)!
        const looks = []
        for (let width = 160; width <= 900; width += 0.5) {
            detail.style.cssText = `flex: none; width: ${width}px; height: 700px`
            looks.push(all.flatMap((id) => { const { x, y } = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect(); return [x, y] }))
        }
        detail.style.cssText = ''
        return looks
    }, ['checklist-detail', ...TOOLS, 'checklist-items'])
    const before = await at()
    await by('checklist-title').dblclick()
    await expect(by('checklist-title-input')).toBeFocused()
    const after = await at()
    expect(after.flatMap((look, i) => JSON.stringify(look) === JSON.stringify(before[i]) ? [] : [160 + i / 2])).toEqual([])
})

test('T2077 the place in the list and the words for a new item stay when Delete asks', async () => {
    await pickChecklist(view.page, 'Trip')
    await by('checklist-add-input').fill('Water the ferns')
    await by('checklist-items').evaluate((el) => { el.scrollTop = 300 })
    await by('checklist-delete').click()
    await expect(by('checklist-delete')).toHaveAttribute('data-state', 'confirm')
    await by('checklist-copy-agent').click()
    await expect(by('checklist-delete')).toHaveAttribute('data-state', 'idle')
    expect(await by('checklist-items').evaluate((el) => el.scrollTop)).toBe(300)
    await expect(by('checklist-add-input')).toHaveValue('Water the ferns')
})

test('T2077 on a Mac that cannot be reached the row stays: Delete is off, the other two are not', async () => {
    await pickChecklist(view.page, 'Workshop')
    const before = await places()
    await view.page.evaluate('world.reachable = false; world.changed()')
    await expect(by('checklist-delete')).toBeDisabled()
    await expect(by('checklist-add-input')).toHaveCount(0)
    await expect(by('checklist-hide-done')).toBeEnabled()
    await expect(by('checklist-copy-agent')).toBeEnabled()
    expect(await places()).toEqual(before)
})
