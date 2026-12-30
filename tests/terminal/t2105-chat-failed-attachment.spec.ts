import { expect, test } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

const entry = (pendingPick = false) => `
import { createRoot } from 'react-dom/client'
import { Composer } from '@r/components/ChatView/Composer'

const transport = {
    listCommands: async () => [],
    attachFile: async (_, file) => {
        if (file.name === 'pending.png') await new Promise(resolve => { window.finishCopy = resolve })
        return file.name === 'failed.png' || file.name === 'pending.png'
            ? { status: 'rejected', reason: 'unreadable', message: 'Could not copy the file.' }
            : { status: 'attached', path: '/host/' + file.name }
    }
}
const sent = []
window.sent = sent
window.confirmations = 0
createRoot(document.getElementById('root')).render(
    <Composer sessionId="s" transport={transport} preferences={{}} agentName="Claude" promptOptions={${pendingPick} ? [1, 2] : null}
        touch={${pendingPick}} pendingPick={${pendingPick}} onConfirmPick={() => window.confirmations++}
        onSend={async text => { sent.push(text); return { status: 'sent' } }} />
)
`

for (const good of [false, true]) {
    test(`T2105 a failed attachment keeps the words${good ? ' and the other attachment' : ''} until removed`, async () => {
        const view = await openComponentPage(entry())
        try {
            const { page } = view
            const box = page.getByTestId('chat-composer')
            const send = page.getByTestId('chat-send')
            const sent = () => page.evaluate(() => (window as typeof window & { sent?: string[] }).sent)
            const names = good ? ['good.png', 'failed.png'] : ['failed.png']
            await box.fill('See this')
            await page.getByTestId('chat-attach-input').setInputFiles(names.map(name => ({ name, mimeType: 'image/png', buffer: Buffer.from(name) })))
            const failed = page.getByTestId('chat-attachment').filter({ hasText: 'failed.png' })
            await expect(failed).toHaveAttribute('data-state', 'error')
            await box.press('Enter')
            expect(await sent()).toEqual([])
            await expect(box).toHaveValue('See this')
            await expect(send).toBeDisabled()
            await expect(page.getByTestId('chat-composer-note')).toContainText('Could not copy the file.')
            await expect(page.getByTestId('chat-attachment')).toHaveCount(names.length)
            await failed.getByRole('button').click()
            await expect(page.getByTestId('chat-composer-note')).toHaveCount(0)
            await expect(send).toBeEnabled()
            await send.click()
            expect(await sent()).toEqual([good ? '@/host/good.png See this' : 'See this'])
            await expect(box).toHaveValue('')
        } finally {
            await view.close()
        }
    })
}

test('T2105 the empty touch composer confirms a pending pick after an unrelated attachment fails', async () => {
    const view = await openComponentPage(entry(true))
    try {
        const { page } = view
        const send = page.getByTestId('chat-send')
        const attachment = page.getByTestId('chat-attachment')
        await page.getByTestId('chat-attach-input').setInputFiles({ name: 'pending.png', mimeType: 'image/png', buffer: Buffer.from('file') })
        await expect(attachment).toHaveAttribute('data-state', 'attaching')
        await expect(send).toBeDisabled()
        await page.evaluate(() => (window as typeof window & { finishCopy: () => void }).finishCopy())
        await expect(attachment).toHaveAttribute('data-state', 'error')
        const box = page.getByTestId('chat-composer')
        await box.fill('See this')
        await expect(send).toBeDisabled()
        await box.fill('')
        await expect(send).toBeEnabled()
        await send.click()
        expect(await page.evaluate(() => {
            const { confirmations, sent } = window as typeof window & { confirmations: number; sent: string[] }
            return { confirmations, sent }
        })).toEqual({ confirmations: 1, sent: [] })
        await expect(attachment).toHaveAttribute('data-state', 'error')
    } finally {
        await view.close()
    }
})
