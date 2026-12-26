import { test, expect } from '@playwright/test'
import { EventEmitter } from 'node:events'
import Module from 'node:module'
import type { WebSocket } from 'ws'
import { handleTerminalSocket } from '../../src/main/phone/phoneSockets'
import type { PhoneTerminalServerMessage } from '../../src/shared/phone'

function loadManager() {
    type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
    const loader = Module as unknown as { _load: Loader }
    const load = loader._load
    const path = require.resolve('../../src/main/TerminalManager')
    const cached = require.cache[path]
    try {
        loader._load = function (request, parent, main) {
            if (request === 'node-pty') return {}
            if (request === 'electron') return { ipcMain: { handle: () => {}, on: () => {} }, BrowserWindow: { getAllWindows: () => [] } }
            return load.call(this, request, parent, main)
        }
        delete require.cache[path]
        return require(path).TerminalManager as typeof import('../../src/main/TerminalManager').TerminalManager
    } finally {
        loader._load = load
        if (cached) require.cache[path] = cached
        else delete require.cache[path]
    }
}

const TerminalManager = loadManager()
for (const state of ['running', 'starting', 'waiting']) {
    test('T1779 terminal keys and lines belong to one shell · ' + state, async () => {
        const manager = new TerminalManager()
        const inside = manager as any
        const written: string[] = []
        const pty = { write: (data: string) => written.push(data) }
        if (state === 'running') inside.terminals.set('s', pty)
        if (state === 'starting') {
            inside.attachedPtys.set('s', {})
            inside.daemonStartInput.set('s', [])
        }
        if (state === 'waiting') inside.hostLost.add('s')
        manager.attachRemote = async () => ({ snapshot: '', cols: 80, rows: 24, detach: () => {} })
        const replies: PhoneTerminalServerMessage[] = []
        const socket = Object.assign(new EventEmitter(), {
            OPEN: 1, readyState: 1, bufferedAmount: 0,
            send: (raw: string) => replies.push(JSON.parse(raw))
        })
        const send = (data: string, lineId?: number) => socket.emit('message', JSON.stringify({ type: lineId ? 'line' : 'input', data, lineId }))
        try {
            handleTerminalSocket(socket as unknown as WebSocket, 's', 'drive', {
                terminals: manager, recordPhoneInput: () => {}, subscribeConversation: () => () => {}, sessionExists: () => true
            }, () => true)
            await Promise.resolve()
            send('sample', 1)
            if (state === 'running') {
                send('second', 2)
                send('\x03')
                send('\x1b')
                send('\x1b[A')
                send('\r')
                await expect.poll(() => replies.find((m) => m.type === 'accepted')).toEqual({ type: 'accepted', lineId: 1 })
                expect(written).toEqual(['sample', '\x03', '\x1b', '\x1b[A', '\r', '\r'])
                expect(replies.filter((m) => m.type === 'error').map((m) => m.lineId)).toEqual([2])
            } else if (state === 'starting') {
                await expect.poll(() => replies.find((m) => m.type === 'accepted' || m.type === 'error')).toEqual({ type: 'accepted', lineId: 1 })
                expect(written).toEqual([])
                inside.terminals.set('s', pty)
                inside.attachedPtys.set('s', pty)
                inside.flushStartInput('s')
                expect(written).toEqual(['sample', '\r'])
                expect(inside.daemonStartInput.size).toBe(0)
            } else {
                await expect.poll(() => replies.some((m) => m.type === 'error')).toBe(true)
                expect(manager.awaitsNewShell('s')).toBe(true)
                expect(written).toEqual([])
            }
        } finally {
            socket.emit('close')
        }
    })
}
