import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { ConversationService } from '../../src/main/ConversationService'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import type { ChatAgent } from '../../src/shared/conversation'

/**
 * T541 — a notice for an agy or OpenCode the app started, before its conversation is found (12-17 blind QA): the
 * session's stored `cliToolName` is still empty, so the agent the notice is typed into travels with the typing.
 *  · ConversationService.deliverNotice hands the agent it judged by to `type`
 *  · ControlApiService.typeForChat reads that agent's input: OpenCode's line, where a lost Enter is pressed again
 * Which sessions count as that agent (the start command) is main's, proved in the app by T542.
 */

function conversation(agent: ChatAgent) {
    const typed: Array<{ text: string; agent: ChatAgent | undefined }> = []
    const service = new ConversationService({
        session: () => ({ cwd: '/w', cliToolName: agent }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror: {
            screen: () => [],
            flush: async () => undefined,
            lastOutputAt: () => 0,
            outputCount: () => 1,
            hasExited: () => false,
            showsAwaitingInput: () => false,
            asksQuestion: () => false,
            inputBox: () => ({ typed: '' }),
            codexInput: () => null,
            opencodeInput: () => ({ typed: '' })
        },
        hasTerminal: () => true,
        writeInput: () => undefined,
        type: async (_id: string, text: string, _allowed?: () => boolean, typedFor?: ChatAgent) => {
            typed.push({ text, agent: typedFor })
            return true
        },
        onChange: () => undefined
    } as unknown as ConstructorParameters<typeof ConversationService>[0])
    return { service, typed }
}

test.describe('T541 a notice into an agent whose conversation is not found yet', () => {
    for (const agent of ['agy', 'opencode'] as const) {
        test(`deliverNotice types into ${agent} with its name`, async () => {
            const { service, typed } = conversation(agent)
            expect(await service.deliverNotice('s1', '[Notice] hello', 0)).toEqual({ status: 'sent' })
            expect(typed).toEqual([{ text: '[Notice] hello', agent }])
        })
    }

    test('typeForChat reads the named agent’s input: a lost Enter on OpenCode’s line is pressed again', async () => {
        test.setTimeout(30_000)
        const data: Record<string, unknown> = {
            workspaces: [{ id: 'w1', name: 'W1', path: '/w', sessions: [{ id: 's1', name: 'OpenCode', cwd: '/w', initialCommand: 'opencode' }] }]
        }
        let line = ''
        let enters = 0
        const terminals = Object.assign(new EventEmitter(), {
            events: new EventEmitter(),
            hasTerminal: () => true,
            writeInput: (_id: string, data: string) => {
                if (data !== '\r') {
                    line += data
                    return
                }
                enters++
                if (enters >= 2) line = ''
            }
        })
        const mirror = new Proxy(
            {
                flush: async () => undefined,
                hasExited: () => false,
                asksQuestion: () => false,
                bracketedPaste: () => false,
                inputBox: () => null,
                codexInput: () => null,
                opencodeInput: () => ({ typed: line, typedRows: 1 })
            },
            { get: (target, key) => (key in target ? (target as Record<string | symbol, unknown>)[key] : () => false) }
        )
        const quiet = new Proxy({}, { get: () => () => false })
        const service = new ControlApiService({
            store: { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) },
            terminals,
            mirror,
            broadcast: () => {},
            hookStatus: () => null,
            relations: quiet,
            sessionFolders: { list: () => [] },
            inbox: quiet,
            checklists: quiet
        } as unknown as ControlApiDeps)
        expect(await service.typeForChat('s1', 'hello opencode', undefined, 'opencode')).toBe(true)
        expect(enters).toBe(2)
        expect(line).toBe('')
    })
})
