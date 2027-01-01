import { useEffect, useMemo, useRef, useState } from 'react'
import { isChecklistStarOnly, type ChecklistEdit, type WholeChecklist } from '../../../shared/sharedChecklists'
import type { Checklist, ChecklistItem } from '../../../shared/types'
import { ownerMacName, type OwnerMac } from '../../../shared/sharedCrons'
import { asOfWords } from '../../../shared/hostCatalog'
import type { HeaderChecklist } from '../hooks/useChecklists'

/** `rev`: another Mac's title and deadline, or its item, as this change left it. */
export type ChecklistOpResult = { ok: true; rev?: string } | { ok: false; message: string; /** Refused because it is not what the person saw. */ changed?: true; /** Sent, and no answer came back: it may have been done. */ unknown?: true }

/** How long until a checklist its Mac did not answer whole is asked for again, while the panel shows it (ms). */
const WHOLE_RETRY_MS = 5_000

/**
 * What the panel does to a checklist, wherever it is kept. `seen`: the revision the person started from — taken when an
 * edit begins, not when it ends, so what someone else wrote in between is never put over without a word.
 */
export interface ChecklistOps {
    update(patch: { title?: string; due?: string | null; workspaceId?: string | null; tags?: string[]; starred?: boolean }, seen?: string): Promise<ChecklistOpResult>
    remove(seen?: string): Promise<ChecklistOpResult>
    addItem(text: string): Promise<ChecklistOpResult>
    updateItem(itemId: string, patch: { text?: string; done?: boolean }, seen?: string): Promise<ChecklistOpResult>
    removeItem(itemId: string): Promise<ChecklistOpResult>
    assign(itemId: string, assignee: string | null, seen?: string): Promise<ChecklistOpResult>
    setItemDue(itemId: string, due: string | null, seen?: string): Promise<ChecklistOpResult>
    answer(itemId: string, text: string, askId?: string): Promise<ChecklistOpResult>
    /** The question is read, or unread again. It changes nothing of the item, so it is compared with the question alone. */
    markRead(itemId: string, read: boolean, askId?: string): Promise<ChecklistOpResult>
    /** The revisions as they are on screen now; undefined on this Mac, where a change is in at once. */
    seen(): string | undefined
    headSeen(): string | undefined
    itemSeen(itemId: string): string | undefined
    /** What a new deadline of it is compared with — on this Mac the deadline itself, as an agent can set one while the field is open. */
    itemDueSeen(item: ChecklistItem): string | undefined
    /** False, and said why: the owner's older app told nothing of deadlines, so there is none to start from. */
    startItemDue(): boolean
}

export interface ChecklistInPanel {
    shown: Checklist | null
    readOnly: boolean
    ops: ChecklistOps
    problem: string | null
    /** Asked of its Mac and not answered yet, by item id or the checklist's own. */
    asked: ReadonlySet<string>
    /** These words are its Mac's own: a copy's can be cut or have something hidden, and are not to be edited. */
    titleWhole: boolean
    /** All of it is as its Mac has it now, not put together from a copy. */
    original: boolean
    tagsEditable: boolean
    itemWhole: (itemId: string) => boolean
}

/** Why another Mac's checklists cannot be changed from here now; null when they can. */
export function whyReadOnly(mac: OwnerMac | undefined): string | null {
    return !mac ? null
        : mac.older ? `${ownerMacName(mac)} runs an older CLI Manager — update it to change its checklists from here.`
            : !mac.reachable ? `Can't reach ${ownerMacName(mac)}${mac.asOf ? ` · as of ${asOfWords(mac.asOf)}` : ''}. It can be read, not changed, until it answers.`
                : !mac.direct ? `${ownerMacName(mac)} is known here only through another Mac. Add it in Settings › Remote hosts to change its checklists from here.` : null
}

function here(id: string, say: (problem: string | null) => void): ChecklistOps {
    const done = async (went: Promise<boolean>, message = 'That did not go through.'): Promise<ChecklistOpResult> => {
        say(null)
        if (await went) return { ok: true }
        say(message)
        return { ok: false, message }
    }
    return {
        update: (patch) => done(window.api.updateChecklist(id, patch)),
        remove: () => done(window.api.removeChecklist(id)),
        addItem: (text) => done(window.api.addChecklistItem(id, text), 'The item was not added — the checklist is full, or was deleted meanwhile.'),
        updateItem: (itemId, patch) => done(window.api.updateChecklistItem(id, itemId, patch)),
        removeItem: (itemId) => done(window.api.removeChecklistItem(id, itemId)),
        assign: (itemId, assignee) => window.api.setChecklistItemWork(id, itemId, { assignee }),
        setItemDue: async (itemId, due, seen) => {
            const answer = await window.api.setChecklistItemWork(id, itemId, { due, ...(seen !== undefined && { dueSeen: seen || null }) })
            say(answer.ok ? null : answer.message)
            return answer.ok ? { ok: true, rev: due ?? '' } : answer
        },
        answer: (itemId, text, askId) => window.api.answerChecklistItem(id, itemId, text, askId),
        markRead: (itemId, read, askId) => window.api.markChecklistQuestionRead(id, itemId, read, askId),
        seen: () => undefined,
        headSeen: () => undefined,
        itemSeen: () => undefined,
        itemDueSeen: (item) => item.due ?? '',
        startItemDue: () => true
    }
}

interface Seen {
    rev?: string
    headRev?: string
    itemRevs: Record<string, string>
    duesUnknown?: true
    /** The whole one is on its way. */
    reading?: true
}

/** Said as long as the owner's answer is its older app's. */
const WITHOUT_DUES = Symbol('no item deadlines there')
type Said = string | typeof WITHOUT_DUES

function there(list: HeaderChecklist, seen: Seen, say: (problem: Said | null) => void, wait: (key: string, on: boolean) => void, refresh: () => void, marked: (itemId: string, askId: string | undefined, read: boolean) => void): ChecklistOps {
    const { mac } = list.other!
    const ask = async (edit: ChecklistEdit, rev?: string): Promise<ChecklistOpResult> => {
        say(null)
        const what = 'itemId' in edit ? edit.itemId : list.id
        wait(what, true)
        const answer = await window.api.editOwnerChecklist(mac.id, list.id, edit, rev).finally(() => wait(what, false))
        if (answer.ok) return { ok: true, ...(answer.value ? { rev: answer.value.headRev ?? answer.value.itemRev } : {}) }
        say(answer.message)
        return answer
    }
    // an edit with nothing to compare would be taken whatever the item says by now
    const guarded = async (edit: ChecklistEdit, rev: string | undefined): Promise<ChecklistOpResult> => {
        if (rev) return ask(edit, rev)
        const message = `Still reading it from ${ownerMacName(mac)} — try again in a moment.`
        say(message)
        return { ok: false, message }
    }
    return {
        update: async ({ title, due, tags, starred }, from = seen.headRev) => {
            const edit = { kind: 'update' as const, title, due, ...(tags && { tags }), ...(starred !== undefined && { starred }) }
            const starOnly = isChecklistStarOnly(edit)
            if (starOnly) say(null)
            const result = starOnly ? await window.api.editOwnerChecklist(mac.id, list.id, { kind: 'update', starred }) : await guarded(edit, from)
            if (starOnly && !result.ok) say(result.message)
            if ((tags || starred !== undefined) && (result.ok || result.changed || result.unknown)) refresh()
            return result
        },
        remove: (from = seen.rev) => guarded({ kind: 'remove' }, from),
        // nothing is overwritten by one more item
        addItem: (text) => ask({ kind: 'add-item', text }),
        updateItem: (itemId, patch, from = seen.itemRevs[itemId]) => guarded({ kind: 'item', itemId, ...patch }, from),
        removeItem: (itemId) => guarded({ kind: 'remove-item', itemId }, seen.itemRevs[itemId]),
        assign: (itemId, assignee, from = seen.itemRevs[itemId]) => guarded({ kind: 'item', itemId, assignee }, from),
        setItemDue: (itemId, due, from = seen.itemRevs[itemId]) => guarded({ kind: 'item', itemId, due }, from),
        markRead: async (itemId, read, askId) => {
            const result = await window.api.editOwnerChecklist(mac.id, list.id, { kind: 'read', itemId, read, askId })
            if (result.ok) marked(itemId, askId, read)
            refresh()
            return result.ok ? { ok: true } : result
        },
        answer: (itemId, text, askId) => guarded({ kind: 'answer', itemId, text, askId }, seen.itemRevs[itemId]),
        seen: () => seen.rev,
        headSeen: () => seen.headRev,
        itemSeen: (itemId) => seen.itemRevs[itemId],
        itemDueSeen: (item) => seen.itemRevs[item.id],
        startItemDue: () => {
            say(seen.duesUnknown ? WITHOUT_DUES : null)
            // updated since, no revision need have moved: nothing else would have it read again
            if (seen.duesUnknown && !seen.reading) refresh()
            return !seen.duesUnknown
        }
    }
}

/**
 * The checklist in the panel and what can be done to it. Another Mac's is shown from its copy at once and whole when its
 * Mac answers; every change is asked of that Mac, and while it does not answer the checklist can only be read.
 */
export function useChecklistOps(list: HeaderChecklist | null): ChecklistInPanel {
    const [said, setSaid] = useState<ReadonlyMap<string, Said>>(new Map())
    const [asked, setAsked] = useState<ReadonlySet<string>>(new Set())
    const [read, setRead] = useState<{ of: string; key: string; whole: WholeChecklist } | null>(null)
    const [unread, setUnread] = useState<{ of: string; message: string } | null>(null)
    const [again, setAgain] = useState(0)
    const mac = list?.other?.mac
    const askable = !!mac?.direct && mac.reachable && !mac.older
    const of = mac && list ? `${mac.id}/${list.id}` : null
    // the copy as it is now: the whole one is read again when any part of it changed — a question marked read changes no revision
    const key = list?.other ? JSON.stringify([of, list.other.rev, list.other.itemRevs, list.items.filter((item) => item.ask?.readAt).map((item) => item.id), again]) : null
    const alive = useRef(true)
    useEffect(() => {
        alive.current = true
        return () => {
            alive.current = false
        }
    }, [])
    useEffect(() => {
        if (!key || !mac || !list || !of || !askable) return undefined
        let current = true
        let retry: ReturnType<typeof setTimeout> | undefined
        void window.api.getOwnerChecklist(mac.id, list.id).then((answer) => {
            if (!current) return
            if (answer.ok) {
                setRead({ of, key, whole: answer.value })
                setUnread(null)
                return
            }
            setUnread({ of, message: answer.message })
            retry = setTimeout(() => setAgain((n) => n + 1), WHOLE_RETRY_MS)
        })
        return () => {
            current = false
            clearTimeout(retry)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, askable, again])

    const id = list?.id
    const view = useMemo(() => {
        if (!list?.other) return { shown: list, seen: { itemRevs: {} } as Seen, titleWhole: true, whole: null as Set<string> | null }
        const answered = read && read.of === of ? read.whole : null
        const dues = new Map(list.items.map((item) => [item.id, item.due]))
        const whole = answered?.duesUnknown ? { ...answered, checklist: { ...answered.checklist, items: answered.checklist.items.map((item) => ({ ...item, due: dues.get(item.id) })) } } : answered
        if (whole && read!.key === key) return { shown: whole.checklist, seen: { ...whole.revs, duesUnknown: whole.duesUnknown } as Seen, titleWhole: true, whole: new Set(whole.checklist.items.map((item) => item.id)) }
        // the copy moved on since the whole was read: what did not change is still whole
        const { rev, itemRevs } = list.other
        const kept = new Map((whole?.checklist.items ?? []).filter((item) => whole!.revs.itemRevs[item.id] === itemRevs[item.id]).map((item) => [item.id, item]))
        const sameHead = !!whole && whole.revs.rev === rev
        const shown: Checklist = { ...list, ...(sameHead ? { title: whole!.checklist.title } : {}), items: list.items.map((item): ChecklistItem => kept.get(item.id) ?? item) }
        return { shown, seen: { rev, itemRevs, reading: true, duesUnknown: whole?.duesUnknown, ...(sameHead ? { headRev: whole!.revs.headRev } : {}) } as Seen, titleWhole: sameHead, whole: new Set(kept.keys()) }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [list, read, key])

    const ops = useMemo(() => {
        const say = (text: Said | null): void => {
            if (!alive.current) return
            setSaid((kept) => {
                const next = new Map(kept)
                if (text === null) next.delete(of ?? id ?? '')
                else next.set(of ?? id ?? '', text)
                return next
            })
        }
        if (!list?.other) return here(id ?? '', say)
        return there(
            list, view.seen, say,
            (what, on) => alive.current && setAsked((kept) => new Set(on ? [...kept, `${of} ${what}`] : [...kept].filter((entry) => entry !== `${of} ${what}`))),
            () => alive.current && setAgain((n) => n + 1),
            // as its Mac took it, until the whole one is read again
            (itemId, askId, read) => alive.current && setRead((kept) => kept && {
                ...kept,
                whole: { ...kept.whole, checklist: { ...kept.whole.checklist, items: kept.whole.checklist.items.map((item) => (item.id === itemId && item.ask && item.ask.id === askId ? { ...item, ask: { ...item.ask, readAt: read ? Date.now() : null } } : item)) } }
            })
        )
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id, of, view])

    // two Macs can hold the same ids: what is waited for on one does not lock the other's
    const askedHere = useMemo(() => new Set([...asked].filter((entry) => entry.startsWith(`${of} `)).map((entry) => entry.slice(`${of} `.length))), [asked, of])

    const why = whyReadOnly(mac)
    const told = said.get(of ?? id ?? '')
    const saidNow = told !== WITHOUT_DUES ? told
        : mac && view.seen.duesUnknown ? `${ownerMacName(mac)} runs an older CLI Manager without item deadlines. Update it there, then try again.` : null
    const partly = unread && unread.of === of && !view.titleWhole ? `Only a short copy is shown: ${unread.message} Trying again…` : null
    const original = !mac || (read !== null && read.key === key)
    return {
        shown: view.shown, original, readOnly: why !== null, ops, problem: why ?? saidNow ?? partly, asked: askedHere,
        tagsEditable: !mac || (askable && original && Array.isArray(read?.whole.checklist.tags)),
        titleWhole: view.titleWhole, itemWhole: (itemId) => !view.whole || view.whole.has(itemId)
    }
}
