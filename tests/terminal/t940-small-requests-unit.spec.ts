import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import type { SessionRelation } from '../../src/shared/types'
import { FOREST_NODE_HEIGHT, forestMapLayout } from '../../src/renderer/src/utils/sessionMap'
import { findProjects } from '../../src/renderer/src/utils/findProjects'
import { newBotForAgent } from '../../src/renderer/src/utils/botForAgent'

/**
 * T940 — the pure parts of the 12-23 small requests: the rules between bots on the Map (e1c3df5c), finding a project by
 * name or folder (d7290d18), and what «New bot › Copy for agent» says (b3d49b1b).
 */

const opened = (from: string, to: string): SessionRelation => ({ from, to, kind: 'opened', at: 1 })

test.describe('T940 the rules between bots', () => {
    const rows = [
        { id: 'lead', depth: 0 }, { id: 'work', depth: 1 },
        { id: 'a', depth: 0 }, { id: 'a1', depth: 1 }, { id: 'a2', depth: 1 }, { id: 'a3', depth: 1 },
        { id: 'b', depth: 0 },
        { id: 'c', depth: 0 }, { id: 'c1', depth: 1 }
    ]
    const relations = [opened('lead', 'work'), opened('a', 'a1'), opened('a', 'a2'), opened('a', 'a3'), opened('c', 'c1')]

    test('one between two bots, clear of every pill, under all the bot above it opened', () => {
        const layout = forestMapLayout(rows, ['loose'], relations, ['a', 'b', 'c'])
        const y = (id: string): number => layout.nodes.find((node) => node.id === id)!.y
        expect(layout.botRules).toHaveLength(2)
        const [first, second] = layout.botRules
        for (const id of ['a', 'a1', 'a2', 'a3']) expect(y(id)).toBeLessThan(first)
        expect(y('b')).toBeGreaterThan(first)
        expect(y('b')).toBeLessThan(second)
        for (const id of ['c', 'c1', 'loose']) expect(y(id)).toBeGreaterThan(second)
        for (const rule of layout.botRules) {
            for (const node of layout.nodes) expect(Math.abs(node.y - rule)).toBeGreaterThan(FOREST_NODE_HEIGHT / 2 + 3)
        }
        expect(Math.max(...layout.nodes.map((node) => node.y))).toBeLessThan(layout.height)
    })

    test('one bot or none: no rule', () => {
        expect(forestMapLayout(rows, [], relations, ['a']).botRules).toEqual([])
        expect(forestMapLayout(rows, [], relations).botRules).toEqual([])
    })
})

test('T940 projects are found by name or folder', () => {
    const all = [
        { name: 'my-shop', path: '/Users/x/shop' },
        { name: 'Shop admin', path: '/Users/x/admin' },
        { name: 'site', path: '/Users/x/shopping/site' },
        { name: '피드백'.normalize('NFD'), path: '/Users/x/한글 폴더'.normalize('NFD') },
        { name: 'main', path: '/Users/x/main' }
    ]
    const names = (query: string): string[] => findProjects(all, query).map((project) => project.name.normalize('NFC'))
    expect(names('')).toEqual(all.map((project) => project.name.normalize('NFC')))
    expect(names('SHOP')).toEqual(['Shop admin', 'my-shop', 'site'])
    expect(names('site shopping')).toEqual(['site'])
    expect(names('피드')).toEqual(['피드백'])
    expect(names('한글')).toEqual(['피드백'])
    expect(names('nothing')).toEqual([])
})

test.describe('T940 New bot › Copy for agent', () => {
    test('what the form holds goes with it, and the shell reads the line back as typed', () => {
        const soul = "It's the release-notes bot.\nAsk before `posting` $HOME"
        const text = newBotForAgent({ name: 'release-notes', soul, root: '/h/bots', taken: ['scout'] })
        expect(text).toContain('/h/bots/release-notes/')
        expect(text).toContain('Taken: scout.')
        expect(text).not.toContain('Ask me what the bot is for')
        const line = text.slice(text.indexOf('clim bot new'), text.indexOf('\n\nWithout clim'))
        const words = execFileSync('/bin/sh', ['-c', `clim() { printf '%s\\0' "$@"; }; ${line}`]).toString().split('\0').slice(0, -1)
        expect(words).toEqual(['bot', 'new', 'release-notes', '--soul', soul])
        const body = /^POST \/v1\/bots (.+)$/m.exec(text)![1]
        expect(JSON.parse(body)).toEqual({ name: 'release-notes', soul })
    })

    test('an empty form asks the agent to ask first', () => {
        const text = newBotForAgent({ name: '', soul: '  ', root: '', taken: [] })
        expect(text).toContain('Ask me what the bot is for')
        expect(text).toContain("clim bot new <name> --soul '<who it is and what it does>'")
        expect(text).not.toContain('Taken')
    })
})
