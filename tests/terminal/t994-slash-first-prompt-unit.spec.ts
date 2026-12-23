import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { TerminalMirror } from '../../src/main/TerminalMirror'

/**
 * T994 — `/` words typed while the agent still starts. A `/` command's panel hides the input box, so no box after Enter
 * read as «it went» — also when the agent had drawn no box yet. The Enter typed before the agent reads keys is lost and
 * the words then sit in its box, answered as sent (f323: 4 of 4 with an agent that takes 6s to start).
 */
const RULE = '─'.repeat(70)
const HINT = { claude: '  ⏵⏵ bypass permissions on (shift+tab to cycle)', codex: '  ← for agents · ? for shortcuts' }
const PANEL = [' Settings', '', '  Theme      Dark', '', ' Esc to close']
type Agent = keyof typeof HINT

/** An agent that reads keys from `startsMs` on (null: never); what came before is in its box without the Enter. */
function starting(agent: Agent, startsMs: number | null, after: 'box' | 'panel' | 'plain' = 'box') {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 100, rows: 30 }), hasTerminal: () => true } as never)
    events.emit('created', 's', 100, 30)
    const writes: string[] = []
    let draft = ''
    let reads = false
    const show = (rows: string[]): void => void events.emit('output', 's', `\x1b[2J\x1b[H${rows.join('\r\n')}`)
    const box = (): void => after === 'plain' ? show(['', '> ' + draft]) : show(['', RULE, `${agent === 'claude' ? '❯' : '›'} ${draft}`, RULE, HINT[agent]])
    const start = (): void => {
        reads = true
        events.emit('output', 's', '\x1b[?2004h')
        box()
    }
    show(['% agent'])
    if (startsMs === 0) start()
    else if (startsMs !== null) setTimeout(start, startsMs)
    const service = new ControlApiService({
        store: { get: () => [{ id: 'w', name: 'w', path: '/', sessions: [{ id: 's', name: 's', cwd: '/', cliToolName: agent }] }], set() {} },
        terminals: {
            events: new EventEmitter(), hasTerminal: () => true, attachedPty: () => 'pty', foregroundProgram: async () => '42', foregroundBotProcess: async () => '42:1',
            writeInput(_id: string, data: string) {
                writes.push(data)
                if (data !== '\r') draft += data.replace(/\x1b\[20[01]~/g, '')
                else if (reads) draft = ''
                if (!reads) return
                if (data === '\r' && after === 'panel') show(PANEL)
                else box()
            }
        },
        mirror, hookStatus: () => null, relations: {}, broadcast() {}
    } as unknown as ControlApiDeps)
    return { send: (text: string) => service.typeForChat('s', text), loop: (text: string) => service.typeIntoLoop('s', text, agent), enters: () => writes.filter((data) => data === '\r').length, draft: () => draft }
}

test.describe.configure({ mode: 'parallel', timeout: 40_000 })

for (const agent of ['claude', 'codex'] as const) {
    for (const text of ['/pitch-deck from my notes', '/clear']) {
        test(`T994 ${agent}: ${text} typed before the agent draws its box is sent once it is there`, async () => {
            const { send, enters, draft } = starting(agent, 1_500)
            expect(await send(text)).toBe(true)
            expect(draft()).toBe('')
            expect(enters()).toBe(2)
        })
    }

    test(`T994 ${agent}: a loop's first words are held to the same`, async () => {
        const late = starting(agent, 1_500)
        expect(await late.loop('/pitch-deck from my notes')).toBe('submitted')
        expect(late.draft()).toBe('')
        const never = starting(agent, null)
        expect(await never.loop('/clear')).toBe('stuck')
        const open = starting(agent, 0, 'panel')
        expect(await open.loop('/config')).toBe('submitted')
        expect(open.enters()).toBe(1)
    })

    test(`T994 ${agent}: an agent that never draws a box is not «sent», and Enter is not pressed again`, async () => {
        const { send, enters } = starting(agent, null)
        expect(await send('/clear')).toBe(false)
        expect(enters()).toBe(1)
    })

    test(`T994 ${agent}: a command with no box after it still counts as sent: a panel in an open or a starting session, a screen without a box`, async () => {
        const open = starting(agent, 0, 'panel')
        const asked = Date.now()
        expect(await open.send('/config')).toBe(true)
        expect(Date.now() - asked).toBeLessThan(2_000)
        expect(open.enters()).toBe(1)
        const plain = starting(agent, 0, 'plain')
        expect(await plain.send('/clear')).toBe(true)
        expect(plain.enters()).toBe(1)
        const late = starting(agent, 1_500, 'panel')
        expect(await late.send('/config')).toBe(true)
        expect(late.enters()).toBe(2)
    })
}
