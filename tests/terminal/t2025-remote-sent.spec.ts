import { expect, test } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

test('T2025 remote messages stay visible while the transcript catches up', async () => {
    const { app, page, close } = await openComponentPage(`
        import '@r/design/tokens.css'
        import { createRoot } from 'react-dom/client'
        import { ChatView } from '@r/components/ChatView'
        const at = Date.now()
        let notify, revision = 1, arrived = false, caughtUp = false
        const words = ['Review the draft', 'Check the notes']
        const transport = {
            getConversation: async sessionId => ({
                sessionId, agent: 'claude', remoteHost: 'Studio', working: false, inputShown: true, revision,
                catchingUpWith: caughtUp ? undefined : 'Studio', queued: [], meta: null, prompt: null,
                sentFromQueue: arrived ? [] : [{ id: 'q1', text: words[1], at }],
                turns: arrived ? words.map(text => ({ role: 'user', ts: new Date(at).toISOString(), parts: [{kind:'text', text}] })) : [],
                totalTurns: arrived ? 2 : 0, truncated: false
            }),
            subscribe: (_, fn) => { notify = fn; return () => {} },
            send: async () => ({status:'sent'}), listCommands: async () => [], listBackgroundTasks: async () => ({tasks: []}), searchFiles: async () => []
        }
        window.tick = (done, ready = done) => { Date.now = () => at + 90000; arrived = done; caughtUp = ready; notify(++revision) }
        createRoot(document.getElementById('root')).render(<ChatView sessionId="s" transport={transport} onOpenTerminal={() => {}} />)
    `, { appStyles: true })
    try {
        await page.getByTestId('chat-composer').fill('Review the draft')
        await page.getByTestId('chat-send').click()
        const waiting = page.getByTestId('chat-sent-bubble')
        await expect(waiting.filter({ hasText: 'Review the draft' })).toBeVisible()
        await page.evaluate('window.tick(false)')
        await page.waitForTimeout(1300)
        expect((await waiting.allTextContents()).sort()).toEqual(['Check the notes', 'Review the draft'])
        await page.evaluate('window.tick(false, true)')
        await page.waitForTimeout(1200)
        for (const width of [1280, 900]) {
            await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 720), width)
            await page.waitForFunction(w => innerWidth === w, width)
            if (process.env.LISTS_SHOTS) await page.screenshot({ path: `${process.env.LISTS_SHOTS}/remote-${width}.png` })
        }
        expect(await waiting.count()).toBe(2)
        await page.evaluate('window.tick(true)')
        await expect(waiting).toHaveCount(0)
        await expect(page.getByText('Check the notes', { exact: true })).toHaveCount(1)
    } finally { await close() }
})
