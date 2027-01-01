import { expect, test } from '@playwright/test'
import os from 'os'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { appWithRemote, endSilentMacs, SESSION, wait } from './fixtures/silent-mac'
import { skipWaits } from './fixtures/skip-waits'

skipWaits()
test.afterEach(endSilentMacs)

/**
 * T2198 — a session on another Mac closed while the link to it was silent. The end written into a connection that then
 * dies never arrived, and its agent went on there with nothing here to show it. It is sent again once that Mac is back,
 * for that very shell only.
 */
for (const silentMs of [1_000, 25_000]) {
    test(`T2198 closed ${silentMs / 1000} s into the silence, then ssh ends: it ends there too, once`, async () => {
        const a = await appWithRemote()
        a.silence()
        await wait(silentMs)
        expect(await a.close()).toBe('closed')
        await wait(3_000)
        a.sshEnds()
        await wait(40_000)
        expect(a.mac.killed).toEqual(['p1'])
    })
}

test('T2198 the silence outlasts every wait before ssh ends', async () => {
    const a = await appWithRemote()
    a.silence()
    await wait(1_000)
    await a.close()
    await wait(120_000)
    a.sshEnds()
    await wait(40_000)
    expect(a.mac.killed).toEqual(['p1'])
})

test('T2198 closed while that Mac is heard: ended once, and a later drop ends nothing more', async () => {
    const a = await appWithRemote()
    await a.close()
    await wait(5_000)
    expect(a.mac.killed).toEqual(['p1'])
    a.mac.gen = 'p2'
    a.sshEnds()
    await wait(40_000)
    expect(a.mac.killed).toEqual(['p1'])
})

test('T2198 the connection itself comes back: ended once, also after another drop', async () => {
    const a = await appWithRemote()
    a.silence()
    await a.close()
    await wait(30_000)
    a.back()
    await wait(5_000)
    expect(a.mac.killed).toEqual(['p1'])
    a.mac.gen = 'p2'
    a.sshEnds()
    await wait(40_000)
    expect(a.mac.killed, 'another shell under the id is not the closed one').toEqual(['p1'])
})

test('T2198 it had ended there meanwhile, and another shell has the id: that one stays', async () => {
    const a = await appWithRemote()
    a.silence()
    await a.close()
    a.mac.gen = 'someone else'
    a.sshEnds()
    await wait(40_000)
    expect(a.mac.killed).toEqual([])
    expect(a.mac.gen).toBe('someone else')
})

for (const when of ['before ssh ends', 'after it is back'] as const) {
    test(`T2198 opened again under its id ${when}: the closed shell ends, the new one stays and takes input`, async () => {
        const a = await appWithRemote()
        a.silence()
        await wait(1_000)
        await a.close()
        if (when === 'after it is back') {
            a.sshEnds()
            await wait(10_000)
        }
        const opened = a.reopen()
        await wait(2_000)
        if (when === 'before ssh ends') a.sshEnds()
        await opened
        await wait(20_000)
        // what did not start in the silence says so, and Enter starts it
        if (when === 'before ssh ends') a.person('\r')
        await wait(40_000)
        expect(a.mac.killed).toEqual(['p1'])
        expect(a.mac.gen).not.toBeNull()
        expect(await a.api({ text: 'do it' })).toEqual({ submitted: true })
        expect(a.agent.prompts).toEqual(['do it'])
    })
}

test('T2198 the app quits right after the close: it does not connect again, and the next run ends nothing', async () => {
    const a = await appWithRemote()
    a.silence()
    await a.close()
    const { opened } = a.mac
    a.quit()
    await wait(60_000)
    expect(a.mac.opened).toBe(opened)
    a.sshEnds()
    const next = await appWithRemote({ mac: a.mac })
    await wait(40_000)
    expect(a.mac.killed).toEqual([])
    expect(await next.api({ text: 'do it' })).toEqual({ submitted: true })
})

test('T2198 a terminal of this Mac is ended with one message, as before', async () => {
    const client = new PtyDaemonClient(ptyDaemonPaths(os.tmpdir()), { execPath: '', entry: '' })
    const sent: string[] = []
    const inside = client as unknown as { send(m: { t: string; rid?: number }): boolean; ensure(): Promise<void>; dispatch(m: object): void }
    inside.ensure = async () => undefined
    inside.send = (m) => {
        sent.push(m.t)
        if (m.t === 'spawn') setTimeout(() => inside.dispatch({ t: 'reply', rid: m.rid, ok: true, pid: 5 }), 1)
        return true
    }
    const pty = await client.spawn({ id: SESSION, file: '/bin/sh', args: [], cwd: '/', cols: 80, rows: 24, env: {} })
    pty.kill()
    await wait(30_000)
    expect(sent).toEqual(['spawn', 'kill'])
})
