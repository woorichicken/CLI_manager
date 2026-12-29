import fs from 'fs'
import path from 'path'
import { expect, type Page } from '@playwright/test'
import type { ComponentPage } from './component-page'

/** The scenes of T2000–T2003: the real ChatView with a stand-in transport, on the Mac or as the phone draws it. */

export const chatEntry = (styles: string): string => `
${styles}
import { createRoot } from 'react-dom/client'
import { ChatView } from '@r/components/ChatView'
import { setOpenThread } from '@r/components/ChatView/threadSelection'

const query = new URLSearchParams(location.search)
const scene = query.get('scene') ?? 'turns'
const phone = query.get('phone') === '1'
const theme = query.get('theme')
if (phone) { document.documentElement.dataset.phoneTheme = theme ?? 'light'; document.documentElement.classList.toggle('dark', theme === 'dark') }
const at = '2026-01-01T03:04:00.000Z'
const said = (text: string) => ({ role: 'user', ts: at, parts: [{ kind: 'text', text }] })
const answered = (text: string) => ({ role: 'assistant', ts: at, end_ts: at, done: { at, ms: 29000 }, parts: [{ kind: 'text', text }] })
const turns = [said('Which export is slow?'), answered('The monthly one. It reads every order twice.'), said('Fix it, and keep the file names.'), answered('Done. The export now reads each order once, and the names are the same.')]
const option = (index: number, label: string, extra = {}) => ({ index, number: index + 1, label, selected: index === 0, ...extra })
const question = { agent: 'claude', kind: 'question', question: 'Where should the export go?', context: [], multi: false, answerable: true, dialog: 'd', signature: 's',
    options: [option(0, 'The same folder', { description: 'Next to the last one' }), option(1, 'A new folder'), option(2, 'Type something.', { custom: true })] }
const prompts: Record<string, unknown> = {
    question,
    multi: { ...question, multi: true, submitRow: { label: 'Submit', selected: false, after: 2 }, options: [option(0, 'Orders', { checked: true }), option(1, 'Invoices', { checked: false }), option(2, 'Type something', { custom: true, checked: false })] }
}
const calls: unknown[] = []
let current = {
    sessionId: 'parent', sessionName: 'Exports', conversationId: 'c', cwd: '/w', home: '/w', agent: 'claude', inputShown: true, truncated: false, totalTurns: turns.length, revision: 1, turns,
    working: scene === 'queue', meta: { model: 'claude-opus-5', effort: 'high', context: { used: 42000, window: null } }, suggestion: null, prompt: prompts[scene] ?? null,
    queued: scene === 'queue' ? [{ id: 'q1', text: 'Then run the tests' }] : [],
    unsent: scene === 'queue' ? [{ id: 'u1', text: 'And send me the link', reason: 'failed', message: 'It did not go in.' }] : []
}
const thread = { childId: 'thread', name: 'Exports · thread', turnTs: at, turnIndex: 1, forkedAt: 1, status: 'waiting', lastActivityAt: 1, replies: 1 }
let stars: unknown[] = []
const starListeners = new Set<() => void>()
const setStars = (next: unknown[]) => { stars = next; starListeners.forEach((listener) => listener()) }
const transport = {
    getConversation: async (id: string) => ({ ...current, sessionId: id }),
    subscribe: () => () => {},
    send: async (id: string, text: string, options?: unknown) => { calls.push(['send', text, options ?? null]); return scene === 'busy' && !options ? { status: 'rejected', reason: 'input_busy', message: 'Text is left', draft: 'half a line' } : { status: 'sent' } },
    answerPrompt: async (id: string, answer: unknown) => { calls.push(['answer', answer]); return { status: 'answered' } },
    sendQueuedNow: async (id: string, message: string) => { calls.push(['now', message]); return { status: 'rejected', reason: 'awaiting_input', message: 'A question is on screen.' } },
    discardQueued: async (id: string, message: string) => { calls.push(['discard', message]); return true },
    addHideRule: async (rule: unknown) => { calls.push(['rule', rule]); return true },
    listCommands: async () => [], listBackgroundTasks: async () => ({ tasks: [] }), searchFiles: async () => [], getImage: async () => null,
    fork: async (id: string, request: unknown) => { calls.push(['fork', request]); return { status: 'forked', sessionId: 'thread', name: 'Exports · thread', messageSent: true, note: 'The new session is still starting.' } },
    ...(scene === 'thread' ? { getThreads: async (id: string) => (id === 'parent' ? [thread] : []), subscribeThreads: () => () => {} } : {}),
    ...(phone ? {} : { stars: {
        list: () => stars, subscribe: (listener: () => void) => { starListeners.add(listener); return () => starListeners.delete(listener) },
        star: async (sessionId: string, turn: { words: string }) => { setStars([{ id: 'star', ...turn, sessionId, text: turn.words, preview: turn.words, starredAt: 1 }]); return { ok: true } },
        unstar: async () => { setStars([]); return { ok: true } },
        note: async (id: string, text: string) => { calls.push(['note', text]); return { ok: true } },
        wanted: () => null, subscribeWanted: () => () => {}, settle: () => {}, picking: () => null, subscribePicking: () => () => {}
    } })
}
Object.assign(window, { calls, api: new Proxy({}, { get: () => () => () => {} }) })
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { await (window as any).holdCopy; if ((window as any).refuseCopy) throw new Error('no'); calls.push(['copy', text]) } } })
if (scene === 'thread') setOpenThread('parent', 'thread')
const chat = <ChatView sessionId="parent" transport={transport as never} onOpenTerminal={() => {}} fontSize={phone ? 15 : 14} touch={phone && query.get('mouse') !== '1'}
    onSessionLink={() => {}} onRenameSession={async (id, name) => { calls.push(['rename', name]); return true }} onEndSession={() => calls.push(['end'])} onOpenThreadSession={phone ? () => {} : undefined} />
createRoot(document.getElementById('root')!).render(phone
    ? <div className="phone-session-body" style={{ position: 'fixed', inset: 0 }}>{chat}</div>
    : <div style={{ position: 'fixed', inset: 0 }}>{chat}</div>)
`

export const MAC = `import '@r/assets/index.css'\nimport '@r/design/tokens.css'`
const APP_ROOT = process.env.CLIMANAGER_TEST_APP_ROOT ?? path.resolve(__dirname, '../../..')
const PHONE_SHEETS = ['phone-theme', 'phone-chat', 'phone'].filter((name) => fs.existsSync(path.join(APP_ROOT, `src/renderer/src/phone/${name}.css`)))
export const PHONE = [`import '@r/assets/index.css'`, ...PHONE_SHEETS.map((name) => `import '@r/phone/${name}.css'`)].join('\n')

export type Shown = Window & { calls: unknown[][]; refuseCopy?: boolean; holdCopy?: Promise<void> }
export const callsOf = (page: Page): Promise<unknown[][]> => page.evaluate(() => (window as unknown as Shown).calls)

export async function show(view: ComponentPage, scene: string, { width = 1280, height = 800, ...rest }: { width?: number; height?: number; phone?: string; theme?: string; mouse?: string; zoom?: string } = {}): Promise<Page> {
    const { page, app } = view
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width, height })
    const url = new URL(page.url())
    url.search = new URLSearchParams({ scene, ...rest }).toString()
    // what an earlier scene left in the message box
    await page.evaluate((zoom) => { localStorage.clear(); if (zoom) localStorage.setItem('chat-zoom', zoom) }, rest.zoom)
    await page.goto(url.href)
    await expect(page.getByTestId('chat-turn').first()).toBeVisible()
    return page
}

/** Does in each scene what brings its part up. */
export const SCENES: Record<string, (page: Page) => Promise<void>> = {
    turns: async (page) => { await page.getByTestId('chat-turn').last().hover() },
    copied: async (page) => {
        await page.getByTestId('chat-turn').last().hover()
        await page.getByTestId('chat-copy-markdown').last().click()
    },
    'copy-failed': async (page) => {
        await page.evaluate(() => { (window as unknown as Shown).refuseCopy = true })
        await page.getByTestId('chat-turn').last().hover()
        await page.getByTestId('chat-copy-meta').last().click()
    },
    message: async (page) => { await page.locator('[data-role="user"]').last().hover() },
    question: async (page) => {
        // a touch screen's message box takes the typed answer: the card has no field there
        const field = page.getByTestId('chat-prompt-custom-input')
        if (await field.count()) await field.fill('In the archive')
    },
    multi: async (page) => { await expect(page.getByTestId('chat-prompt-multi-submit')).toBeVisible() },
    queue: async (page) => { await expect(page.getByTestId('chat-unsent-retry')).toBeVisible() },
    busy: async (page) => {
        await page.locator('.chat-composer textarea').fill('hello')
        await page.getByTestId('chat-send').click()
        await expect(page.getByTestId('chat-input-busy')).toBeVisible()
    },
    'busy-confirm': async (page) => {
        await SCENES.busy(page)
        await page.getByTestId('chat-input-busy-clear').click()
    },
    reply: async (page) => {
        await page.getByTestId('chat-turn').last().hover()
        await page.getByTestId('chat-reply').last().click()
        await expect(page.getByTestId('chat-reply-card')).toBeVisible()
    },
    model: async (page) => {
        await page.getByTestId('chat-model-chip').click()
        await page.getByTestId('chat-model-option').nth(2).click()
        await expect(page.getByTestId('chat-model-confirm')).toBeVisible()
    },
    fork: async (page) => {
        await page.getByTestId('chat-turn').last().hover()
        await page.getByTestId('chat-fork').last().click({ modifiers: ['Shift'] })
        await expect(page.getByTestId('chat-fork-dialog')).toBeVisible()
    },
    'fork-notice': async (page) => {
        await SCENES.fork(page)
        await page.getByTestId('chat-fork-submit').click()
        await expect(page.getByTestId('chat-fork-notice')).toHaveAttribute('data-state', 'forked')
    }
}
export const MAC_SCENES: Record<string, (page: Page) => Promise<void>> = {
    ...SCENES,
    find: async (page) => {
        await page.getByTestId('chat-find-open').click()
        await page.getByTestId('chat-find-input').fill('export')
        await expect(page.getByTestId('chat-find-count')).toHaveText('1 / 2')
    },
    star: async (page) => {
        await page.getByTestId('chat-turn').last().hover()
        await page.getByTestId('chat-star').last().click()
        await expect(page.getByTestId('chat-star-note')).toBeVisible()
    },
    thread: async (page) => { await expect(page.getByTestId('chat-thread-end')).toBeVisible() },
    'thread-300': async (page) => {
        const foot = page.getByTestId('chat-thread-panel').getByTestId('chat-turn-foot').last()
        await foot.hover()
        await foot.evaluate((element) => element.scrollIntoView({ block: 'end' }))
    },
    'thread-name': async (page) => {
        await page.getByTestId('chat-thread-rename').click()
        await expect(page.getByTestId('chat-thread-rename-input')).toBeVisible()
    }
}
const DRAWN_AS: Record<string, string> = { 'thread-name': 'thread', 'thread-300': 'thread', 'busy-confirm': 'busy', copied: 'turns', 'copy-failed': 'turns' }
export const sceneOf = (name: string): string => DRAWN_AS[name] ?? name
