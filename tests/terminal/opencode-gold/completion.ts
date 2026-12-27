import { setTimeout as delay } from 'node:timers/promises'
import { until, type Gold } from './live'
import { send, sinceEnter } from './observe'

export const word = '/goldreview'

export function prepare(g: Gold) {
    const config = JSON.parse(g.env.OPENCODE_CONFIG_CONTENT)
    config.command = { goldreview: { template: 'Review $ARGUMENTS', description: 'Gold review' } }
    g.env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config)
}

// Schedule from the PTY write even on revisions which report success prematurely.
export async function duringCompletion(g: Gold, route: string, lag: number, ...keys: string[]) {
    const sending = send(g, route, word)
    if (!await until(async () => await sinceEnter(g) >= 0)) throw new Error('Missing first Enter, sender=' + await sending)
    await delay(Math.max(0, lag + 110 - await sinceEnter(g)))
    // Renderer IPC takes the same path through TerminalManager as a direct keystroke.
    for (const key of keys) await g.key(key, 15)
    return sending
}

/** OpenCode opens a dialog when a button is released over a message. Escape closes it and leaves the input as it was. */
export async function outcome(g: Gold, name: string, lag: number, start: number) {
    await delay(lag + 600)
    const { text } = await g.capture(name)
    const dialog = text.includes('Search actions')
    if (dialog) await g.key('\x1b', lag + 350)
    const after = await g.capture(name + '-closed')
    return {
        dialog,
        runs: g.rows().slice(start).filter(row => row.type === 'user').length,
        reverted: /messages? reverted/.test(text + after.text) || !after.text.includes('first-message'),
        kept: /┃\s+\/goldreview\s*$/m.test(after.text)
    }
}
