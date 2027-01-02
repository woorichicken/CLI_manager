import type { ClosedMemo } from '../../../shared/closedMemos'
import type { TerminalSession, Workspace, WorkspaceFolder } from '../../../shared/types'
import { sidebarWorkspaceOrder } from './sessionNavigation'

export interface MemoCardItem {
    sessionId: string
    /** empty for a closed session */
    workspaceId: string
    name: string
    folder: string
    pages: string[]
    starred: number[]
    remote?: TerminalSession['remote']
    hostMemo?: TerminalSession['hostMemo']
    /** when its words last changed; unset when that is not known */
    editedAt?: number
    /** set for a closed session: when it was closed */
    closedAt?: number
}

export const hasWords = (pages: readonly string[]): boolean => pages.some((page) => page.trim() !== '')

/**
 * Every session with a memo, in the sidebar's order. Sessions the sidebar leaves out (a reply thread, a hidden
 * worktree, a bot's home) have theirs too: a memo the person wrote is never missing here.
 */
export function memoCardsOf(
    workspaces: Workspace[],
    folders: WorkspaceFolder[],
    pagesOf: (session: TerminalSession) => string[],
    editingId: string | null = null,
    starredOf: (session: TerminalSession, pages: string[]) => number[] = () => [],
    editedAtOf: (session: TerminalSession) => number | undefined = (session) => session.memoEditedAt
): MemoCardItem[] {
    const listed = sidebarWorkspaceOrder(workspaces, folders, true, true)
    const ordered = [...listed, ...workspaces.filter((workspace) => !listed.includes(workspace))]
    return ordered.flatMap((workspace) => (workspace.sessions ?? []).flatMap((session) => {
        const pages = pagesOf(session)
        if (!hasWords(pages) && session.id !== editingId) return []
        return [{ sessionId: session.id, workspaceId: workspace.id, name: session.name, folder: workspace.name, pages, starred: starredOf(session, pages), editedAt: editedAtOf(session), ...(session.remote ? { remote: session.remote, hostMemo: session.hostMemo } : {}) }]
    }))
}

export function closedMemoCards(memos: readonly ClosedMemo[]): MemoCardItem[] {
    return memos.map(({ sessionId, name, folder, pages, starred = [], closedAt, editedAt }) => ({ sessionId, workspaceId: '', name, folder, pages, starred, closedAt, editedAt }))
}

const plain = (text: string): string => text.normalize('NFC').toLowerCase()

export function memoMatches(item: Pick<MemoCardItem, 'name' | 'folder' | 'pages'>, query: string): boolean {
    const words = plain(query).trim()
    return !words || [item.name, item.folder, ...item.pages].some((text) => plain(text).includes(words))
}

export const importantPages = ({ pages, starred }: Pick<MemoCardItem, 'pages' | 'starred'>): number[] => starred.filter((at) => pages[at]?.trim())

/** The page to show while finding, of the pages `among`: the one on the card when it has the words, else the first that has them. */
export function matchingPage(pages: readonly string[], shown: number, query: string, among: readonly number[] = pages.map((_, i) => i)): number {
    const words = plain(query).trim()
    const matching = words ? among.filter((at) => plain(pages[at]).includes(words)) : among
    const [first] = matching.length > 0 ? matching : among
    return first === undefined || matching.includes(shown) || (matching.length === 0 && among.includes(shown)) ? shown : first
}

/** `text` cut where the words are found, those pieces marked; the pieces joined are the text again. */
export function markFound(text: string, query: string): { text: string; found: boolean }[] {
    const words = plain(query).trim()
    const haystack = text.toLowerCase()
    // a character whose lower case is longer, or a decomposed name, would shift every place after it
    if (!words || haystack.length !== text.length) return [{ text, found: false }]
    const pieces: { text: string; found: boolean }[] = []
    let from = 0
    for (let at = haystack.indexOf(words); at >= 0; at = haystack.indexOf(words, from)) {
        if (at > from) pieces.push({ text: text.slice(from, at), found: false })
        pieces.push({ text: text.slice(at, at + words.length), found: true })
        from = at + words.length
    }
    if (from < text.length) pieces.push({ text: text.slice(from), found: false })
    return pieces
}
