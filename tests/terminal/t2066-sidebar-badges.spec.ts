import { expect, test, type Locator } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { openComponentPage } from './fixtures/component-page'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'

const cases = [[2, 1], [2, 0], [0, 1], [24, 1]] as const

async function switchViews(section: Locator, neighbor: Locator, name: string, bots: number, leads: number, fits = true) {
    const buttons = section.locator('[data-bots-view]')
    // Where they do not fit, the section scrolls sideways (it always did): only the sizes hold still.
    const boxes = () => buttons.evaluateAll((nodes, still) => nodes.map(node => {
        const { x, width, height } = node.getBoundingClientRect()
        return { x: still ? x : 0, width, height }
    }), fits)
    const initial = await boxes()
    expect(initial).toHaveLength(2)
    for (const key of ['bots', 'leads', 'bots']) {
        const button = section.locator(`[data-bots-view="${key}"]`)
        // The count is part of its own button, however narrow the sidebar is.
        const count = button.locator('[aria-label$="waiting"]')
        await (await count.count() ? count : button).click({ timeout: 5000 })
        await expect(button).toHaveAttribute('aria-pressed', 'true')
        const current = await boxes()
        const label = `${name} (${bots}, ${leads}) ${key}`
        expect.soft(current, label).toEqual(initial)
        expect.soft(await buttons.allTextContents(), label).toEqual([`Bots${bots || ''}`, `Leads${leads || ''}`])
        const cut = await buttons.evaluateAll(nodes => nodes.filter(node => {
            const count = node.querySelector('[aria-label$="waiting"]')
            return count && (count.getBoundingClientRect().right > node.getBoundingClientRect().right || count.scrollWidth > count.clientWidth)
        }).length)
        expect.soft(cut, `${label}: counts whole`).toBe(0)
        if (!name.startsWith('phone')) {
            const names = await buttons.evaluateAll(nodes => nodes.map(node => {
                const range = document.createRange()
                range.selectNodeContents(node.firstElementChild!)
                return Math.min(range.getBoundingClientRect().width, node.firstElementChild!.getBoundingClientRect().width)
            }))
            expect.soft(Math.min(...names), `${label}: names readable`).toBeGreaterThanOrEqual(23)
        }
        if (fits && await neighbor.isVisible()) {
            const next = (await neighbor.boundingBox())!
            const group = (await buttons.last().boundingBox())!
            expect.soft(next.y >= group.y + group.height || group.x + group.width <= next.x, `${label}: settings beside or below`).toBe(true)
            const area = (await section.boundingBox())!
            expect.soft(next.x + next.width, label).toBeLessThanOrEqual(area.x + area.width)
        }
        if (process.env.T2066_SHOTS && bots && leads) {
            const file = `${process.env.T2066_LABEL ?? 'after'}-badges-${name}-${key}.png`
            await section.screenshot({ path: path.join(process.env.T2066_SHOTS, file) })
        }
    }
}

test('T2066 sidebar counts and both button bounds stay fixed when switching views', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sidebar-badges-'))
    // Bots scroll, the one lead does not: the scrollbar must not change the buttons' room.
    // The section fits its list, so only the vertical position may move.
    const sessions = Array.from({ length: 1 }, (_, i) => ({ id: 'plan' + i, role: 'lead', name: 'Plan ' + (i + 1) }))
    const ctx = await launchAppWithWorkspaces([{ id: 'studio', name: 'Studio', path: home, sessions }], {
        env: { CLIMANAGER_HOME: home },
        settings: { showHomeWorkspace: false, showBots: true, portFilter: { enabled: true, minPort: 65535, maxPort: 65535 } }
    })
    try {
        const { app, page } = ctx
        const section = page.locator('[data-sidebar-bots]')
        for (const [bots, leads] of cases) {
            await app.evaluate(({ ipcMain }, waiting) => {
                ipcMain.removeHandler('list-remote-bots')
                ipcMain.handle('list-remote-bots', () => [{
                    host: 'studio', hostId: 'studio', hostName: 'Studio', problem: null,
                    bots: Array.from({ length: 10 }, (_, i) => ({
                        name: 'bot' + (i + 1), sessionId: null, needsYou: i === 0 ? waiting : 0, openItems: 0
                    }))
                }])
            }, bots)
            await page.reload()
            await expect(section.locator('[data-sidebar-remote-bot]')).toHaveCount(10)
            for (const [width, sidebar] of [[1440, 0], [900, 180], [900, 90]]) {
                await resizeMainWindow(app, width, 820)
                await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
                if (sidebar) {
                    const grip = (await page.locator('.cursor-col-resize').first().boundingBox())!
                    await page.mouse.move(grip.x + 2, grip.y + 24)
                    await page.mouse.down()
                    await page.mouse.move(sidebar, grip.y + 24)
                    await page.mouse.up()
                    await expect.poll(async () => (await section.boundingBox())!.width).toBeLessThanOrEqual(sidebar)
                }
                await app.evaluate(({ BrowserWindow }, waiting) => {
                    BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html'))!.webContents.send('session-screen-status', {
                        enabled: true, reset: true, changes: [{ sessionId: 'plan0', state: waiting ? 'waiting' : 'idle' }]
                    })
                }, leads)
                await expect(section.locator('[data-bots-view="leads"]')).toHaveText(`Leads${leads || ''}`)
                await switchViews(section, section.locator('[data-sidebar-bots-settings]'), sidebar ? `${width}-${sidebar}` : String(width), bots, leads, sidebar !== 90)
            }
        }
    } finally {
        await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})

test('T2066 phone counts and button bounds stay fixed with the list open or folded', async () => {
    const view = await openComponentPage(`
        import { createRoot } from 'react-dom/client'
        import '@r/phone/phone.css'
        import '@r/phone/phone-work.css'
        import { PhoneBotsGroup } from '@r/phone/PhoneBotsGroup'
        const root = createRoot(document.getElementById('root'))
        window.show = (bots, leads) => {
            const data = {
                sessions: [{ id: 'plan', name: 'Plan', state: leads ? 'waiting' : 'idle' }],
                leads: [{ id: 'plan', below: 0 }],
                bots: [{ name: 'atlas', sessionId: null, needsYou: bots, todo: 0 }]
            }
            root.render(<div style={{ width: 258 }} data-case={bots + '-' + leads}>
                <PhoneBotsGroup data={data} activeId={null} canDrive onLead={() => {}} onOpened={() => {}} onItems={() => {}} />
            </div>)
        }
        window.show(2, 1)
    `, { appStyles: true })
    try {
        const { page } = view
        const section = page.getByTestId('phone-bots')
        const toggle = section.getByTestId('phone-bots-toggle')
        for (const [bots, leads] of cases) {
            await page.evaluate(([b, l]) => (window as unknown as { show(b: number, l: number): void }).show(b, l), [bots, leads])
            await expect(page.locator('[data-case]')).toHaveAttribute('data-case', `${bots}-${leads}`)
            await switchViews(section, toggle, 'phone', bots, leads)
            await toggle.click()
            await expect(toggle).toHaveAttribute('aria-expanded', 'false')
            await switchViews(section, toggle, 'phone-folded', bots, leads)
            await toggle.click()
        }
    } finally {
        await view.close()
    }
})

test('T2066 phone: both choices sit on one rounded track, in the list and in Work', async () => {
    const view = await openComponentPage(`
        import { createRoot } from 'react-dom/client'
        import '@r/phone/phone-theme.css'
        import '@r/phone/phone.css'
        import '@r/phone/phone-work.css'
        import { PhoneBotsGroup } from '@r/phone/PhoneBotsGroup'
        const root = createRoot(document.getElementById('root'))
        const Segment = ({ names, on }) => <div className="phone-work-scope"><div className="phone-work-segment" role="group">
            {names.map(name => <button type="button" key={name} aria-pressed={name === on}>{name}</button>)}
        </div></div>
        window.show = (theme, width, on) => {
            document.documentElement.dataset.phoneTheme = theme
            document.documentElement.classList.toggle('dark', theme === 'dark')
            localStorage.setItem('phone-bots-view', on ? 'leads' : 'bots')
            const data = {
                sessions: [{ id: 'plan', name: 'Plan', state: 'waiting' }], leads: [{ id: 'plan', below: 0 }],
                bots: [{ name: 'atlas', sessionId: null, needsYou: 2, todo: 0 }]
            }
            document.body.style.margin = 0
            root.render(<main key={theme + width + on} data-shape={theme + width + on} style={{ width, background: 'var(--background-color)' }}>
                <PhoneBotsGroup data={data} activeId={null} canDrive onLead={() => {}} onOpened={() => {}} onItems={() => {}} />
                <Segment names={['Bots', 'Everything']} on={on ? 'Everything' : 'Bots'} />
                <Segment names={['List', 'Tree', 'Teams']} on={['List', 'Tree', 'Teams'][on]} />
            </main>)
        }
        window.show('dark', 390, 0)
    `, { appStyles: true })
    try {
        const { page } = view
        const measured: Record<string, unknown>[] = []
        for (const theme of ['dark', 'light']) for (const width of [320, 390]) for (const on of [0, 1, 2]) {
            await page.evaluate(([t, w, o]) => (window as unknown as { show(t: string, w: number, o: number): void }).show(t as string, w as number, o as number), [theme, width, on])
            const main = page.locator(`[data-shape="${theme}${width}${on}"]`)
            await expect(main).toBeVisible()
            const png = await main.screenshot({ scale: 'css' })
            if (process.env.T2066_SHOTS) fs.writeFileSync(path.join(process.env.T2066_SHOTS, `${process.env.T2066_LABEL ?? 'after'}-shape-${theme}-${width}-${on}.png`), await main.screenshot())
            const found = await main.evaluate(async (node, data) => {
                const image = new Image()
                image.src = `data:image/png;base64,${data}`
                await image.decode()
                const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height })
                const paint = canvas.getContext('2d')!
                paint.drawImage(image, 0, 0)
                const from = node.getBoundingClientRect()
                const at = (x: number, y: number) => [...paint.getImageData(Math.round(x - from.x), Math.round(y - from.y), 1, 1).data.slice(0, 3)]
                const light = (rgb: number[]) => {
                    const [r, g, b] = rgb.map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
                    return 0.2126 * r + 0.7152 * g + 0.0722 * b
                }
                const contrast = (a: number[], b: number[]) => {
                    const [low, high] = [light(a), light(b)].sort((p, q) => p - q)
                    return Math.round((high + 0.05) / (low + 0.05) * 100) / 100
                }
                const ink = (el: Element, behind: number[]) => {
                    const [r, g, b, alpha = 1] = getComputedStyle(el).color.match(/[\d.]+/g)!.map(Number)
                    return [r, g, b].map((v, i) => v * alpha + behind[i] * (1 - alpha))
                }
                return Array.from(node.querySelectorAll('.phone-work-segment')).map(segment => {
                    const buttons = Array.from(segment.querySelectorAll('button'))
                    const chosen = buttons.findIndex(b => b.getAttribute('aria-pressed') === 'true')
                    const box = (i: number) => buttons[i].getBoundingClientRect()
                    const top = box(0).y + 8
                    const page = at(segment.getBoundingClientRect().x + 1, top - 1)
                    const track = at(box(chosen ? 0 : 1).x + 20, top)
                    // the corners of the chosen button that touch a neighbour
                    const corners = [chosen > 0 && at(box(chosen).x + 1, top), chosen < buttons.length - 1 && at(box(chosen).right - 2, top)].filter(Boolean)
                    const words = buttons.map((b, i) => {
                        const behind = at(box(i).x + 16, box(i).y + 22)
                        return { chosen: i === chosen, contrast: contrast(ink(b, behind), behind) }
                    })
                    return { page, track, corners, words, fits: segment.scrollWidth <= segment.clientWidth && segment.getBoundingClientRect().right <= from.right }
                })
            }, png.toString('base64'))
            expect(found).toHaveLength(3)
            found.forEach((segment, i) => {
                const label = `${theme} ${width} ${on} segment ${i}`
                expect.soft(segment.track, `${label}: a track is drawn`).not.toEqual(segment.page)
                for (const corner of segment.corners) expect.soft(corner, `${label}: the track runs on behind the chosen one`).toEqual(segment.track)
                for (const word of segment.words) expect.soft(word.contrast, `${label}: ${word.chosen ? 'chosen' : 'other'}`).toBeGreaterThanOrEqual(4.5)
                expect.soft(segment.fits, `${label}: fits`).toBe(true)
                measured.push({ label, words: segment.words })
            })
        }
        if (process.env.T2066_SHOTS) fs.writeFileSync(path.join(process.env.T2066_SHOTS, `${process.env.T2066_LABEL ?? 'after'}-shape.json`), JSON.stringify(measured, null, 1))
    } finally {
        await view.close()
    }
})
