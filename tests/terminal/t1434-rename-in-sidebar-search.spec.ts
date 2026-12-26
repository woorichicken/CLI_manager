import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1434 — A search that finds a project and a session of it draws that session twice when the project is open: Rename
 * there still opens a name box that stays, and Enter renames the session once.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { WorkspaceItem } from '@r/components/Sidebar/WorkspaceItem'
import { SidebarSessionList } from '@r/components/Sidebar/SidebarSessionList'

const api = new Proxy({}, { get: (_, name) => (String(name).startsWith('on') ? () => () => {} : () => new Promise(() => {})) })
const renamed: string[] = []
Object.assign(window, { api, renamed })
const none = () => {}
const session = { id: 's1', name: 'web fix', cwd: '/w/web', type: 'regular' }
const workspace = { id: 'w1', name: 'web', path: '/w/web', sessions: [session], createdAt: 0 }

function Page() {
    const [renaming, setRenaming] = useState<string | null>(null)
    Object.assign(window, { rename: () => setRenaming('s1') })
    const rows = {
        renamingSessionId: renaming,
        onSelect: none,
        onRemoveSession: none,
        onRenameSession: (_: string, id: string, name: string) => { renamed.push(id + ':' + name); setRenaming(null) },
        onSessionContextMenu: none,
        onRenameCancel: () => setRenaming(null)
    }
    const project = { onToggleExpand: none, onContextMenu: none, onBranchClick: none, onRemoveWorkspace: none, onOpenInEditor: none, onReorderSessions: none }
    return (
        <div style={{ width: 300 }}>
            {new URLSearchParams(location.search).has('closed') ? null : (
                <WorkspaceItem workspace={workspace as never} childWorktrees={[]} expanded expandedSet={new Set(['w1'])} {...project} {...rows} />
            )}
            <SidebarSessionList entries={[{ workspace, session }] as never} {...rows} />
        </div>
    )
}
createRoot(document.getElementById('root')!).render(<Page />)
`

type Probe = { renamed: string[]; rename: () => void }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

const boxes = () => view.page.locator('[data-session-item="s1"] input[type="text"]')
const renamed = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as Probe).renamed)

for (const twice of [true, false]) {
    test(twice ? 'the session drawn twice' : 'the session drawn once', async () => {
        const url = new URL(view.page.url())
        url.search = twice ? '' : '?closed'
        await view.page.goto(url.href)
        await expect(view.page.locator('[data-session-item="s1"]')).toHaveCount(twice ? 2 : 1)
        await view.page.evaluate(() => (window as unknown as Probe).rename())
        await view.page.waitForTimeout(300)
        expect(await boxes().count()).toBeGreaterThan(0)
        await view.page.keyboard.type('api fix')
        await view.page.keyboard.press('Enter')
        await expect.poll(renamed).toEqual(['s1:api fix'])
        await expect(boxes()).toHaveCount(0)
    })
}
