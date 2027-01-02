import { EventEmitter } from 'node:events'
import { ControlApiService, type ControlApiDeps, type SendInputInput } from '../../../src/main/ControlApiService'
import { ConversationService } from '../../../src/main/ConversationService'
import { TerminalMirror } from '../../../src/main/TerminalMirror'
import { TranscriptReader } from '../../../src/main/TranscriptReader'
import { TerminalManager } from './terminal-manager'

export const ID = 's'
export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))
export interface Question { q: string; options: string[] }
interface Pane { questions?: Question[]; working?: boolean; draft?: string; echoMs?: number; slowEscape?: boolean; losesEnter?: boolean }

/** Claude Code 2.1.358 reads what comes this soon after a lone Escape as Alt+key; text marked as a paste it reads whole. */
const ESCAPE_ALONE_MS = 60
const RULE = '─'.repeat(118)

/** One Claude Code pane that the Chat and an API caller use at once: the real services and screen copy over a drawn input box, turn and menus. */
export async function twoSenders({ questions = [], working = false, draft = '', echoMs = 0, slowEscape = false, losesEnter = false }: Pane = {}) {
    const events = new EventEmitter()
    const terminalEvents = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 120, rows: 40 }), hasTerminal: () => true } as never)
    events.emit('created', ID, 120, 40)
    if (slowEscape) events.emit('output', ID, '\x1b[?2004h')
    let escapeAt = -Infinity
    const pane = { draft, working, questions: [...questions], at: 0, closed: false }
    const keys: Array<{ at: number; from: 'chat' | 'api' | 'person'; data: string }> = []
    const prompts: string[] = []
    const chosen: string[] = []
    const draw = (): void => {
        const [asked] = pane.questions
        const rows = asked
            ? [RULE, ' ☐ Pick ', '', asked.q, '', ...asked.options.map((option, i) => `${i === pane.at ? '❯' : ' '} ${i + 1}. ${option}`), '', 'Enter to select · ↑/↓ to navigate · Esc to cancel']
            : ['⏺ Ready', ...(pane.working ? ['', '✻ Working… (3s · ↓ 12 tokens · esc to interrupt)'] : []), '', RULE, `❯ ${pane.draft}`, RULE, '  ? for shortcuts']
        events.emit('output', ID, `\x1b[2J\x1b[H${rows.join('\r\n')}`)
    }
    const pick = (option: number): void => {
        chosen.push(pane.questions.shift()!.options[option])
        pane.at = 0
    }
    const take = (from: 'chat' | 'api', data: string): boolean => {
        if (pane.closed) return false
        keys.push({ at: performance.now(), from, data })
        if (slowEscape && !data.startsWith('\x1b') && performance.now() - escapeAt < ESCAPE_ALONE_MS) data = data.slice(1)
        escapeAt = data === '\x1b' ? performance.now() : -Infinity
        const [asked] = pane.questions
        if (asked) {
            if (data === '\x1b[B') pane.at = Math.min(pane.at + 1, asked.options.length - 1)
            else if (data === '\x1b[A') pane.at = Math.max(pane.at - 1, 0)
            else if (data === '\r') pick(pane.at)
            else if (asked.options[Number(data) - 1]) pick(Number(data) - 1)
        } else if (data === '\x1b') pane.working = false
        else if (data === '\r') {
            if (losesEnter) return true
            if (pane.draft) prompts.push(pane.draft)
            pane.draft = ''
        } else if (data === '\x15') pane.draft = ''
        else if (data === '\x7f') pane.draft = pane.draft.slice(0, -1)
        else if (data !== '\x0b' && !/^\x1b[[O][A-D]$/.test(data)) pane.draft += data.replace(/\x1b\[20[01]~/g, '')
        if (echoMs) setTimeout(draw, echoMs)
        else draw()
        return true
    }
    const manager = new TerminalManager()
    let writer: 'chat' | 'api' = 'chat'
    const inside = manager as unknown as { terminals: Map<string, object>; escapedWithin?(id: string, ms: number): boolean }
    inside.terminals.set(ID, { pid: 1, write: (data: string) => take(writer, data) })
    const write = (from: 'chat' | 'api', data: string): boolean => {
        if (!slowEscape) return take(from, data)
        writer = from
        return manager.writeInput(ID, data, from === 'api' ? 'control' : 'direct')
    }
    draw()
    await mirror.flush(ID)
    const quiet = new Proxy({}, { get: () => () => false })
    const alive = (): boolean => !pane.closed
    const typedByPerson = (_id: string, at: number): boolean => keys.some((key) => key.from !== 'api' && key.at >= at)
    const workspaces = [{ id: 'w', name: 'W', path: '/tmp/w', sessions: [{ id: ID, name: 'S', cliToolName: 'claude' }] }]
    const api = new ControlApiService({
        store: { get: (key: string) => (key === 'workspaces' ? workspaces : undefined), set: () => {} },
        mirror, broadcast: () => {}, hookStatus: () => null, relations: quiet, sessionFolders: { list: () => [] }, inbox: quiet, checklists: quiet,
        terminals: {
            events: terminalEvents, hasTerminal: alive, hasChildProcess: async () => true, attachedPty: () => 'pty', foregroundProgram: async () => '42',
            foregroundReader: async () => 'program', foregroundBotProcess: async () => '42:1', awaitsNewShell: () => false,
            writeInput: (_id: string, data: string) => write('api', data), personTypedSince: typedByPerson, noticeInterruptedSince: typedByPerson,
            escapedWithin: (id: string, ms: number) => inside.escapedWithin?.(id, ms) ?? false
        },
        remoteHosts: () => [], noteApiInput: () => {}, pendingAgent: () => undefined
    } as unknown as ControlApiDeps)
    const chat = new ConversationService({
        session: () => ({ name: 'S', cliToolName: 'claude' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror, hasTerminal: alive, attachedPty: () => 'pty', agentProcess: async () => '42', agentAgeSeconds: async () => null, onChange: () => {},
        typing: api.typing,
        cardAnsweredAt: api.cardAnsweredAt,
        writeInput: (_id: string, data: string) => write('chat', data),
        type: (id: string, text: string, allowed: undefined, agent: string | undefined, options: object) => api.typeForChat(id, text, allowed, agent, options)
    } as unknown as ConstructorParameters<typeof ConversationService>[0])
    return {
        pane, api, chat, draw, keys, prompts, chosen,
        /** The person edits the input in the terminal until it holds `draft`. */
        personWrites: (draft: string): void => {
            keys.push({ at: performance.now(), from: 'person', data: draft })
            pane.draft = draft
            draw()
        },
        /** Keys pressed in the terminal itself. */
        press: (data: string) => write('chat', data),
        /** Another terminal took this one's place under the same session. */
        replaced: () => terminalEvents.emit('replaced', ID),
        /** As an agent that leads others sends: only to an agent, never over a draft. */
        lead: (input: Partial<SendInputInput>) => api.sendInput(ID, { client: 'lead', requireForeground: 'not-shell', holdFromShell: 'known', ...(input.text ? { refuseDraft: true } : {}), ...input } as SendInputInput)
            .then((sent) => (sent.submitted === false ? 'left' : 'sent'), (error) => ({ code: error.code, written: error.details?.written })),
        /** Presses an option on the card as it is drawn now. */
        card: async (): Promise<(option: number) => Promise<string>> => {
            const { signature } = (await chat.getConversation(ID)).prompt!
            return async (optionIndex) => {
                const answered = await chat.answerPrompt(ID, { signature, optionIndex })
                return answered.status === 'rejected' ? answered.reason : answered.status
            }
        },
        /** Once `from` has written its next key. */
        wrote: async (from: 'chat' | 'api'): Promise<void> => { const before = keys.length; while (!keys.slice(before).some((key) => key.from === from)) await sleep(1) }
    }
}
