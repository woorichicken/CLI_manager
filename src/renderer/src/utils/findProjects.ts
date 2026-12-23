import type { Workspace } from '../../../shared/types'

/** macOS hands folder names over with Hangul in separate letters. */
const plain = (text: string): string => text.normalize('NFC').toLowerCase()

/** Projects whose name or folder has every word of the query: names that start with it, then names, then folders. */
export function findProjects<T extends Pick<Workspace, 'name' | 'path'>>(workspaces: readonly T[], query: string): T[] {
    const wanted = plain(query).trim()
    if (!wanted) return [...workspaces]
    const words = wanted.split(/\s+/)
    const ranks: T[][] = [[], [], []]
    for (const workspace of workspaces) {
        const name = plain(workspace.name)
        const all = `${name} ${plain(workspace.path)}`
        if (!words.every((word) => all.includes(word))) continue
        ranks[name.startsWith(wanted) ? 0 : words.every((word) => name.includes(word)) ? 1 : 2].push(workspace)
    }
    return ranks.flat()
}
