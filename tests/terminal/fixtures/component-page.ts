import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

const REPO_ROOT = path.resolve(__dirname, '../../..')
/** Another checkout's components (an older commit), as the app's own specs take another build. */
const RENDERER = path.join(process.env.CLIMANAGER_TEST_APP_ROOT ?? REPO_ROOT, 'src/renderer/src')

export interface ComponentPage {
    page: Page
    app: ElectronApplication
    /** What the page sent to the main process with `window.toMain(…)`, a real IPC message, in order. */
    received: () => Promise<unknown[][]>
    close: () => Promise<void>
}

/**
 * Draws a few of the renderer's components in a window of their own, without the app, its build, a shell or a
 * `window.api`: `entry` is the page's script (TSX; `@r/…` is src/renderer/src) and makes the api it needs itself.
 */
export async function openComponentPage(entry: string): Promise<ComponentPage> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-component-'))
    const esbuild = require(require.resolve('esbuild', { paths: [require.resolve('vite')] })) as { build: (options: Record<string, unknown>) => Promise<unknown> }
    await esbuild.build({
        stdin: { contents: entry, loader: 'tsx', resolveDir: path.join(REPO_ROOT, 'src/renderer/src'), sourcefile: 'entry.tsx' },
        outfile: path.join(dir, 'page.js'),
        bundle: true,
        format: 'iife',
        jsx: 'automatic',
        // one React, also when RENDERER's checkout has a node_modules of its own
        alias: { '@r': RENDERER, react: path.join(REPO_ROOT, 'node_modules/react'), 'react-dom': path.join(REPO_ROOT, 'node_modules/react-dom') },
        nodePaths: [path.join(REPO_ROOT, 'node_modules')],
        define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false', 'import.meta.env': '{}' },
        loader: { '.css': 'empty', '.md': 'text', '.png': 'dataurl', '.mp4': 'dataurl', '.svg': 'dataurl' },
        logLevel: 'silent'
    })
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><meta charset="utf-8"><body><div id="root"></div><script src="page.js"></script>')
    const app = await electron.launch({
        args: [path.join(__dirname, 'component-window.cjs')],
        cwd: REPO_ROOT,
        env: { ...process.env, COMPONENT_WINDOW_USERDATA: path.join(dir, 'user-data'), COMPONENT_WINDOW_PAGE: path.join(dir, 'index.html') } as Record<string, string>
    })
    const page = await app.firstWindow()
    await page.waitForFunction(() => document.getElementById('root')!.childElementCount > 0)
    return {
        page,
        app,
        received: () => app.evaluate(() => (globalThis as unknown as { __componentCalls: unknown[][] }).__componentCalls),
        close: async () => {
            await app.close()
            fs.rmSync(dir, { recursive: true, force: true })
        }
    }
}
