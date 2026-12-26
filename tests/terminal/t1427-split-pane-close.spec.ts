import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T1427 — the ✕ of a split pane picks no pane (T1504), and still counts as the person's choice of what to show. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { SplitTerminalHeader } from '@r/components/SplitTerminalHeader'
import { noteScreenChoice, screenChoiceCount } from '@r/utils/screenChoice'

const calls: string[] = []
Object.assign(window, { calls, choices: screenChoiceCount, api: {} })
createRoot(document.getElementById('root')!).render(<div style={{ width: 600 }}>
    <SplitTerminalHeader session={{ id: 'b', name: 'Bravo', cwd: '/w' } as never} workspace={{ id: 'w', name: 'Work', path: '/w', sessions: [], createdAt: 1 } as never}
        breadcrumb={[{ kind: 'session', label: 'Bravo' }] as never} isActive={false} onRemove={() => calls.push('remove')} onPaneClick={() => { noteScreenChoice(); calls.push('pick') }} />
</div>)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

test('T1427 ✕ counts as a choice: a bot that opens late does not take the pane left', async () => {
    const calls = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as { calls: string[] }).calls)
    const choices = (): Promise<number> => view.page.evaluate(() => (window as unknown as { choices: () => number }).choices())
    const before = await choices()
    await view.page.getByTitle('Remove from split').click()
    await expect.poll(calls).toEqual(['remove'])
    expect(await choices()).toBe(before + 1)
})
