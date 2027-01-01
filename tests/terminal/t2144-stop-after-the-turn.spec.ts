import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2144 — Stop pressed as the turn ends has nothing left to stop: no error stays over the box. A Stop that failed still says why,
 * also one refused while an answer streams in and the screen shows no sign of work: the turn goes on. So does one with a message
 * still to go to the agent: the next turn is about to start.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { ChatView } from '@r/components/ChatView'

const query = new URLSearchParams(location.search)
const reason = query.get('reason')
const then = query.get('then')
const user = { role: 'user', ts: '2027-01-01T00:00:00Z', parts: [{ kind: 'text', text: 'Write it' }] }
const answer = (extra, part) => ({ role: 'assistant', ts: '2027-01-01T00:00:01Z', parts: [{ kind: 'text', text: 'Written', ...part }], ...extra })
const ENDS = {
    answered: [user, answer({}, { phase: 'final_answer' })],
    timed: [user, answer({ done: { at: '2027-01-01T00:00:02Z' } })],
    silent: [{ ...user, done: { at: '2027-01-01T00:00:02Z', noReply: true } }],
    streaming: [user], midway: [user, answer({})],
    next: [user, answer({ done: { at: '2027-01-01T00:00:02Z' } }, { phase: 'final_answer' }), { ...user, ts: '2027-01-01T00:00:03Z' }],
    again: [user, answer({}, { phase: 'final_answer' })]
}
ENDS.waits = ENDS.left = ENDS.elsewhere = ENDS.unsent = ENDS.answered
const message = { id: 'q', text: 'And then this' }
const queued = () => (then === 'waits' || (then === 'left' && !stops) ? [message] : [])
let working = true
let stops = 0
let readsAfterStop = 0
let changed = () => {}
const transport = {
    getConversation: async () => {
        if (stops && then === 'unread') throw new Error('gone')
        if (stops && then === 'elsewhere' && ++readsAfterStop === 1) await new Promise((done) => setTimeout(done, 1_000))
        const turns = (stops && ENDS[then]) || [user]
        return { sessionId: 's', agent: 'claude', turns, totalTurns: turns.length, truncated: false, working, inputShown: true, prompt: null, queued: queued(), ...(then === 'elsewhere' && stops ? { sentFromQueue: [{ ...message, at: Date.now() }] } : {}), unsent: then === 'unsent' ? [{ ...message, reason: 'failed', message: 'It did not go.' }] : [], meta: null, revision: stops + 1 }
    },
    subscribe: (_, onChange) => { changed = onChange; return () => {} },
    listCommands: async () => [], searchFiles: async () => [], listBackgroundTasks: async () => ({ tasks: [], moreRunning: 0, serverTime: 1 }),
    interrupt: async () => { stops++; working = reason !== 'not_working' || then === 'again'; changed(); return { status: 'rejected', reason, message: 'Refused: ' + reason } }
}
Object.assign(window, { stops: () => stops, api: {} })
createRoot(document.getElementById('root')).render(<ChatView sessionId="s" transport={transport} />)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

const stop = async (reason: string, then = ''): Promise<void> => {
    const url = new URL(view.page.url())
    url.search = `?reason=${reason}&then=${then}`
    await view.page.goto(url.href)
    await view.page.getByTestId('chat-stop').click()
    await expect.poll(() => view.page.evaluate(() => (window as unknown as { stops: () => number }).stops())).toBe(1)
}

for (const how of ['answered', 'timed', 'silent', 'unsent']) {
    test(`T2144 a turn already over (${how}) leaves no error`, async () => {
        await stop('not_working', how)
        await expect(view.page.getByTestId('chat-stop')).toHaveCount(0)
        await view.page.waitForTimeout(200)
        await expect(view.page.getByTestId('chat-composer-note')).toHaveCount(0)
    })
}

for (const how of ['streaming', 'midway', 'next', 'again', 'unread', 'waits', 'left', 'elsewhere']) {
    test(`T2144 a Stop that reached nothing while the turn goes on says so (${how})`, async () => {
        await stop('not_working', how)
        await expect(view.page.getByTestId('chat-composer-note')).toContainText('Refused: not_working')
    })
}

for (const reason of ['not_stopped', 'not_running', 'revoked']) {
    test(`T2144 a Stop refused with ${reason} says so`, async () => {
        await stop(reason)
        await expect(view.page.getByTestId('chat-composer-note')).toContainText(`Refused: ${reason}`)
    })
}
