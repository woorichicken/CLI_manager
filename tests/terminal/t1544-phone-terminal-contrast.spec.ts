import { test, expect, type CDPSession, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, termText, writeToTerminal, type LaunchResult } from './helpers'

/**
 * T1544 — the phone's Terminal can be read in the light theme: each word, key and caret against what is really drawn under it,
 * at 390. The terminal itself (its tool row, the lines above the screen, «Wrap to screen») is dark in both themes and has the
 * same colours in both. The dark theme's contrasts are the ones it had on 2026-12-25.
 *
 * T1544_SHOTS=<folder> keeps `<scene>-<theme>-390-<T1544_LABEL>.png` and the measured values.
 */

const SHOTS = process.env.T1544_SHOTS
const LABEL = process.env.T1544_LABEL ?? 'after'
const OWNER = 'owner@example.com'
const SHELL = 's-t1544'
const WIDTH = 390
const HEIGHT = 844
const WORDS_MIN = 4.5
const CARET_MIN = 3
const THEMES = ['light', 'dark'] as const
type Theme = (typeof THEMES)[number]

const DARK: Record<string, number> = {
    'View on': 13.98, 'Type off': 7.32, 'Zoom in pressed': 5.7, 'size': 3.33, 'line above the screen': 14.5,
    'Type on': 13.98, 'View off': 7.32, 'placeholder': 7.8, 'typed words': 15, 'caret': 15, 'Send': 5.17, 'key pressed': 8.55, 'Ctrl held': 7.41,
    'Wrap on': 13.98, 'wrapped words': 14.5, 'wrapped faint words': 4.31, 'wrapped cursor': 19.14,
    'faint words on a ground of their own': 3.52, 'faint letter under the cursor': 19.14,
    'password prompt': 7.31, 'password placeholder': 7.8, 'password caret': 15, 'password error': 6.91,
    'reconnecting': 15.62, 'Send without a connection': 2.43
}
const KEY_IN_DARK = 11.97
const CARETS = ['caret', 'password caret', 'wrapped cursor']
const ANSI = Array.from({ length: 16 }, (_, index) => `colour${String(index).padStart(2, '0')}`)
const SAME_IN_BOTH = [
    'View on', 'Type off', 'Type on', 'View off', 'Wrap on', 'Zoom in pressed', 'size', 'line above the screen',
    'wrapped words', 'wrapped faint words', 'faint words on a ground of their own', 'wrapped cursor', 'faint letter under the cursor', ...ANSI, 'reconnecting'
]
/** Under 4.5 in the dark theme too. */
const AS_IN_DARK = ['size', 'wrapped faint words', 'faint words on a ground of their own', ...ANSI]

interface Seen {
    colour: string
    behind: string
    contrast: number
}
type Drawn = 'words' | 'placeholder' | 'caret' | 'block'

/** Chrome draws what was tapped as pressed for a moment after the finger is gone, when its click has already been answered. */
const nothingPressed = (page: Page): Promise<void> =>
    expect.poll(() => page.evaluate(() => document.querySelector(':active') === null && !document.getAnimations().some((running) => running instanceof CSSTransition))).toBe(true)

const measure = async (target: Locator, drawn: Drawn = 'words'): Promise<Seen> => {
    await nothingPressed(target.page())
    return read(target, drawn)
}

/** What is drawn, and the layers under it mixed from the top down. `block`: the element's own background against what is under it. */
const read = (target: Locator, drawn: Drawn): Promise<Seen> =>
    target.evaluate((element, drawn): Seen => {
        type Rgba = [number, number, number, number]
        const rgba = (css: string): Rgba => {
            const n = (css.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number)
            if (css.startsWith('color(srgb')) return [n[0] * 255, n[1] * 255, n[2] * 255, n[3] ?? 1]
            if (css.startsWith('rgb')) return [n[0], n[1], n[2], n[3] ?? 1]
            throw new Error(`cannot read the colour ${css}`)
        }
        const over = (top: Rgba, under: Rgba): Rgba => {
            const alpha = top[3] + under[3] * (1 - top[3])
            if (alpha === 0) return [0, 0, 0, 0]
            const mix = (i: number): number => (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / alpha
            return [mix(0), mix(1), mix(2), alpha]
        }
        const luminance = (c: Rgba): number => {
            const [r, g, b] = c.slice(0, 3).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
            return 0.2126 * r + 0.7152 * g + 0.0722 * b
        }
        const box = element.getBoundingClientRect()
        const stack = document.elementsFromPoint(box.x + box.width / 2, box.y + box.height / 2)
        const at = stack.indexOf(element)
        if (at < 0) throw new Error(`not in sight: ${element.outerHTML.slice(0, 120)}`)
        let behind: Rgba = [0, 0, 0, 0]
        for (const layer of stack.slice(drawn === 'block' ? at + 1 : at)) {
            behind = over(behind, rgba(getComputedStyle(layer).backgroundColor))
            if (behind[3] > 0.999) break
        }
        if (behind[3] <= 0.999) throw new Error('nothing opaque under it')
        const style = getComputedStyle(element)
        const own = { words: style.color, caret: style.caretColor, block: style.backgroundColor, placeholder: getComputedStyle(element, '::placeholder').color }[drawn]
        const colour = over(rgba(own), behind)
        const [more, less] = [luminance(colour), luminance(behind)].sort((a, b) => b - a)
        const rounded = (c: Rgba): string => c.slice(0, 3).map(Math.round).join(',')
        return { colour: rounded(colour), behind: rounded(behind), contrast: (more + 0.05) / (less + 0.05) }
    }, drawn)

async function openPhone(app: ElectronApplication, url: string, theme: Theme): Promise<{ phone: Page; cdp: CDPSession }> {
    const partition = `t1544-${theme}`
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        session.fromPartition(o.partition).webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: o.width, height: o.height, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition, owner: OWNER, width: WIDTH, height: HEIGHT })
    const phone = await opened
    phone.setDefaultTimeout(15_000)
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.evaluate((chosen) => localStorage.setItem('phone-theme', chosen), theme)
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    await expect(phone.locator('html')).toHaveAttribute('data-phone-theme', theme)
    // elementsFromPoint passes over the lines above the screen: a finger is meant to
    await phone.addStyleTag({ content: '.phone-term-history, .phone-term-history * { pointer-events: auto !important }' })
    return { phone, cdp }
}

async function tap(cdp: CDPSession, target: Locator): Promise<void> {
    const box = await target.boundingBox()
    if (!box) throw new Error('nothing to tap')
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] })
    await new Promise((resolve) => setTimeout(resolve, 60))
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function whilePressed(cdp: CDPSession, target: Locator, selector: string): Promise<Seen> {
    await nothingPressed(target.page())
    const { root } = await cdp.send('DOM.getDocument')
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector })
    await cdp.send('CSS.enable')
    await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['active'] })
    try {
        return await read(target, 'words')
    } finally {
        await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] })
    }
}

async function look(result: LaunchResult, theme: Theme): Promise<Record<string, Seen>> {
    const { app, page } = result
    const seen: Record<string, Seen> = {}
    await page.evaluate(() => window.api.setPhoneEnabled(true))
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((state) => state.running && !!state.port)), { timeout: 20_000 }).toBe(true)
    const port = await page.evaluate(() => window.api.getPhoneState().then((state) => state.port))
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/?session=${SHELL}&view=terminal`, theme)
    const at = (id: string): Locator => phone.getByTestId(id)
    const shot = async (scene: string): Promise<void> => {
        if (!SHOTS) return
        fs.mkdirSync(SHOTS, { recursive: true })
        await phone.screenshot({ path: path.join(SHOTS, `${scene}-${theme}-${WIDTH}-${LABEL}.png`), caret: 'hide', animations: 'disabled' })
    }
    await expect(at('phone-terminal')).toHaveAttribute('data-status', 'live')

    const above = phone.locator('.phone-term-history-row', { hasText: 'earlier line' }).last()
    await expect(above).toBeVisible()
    seen['View on'] = await measure(at('phone-terminal-view'))
    seen['Type off'] = await measure(at('phone-terminal-type'))
    seen['size'] = await measure(at('phone-terminal-size'))
    seen['line above the screen'] = await measure(above)
    seen['Zoom in pressed'] = await whilePressed(cdp, at('phone-terminal-zoom-in'), '[data-testid="phone-terminal-zoom-in"]')
    await shot('1-view')

    await tap(cdp, at('phone-terminal-type'))
    const line = at('phone-terminal-line')
    await expect(line).toBeVisible()
    seen['Type on'] = await measure(at('phone-terminal-type'))
    seen['View off'] = await measure(at('phone-terminal-view'))
    seen['placeholder'] = await measure(line, 'placeholder')
    for (const key of await phone.locator('.phone-key').all()) seen[`key ${await key.getAttribute('data-key')}`] = await measure(key)
    seen['key pressed'] = await whilePressed(cdp, phone.locator('.phone-key').first(), '.phone-key')
    await line.fill('git status')
    seen['typed words'] = await measure(line)
    seen['caret'] = await measure(line, 'caret')
    seen['Send'] = await measure(at('phone-terminal-send'))
    await shot('2-type')
    const ctrl = phone.locator('.phone-key[data-key="ctrl"]')
    await tap(cdp, ctrl)
    await expect(ctrl).toHaveAttribute('aria-pressed', 'true')
    seen['Ctrl held'] = await measure(ctrl)
    await tap(cdp, ctrl)

    await tap(cdp, at('phone-terminal-view'))
    await tap(cdp, at('phone-terminal-wrap'))
    const fold = at('phone-terminal-fold')
    await expect(fold).toContainText('plain words of the checkout')
    seen['Wrap on'] = await measure(at('phone-terminal-wrap'))
    seen['wrapped words'] = await measure(fold.locator('.phone-fold-line', { hasText: 'plain words of the checkout' }).last())
    seen['wrapped faint words'] = await measure(fold.locator('span', { hasText: 'faint words from an earlier step' }).last())
    seen['faint words on a ground of their own'] = await measure(fold.locator('span', { hasText: 'faint words of a message' }).last())
    const cursor = fold.locator('.phone-fold-cursor')
    seen['wrapped cursor'] = await measure(cursor, 'block')
    for (const colour of ANSI) seen[colour] = await measure(fold.locator('span', { hasText: colour }).last())
    await shot('3-wrap')
    await writeToTerminal(page, SHELL, 'sh back.sh\r')
    await expect(cursor).toHaveText('t')
    seen['faint letter under the cursor'] = await measure(cursor)
    await writeToTerminal(page, SHELL, '\r')
    await expect(cursor).not.toHaveText('t')

    await tap(cdp, at('phone-terminal-type'))
    await writeToTerminal(page, SHELL, 'sh ask.sh\r')
    const secret = at('phone-terminal-secret')
    await expect(secret).toBeVisible()
    seen['password prompt'] = await measure(phone.locator('.phone-secret-prompt'))
    seen['password placeholder'] = await measure(secret, 'placeholder')
    seen['password caret'] = await measure(secret, 'caret')
    await tap(cdp, at('phone-terminal-secret-send'))
    await expect(phone.locator('.phone-secret-error')).toBeVisible()
    seen['password error'] = await measure(phone.locator('.phone-secret-error'))
    await shot('4-password')
    await writeToTerminal(page, SHELL, 'made-up\r')
    await expect(line).toBeVisible()

    await page.evaluate(() => window.api.setPhoneEnabled(false))
    await expect(phone.locator('.phone-term-status')).toBeVisible()
    await expect(at('phone-terminal-send')).toBeDisabled()
    seen['reconnecting'] = await measure(phone.locator('.phone-term-status'))
    seen['Send without a connection'] = await measure(at('phone-terminal-send'))
    await shot('5-reconnecting')
    await phone.close()
    return seen
}

let home = ''
let result: LaunchResult | null = null
const seen = {} as Record<Theme, Record<string, Seen>>

test.beforeAll(async () => {
    test.setTimeout(240_000)
    home = fs.mkdtempSync(path.join(os.tmpdir(), 't1544-'))
    const project = path.join(home, 'shop')
    fs.mkdirSync(project)
    fs.writeFileSync(path.join(home, '.zshrc'), "PROMPT='shop %# '\nRPROMPT=''\nunsetopt PROMPT_SP\n")
    fs.writeFileSync(path.join(project, 'lines.sh'), [
        "i=1; while [ $i -le 90 ]; do echo \"earlier line $i of the checkout\"; i=$((i+1)); done",
        ...ANSI.map((name, index) => `printf '\\033[${index < 8 ? 30 + index : 82 + index}m${name}\\033[0m\\n'`),
        "printf '\\033[2;48;2;55;55;55mfaint words of a message\\033[0m\\n'",
        "printf '\\033[2mfaint words from an earlier step\\033[0m\\n'",
        "printf 'plain words of the checkout\\n'",
        ''
    ].join('\n'))
    // leaves the cursor on the t of «typed»
    fs.writeFileSync(path.join(project, 'back.sh'), "printf '\\033[2mhalf typed\\033[0m\\033[5D'\nread word\n")
    fs.writeFileSync(path.join(project, 'ask.sh'), "printf 'Password: '\nstty -echo\nread word\nstty echo\necho\necho thanks\n")
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces([{ id: 'ws-t1544', name: 'shop', path: project, sessions: [{ id: SHELL, name: 'Checkout' }] }], {
        settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
        env: { HOME: home, ZDOTDIR: home, SHELL: '/bin/zsh', CLIMANAGER_HOME: path.join(home, 'climanager'), CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile }
    })
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => termText(page, SHELL), { timeout: 20_000 }).toContain('shop %')
    for (const theme of THEMES) {
        await writeToTerminal(page, SHELL, 'clear; sh lines.sh\r')
        await expect.poll(() => termText(page, SHELL), { timeout: 20_000 }).toMatch(/plain words of the checkout\s+shop %\s*$/)
        seen[theme] = await look(result, theme)
    }
    if (SHOTS) fs.writeFileSync(path.join(SHOTS, `${LABEL}.json`), JSON.stringify(seen, null, 2))
})
test.afterAll(async () => {
    if (result) await closeApp(result)
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('T1544 light: words and keys are read at 4.5 to 1 or more, carets seen at 3 to 1', () => {
    for (const [name, { contrast, colour, behind }] of Object.entries(seen.light)) {
        if (AS_IN_DARK.includes(name)) continue
        expect.soft(contrast, `${name}: ${colour} on ${behind}`).toBeGreaterThanOrEqual(CARETS.includes(name) ? CARET_MIN : WORDS_MIN)
    }
})

test('T1544 the terminal itself has the same colours in both themes', () => {
    for (const name of SAME_IN_BOTH) expect.soft(seen.light[name], name).toEqual(seen.dark[name])
})

test('T1544 dark: every contrast is as it was', () => {
    const keys = Object.keys(seen.dark).filter((name) => name.startsWith('key ') && name !== 'key pressed')
    expect(keys).toHaveLength(10)
    for (const [name, contrast] of [...Object.entries(DARK), ...keys.map((key) => [key, KEY_IN_DARK] as const)]) {
        expect.soft(seen.dark[name].contrast, name).toBeCloseTo(contrast, 1)
    }
})
