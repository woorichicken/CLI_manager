import { expect, test } from '@playwright/test'
import { ForeignSessions } from '../../src/main/ForeignSessions'
import { HostSessions } from '../../src/main/HostSessions'
import type { PtyDaemonTerminalInfo } from '../../src/main/ptyDaemon/protocol'
import type { TerminalSession, Workspace } from '../../src/shared/types'

for (const kind of ['host', 'foreign'] as const) {
    test(`T1315 a session closed for good while another one is being opened is not opened after it (${kind})`, async () => {
        const data: Record<string, unknown> = {
            workspaces: [{ id: 'w', name: 'w', path: '/', sessions: [] }],
            sessionsFromOtherMacs: { enabled: true, dismissed: [] }
        }
        const sessions = (): TerminalSession[] => (data.workspaces as Workspace[])[0].sessions
        const setSessions = (next: TerminalSession[]): void => { data.workspaces = [{ ...(data.workspaces as Workspace[])[0], sessions: next }] }
        const session = (id: string): TerminalSession => ({
            id, name: id, cwd: '/', type: 'regular', ...(kind === 'host' ? { remote: { host: 'mini', via: 'daemon', hostOwned: true } } : { fromOtherMac: { from: 'Mini' } })
        }) as unknown as TerminalSession
        const live = ['new', 'ending'].map((id) => ({ id, pid: 1, cols: 80, rows: 24, exited: null, gen: 'g', ...(kind === 'host' ? { hostOwn: true, meta: { name: id } } : { meta: { name: id, from: 'Mini' } }) }) as PtyDaemonTerminalInfo)
        let opened: () => void = () => undefined
        const slow = new Promise<void>((resolve) => { opened = resolve })
        const asked: string[] = []
        const shared = {
            store: { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = structuredClone(value) } },
            list: async () => live,
            open: async (info: PtyDaemonTerminalInfo) => {
                asked.push(info.id)
                if (info.id === 'new') await slow
                setSessions([...sessions(), session(info.id)])
            },
            close: () => undefined
        }
        const looker = kind === 'host' ? new HostSessions({ ...shared, hosts: () => [{ target: 'mini', hostId: 'h', name: 'Mini' }] }) : new ForeignSessions(shared)
        const look = looker.tick()
        await expect.poll(() => asked).toEqual(['new'])
        // its wait after Undo is over
        looker.noteForgotten(session('ending'))
        opened()
        await look
        expect(sessions().map((shown) => shown.id)).toEqual(['new'])
        await looker.tick()
        expect(asked).toEqual(['new'])
    })
}
