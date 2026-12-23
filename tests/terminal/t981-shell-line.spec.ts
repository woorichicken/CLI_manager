import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, resizeMainWindow, waitForBufferText, writeToTerminal } from './helpers'

/**
 * T981 — 「터미널도 여기 화면에서 작업 가능해야함」 (855de93e): a shell beside the Map takes one line.
 *
 * A command runs and its answer shows in the panel; the shell's size never changes (Rendering Invariant 2). With a program
 * in front the line is its input and ⌃C stops it; a password goes into a hidden field and is not left on the screen; a
 * full-screen program closes the box; words already on the terminal's line are shown before anything runs together.
 * Fails on the build before: the panel has no box. `T981_SHOTS=<dir>` keeps `<T981_LABEL>-*.png`; `T981_BEFORE=1` takes
 * the first picture and stops.
 */

const SHOTS = process.env.T981_SHOTS
const LABEL = process.env.T981_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T981_BEFORE === '1'
const HOME = 't981-home'
const SHELL = 't981-shell'

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

const panel = (page: Page) => page.locator(`[data-session-peek="${SHELL}"]`)
const line = (page: Page) => page.locator(`[data-shell-line="${SHELL}"]`)
const box = (page: Page) => line(page).locator('input')
const tail = (page: Page) => page.locator(`[data-session-peek-tail="${SHELL}"]`)

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-shell-${name}.png`) })
}

const ptyState = (page: Page): Promise<{ size: string; resized: number }> => page.evaluate(async (id) => {
    const t = (await window.api.feedbackTerminalContext(id)).terminal
    return { size: t?.size ? `${t.size.cols}x${t.size.rows}` : 'none', resized: (t?.events ?? []).filter(e => e.kind === 'resized').length }
}, SHELL)

async function enter(page: Page, words: string): Promise<void> {
    await box(page).fill(words)
    await box(page).press('Enter')
}

test('T981 one line for the shell beside the Map', async () => {
    test.setTimeout(120_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't981-'))
    // a quiet prompt with no person's name in the pictures
    fs.writeFileSync(path.join(home, '.zshrc'), "PS1='%1~ %% '\nunsetopt PROMPT_SP\n")
    const project = path.join(home, 'shop')
    fs.mkdirSync(project)
    for (const name of ['README.md', 'package.json', 'src']) fs.writeFileSync(path.join(project, name), '')
    fs.writeFileSync(path.join(project, 'ask.sh'), 'printf "Password: "\nread -rs word\necho\necho "got ${#word} letters"\n')
    fs.writeFileSync(path.join(project, 'serve.sh'), 'echo "ready on 5173"\nwhile read -r l; do echo "heard: $l"; done\n')
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t981', name: 'shop', path: project, sessions: [{ id: HOME, name: 'Shop lead' }, { id: SHELL, name: 'Dev shell' }] }],
        {
            settings: { showSessionStatus: false, showHomeWorkspace: false, portMonitorEnabled: false },
            config: { sessionRelations: [{ from: HOME, to: SHELL, kind: 'opened', at: 1 }] },
            env: { ZDOTDIR: home, CLIMANAGER_HOME: path.join(home, 'clim'), CODEX_HOME: path.join(home, 'codex') }
        }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1280)
    await writeToTerminal(page, SHELL, 'ls\r')
    await waitForBufferText(page, SHELL, 'README.md', 15_000)
    await page.locator(`[data-session-item="${HOME}"]`).first().click()
    const before = await ptyState(page)
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await page.locator(`[data-map-page] [data-map-node="${SHELL}"]`).click()
    await expect(panel(page)).toBeVisible()
    await expect(tail(page)).toContainText('README.md')
    await shot(page, 'prompt')
    if (BEFORE_ONLY) return

    // a command: its answer is in the panel at once, the box is free again
    await expect(line(page)).toHaveAttribute('data-front', 'shell')
    await enter(page, 'echo T981-$((6*7))')
    await expect(tail(page)).toContainText('T981-42', { timeout: 2500 })
    await expect(box(page)).toHaveValue('')
    await expect(box(page)).toBeFocused()
    await shot(page, 'ran')

    // a program in front: the line is its input, ⌃C ends it
    await enter(page, 'sh serve.sh')
    await expect(line(page)).toHaveAttribute('data-front', 'program', { timeout: 5000 })
    await enter(page, 'hello there')
    await expect(tail(page)).toContainText('heard: hello there', { timeout: 3000 })
    await shot(page, 'program')
    await line(page).locator('[data-shell-interrupt]').click()
    await expect(line(page)).toHaveAttribute('data-front', 'shell', { timeout: 5000 })

    // a password: hidden, the words written before it are gone, nothing of it on the screen
    await enter(page, 'sh ask.sh')
    await expect(line(page)).toHaveAttribute('data-front', 'secret', { timeout: 5000 })
    await expect(box(page)).toHaveAttribute('type', 'password')
    await expect(box(page)).toHaveValue('')
    await box(page).fill('hunter22')
    await shot(page, 'password')
    await box(page).press('Enter')
    await expect(tail(page)).toContainText('got 8 letters', { timeout: 3000 })
    await expect(tail(page)).not.toContainText('hunter22')
    await expect(box(page)).toHaveAttribute('type', 'text', { timeout: 5000 })
    await expect(box(page)).toHaveValue('')

    // a full-screen program takes no lines
    await enter(page, 'less README.md ask.sh')
    await expect(line(page)).toHaveAttribute('data-front', 'fullscreen', { timeout: 5000 })
    await expect(box(page)).toBeDisabled()
    await shot(page, 'fullscreen')
    await writeToTerminal(page, SHELL, 'q')
    await expect(line(page)).toHaveAttribute('data-front', 'shell', { timeout: 8000 })

    // words left on the terminal's own line: shown first, and cleared when asked
    await writeToTerminal(page, SHELL, 'echo LEFT-')
    await enter(page, 'echo MINE')
    const refused = line(page).locator('[data-shell-line-refused="line_busy"]')
    await expect(refused).toContainText('echo LEFT-')
    await expect(box(page)).toHaveValue('echo MINE')
    await shot(page, 'held')
    await refused.getByRole('button').click()
    await expect(tail(page)).toContainText('\nMINE', { useInnerText: true, timeout: 3000 })
    await expect(tail(page)).not.toContainText('LEFT-echo')

    // several lines are not taken; Esc empties the box first, then closes the panel
    await box(page).evaluate((field) => {
        const data = new DataTransfer()
        data.setData('text', 'cd /\nrm x')
        field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    })
    await expect(line(page).locator('[data-shell-line-refused="bad_line"]')).toBeVisible()
    await box(page).fill('half')
    await box(page).press('Escape')
    await expect(box(page)).toHaveValue('')
    expect(await ptyState(page), 'the shell keeps its size').toEqual(before)

    // the shell ends: nothing to type into
    await enter(page, 'exit')
    await expect(line(page)).toHaveAttribute('data-front', 'closed', { timeout: 8000 })
    await expect(box(page)).toBeDisabled()
    await panel(page).focus()
    await page.keyboard.press('Escape')
    await expect(panel(page)).toHaveCount(0)
})
