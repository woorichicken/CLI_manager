import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps, type SendInputInput } from '../../src/main/ControlApiService'

/** T774 — the draft (#440), release (#449) and foreground (#458) checks all apply to one request. */
async function run(input: SendInputInput, trip?: 'release' | 'draft' | 'program' | 'revoke', at = 1) {
    const session: Record<string, unknown> = { id: 'bot', initialCommand: 'claude', cliToolName: 'claude', aiControl: { client: 'webhook', since: 1 } }
    const steps: string[] = []
    let allowed = true, draft = '', looks = 0
    const service: ControlApiService = new ControlApiService({
        store: { get: () => [{ id: 'ws', sessions: [session] }], set() {} },
        terminals: {
            events: new EventEmitter(), hasTerminal: () => true,
            foregroundBotProcess: async () => {
                steps.push('program')
                await new Promise(resolve => setTimeout(resolve, 5))
                if (++looks === at) {
                    if (trip === 'release') service.clearAiControl('bot')
                    if (trip === 'draft') draft = 'human words'
                    if (trip === 'revoke') allowed = false
                    if (trip === 'program') return '77:20'
                }
                return '42:10'
            },
            writeInput(_id: string, value: string) { steps.push(value === '\r' ? 'Enter' : 'text'); return true }
        },
        mirror: {
            attach() {}, detach() {}, flush: async () => { steps.push('flush') }, hasExited: () => false, bracketedPaste: () => false,
            showsAwaitingInput: () => false, inputBox: () => ({ typed: draft })
        },
        broadcast() {}
    } as unknown as ControlApiDeps)
    const code = await service['typeAndSubmit']('bot', input, () => allowed).then(() => 'ok', (error: { code?: string }) => error.code ?? String(error))
    return { code, steps: steps.join(' ').replace(/^(flush )+(?=flush)/, '') }
}
const all = { requireForeground: true, refuseDraft: true, controlledOnly: true } as const

test('T774 order: draft flush, program check, write — for the text and for Enter alone', async () => {
    const text = await run({ ...all, text: 'wake up' })
    expect(text.code).toBe('ok')
    expect(text.steps).toMatch(/^flush program text (flush )*program Enter( flush)*$/)
    const enter = await run({ ...all, text: '', submit: true })
    expect(enter).toEqual({ code: 'ok', steps: 'flush program Enter' })
})

test('T774 whichever check trips while the program is read, nothing more is written', async () => {
    const codes = { release: 'disconnected', draft: 'input_busy', revoke: 'revoked' } as const
    for (const [trip, code] of Object.entries(codes)) {
        const enter = await run({ ...all, text: '', submit: true }, trip as keyof typeof codes)
        expect([trip, enter]).toEqual([trip, { code, steps: 'flush program' }])
        const text = await run({ ...all, text: 'wake up' }, trip as keyof typeof codes)
        expect([trip, text]).toEqual([trip, { code, steps: 'flush program' }])
    }
    for (const [trip, code] of [['release', 'disconnected'], ['revoke', 'revoked'], ['program', 'no_foreground']] as const) {
        const later = await run({ ...all, text: 'wake up' }, trip, 2)
        expect([trip, later.code, later.steps.includes('Enter')]).toEqual([trip, code, false])
    }
})
