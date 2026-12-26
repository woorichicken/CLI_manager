import { test, expect } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'

const SESSION = 's1'
const COLS = 100
const RULE = '─'.repeat(COLS - 3)

function rig(onText: () => void) {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: 30 }), hasTerminal: () => true } as never)
    events.emit('created', SESSION, COLS, 30)
    let draft = ''
    const prompts: string[] = []
    const draw = () => events.emit('output', SESSION, `\x1b[2J\x1b[H⏺ done\r\n\r\n${RULE}\r\n❯ ${draft}\r\n${RULE}\r\n  ? for shortcuts\x1b[4;${3 + draft.length}H`)
    draw()
    const terminals = Object.assign(new EventEmitter(), {
        events: new EventEmitter(),
        hasTerminal: (id: string) => id === SESSION,
        attachedPty: () => undefined,
        writeInput: (_id: string, data: string) => {
            if (data === '\r') { if (draft) { prompts.push(draft); draft = '' } }
            else { draft += data.replace(/\x1b\[20[01]~/g, ''); onText() }
            draw()
            return true
        }
    })
    return { mirror, terminals, prompts, box: () => draft }
}

test('T1778 the chat identifies an interrupted delivery and where the words may be', async () => {
    let cliSessionId = 'first'
    const r = rig(() => { cliSessionId = 'second' })
    const data: Record<string, unknown> = { workspaces: [{ id: 'w1', name: 'W1', path: '/work/w1', sessions: [{ id: SESSION, name: 'C', cwd: '/work/w1', cliToolName: 'claude' }] }] }
    const quiet = new Proxy({}, { get: () => () => false })
    const api = new ControlApiService({
        store: { get: (k: string) => data[k], set: (k: string, v: unknown) => void (data[k] = v) },
        terminals: r.terminals, mirror: r.mirror, broadcast: () => {}, hookStatus: () => null,
        relations: quiet, sessionFolders: { list: () => [] }, inbox: quiet, checklists: quiet
    } as unknown as ControlApiDeps)
    const chat = new ConversationService({
        session: () => ({ cwd: '/work/w1', cliSessionId, cliToolName: 'claude' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror: r.mirror,
        hasTerminal: () => true,
        writeInput: (id, d) => r.terminals.writeInput(id, d),
        agentProcess: async () => '4242',
        type: (id, text, allowed) => api.typeForChat(id, text, allowed),
        onChange: () => undefined
    })
    const first = await chat.getConversation(SESSION)
    const result = await chat.send(SESSION, 'ship it', undefined, { draftTarget: first.draftTarget })
    chat.forget(SESSION)
    expect(r.prompts).toEqual([])
    expect(r.box()).toBe('ship it')
    expect(result).toMatchObject({ status: 'rejected', reason: 'conversation_changed', message: expect.stringMatching(/conversation.*terminal/i) })
})
