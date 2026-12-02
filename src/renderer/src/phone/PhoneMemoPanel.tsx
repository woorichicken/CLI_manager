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

type SaveState = 'idle' | 'saving' | 'saved' | 'failed'

interface MemoConflict {
    pages: string[]
    hidden: boolean[]
    revision: string
}

/**
 * The session's memo pad on the phone (84188aa0): the Mac's pages, one at a time, links as short taps.
 * Read again each time it opens — the pad changes on the Mac.
 *
 * A device that may type writes it too (decision 0009 amendment 2026-12-02): tap the page to type, and it
 * saves itself a moment later, and when the page turns or the pad closes. New page and Delete work as on the
 * Mac. Each write names the version it was made on; when the Mac changed the pad meanwhile nothing is
 * overwritten and the phone asks which to keep. A page that hides a secret is read-only here: what the phone
 * holds is the mask, not the Mac's text.
 */
export function PhoneMemoPanel({
    sessionId,
    name,
    canWrite,
    onClose
}: {
    sessionId: string
    /** the session's name, in the head: the list's ⋯ opens it over the drawer, where nothing else says whose it is */
    name: string
    canWrite: boolean
    onClose: () => void
}) {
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

    const showPad = useCallback((body: PhoneMemoResponse) => {
        const next = body.pages.length > 0 ? body.pages : ['']
        pagesRef.current = next
        revisionRef.current = body.revision
        savedRef.current = JSON.stringify(next)
        setPages(next)
        setHidden(next.map((_, i) => body.hidden?.[i] === true))
        setIndex((current) => Math.min(current, next.length - 1))
    }, [])

    useEffect(() => {
        let alive = true
        setPages(null)
        setFailed(false)
        setIndex(0)
        setEditing(false)
        setSaveState('idle')
        setConflict(null)
        conflictRef.current = false
        getJson<PhoneMemoResponse>(`${PHONE_API.memo}/${encodeURIComponent(sessionId)}`)
            .then((body) => {
                if (alive) showPad(body)
            })
            .catch(() => {
                if (alive) setFailed(true)
            })
        return () => {
            alive = false
        }
    }, [sessionId, showPad])

    const save = useCallback(async (): Promise<void> => {
        if (timerRef.current !== null) {
            window.clearTimeout(timerRef.current)
            timerRef.current = null
        }
        const snapshot = pagesRef.current
        if (!canWrite || !snapshot || conflictRef.current) return
        const sent = JSON.stringify(snapshot)
        if (sent === savedRef.current && !inFlightRef.current) {
            if (closeAfterSaveRef.current) onCloseRef.current()
            return
        }
        // one at a time: the next one names the revision this one comes back with
        if (inFlightRef.current) {
            againRef.current = true
            return
        }
        inFlightRef.current = true
        setSaveState('saving')
        setSaveError(null)
        let reply: PhoneMemoWriteResult
        const body = { pages: snapshot, revision: revisionRef.current }
        const keepalive = JSON.stringify(body).length < KEEPALIVE_MAX_BYTES
        try {
            reply = await postJson<PhoneMemoWriteResult>(`${PHONE_API.memo}/${encodeURIComponent(sessionId)}`, body, { keepalive })
        } catch (failure) {
            inFlightRef.current = false
            againRef.current = false
            closeAfterSaveRef.current = false
            setSaveState('failed')
            setSaveError(
                failure instanceof PhoneApiError && failure.status === 404
                    ? 'This session is gone on the Mac.'
                    : failure instanceof PhoneApiError && failure.status === 413
                      ? failure.message
                      : 'The Mac did not answer.'
            )
            return
        }
        inFlightRef.current = false
        // a write that reached the Mac but whose answer was lost comes back as «changed» — to this very text
        const landed = reply.status === 'saved' || (reply.status === 'memo_changed' && JSON.stringify(reply.pages) === sent) ? reply.revision : null
        if (landed !== null) {
            revisionRef.current = landed
            savedRef.current = sent
            if (againRef.current || JSON.stringify(pagesRef.current) !== sent) {
                againRef.current = false
                void save()
                return
            }
            setSaveState('saved')
            if (closeAfterSaveRef.current) onCloseRef.current()
            return
        }
        againRef.current = false
        closeAfterSaveRef.current = false
        if (reply.status === 'memo_changed') {
            conflictRef.current = true
            setConflict({ pages: reply.pages, hidden: reply.hidden, revision: reply.revision })
            setSaveState('failed')
            setSaveError(null)
            return
        }
        setSaveState('failed')
        setSaveError('message' in reply ? reply.message : 'The Mac did not answer.')
    }, [canWrite, sessionId])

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

    const change = (next: string[]): void => {
        pagesRef.current = next
        setPages(next)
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
        setHidden((list) => [...list, false])
        change(next)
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
        setHidden((list) => (list.length <= 1 ? [false] : list.filter((_, i) => i !== at)))
        setEditing(false)
        change(next.pages)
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
        conflictRef.current = false
        setConflict(null)
        setEditing(false)
        showPad({ pages: conflict.pages, hidden: conflict.hidden, revision: conflict.revision })
        setSaveState('saved')
    }
    const keepMine = (): void => {
        if (!conflict) return
        conflictRef.current = false
        revisionRef.current = conflict.revision
        savedRef.current = null
        setConflict(null)
        void save()
    }

    const typing = writable && (editing || page === '')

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
                    conflict={conflict !== null}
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
                    onBlur={() => {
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
    conflict: boolean
    confirmingDelete: boolean
    saveState: SaveState
    saveError: string | null
    onAdd: () => void
    onDelete: () => void
    onRetry: () => void
    onLoadMacs: () => void
    onKeepMine: () => void
}) {
    const failed = saveState === 'failed' && !conflict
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
                <button type="button" className="phone-icon-button" aria-label="New page" data-testid="phone-memo-new-page" onClick={onAdd} disabled={conflict}>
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
                        disabled={pageHidden || conflict}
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
            {conflict && (
                <div className="phone-memo-conflict" data-testid="phone-memo-conflict" role="alert">
                    <span>Changed on the Mac while you were writing.</span>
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
