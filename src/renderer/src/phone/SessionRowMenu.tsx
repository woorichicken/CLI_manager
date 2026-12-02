import { useEffect, useRef, useState } from 'react'
import { Copy, MoreHorizontal, Pencil, Power, StickyNote } from 'lucide-react'
import type { PhoneSession } from '../../../shared/phone'
import { copyWords } from './DocSendSheet'

/** How long «Copied» shows before the menu closes by itself. */
const COPIED_MS = 900

/**
 * The ⋯ at the end of a session row and its small menu (f683eafe): what a held press used to hide,
 * in plain sight — Rename, Memo (always since the phone writes it, decision 0009 amendment 2026-12-02), and End session (f683eafe r2, the person
 * on 11-23: 「나는 넣었으면 좋겠고」 — decision 0009). Only for a device that may type; the held press
 * still renames. End asks first (PhoneEndSheet); the phone still never makes a session.
 * Copy Session ID is the Mac row's own (CopyNotice) — the full id, for a chat or an agent; it leaves the phone
 * for its clipboard only.
 */
export function SessionRowMenu({
    session,
    open,
    onToggle,
    onClose,
    onRename,
    onMemo,
    onEnd
}: {
    session: PhoneSession
    open: boolean
    onToggle: () => void
    onClose: () => void
    onRename: () => void
    onMemo: () => void
    onEnd: () => void
}) {
    const box = useRef<HTMLDivElement>(null)
    const [copied, setCopied] = useState<'yes' | 'no' | null>(null)
    // a copy that ends after this menu closed (another row's opened meanwhile) must not close that one
    const openRef = useRef(open)
    openRef.current = open
    useEffect(() => {
        if (!open) setCopied(null)
    }, [open])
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
                <div className="phone-row-menu-list" role="menu" data-testid="phone-row-menu" data-session-id={session.id}>
                    <button type="button" role="menuitem" data-testid="phone-row-menu-rename" onClick={onRename}>
                        <Pencil size={14} aria-hidden="true" />
                        Rename
                    </button>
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
                        Memo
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
