import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Copy, Folder, FolderMinus, MoreHorizontal, Pencil, Pin, Power, StickyNote } from 'lucide-react'
import { PHONE_API, type PhoneMoveFolderResponse, type PhonePinResponse, type PhoneSession } from '../../../shared/phone'
import { postJson } from './api'
import { copyWords } from './DocSendSheet'
import { PreviewMark } from '../components/PreviewMark'

/** How long «Copied» shows before the menu closes by itself. */
const COPIED_MS = 900
/** the menu's top under the row's top (phone.css `.phone-row-menu-list` top) */
const MENU_OFFSET_PX = 40
/** a menu over the row overlaps its top edge by this much (phone.css `[data-placement='up']`) */
const MENU_OVERLAP_PX = 4
/** room kept between the menu and the list's edge */
const MENU_MARGIN_PX = 8
/** never taller than the CSS cap */
const MENU_MAX_PX = 480

/**
 * The ⋯ at the end of a session row and its small menu (f683eafe): what a held press used to hide,
 * in plain sight — Rename, Memo (always since the phone writes it, decision 0009 amendment 2026-12-02), and End session (f683eafe r2, the person
 * on 11-23: 「나는 넣었으면 좋겠고」 — decision 0009). Only for a device that may type; the held press
 * still renames. End asks first (PhoneEndSheet); the phone still never makes a session.
 * Copy Session ID is the Mac row's own (CopyNotice) — the full id, for a chat or an agent; it leaves the phone
 * for its clipboard only.
 * Pin to Top / Unpin and Move to Folder (decision 0009 amendment 2026-12-03, the person: 「나머지는 맥북이랑 동기화 된다고
 * 보면 되고」): what the Mac sidebar's own menu and drag do, into the folders the Mac already has — the phone never makes,
 * renames or deletes one. No hover on a phone: Move opens its folders in place, inside this menu.
 */
export function SessionRowMenu({
    session,
    open,
    onToggle,
    onClose,
    onRename,
    onMemo,
    onEnd,
    folders = [],
    onChanged
}: {
    session: PhoneSession
    open: boolean
    onToggle: () => void
    onClose: () => void
    onRename: () => void
    onMemo: () => void
    onEnd: () => void
    /** every session folder the Mac has (the list's `allSessionFolders`); none: no Move to Folder */
    folders?: Array<{ id: string; name: string }>
    /** the Mac kept a pin or a folder: read the list again — main orders it, the phone never sorts */
    onChanged?: () => void
}) {
    const box = useRef<HTMLDivElement>(null)
    const [copied, setCopied] = useState<'yes' | 'no' | null>(null)
    const [foldersOpen, setFoldersOpen] = useState(false)
    // one pin or move at a time: a second tap while the first is on its way does nothing
    const [busy, setBusy] = useState(false)
    const [failed, setFailed] = useState<string | null>(null)
    const lastFolder = useRef<HTMLButtonElement>(null)
    const list = useRef<HTMLDivElement>(null)
    // a copy that ends after this menu closed (another row's opened meanwhile) must not close that one
    const openRef = useRef(open)
    openRef.current = open
    useEffect(() => {
        if (!open) {
            setCopied(null)
            setFoldersOpen(false)
            setFailed(null)
        }
    }, [open])
    // Where the menu hangs: under the row (its ⋯), or over it when the row is low and the menu would run past the
    // list's bottom — a tap there lands outside and closes it. Measured once as it opens, before paint; the menu never
    // scrolls the list (that moved the head's View ▾ away from under a finger, T248). Taller than its side: it scrolls itself.
    const [place, setPlace] = useState<{ up: boolean; max: number } | null>(null)
    // Measured as it opens and again when Move opens its folders (the menu grows): a menu that fit below may need
    // to go over the row now. The side with more room wins once the menu no longer fits where it is.
    useLayoutEffect(() => {
        if (!open) {
            setPlace(null)
            return
        }
        const wrap = box.current?.parentElement
        const menu = list.current
        if (!wrap || !menu) return
        const bound = box.current?.closest('.phone-list')?.getBoundingClientRect()
        const top = Math.max(bound?.top ?? 0, 0)
        const bottom = Math.min(bound?.bottom ?? window.innerHeight, window.innerHeight)
        const row = wrap.getBoundingClientRect()
        const below = bottom - (row.top + MENU_OFFSET_PX) - MENU_MARGIN_PX
        const above = row.top + MENU_OVERLAP_PX - top - MENU_MARGIN_PX
        const up = menu.scrollHeight > below && above > below
        // never past the list's edge: the room it has (scrolling inside itself), however little that is
        setPlace({ up, max: Math.min(MENU_MAX_PX, Math.max(0, up ? above : below)) })
    }, [open, foldersOpen])
    // Move's folders open inside the menu: keep the last one in the menu's own view
    useEffect(() => {
        const menu = list.current
        const last = lastFolder.current
        if (!foldersOpen || !menu || !last) return
        const end = last.offsetTop + last.offsetHeight
        if (end > menu.scrollTop + menu.clientHeight) menu.scrollTop = end - menu.clientHeight
    }, [foldersOpen, place])
    const change = (path: string, body: unknown, what: string): void => {
        if (busy) return
        setBusy(true)
        setFailed(null)
        postJson<PhonePinResponse | PhoneMoveFolderResponse>(`${path}/${encodeURIComponent(session.id)}`, body)
            .then(() => {
                onChanged?.()
                if (openRef.current) onClose()
            })
            .catch(() => {
                if (openRef.current) setFailed(`Could not ${what} — try again.`)
                // a folder or the session gone on the Mac meanwhile (404): read the list, so the menu stops offering it
                onChanged?.()
            })
            .finally(() => setBusy(false))
    }
    const inFolder = session.sessionFolderId ?? null
    useEffect(() => {
        if (copied === null || !open) return
        const timer = window.setTimeout(onClose, COPIED_MS)
        return () => window.clearTimeout(timer)
    }, [copied, open, onClose])
    useEffect(() => {
        if (!open) return
        // a tap anywhere else, or Escape, closes it — as the Mac's context menus do (540ceb60)
        const away = (event: Event): void => {
            if (box.current && !box.current.contains(event.target as Node)) onClose()
        }
        const key = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') onClose()
        }
        document.addEventListener('pointerdown', away, true)
        document.addEventListener('keydown', key)
        return () => {
            document.removeEventListener('pointerdown', away, true)
            document.removeEventListener('keydown', key)
        }
    }, [open, onClose])

    return (
        <div className="phone-row-menu" ref={box}>
            <button
                type="button"
                className="phone-row-more"
                data-acts="open"
                aria-label={`More for ${session.name}`}
                aria-haspopup="menu"
                aria-expanded={open}
                data-testid="phone-row-more"
                data-session-id={session.id}
                onClick={onToggle}
            >
                <MoreHorizontal size={16} />
            </button>
            {open && (
                <div
                    ref={list}
                    className="phone-row-menu-list"
                    data-placement={place?.up ? 'up' : 'down'}
                    style={place ? { maxHeight: place.max } : undefined}
                    role="menu" data-testid="phone-row-menu" data-session-id={session.id}>
                    <button type="button" role="menuitem" data-testid="phone-row-menu-rename" onClick={onRename}>
                        <Pencil size={14} aria-hidden="true" />
                        Rename
                    </button>
                    <button
                        type="button"
                        role="menuitem"
                        data-testid="phone-row-menu-pin"
                        data-pinned={session.pinned ? 'true' : 'false'}
                        aria-disabled={busy || undefined}
                        onClick={() => change(PHONE_API.pin, { pinned: !session.pinned }, session.pinned ? 'unpin' : 'pin')}
                    >
                        <Pin size={14} aria-hidden="true" className={session.pinned ? 'is-pinned' : undefined} />
                        <PreviewMark>{session.pinned ? 'Unpin' : 'Pin to Top'}</PreviewMark>
                    </button>
                    {folders.length > 0 && (
                        <button
                            type="button"
                            role="menuitem"
                            data-testid="phone-row-menu-move"
                            aria-haspopup="true"
                            aria-expanded={foldersOpen}
                            onClick={() => setFoldersOpen((shown) => !shown)}
                        >
                            <Folder size={14} aria-hidden="true" />
                            <span className="phone-row-menu-grow"><PreviewMark>Move to Folder</PreviewMark></span>
                            {foldersOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                        </button>
                    )}
                    {foldersOpen && (
                        <div className="phone-row-menu-folders" role="group" aria-label="Move to Folder" data-testid="phone-row-menu-folders">
                            {/* out of its folder: only for a session in one, as the Mac's «Remove from Folder» */}
                            {inFolder && (
                                <button
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={false}
                                    data-testid="phone-row-menu-folder"
                                    data-folder-id=""
                                    aria-disabled={busy || undefined}
                                    onClick={() => change(PHONE_API.folder, { folderId: null }, 'move it')}
                                >
                                    <FolderMinus size={14} aria-hidden="true" />
                                    <span className="phone-row-menu-grow">No folder</span>
                                </button>
                            )}
                            {folders.map((folder, index) => {
                                const here = folder.id === inFolder
                                return (
                                    <button
                                        key={folder.id}
                                        ref={index === folders.length - 1 ? lastFolder : undefined}
                                        type="button"
                                        role="menuitemradio"
                                        aria-checked={here}
                                        data-testid="phone-row-menu-folder"
                                        data-folder-id={folder.id}
                                        // where it is now: shown, ticked, nothing to do
                                        disabled={here}
                                        aria-disabled={busy || undefined}
                                        onClick={() => change(PHONE_API.folder, { folderId: folder.id }, 'move it')}
                                    >
                                        <Folder size={14} aria-hidden="true" />
                                        <span className="phone-row-menu-grow">{folder.name}</span>
                                        {here && <Check size={14} aria-label="Here now" />}
                                    </button>
                                )
                            })}
                        </div>
                    )}
                    {failed && (
                        <div className="phone-row-menu-error" role="alert" data-testid="phone-row-menu-error">
                            {failed}
                        </div>
                    )}
                    <button
                        type="button"
                        role="menuitem"
                        data-testid="phone-row-menu-copy-id"
                        data-copied={copied ?? undefined}
                        onClick={() => {
                            void copyWords(session.id).then((done) => {
                                if (openRef.current) setCopied(done ? 'yes' : 'no')
                            })
                        }}
                    >
                        <Copy size={14} aria-hidden="true" />
                        {copied === 'yes' ? 'Copied' : copied === 'no' ? 'Could not copy' : 'Copy Session ID'}
                    </button>
                    {/* always: the menu is a drive device's, and an empty session's first memo starts here */}
                    <button type="button" role="menuitem" data-testid="phone-row-menu-memo" onClick={onMemo}>
                        <StickyNote size={14} aria-hidden="true" />
                        <PreviewMark>Memo</PreviewMark>
                    </button>
                    {/* last and red: the one item that changes more than a label */}
                    <button type="button" role="menuitem" className="is-danger" data-testid="phone-row-menu-end" onClick={onEnd}>
                        <Power size={14} aria-hidden="true" />
                        End session
                    </button>
                </div>
            )}
        </div>
    )
}
