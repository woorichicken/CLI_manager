import { expect, test } from '@playwright/test'
import type { ConversationTurn } from '../../src/shared/conversation'
import { finishedWorld, GIVEN_AT, stopFinishedWorlds } from './fixtures/finished-world'

const RUNS = 'A command it started still runs in the background. Last answer: The server is up.'
const answer: ConversationTurn[] = [{ role: 'assistant', ts: new Date(GIVEN_AT + 1000).toISOString(), parts: [{ kind: 'text', text: 'The server is up.' }] }]

// Codex 0.178.0 at 110 columns, recorded 2026-12-24, folder names changed.
const RULE = '─'.repeat(110)
const LEFT = '  1 background terminal running · /ps to view · /stop to close'
const LIMIT = `${' '.repeat(55)}⚠ weekly limit: 7% left · resets at 12:25 PM on 25 Dec`
const PROMPT = '› Ask Codex to do anything'
const UNDER = ['  GPT-6-Luna low fast · /private/tmp/w/proj · go', '  ← for agents · ? for shortcuts']
const RESTS = ['• Done.', '', PROMPT, '', ...UNDER]
const DRAWN = ['• Started it.', '', LEFT, '', PROMPT, '', ...UNDER]

const codex = (screen: string[]) => Object.assign(finishedWorld(answer, 'codex'), { screen })
test.afterEach(stopFinishedWorlds)

test.describe('T2216 Codex is told as finished while a command it started still runs', () => {
    test('the line says that the command runs, and goes once, though the command never ends', async () => {
        const screens: Record<string, string[]> = {
            'as it is drawn': DRAWN,
            'with rules around the input': ['• Started it.', '', LEFT, '', RULE, PROMPT, RULE, ...UNDER],
            'with the usage warning in between': ['• Started it.', '', LEFT, '', LIMIT, '', PROMPT, '', ...UNDER],
            'cut at 36 columns': DRAWN.map((row) => row.slice(0, 36)),
            'several, over a draft of two lines': ['• Started them.', '', LEFT.replace('1 background terminal', '12 background terminals'), '', '› and then', '  why?', '', ...UNDER]
        }
        for (const [name, screen] of Object.entries(screens)) {
            const w = codex(screen)
            expect(await w.look(5000)).toBe(1)
            expect(await w.look(3_600_000)).toBe(0)
            expect.soft(w.words(), name).toEqual([RUNS])
        }
    })

    test('an answer of 200 characters, or of 100 told together with another, stays whole behind what the app says of it', async () => {
        const says = (text: string): ConversationTurn[] => [{ ...answer[0], parts: [{ kind: 'text', text }] }]
        const ahead: Record<string, (w: ReturnType<typeof codex>) => unknown> = {
            'A command it started still runs in the background. ': () => undefined,
            'No agent is left in its terminal, only its shell. ': (w) => (w.gone = true),
            'Idle since CLI Manager restarted. ': (w) => ((w.screen = RESTS), w.restart()),
            '': (w) => (w.screen = RESTS)
        }
        const told = async (text: string, set: (w: ReturnType<typeof codex>) => unknown, together: boolean): Promise<string> => {
            const w = Object.assign(codex(DRAWN), { turns: says(text) })
            if (together) w.teller.noteInput('other', 'lead', GIVEN_AT)
            set(w)
            expect(await w.look(61_000)).toBe(1)
            return w.told[0]
        }
        for (const [app, set] of Object.entries(ahead)) {
            const before = `${app}${app && 'Last answer: '}`
            for (const room of [200, 100]) for (const [text, shown] of [['a'.repeat(room), 'a'.repeat(room)], ['a'.repeat(room + 1), `${'a'.repeat(room - 1)}…`]]) {
                const said = (name: string): string => `${name} · climanager://session/${name}] ${before}${shown}`
                const line = room === 200 ? `[Session finished · ${said('worker')} (Sent by` : `[2 sessions finished] [${said('worker')} — [${said('other')} (Sent by`
                expect.soft(await told(text, set, room === 100), app).toContain(line)
            }
        }
    })

    test('nothing runs, the words are only quoted, or another agent draws them: the answer alone', async () => {
        const screens: Record<string, string[]> = {
            'nothing left': RESTS,
            'the words in its answer': ['• It said:', LEFT, '', '  and then it ended.', '', PROMPT, '', ...UNDER],
            'an answer that ends in such words': ['• I looked.', '  2 background terminals running when I looked.', '', PROMPT, '', ...UNDER],
            'Codex was killed, the old row still there': ['• Started it.', '', LEFT, '', '› zsh: killed     codex', 'me@mac proj % '],
            'no input box': ['• Started it.', '', LEFT]
        }
        for (const [name, screen] of Object.entries(screens)) {
            const w = codex(screen)
            expect(await w.look(5000)).toBe(1)
            expect.soft(w.words(), name).toEqual(['The server is up.'])
        }
        const claude = Object.assign(finishedWorld(answer), { screen: DRAWN })
        await claude.look(5000)
        expect(claude.words()).toEqual(['The server is up.'])
    })

    test('the command ends while the lead is busy, Codex ends, the app restarts, the clock moves: one line, of that moment', async () => {
        const ends = codex(DRAWN)
        ends.leadBusy = true
        expect(await ends.look(5000)).toBe(0)
        ends.screen = RESTS
        ends.changedAt = ends.now
        ends.leadBusy = false
        expect(await ends.look(-3_600_000)).toBe(0)
        expect(await ends.look(3_605_000)).toBe(1)
        expect(ends.words()).toEqual(['The server is up.'])

        const gone = Object.assign(codex(DRAWN), { gone: true })
        expect(await gone.look(5000)).toBe(1)
        expect(gone.words()).toEqual(['No agent is left in its terminal, only its shell. Last answer: The server is up.'])

        const again = codex(DRAWN)
        again.restart()
        expect(await again.look(61_000)).toBe(1)
        expect(await again.look(61_000)).toBe(0)
        expect(again.words()).toEqual([RUNS])
    })
})
