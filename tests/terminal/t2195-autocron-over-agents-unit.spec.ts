import { expect, test } from '@playwright/test'
import { readFileSync } from 'fs'
import { join } from 'path'
import ts from 'typescript'
import { CRON_IDLE_CLOSE_MS, CronService, type CronBackgroundDeps, type CronServiceDeps } from '../../src/main/CronService'
import { CronStore } from '../../src/main/CronStore'
import { screenBackground } from '../../src/main/screenLines'
import { AGENTS_RUN, FINISHED, NO_AGENT_RUNS, NOT_KNOWN, PROCESSES, WAITS_40, claudePane, holdPs, ps, recorded } from './fixtures/claude-pane'

/** T2195 — Autocron closed a hidden session whose turn had ended ten minutes ago while the subagents it started still ran. */
test.describe.configure({ mode: 'parallel' })

const index = readFileSync(join(__dirname, '../../src/main/index.ts'), 'utf8')
const between = (from: string, to: string): string => {
    const start = index.indexOf(from)
    const end = index.indexOf(to, start)
    if (start < 0 || end < 0) throw new Error(`index.ts no longer has «${from}» … «${to}»`)
    return index.slice(start, end)
}
/** The app's own rules, as src/main/index.ts hands them to Autocron. */
const wired = ts.transpile([
    /^const CONVERSATION_ID = .*$/m.exec(index)![0],
    between('const closableCronSession = ', 'const cronService: CronService = new'),
    `return ({ ${between('    background: {\n        hiddenSessionIds', '        resume: async (conversation, quiet)')} } }).background`
].join('\n'), { target: ts.ScriptTarget.ES2022 })

const CONVERSATION = '00000000-0000-4000-8000-000000002195'

async function autocron(screens: string[][], { cols = 40, rows = 9, remote = false } = {}) {
    const pane = await claudePane({}, cols, rows)
    const ids: string[] = []
    const background = new Function(
        'store', 'controlApiService', 'terminalMirror', 'screenBackground', 'conversationService', 'finishedSessions',
        'UNREAD_SCREEN_ASK_MS', 'FINISHED_ANSWER_TURNS', 'savedCommandOf', 'claudeHomeOf', wired
    )(pane.store, pane.service, pane.mirror, screenBackground, { getConversation: async () => ({ turns: [] }), hasConversation: () => true, isTyping: () => false }, undefined,
        10_000, 3, () => undefined, () => undefined) as CronBackgroundDeps
    const asked: string[] = []
    const cron = new CronService({
        store: new CronStore(pane.store as never),
        openSession: async () => {
            const { session: { id } } = await pane.service.openSession({ workspaceId: 'ws', client: 'autocron' })
            pane.patch(id, { hidden: true, cliToolName: 'claude', cliSessionId: CONVERSATION })
            pane.start(id, remote)
            ids.push(id)
            return { sessionId: id, terminalStarted: true, promptSent: true }
        },
        loops: () => ({ projects: [], sessions: [] }), typeIntoLoop: async () => 'submitted', hasTerminal: () => false,
        attachedPty: () => 'pty', loopRefusal: async () => null, ensureMainWindow: async () => undefined,
        apiOn: () => true, notify: () => undefined, focusSession: () => true,
        background: { ...background, resume: async () => 'resumed', askPerson: (_id, text) => { asked.push(text) } },
        now: () => Date.now() + CRON_IDLE_CLOSE_MS * 2
    } as CronServiceDeps)
    const made = cron.create({ name: 'job', schedule: '0 8 1 1 *', agent: 'claude', cwd: '/w', prompt: 'go' }, 'app')
    if (!made.ok) throw new Error(made.message)
    for (const screen of screens) {
        await cron.runNow(made.cron.id)
        await pane.show(ids.at(-1)!, screen)
    }
    return {
        ...pane, ids, asked,
        /** One tick of Autocron, ten quiet minutes after all that was drawn. */
        tick: async (): Promise<string[]> => {
            await cron.tick()
            return ids.map((id) => {
                const session = pane.session(id)
                expect(pane.killed.includes(id)).toBe(!session)
                expect(cron.state().runs.find((run) => run.sessionId === id)?.conversation?.id).toBe(session ? undefined : CONVERSATION)
                return session ? (session.hidden ? 'hidden' : 'shown') : 'closed'
            })
        }
    }
}

for (const [what, screen, cols, rows] of AGENTS_RUN) {
    test(`T2195 left alone while the agents run, closed after them: ${what}`, async () => {
        const s = await autocron([screen], { cols, rows })
        expect(await s.tick()).toEqual(['hidden'])
        expect(await s.tick()).toEqual(['hidden'])
        expect(s.asked).toEqual([])
        await s.show(s.ids[0], FINISHED)
        expect(await s.tick()).toEqual(['closed'])
    })
}

test('T2195 the session of an earlier run is left alone too', async () => {
    const s = await autocron([WAITS_40, FINISHED])
    expect(await s.tick()).toEqual(['hidden', 'closed'])
})

for (const [what, screen, processes = PROCESSES.claude] of NO_AGENT_RUNS) {
    test(`T2195 closed as before, and no \`ps\` asked: ${what}`, async () => {
        const s = await autocron([screen], { cols: 120, rows: 40 })
        ps.out = processes
        // what a killed Claude Code left in its box is a draft to Autocron, as before
        expect(await s.tick()).toEqual([processes === PROCESSES.shellLeft ? 'shown' : 'closed'])
        expect(ps.looks).toBe(0)
    })
}

for (const [what, processes, remote] of NOT_KNOWN) {
    test(`T2195 closed as before with the waiting row still drawn: ${what}`, async () => {
        const s = await autocron([WAITS_40], { remote })
        ps.out = processes
        expect(await s.tick()).toEqual(['closed'])
    })
}

/** What happens while Autocron asks which program is in front; the answer is not Claude Code, so only its other checks can keep the session. */
const MEANWHILE: Array<[what: string, happens: (s: Awaited<ReturnType<typeof autocron>>) => unknown, then: string]> = [
    ['a new turn began', (s) => s.show(s.ids[0], recorded('working-120'), 'now'), 'hidden'],
    ['something else was drawn', (s) => s.show(s.ids[0], FINISHED, 'now'), 'hidden'],
    ['a person opened it', (s) => s.service.revealSession(s.ids[0]), 'shown']
]
for (const [what, happens, then] of MEANWHILE) {
    test(`T2195 not closed on what was seen before that look: ${what}`, async () => {
        const s = await autocron([recorded('agents-wait-120')], { cols: 120, rows: 40 })
        ps.out = PROCESSES.shellLeft
        const look = holdPs()
        const ticking = s.tick()
        await look.asked()
        await happens(s)
        look.release()
        expect(await ticking).toEqual([then])
    })
}
