import { expect, test } from '@playwright/test'
import { SessionScreenStatusPoller } from '../../src/main/SessionScreenStatus'
import { sessionForestFor } from '../../src/renderer/src/utils/relatedSessions'
import type { SessionRelation, Workspace } from '../../src/shared/types'
import { saveMetrics } from './helpers'

// Run the real status and tree algorithms without a shell per session. Only the amount of
// work and correctness gate CI. Times include this Node process, not a running Electron app.
function measure(operation: () => void, batch: number) {
    for (let i = 0; i < 4; i++) operation()
    const elapsed: number[] = []
    const cpu = process.cpuUsage()
    for (let sample = 0; sample < 21; sample++) {
        const start = performance.now()
        for (let i = 0; i < batch; i++) operation()
        elapsed.push((performance.now() - start) / batch)
    }
    const { user, system } = process.cpuUsage(cpu)
    elapsed.sort((a, b) => a - b)
    return {
        medianMs: elapsed[10],
        p95Ms: elapsed[19],
        meanCpuUs: (user + system) / (batch * elapsed.length)
    }
}

function idleStatus(count: number) {
    const ids = Array.from({ length: count }, (_, i) => 'session-' + i)
    const changed = ids[count - 1]
    const reads: string[] = []
    let publishes = 0
    let now = 1000
    let last = 0
    const poller = new SessionScreenStatusPoller({
        now: () => now,
        hookStatus: () => null,
        publish: () => { publishes++ },
        mirror: {
            ids: () => ids,
            hasExited: () => false,
            lastOutputAt: id => id === changed ? last : 0,
            screenStatus: id => {
                reads.push(id)
                return { busy: id === changed && last > 0, question: null }
            }
        }
    })
    poller.tick()
    expect(reads).toEqual(ids)
    reads.length = 0
    const costs = measure(() => { now += 1000; poller.tick() }, 20)
    expect(reads).toEqual([])
    expect(publishes).toBe(0)

    // Only the changed session should be read again. Let its output settle for one tick.
    last = now + 1
    now += 1000
    expect(poller.tick()).toEqual([{ sessionId: changed, state: 'working' }])
    now += 1000
    expect(poller.tick()).toEqual([])
    expect(reads).toEqual([changed])
    expect(publishes).toBe(1)
    return costs
}

function seed(count: number, shape: 'star' | 'pairs') {
    const workspace: Workspace = { id: 'w', name: 'Work', path: '/test', createdAt: 0, sessions: [] }
    const relations: SessionRelation[] = []
    for (let i = 0; i < count; i++) {
        const id = String(i)
        workspace.sessions.push({ id, name: id, type: 'regular', cwd: workspace.path })
        if (i > 0 && (shape === 'star' || i % 2 === 1)) {
            relations.push({ from: shape === 'star' ? '0' : String(i - 1), to: id, kind: 'opened', at: i })
        }
    }
    const entries = workspace.sessions.map(session => ({ session, workspace }))
    return { entries, relations }
}

// Count input reads outside the timed path. Building an index per root used to
// quadruple this count when the number of independent pairs doubled.
test('T622 doubling disjoint pairs does not rescan every relation per root', () => {
    function reads(count: number): number {
        const { entries, relations } = seed(count, 'pairs')
        let visits = 0
        relations.forEach((relation, index) => {
            Object.defineProperty(relations, index, { get: () => { visits++; return relation } })
        })
        expect(sessionForestFor(relations, entries).rows).toHaveLength(count)
        return visits
    }
    const small = reads(50)
    expect(small).toBeGreaterThan(0)
    expect(reads(100)).toBeLessThanOrEqual(small * 3)
})

function forest(count: number, shape: 'star' | 'pairs') {
    const { entries, relations } = seed(count, shape)
    const { rows, unlinked } = sessionForestFor(relations, entries)
    expect(unlinked).toEqual([])
    expect(rows.map(row => row.session.id)).toEqual(entries.map(e => e.session.id))
    expect(rows.filter(row => row.depth === 0)).toHaveLength(shape === 'star' ? 1 : count / 2)
    return measure(() => { sessionForestFor(relations, entries) }, 1)
}

test('T622 idle sessions do not reread screens or publish changes, distinct tree roots keep their children', () => {
    const samples = [10, 50, 100].map(count => ({ count, idle: idleStatus(count) }))
    const trees = [40, 120, 300, 600].map(count => ({ count, star: forest(count, 'star'), pairs: forest(count, 'pairs') }))
    saveMetrics('t622-session-work', {
        node: process.version, platform: process.platform, arch: process.arch, samples, trees
    })
    // A synchronous tree rebuild taking a frame at 60 Hz is worth profiling. This
    // synthetic measurement alone cannot tell whether the UI dropped a frame.
    for (const row of trees) {
        for (const shape of ['star', 'pairs'] as const) {
            if (row[shape].medianMs > 1000 / 60) {
                console.warn(`::warning::T622 ${row.count} sessions (${shape}): median ${row[shape].medianMs.toFixed(2)}ms. Profile tree rebuilds.`)
            }
        }
    }
})
