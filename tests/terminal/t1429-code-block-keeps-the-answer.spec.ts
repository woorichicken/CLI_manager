import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1429 — One code block does not keep a whole answer from being shown. Whatever its first line says, a block in an answer that
 * arrives in an open Chat is drawn as code or as plain code, and the answers before it, the message box with what is typed in it
 * and the rest of the window stay.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { ChatView } from '@r/components/ChatView'

const at = '2026-01-01T00:00:00.000Z'
const turn = (role: string, text: string) => ({ role, ts: at, parts: [{ kind: 'text', text }] })
const FENCE = String.fromCharCode(96).repeat(3)
const turns = [turn('user', 'Show me some code'), turn('assistant', 'The first answer\\n\\n' + FENCE + 'js\\nconst first = 1\\n' + FENCE)]
let changed = (_: number) => {}
let revision = 1
const transport = {
    getConversation: async () => ({
        sessionId: 's', agent: 'claude', turns: [...turns], totalTurns: turns.length, truncated: false, working: false, inputShown: true,
        prompt: null, queued: [], meta: null, revision
    }),
    subscribe: (_: string, onChange: (revision: number) => void) => { changed = onChange; return () => {} },
    listCommands: async () => [], listBackgroundTasks: async () => ({ tasks: [], moreRunning: 0, serverTime: at }), searchFiles: async () => [],
    getImage: async () => null, getToolOutput: async () => null, openFile: () => {}, openLink: () => {}
}
Object.assign(window, {
    arrive: (word: string) => {
        turns.push(turn('user', 'And one more'), turn('assistant', 'Before the block\\n\\n' + FENCE + word + '\\nthis.x = 1\\n' + FENCE + '\\n\\nAfter the block'))
        changed(++revision)
    }
})
createRoot(document.getElementById('root')!).render(
    <>
        <header data-kind="rest-of-the-window">Another part of the app</header>
        <ChatView sessionId="s" transport={transport as never} onOpenTerminal={() => {}} />
    </>
)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

const answers = () => view.page.getByTestId('chat-answer')

for (const [kind, word] of [['a language it knows', 'python'], ['a word it does not know', 'constructor'], ['another such word', '__proto__']] as const) {
    test(`T1429 a code block that starts with ${kind} leaves the answer and the window as they were`, async () => {
        await view.page.reload()
        await expect(answers()).toHaveCount(1)
        const box = view.page.getByTestId('chat-composer')
        await box.fill('what I was typing')

        await view.page.evaluate((name) => (window as unknown as { arrive: (word: string) => void }).arrive(name), word)

        await expect(answers()).toHaveCount(2)
        await expect(answers().last()).toContainText('Before the block')
        await expect(answers().last()).toContainText('After the block')
        const block = answers().last().locator('[data-chat-code]')
        await expect(block.locator('pre')).toHaveText('this.x = 1')
        if (word !== 'python') await expect(block.locator('pre [class^="hl-"]:not(.hl-line)')).toHaveCount(0)
        await expect(answers().first()).toContainText('The first answer')
        await expect(box).toHaveValue('what I was typing')
        await expect(view.page.locator('[data-kind="rest-of-the-window"]')).toBeVisible()
    })
}
