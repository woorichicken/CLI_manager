import type { Frame, Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import type { LaunchResult } from './helpers'

const FIXTURE = path.resolve(__dirname, '../fixtures/plugins/hello-todos')

/** hello-todos with a text field to hold the focus. */
export function focusablePlugin(home: string): string {
    const plugin = path.join(home, 'plugin')
    fs.cpSync(FIXTURE, plugin, { recursive: true })
    const index = path.join(plugin, 'panel', 'index.html')
    fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace('</body>', '<input id="plugin-input">\n</body>'))
    return plugin
}

export function pluginConfig(plugin: string): Record<string, unknown> {
    return { plugins: { enabled: true, list: [{ id: 'hello-todos', source: { kind: 'folder', path: plugin }, dir: plugin, enabled: true, installedAt: 1 }] } }
}

export function pluginFrame(page: Page): Frame {
    const found = page.frames().find((candidate) => candidate.url().startsWith('climanager-plugin://'))
    if (!found) throw new Error('no plugin frame')
    return found
}

export async function focusedFrameUrl(run: LaunchResult): Promise<string> {
    return run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.focusedFrame?.url ?? '')
}

/** A key through main's `before-input-event`, as the OS hands it to the window. */
export async function sendKey(run: LaunchResult, keyCode: string, modifiers: string[] = []): Promise<void> {
    await run.app.evaluate(({ BrowserWindow }, { keyCode, modifiers }) => {
        const win = BrowserWindow.getAllWindows()[0]
        const mods = modifiers as never
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: mods })
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers: mods })
    }, { keyCode, modifiers })
    await run.page.waitForTimeout(250)
}



export interface FrameKeyRecord {
    key: string
    meta: boolean
    shift: boolean
    prevented: boolean
}

/**
 * Main's own view of each press: whether `before-input-event` kept it from the frame, and what it handed the renderer.
 * Keys from `sendInputEvent` stop at the main frame's widget and never reach an out-of-process frame's page, so the
 * page's own log cannot tell; main can.
 */
export async function recordFrameKeys(run: LaunchResult): Promise<void> {
    await run.app.evaluate(({ BrowserWindow }) => {
        const g = globalThis as unknown as { __frameKeys: unknown[]; __frameSends: string[] }
        g.__frameKeys = []
        g.__frameSends = []
        const contents = BrowserWindow.getAllWindows()[0].webContents
        contents.on('before-input-event', (event, input) => {
            if (input.type === 'keyDown') g.__frameKeys.push({ key: input.key, meta: input.meta, shift: input.shift, prevented: (event as unknown as { defaultPrevented: boolean }).defaultPrevented })
        })
        const send = contents.send.bind(contents)
        contents.send = (channel: string, ...args: unknown[]) => {
            if (channel === 'plugin-frame-shortcut' || channel === 'plugin-frame-close-key') g.__frameSends.push(`${channel}:${(args[0] as { key?: string } | undefined)?.key ?? ''}`)
            send(channel, ...args)
        }
    })
}

export async function takeFrameKeys(run: LaunchResult): Promise<{ keys: FrameKeyRecord[]; sends: string[] }> {
    return run.app.evaluate(() => {
        const g = globalThis as unknown as { __frameKeys: FrameKeyRecord[]; __frameSends: string[] }
        const taken = { keys: g.__frameKeys, sends: g.__frameSends }
        g.__frameKeys = []
        g.__frameSends = []
        return taken
    })
}
