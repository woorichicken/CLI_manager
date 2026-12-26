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

/** The app's stylesheet as its build makes it: tailwind writes the classes that the components drawn here use. */
const appStylesheet = {
    name: 'app-stylesheet',
    setup: (build: { onLoad: (on: { filter: RegExp }, load: (file: { path: string }) => Promise<{ contents: string; loader: string }>) => void }) => {
        build.onLoad({ filter: /[\\/]assets[\\/]index\.css$/ }, async ({ path: from }) => {
            const [postcss, tailwind, config] = ['postcss', 'tailwindcss', path.join(REPO_ROOT, 'tailwind.config.cjs')].map((name) => require(name))
            const made = await postcss([tailwind({ ...config, content: [path.join(RENDERER, '**/*.{ts,tsx}')] })]).process(fs.readFileSync(from, 'utf-8'), { from })
            return { contents: made.css, loader: 'css' }
        })
    }
}

/**
 * Draws a few of the renderer's components in a window of their own, without the app, its build, a shell or a
 * `window.api`: `entry` is the page's script (TSX; `@r/…` is src/renderer/src) and makes the api it needs itself.
 * `appStyles` lays them out as the app does. Without it nothing has a style: fine for a few boxes under each other, but
 * parts that the app puts side by side or over one another can cover what is to be pressed.
 */
export async function openComponentPage(entry: string, { appStyles = false } = {}): Promise<ComponentPage> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-component-'))
    const esbuild = require(require.resolve('esbuild', { paths: [require.resolve('vite')] })) as { build: (options: Record<string, unknown>) => Promise<unknown> }
    await esbuild.build({
        stdin: { contents: appStyles ? `${entry}\nimport '@r/assets/index.css'` : entry, loader: 'tsx', resolveDir: path.join(REPO_ROOT, 'src/renderer/src'), sourcefile: 'entry.tsx' },
        outfile: path.join(dir, 'page.js'),
        bundle: true,
        format: 'iife',
        jsx: 'automatic',
        // one React, also when RENDERER's checkout has a node_modules of its own
        alias: { '@r': RENDERER, react: path.join(REPO_ROOT, 'node_modules/react'), 'react-dom': path.join(REPO_ROOT, 'node_modules/react-dom') },
        nodePaths: [path.join(REPO_ROOT, 'node_modules')],
        define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false', 'import.meta.env': '{}' },
        plugins: appStyles ? [appStylesheet] : [],
        loader: { '.css': appStyles ? 'css' : 'empty', '.md': 'text', '.png': 'dataurl', '.mp4': 'dataurl', '.woff2': 'dataurl', '.svg': 'dataurl' },
        logLevel: 'silent'
    })
    fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><meta charset="utf-8">${appStyles ? '<link rel="stylesheet" href="page.css">' : ''}<body><div id="root"></div><script src="page.js"></script>`)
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
