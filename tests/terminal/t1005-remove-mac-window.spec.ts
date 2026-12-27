import { test, expect, type Page } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

/** T1005 — the window that takes a Mac out follows what the other Macs say while it is open. */

const entry = `
    import { useState } from 'react'
    import { createRoot } from 'react-dom/client'
    import { RemoveMacDialog } from '@r/components/RemoteHosts/RemoveMacDialog'
    import '@r/design/tokens.css'

    const plan = { id: 'mini', name: 'Mac mini', from: ['MacBook'], names: 1, madeLogins: true, ownInto: [], ownFrom: [], unknownInto: [], unknownFrom: [], off: false, offMembers: [] }
    const heard = new Set()
    const t = window.t = { now: { ...plan, unknownInto: ['MacBook'] }, plan, waits: null, removals: [], answers: [], listeners: () => heard.size, tell: () => heard.forEach((cb) => cb()) }
    window.api = {
        planMacRemoval: async () => {
            const mine = t.now
            if (t.waits) await t.waits
            if (mine === 'fail') throw new Error('gone')
            return mine
        },
        onMacGroupChanged: (cb) => { heard.add(cb); return () => heard.delete(cb) },
        removeFromMacGroup: (id, shown) => new Promise((resolve) => { t.removals.push(shown); t.answers.push(resolve) })
    }
    function Example() {
        const [open, setOpen] = useState(true)
        return open ? <RemoveMacDialog macId="mini" onClose={() => setOpen(false)} /> : <p>closed</p>
    }
    createRoot(document.getElementById('root')).render(<Example />)
`
const parts = (page: Page) => ({
    dialog: page.getByTestId('remove-mac-dialog'), own: page.getByTestId('remove-mac-own-key'), unknown: page.getByTestId('remove-mac-unknown'),
    unknownFrom: page.getByTestId('remove-mac-unknown-from'), remove: page.getByTestId('remove-mac-confirm'), cancel: page.getByRole('button', { name: 'Cancel' })
})
const run = async (page: Page, code: string): Promise<void> => { await page.evaluate(`(() => { const t = window.t; ${code} })()`) }

test('T1005 a late answer changes the lines, and the keyboard stays where it is', async () => {
    const { page, close } = await openComponentPage(entry, { appStyles: true })
    try {
        const { dialog, own, unknown, unknownFrom, remove, cancel } = parts(page)
        await expect(unknown).toContainText('It is not known whether Mac mini has a key of yours on MacBook')
        await expect(cancel).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(remove).toBeFocused()
        await run(page, "t.now = { ...t.plan, ownInto: ['MacBook'], unknownFrom: ['Studio'] }; t.tell()")
        await expect(own).toContainText('Mac mini can still sign in on MacBook')
        await expect(unknown).toHaveCount(0)
        await expect(unknownFrom).toHaveText('It is not known whether Studio can still sign in there with a key of yours.')
        await expect(remove).toBeFocused()
        // a read that fails leaves what is known; one that is overtaken says nothing
        await run(page, "t.now = 'fail'; t.tell()")
        await run(page, "t.now = { ...t.plan, unknownInto: ['MacBook'] }; t.waits = new Promise((go) => { t.go = go }); t.tell(); t.waits = null; t.now = { ...t.plan, ownInto: ['MacBook', 'Studio'] }; t.tell()")
        await expect(own).toContainText('MacBook and Studio')
        await run(page, 't.go()')
        await page.waitForTimeout(150)
        await expect(own).toContainText('MacBook and Studio')
        // taken out on another Mac meanwhile
        await run(page, 't.now = null; t.tell()')
        await expect(dialog).toHaveCount(0)
        expect(await page.evaluate('window.t.listeners()')).toBe(0)
    } finally {
        await close()
    }
})

test('T1005 an answer that comes at the press is shown before anything goes', async () => {
    const { page, close } = await openComponentPage(entry, { appStyles: true })
    try {
        const { dialog, own, unknown, remove, cancel } = parts(page)
        await expect(unknown).toBeVisible()
        await remove.click()
        await expect(remove).toBeDisabled()
        await run(page, "t.now = { ...t.plan, ownInto: ['MacBook'] }; t.answers.shift()({ ok: false, message: 'Read it again' })")
        await expect(dialog.getByRole('alert')).toHaveText('Read it again')
        await expect(own).toBeVisible()
        await expect(remove).toBeEnabled()
        // one more Enter neither closes the window nor takes the Mac out before that was read
        await expect(dialog.getByRole('alert')).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(dialog).toBeVisible()
        expect(await page.evaluate('window.t.removals.length')).toBe(1)
        await remove.click()
        await expect(cancel).not.toBeFocused()
        // it is out here at once: the window waits for its own answer, not for the news
        await run(page, 't.now = null; t.tell()')
        await page.waitForTimeout(150)
        await expect(dialog).toBeVisible()
        expect(await page.evaluate('window.t.removals.map(({ ownInto, unknownInto }) => ({ ownInto, unknownInto }))')).toEqual([{ ownInto: [], unknownInto: ['MacBook'] }, { ownInto: ['MacBook'], unknownInto: [] }])
        await run(page, 't.answers.shift()({ ok: true })')
        await expect(dialog).toHaveCount(0)
    } finally {
        await close()
    }
})
