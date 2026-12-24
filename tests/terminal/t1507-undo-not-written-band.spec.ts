import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1507 — the band of ended sessions says when an Undo failed, and Undo can be pressed again.
 * T1507_SHOTS=<folder> keeps the band after a failed Undo as undo-failed-<width>.png.
 */
const SHOTS = process.env.T1507_SHOTS
const SHOT_WIDTHS = [1280, 760]
const SHOT_HEIGHT = 160

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { EndedSessionsBand } from '@r/components/EndedSessionsBand'

let tell = () => {}
const row = (more) => ({ sessionId: 's1', name: 'Night build', endsAt: Date.now() + 15000, ...more })
Object.assign(window, {
    pressed: 0,
    api: {
        onEndedSessionsChanged: (heard) => { tell = heard; return () => {} },
        getEndedSessions: async () => [row({})],
        undoSessionEnd: async () => { window.pressed += 1; tell([row({ undoFailed: true })]); return false }
    }
})
createRoot(document.getElementById('root')).render(<main><EndedSessionsBand /></main>)
`

/** The band's styles as the app builds them: a component page has none. */
async function styles(): Promise<string> {
    const root = path.resolve(__dirname, '../..')
    const renderer = path.join(root, 'src/renderer/src')
    const config = { ...require(path.join(root, 'tailwind.config.cjs')), content: [path.join(renderer, 'components/EndedSessionsBand.tsx')] }
    const built = await require('postcss')([require('tailwindcss')(config)]).process(fs.readFileSync(path.join(renderer, 'assets/index.css'), 'utf8'), { from: undefined })
    return built.css
}

async function keepShots({ page, app }: ComponentPage, folder: string): Promise<void> {
    fs.mkdirSync(folder, { recursive: true })
    await page.addStyleTag({ content: await styles() })
    for (const width of SHOT_WIDTHS) {
        await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width, height: 700 })
        await page.waitForFunction((wanted) => window.innerWidth === wanted, width)
        const height = await page.evaluate(() => window.innerHeight)
        await page.screenshot({ path: path.join(folder, `undo-failed-${width}.png`), clip: { x: 0, y: height - SHOT_HEIGHT, width, height: SHOT_HEIGHT } })
    }
}

let view: ComponentPage
test.beforeAll(async () => { view = await openComponentPage(ENTRY) })
test.afterAll(async () => view.close())

test('T1507 a failed Undo: what the session is now and what to do, no time running out, and Undo again', async () => {
    const line = view.page.locator('[data-ended-session="s1"]')
    await expect(line).toContainText('Ended Night build')
    await expect(line.locator('svg circle')).toHaveCount(2)
    await line.getByTestId('undo-session-end').click()
    await expect(line).toContainText('Night build could not be put back in the list. It has not been ended. Press Undo to try again.')
    await expect(line.locator('svg circle')).toHaveCount(0)
    if (SHOTS) await keepShots(view, SHOTS)
    await line.getByTestId('undo-session-end').click()
    expect(await view.page.evaluate(() => (window as unknown as { pressed: number }).pressed)).toBe(2)
})
