import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1527 — the band of ended sessions says when a session could not be ended, and that Undo keeps it. What it says of an
 * Undo that failed goes when the session is put back by itself.
 * T1527_SHOTS=<folder> keeps the band as end-failed-<width>.png.
 */
const SHOTS = process.env.T1527_SHOTS
const SHOT_WIDTHS = [1280, 760]
const SHOT_HEIGHT = 160

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { EndedSessionsBand } from '@r/components/EndedSessionsBand'

let tell = () => {}
const row = (more) => ({ sessionId: 's1', name: 'Night build', endsAt: Date.now() + 15000, ...more })
const theirs = (more) => ({ sessionId: 's2', name: 'Mini build', endsAt: Date.now() + 15000, runsOn: true, ...more })
Object.assign(window, {
    pressed: [],
    timeIsUp: () => tell([row({ endFailed: true }), theirs({ endFailed: true })]),
    undoFailed: () => tell([row({ undoFailed: true }), theirs({})]),
    putBack: () => tell([theirs({})]),
    nothingWaits: () => tell([]),
    api: {
        onEndedSessionsChanged: (heard) => { tell = heard; return () => {} },
        getEndedSessions: async () => [row({}), theirs({})],
        undoSessionEnd: async (id) => { window.pressed.push(id); return true }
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
        await page.screenshot({ path: path.join(folder, `end-failed-${width}.png`), clip: { x: 0, y: height - SHOT_HEIGHT, width, height: SHOT_HEIGHT } })
    }
}

let view: ComponentPage
test.beforeAll(async () => { view = await openComponentPage(ENTRY) })
test.afterAll(async () => view.close())

test('T1527 the time is up and it could not be ended: the band says that it goes on, and Undo keeps it', async () => {
    const line = view.page.locator('[data-ended-session="s1"]')
    const theirs = view.page.locator('[data-ended-session="s2"]')
    await expect(line).toContainText('Ended Night build')
    await expect(theirs).toContainText('Closed here Mini build')
    await view.page.evaluate(() => (window as unknown as { timeIsUp: () => void }).timeIsUp())
    await expect(line).toContainText('Night build has not been ended yet: the settings could not be read or saved. Trying again. Press Undo to keep it.')
    await expect(theirs).toContainText('Mini build has not been closed here yet: the settings could not be read or saved. Trying again. Press Undo to keep it.')
    await expect(view.page.locator('[data-ended-session] svg circle')).toHaveCount(0)
    if (SHOTS) await keepShots(view, SHOTS)
    await line.getByTestId('undo-session-end').click()
    expect(await view.page.evaluate(() => (window as unknown as { pressed: string[] }).pressed)).toEqual(['s1'])
})

test('T1527 an Undo that failed, and then it is put back by itself: what the band said of it goes, the other row stays', async () => {
    const say = (what: 'undoFailed' | 'putBack' | 'nothingWaits') => view.page.evaluate((name) => (window as unknown as Record<string, () => void>)[name](), what)
    await say('undoFailed')
    await expect(view.page.locator('[data-ended-session="s1"]')).toContainText('Night build could not be put back in the list. It has not been ended.')
    await say('putBack')
    await expect(view.page.locator('[data-ended-session="s1"]')).toHaveCount(0)
    await expect(view.page.locator('[data-undo-failed]')).toHaveCount(0)
    await expect(view.page.locator('[data-ended-session="s2"]')).toContainText('Closed here Mini build')
    await say('nothingWaits')
    await expect(view.page.getByTestId('ended-sessions')).toHaveCount(0)
})
