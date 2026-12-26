import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { CronService } from '../../src/main/CronService'
import { CronStore } from '../../src/main/CronStore'
import { LoopManager } from '../../src/main/LoopManager'

const stops = ['release', 'remove', 'restart', 'exit', 'replace'] as const
type Stop = typeof stops[number]
type Phase = 'queued' | 'screen check' | 'typing lane' | 'after text' | 'after Enter' | 'lost Enter'

/** Drive both queues and the real Loop dashboard actions. Only the PTY and its screen are doubles. */
function schedule(stop: Stop, phase: Phase) {
    const state: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'w', path: '/w', sessions: [] }] }
    const store = {
        get: (key: string) => structuredClone(state[key]),
        set: (key: string, value: unknown) => { state[key] = structuredClone(value) }
    }
    const events = new EventEmitter()
    const writes: string[] = []
    let pty = 'first'
    let live = true
    let typed = ''
    const terminals = {
        events, hasTerminal: () => live, awaitsNewShell: () => false, attachedPty: () => pty, foregroundProgram: async () => '42', foregroundBotProcess: async () => null,
        // Restart interrupts the agent and launches it again in the same terminal.
        writeToTerminal() { typed = '' },
        writeInput(_id: string, data: string) {
            writes.push(data)
            if (data !== '\r') typed += data
            else if (phase !== 'lost Enter' || writes.length > 2) typed = ''
            if (writes.length === 1 && phase === 'after text') interrupt()
            if (writes.length === 2 && (phase === 'lost Enter' || phase === 'after Enter')) interrupt()
            return true
        }
    }
    const service = new ControlApiService({
        store, terminals, broadcast() {}, hookStatus: () => null,
        mirror: {
            flush: async () => {}, hasExited: () => !live, inputBox: () => ({ typed }),
            screen: () => [], screenStatus: () => ({ busy: false, question: null }), showsAwaitingInput: () => false
        }
    } as unknown as ControlApiDeps)
    const loops = new LoopManager(store, terminals as never, { rewriteCommand: () => null } as never,
        () => {}, id => service.endControlGeneration(id))
    const project = loops.promote('w').projects[0]
    const loop = loops.openTerminal(project.id)!
    function interrupt() {
        if (stop === 'release') service.clearAiControl(loop.terminalId)
        else if (stop === 'remove') loops.remove(project.id)
        else if (stop === 'restart') loops.restart(loop.id)
        else {
            live = false
            typed = ''
            events.emit('exited', loop.terminalId, { by: 'app' })
            if (stop === 'replace') {
                live = true
                pty = 'next'
                events.emit('replaced', loop.terminalId)
            }
        }
    }
    const history = new CronStore(store)
    const crons = new CronService({
        store: history, loops: () => loops.getState(), hasTerminal: terminals.hasTerminal, attachedPty: terminals.attachedPty,
        loopGeneration: id => service.controlGeneration(id),
        loopRefusal: async () => {
            if (phase === 'screen check') interrupt()
            return null
        },
        typeIntoLoop: (id, text, target, generation) => {
            const result = service.typeIntoLoop(id, text, 'claude', target, generation)
            if (phase === 'typing lane') interrupt()
            return result
        },
        openSession: async () => { throw new Error('unexpected new session') },
        ensureMainWindow: async () => {}, apiOn: () => true, notify() {}, focusSession: () => true
    })
    const job = crons.create({ name: 'nudge', schedule: '* * * * *', mode: 'attach', loopProjectId: project.id, prompt: 'next' }, 'app')
    if (!job.ok) throw new Error(job.message)
    const done = crons.runNow(job.cron.id)
    if (phase === 'queued') interrupt()
    return { done, writes, last: () => history.lastRun(job.cron.id) }
}

for (const stop of stops) {
    const gone = stop === 'exit' || stop === 'replace'
    for (const phase of gone ? ['after text', 'after Enter', 'lost Enter'] as const : ['queued', 'screen check', 'typing lane', 'after text', 'lost Enter'] as const) {
        test(`T796 ${stop} during ${phase} stops the prompt and records a failed run`, async () => {
            const f = schedule(stop, phase)
            await f.done
            const expected = phase === 'lost Enter' || phase === 'after Enter' ? ['next', '\r'] : phase === 'after text' ? ['next'] : []
            expect.soft(f.writes).toEqual(expected)
            expect(f.last()).toMatchObject({ status: 'failed', note: gone ? expect.stringContaining('may already have gone in') : expect.any(String) })
        })
    }
}
