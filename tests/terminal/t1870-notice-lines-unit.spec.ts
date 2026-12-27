import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { appLog } from '../../src/main/appLog'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { noticeLine } from '../../src/main/NoticeStore'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'

const text = noticeLine({ text: ['one', 'two', 'three', 'four', 'five'].join('\n'), until: null })
const pasted = '\x1b[200~' + text + '\x1b[201~'
const folded = readFileSync(join(__dirname, 'fixtures/prompts/claude-2.1.358-notice-fold.txt'), 'utf8').trimEnd()
const rule = '─'.repeat(100)
const workingRow = { claude: '✻ Galloping… (3s · esc to interrupt)', codex: '• Working (1s • esc to interrupt)' }
const id = 'session'

for (const agent of ['claude', 'codex'] as const) {
    const unconfirmed = agent === 'claude' ? 'left' : 'unknown'
    const working = workingRow[agent]
    for (const [redraw, status, delay = 2960] of [
        ['empty', 'sent'], ['busy', 'sent'], ['unreadable', 'unknown'], ['edit', 'unknown'],
        ['interrupted', 'unknown'], ['replaced', 'unknown'], ['returns', 'left'], ['still busy with draft', 'left'],
        ['key after submission', 'sent', 0], ['key during foreground check', 'sent', 0],
        ['on time', unconfirmed, 0], ['on time with draft', agent === 'claude' ? 'left' : 'sent', 0], ['at delay limit', 'sent', 3050], ['over delay limit', unconfirmed, 3051],
        ['restart after a minute', unconfirmed, 60_000]
    ] as const) {
        test(`T1870 ${agent} notice confirmation: ${redraw}`, async () => {
            const events = new EventEmitter()
            const mirror = new TerminalMirror({ events, getSize: () => null, hasTerminal: () => true } as never)
            events.emit('created', id, 100, 30)
            const show = (screen: string) => events.emit('output', id, '\x1b[2J\x1b[H' + screen.replace(/\n/g, '\r\n'))
            const empty = agent === 'claude' ? [rule, '❯ ', rule].join('\n') : '› \x1b[2mAsk Codex to do anything\x1b[0m'
            const next = agent === 'claude' ? [rule, '❯ x', rule].join('\n') : '› x'
            const draft = agent === 'claude' ? folded : '› ' + text.replace(/\n/g, '\n  ')
            show('\x1b[?2004h' + empty)
            await mirror.flush(id)
            const writes: string[] = []
            const now = Date.now
            const log = appLog.event
            const delays: object[] = []
            let clock = now()
            const taken = redraw === 'key after submission' || redraw === 'key during foreground check'
            let interrupted = false
            let pty = {}
            const attachedPty = () => pty
            let reads = 0
            const screenStatus = mirror.screenStatus.bind(mirror)
            mirror.screenStatus = (sessionId) => {
                const result = screenStatus(sessionId)
                if (writes.includes('\r') && ++reads === 1) {
                    if (redraw === 'on time' || redraw === 'on time with draft') clock += 2750
                    setTimeout(() => {
                        clock += 250 + delay
                        interrupted = redraw === 'interrupted' || redraw === 'key after submission'
                        if (redraw === 'replaced') pty = {}
                        if (redraw === 'unreadable') show(working)
                        else if (taken) show(working + '\n' + (interrupted ? next : empty))
                        else if (redraw === 'edit') show(draft.replace(/[❯›]/, '$& extra'))
                        else if (redraw === 'still busy with draft' || redraw === 'on time with draft') show(working + '\n' + draft)
                        else show((redraw === 'busy' ? working + '\n' : '') + empty)
                    }, 0)
                } else if (reads === 2 && redraw === 'returns') show(draft)
                return result
            }
            const writeInput = (_id: string, data: string) => {
                writes.push(data)
                if (data !== '\r') show(draft)
                else if (writes.length > 2) show(empty)
                else Date.now = () => clock
                return true
            }
            const session = { id, name: 'S', cliToolName: agent, cliSessionId: 'c' }
            const api = new ControlApiService({
                store: { get: (key: string) => key === 'workspaces' ? [{ id: 'w', sessions: [session] }] : undefined },
                terminals: {
                    events, hasTerminal: () => true, hasChildProcess: () => true, attachedPty, writeInput,
                    foregroundProgram: async () => {
                        if (redraw === 'key during foreground check' && reads > 0) interrupted = true
                        return '42'
                    },
                    foregroundReader: async () => 'program',
                    personTypedSince: () => interrupted, noticeInterruptedSince: () => interrupted
                },
                mirror, hookStatus: () => null, broadcast: () => {}
            } as unknown as ControlApiDeps)
            const chat = new ConversationService({
                session: () => session, mirror, hasTerminal: () => true, writeInput, attachedPty,
                reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
                agentProcess: async () => '42', agentAgeSeconds: async () => null, type: api.typeForChat.bind(api), onChange: () => {}
            } as unknown as ConstructorParameters<typeof ConversationService>[0])
            try {
                appLog.event = (event, fields = {}) => {
                    if (event === 'notice-poll-late') delays.push(fields)
                }
                const attempt = await chat.deliverNotice(id, text, 0)
                const enters = redraw === 'on time with draft' && agent === 'codex' ? ['\r', '\r'] : ['\r']
                expect(writes).toEqual([pasted, ...enters])
                if (taken) expect(interrupted).toBe(true)
                expect(attempt).toEqual({ status })
                expect(delays).toEqual(delay ? [{ lateMs: delay }] : [])
            } finally {
                appLog.event = log
                Date.now = now
                mirror.disposeAll()
            }
        })
    }
}
