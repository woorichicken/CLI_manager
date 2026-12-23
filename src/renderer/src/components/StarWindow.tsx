import { useEffect, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import { CHAT_AGENT_NAMES } from '../../../shared/conversation'
import { remoteHostLabel } from '../../../shared/remoteSession'
import type { StarredMessage, StarReopenResult } from '../../../shared/stars'
import { useModalKeyboard } from '../hooks/useModalKeyboard'
import { setSessionViewMode } from '../hooks/useSessionViewMode'
import { goToStar, showStarWindow, useStarWindow, type StarWindow as Shown } from '../utils/starred'
import { starAuthor } from './Sidebar/SidebarStarred'
import { shortActivityTime } from './Sidebar/SidebarThreads'

const COPIED_MS = 1500
const KEPT_HERE = 'The starred text is kept here.'

function wordsFor(shown: Shown): { title: string; body: string } {
    const { star } = shown
    if (shown.kind === 'reopen') {
        return shown.sessionMovedOn
            ? { title: 'This conversation is closed', body: `«${star.sessionName}» is on another conversation now. Open this one again? It continues in a new session, at this message.` }
            : { title: 'This session is closed', body: `Open «${star.sessionName}» again? The conversation continues in a new session, at this message.` }
    }
    const agent = CHAT_AGENT_NAMES[star.agent]
    switch (shown.why) {
        case 'no-record': return { title: 'This conversation can’t be opened again', body: `${agent}’s record of it is no longer on this Mac. ${KEPT_HERE}` }
        case 'no-folder': return { title: 'This conversation can’t be opened again', body: `The folder it ran in${star.cwd ? `, ${star.cwd},` : ''} is no longer on this Mac. ${KEPT_HERE}` }
        case 'remote': return { title: 'This conversation can’t be opened again', body: `It ran on ${remoteHostLabel(star.remoteHost ?? '')}, and its session is not open here. ${KEPT_HERE}` }
        case 'older': return { title: 'This message is too far back to show', body: `Chat reads the latest part of a very long conversation, and this was said before it. ${KEPT_HERE}` }
        case 'missing': return { title: 'This message was not found', body: `It is no longer in the conversation as ${agent} keeps it. ${KEPT_HERE}` }
        case 'unreadable': return { title: 'This conversation can’t be read right now', body: `${agent}’s record of it is on this Mac, but could not be read. ${KEPT_HERE}` }
        case 'hidden': return { title: 'This message is hidden in Chat', body: `It is among the messages Chat leaves out — other sessions’ messages, for example. ${KEPT_HERE}` }
    }
}

/** What pressing a star in the sidebar opens when it cannot simply go there. Drawn once, by App. */
export function StarWindow() {
    const shown = useStarWindow()
    return shown ? <StarDialog key={`${shown.star.id} ${shown.kind}`} shown={shown} /> : null
}

function StarDialog({ shown }: { shown: Shown }) {
    const { star } = shown
    const { title, body } = wordsFor(shown)
    const layer = useRef<HTMLDivElement>(null)
    const dialog = useRef<HTMLDivElement>(null)
    const main = useRef<HTMLButtonElement>(null)
    const [text, setText] = useState(star.preview)
    const [busy, setBusy] = useState(false)
    const [copied, setCopied] = useState(false)
    const [failure, setFailure] = useState<string | null>(null)
    const close = (): void => { if (!busy) showStarWindow(null) }
    useModalKeyboard(layer, dialog, true, { initialFocus: () => main.current, onEscape: close })
    useEffect(() => {
        let alive = true
        void window.api.getStarText(star.id).then((kept) => { if (alive && kept) setText(kept) })
        return () => { alive = false }
    }, [star.id])

    const openAgain = async (): Promise<void> => {
        setBusy(true)
        setFailure(null)
        const result = await window.api.reopenStar(star.id).catch((error: unknown): StarReopenResult => ({ ok: false, message: String(error) }))
        setBusy(false)
        if (!result.ok && result.why) return showStarWindow({ kind: 'kept', star, why: result.why })
        if (!result.ok) return setFailure(result.message)
        goToStar(result.sessionId, star)
        setSessionViewMode(result.sessionId, 'chat')
        showStarWindow(null)
    }
    const removeStar = async (): Promise<void> => {
        const result = await window.api.unstarMessage(star.id)
        if (result.ok) showStarWindow(null)
        else setFailure(result.message)
    }
    const copy = async (): Promise<void> => {
        await navigator.clipboard.writeText(text)
        setCopied(true)
        window.setTimeout(() => setCopied(false), COPIED_MS)
    }

    const plain = 'px-3 py-[5px] rounded-[5px] text-xs text-gray-300 border border-white/[0.12] hover:bg-white/5 disabled:opacity-50'
    const primary = 'px-3 py-[5px] rounded-[5px] text-xs text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60'
    return (
        <div ref={layer} className="fixed inset-0 z-50 flex items-center justify-center px-4">
            <div className="absolute inset-0 bg-black/40" onClick={close} />
            <div
                ref={dialog}
                role="dialog"
                aria-modal="true"
                aria-label={title}
                tabIndex={-1}
                data-testid="star-window"
                data-kind={shown.kind}
                data-why={shown.kind === 'kept' ? shown.why : undefined}
                className="relative w-full max-w-md rounded-lg shadow-2xl border border-white/10 bg-[#1b1d24] p-4 outline-none"
            >
                <div className="text-sm font-semibold text-white">{title}</div>
                <div className="mt-3 border-l-2 border-amber-400 pl-2.5 py-0.5">
                    <div className="max-h-[40vh] overflow-y-auto whitespace-pre-wrap break-words text-[12.5px] leading-normal text-gray-200 select-text" data-testid="star-window-text">{text}</div>
                    {star.note && <div className="mt-1.5 text-[12px] text-amber-200/90 break-words" data-testid="star-window-note">{star.note}</div>}
                    <StarredWhere star={star} />
                </div>
                <p className="mt-2.5 text-[12.5px] leading-[1.55] text-gray-400 break-words">{body}</p>
                {failure && <p role="alert" className="mt-2 text-xs text-red-400" data-testid="star-window-error">{failure}</p>}
                {shown.kind === 'reopen' ? (
                    <div className="flex justify-end gap-2 mt-4">
                        <button type="button" className={plain} onClick={close} disabled={busy}>Cancel</button>
                        <button ref={main} type="button" className={primary} data-testid="star-window-open" onClick={() => void openAgain()} disabled={busy}>{busy ? 'Opening…' : 'Open again'}</button>
                    </div>
                ) : (
                    <div className="flex justify-end gap-2 mt-4">
                        <button type="button" className={`${plain} mr-auto`} data-testid="star-window-remove" onClick={() => void removeStar()}>Remove star</button>
                        <button type="button" className={plain} data-testid="star-window-copy" onClick={() => void copy()}>{copied ? <Check size={12} aria-label="Copied" className="inline" /> : 'Copy text'}</button>
                        <button ref={main} type="button" className={primary} onClick={close}>Close</button>
                    </div>
                )}
            </div>
        </div>
    )
}

function StarredWhere({ star }: { star: StarredMessage }) {
    const ago = star.saidAt ? shortActivityTime(Date.parse(star.saidAt), Date.now()) : null
    return (
        <div className="mt-[3px] text-[11px] text-gray-500">
            {[starAuthor(star), star.sessionName, star.workspaceName].join(' · ')}{ago && ` · ${ago === 'now' ? ago : `${ago} ago`}`}
        </div>
    )
}
