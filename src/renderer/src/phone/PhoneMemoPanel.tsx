import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, FilePlus, Lock, StickyNote, Trash2, X } from 'lucide-react'
import { PHONE_API, type PhoneMemoResponse, type PhoneMemoWriteResult } from '../../../shared/phone'
import { deleteMemoPage, shortenUrl, splitMemoLinks, turnMemoPage } from '../components/SessionMemo'
import { getJson, PhoneApiError, postJson } from './api'

/** Typing pauses this long before the pad is sent (the Mac's pad waits 500ms; a phone's network is slower). */
const SAVE_DEBOUNCE_MS = 800
/** The delete button asks for a second tap this long before it resets — the Mac's DELETE_CONFIRM_MS. */
const DELETE_CONFIRM_MS = 3000
/**
 * A save smaller than this goes with `keepalive`, so it still reaches the Mac when the phone locks or the page
 * goes away mid-request (browsers cap keepalive bodies at 64KB; a bigger pad is sent without it).
 */
const KEEPALIVE_MAX_BYTES = 60_000
/** Counted in bytes, as the browser does: a Korean letter is three of them. */
export const memoSaveFitsKeepalive = (body: string): boolean => new TextEncoder().encode(body).length < KEEPALIVE_MAX_BYTES
/** While the pad is open and the page in front, the Mac's pad is read this often — an edit there shows here. */
const PULL_MS = 2000
/**
 * Context kept around a stretch the phone typed or deleted, so the same characters elsewhere on the page do
 * not count (a «3» → «4» must not read as kept because some «4» stands elsewhere).
 */
const EDIT_CONTEXT_CHARS = 12
/** A read that has not come back after this long no longer holds the next one back (a phone that slept mid-request). */
const PULL_STALE_MS = 10_000

type SaveState = 'idle' | 'saving' | 'saved' | 'failed'

interface MemoConflict {
    pages: string[]
    hidden: boolean[]
    revision: string
    /**
     * `overwritten`: the Mac saved over what this phone had just saved (its pad was mid-typing).
     * `unsaved`: opened again after a save that failed, and the Mac's pad is as it was. The save may have reached it and been
     * undone there since: the phone cannot tell.
     */
    reason: 'changed' | 'overwritten' | 'unsaved'
}
const CONFLICT_WORDS: Record<MemoConflict['reason'], string> = {
    changed: 'Changed on the Mac while you were writing.',
    overwritten: 'The Mac saved over your last change.',
    unsaved: 'The Mac does not have your last change.'
}

/** What was typed on a pad and is not known to be on the Mac. Typing more makes another. */
interface UnsavedWords {
    pages: string[]
    hidden: boolean[]
    pad: {
        /** on the screen, or its save is on its way */
        isBusy: () => boolean
        /** the Mac's pages as it last knew them (JSON) */
        saved: () => string | null
    }
}
/**
 * By session, oldest first. Words go when the Mac has them or the person takes the Mac's instead; a save that fails leaves them
 * here. In memory only: typed words stay out of the phone's storage.
 */
const unsavedWords = new Map<string, readonly UnsavedWords[]>()
const unsavedIn = (sessionId: string): readonly UnsavedWords[] => unsavedWords.get(sessionId) ?? []

const samePages = (a: readonly string[], b: readonly string[]): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Of the words that were there `then`: the same words typed since are not settled by it. */
function settleWords(sessionId: string, then: readonly UnsavedWords[], isSettled: (words: UnsavedWords) => boolean): void {
    unsavedWords.set(sessionId, unsavedIn(sessionId).filter((words) => !(then.includes(words) && isSettled(words))))
}

/** A save that reached the Mac: the pad it was made on and what it put there (both as the phone sees them). */
export interface MemoWrite {
    base: string[]
    mine: string[]
}

/** What a read of the Mac's pad does to the open panel. */
export type MemoPullVerdict =
    /** nothing: an old answer, the same version, or not now (typing, composing, the band up) — a later read tries again */
    | 'ignore'
    /**
     * the Mac holds what is on screen already: only its version is taken — the Mac restarted (the version is keyed
     * per run), wrote the same text, or kept a save whose answer this phone never got
     */
    | 'adopt-revision'
    /** the Mac's pages replace the ones on screen */
    | 'apply'
    /** the band: the phone holds text the Mac does not have, and the Mac changed meanwhile */
    | 'conflict'

export interface MemoPullState {
    /** the panel's save generation when the read left, and now: a save, Load Mac's or Keep mine in between make it old */
    generationAtStart: number
    generation: number
    /** a save is on its way */
    saving: boolean
    /** «Changed on the Mac» is waiting for the person */
    conflictShown: boolean
    /** the version this phone last knew */
    knownRevision: string
    /** the pages the Mac holds as far as this phone knows, and the pages on screen (JSON; null before the first read) */
    saved: string | null
    shown: string | null
    /** the last save this phone made, while what it knows still comes from it */
    lastWrite: MemoWrite | null
    /** a keyboard is composing (Korean IME): the text is not settled */
    composing: boolean
    /** the page is being typed in */
    focused: boolean
}

/** The pad as the panel holds it: at least one page. */
export function memoPagesShown(pages: readonly string[]): string[] {
    return pages.length > 0 ? [...pages] : ['']
}

/**
 * Whether the Mac's pad `remote` still holds what this phone's last save changed. False when the Mac saved
 * a pad made before it — its memo was mid-typing when the phone's write came, and its own save went over it.
 * An edit the Mac made on top of the phone's text keeps that text, so it reads true.
 */
export function memoWriteSurvives(write: MemoWrite, remote: readonly string[]): boolean {
    const { base, mine } = write
    // pages added or deleted on the phone: the Mac's pad still has as many
    if (base.length !== mine.length) return remote.length === mine.length
    for (let i = 0; i < mine.length; i++) {
        const before = base[i]
        const after = mine[i]
        if (before === after) continue
        const page = remote[i] ?? ''
        let start = 0
        while (start < before.length && start < after.length && before[start] === after[start]) start++
        let end = 0
        while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++
        // what the phone typed, with a little of what stands around it, must be there
        if (after.length - end > start) {
            const typed = after.slice(Math.max(0, start - EDIT_CONTEXT_CHARS), Math.min(after.length, after.length - end + EDIT_CONTEXT_CHARS))
            if (!page.includes(typed)) return false
            continue
        }
        // only deleted: the deleted stretch with a little of what stood around it must be gone
        const gone = before.slice(Math.max(0, start - EDIT_CONTEXT_CHARS), Math.min(before.length, before.length - end + EDIT_CONTEXT_CHARS))
        if (page.includes(gone)) return false
    }
    return true
}

/**
 * What a read of the Mac's pad does to the open panel (PR #248 r2 — the pad follows the Mac while it is open).
 * An answer that left before a save came back is old: taken, it would put the old version back and the next
 * save would be refused for nothing. Text the Mac does not have is never replaced: it brings the band, as a
 * refused save does. The page being typed in waits for the person to leave it (a caret moved under a phone
 * keyboard mid-word cannot be tested here), and so does a composition.
 */
export function judgeMemoPull(state: MemoPullState, reply: PhoneMemoResponse): MemoPullVerdict {
    if (state.generationAtStart !== state.generation || state.saving || state.conflictShown) return 'ignore'
    if (reply.revision === state.knownRevision) return 'ignore'
    const remote = JSON.stringify(memoPagesShown(reply.pages))
    if (remote === state.saved || remote === state.shown) return 'adopt-revision'
    if (state.composing) return 'ignore'
    if (state.shown !== state.saved) return 'conflict'
    if (state.lastWrite && !memoWriteSurvives(state.lastWrite, JSON.parse(remote) as string[])) return 'conflict'
    if (state.focused) return 'ignore'
    return 'apply'
}

/**
 * The session's memo pad on the phone (84188aa0): the Mac's pages, one at a time, links as short taps.
 * Read when it opens, and again every 2 seconds while it is open and the page in front: an edit on the Mac shows
 * here without reopening (PR #248 r2). See `judgeMemoPull` for when a read waits or brings the band.
 *
 * A device that may type writes it too (decision 0009 amendment 2026-12-02): tap the page to type, and it
 * saves itself a moment later, and when the page turns or the pad closes. New page and Delete work as on the
 * Mac. Each write names the version it was made on; when the Mac changed the pad meanwhile nothing is
 * overwritten and the phone asks which to keep. It asks the same when the memo is opened again after its pad went off
 * the screen with words that the Mac did not take. A page that hides a secret is read-only here: what the phone
 * holds is the mask, not the Mac's text.
 */
export function PhoneMemoPanel(props: PhoneMemoPanelProps) {
    // a pad per session: the one the page moved away from still holds its text and version, and sends the rest itself
    return <MemoPad key={props.sessionId} {...props} />
}

interface PhoneMemoPanelProps {
    sessionId: string
    /** the session's name, in the head: the list's ⋯ opens it over the drawer, where nothing else says whose it is */
    name: string
    canWrite: boolean
    onClose: () => void
}

function MemoPad({ sessionId, name, canWrite, onClose }: PhoneMemoPanelProps) {
    const [pages, setPages] = useState<string[] | null>(null)
    const [hidden, setHidden] = useState<boolean[]>([])
    const [failed, setFailed] = useState(false)
    const [index, setIndex] = useState(0)
    const [editing, setEditing] = useState(false)
    const [saveState, setSaveState] = useState<SaveState>('idle')
    const [saveError, setSaveError] = useState<string | null>(null)
    const [conflict, setConflict] = useState<MemoConflict | null>(null)
    const [confirmingDelete, setConfirmingDelete] = useState(false)

    // What a save sends is read from refs: a save started by a timer or a page turn sees the latest pages.
    const pagesRef = useRef<string[] | null>(null)
    const revisionRef = useRef('')
    /** what the Mac holds as far as this phone knows: a save with nothing new is not sent */
    const savedRef = useRef<string | null>(null)
    const timerRef = useRef<number | null>(null)
    const inFlightRef = useRef(false)
    /** pages changed while a save was on its way: one more goes when it comes back */
    const againRef = useRef(false)
    /** a 409 is waiting for the person's choice: nothing is sent until then */
    const conflictRef = useRef(false)
    const confirmTimerRef = useRef<number | null>(null)
    const textareaRef = useRef<HTMLTextAreaElement>(null)
    /** Close was tapped with text not yet on the Mac: the pad closes once it is, and stays open if it is not */
    const closeAfterSaveRef = useRef(false)
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose
    const onScreenRef = useRef(true)
    useEffect(() => {
        onScreenRef.current = true
        return () => {
            onScreenRef.current = false
        }
    }, [])
    const selfRef = useRef<UnsavedWords['pad']>({ isBusy: () => onScreenRef.current || inFlightRef.current, saved: () => savedRef.current })
    /** this pad's own among the unsaved words */
    const wordsRef = useRef<UnsavedWords | null>(null)
    const settleOwn = useCallback((): void => settleWords(sessionId, unsavedIn(sessionId), (words) => words === wordsRef.current), [sessionId])
    const holdWords = useCallback(
        (held: string[], heldHidden: boolean[]): void => {
            settleOwn()
            wordsRef.current = { pages: held, hidden: heldHidden, pad: selfRef.current }
            unsavedWords.set(sessionId, [...unsavedIn(sessionId), wordsRef.current])
        },
        [sessionId, settleOwn]
    )
    /** Off the screen, a late answer must not close the pad opened since. */
    const closeAfterSave = (): void => {
        if (closeAfterSaveRef.current && onScreenRef.current) onCloseRef.current()
    }

    /** goes up when a save comes back and on Load Mac's / Keep mine: a read that left before is old */
    const generationRef = useRef(0)
    /** one read at a time: the latest read's number and when it left (a stale one stops holding the next back) */
    const pullSeqRef = useRef(0)
    const pullingSinceRef = useRef<number | null>(null)
    /** this phone's last save, while what the phone knows still comes from it (see memoWriteSurvives) */
    const lastWriteRef = useRef<MemoWrite | null>(null)
    const composingRef = useRef(false)

    const showPad = useCallback((body: PhoneMemoResponse) => {
        const next = memoPagesShown(body.pages)
        pagesRef.current = next
        revisionRef.current = body.revision
        savedRef.current = JSON.stringify(next)
        lastWriteRef.current = null
        setPages(next)
        setHidden(next.map((_, i) => body.hidden?.[i] === true))
        setIndex((current) => Math.min(current, next.length - 1))
    }, [])

    /** The band: what this phone holds stays on screen; Keep mine sends it, Load Mac's takes the Mac's. */
    const askWhich = useCallback((macs: PhoneMemoResponse, reason: MemoConflict['reason']): void => {
        conflictRef.current = true
        closeAfterSaveRef.current = false
        setConflict({ pages: macs.pages, hidden: macs.hidden, revision: macs.revision, reason })
        setSaveState('failed')
        setSaveError(null)
    }, [])

    const pull = useCallback((): void => {
        if (pullingSinceRef.current !== null && Date.now() - pullingSinceRef.current < PULL_STALE_MS) return
        pullingSinceRef.current = Date.now()
        const seq = ++pullSeqRef.current
        const generationAtStart = generationRef.current
        const unsavedAtStart = unsavedIn(sessionId)
        getJson<PhoneMemoResponse>(`${PHONE_API.memo}/${encodeURIComponent(sessionId)}`)
            .then((body) => {
                if (seq !== pullSeqRef.current || !onScreenRef.current) return
                // a refusal that carries a status (a device unpaired meanwhile) is not a pad: treated as a failed read
                if (!Array.isArray(body?.pages) || typeof body?.revision !== 'string') throw new Error('not a memo')
                const box = textareaRef.current
                const focused = box !== null && document.activeElement === box
                const shown = pagesRef.current === null ? null : JSON.stringify(pagesRef.current)
                const isUntouched = shown === savedRef.current && !inFlightRef.current && !conflictRef.current && !composingRef.current && !focused
                const macs = memoPagesShown(body.pages)
                const isCurrent = generationAtStart === generationRef.current
                // the Mac had these words after they were typed: only the answer to their save was lost
                if (isCurrent) settleWords(sessionId, unsavedAtStart, (words) => samePages(words.pages, macs))
                const left = canWrite && isUntouched && isCurrent ? unsavedIn(sessionId).find((words) => !words.pad.isBusy()) : undefined
                if (left) {
                    const leftSaved = left.pad.saved()
                    left.pad = selfRef.current
                    wordsRef.current = left
                    showPad(body)
                    pagesRef.current = left.pages
                    // until it is answered: put away and opened again, the band says the same
                    savedRef.current = leftSaved
                    setPages(left.pages)
                    setHidden(left.hidden)
                    setIndex(Math.max(0, left.pages.findIndex((page, i) => page !== macs[i])))
                    setFailed(false)
                    setEditing(false)
                    setConfirmingDelete(false)
                    askWhich(body, JSON.stringify(macs) === leftSaved ? 'unsaved' : 'changed')
                    return
                }
                const verdict = judgeMemoPull(
                    {
                        generationAtStart,
                        generation: generationRef.current,
                        saving: inFlightRef.current,
                        conflictShown: conflictRef.current,
                        knownRevision: revisionRef.current,
                        saved: savedRef.current,
                        shown,
                        lastWrite: lastWriteRef.current,
                        composing: composingRef.current,
                        focused
                    },
                    body
                )
                if (verdict === 'adopt-revision') {
                    const held = JSON.stringify(memoPagesShown(body.pages))
                    // a save whose answer was lost: it landed, so it is this phone's last write
                    if (held !== savedRef.current && savedRef.current !== null) {
                        lastWriteRef.current = { base: JSON.parse(savedRef.current) as string[], mine: JSON.parse(held) as string[] }
                    }
                    revisionRef.current = body.revision
                    savedRef.current = held
                    if (held === JSON.stringify(pagesRef.current)) {
                        settleOwn()
                        setSaveState((state) => (state === 'failed' ? 'saved' : state))
                    }
                } else if (verdict === 'apply') {
                    showPad(body)
                    setFailed(false)
                    setConfirmingDelete(false)
                    setSaveState('idle')
                } else if (verdict === 'conflict') {
                    if (timerRef.current !== null) {
                        window.clearTimeout(timerRef.current)
                        timerRef.current = null
                    }
                    askWhich(body, shown !== null && shown !== savedRef.current ? 'changed' : 'overwritten')
                }
            })
            .catch(() => {
                // the first read failing says so; a later one keeps what is on screen and tries again
                if (seq === pullSeqRef.current && pagesRef.current === null) setFailed(true)
            })
            .finally(() => {
                if (seq === pullSeqRef.current) pullingSinceRef.current = null
            })
    }, [sessionId, canWrite, showPad, askWhich, settleOwn])

    useEffect(() => pull(), [pull])

    // The Mac's pad, again and again while this one is open and the page in front; at once when it comes back.
    // Closed (unmounted) or in the background, nothing is asked.
    useEffect(() => {
        const again = (): void => {
            if (document.visibilityState === 'visible') pull()
        }
        const timer = window.setInterval(again, PULL_MS)
        document.addEventListener('visibilitychange', again)
        return () => {
            window.clearInterval(timer)
            document.removeEventListener('visibilitychange', again)
        }
    }, [pull])

    const save = useCallback(async (): Promise<void> => {
        if (timerRef.current !== null) {
            window.clearTimeout(timerRef.current)
            timerRef.current = null
        }
        const snapshot = pagesRef.current
        if (!canWrite || !snapshot || conflictRef.current) return
        const sent = JSON.stringify(snapshot)
        if (sent === savedRef.current && !inFlightRef.current) {
            settleOwn()
            closeAfterSave()
            return
        }
        // one at a time: the next one names the revision this one comes back with
        if (inFlightRef.current) {
            againRef.current = true
            return
        }
        inFlightRef.current = true
        const unsavedAtStart = unsavedIn(sessionId)
        const base = savedRef.current === null ? null : (JSON.parse(savedRef.current) as string[])
        setSaveState('saving')
        setSaveError(null)
        let reply: PhoneMemoWriteResult
        const body = { pages: snapshot, revision: revisionRef.current }
        const keepalive = memoSaveFitsKeepalive(JSON.stringify(body))
        try {
            reply = await postJson<PhoneMemoWriteResult>(`${PHONE_API.memo}/${encodeURIComponent(sessionId)}`, body, { keepalive })
        } catch (failure) {
            const isSessionGone = failure instanceof PhoneApiError && failure.status === 404
            if (isSessionGone) settleOwn()
            inFlightRef.current = false
            againRef.current = false
            closeAfterSaveRef.current = false
            setSaveState('failed')
            setSaveError(
                isSessionGone
                    ? 'This session is gone on the Mac.'
                    : failure instanceof PhoneApiError && failure.status === 413
                      ? failure.message
                      : 'The Mac did not answer.'
            )
            return
        }
        inFlightRef.current = false
        generationRef.current++
        // a write that reached the Mac but whose answer was lost comes back as «changed» — to this very text
        const landed = reply.status === 'saved' || (reply.status === 'memo_changed' && JSON.stringify(reply.pages) === sent) ? reply.revision : null
        if (landed !== null) {
            revisionRef.current = landed
            savedRef.current = sent
            lastWriteRef.current = base === null ? null : { base, mine: snapshot }
            settleWords(sessionId, unsavedAtStart, (words) => samePages(words.pages, snapshot))
            if (againRef.current || JSON.stringify(pagesRef.current) !== sent) {
                againRef.current = false
                void save()
                return
            }
            settleOwn()
            setSaveState('saved')
            closeAfterSave()
            return
        }
        againRef.current = false
        closeAfterSaveRef.current = false
        if (reply.status === 'memo_changed') {
            askWhich(reply, 'changed')
            return
        }
        setSaveState('failed')
        setSaveError('message' in reply ? reply.message : 'The Mac did not answer.')
    }, [canWrite, sessionId, settleOwn, askWhich])

    // Typing pauses → saved. Closing, turning a page, leaving the page or the phone locking send it at once.
    const scheduleSave = useCallback(() => {
        if (timerRef.current !== null) window.clearTimeout(timerRef.current)
        timerRef.current = window.setTimeout(() => void save(), SAVE_DEBOUNCE_MS)
    }, [save])

    useEffect(() => {
        const flush = (): void => {
            if (document.visibilityState === 'hidden') void save()
        }
        document.addEventListener('visibilitychange', flush)
        return () => {
            document.removeEventListener('visibilitychange', flush)
            // the panel goes (the page moved to another session): what was typed still goes to the Mac
            void save()
            if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current)
        }
    }, [save])

    const change = (next: string[], nextHidden = hidden): void => {
        pagesRef.current = next
        holdWords(next, nextHidden)
        setPages(next)
        setHidden(nextHidden)
        if (conflictRef.current) return
        // «Saved» was about the text before this change
        setSaveState((state) => (state === 'saving' ? state : 'idle'))
        scheduleSave()
    }

    const count = pages?.length ?? 0
    const at = Math.min(index, Math.max(count - 1, 0))
    const page = pages?.[at] ?? ''
    const pageHidden = hidden[at] === true
    const writable = canWrite && pages !== null && !pageHidden && conflict === null

    const cancelDeleteConfirm = (): void => {
        setConfirmingDelete(false)
        if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current)
    }

    // the Mac's ‹ › go round; so do these
    const turn = (step: number): void => {
        cancelDeleteConfirm()
        setEditing(false)
        void save()
        setIndex((current) => turnMemoPage(current, step, count))
    }

    const addPage = (): void => {
        if (!pages) return
        cancelDeleteConfirm()
        const next = [...pages, '']
        change(next, [...hidden, false])
        setIndex(next.length - 1)
        setEditing(true)
        window.setTimeout(() => textareaRef.current?.focus(), 0)
    }

    // An empty page goes at once; a page with text asks for a second tap, since there is no undo — as on the Mac.
    const deletePage = (): void => {
        if (!pages || pageHidden) return
        if (page.length > 0 && !confirmingDelete) {
            setConfirmingDelete(true)
            if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current)
            confirmTimerRef.current = window.setTimeout(() => setConfirmingDelete(false), DELETE_CONFIRM_MS)
            return
        }
        cancelDeleteConfirm()
        const next = deleteMemoPage(pages, at)
        setEditing(false)
        change(next.pages, hidden.length <= 1 ? [false] : hidden.filter((_, i) => i !== at))
        setIndex(next.index)
    }

    // Text not yet on the Mac is sent first, and the pad closes when it is there: closing must not lose it
    // silently. When that save fails or the Mac changed the pad, the pad stays open with the reason; once the
    // person sees «Not saved» or «Changed on the Mac», × closes (offline, the pad must still close).
    const close = (): void => {
        const unsaved = canWrite && pagesRef.current !== null && JSON.stringify(pagesRef.current) !== savedRef.current
        if (conflictRef.current || saveState === 'failed' || (!unsaved && !inFlightRef.current)) {
            onClose()
            return
        }
        closeAfterSaveRef.current = true
        setEditing(false)
        void save()
    }

    // «Changed on the Mac»: take the Mac's pad, or send this phone's again over it
    const loadMacs = (): void => {
        if (!conflict) return
        generationRef.current++
        conflictRef.current = false
        settleWords(sessionId, unsavedIn(sessionId), (words) => samePages(words.pages, pagesRef.current ?? []))
        setConflict(null)
        setEditing(false)
        showPad({ pages: conflict.pages, hidden: conflict.hidden, revision: conflict.revision })
        setSaveState('saved')
    }
    const keepMine = (): void => {
        if (!conflict) return
        generationRef.current++
        conflictRef.current = false
        if (pagesRef.current) holdWords(pagesRef.current, hidden)
        revisionRef.current = conflict.revision
        // the base of this save is the Mac's pad, so a Mac save over it that does not keep it is told again
        savedRef.current = JSON.stringify(memoPagesShown(conflict.pages))
        lastWriteRef.current = null
        setConflict(null)
        void save()
    }

    const typing = writable && (editing || page === '')
    // the textarea can go without a blur or compositionend (a page turned mid-syllable): no composition is left behind
    useEffect(() => {
        if (!typing) composingRef.current = false
    }, [typing])

    return (
        <section className="phone-memo" data-testid="phone-memo-panel" data-writable={canWrite ? 'true' : 'false'} aria-label={`Memo — ${name}`}>
            <header className="phone-memo-head">
                <StickyNote size={15} aria-hidden="true" />
                <span className="phone-memo-title">
                    Memo
                    <span className="phone-memo-session" data-testid="phone-memo-session">
                        {' '}· {name}
                    </span>
                </span>
                {count > 1 && (
                    <>
                        <button type="button" className="phone-icon-button" aria-label="Previous page" data-testid="phone-memo-prev" onClick={() => turn(-1)}>
                            <ChevronLeft size={17} />
                        </button>
                        <span className="phone-memo-page" data-testid="phone-memo-page">
                            {at + 1} / {count}
                        </span>
                        <button type="button" className="phone-icon-button" aria-label="Next page" data-testid="phone-memo-next" onClick={() => turn(1)}>
                            <ChevronRight size={17} />
                        </button>
                    </>
                )}
                <button type="button" className="phone-icon-button" aria-label="Close memo" data-testid="phone-memo-close" onClick={close}>
                    <X size={17} />
                </button>
            </header>
            {canWrite && pages !== null && (
                <MemoTools
                    count={count}
                    pageHidden={pageHidden}
                    conflict={conflict?.reason ?? null}
                    confirmingDelete={confirmingDelete}
                    saveState={saveState}
                    saveError={saveError}
                    onAdd={addPage}
                    onDelete={deletePage}
                    onRetry={() => void save()}
                    onLoadMacs={loadMacs}
                    onKeepMine={keepMine}
                />
            )}
            {typing ? (
                <textarea
                    ref={textareaRef}
                    className="phone-memo-input"
                    data-testid="phone-memo-input"
                    aria-label={`Memo page ${at + 1}`}
                    value={page}
                    placeholder="Quick notes..."
                    spellCheck={false}
                    onChange={(event) => change((pagesRef.current ?? pages ?? ['']).map((text, i) => (i === at ? event.target.value : text)))}
                    onCompositionStart={() => {
                        composingRef.current = true
                    }}
                    onCompositionEnd={() => {
                        composingRef.current = false
                    }}
                    onBlur={() => {
                        composingRef.current = false
                        setEditing(false)
                        void save()
                    }}
                />
            ) : (
                <div
                    className={`phone-memo-body${writable ? ' is-writable' : ''}`}
                    data-testid="phone-memo-text"
                    onClick={(event) => {
                        // a link opens; anywhere else starts typing (the Mac's reading view does the same)
                        if (!writable || (event.target as HTMLElement).closest('a')) return
                        setEditing(true)
                        window.setTimeout(() => {
                            const box = textareaRef.current
                            if (!box) return
                            box.focus()
                            box.selectionStart = box.selectionEnd = box.value.length
                        }, 0)
                    }}
                >
                    <MemoReading failed={failed} page={pages === null ? null : page} />
                </div>
            )}
        </section>
    )
}

/** The page as text: links short and tappable, as the Mac's reading view shows them. */
function MemoReading({ failed, page }: { failed: boolean; page: string | null }) {
    if (failed) return <p className="phone-memo-empty">Couldn't read the memo from the Mac.</p>
    if (page === null) return <p className="phone-memo-empty">Reading…</p>
    if (page.trim() === '') return <p className="phone-memo-empty">This page is empty.</p>
    return (
        <>
            {splitMemoLinks(page).map((segment, i) =>
                segment.type === 'link' ? (
                    <a key={i} href={segment.url} target="_blank" rel="noopener noreferrer" title={segment.url} data-testid="phone-memo-link">
                        {shortenUrl(segment.url)}
                    </a>
                ) : (
                    <span key={i}>{segment.text}</span>
                )
            )}
        </>
    )
}

/** The pad's tools under its head (drive devices): new page, delete, what the save did — and the band a 409 brings. */
function MemoTools({
    count,
    pageHidden,
    conflict,
    confirmingDelete,
    saveState,
    saveError,
    onAdd,
    onDelete,
    onRetry,
    onLoadMacs,
    onKeepMine
}: {
    count: number
    pageHidden: boolean
    /** the band's reason, or null for no band */
    conflict: MemoConflict['reason'] | null
    confirmingDelete: boolean
    saveState: SaveState
    saveError: string | null
    onAdd: () => void
    onDelete: () => void
    onRetry: () => void
    onLoadMacs: () => void
    onKeepMine: () => void
}) {
    const failed = saveState === 'failed' && conflict === null
    const status = confirmingDelete
        ? 'Tap again to delete'
        : saveState === 'saving'
          ? 'Saving…'
          : saveState === 'saved'
            ? 'Saved'
            : failed
              ? `Not saved${saveError ? ` — ${saveError}` : ''}`
              : ''
    return (
        <>
            <div className="phone-memo-tools">
                <button type="button" className="phone-icon-button" aria-label="New page" data-testid="phone-memo-new-page" onClick={onAdd} disabled={conflict !== null}>
                    <FilePlus size={17} />
                </button>
                {count > 1 && (
                    <button
                        type="button"
                        className={`phone-icon-button${confirmingDelete ? ' is-danger' : ''}`}
                        aria-label={confirmingDelete ? 'Tap again to delete this page' : 'Delete this page'}
                        data-testid="phone-memo-delete-page"
                        data-state={confirmingDelete ? 'confirm' : 'idle'}
                        onClick={onDelete}
                        disabled={pageHidden || conflict !== null}
                    >
                        <Trash2 size={17} />
                    </button>
                )}
                <span className="phone-memo-status" data-testid="phone-memo-status" data-state={saveState} role="status">
                    {status}
                </span>
                {failed && (
                    <button type="button" className="phone-memo-retry" data-testid="phone-memo-retry" onClick={onRetry}>
                        Retry
                    </button>
                )}
            </div>
            {conflict !== null && (
                <div className="phone-memo-conflict" data-testid="phone-memo-conflict" data-reason={conflict} role="alert">
                    <span>{CONFLICT_WORDS[conflict]}</span>
                    <div className="phone-memo-conflict-actions">
                        <button type="button" data-testid="phone-memo-load-mac" onClick={onLoadMacs}>
                            Load Mac's
                        </button>
                        <button type="button" data-testid="phone-memo-keep-mine" onClick={onKeepMine}>
                            Keep mine
                        </button>
                    </div>
                </div>
            )}
            {pageHidden && (
                <p className="phone-memo-hidden" data-testid="phone-memo-hidden">
                    <Lock size={13} aria-hidden="true" /> This page hides a secret — edit it on the Mac.
                </p>
            )}
        </>
    )
}
