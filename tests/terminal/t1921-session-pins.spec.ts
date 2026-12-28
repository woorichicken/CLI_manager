import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { withTwoMacs } from './fixtures/two-macs'
import type { Workspace } from '../../src/shared/types'

function stored(userDataDir: string, id: string) {
    const { workspaces } = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')) as { workspaces: Workspace[] }
    return workspaces.flatMap(w => w.sessions).find(s => s.id === id)
}

test('T1921 REST and MCP set and read the same local pin even on another Mac’s session', async () => {
    test.setTimeout(90_000)
    await withTwoMacs(undefined, async ({ mac, macCall, miniCall, miniSession: id }) => {
        const route = `/v1/sessions/${id}`
        const pin = (pinned: unknown) => macCall('POST', route + '/pin', { pinned })
        const mcp = async (name: string, args: object) => {
            const { json } = await macCall('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
            expect(json.result?.isError).not.toBe(true)
            return JSON.parse(json.result.content[0].text)
        }
        expect((await macCall('GET', route)).json.pinned).toBe(false)
        expect((await pin(true)).json).toMatchObject({ id, pinned: true })
        expect((await pin(true)).json.pinned).toBe(true)
        expect((await pin('false')).status).toBe(400)
        expect((await macCall('POST', '/v1/sessions/missing/pin', { pinned: true })).status).toBe(404)
        expect(stored(mac.userDataDir, id)?.isPinned).toBe(true)
        expect((await macCall('GET', '/v1/sessions?scope=all')).json).toContainEqual(expect.objectContaining({ id, pinned: true }))
        expect(await mcp('list_sessions', { scope: 'all' })).toContainEqual(expect.objectContaining({ id, pinned: true }))
        expect((await miniCall('GET', route)).json.pinned).toBe(false)
        expect(await mcp('set_session_pin', { session_id: id, pinned: false })).toMatchObject({ id, pinned: false })
        expect(stored(mac.userDataDir, id)).not.toHaveProperty('isPinned')
        expect((await macCall('GET', route)).json.pinned).toBe(false)
    })
})

test('T1922 a pin set in the sidebar returns with the same id after the other daemon restarts', async () => {
    test.setTimeout(90_000)
    let restarted = 0
    try {
        await withTwoMacs(undefined, async ({ mac, mini, macCall, daemonPid, miniSession: id }) => {
            const session = () => stored(mac.userDataDir, id)
            const { workspaceId } = (await macCall('GET', `/v1/sessions/${id}`)).json
            await mac.page.evaluate(([ws, sid]) => window.api.togglePinSession(ws, sid), [workspaceId, id])
            expect(session()?.isPinned).toBe(true)
            const pidFile = path.join(mini.userDataDir, 'pty-daemon', 'daemon.pid')
            process.kill(daemonPid, 'SIGKILL')
            await expect.poll(() => {
                const pid = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0]) : 0
                if (pid > 1 && pid !== daemonPid) restarted = pid
                return restarted
            }, { timeout: 20_000 }).toBeGreaterThan(1)
            await expect.poll(session, { timeout: 20_000 }).toBeUndefined()
            await mini.page.evaluate(sid => window.api.writeTerminal(sid, '\r'), id)
            await expect.poll(() => session()?.remote?.hostOwned, { timeout: 20_000 }).toBe(true)
            expect(session()?.isPinned).toBe(true)
        })
    } finally {
        if (restarted) try { process.kill(restarted, 'SIGKILL') } catch {}
    }
})
