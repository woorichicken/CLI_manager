import type { Dirent } from 'fs'
import { lstat, readdir, realpath, stat } from 'fs/promises'
import path from 'path'
import type { SessionMention } from '../../shared/conversation'
import type { SessionRelation, TerminalSession, Workspace } from '../../shared/types'
// The Mac's `@` menu builds its «Sessions» group with this pure function (electronChatTransport): the phone's
// group is the same because it is the same code over the same stored values, not a copy of it.
import { sessionMentionsFor } from '../../renderer/src/utils/sessionMentions'
import { workspacesInLoadOrder } from '../workspaceLoadOrder'
import { isProtectedPath, withinRoots } from './phoneFileAccess'

/**
 * The phone Chat box's `@` menu (phone gap ①, decision 0010 amended 2026-12-03): the sessions it can name and the
 * files it can name. Names only — nothing here reads what a file holds. Opening a named file stays 0010's rule:
 * the conversation must show the path, so putting it in the box grants nothing.
 */

/**
 * The «Sessions» group for `sessionId`, as the Mac's menu lists it: the stored workspaces in the order the
 * renderer loads them (`get-workspaces`), the stored relations, and the recently viewed ids the Mac's
 * transport asks main for. The session itself and answer threads are left out by `sessionMentionsFor`.
 */
export function phoneSessionMentions(input: {
    workspaces: Workspace[]
    relations: SessionRelation[]
    recentSessions: string[]
    sessionId: string
    query: string
    isRemoteBot?: (session: TerminalSession) => boolean
}): SessionMention[] {
    return sessionMentionsFor({
        relations: input.relations,
        sessionId: input.sessionId,
        workspaces: workspacesInLoadOrder([...input.workspaces]),
        viewedIds: input.recentSessions,
        query: input.query,
        isRemoteBot: input.isRemoteBot
    })
}

/** How many names the menu gets: the Mac's transport cuts its search at the same number (SEARCH_RESULTS). */
export const PHONE_FILE_NAME_RESULTS = 30
/**
 * How many folder entries one search looks at. The Mac's search has no such bound; a phone's keystroke should not
 * walk a home folder's whole Library — past this, the menu shows what was found so far.
 */
export const PHONE_FILE_NAME_VISITS = 20_000
/**
 * How long one search may take. Entries counted are not time: a folder of a hundred thousand names, or a network mount
 * that does not answer, holds a thread of the pool every async file call in main shares — and the box asks again at the
 * next keystroke without the last one being stopped. Past this, the menu shows what was found so far.
 */
export const PHONE_FILE_NAME_MS = 2_000
/** The folders the Mac's search skips (main `search-files`), and like it every folder whose name starts with a dot. */
const SKIPPED_FOLDERS = new Set(['.git', 'node_modules', '.next', 'dist', 'build', '.turbo', '.cache', 'coverage'])

export interface PhoneFileNameSearch {
    /** the session's folder, from the stored session (never from the request) */
    root: string
    query: string
    /** the Mac's home folder: the protected list is judged against it, as for opening a file */
    home: string
    /** this app's own data folder (the paired devices) — on the list like the rest */
    protectedPlaces?: readonly string[]
    limit?: number
    maxVisits?: number
    maxMs?: number
}

const form = (value: string): string => value.normalize('NFC')

/** What a folder entry is; null for a socket, a FIFO, a device — or a Dirent that does not know. */
const kindOf = (entry: { isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }): 'folder' | 'file' | 'link' | null =>
    entry.isDirectory() ? 'folder' : entry.isFile() ? 'file' : entry.isSymbolicLink() ? 'link' : null

/**
 * Paths under the session's folder whose name or relative path holds `query` (any case), relative to it — the Mac's
 * `@` file search, made safe to answer a phone:
 *  - a file on the protected list (decision 0010 — `.env`, keys, credentials, `.git/config`, a secrets folder, the
 *    home folder's key stores) is left out of the list too, judged on its name and on where a link really goes;
 *  - a link is listed only when it is a file inside the session's folder; a linked folder is never walked;
 *  - names come back composed (NFC): a Mac disk hands decomposed Korean names, the phone types composed ones.
 * Empty for an empty query, a folder that cannot be read or one on the list itself.
 */
export async function phoneFileNames(search: PhoneFileNameSearch): Promise<string[]> {
    const wanted = form(search.query).toLowerCase()
    if (!wanted || !path.isAbsolute(search.root)) return []
    const limit = search.limit ?? PHONE_FILE_NAME_RESULTS
    const maxVisits = search.maxVisits ?? PHONE_FILE_NAME_VISITS
    const deadline = Date.now() + (search.maxMs ?? PHONE_FILE_NAME_MS)
    const outOfTime = (): boolean => Date.now() >= deadline
    const root = path.normalize(search.root)
    let realRoot: string
    try {
        realRoot = await realpath(root)
    } catch {
        return []
    }
    const realHome = await realpath(search.home).catch(() => search.home)
    const homes = [search.home, realHome]
    const named = search.protectedPlaces ?? []
    const places = [...named, ...(await Promise.all(named.map((place) => realpath(place).catch(() => place))))]
    const isProtected = (target: string): boolean => isProtectedPath(target, homes, places)
    if (isProtected(root) || isProtected(realRoot)) return []

    const found: string[] = []
    let visits = 0
    const matches = (name: string, relative: string): boolean => form(name).toLowerCase().includes(wanted) || form(relative).toLowerCase().includes(wanted)

    const walk = async (relativeDir: string): Promise<void> => {
        if (outOfTime()) return
        let entries: Dirent[]
        try {
            entries = await readdir(path.join(root, relativeDir), { withFileTypes: true })
        } catch {
            return
        }
        for (const entry of entries) {
            if (found.length >= limit || visits >= maxVisits || outOfTime()) return
            visits++
            const relative = relativeDir ? path.join(relativeDir, entry.name) : entry.name
            const full = path.join(root, relative)
            // judged where the session names it and where it really is (the folder may sit behind a link) — after the
            // cheap tests: the list's judgement is the costly part of a keystroke that matches nothing. A file is judged
            // itself (the guard); a folder on the list is not walked (speed — what is in it would be left out anyway)
            const onTheList = (): boolean => isProtected(full) || isProtected(path.join(realRoot, relative))
            let kind = kindOf(entry)
            // a file system that does not say what an entry is (DT_UNKNOWN — some network ones): ask the disk, without following a link
            if (kind === null) kind = await lstat(full).then(kindOf, () => null)
            if (kind === 'folder') {
                if (SKIPPED_FOLDERS.has(entry.name) || entry.name.startsWith('.') || onTheList()) continue
                await walk(relative)
            } else if (kind === 'file') {
                if (matches(entry.name, relative) && !onTheList()) found.push(form(relative))
            } else if (kind === 'link') {
                if (!matches(entry.name, relative) || onTheList()) continue
                let real: string
                try {
                    real = await realpath(full)
                    if (!(await stat(real)).isFile()) continue
                } catch {
                    continue
                }
                if (!withinRoots(real, [realRoot]) || isProtected(real)) continue
                found.push(form(relative))
            }
        }
    }
    await walk('')
    return found
}
