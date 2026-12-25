import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1521 — The keyboard stays with an open Source Control panel when its folder changes, on the panel itself: what is typed
 * next is in no box, and the words written for the first folder are there again on the way back. The panel takes the
 * keyboard from nowhere else.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { GitPanel } from '@r/components/GitPanel'
import { Composer } from '@r/components/ChatView/Composer'

const did: string[] = []
const status = (branch: string) => ({ branch, modified: [], staged: ['x.txt'], untracked: [], conflicted: [], deleted: [], renamed: [], created: [], ahead: 0, behind: 0, isMerging: false })
Object.assign(window, {
    did,
    api: {
        getGitStatus: async (path: string) => status('branch-' + path.slice(1)),
        gitLog: async () => [],
        ghCheckAuth: async () => ({ authenticated: false }),
        gitCommit: async (path: string, message: string) => { did.push('commit ' + path + ' ' + message) }
    }
})
const transport = { listCommands: async () => [], searchFiles: async () => [] }
function Page() {
    const [path, setPath] = useState('/a')
    const [open, setOpen] = useState(true)
    Object.assign(window, { folder: setPath, open: setOpen })
    return (
        <>
            <div className="chat-view" data-session-id={'session-' + path.slice(1)}>
                <Composer
                    key={path} sessionId={'session-' + path.slice(1)} transport={transport as never} agentName="Claude" codex={false} working={false}
                    promptOptions={null} pendingPick={false} onPick={() => {}} onConfirmPick={() => {}} onCancelPick={() => {}}
                    preferences={{}} onInterrupt={async () => null}
                    onSend={async (text) => { did.push('send ' + path + ' ' + text); return { status: 'sent' } }}
                />
            </div>
            <GitPanel workspacePath={path} isOpen={open} onClose={() => setOpen(false)} />
        </>
    )
}
createRoot(document.getElementById('root')!).render(<Page />)
`

/** Longer than a Chat waits before it takes a keyboard that is nowhere. */
const CHAT_FOCUS_MS = 400

type Probe = { did: string[]; folder: (path: string) => void; open: (on: boolean) => void }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.getByText('branch-a')).toBeVisible()
    await view.page.waitForTimeout(CHAT_FOCUS_MS)
})
test.afterAll(async () => view.close())

const goTo = (...folders: string[]): Promise<void> => view.page.evaluate((paths) => paths.forEach((path) => setTimeout(() => (window as unknown as Probe).folder(path))), folders)
const open = (on: boolean): Promise<void> => view.page.evaluate((to) => (window as unknown as Probe).open(to), on)
const did = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as Probe).did)
const message = () => view.page.getByPlaceholder(/Commit message/)
const chat = () => view.page.locator('.chat-view textarea')

/** Types on, as someone does who has not seen the folder change. */
async function typeOn(): Promise<void> {
    await view.page.keyboard.type(' and the tests')
    await view.page.keyboard.press('Enter')
    await view.page.keyboard.press('ControlOrMeta+Enter')
    await view.page.keyboard.press('Escape')
}

for (const [how, folders] of [['once', ['/b']], ['twice at once', ['/c', '/b']]] as const) {
    test(`the folder changes ${how} while a commit message is written: the keyboard stays with the panel, in no box`, async () => {
        await message().click()
        await view.page.keyboard.type('fix: the parser')
        await goTo(...folders)
        await expect(view.page.getByText('branch-b')).toBeVisible()
        await typeOn()
        await view.page.waitForTimeout(CHAT_FOCUS_MS)
        await typeOn()
        await expect(chat()).toHaveValue('')
        await expect(message()).toHaveValue('')
        expect(await did()).toEqual([])
        await expect(view.page.getByText('Source Control')).toBeVisible()

        await goTo('/a')
        await expect(view.page.getByText('branch-a')).toBeVisible()
        await expect(message()).toHaveValue('fix: the parser')
    })
}

test('the panel takes the keyboard from no other place, neither when it opens nor when its folder changes', async () => {
    await open(false)
    await chat().click()
    await open(true)
    await expect(view.page.getByText('branch-a')).toBeVisible()
    await expect(chat()).toBeFocused()
    await goTo('/b')
    await expect(view.page.getByText('branch-b')).toBeVisible()
    await expect(chat()).toBeFocused()
    await view.page.waitForTimeout(CHAT_FOCUS_MS)
    await expect(chat()).toBeFocused()
})

test('a closed panel leaves the keyboard alone', async () => {
    await message().click()
    await open(false)
    await goTo('/b')
    await expect(chat()).toBeFocused()
})
