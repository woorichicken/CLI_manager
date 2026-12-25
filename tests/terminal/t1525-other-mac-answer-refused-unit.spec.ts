import { test, expect } from '@playwright/test'
import { RemoteApiError } from '../../src/main/RemoteControlApi'
import { RemoteBots } from '../../src/main/RemoteBots'

/**
 * T1525 — what became of an answer to a bot on another Mac: `refused` only when that Mac got it and did not take it,
 * `unknown` when it may have got it, neither when it did not get there. The sidebar reads the list again by these.
 */

const mini = { hostId: 'h-mini', name: 'Mini', target: 'mini' }

const answered = async (call: () => Promise<{ status: number; body: Buffer }>, { hostId = mini.hostId, text = 'yes', apiOn = true } = {}) => {
    const bots = new RemoteBots({ hosts: () => [mini], call, show: async () => true, apiOn: () => apiOn })
    const result = await bots.answer(hostId, 'event', 'c1', 'i1', text, 'q1')
    if (result.ok) throw new Error('it was answered')
    return { refused: result.refused ?? false, unknown: result.unknown ?? false }
}
const says = (status: number, body = '{}') => async () => ({ status, body: Buffer.from(body) })
const fails = (error: Error) => async () => { throw error }

test('T1525 an answer that the other Mac did not take is refused', async () => {
    const refused = { refused: true, unknown: false }
    expect(await answered(says(409, JSON.stringify({ error: { code: 'ask_changed', message: 'The question changed.' } })))).toEqual(refused)
    expect(await answered(says(404))).toEqual(refused)
    expect(await answered(says(413, 'not json'))).toEqual(refused)
})

test('T1525 one that did not get there, or was never sent, is not', async () => {
    const notThere = { refused: false, unknown: false }
    expect(await answered(fails(new RemoteApiError(502, 'ssh_failed', 'Could not reach Mini: ssh: connect timed out')))).toEqual(notThere)
    expect(await answered(fails(new RemoteApiError(409, 'remote_api_off', "CLI Manager's Control API is off on Mini.")))).toEqual(notThere)
    expect(await answered(fails(new Error('spawn ssh ENOENT')))).toEqual(notThere)
    expect(await answered(says(409), { hostId: 'gone' })).toEqual(notThere)
    expect(await answered(says(409), { text: ' ' })).toEqual(notThere)
    expect(await answered(says(409), { apiOn: false })).toEqual(notThere)
})

test('T1525 one that may have got there is neither refused nor lost', async () => {
    const unknown = { refused: false, unknown: true }
    expect(await answered(says(500))).toEqual(unknown)
    expect(await answered(fails(new RemoteApiError(504, 'remote_timeout', 'No answer from Mini in time.', undefined, true)))).toEqual(unknown)
})
