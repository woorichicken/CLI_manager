import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { readPrompt } from '../../src/main/promptScreen'
import { MAC, PHONE } from './fixtures/chat-parts-page'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2079 — the card of Codex's usage-limit menu, drawn by the real ChatView from what the reader makes of the screen. `T2079_SHOTS=<folder>`. */

const SCREEN = [
    '• Registered. The report is in.',
    '',
    '  Approaching rate limits',
    '  Switch to gpt-6-luna for lower credit usage?',
    '',
    '',
    '› 1. Switch to gpt-6-luna                   Fast and affordable model for easier tasks.',
    '  2. Keep current model',
    '  3. Keep current model (never show again)  Hide future rate limit reminders about switching models',
    '',
    '  enter select · esc back'
]

const entry = (styles: string, phone: boolean): string => `
${styles}
import { createRoot } from 'react-dom/client'
import { ChatView } from '@r/components/ChatView'
const phone = ${phone}
if (phone) document.documentElement.dataset.phoneTheme = 'light'
const at = '2026-01-01T03:04:00.000Z'
const turns = [
    { role: 'user', ts: at, parts: [{ kind: 'text', text: 'Register it and report back.' }] },
    { role: 'assistant', ts: at, end_ts: at, done: { at, ms: 29000 }, parts: [{ kind: 'text', text: 'Registered. The report is in.' }] }
]
const answers = []
const transport = {
    getConversation: async (sessionId) => ({ sessionId, sessionName: 'Sample', conversationId: 'c', cwd: '/w', home: '/w', agent: 'codex', inputShown: false, truncated: false,
        totalTurns: turns.length, revision: 1, turns, working: false, meta: null, suggestion: null, prompt: ${JSON.stringify(readPrompt(SCREEN, 'codex'))}, queued: [], unsent: [] }),
    subscribe: () => () => {},
    send: async () => ({ status: 'sent' }),
    answerPrompt: async (_, answer) => { answers.push(answer.optionIndex); return { status: 'answered' } },
    listCommands: async () => [], listBackgroundTasks: async () => ({ tasks: [] }), searchFiles: async () => [], getImage: async () => null
}
Object.assign(window, { answers, api: new Proxy({}, { get: () => () => () => {} }) })
createRoot(document.getElementById('root')).render(
    <div className={phone ? 'phone-session-body' : undefined} style={{ position: 'fixed', inset: 0 }}>
        <ChatView sessionId="sample" transport={transport} onOpenTerminal={() => {}} fontSize={phone ? 15 : 14} touch={phone} />
    </div>)
`

for (const [place, sizes] of [['mac', [[1200, 800], [480, 800]]], ['phone', [[390, 844]]]] as const) {
    test(`T2079 the card on the ${place}: the title, the question, three options and Cancel, each answering for itself`, async () => {
        let view: ComponentPage | undefined
        try {
            view = await openComponentPage(entry(place === 'mac' ? MAC : PHONE, place === 'phone'), { appStyles: true })
            const page: Page = view.page
            for (const [width, height] of sizes) {
                await page.setViewportSize({ width, height })
                const card = page.getByTestId('chat-prompt-card')
                await expect(card).toBeVisible({ timeout: 5_000 })
                await expect(card).toHaveAttribute('data-answerable', 'true')
                await expect(page.getByTestId('chat-prompt-question')).toHaveText('Switch to gpt-6-luna for lower credit usage?')
                await expect(page.getByTestId('chat-prompt-context')).toHaveText('Approaching rate limits')
                const options = page.getByTestId('chat-prompt-option')
                await expect(options).toHaveText([
                    '1Switch to gpt-6-lunaFast and affordable model for easier tasks.',
                    '2Keep current model',
                    '3Keep current model (never show again)Hide future rate limit reminders about switching models',
                    '•Cancel'
                ])
                expect(await card.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
                if (process.env.T2079_SHOTS) await page.screenshot({ path: path.join(process.env.T2079_SHOTS, `card-${place}-${width}x${height}.png`) })
                await page.evaluate(() => void ((window as unknown as { answers: number[] }).answers.length = 0))
                for (const index of [0, 1, 2, 3]) await options.nth(index).click()
                expect(await page.evaluate(() => (window as unknown as { answers: number[] }).answers)).toEqual([0, 1, 2, 3])
            }
        } finally {
            await view?.close()
        }
    })
}
