import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Gold } from './live'

// Delay only output, upstream of both the mirror and renderer. Input, the real
// OpenCode process, its database and the sender's timers continue at normal speed.
export async function observe(g: Gold, lag: number) {
    const electron = g.app!.app
    await electron.evaluate(({ app }, ms) => {
        const load = process.getBuiltinModule('node:module')!.createRequire(app.getAppPath() + '/package.json')
        const terminal = load('node-pty/lib/terminal').Terminal.prototype
        const write = terminal.write
        const stats = { writes: [] as string[], frames: 0, enterAt: 0 }
        Object.assign(globalThis, { goldStats: stats })
        let started = false
        terminal.write = function (data: string) {
            if (!started) {
                started = true
                const output = this._onData
                const fire = output.fire.bind(output)
                output.fire = (chunk: string) => {
                    stats.frames++
                    if (ms) setTimeout(fire, ms, chunk)
                    else fire(chunk)
                }
            }
            if (data === '\r' && !stats.enterAt) stats.enterAt = performance.now()
            stats.writes.push(String(data))
            return write.call(this, data)
        }
    }, lag)
    return () => electron.evaluate(() => {
        const stats = (globalThis as typeof globalThis & { goldStats: { writes: string[], frames: number, enterAt: number } }).goldStats
        const frames = stats.frames
        stats.frames = stats.enterAt = 0
        return { data: stats.writes.splice(0).join(''), frames }
    })
}

export async function send(g: Gold, route: string, text: string) {
    if (route === 'Chat') return g.page.evaluate(async text => {
        const result = await window.api.sendChatMessage('t1830', text)
        return result.status === 'rejected' ? 'rejected' : result.notice ? 'unconfirmed' : result.status
    }, text)
    const { url, token } = JSON.parse(readFileSync(join(g.env.CLIMANAGER_HOME, 'control-api.json'), 'utf8'))
    const response = await fetch(url + '/v1/sessions/t1830/input', {
        method: 'POST', body: JSON.stringify({ text }),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'X-Client-Name': 'gold' }
    })
    const body = await response.json()
    if (response.ok) return body.submitted === false ? 'rejected' : 'sent'
    if (JSON.stringify(body).includes('outcome_unknown')) return 'unconfirmed'
    if (/awaiting_input|input_busy/.test(JSON.stringify(body))) return 'rejected'
    throw new Error('Unexpected input response ' + response.status)
}

export function sinceEnter(g: Gold) {
    return g.app!.app.evaluate(() => {
        const { enterAt } = (globalThis as typeof globalThis & { goldStats: { enterAt: number } }).goldStats
        return enterAt ? performance.now() - enterAt : -1
    })
}

/** Runs `keys` through the terminal's own input path right after `text` is written, before its Enter. */
export function duringInput(g: Gold, text: string, keys: { data: string; at: number }[]) {
    return g.app!.app.evaluate(({ app, ipcMain }, { text, keys }) => {
        const load = process.getBuiltinModule('node:module')!.createRequire(app.getAppPath() + '/package.json')
        const terminal = load('node-pty/lib/terminal').Terminal.prototype
        const write = terminal.write
        terminal.write = function (data: string) {
            const result = write.call(this, data)
            if (String(data).includes(text)) {
                terminal.write = write
                for (const key of keys) setTimeout(() => ipcMain.emit('terminal-input', {}, 't1830', key.data), key.at)
            }
            return result
        }
    }, { text, keys })
}
