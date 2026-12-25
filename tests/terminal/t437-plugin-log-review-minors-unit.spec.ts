import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import vm from 'vm'
import { PluginInstaller } from '../../src/main/plugins/pluginInstall'
import { PluginManager } from '../../src/main/plugins/PluginManager'
import { PLUGIN_PANEL_BRIDGE } from '../../src/main/plugins/pluginPanel'
import { PluginServer } from '../../src/main/plugins/PluginServer'
import { PLUGIN_PANEL_LOG_INPUT_MAX } from '../../src/shared/plugins'

/**
 * T437 — Plugin log API (#318) review MINOR 3 fixes, without Electron:
 *
 *  (1) PluginServer skips its own internal log buffer when an `onLog` sink is passed (no double storage),
 *      while keeping `server.log` when used standalone without `onLog`.
 *  (2) Both `PluginManager.recordPanelLog` and the panel bridge `cleanUrl` strip `climanager-plugin://plugin/<token>`
 *      even when there is no trailing `/` (bare origin, parens, quotes, query).
 *  (3) `recordPanelLog` (and `PluginPanelView` before IPC) caps raw panel log strings to `PLUGIN_PANEL_LOG_INPUT_MAX`
 *      before running regexes or whitespace normalization.
 */

const FIXTURE = path.resolve(__dirname, '../fixtures/plugins/hello-todos')
const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 't437-'))

class MemoryStore {
    data = new Map<string, unknown>()
    get(key: string): unknown {
        return this.data.get(key)
    }
    set(key: string, value: unknown): void {
        this.data.set(key, JSON.parse(JSON.stringify(value)))
    }
}

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 8_000): Promise<void> {
    const end = Date.now() + timeoutMs
    while (Date.now() < end) {
        if (await check()) return
        await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error('timed out')
}

test.describe('T437 Plugin log API (#318) review MINOR fixes', () => {
    test('(1) PluginServer does not duplicate lines into server.log when onLog is provided', async () => {
        const forwarded: string[] = []
        const withSink = new PluginServer(
            path.join(FIXTURE, 'server.js'),
            FIXTURE,
            { ...process.env, CLIMANAGER_PLUGIN_ID: 'hello-todos' },
            () => undefined,
            undefined,
            (line) => forwarded.push(line)
        )
        withSink.start()
        try {
            await until(() => forwarded.includes('hello-todos server started'))
            expect(withSink.log).toEqual([])
        } finally {
            withSink.stop(true)
        }

        const standalone = new PluginServer(
            path.join(FIXTURE, 'server.js'),
            FIXTURE,
            { ...process.env, CLIMANAGER_PLUGIN_ID: 'hello-todos' },
            () => undefined
        )
        standalone.start()
        try {
            await until(() => standalone.log.includes('hello-todos server started'))
            expect(standalone.log).toContain('hello-todos server started')
        } finally {
            standalone.stop(true)
        }
    })

    test('(2) panel token URLs without a trailing slash are stripped by both PluginManager and panel bridge', async () => {
        const root = tmp()
        const store = new MemoryStore()
        const installer = new PluginInstaller({ pluginsRoot: path.join(root, 'plugins'), stagingRoot: path.join(root, 'staging') })
        const manager = new PluginManager({
            store,
            installer,
            appVersion: '1.49.0',
            dataRoot: path.join(root, 'data'),
            onChange: () => undefined
        })
        await manager.start()
        const folder = path.join(root, 'a')
        fs.cpSync(FIXTURE, folder, { recursive: true })
        try {
            const preview = await manager.previewFolder(folder)
            if (preview.status !== 'ok') throw new Error(JSON.stringify(preview))
            await manager.approve(preview.preview.token)
            await manager.setGlobal(true)

            const tok = 'secret-frame-tok-999'
            expect(manager.recordPanelLog('hello-todos', `bare origin climanager-plugin://plugin/${tok}`)).toBe(true)
            expect(manager.recordPanelLog('hello-todos', `wrapped (climanager-plugin://plugin/${tok})`)).toBe(true)
            expect(manager.recordPanelLog('hello-todos', `query climanager-plugin://plugin/${tok}?x=1`)).toBe(true)
            expect(manager.recordPanelLog('hello-todos', `with slash climanager-plugin://plugin/${tok}/panel.js:7`)).toBe(true)

            const status = await manager.statusById('hello-todos')
            const panelLines = (status?.log ?? []).filter((l) => l.startsWith('[panel] '))
            expect(panelLines).toEqual([
                '[panel] bare origin',
                '[panel] wrapped ()',
                '[panel] query ?x=1',
                '[panel] with slash panel.js:7'
            ])
            for (const line of panelLines) expect(line).not.toContain(tok)

            // Bridge cleanUrl strips bare token URLs without trailing slash as well
            const posted: Array<Record<string, unknown>> = []
            const consoleObj = { error: () => undefined }
            const ctx = vm.createContext({
                window: { addEventListener: () => undefined },
                parent: { postMessage: (msg: Record<string, unknown>) => posted.push(msg) },
                console: consoleObj,
                document: { addEventListener: () => undefined },
                Date,
                setTimeout,
                clearTimeout
            })
            vm.runInContext(PLUGIN_PANEL_BRIDGE, ctx)
            ;(consoleObj.error as (...args: unknown[]) => void)(`origin climanager-plugin://plugin/${tok}`)
            expect(posted).toHaveLength(1)
            expect(String(posted[0].text)).not.toContain(tok)
            expect(String(posted[0].text)).toContain('origin')
        } finally {
            manager.stopAll(true)
            fs.rmSync(root, { recursive: true, force: true })
        }
    })

    test('(3) recordPanelLog caps raw input length before regexes and normalization', async () => {
        expect(PLUGIN_PANEL_LOG_INPUT_MAX).toBe(1_000)

        const root = tmp()
        const store = new MemoryStore()
        const installer = new PluginInstaller({ pluginsRoot: path.join(root, 'plugins'), stagingRoot: path.join(root, 'staging') })
        const manager = new PluginManager({
            store,
            installer,
            appVersion: '1.49.0',
            dataRoot: path.join(root, 'data'),
            onChange: () => undefined
        })
        await manager.start()
        const folder = path.join(root, 'a')
        fs.cpSync(FIXTURE, folder, { recursive: true })
        try {
            const preview = await manager.previewFolder(folder)
            if (preview.status !== 'ok') throw new Error(JSON.stringify(preview))
            await manager.approve(preview.preview.token)
            await manager.setGlobal(true)

            // Leading spaces past PLUGIN_PANEL_LOG_INPUT_MAX: after pre-slicing, only whitespace remains → rejected
            const padded = ' '.repeat(PLUGIN_PANEL_LOG_INPUT_MAX + 200) + 'should-not-scan-past-cap'
            expect(manager.recordPanelLog('hello-todos', padded)).toBe(false)

            // A token URL straddling the 1,000-char cap is still stripped cleanly
            const tok = 'partial-tok-secret-xyz'
            const straddle = `${'a'.repeat(PLUGIN_PANEL_LOG_INPUT_MAX - 35)} climanager-plugin://plugin/${tok}/app.js`
            expect(manager.recordPanelLog('hello-todos', straddle)).toBe(true)
            const status = await manager.statusById('hello-todos')
            const last = status?.log.at(-1) ?? ''
            expect(last).not.toContain('partial-tok')
            expect(last).not.toContain('climanager-plugin://')
        } finally {
            manager.stopAll(true)
            fs.rmSync(root, { recursive: true, force: true })
        }
    })
})
