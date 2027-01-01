import { useLayoutEffect, useRef, useState } from 'react'
import { Check, ExternalLink } from 'lucide-react'
import type { TerminalSession } from '../../../../shared/types'
import { isAboutMac, type InboxRow } from '../../../../shared/sharedInbox'
import { ownerMacName } from '../../../../shared/sharedCrons'
import { isAgentSession } from '../../utils/agentSession'
import { isLinkAllowed } from '../../utils/terminalLinks'
import { Button, CopyButton } from '../ui'
import { INBOX_KIND_META, shortLink } from './inboxFormat'
import { InboxReplyBox } from './InboxReply'

interface Props {
    request: InboxRow
    session?: TerminalSession
    linkSchemes?: string[]
    editing: boolean
    onClose: () => void
    attempt?: { message: string; pending: boolean }
    open: () => void
}

export function InboxBanner({ request, session, linkSchemes, editing, onClose, attempt, open }: Props) {
    const { id, sessionId, owner, url } = request
    const { icon: Icon, label, color } = INBOX_KIND_META[request.kind] ?? INBOX_KIND_META.other
    const allowed = !!url && isLinkAllowed(url, linkSchemes ?? [])
    const [expanded, setExpanded] = useState(false)
    const [overflow, setOverflow] = useState(false)
    const text = useRef<HTMLParagraphElement>(null)
    useLayoutEffect(() => {
        const el = text.current
        if (!el || expanded) return
        const measure = () => setOverflow(el.scrollHeight > el.clientHeight)
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(el)
        return () => observer.disconnect()
    }, [expanded, request.text])
    const disabled = !session ? (owner ? `It runs on ${ownerMacName(owner)} — open it first` : 'This session is closed')
        : isAgentSession(session) ? null : 'No agent in this session to read a reply — answer in its terminal'
    return (
        <section aria-label="Request" data-inbox-banner={id} className="max-h-[48%] shrink-0 overflow-y-auto px-1 py-1 text-ds-control">
            <div className="flex flex-wrap items-start gap-2">
                <Icon aria-label={label} size={14} className={color} />
                <div className="min-w-[min(100%,140px)] flex-1">
                    <p ref={text} data-inbox-message className={`break-words select-text ${expanded ? '' : 'line-clamp-3'}`}>{request.text}</p>
                    {overflow && <Button className="mt-1" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                        {expanded ? 'Show less' : 'Show more'}
                    </Button>}
                    {url && <div className="mt-1 flex items-center gap-1">
                        <button data-inbox-link={url} data-allowed={allowed} aria-disabled={!allowed}
                            className={`ds-focus inline-flex min-w-0 items-center gap-1 ${allowed ? 'text-ds-focus hover:underline' : 'cursor-default text-ds-ink-2'}`}
                            title={allowed ? url : `${url}\nThis kind of link isn't allowed. Add its scheme in Settings > Terminal to open it.`}
                            onClick={() => { if (allowed) void window.api.openExternal(url) }}>
                            <ExternalLink aria-hidden size={14} className="shrink-0" />
                            <span className="truncate">{shortLink(url)}</span>
                        </button>
                        <CopyButton keepWidth label="request link" value={url} />
                    </div>}
                    {request.linkHidden && owner && <p className="text-ds-ink-2">Its link is left out here — open it on {ownerMacName(owner)}.</p>}
                </div>
                {!request.readAt && <Button data-testid="inbox-mark-read" onClick={() => void window.api.markInboxRead(id)}>
                    <Check aria-hidden /> Mark as read
                </Button>}
            </div>
            {editing && <InboxReplyBox requestId={id} sessionId={sessionId} disabledReason={disabled}
                conversationId={session?.remote?.conversation?.id ?? session?.cliSessionId} onClose={onClose} onDiscard={onClose} />}
            {!session && !isAboutMac(request) && <div className="mt-3 space-y-2 text-ds-ink-2">
                <p>{disabled}</p>
                {owner && <Button onClick={open} disabled={attempt?.pending}>Open it here</Button>}
                {attempt && <p role="status" data-testid="inbox-owner-problem"
                    className={attempt.pending ? 'text-ds-warning' : 'text-ds-danger'}>{attempt.message}</p>}
            </div>}
        </section>
    )
}
