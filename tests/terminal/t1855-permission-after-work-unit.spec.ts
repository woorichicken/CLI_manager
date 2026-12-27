import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { skipWaits } from './fixtures/skip-waits'

skipWaits()

const ID = 'permission-after-enter'
type Agent = 'claude' | 'codex'
type Phase = 'new work' | 'covered draft' | 'busy with draft' | 'already working'
const rows = (name: string) => readFileSync(join(__dirname, 'fixtures', name + '.txt'), 'utf8').trimEnd().split('\n')

/** Replay separate recordings in the two reads after Enter. No command in the recording is executed. */
async function run(agent: Agent, phase: Phase, source: 'Chat' | 'API') {
    const claude = agent === 'claude'
    const working = rows(claude ? 'claude-345/working' : 'codex-178/working')
    const permission = rows(claude ? 'prompts/claude-2.1.312-permission' : 'prompts/codex-0.166-exec-approval')
    const glyph = claude ? '❯' : '›'
    const text = working.find(line => line.startsWith(glyph))!.slice(1).trim()
    const at = working.findLastIndex(line => line.startsWith(glyph))
    // Plain-text fixtures lose the dim attribute that distinguishes Codex's hint from a draft.
    const box = (draft: string, busy: boolean) => [
        ...working.slice(busy ? 0 : at - 1, at),
        draft ? glyph + ' ' + draft : working[at].replace(/^(› )(.+)$/, '$1\x1b[2m$2\x1b[0m'),
        ...working.slice(at + 1, busy ? undefined : at + 2)
    ]
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => null, hasTerminal: () => true } as never)
    events.emit('created', ID, 120, 48)
    const show = (frame: string[]) => events.emit('output', ID, '\x1b[2J\x1b[H' + frame.join('\r\n'))
    const draft = () => (claude ? mirror.inputBox(ID) : mirror.codexInput(ID))?.typed
    const active = phase === 'already working'
    show(box('', active))
    await mirror.flush(ID)
    const writes: string[] = []
    const writeInput = (_id: string, data: string) => {
        writes.push(data)
        if (data !== '\r') show(box(data, active))
        else {
            expect(draft()).toBe(text)
            expect(mirror.screenStatus(ID).busy).toBe(active)
        }
        return true
    }
    let looks = 0
    const flush = mirror.flush.bind(mirror)
    mirror.flush = async id => {
        if (!writes.includes('\r')) return flush(id)
        const first = ++looks === 1 && phase !== 'covered draft'
        const remaining = phase === 'busy with draft' ? text : ''
        show(first ? box(remaining, true) : permission)
        const caughtUp = await flush(id)
        if (first) {
            expect(mirror.screenStatus(ID).busy).toBe(true)
            expect(draft()).toBe(remaining)
        } else expect(mirror.showsAwaitingInput(ID)).toBe(true)
        return caughtUp
    }
    const quiet = new Proxy({}, { get: () => () => false })
    const session = { id: ID, name: 'Test', cliToolName: agent, cliSessionId: 'c-1' }
    const api = new ControlApiService({
        store: { get: (key: string) => key === 'workspaces' ? [{ id: 'w', name: 'W', path: '/w', sessions: [session] }] : undefined, set: () => {} },
        terminals: {
            events, hasTerminal: () => true, hasChildProcess: () => true, attachedPty: () => null,
            writeInput, foregroundProgram: async () => '42', foregroundReader: async () => 'program'
        },
        mirror, broadcast: () => {}, hookStatus: () => null, relations: quiet, sessionFolders: { list: () => [] }, inbox: quiet, checklists: quiet
    } as unknown as ControlApiDeps)
    const chat = new ConversationService({
        session: () => session, mirror, hasTerminal: () => true, writeInput, agentProcess: async () => '42',
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        type: (id: string, words: string) => api.typeForChat(id, words, undefined, agent), onChange: () => {}
    } as unknown as ConversationServiceDeps)
    const expected = phase === 'new work' ? 'sent' : 'unknown'
    const outcome = source === 'Chat'
        ? await chat.send(ID, text).then(result => result.status === 'sent' && result.notice ? 'unknown' : result.status)
        : await api.sendInput(ID, { text, client: 't1855' }).then(
            result => result.submitted === false ? 'left' : 'sent',
            error => error.code === 'outcome_unknown' && error.details?.written === true ? 'unknown' : Promise.reject(error)
        )
    expect(writes).toEqual([text, '\r'])
    expect(looks).toBeGreaterThan(0)
    if (!mirror.showsAwaitingInput(ID)) await mirror.flush(ID)
    expect(mirror.showsAwaitingInput(ID)).toBe(true)
    expect(outcome).toBe(expected)
}

for (const agent of ['claude', 'codex'] as const) {
    for (const phase of ['new work', 'covered draft', 'busy with draft', 'already working'] as const) {
        for (const source of ['Chat', 'API'] as const) {
            if (phase === 'already working' && source === 'Chat') continue // Chat queues instead of typing.
            test(`T1855 ${agent} ${source} permission after Enter — ${phase}`, () => run(agent, phase, source))
        }
    }
}
