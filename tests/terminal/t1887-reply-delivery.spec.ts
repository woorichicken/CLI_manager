import { expect, test } from '@playwright/test'
import { DRAFT_TARGET_CHANGED, type ChatAgent, type ChatSendOptions } from '../../src/shared/conversation'
import { openComponentPage } from './fixtures/component-page'
import { replyService } from './fixtures/reply-service'

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { InboxReplyBox } from '@r/components/Inbox/InboxReply'
const root = createRoot(document.getElementById('root')!)
root.render(<span />)
window.showReply = ({ id, snapshot, fail }) => {
    window.api = {
        getConversation: async () => {
            if (fail) { fail = false; throw new Error('read failed') }
            return snapshot
        },
        sendChatMessage: (sid, words, options) => window.deliver(words, options)
    }
    root.render(<InboxReplyBox requestId="r" sessionId="s" conversationId={id} onClose={() => {}} />)
}
`

async function openReply(agent: ChatAgent, id?: string, remote = false, read: 'normal' | 'fail' | 'ahead' = 'normal') {
    const { service, state } = replyService(agent, remote)
    state.id = id
    const windowPage = await openComponentPage(ENTRY)
    const { page } = windowPage
    const close = async () => { service.forget('s'); await windowPage.close() }
    try {
        const snapshot = await service.getConversation('s', 1)
        await page.exposeFunction('deliver', (words: string, options?: ChatSendOptions) => service.send('s', words, undefined, options))
        await page.evaluate(args => (window as any).showReply(args), { id: read === 'ahead' ? undefined : id, snapshot, fail: read === 'fail' })
        const box = page.getByTestId('inbox-reply-input')
        await box.fill('reply')
        const status = page.getByTestId('inbox-reply-status')
        const enter = async () => {
            await box.press('Enter')
            await expect(status).toHaveAttribute('data-state', /^(sent|rejected)$/)
        }
        return { state, box, status, enter, close }
    } catch (error) {
        await close()
        throw error
    }
}

for (const name of ['claude', 'codex', 'opencode', 'agy', 'remote'] as const) {
    for (const timing of ['known', 'late', 'during paste', 'unknown', 'changed']) {
        test('T1887 reply to ' + name + ' with ID ' + timing, async () => {
            const initial = timing === 'known' || timing === 'changed' ? 'first' : undefined
            const { state, enter, status, close } = await openReply(name === 'remote' ? 'codex' : name, initial, name === 'remote')
            try {
                if (timing === 'late' || timing === 'changed') state.id = 'second'
                state.discoverOnPaste = timing === 'during paste'
                await enter()
                if (timing === 'changed') {
                    expect(state.keys).toEqual([])
                    await expect(status).toHaveText(DRAFT_TARGET_CHANGED)
                    await enter()
                }
                expect(state.keys).toEqual(['reply', '\r'])
                await expect(status).toHaveAttribute('data-state', 'sent')
            } finally { await close() }
        })
    }
}

for (const read of ['fail', 'ahead'] as const) {
    test('T1887 the first snapshot ' + read + ' is not evidence of a different conversation', async () => {
        const { state, box, enter, close } = await openReply('codex', 'first', false, read)
        try {
            await box.fill('edited')
            await enter()
            expect(state.keys).toEqual(['edited', '\r'])
        } finally { await close() }
    })
}

for (const moved of [false, true]) {
    test('T1887 a confirmed conversation survives a question and edits' + (moved ? ' until it changes again' : ''), async () => {
        const { state, box, status, enter, close } = await openReply('codex', 'first')
        try {
            state.id = 'second'
            state.question = true
            await enter()
            await expect(status).toHaveText(DRAFT_TARGET_CHANGED)
            await enter()
            await expect(status).toContainText('asking a question')
            state.question = false
            await box.fill('edited')
            if (moved) {
                state.id = 'third'
                await enter()
                await expect(status).toHaveText(DRAFT_TARGET_CHANGED)
            }
            expect(state.keys).toEqual([])
            await enter()
            expect(state.keys).toEqual(['edited', '\r'])
        } finally { await close() }
    })
}
