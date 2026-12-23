import { test, expect } from '@playwright/test'
import {
    FOREST_BOT_PAD,
    FOREST_COLUMN_STEP,
    FOREST_NODE_HEIGHT,
    forestMapLayout,
    MAP_PADDING,
    pillsOverlap,
    withoutParentsOf,
    type ForestMapLayout
} from '../../src/renderer/src/utils/sessionMap'
import { sessionForestFor } from '../../src/renderer/src/utils/relatedSessions'
import type { SessionRelation, TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T730 — the Map's Bots band (report d703e9e8, 「map 에 봇들 공간 따로 있는게 좋을듯함」), without Electron. A bot's session
 * leaves the tree it was opened in and stands in its own band between the trees and «Not in a tree»: no line into it,
 * the lead keeps its other children in place, what the bot opened follows it to the right. A bot in no tree goes to the
 * band too. No bot session, no band. The band keeps the order it is given.
 *
 * Fails on the code before this change: `withoutParentsOf` does not exist and the layout has no `botsTop`.
 */

const opened = (from: string, to: string, at = 1): SessionRelation => ({ from, to, kind: 'opened', at })

function layoutOf(ids: string[], relations: SessionRelation[], bots: string[]): ForestMapLayout {
    const workspace = { id: 'ws', name: 'WS', path: '/tmp', createdAt: 0, sessions: ids.map(id => ({ id, name: id, cwd: '/tmp', type: 'regular' } as TerminalSession)) } as Workspace
    const entries = workspace.sessions.map(session => ({ session, workspace }))
    const cut = withoutParentsOf(relations, new Set(bots))
    const grown = sessionForestFor(cut, entries)
    return forestMapLayout(grown.rows.map(row => ({ id: row.session.id, depth: row.depth })), grown.unlinked.map(e => e.session.id), cut, bots)
}

const nodeOf = (layout: ForestMapLayout, id: string) => {
    const node = layout.nodes.find(n => n.id === id)
    if (!node) throw new Error(`no node ${id}`)
    return node
}

test.describe('T730 Map Bots band (unit)', () => {
    test('a bot opened by a lead leaves its tree; its children follow it into the band', () => {
        const relations = [opened('lead', 'work-a', 1), opened('lead', 'event', 2), opened('lead', 'work-b', 3), opened('event', 'insta', 4), opened('event', 'web', 5)]
        const layout = layoutOf(['lead', 'work-a', 'event', 'work-b', 'insta', 'web', 'stray', 'content'], relations, ['content', 'event'])

        expect(layout.botsTop).not.toBeNull()
        expect(layout.looseTop).not.toBeNull()
        const lead = nodeOf(layout, 'lead')
        const event = nodeOf(layout, 'event')
        const content = nodeOf(layout, 'content')
        expect(event.x, 'the bot is a root of the band').toBe(MAP_PADDING)
        expect(content.x).toBe(MAP_PADDING)
        expect(nodeOf(layout, 'insta').x, 'what the bot opened follows it').toBe(MAP_PADDING + FOREST_COLUMN_STEP)
        expect(nodeOf(layout, 'web').x).toBe(MAP_PADDING + FOREST_COLUMN_STEP)

        const treeBottom = Math.max(lead.y, nodeOf(layout, 'work-a').y, nodeOf(layout, 'work-b').y)
        expect(layout.botsTop!, 'the band starts under the trees').toBeGreaterThan(treeBottom)
        expect(Math.min(event.y, content.y) - FOREST_NODE_HEIGHT / 2).toBeGreaterThanOrEqual(layout.botsTop! - 0.5)
        const stray = nodeOf(layout, 'stray')
        expect(layout.looseTop!, '«Not in a tree» comes after the band').toBeGreaterThan(Math.max(event.y, content.y, nodeOf(layout, 'web').y))
        expect(stray.y).toBeGreaterThan(layout.looseTop!)

        expect(content.y, 'the band keeps the order it is given').toBeLessThan(event.y)
        const keys = layout.edges.map(edge => `${edge.from}>${edge.to}`)
        expect(keys).not.toContain('lead>event')
        expect(keys.some(key => key.endsWith('>event'))).toBe(false)
        expect(keys).toEqual(expect.arrayContaining(['lead>work-a', 'lead>work-b', 'event>insta', 'event>web']))
        expect(nodeOf(layout, 'work-a').x).toBe(MAP_PADDING + FOREST_COLUMN_STEP)

        for (let i = 0; i < layout.nodes.length; i++) {
            for (let j = i + 1; j < layout.nodes.length; j++) {
                expect(pillsOverlap(layout.nodes[i], layout.nodes[j], FOREST_NODE_HEIGHT), `${layout.nodes[i].id} / ${layout.nodes[j].id}`).toBe(false)
            }
        }
        expect(layout.height).toBeGreaterThan(Math.max(...layout.nodes.map(n => n.y)))
    })

    test('no bot session: no band, the same layout as before', () => {
        const relations = [opened('lead', 'work-a'), opened('lead', 'work-b')]
        const ids = ['lead', 'work-a', 'work-b', 'stray']
        const plain = layoutOf(ids, relations, [])
        expect(plain.botsTop).toBeNull()
        const withUnknownBot = layoutOf(ids, relations, ['gone'])
        expect(withUnknownBot.botsTop).toBeNull()
        expect(withUnknownBot.nodes).toEqual(plain.nodes)
        expect(withoutParentsOf(relations, new Set())).toBe(relations)
        expect(withoutParentsOf(relations, new Set(['nobody']))).toBe(relations)
    })

    test('a bot only: the band alone, from the top', () => {
        const layout = layoutOf(['bot'], [], ['bot'])
        expect(layout.botsTop).toBe(MAP_PADDING)
        expect(layout.looseTop).toBeNull()
        expect(nodeOf(layout, 'bot').y).toBe(MAP_PADDING + FOREST_BOT_PAD + FOREST_NODE_HEIGHT / 2)
    })

    test('a bot opened by another bot: both stand in the band, no line between them', () => {
        const layout = layoutOf(['a', 'b', 'kid'], [opened('a', 'b'), opened('b', 'kid')], ['a', 'b'])
        expect(nodeOf(layout, 'a').x).toBe(MAP_PADDING)
        expect(nodeOf(layout, 'b').x).toBe(MAP_PADDING)
        expect(nodeOf(layout, 'kid').x).toBe(MAP_PADDING + FOREST_COLUMN_STEP)
        expect(layout.edges.map(edge => `${edge.from}>${edge.to}`)).toEqual(['b>kid'])
    })
})
