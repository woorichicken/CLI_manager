import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import type { ConversationTurn } from '../../../src/shared/conversation'
import { FinishedSessions, finishedAnswer, firstAnswerLine, type FinishedActivity, type FinishedSessionsDeps } from '../../../src/main/FinishedSessions'
import { maskSecretLines } from '../../../src/main/maskSecrets'
import * as screenLines from '../../../src/main/screenLines'

const index = fs.readFileSync(path.resolve(__dirname, '../../../src/main/index.ts'), 'utf8')
const lastWords = /^ {4}lastWords: (async \(id, since[^)]*\) => \{[\s\S]*?^ {4}\}),$/m.exec(index)?.[1]
if (!lastWords) throw new Error('Could not find lastWords in index.ts')
const hostLost = /^ {4}hostLost: (\(id\) => .*),$/m.exec(index)?.[1]
const wired = ts.transpile(`return ${lastWords}`, { target: ts.ScriptTarget.ES2022 })

export const GIVEN_AT = Date.UTC(2027, 0, 1, 10)
const worlds: { teller: FinishedSessions }[] = []

/** A lead gave `worker` work at GIVEN_AT. `lastWords` is index.ts's own, over `turns` and `screen`. */
export function finishedWorld(turns: ConversationTurn[] = [], tool = 'claude') {
    const saved = new Map<string, unknown>()
    const w = {
        now: GIVEN_AT, changedAt: GIVEN_AT, turns, tool, conversation: 'one', screen: [] as string[], state: 'resting' as FinishedActivity,
        gone: false, lost: false, agentsRun: false, leadBusy: false, enabled: true, sessions: new Set(['worker', 'lead', 'other', 'chief']), remote: new Set<string>(), told: [] as string[],
        look: (ms: number) => ((w.now += ms), w.teller.tick()),
        change: (next: ConversationTurn[]) => ((w.turns = next), void (w.changedAt = w.now)),
        restart: () => (w.teller.stop(), (w.teller = start()), w.teller.prune(w.sessions)),
        words: () => w.told.map((line) => line.replace(/^\[[^\]]*\] ?/, '').replace(/ ?\(Sent by CLI Manager.*/, '')),
        teller: undefined as unknown as FinishedSessions
    }
    const given = {
        FINISHED_ANSWER_TURNS: 20, finishedAnswer, firstAnswerLine, ...screenLines, terminalMirror: { screen: () => w.screen },
        conversationService: { getConversation: async () => ({ turns: w.turns, conversationId: w.conversation }) }, openConversation: () => w.conversation,
        maskSecretLines, os: { homedir: () => '/Users/t2229' }, currentUsername: () => 't2229', sessionById: () => ({ cliToolName: w.tool })
    }
    const start = (): FinishedSessions => new FinishedSessions({
        store: { get: (key) => saved.get(key), set: (key, value) => void saved.set(key, structuredClone(value)) },
        enabled: () => w.enabled, session: (id) => (w.sessions.has(id) ? { name: id, agent: true, local: !w.remote.has(id) } : undefined),
        related: (parent, child) => parent === 'lead' && child !== 'lead', settle: async () => undefined,
        activity: (id) => (id === 'worker' ? { state: w.state, changedAt: w.changedAt } : { state: 'resting', changedAt: 0 }),
        hostLost: new Function('terminalManager', `return ${hostLost}`)({ awaitsNewShell: () => w.lost }),
        waitsForAgents: () => w.agentsRun, agentGone: async () => w.gone, conversation: () => w.conversation,
        lastWords: new Function(...Object.keys(given), wired)(...Object.values(given)) as FinishedSessionsDeps['lastWords'],
        attempt: async (_to, line) => (w.leadBusy ? { status: 'waiting', reason: 'working' } : (w.told.push(line), { status: 'sent' })),
        onTyped: () => undefined, tickMs: 3_600_000, restoreGraceMs: 1, now: () => w.now
    })
    w.teller = start()
    w.teller.noteInput('worker', 'lead', GIVEN_AT)
    worlds.push(w)
    return w
}

export const stopFinishedWorlds = (): void => worlds.splice(0).forEach(({ teller }) => teller.stop())
