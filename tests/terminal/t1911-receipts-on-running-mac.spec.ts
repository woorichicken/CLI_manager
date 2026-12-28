import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { inputHash } from '../../src/main/ApiInputLog'
import { sandbox } from './fixtures/fake-ssh-host'
import { withTwoMacs } from './fixtures/two-macs'

test('T1911 the Mac running a session marks what the other Mac typed, without a second copy of the words', async () => {
    test.setTimeout(75_000)
    const back = sandbox({ tmux: false, apiForward: true })
    try {
        await withTwoMacs(undefined, async ({ mini, miniCall, macCall, macApi, miniSession: id, macSession }) => {
            fs.symlinkSync(macApi, path.join(back.home, '.climanager'))
            await expect.poll(async () => mini.page.evaluate(async id => {
                const state = await window.api.retryHostCatalog()
                return state.hosts.some(host => host.target === 'book' && host.rows.some(row => row.id === id))
            }, macSession), { timeout: 15_000 }).toBe(true)
            const route = '/v1/sessions/' + id
            const text = 'Try the second design'
            const sent = await macCall('POST', route + '/input', { text })
            expect(sent.status).toBe(200)
            const sentHere = (await macCall('GET', route + '/api-inputs')).json.entries
            expect(sentHere).toContainEqual(expect.objectContaining({ h: inputHash(text), client: 'two-macs' }))
            const recorded = async () => (await miniCall('GET', route + '/api-inputs')).json.entries
            await expect.poll(recorded, { timeout: 8000 }).toEqual(sentHere)
            expect(JSON.stringify(await recorded())).not.toContain(text)
            await expect.poll(() => mini.page.evaluate(async ({ id, text }) => {
                const turns = (await window.api.getConversation(id))?.turns ?? []
                return turns.find(turn => turn.role === 'user' && turn.parts.some(part => part.kind === 'text' && part.text === text))?.via?.client
            }, { id, text }), { timeout: 10_000 }).toBe('two-macs')
        }, {
            miniEnv: { CLIMANAGER_TEST_SSH: path.join(back.bin, 'ssh'), CLIMANAGER_TEST_REMOTE_BRIDGE: 'exit 1' },
            mini: { remoteHosts: [{ id: 'h-book', name: 'Book', target: 'book', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
    } finally {
        fs.rmSync(back.root, { recursive: true, force: true })
    }
})
