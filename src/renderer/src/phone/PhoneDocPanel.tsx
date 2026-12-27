import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Download } from 'lucide-react'
import type { PhoneDocMessage, PhoneDocTarget } from '../../../shared/phone'
import { PhoneFileStatus, usePhoneFile } from './PhoneFileStatus'
import { composeComment, docStoreKey, keepDocStore, phoneDocStorage } from './docMessages'
import { DocLinkSheet, DocSendSheet } from './DocSendSheet'
import { PhoneDocFrame } from './PhoneDocFrame'
import type { PhoneDockDocTarget, PhoneFileTarget } from './PhoneFilePanel'
import './phone-file.css'
import './phone-doc.css'

/**
 * An HTML report over the chat, as a page rather than its source (decision 0011). The chat stays mounted underneath, as
 * with any file. The Mac judges the path and hands back a token for the document's folder; the page's comments come here
 * as messages, and reach a session only through DocSendSheet.
 */

type Sheet = { kind: 'comment'; text: string } | { kind: 'link'; url: string }

const NOTICE_MS = 8000

export function PhoneDocPanel({ target, onClose, onOpenFile, onOpenChat }: { target: PhoneFileTarget | PhoneDockDocTarget; onClose: () => void; onOpenFile: (sessionId: string, path: string) => void; onOpenChat: (sessionId: string) => void }) {
    const { loaded, retry } = usePhoneFile(target, 'doc')
    const remoteHost = 'remoteHost' in target ? target.remoteHost : undefined
    const [title, setTitle] = useState<string | null>(null)
    const [sheet, setSheet] = useState<Sheet | null>(null)
    const [missing, setMissing] = useState(0)
    const [notKept, setNotKept] = useState(false)
    const [noChat, setNoChat] = useState(false)
    const [notice, setNotice] = useState<{ text: string; target: PhoneDocTarget } | null>(null)
    /** the page now in the frame: a link inside the folder may have replaced the one opened */
    const rel = useRef<string | null>(null)
    const [onOpenedPage, setOnOpenedPage] = useState(true)
    const sheetOpen = useRef(false)
    sheetOpen.current = sheet !== null

    const { sessionId } = target
    useEffect(() => {
        if (!notice) return
        const timer = window.setTimeout(() => setNotice(null), NOTICE_MS)
        return () => window.clearTimeout(timer)
    }, [notice])

    const opened = loaded.state === 'ok' ? loaded.data : null
    const onMessage = useCallback(
        (message: PhoneDocMessage): void => {
            if (!opened) return
            const current = rel.current ?? opened.rel
            switch (message.type) {
                case 'doc-ready': {
                    const path = message.path.normalize('NFC')
                    if (remoteHost && path !== opened.rel) return
                    // a page says it twice (its head, its DOMContentLoaded): what it counted so far still stands
                    if (path !== current) setMissing(0)
                    rel.current = path
                    setOnOpenedPage(path === opened.rel)
                    if (message.title) setTitle(message.title)
                    return
                }
                case 'doc-store':
                    setNotKept(!keepDocStore(docStoreKey(opened.storeKey, current), message.value, phoneDocStorage()))
                    return
                case 'doc-missing':
                    if (!remoteHost) setMissing(message.count)
                    return
                case 'doc-comment':
                    // first come: words swapped while the person reads them are not taken
                    setSheet((open) => open ?? { kind: 'comment', text: composeComment(opened, current, message.text, window.location.origin) })
                    return
                case 'doc-link':
                    setSheet((open) => open ?? { kind: 'link', url: message.url })
                    return
                case 'doc-open':
                    if (remoteHost || sheetOpen.current) return
                    // a file is granted by a chat naming it, and a Dock row with no session has no chat to ask
                    if (sessionId) onOpenFile(sessionId, message.path)
                    else setNoChat(true)
                    return
            }
        },
        [opened, onOpenFile, sessionId, remoteHost]
    )
    const closeSheet = useCallback(() => setSheet(null), [])

    const remoteImages = Boolean(remoteHost && opened)
    const name = title ?? opened?.title ?? ('dock' in target ? target.title : (target.path.split('/').pop() ?? target.path))
    return (
        <div
            className="phone-file-panel phone-doc-panel"
            data-testid="phone-doc-panel"
            // PhoneApp's drawer swipe starts from any touch at the left edge of the page: not from here
            onTouchStart={(event) => event.stopPropagation()}
            onTouchMove={(event) => event.stopPropagation()}
        >
            <header className="phone-header phone-file-header">
                <button type="button" className="phone-icon-button" aria-label="Back to the chat" data-testid="phone-doc-close" onClick={onClose}>
                    <ArrowLeft size={18} />
                </button>
                <span className="phone-header-title" data-testid="phone-doc-name">
                    <span className="phone-header-name">{name}</span>
                </span>
                {remoteHost && <span className="phone-host-tag" data-testid="phone-file-host">{remoteHost}</span>}
                {/* the chat named this document; a page reached from it is one the file route would refuse */}
                {opened && onOpenedPage && (
                    <a className="phone-icon-button" href={`${opened.rawUrl}&download=1`} download={opened.rel} aria-label={`Download ${opened.rel}`} data-testid="phone-doc-save">
                        <Download size={18} />
                    </a>
                )}
            </header>
            {(remoteImages || missing > 0 || notKept || noChat) && (
                <p className="phone-doc-note" data-testid="phone-doc-missing" role="status">
                    {remoteImages && 'Images from other files may be missing.'}
                    {missing > 0 && `${missing} ${missing === 1 ? 'image or file' : 'images or files'} did not load: outside this folder or on the web.`}
                    {(remoteImages || missing > 0) && notKept && ' '}
                    {notKept && 'These comments are too long to keep on this phone: send them before closing.'}
                    {(missing > 0 || notKept) && noChat && ' '}
                    {noChat && 'That link opens from a chat, and this report has no session.'}
                </p>
            )}
            <div className="phone-doc-body" data-testid="phone-doc-body">
                {loaded.state !== 'ok' && <PhoneFileStatus target={target} mode="doc" loaded={loaded} retry={retry} />}
                {opened && <PhoneDocFrame url={opened.url} rel={opened.rel} storeKey={opened.storeKey} title={name} inert={sheet !== null} onMessage={onMessage} />}
                {opened && sheet?.kind === 'comment' && (
                    <DocSendSheet
                        text={sheet.text}
                        target={opened.target}
                        onCancel={closeSheet}
                        onOpenChat={onOpenChat}
                        onDone={(text, to) => {
                            setSheet(null)
                            setNotice({ text, target: to })
                        }}
                    />
                )}
                {sheet?.kind === 'link' && <DocLinkSheet url={sheet.url} onCancel={closeSheet} />}
                {notice && !sheet && (
                    <div className="phone-doc-notice" role="status" data-testid="phone-doc-notice">
                        <span>{notice.text}</span>
                        <button type="button" className="phone-doc-button" data-testid="phone-doc-notice-chat" onClick={() => onOpenChat(notice.target.id)}>
                            Open chat
                        </button>
                    </div>
                )}
            </div>
        </div>
    )
}
