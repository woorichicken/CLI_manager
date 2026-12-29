import { expect, test } from '@playwright/test'
import { EventEmitter, once } from 'node:events'
import { WebSocketServer } from 'ws'
import { handleTerminalSocket, type PhoneSocketDeps } from '../../src/main/phone/phoneSockets'
import { openComponentPage } from './fixtures/component-page'

test('T1772 T2007 a phone line stays editable until accepted and survives shell exit', async () => {
    const writes: string[] = []
    const records: string[] = []
    let writable = false
    let alive = true
    let connections = 0
    let waiting = false
    const deps: PhoneSocketDeps = {
        terminals: {
            events: new EventEmitter() as PhoneSocketDeps['terminals']['events'],
            isAlive: () => alive,
            awaitsNewShell: () => waiting,
            exitedScreenId: () => 'ended-1',
            hasTerminal: () => true,
            attachRemote: async () => {
                return { snapshot: '', cols: 80, rows: 24, detach: () => {} }
            },
            writeInput: (_, data) => { writes.push(data); return writable }
        },
        recordPhoneInput: (_, detail) => { records.push(detail) },
        subscribeConversation: () => () => {},
        sessionExists: () => true
    }
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await once(server, 'listening')
    server.on('connection', (socket, request) => {
        connections++
        const screen = new URL(request.url!, 'http://localhost').searchParams.get('ended')
        handleTerminalSocket(socket, 's', 'drive', deps, () => true, screen)
    })
    try {
        const address = server.address()
        if (!address || typeof address === 'string') throw new Error('Missing test port')
        const view = await openComponentPage(`
            import { createRoot } from 'react-dom/client'
            import { PhoneTerminal } from '@r/phone/PhoneTerminal'
            const frames = window.framesReceived = []
            window.WebSocket = class extends WebSocket {
                constructor(url) {
                    super('ws://127.0.0.1:${address.port}/' + new URL(url).search)
                    this.addEventListener('message', event => {
                        const frame = JSON.parse(event.data)
                        if (frame.type === 'snapshot') frames.push(frame.exited ? 'ended' : 'live')
                        if (frame.type === 'exit') frames.push('exit')
                    })
                }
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
            await line.fill('unsent')
            alive = false
            deps.terminals.events.emit('exited', 's', { by: 'program', exitCode: 0 })
            await expect.poll(() => connections).toBeGreaterThan(1)
            await expect(view.page.getByTestId('phone-terminal')).toHaveAttribute('data-status', 'exited', { timeout: 1500 })
            await expect(send).toBeDisabled()
            await expect(line).toHaveValue('unsent')
            const frames = () => view.page.evaluate(() => (window as any).framesReceived as string[])
            await expect.poll(frames).toEqual(['live', 'exit', 'ended', 'exit'])
            for (let retry = 1; retry <= 2; retry++) {
                for (const client of server.clients) client.terminate()
                await expect.poll(frames).toEqual(['live', 'exit', 'ended', 'exit', ...Array(retry).fill('exit')])
            }
            expect((await frames()).filter(frame => frame === 'ended')).toHaveLength(1)
            await expect(line).toHaveValue('unsent')
            waiting = true
            deps.terminals.events.emit('startFailed', 's')
            await expect.poll(async () => (await frames()).at(-1)).toBe('live')
            await expect(line).toHaveValue('unsent')
        } finally {
            await view.close()
        }
    } finally {
        for (const client of server.clients) client.terminate()
        server.close()
    }
})
