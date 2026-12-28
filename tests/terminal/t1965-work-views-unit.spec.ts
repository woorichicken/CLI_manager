import { test, expect } from '@playwright/test'
import { workForest, treeChildren, teamContents, workView, type Branch } from '../../src/renderer/src/utils/workViews'
import type { BoardNode } from '../../src/renderer/src/utils/board'

const node = (id: string, ...children: BoardNode[]): BoardNode => ({ id, children })
const bots = ['solo', 'chief', 'news', 'nap'].map(key => ({
    key, sessionId: key === 'nap' ? null : key, face: { name: key, hostId: null }, toDo: 0
}))
const role = (id: string) => id.startsWith('t') ? 'talk' : id === 'lead' ? 'lead' : id.startsWith('w') ? 'work' : undefined
const ids = (rows: Branch[]) => rows.map(row => row.id)
const tree = node('chief', node('w'), node('talk'), node('lead', node('w2')), node('news'), node('w3', node('w4')))
const trees = [node('solo'), node('other', node('leaf')), tree]
const options = { trees, bots, role, scope: 'bots' as const }

test('T1965 stable families, no duplicate nested bots, sleeping bot and malformed cycle', () => {
    const forest = workForest(options)
    expect(forest.map(row => row.bot?.key)).toEqual(['chief', 'solo', 'nap'])
    expect(ids(forest[0].children)).toEqual(['news', 'lead', 'talk', 'w', 'w3'])
    expect(ids(workForest({ ...options, scope: 'all' }))).toContain('other')
    const cycle = node('parent', node('news'))
    cycle.children[0].children.push(cycle)
    const [root] = workForest({ ...options, trees: [cycle] })
    expect(root.id).toBe('parent')
    expect(root.children[0].children).toEqual([])
    expect(['broken', null, 'list', 'teams'].map(workView)).toEqual(['tree', 'tree', 'list', 'teams'])
})

test('T1965 folded work and long talk lists never hide attention, branches or the open session', () => {
    const talks = Array.from({ length: 9 }, (_, i) => node('t' + i))
    const [root] = workForest({ ...options, trees: [node('chief', ...talks, ...tree.children)] })
    const attention = new Set(['w', 't7'])
    const folded = treeChildren(root, attention, 't8', false, false)
    expect(ids(folded.rows)).toEqual(['news', 'lead', 't0', 't1', 't2', 't3', 't4', 't7', 't8', 'w', 'w3'])
    expect(folded.more).toBe(3)
    expect(ids(folded.work)).toEqual([])
    expect(ids(treeChildren(root, attention, null, false, true).work)).toEqual(['w'])
    expect(ids(treeChildren(root, new Set(), 'w', false, false).work)).toEqual([])
    expect(ids(treeChildren(root, new Set(), null, false, false).work)).toEqual(['w'])
    expect(ids(treeChildren(root, new Set(), null, false, false).rows)).not.toContain('w')
    expect(treeChildren(root, attention, null, true, true).rows).toHaveLength(root.children.length)
})

test('T1965 teams count every depth and filter out pins while preserving ancestors', () => {
    const [root] = workForest(options)
    const team = teamContents(root, new Set(['talk']))
    expect(ids(team.inner)).toEqual(['news', 'lead'])
    expect(ids(team.work)).toEqual(['w', 'w3', 'w4'])
    expect(ids(team.all).sort()).toEqual(['chief','lead','news','talk','w','w2','w3','w4'].sort())
    const filtered = workForest({ ...options, passes: id => id === 'w2', asleepPasses: () => false })
    expect(ids(filtered)).toEqual(['chief'])
    expect(filtered[0].match).toBe(false)
    expect(ids(teamContents(filtered[0], new Set()).all)).toEqual(['w2'])
    const pinned = workForest({ ...options, scope: 'all', pinned: new Set(['lead']) })
    expect(ids(pinned[0].children)).toContain('w2')
    expect(ids(pinned[0].children)).not.toContain('lead')
})

test('T1965 nested leads and bots share the three visible places and the overflow count', () => {
    const family = node('chief', node('lead', node('news'), node('t1'), node('t2'), node('deep', node('t3'))))
    const [root] = workForest({ ...options, trees: [family] })
    const team = teamContents(root.children[0], new Set(['deep', 't3']), true)
    expect(ids(team.members)).toEqual(['deep', 't3', 'news'])
    expect(team.more).toBe(2)
    const [result] = workForest({ ...options, trees: [family], passes: id => id === 'deep', asleepPasses: () => false })
    expect(ids(teamContents(result.children[0], new Set(), true).members)).toEqual(['deep'])
})
