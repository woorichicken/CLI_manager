import { test, expect } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'

const words = 'waiting message'
const warning = 'The conversation changed. Your text may still be in the terminal input box.'
const changed = 'Not sent: the agent moved to another conversation (/resume or /clear).'

for (const mode of ['Send now', 'automatic']) {
    for (const outcome of ['other', 'changed', 'submitted', 'cleared', 'sent', 'revoked', 'revoked and changed', 'unknown']) {
        test(`T2038 queued messages belong to their original conversation (${mode}, ${outcome})`, async () => {
            const session = { id: 's', cwd: '/w', cliToolName: 'claude', cliSessionId: 'original' as string | undefined }
            const writes: string[] = []
            const submitted: string[] = []
            const draft = outcome === 'submitted' || outcome === 'cleared'
            let working = true
            let allowed = true
            let typed = ''
            let output = 1
            const enter = () => {
                submitted.push(typed)
                typed = ''
            }
            const rule = '─'.repeat(80)
            const mirror = {
                screen: () => [working ? '✻ Working… (esc to interrupt)' : '', rule, '❯ ' + typed, rule],
                lastOutputAt: () => output, flush: async () => true, hasExited: () => false,
                showsAwaitingInput: () => false, asksQuestion: () => false, bracketedPaste: () => false,
                inputBox: () => ({ typed, typedRows: typed ? 1 : 0 }), codexInput: () => null
            }
            const terminals = {
                events: new EventEmitter(), hasTerminal: () => true,
                foregroundReader: async () => {
                    if (outcome === 'revoked' || outcome === 'revoked and changed') allowed = false
                    if (outcome === 'changed' || outcome === 'revoked and changed') session.cliSessionId = 'other'
                    if (outcome === 'unknown') session.cliSessionId = undefined
                    return 'program'
                },
                writeInput: (_id: string, data: string) => {
                    writes.push(data)
                    if (data === '\r') enter()
                    else typed += data
                    if (draft) session.cliSessionId = 'other'
                    return true
                }
            }
            const api = new ControlApiService({
                store: { get: (key: string) => key === 'workspaces' ? [{ id: 'w', sessions: [session] }] : undefined },
                terminals, mirror, broadcast: () => {}, hookStatus: () => null
            } as unknown as ControlApiDeps)
            const chat = new ConversationService({
                session: () => session, mirror, hasTerminal: terminals.hasTerminal, writeInput: terminals.writeInput,
                reader: new TranscriptReader({ claudeConfigDir: () => '/unused', codexHome: () => '/unused' }),
                agentProcess: async () => '4242', type: api.typeForChat.bind(api), onChange: () => {}
            })
            try {
                const sender = { origin: 'device:one', allowed: () => allowed }
                expect(await chat.send('s', words, sender)).toEqual({ status: 'queued' })
                const [{ id }] = (await chat.getConversation('s')).queued
                working = false
                output++
                if (outcome === 'other') session.cliSessionId = 'other'
                const result = mode === 'Send now' ? await chat.sendQueuedNow('s', id) : await chat['pollRound']()
                const snapshot = await chat.getConversation('s')
                expect(snapshot.queued).toEqual([])
                if (outcome === 'other' || outcome === 'changed' || draft) {
                    expect(writes).toEqual(draft ? [words] : [])
                    const message = draft ? warning : changed
                    const row = { id, text: words, reason: draft ? 'not_submitted' : 'conversation_changed', message }
                    expect.soft(snapshot.unsent).toMatchObject([row])
                    if (mode === 'Send now') expect(result).toMatchObject({ status: 'rejected', reason: 'conversation_changed', message })
                    if (!draft) return
                    const read = async () => {
                        output++
                        return (await chat.getConversation('s')).unsent
                    }
                    expect.soft(await read()).toMatchObject([row])
                    if (outcome === 'submitted') {
                        enter()
                        expect.soft(await read()).toMatchObject([row])
                        expect.soft(await read()).toMatchObject([{ id, reason: 'left_input' }])
                    } else typed = ''
                    expect.soft(await chat.sendQueuedNow('s', id)).toMatchObject({ status: 'rejected', reason: 'empty' })
                    expect.soft(await read()).toMatchObject([{ id, text: words, reason: 'left_input' }])
                    expect.soft(writes).toEqual([words])
                    expect(submitted).toEqual(outcome === 'submitted' ? [words] : [])
                } else {
                    const revoked = outcome === 'revoked' || outcome === 'revoked and changed'
                    expect(writes).toEqual(revoked ? [] : [words, '\r'])
                    expect(snapshot.unsent ?? []).toEqual([])
                    if (mode === 'Send now') expect(result).toMatchObject(revoked ? { status: 'rejected', reason: 'revoked' } : { status: 'sent' })
                }
            } finally {
                chat.forget('s')
            }
        })
    }
}
