import { EventEmitter } from 'node:events'
import { ControlApiService, type ControlApiDeps } from '../../../src/main/ControlApiService'
import type { ForkOpenResult } from '../../../src/main/ConversationService'

export const FIRST_WORDS = 'look at the queue'

export interface Opening {
    /** the write, counted from 1, that the terminal refuses, like every one after it */
    refusesFrom?: number
    starts?: boolean
    /** once the agent is up and before the first write, its terminal is gone, or its shell ends */
    thenIs?: 'gone' | 'exited'
    ready?: boolean
    asks?: boolean
    /** a question comes up once the words are typed */
    asksAfterTyping?: boolean
    /** the input box still shows the words after Enter */
    stuck?: boolean
    prompt?: string
    /** what came of a prompt given with the start command (decision 0033) */
    given?: string
    /** instead of `given`: the app's own hand-over */
    agentStarts?: ControlApiDeps['starts']
    /** runs while the agent is starting */
    meanwhile?: (service: ControlApiService, id: string) => void
    screenStopsAfterEnter?: boolean
}

/** Opens a thread with a first message through the real ControlApiService, in a stand-in terminal. */
export async function openThread(how: Opening = {}): Promise<{ result: ForkOpenResult; writes: string[] }> {
    const state: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'ws', path: '/', sessions: [{ id: 's', name: 's', initialCommand: 'claude', cliToolName: 'claude' }] }] }
    const writes: string[] = []
    let child = ''
    let ready = false
    const service = new ControlApiService({
        store: { get: (key: string) => structuredClone(state[key]), set: (key: string, value: unknown) => { state[key] = structuredClone(value) } },
        broadcast() {}, hookStatus: () => null, relations: { recordOpened() {} },
        ...(how.agentStarts ? { starts: how.agentStarts } : how.given ? { starts: { offer() {}, forget() {}, awaitsFirstPrompt: () => false, agentHasPrompt: () => true, landed: async () => false, outcome: async () => { how.meanwhile?.(service, child); return { kind: how.given, handedAt: 1 } } } } : {}),
        terminals: {
            events: new EventEmitter(), hasTerminal: () => true, awaitsNewShell: () => false, attachedPty: () => 'pty', hasChildProcess: async () => true, foregroundProgram: async () => '42', foregroundBotProcess: async () => '42:10',
            writeInput(_id: string, value: string) {
                if (writes.length + 1 >= (how.refusesFrom ?? Infinity)) return false
                writes.push(value)
                return true
            }
        },
        mirror: new Proxy({
            attach() {}, flush: async () => !(how.screenStopsAfterEnter && writes.includes('\r')), lastOutputAt: () => 0, screen: () => [], summary: () => ({ text: '' }), screenStatus: () => ({ busy: false, question: null }),
            hasExited: () => ready && how.thenIs === 'exited',
            asksQuestion: () => how.asks === true,
            showsAwaitingInput: () => how.asksAfterTyping === true && writes.length > 0,
            inputBox: () => ({ typed: writes.at(-1) === '\r' && !how.stuck ? '' : writes.filter((one) => one !== '\r').join('') })
        } as Record<string, unknown>, { get: (known, name: string) => known[name] ?? (() => false) })
    } as unknown as ControlApiDeps)
    Object.assign(service, {
        waitForPty: async () => how.starts !== false && !(ready && how.thenIs === 'gone'),
        waitForStartup: async () => { how.meanwhile?.(service, child); ready = true; return how.ready !== false }
    })
    const result = await service.openFork({
        parentId: 's', name: 't', command: 'claude', cliCommand: 'claude', agent: 'claude', prompt: how.prompt ?? FIRST_WORDS,
        onOpened: (id: string) => { child = id }
    } as never)
    return { result, writes }
}

/** Openings after which the agent may have the words, or the terminal has some of them. */
export const MAY_HAVE_THEM: [string, Opening, string][] = [
    ['a second Enter was refused while the first one may still be taken', { stuck: true, refusesFrom: 3 }, 'did not go in whole'],
    ['the agent ended after it was given the words with its command', { given: 'ended' }, 'ended before taking it'],
    ['Enter was refused and the words sit in the terminal', { refusesFrom: 2 }, 'did not go in whole'],
    ['a question came up over the typed words', { asksAfterTyping: true }, 'so Enter was not pressed'],
    ['several lines were typed and the last Enter was refused', { refusesFrom: 2, prompt: 'first line\nsecond line' }, 'did not go in whole'],
    ['Enter was pressed and the screen stopped', { screenStopsAfterEnter: true }, 'not known'],
    ['the words stay in the input box', { stuck: true }, "in the new session's input box"],
    ['the agent asks before it takes the words given with its command', { given: 'question' }, 'goes in by itself']
]
