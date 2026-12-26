import { expect, test } from '@playwright/test'
import { EventEmitter, once } from 'node:events'
import { WebSocketServer } from 'ws'
import { handleTerminalSocket, type PhoneSocketDeps } from '../../src/main/phone/phoneSockets'
import { openComponentPage } from './fixtures/component-page'

test('T1772 a phone line stays editable until the terminal accepts it', async () => {
    const writes: string[] = []
    const records: string[] = []
    let writable = false
    const deps: PhoneSocketDeps = {
        terminals: {
            events: new EventEmitter() as PhoneSocketDeps['terminals']['events'],
            attachRemote: async () => ({ snapshot: '', cols: 80, rows: 24, detach: () => {} }),
            writeInput: (_, data) => { writes.push(data); return writable }
        },
        recordPhoneInput: (_, detail) => { records.push(detail) },
        subscribeConversation: () => () => {},
        sessionExists: () => true
    }
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await once(server, 'listening')
    server.on('connection', (socket) => handleTerminalSocket(socket, 's', 'drive', deps, () => true))
    try {
        const address = server.address()
        if (!address || typeof address === 'string') throw new Error('Missing test port')
        const view = await openComponentPage(`
            import { createRoot } from 'react-dom/client'
            import { PhoneTerminal } from '@r/phone/PhoneTerminal'
            window.WebSocket = class extends WebSocket {
                constructor() { super('ws://127.0.0.1:${address.port}') }
            }
            createRoot(document.getElementById('root')).render(<PhoneTerminal sessionId="s" deviceRole="drive" />)
        `)
        try {
            const line = view.page.getByTestId('phone-terminal-line')
            const send = view.page.getByTestId('phone-terminal-send')
            await view.page.getByTestId('phone-terminal-type').click()
            await line.fill('my line')
            for (let attempt = 1; attempt <= 2; attempt++) {
                await send.click()
                await expect.poll(() => writes.length).toBeGreaterThanOrEqual(attempt)
                await expect(view.page.getByTestId('phone-terminal-notice')).toBeVisible({ timeout: 2000 })
                expect(await line.inputValue()).toBe('my line')
                expect(writes).toEqual(Array(attempt).fill('my line'))
                expect(records).toHaveLength(0)
            }
            writable = true
            await send.click()
            await expect.poll(() => writes.slice(2)).toEqual(['my line', '\r'])
            await expect(line).toHaveValue('')
            expect(records).toHaveLength(2)
            await expect(view.page.getByTestId('phone-terminal-notice')).toHaveCount(0)
        } finally {
            await view.close()
        }
    } finally {
        for (const client of server.clients) client.terminate()
        server.close()
    }
})
