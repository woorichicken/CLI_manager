import { expect, test } from '@playwright/test'
import { ControlApiService, type SendInputInput } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'

const SCREEN = { session: { id: 's1', name: 'Worker', state: 'idle', awaitingInput: false }, mode: 'screen', lines: ['> '] }

async function sendAndWait(answer: { submitted?: boolean; restarted?: true; note?: string }): Promise<string> {
    const service = Object.assign(Object.create(ControlApiService.prototype), {
        controlGeneration: () => 1,
        sendInput: async (_id: string, _input: SendInputInput) => answer,
        waitForIdle: async () => SCREEN
    }) as ControlApiService
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_input', arguments: { session_id: 's1', text: 'do the work', wait_seconds: 5 } } })
    const reply = await handleMcpBody(service, body, '1.0.0', 'mcp', new AbortController().signal, 'lead') as { result: { isError?: boolean; content: { text: string }[] } }
    expect(reply.result.isError, reply.result.content[0].text).toBeFalsy()
    return reply.result.content[0].text
}

test('T1818 a send that waits says that nothing was typed', async () => {
    expect(await sendAndWait({ submitted: true, note: 'Not typed: it goes in by itself.' })).toMatch(/^Not typed: it goes in by itself\.\n\n/)
})

test('T1818 words left in the input box and the note are both said', async () => {
    const said = await sendAndWait({ submitted: false, note: 'The agent could not be asked.' })
    expect(said).toContain('still in the input box')
    expect(said).toContain('The agent could not be asked.')
})

test('T1818 a new shell is said once, a plain send only shows the screen', async () => {
    const restarted = await sendAndWait({ submitted: true, restarted: true, note: 'A new shell was started.' })
    expect(restarted.match(/A new shell was started\./g)).toHaveLength(1)
    expect(await sendAndWait({ submitted: true })).toMatch(/^session s1 /)
})
