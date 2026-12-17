import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'

/**
 * T508 — fb-1217-chat W1 (lead's review of fb134ed3): after the Enter the send asks whether the prompt left the
 * agent's box. A box that could not be read at all (none on screen) counted as «it went» — a Claude whose screen went
 * blank or unrecognised reported a send that never happened. Now, for an agent whose box this app reads, no box is
 * «went» only when the screen moved on (a turn working, a question, a `/` command's panel); otherwise the send is
 * reported not submitted and Enter is not pressed into the unread screen again.
 */

const SESSION = 's-claude'
const COLS = 100
const RULE = '─'.repeat(COLS - 3)
const BANNER = [' ▐▛███▛█   Claude Code v2.1.351', '']

function claudeScreen(afterEnter: 'box' | 'blank' | 'working' | 'panel') {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: 30 }), hasTerminal: () => true } as never)
    events.emit('created', SESSION, COLS, 30)
    let draft = ''
    let entered = false
    const draw = (): void => {
        let rows: string[]
        if (!entered) rows = [...BANNER, RULE, `❯ ${draft}`, RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)']
        else if (afterEnter === 'blank') rows = ['']
        else if (afterEnter === 'panel') rows = [' Settings', '', '  Theme      Dark', '', ' Esc to close']
        else if (afterEnter === 'working') rows = [...BANNER, `❯ ${draft}`, '', '✻ Working… (1s · ↓ 12 tokens)', RULE, '❯ ', RULE, '  esc to interrupt']
        else rows = [...BANNER, `❯ ${draft}`, '', RULE, '❯ ', RULE]
        events.emit('output', SESSION, `\x1b[2J\x1b[H${rows.join('\r\n')}`)
    }
    draw()
    const writes: string[] = []
    const terminals = Object.assign(new EventEmitter(), {
        events: new EventEmitter(),
        hasTerminal: (id: string) => id === SESSION,
        writeInput: (_id: string, data: string) => {
            writes.push(data)
            if (data === '\r') entered = true
            else draft += data
            draw()
        }
    })
    const data: Record<string, unknown> = {
        workspaces: [{ id: 'w1', name: 'W1', path: '/work/w1', sessions: [{ id: SESSION, name: 'Claude', cwd: '/work/w1', cliToolName: 'claude' }] }]
    }
    const quiet = new Proxy({}, { get: () => () => false })
    const service = new ControlApiService({
        store: { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) },
        terminals,
        mirror,
        broadcast: () => {},
        hookStatus: () => null,
        relations: quiet,
        sessionFolders: { list: () => [] },
        inbox: quiet,
        checklists: quiet
    } as unknown as ControlApiDeps)
    return { service, writes }
}

test.describe('T508 a send whose agent box is gone from an unread screen is not counted as sent', () => {
    test('the screen goes blank after Enter: not submitted, Enter pressed once only', async () => {
        test.setTimeout(30_000)
        const { service, writes } = claudeScreen('blank')
        expect(await service.typeForChat(SESSION, 'are you there')).toBe(false)
        expect(writes.filter((data) => data === '\r').length).toBe(1)
    })

    test('the box comes back empty: sent', async () => {
        const { service, writes } = claudeScreen('box')
        expect(await service.typeForChat(SESSION, 'are you there')).toBe(true)
        expect(writes.filter((data) => data === '\r').length).toBe(1)
    })

    test('a turn working with its box: sent', async () => {
        const { service } = claudeScreen('working')
        expect(await service.typeForChat(SESSION, 'are you there')).toBe(true)
    })

    test('a `/` command opens its panel (no box): sent', async () => {
        const { service } = claudeScreen('panel')
        expect(await service.typeForChat(SESSION, '/config')).toBe(true)
    })
})
