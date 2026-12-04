import type { MapNode } from '../../utils/sessionMap'

/**
 * The pills a Find in the Map matches (report cc5b1e47): every word of the query in the session's name, case ignored,
 * in reading order — top to bottom, then left to right — so Enter walks down the map. An empty query matches nothing.
 */
export function mapFindMatches(nodes: ReadonlyArray<MapNode>, names: ReadonlyMap<string, string>, query: string): string[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (words.length === 0) return []
    return nodes
        .filter(node => {
            const name = (names.get(node.id) ?? '').toLowerCase()
            return words.every(word => name.includes(word))
        })
        .sort((a, b) => a.y - b.y || a.x - b.x)
        .map(node => node.id)
}

/** The match after (or before) `index`, round the ends. */
export function stepMapFind(count: number, index: number, direction: 1 | -1): number {
    if (count === 0) return 0
    return (index + direction + count) % count
}

/**
 * The scroll that puts a pill in the middle of the scroll box. The layout is in unzoomed pixels and the canvas is
 * drawn `zoom` times larger from its top-left corner, so the pill's place on screen is its layout place times the zoom.
 */
export function scrollToMapNode(node: Pick<MapNode, 'x' | 'y' | 'width'>, zoom: number, box: { clientWidth: number; clientHeight: number }): { left: number; top: number } {
    return {
        left: Math.max(0, (node.x + node.width / 2) * zoom - box.clientWidth / 2),
        top: Math.max(0, node.y * zoom - box.clientHeight / 2)
    }
}
