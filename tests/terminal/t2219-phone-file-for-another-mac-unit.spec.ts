import { test, expect } from '@playwright/test'
import fs from 'fs'
import type http from 'http'
import Module from 'module'
import os from 'os'
import path from 'path'
import { Readable } from 'stream'
import type { PhoneApiDeps } from '../../src/main/phone/phoneApi'

/**
 * T2219 — A phone's file is saved on this Mac, so a session on another Mac refuses it, whatever the page knew when it was
 * picked. A session on this Mac takes it.
 */

/** phoneSetup registers its IPC with Electron as it is built. */
function withoutElectron<T>(load: () => T): T {
    const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown }
    const real = loader._load
    loader._load = function (request, ...rest) {
        return request === 'electron' ? { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [] }, powerMonitor: { getSystemIdleTime: () => 0 } } : real.call(this, request, ...rest)
    }
    try {
        return load()
    } finally {
        loader._load = real
    }
}
/* eslint-disable @typescript-eslint/no-require-imports */
const { setupPhone } = withoutElectron(() => require('../../src/main/phone/phoneSetup') as typeof import('../../src/main/phone/phoneSetup'))
const { handlePhoneApi } = withoutElectron(() => require('../../src/main/phone/phoneApi') as typeof import('../../src/main/phone/phoneApi'))
/* eslint-enable @typescript-eslint/no-require-imports */

let dir = ''
const tmp = process.env.TMPDIR
test.beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2219-'))
    process.env.TMPDIR = dir
})
test.afterEach(() => {
    if (tmp === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = tmp
    fs.rmSync(dir, { recursive: true, force: true })
})

async function attach(id: string): Promise<{ answer: { status: string; path?: string; message?: string }; recorded: string[] }> {
    const session = (sessionId: string, more = {}) => ({ id: sessionId, name: sessionId, cwd: '/w', type: 'regular', cliToolName: 'claude', ...more })
    const data: Record<string, unknown> = {
        settings: {},
        workspaces: [{ id: 'w', name: 'W', path: '/w', sessions: [
            session('here'),
            session('over-ssh', { remote: { host: 'ssh://me@mini:22' } }),
            session('in-its-app', { remote: { host: 'mini', via: 'daemon' } }),
            session('its-own', { remote: { host: 'mini', via: 'daemon', hostOwned: true } }),
            session('opened-from-there', { fromOtherMac: { from: 'MacBook' } })
        ] }]
    }
    const recorded: string[] = []
    const phone = setupPhone({
        store: { get: (key: string) => structuredClone(data[key]), set: () => undefined }, userDataDir: dir, staticDir: dir, mask: {}, broadcast: () => undefined,
        recentSessions: () => [], sidebarSessionOrder: () => null, toldByApprovalAlerts: () => false, screenStatus: { states: () => [], follow: () => () => undefined },
        terminals: { hasTerminal: () => true }, mirror: { hasExited: () => false }, eventLog: { record: (_id: string, _kind: string, detail: string) => recorded.push(detail) }, conversation: { onQueueChange: () => undefined }
    } as never)
    const req = Object.assign(Readable.from([Buffer.from('photo')]), { method: 'POST', headers: { 'content-type': 'application/octet-stream' } })
    let body = ''
    const res = { statusCode: 200, headersSent: false, writeHead(status: number) { this.statusCode = status }, setHeader: () => undefined, end: (text: unknown) => { body = String(text) } }
    const url = `/api/phone/chat/${id}/attach?name=photo.jpg`
    await handlePhoneApi(Object.assign(req, { url }) as unknown as http.IncomingMessage, res as unknown as http.ServerResponse, new URL(url, 'http://127.0.0.1'),
        { ...(phone.server as unknown as { deps: PhoneApiDeps }).deps, access: { level: 'full', role: 'drive' }, stillAllowed: () => true } as unknown as PhoneApiDeps)
    return { answer: JSON.parse(body), recorded }
}

for (const id of ['over-ssh', 'in-its-app', 'its-own']) {
    test(`T2219 a phone's file for a session on another Mac is refused (${id})`, async () => {
        const { answer, recorded } = await attach(id)
        expect(answer).toEqual({ status: 'rejected', reason: 'unreadable', message: 'Attachments are saved on this Mac, where the agent on mini cannot read them.' })
        expect(recorded).toEqual([])
        expect(fs.existsSync(path.join(dir, 'climanager-chat'))).toBe(false)
    })
}

for (const id of ['here', 'opened-from-there']) {
    test(`T2219 a phone's file for a session on this Mac is saved here (${id})`, async () => {
        const { answer, recorded } = await attach(id)
        expect(answer.status).toBe('attached')
        expect(fs.readFileSync(answer.path!, 'utf-8')).toBe('photo')
        expect(recorded).toEqual(['attached a file'])
    })
}
