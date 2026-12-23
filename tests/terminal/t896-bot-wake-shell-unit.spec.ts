import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import Module from 'node:module'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'

/**
 * T896 — a bot whose agent ended leaves its shell in front: a line typed there runs as a command. Every wake now asks
 * the check webhooks already used. A webhook needs the bot confirmed in front; any other wake is refused only when
 * the shell certainly is.
 */
type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
const loader = Module as unknown as { _load: Loader }
const load = loader._load
loader._load = function (request, parent, isMain) {
    if (request === 'node-pty') return {}
    if (request === 'electron') return { ipcMain: { handle: () => {}, on: () => {} }, BrowserWindow: { getAllWindows: () => [] } }
    return load.call(this, request, parent, isMain)
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { isShellInput } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
loader._load = load

const LONG_AGO = { shellSince: 0 }
type Front = string | { shellSince: number } | null

/** Types one wake's line while `front` answers who is in front, given what was written so far. */
async function wake(front: (writes: string[], looks: number) => Front, requireForeground: true | 'not-shell' = 'not-shell', asksAt = Infinity) {
    const writes: string[] = []
    let looks = 0
    const box = () => ({ typed: writes.includes('\r') ? '' : writes.join('') })
    const service = new ControlApiService({
        store: { get: () => [{ id: 'ws', sessions: [{ id: 'bot', initialCommand: 'claude', cliToolName: 'claude' }] }], set() {} },
        terminals: {
            events: new EventEmitter(), hasTerminal: () => true,
            foregroundBotProcess: async () => front(writes, ++looks), hasChildProcess: async () => true,
            writeInput(_id: string, value: string) { writes.push(value) }
        },
        mirror: {
            attach() {}, flush: async () => {}, hasExited: () => false, bracketedPaste: () => false,
            showsAwaitingInput: () => looks >= asksAt, showsBusy: () => false, showsIdleInputBox: () => false, lastOutputAt: () => 0, inputBox: box
        }
    } as unknown as ControlApiDeps)
    const result = await service['typeAndSubmit']('bot', { text: 'touch /tmp/x', submit: true, refuseDraft: true, requireForeground })
        .catch((error: { code: string; message: string; details?: unknown }) => ({ code: error.code, message: error.message, details: error.details }))
    return { result, writes, looks }
}

test('T896 a shell in front refuses the wake before a single character', async () => {
    const { result, writes } = await wake(() => LONG_AGO)
    expect(writes).toEqual([])
    expect(result).toMatchObject({ code: 'no_foreground', details: { written: false }, message: expect.stringContaining('Nothing was typed') })
})

test('T896 an agent that ends after the text went in gets no Enter', async () => {
    const { result, writes } = await wake((written) => (written.length ? LONG_AGO : '42:10'))
    expect(writes).toEqual(['touch /tmp/x'])
    expect(result).toMatchObject({ code: 'no_foreground', details: { written: true }, message: expect.not.stringContaining('Nothing was typed') })
})

test('T896 what cannot be told, and another program in front for a moment, do not stop the wake', async () => {
    for (const front of [() => null, (written: string[]) => (written.length ? '77:20' : '42:10'), (written: string[]) => (written.length ? null : '42:10')]) {
        expect(await wake(front)).toMatchObject({ result: true, writes: ['touch /tmp/x', '\r'] })
    }
})

test('T896 a shell that has just started is waited for: its agent may still be on its way', async () => {
    const since = Date.now()
    const { result, writes, looks } = await wake((_written, look) => (look < 3 ? { shellSince: since } : '42:10'))
    expect(result).toBe(true)
    expect(writes).toEqual(['touch /tmp/x', '\r'])
    expect(looks).toBeGreaterThanOrEqual(4)
})

test('T896 an agent that comes up on a question while the wake waits gets nothing typed', async () => {
    const since = Date.now()
    const { result, writes } = await wake((_written, look) => (look < 3 ? { shellSince: since } : '42:10'), 'not-shell', 3)
    expect(writes).toEqual([])
    expect(result).toMatchObject({ code: 'awaiting_input' })
})

test('T896 a webhook still needs the bot itself confirmed', async () => {
    for (const front of [() => null, () => LONG_AGO, (written: string[]) => (written.length ? '77:20' : '42:10')]) {
        const { result, writes } = await wake(front, true)
        expect(writes).not.toContain('\r')
        expect(result).toMatchObject({ code: 'no_foreground' })
    }
})

test('T896 only a shell that reads commands is a shell in front', () => {
    const row = (argv: string, pid = 20) => ({ pid, ppid: 1, pgid: pid, tpgid: pid, startedAt: 0, command: argv.split(' ')[0], argv })
    for (const argv of ['-zsh', '/bin/zsh -l', 'bash', 'zsh -il', '-bash']) expect(isShellInput(row(argv), 10, []), argv).toBe(true)
    expect(isShellInput(row('/bin/zsh /x/init', 10), 10, []), "the terminal's own shell").toBe(true)
    for (const argv of ['/bin/sh ./bot.sh', '/bin/zsh -c eval ls', 'bash -lc ls', 'node cli.js', 'claude', 'vim']) expect(isShellInput(row(argv), 10, []), argv).toBe(false)
})
