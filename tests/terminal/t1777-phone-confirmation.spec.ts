import { test, expect } from '@playwright/test'
import { EventEmitter, once } from 'node:events'
import { WebSocketServer } from 'ws'
import { handleTerminalSocket, type PhoneSocketDeps } from '../../src/main/phone/phoneSockets'
import { openComponentPage } from './fixtures/component-page'

const uncertain = 'No confirmation. Check the terminal before sending again.'
for (const scenario of ['keys', 'closed', 'timeout', 'reconnected', 'pending', 'revoked', 'replaced', 'declined']) {
    test('T1777 a terminal line has one delivery and a clear outcome · ' + scenario, async () => {
        const writes: string[] = []
        let allowed = true
        let pty = {}
        const frames: string[] = []
        const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
        await once(server, 'listening')
        const terminals = {
            events: new EventEmitter() as PhoneSocketDeps['terminals']['events'],
            attachRemote: async () => ({ snapshot: '$ ', cols: 80, rows: 24, detach: () => {} }),
            attachedPty: () => pty,
            writeInput: (_: string, data: string) => {
                writes.push(data)
                if (scenario === 'closed') for (const client of server.clients) client.terminate()
                if (scenario === 'revoked') allowed = false
                if (scenario === 'replaced') pty = {}
                return scenario !== 'declined' || data !== '\r'
            }
        }
        server.on('connection', (socket) => {
            socket.on('message', (raw) => frames.push(JSON.parse(String(raw)).data))
            handleTerminalSocket(socket, 's', 'drive', {
                terminals, recordPhoneInput: () => {}, subscribeConversation: () => () => {}, sessionExists: () => true
            }, () => allowed)
        })
        try {
            const address = server.address()
            if (!address || typeof address === 'string') throw new Error('Missing test port')
            const view = await openComponentPage(`
                import { createRoot } from 'react-dom/client'
                import { PhoneTerminal } from '@r/phone/PhoneTerminal'
                window.WebSocket = class extends WebSocket {
                    constructor() {
                        super('ws://127.0.0.1:${address.port}')
                        if (${['timeout', 'pending', 'keys', 'reconnected'].includes(scenario)}) {
                            this.addEventListener('message', (event) => {
                                if (JSON.parse(event.data).type !== 'accepted') return
                                event.stopImmediatePropagation()
                                window.release = () => this.onmessage?.(event)
                            })
                        }
                    }
                }
                createRoot(document.getElementById('root')).render(<PhoneTerminal sessionId="s" deviceRole="drive" />)
            `)
            try {
                const { page } = view
                const line = page.getByTestId('phone-terminal-line')
                const notice = page.getByTestId('phone-terminal-notice')
                await page.getByTestId('phone-terminal-type').click()
                await line.fill('sample')
                await page.getByTestId('phone-terminal-send').click()
                await expect.poll(() => writes[0]).toBe('sample')
                if (scenario === 'pending' || scenario === 'keys') {
                    await page.waitForFunction(() => !!(window as any).release)
                    expect(await line.isEditable()).toBe(false)
                    expect(writes).toEqual(['sample', '\r'])
                    if (scenario === 'keys') {
                        await expect(page.getByTestId('phone-terminal-send')).toBeDisabled()
                        for (const name of ['^C', 'Esc', '↑', '↓', '←', '→', '⏎']) {
                            await page.getByTestId('phone-key-bar').getByRole('button', { name, exact: true }).click()
                        }
                        await expect.poll(() => writes.slice(2), { timeout: 1000 }).toEqual(['\x03', '\x1b', '\x1b[A', '\x1b[B', '\x1b[D', '\x1b[C', '\r'])
                    }
                    await page.evaluate(() => (window as any).release())
                    await expect(line).toHaveValue('')
                    await expect(line).toBeEditable()
                } else if (scenario === 'revoked' || scenario === 'replaced' || scenario === 'declined') {
                    await expect(notice).toBeVisible({ timeout: 800 })
                    await expect(line).toHaveValue('sample')
                    expect(writes).toEqual(scenario === 'declined' ? ['sample', '\r'] : ['sample'])
                } else {
                    if (scenario === 'reconnected') {
                        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
                    }
                    await expect(notice).toHaveText(uncertain, { timeout: scenario === 'timeout' ? 12000 : 1200 })
                    if (scenario === 'timeout') await page.evaluate(() => (window as any).release())
                    await expect(line).toHaveValue('sample')
                    await expect(line).toBeEditable()
                    await expect.poll(() => writes, { timeout: 600 }).toEqual(['sample', '\r'])
                }
                expect(frames).toEqual(scenario === 'keys' ? ['sample', ...writes.slice(2)] : ['sample'])
            } finally {
                await view.close()
            }
        } finally {
            for (const socket of server.clients) socket.terminate()
            server.close()
        }
    })
}
