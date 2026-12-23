import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Checklist, ChecklistItem } from '../../../shared/types'
import type { OwnerMac } from '../../../shared/sharedCrons'
import type { SharedChecklistItem } from '../../../shared/sharedWork'

/**
 * Header checklists from main (ChecklistStore), kept current — the same module-level
 * store as useInbox. Main sends the whole list, in header order, on every change
 * (panel or Control API), so the latest one wins.
 */

const EMPTY: Checklist[] = []

let snapshot: Checklist[] = EMPTY
const listeners = new Set<() => void>()
let unsubscribeIpc: (() => void) | null = null

function publish(next: Checklist[]): void {
    snapshot = next
    for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    if (!unsubscribeIpc) {
        unsubscribeIpc = window.api.onChecklists(publish)
        // Checklists made before this window (re)loaded were broadcast to nobody.
        window.api.getChecklists().then(publish).catch(() => {})
    }
    return () => {
        listeners.delete(listener)
        if (listeners.size === 0 && unsubscribeIpc) {
            unsubscribeIpc()
            unsubscribeIpc = null
        }
    }
}

/** Every checklist: open ones by nearest deadline, then finished ones. */
export function useChecklists(): Checklist[] {
    return useSyncExternalStore(subscribe, () => snapshot)
}

/**
 * The header shows the checklist looked at last. Moving to a session of another project brings up
 * that project's checklist when it has one (9ddedfe3 — 「체크리스트 각 폴더에 맞게」); a project with
 * none keeps the one on screen.
 */
const LAST_VIEWED_KEY = 'checklists-last-viewed'

function readLastViewed(): string | null {
    try {
        return localStorage.getItem(LAST_VIEWED_KEY)
    } catch {
        return null
    }
}

function writeLastViewed(id: string): void {
    try {
        localStorage.setItem(LAST_VIEWED_KEY, id)
    } catch {
        // Private storage off: the header falls back to the first checklist.
    }
}

/** Opens the header's checklist panel on one checklist — a bot row's «needs you» count (sidebar Bots section). */
export const SHOW_CHECKLIST_EVENT = 'climanager:show-checklist'

export function requestShowChecklist(id: string): void {
    writeLastViewed(id)
    window.dispatchEvent(new CustomEvent<string>(SHOW_CHECKLIST_EVENT, { detail: id }))
}

/** A checklist in the header: this Mac's, or a copy of another Mac's (decision 0034). */
export interface HeaderChecklist extends Checklist {
    other?: {
        mac: OwnerMac
        rev: string
        itemRevs: Record<string, string>
        project: string | null
        assigneeNames: Record<string, string | null>
        /** Session id → its name there. */
        sessionNames: Record<string, string>
    }
}

function itemOfCopy(copy: SharedChecklistItem): ChecklistItem {
    const status = copy.status === 'working' || copy.status === 'waiting' || copy.status === 'needs_you' || copy.status === 'canceled' ? copy.status : undefined
    return {
        id: copy.id, text: copy.text, createdAt: 0,
        ...(copy.doneAt !== null ? { doneAt: copy.doneAt } : {}), ...(status ? { status } : {}),
        ...(copy.assignee ? { assignee: copy.assignee.kind === 'bot' ? { kind: 'bot', name: copy.assignee.id } as const : { kind: 'session', id: copy.assignee.id } as const } : {}),
        ...(copy.wait ? { wait: copy.wait } : {}), ...(copy.ask ? { ask: { ...(copy.ask.id ? { id: copy.ask.id } : {}), text: copy.ask.text, replies: copy.ask.replies, at: copy.ask.at } } : {}),
        ...(copy.answer ? { answer: { text: copy.answer, at: 0, client: '' } } : {})
    }
}

let others: { macs: OwnerMac[]; checklists: HeaderChecklist[]; read: boolean } = { macs: [], checklists: [], read: false }

/** Two Macs set up from one copy can hold checklists of the same id. */
const keyOf = (list: HeaderChecklist): string => (list.other ? `${list.other.mac.id}/${list.id}` : list.id)
const othersListeners = new Set<() => void>()
let stopOthers: (() => void) | null = null

async function readOthers(): Promise<void> {
    const [lists, items] = await Promise.all([window.api.getSharedWork('checklist'), window.api.getSharedWork('checklist-item')])
    const macs = new Map(lists.macs.map((mac) => [mac.id, mac]))
    const byList = new Map<string, SharedChecklistItem[]>()
    for (const { owner, item } of items.items) byList.set(`${owner}/${item.checklistId}`, [...(byList.get(`${owner}/${item.checklistId}`) ?? []), item])
    const checklists = lists.items.flatMap(({ owner, item: list }): HeaderChecklist[] => {
        const mac = macs.get(owner)
        if (!mac) return []
        const rows = (byList.get(`${owner}/${list.id}`) ?? []).sort((a, b) => a.n - b.n)
        return [{
            id: list.id, title: list.title, items: rows.map(itemOfCopy), createdAt: list.createdAt, updatedAt: 0, client: list.createdBy, ...(list.due ? { due: list.due } : {}),
            other: { mac, rev: list.rev, itemRevs: Object.fromEntries(rows.map((row) => [row.id, row.rev])), project: list.project, assigneeNames: Object.fromEntries(rows.map((row) => [row.id, row.assignee?.name ?? null])), sessionNames: Object.fromEntries(rows.flatMap((row) => (row.assignee?.kind === 'session' && row.assignee.name ? [[row.assignee.id, row.assignee.name]] : []))) }
        }]
    })
    const open = (list: Checklist): number => (list.items.length > 0 && list.items.every((item) => item.doneAt !== undefined || item.status === 'canceled') ? 1 : 0)
    checklists.sort((a, b) => open(a) - open(b) || (a.due ?? '9').localeCompare(b.due ?? '9') || b.createdAt - a.createdAt)
    others = { macs: lists.macs, checklists, read: true }
    for (const listener of othersListeners) listener()
}

function subscribeOthers(listener: () => void): () => void {
    othersListeners.add(listener)
    if (!stopOthers) {
        const read = (): void => void readOthers().catch(() => undefined)
        const offs = [window.api.onSharedWork(read), window.api.onHostCatalog(read)]
        stopOthers = () => offs.forEach((off) => off())
        read()
    }
    return () => {
        othersListeners.delete(listener)
        if (othersListeners.size === 0) {
            stopOthers?.()
            stopOthers = null
        }
    }
}

export interface CurrentChecklist {
    checklists: HeaderChecklist[]
    /** Whatever the filter shows. */
    all: HeaderChecklist[]
    current: HeaderChecklist | null
    /** The other Macs whose checklists can be here. */
    macs: OwnerMac[]
    /** null: every Mac · 'this': this one · a Mac's id. */
    onMac: string | null
    setOnMac: (macId: string | null) => void
    /** Position of `current` from 0, -1 when there is none. */
    index: number
    /** One step through the header order, wrapping at both ends. */
    page: (delta: 1 | -1) => void
    select: (id: string) => void
}

/**
 * Which checklist the header shows: the one looked at last, or the first in header order
 * when that one is gone (removed, or never picked). `viewedWorkspaceId` is the project of the
 * session in view: when it changes, that project's first checklist in header order (open ones
 * by nearest deadline come first) takes the header — unless the one shown already belongs there.
 */
export function useCurrentChecklist(viewedWorkspaceId?: string): CurrentChecklist {
    const own = useChecklists()
    const elsewhere = useSyncExternalStore(subscribeOthers, () => others)
    const [pickedMac, setOnMac] = useState<string | null>(null)
    // a Mac that left the list takes its filter along
    const onMac = pickedMac === 'this' && elsewhere.macs.length > 0 ? 'this' : elsewhere.macs.some((mac) => mac.id === pickedMac) ? pickedMac : null
    const all = useMemo<HeaderChecklist[]>(() => [...own, ...elsewhere.checklists], [own, elsewhere])
    const checklists = useMemo(() => all.filter((list) => onMac === null || (list.other?.mac.id ?? 'this') === onMac), [all, onMac])
    const [lastViewed, setLastViewed] = useState<string | null>(readLastViewed)
    const byKey = checklists.findIndex((c) => keyOf(c) === lastViewed)
    const found = byKey >= 0 ? byKey : checklists.findIndex((c) => c.id === lastViewed)
    const index = found >= 0 ? found : checklists.length > 0 ? 0 : -1

    const select = useCallback((id: string) => {
        setLastViewed(id)
        writeLastViewed(id)
    }, [])
    useEffect(() => {
        const onShow = (event: Event): void => {
            const id = (event as CustomEvent<string>).detail
            if (typeof id !== 'string') return
            setOnMac(null)
            select(id)
        }
        window.addEventListener(SHOW_CHECKLIST_EVENT, onShow)
        return () => window.removeEventListener(SHOW_CHECKLIST_EVENT, onShow)
    }, [select])

    // What the header shows is what was looked at: without this, a new checklist with an earlier
    // deadline would take the header over before the user ever picked one.
    // The other Macs' lists are read a moment after this Mac's: one of them that was looked at last is waited for.
    const shownId = index >= 0 && (found >= 0 || elsewhere.read) ? keyOf(checklists[index]) : null
    useEffect(() => {
        if (shownId && shownId !== lastViewed) select(shownId)
    }, [shownId, lastViewed, select])

    // Only a change of project moves the header: paging ‹ › inside one project stays as picked.
    // A list that arrives after the switch (first load) does not count as a switch either.
    const followedWorkspaceRef = useRef<string | undefined>(undefined)
    useEffect(() => {
        if (!viewedWorkspaceId || viewedWorkspaceId === followedWorkspaceRef.current) return
        followedWorkspaceRef.current = viewedWorkspaceId
        const shown = index >= 0 ? checklists[index] : null
        if (shown?.workspaceId === viewedWorkspaceId) return
        const match = checklists.find((c) => c.workspaceId === viewedWorkspaceId)
        if (match) select(match.id)
    }, [viewedWorkspaceId, checklists, index, select])

    const page = useCallback(
        (delta: 1 | -1) => {
            if (checklists.length === 0) return
            const next = (Math.max(index, 0) + delta + checklists.length) % checklists.length
            select(keyOf(checklists[next]))
        },
        [checklists, index, select]
    )

    return { checklists, all, current: index >= 0 ? checklists[index] : null, index, page, select, macs: elsewhere.macs, onMac, setOnMac }
}
