import type { BoardNode } from './board'
import { parseSessionLink, sessionIdQuery } from './sessionLink'

const fold = (text: string): string => text.normalize('NFC').toLowerCase()

export function workWords(query: string): string[] {
    return [...new Set(fold(query).split(/\s+/).filter(Boolean))]
}

interface SearchItem {
    id: string
    names: readonly (string | undefined)[]
    leads: readonly string[]
    tags: readonly string[]
}

export function matchesWorkId(id: string, word: string): boolean {
    return id.toLowerCase().startsWith(word) && sessionIdQuery(word) !== null
}

export function workMatch(words: readonly string[], item: SearchItem): number {
    const own = fold(item.names.join(' '))
    const other = fold([...item.leads, ...item.tags.map(tag => '#' + tag)].join(' '))
    const id = fold(item.id)
    let rank = 0
    for (const word of words) {
        const refs = word.startsWith('climanager:') && parseSessionLink(word)
        if (refs) {
            if (!refs.some(ref => id.startsWith(ref))) return -1
        } else {
            if (own.includes(word)) continue
            if (!other.includes(word) && !matchesWorkId(id, word)) return -1
        }
        rank = 1
    }
    return rank
}

export function workHighlights(value: string, words: readonly string[]): { text: string; hit: boolean }[] {
    const text = value.normalize('NFC')
    const lower = text.toLowerCase()
    // İ becomes two letters: no place after it is the same in both
    if (lower.length !== text.length) return [{ text, hit: false }]
    const marks = new Uint8Array(text.length)
    for (const word of words) {
        if (!word) continue
        for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + 1)) marks.fill(1, at, at + word.length)
    }
    const parts = []
    for (let i = 0; i < text.length;) {
        let end = i + 1
        while (end < text.length && marks[i] === marks[end]) end++
        parts.push({ text: text.slice(i, end), hit: !!marks[i] })
        i = end
    }
    return parts
}

export function orderWorkTrees(trees: readonly BoardNode[], rank: (id: string) => number): BoardNode[] {
    const visit = (node: BoardNode): { tree: BoardNode; rank: number } => {
        const children = node.children.map(visit).sort((a, b) => a.rank - b.rank)
        return {
            tree: { id: node.id, children: children.map(child => child.tree) },
            rank: Math.min(rank(node.id), children[0]?.rank ?? Infinity)
        }
    }
    return trees.map(visit).sort((a, b) => a.rank - b.rank).map(row => row.tree)
}
