import { expect, test } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2261 — a checklist's reply pressed on one question does not answer the next one. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { ItemAskBox } from '@r/components/Checklists/ItemAskBox'

const answered: any[] = []
const api = { answerChecklistItem: async (...args: any[]) => { answered.push(args); return { ok: true } } }
const root = createRoot(document.getElementById('root')!)
Object.assign(window, {
    api, answered,
    ask: (id: string, text: string) => root.render(<ItemAskBox checklistId="c1" itemId="i1" ask={{ id, text, replies: ['Yes', 'No'], at: 1 }} />)
})
root.render(<i />)
`

let drawn: ComponentPage
const call = (name: string, ...args: unknown[]): Promise<unknown> => drawn.page.evaluate(([n, a]) => { void (window as never as Record<string, (...args: unknown[]) => unknown>)[n as string](...(a as unknown[])) }, [name, args] as const)
const read = (name: string): Promise<unknown> => drawn.page.evaluate((n) => (window as never as Record<string, unknown>)[n], name)

test.beforeEach(async () => { drawn = await openComponentPage(ENTRY) })
test.afterEach(async () => { await drawn.close() })

test('a checklist reply held down while the question changes does not answer the new question', async () => {
    await call('ask', 'q1', 'Push to main?')
    const yes = drawn.page.getByTestId('checklist-item-reply').first()
    await yes.hover()
    await drawn.page.mouse.down()
    await call('ask', 'q2', 'Delete the old data?')
    await expect(drawn.page.getByTestId('checklist-item-ask-text')).toHaveText('Delete the old data?')
    await drawn.page.mouse.up()
    await drawn.page.waitForTimeout(100)
    expect(await read('answered')).toEqual([])
    await yes.click()
    await expect.poll(async () => ((await read('answered')) as unknown[][]).map((args) => args.slice(1, 4))).toEqual([['i1', 'Yes', 'q2']])
})
