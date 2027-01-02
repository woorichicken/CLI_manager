import { expect, test } from '@playwright/test'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { WebSocket, WebSocketServer } from 'ws'
import { handleChatSocket, type PhoneSocketDeps } from '../../src/main/phone/phoneSockets'
import { createPhoneChatTransport } from '../../src/renderer/src/phone/phoneChatTransport'

/**
 * T2263 — The phone's Chat is read, then its socket opens: a question that comes up between the two is on the page as soon
 * as the socket is there, not at the next change. Later changes come as before, each once. No Electron.
 */

const SESSION = 't2263-session'

for (const when of ['opening the chat', 'the socket came back'] as const) {
    test(`T2263 a question that came up before the socket was there is read: ${when}`, async () => {
        let shown = 'working'
        let meanwhile = (): void => {}
        const listeners = new Set<(revision: number) => void>()
        const deps = { subscribeConversation: (_: string, on: (revision: number) => void) => { listeners.add(on); return () => listeners.delete(on) } } as unknown as PhoneSocketDeps
        const server = createServer()
        const sockets = new WebSocketServer({ server })
        sockets.on('connection', (ws) => {
            meanwhile()
            handleChatSocket(ws, SESSION, deps)
        })
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
        const globals = {
            document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
            window: Object.assign(new EventTarget(), { location: { protocol: 'http:', host: `127.0.0.1:${(server.address() as AddressInfo).port}` }, setTimeout: (run: () => void) => setTimeout(run, 10), clearTimeout }),
            WebSocket
        }
        const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
        for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true })
        const page: string[] = []
        const read = (): void => void page.push(shown)
        const question = (): void => { shown = 'question' }
        let close = (): void => {}
        try {
            if (when === 'opening the chat') meanwhile = question
            close = createPhoneChatTransport().subscribe(SESSION, read)
            read()
            if (when === 'the socket came back') {
                await expect.poll(() => listeners.size).toBe(1)
                meanwhile = question
                for (const ws of sockets.clients) ws.terminate()
            }
            await expect.poll(() => page.at(-1), { timeout: 3_000 }).toBe('question')
            const before = page.length
            shown = 'answered'
            for (const on of listeners) on(7)
            await expect.poll(() => page.slice(before)).toEqual(['answered'])
        } finally {
            close()
            for (const [key, descriptor] of saved) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor)
                else Reflect.deleteProperty(globalThis, key)
            }
            for (const ws of sockets.clients) ws.terminate()
            sockets.close()
            server.close()
        }
    })
}
