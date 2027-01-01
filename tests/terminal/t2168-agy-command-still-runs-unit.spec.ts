import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import type { ConversationTurn } from '../../src/shared/conversation'
import { FinishedSessions, finishedAnswer, firstAnswerLine, type FinishedActivity, type FinishedSessionsDeps } from '../../src/main/FinishedSessions'
import * as screenLines from '../../src/main/screenLines'
import { TerminalMirror } from '../../src/main/TerminalMirror'

const fixture = (name: string): string => fs.readFileSync(path.join(__dirname, 'fixtures/agy', name), 'utf8')
const TASK = fixture('agy-1.6.5-task.ansi')
const IDLE = fixture('agy-1.5.16-idle.ansi')
const RUNS = 'A command it started still runs in the background. Last answer: The server is up.'

const index = fs.readFileSync(path.resolve(__dirname, '../../src/main/index.ts'), 'utf8')
const lastWords = /^ {4}lastWords: (async \(id, since[^)]*\) => \{[\s\S]*?^ {4}\}),$/m.exec(index)?.[1]
if (!lastWords) throw new Error('Could not find lastWords in index.ts')

const worlds: { teller: FinishedSessions; mirror: TerminalMirror }[] = []
function world(agent = 'agy') {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, hasTerminal: () => true, getSize: () => ({ cols: 110, rows: 36 }) } as never)
    mirror.attach('worker')
    const answer: ConversationTurn = { role: 'assistant', ts: new Date(Date.UTC(2027, 0, 1)).toISOString(), parts: [{ kind: 'text', text: 'The server is up.' }] }
    const given = {
        FINISHED_ANSWER_TURNS: 20, finishedAnswer, firstAnswerLine, listsAgyTasks: screenLines.listsAgyTasks, terminalMirror: mirror,
        conversationService: { getConversation: async () => ({ turns: [answer] }) }, openConversation: () => undefined,
        maskSecretLines: (lines: string[]) => ({ lines }), os: { homedir: () => '/' }, currentUsername: () => 'x', sessionById: () => ({ cliToolName: agent })
    }
    const w = {
        now: 1_000_000, changedAt: 1_000_000, gone: false, told: [] as string[], mirror,
        show: async (frame: string) => {
            events.emit('output', 'worker', `\x1bc${frame}`)
            await mirror.flush('worker')
            w.changedAt = w.now
        },
        state: (): FinishedActivity => (screenLines.screenShowsBusy(mirror.screen('worker')) ? 'busy' : 'resting'),
        look: (ms: number) => ((w.now += ms), w.teller.tick()),
        teller: undefined as unknown as FinishedSessions
    }
    const saved = new Map<string, unknown>()
    w.teller = new FinishedSessions({
        store: { get: (key) => saved.get(key), set: (key, value) => void saved.set(key, value) },
        enabled: () => true, session: (name) => ({ name, agent: true, local: true }), related: (parent, child) => parent === 'lead' && child === 'worker', settle: async () => undefined,
        activity: (id) => (id === 'worker' ? { state: w.state(), changedAt: w.changedAt } : { state: 'resting', changedAt: 0 }), agentGone: async () => w.gone,
        lastWords: new Function(...Object.keys(given), ts.transpile(`return ${lastWords}`, { target: ts.ScriptTarget.ES2022 }))(...Object.values(given)) as FinishedSessionsDeps['lastWords'],
        attempt: async (_to, line) => (w.told.push(line), { status: 'sent' }), onTyped: () => undefined, tickMs: 3_600_000, now: () => w.now
    })
    worlds.push(w)
    w.teller.noteInput('worker', 'lead', w.now)
    return w
}
test.afterEach(() => worlds.splice(0).forEach(({ teller, mirror }) => {
    teller.stop()
    mirror.detach('worker')
}))

test.describe('T2168 Antigravity is told as finished while a command it started still runs', () => {
    test('the line says that the command runs, and goes once, though the command never ends', async () => {
        const w = world()
        await w.show(TASK)
        expect(await w.look(5000)).toBe(1)
        expect(w.told).toEqual([expect.stringContaining(RUNS)])
        expect(await w.look(3_600_000)).toBe(0)
        await w.show(IDLE)
        expect(await w.look(5000)).toBe(0)
    })

    test('the command ends before the line goes in: the line has the answer alone', async () => {
        const w = world()
        await w.show(TASK)
        w.now += 2000
        await w.show(IDLE)
        expect(await w.look(5000)).toBe(1)
        expect(w.told).toEqual([expect.stringMatching(/session\/worker\] The server is up\. \(Sent/)])
    })

    test('Antigravity was killed with its command on screen: told once, by its shell', async () => {
        const w = world()
        await w.show(TASK)
        w.gone = true
        expect(await w.look(-60_000)).toBe(0)
        expect(await w.look(65_000)).toBe(1)
        expect(w.told).toEqual([expect.stringContaining('No agent is left in its terminal, only its shell. Last answer: The server is up.')])
    })

    test('a log pasted into the box is no running command; a command under the box is, also when the box is out of view', () => {
        const rule = '─'.repeat(110)
        const row = '  ● [12:34:56] broke'
        expect(screenLines.listsAgyTasks([rule, '> see', row, rule, '? for shortcuts'])).toBe(false)
        expect(screenLines.listsAgyTasks([rule, '> see', `  ${'─'.repeat(20)}`, row, rule, '? for shortcuts'])).toBe(false)
        expect(screenLines.listsAgyTasks([rule, '> see', row, rule, row, row, rule, '? for shortcuts'])).toBe(true)
        expect(screenLines.listsAgyTasks([row, row, rule, '? for shortcuts'])).toBe(true)
    })

    test('the same rows on the screen of another agent say nothing', async () => {
        const w = world('claude')
        await w.show(TASK)
        expect(await w.look(5000)).toBe(1)
        expect(w.told).toEqual([expect.not.stringContaining('still runs')])
    })
})
