import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, FileText, Loader2, Maximize2, RotateCw } from 'lucide-react'
import type { ChatDocumentResult } from '../../../../shared/conversation'
import { useChatActions, type ChatActions } from './chatContext'
import { answerDocuments } from './chatMentions'

/**
 * HTML documents an answer names, drawn under it (Settings › Chat «Show documents in the chat», 65d6475e) in the preview's
 * sandboxed frame (decision 0013). A card's height is fixed before anything is read, and a page is only up while its card
 * is near the screen, so a long conversation scrolls as it did.
 */
const HtmlDocView = lazy(() => import('../HtmlDoc/HtmlDocView').then((module) => ({ default: module.HtmlDocView })))

/** An answer that lists more keeps the rest behind a button. */
const SHOWN_AT_FIRST = 3
/** A larger page waits for a press. */
const DRAWN_UNASKED_MAX_BYTES = 12 * 1024 * 1024
/** How far outside the screen a page is put up, and taken down again. */
const NEAR_PX = 300
const AWAY_PX = 1500
/** A card flicked past is not opened. */
const DWELL_MS = 150
/** An unfolded card is as tall as the chat shows, less its header line and a little air: Fold stays in reach. */
const UNFOLDED_SPARE_PX = 32 + 28
const UNFOLDED_MIN_PX = 240
const UNFOLDED_MAX_PX = 900
/** The preview's flags without `allow-modals`: a page nobody pressed must not put a dialog over the app. */
const INLINE_SANDBOX = 'allow-scripts allow-forms'

/** What a card's height depends on, kept while the app runs: a chat opened again is as tall as it was left. */
interface CardMemory {
    expanded: boolean
    /** Why it cannot be drawn. */
    refused: string | null
    /** A refused card is its header line only — from when it is off the screen, so nothing being read moves. */
    short: boolean
}
const UNREAD: CardMemory = { expanded: false, refused: null, short: false }
const cardMemory = new Map<string, CardMemory>()
const allShown = new Set<string>()

export function InlineDocuments({ markdown, answeredAt }: { markdown: string; answeredAt: string | null }) {
    const actions = useChatActions()
    const documents = actions?.documents
    const home = documents?.home
    const paths = useMemo(() => (documents ? answerDocuments(markdown, home) : []), [Boolean(documents), markdown, home])
    const listKey = `${actions?.sessionId}\n${answeredAt}\n${paths.join('\n')}`
    const [all, setAll] = useState(() => allShown.has(listKey))
    if (!actions || !documents || paths.length === 0) return null
    const shown = all ? paths : paths.slice(0, SHOWN_AT_FIRST)
    const more = paths.length - shown.length
    return (
        <div className="chat-docs" data-testid="chat-docs">
            {shown.map((path) => <DocumentCard key={path} path={path} answeredAt={answeredAt ?? ''} actions={actions} documents={documents} />)}
            {more > 0 && (
                <button
                    type="button"
                    className="chat-link-button"
                    data-testid="chat-docs-more"
                    onClick={() => {
                        allShown.add(listKey)
                        setAll(true)
                    }}
                >
                    Show {more} more document{more === 1 ? '' : 's'}
                </button>
            )}
        </div>
    )
}

function DocumentCard({ path, answeredAt, actions, documents }: { path: string; answeredAt: string; actions: ChatActions; documents: NonNullable<ChatActions['documents']> }) {
    const memoryKey = `${actions.sessionId}\n${answeredAt}\n${path}`
    const [memory, setMemory] = useState<CardMemory>(() => cardMemory.get(memoryKey) ?? UNREAD)
    const { expanded, refused, short } = memory
    const remember = useCallback((next: CardMemory) => {
        cardMemory.set(memoryKey, next)
        setMemory(next)
    }, [memoryKey])
    const card = useRef<HTMLDivElement>(null)
    const [near, setNear] = useState(false)
    const [asked, setAsked] = useState(false)
    const [opened, setOpened] = useState<Exclude<ChatDocumentResult, { status: 'refused' }> | null>(null)
    /** typed in the page and not copied: it is not taken down while so */
    const [unsaved, setUnsaved] = useState(false)
    const up = near || expanded || unsaved
    // the app hands new functions on every render of its own: a page must not load again for that
    const chat = useRef(documents)
    chat.current = documents

    useEffect(() => {
        const element = card.current
        const root = element?.closest('.chat-scroll') ?? null
        if (!element || refused !== null) return
        let dwell: number | undefined
        const coming = new IntersectionObserver(([entry]) => {
            window.clearTimeout(dwell)
            if (entry.isIntersecting) dwell = window.setTimeout(() => setNear(true), DWELL_MS)
        }, { root, rootMargin: `${NEAR_PX}px 0px` })
        const leaving = new IntersectionObserver(([entry]) => {
            if (!entry.isIntersecting) setNear(false)
        }, { root, rootMargin: `${AWAY_PX}px 0px` })
        coming.observe(element)
        leaving.observe(element)
        return () => {
            window.clearTimeout(dwell)
            coming.disconnect()
            leaving.disconnect()
        }
    }, [refused])

    useEffect(() => {
        if (!up || refused !== null) return
        let live = true
        chat.current.open(path, { answeredAt, maxBytes: asked ? null : DRAWN_UNASKED_MAX_BYTES })
            .catch((error: unknown): ChatDocumentResult => ({ status: 'refused', message: error instanceof Error ? error.message : String(error) }))
            .then((result) => {
                if (!live) return
                if (result.status === 'refused') remember({ expanded: false, refused: result.message, short: false })
                else setOpened(result)
            })
        return () => {
            live = false
            setOpened(null)
        }
    }, [up, asked, refused, path, answeredAt, remember])

    useEffect(() => {
        const element = card.current
        if (!element || refused === null || short) return
        const gone = new IntersectionObserver(([entry]) => {
            if (!entry.isIntersecting) remember({ expanded: false, refused, short: true })
        }, { root: element.closest('.chat-scroll') })
        gone.observe(element)
        return () => gone.disconnect()
    }, [refused, short, remember])

    // set on the element, not in state: the scroll below has to measure the card at its new height
    const body = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        const box = body.current
        const scroller = box?.closest('.chat-scroll')
        if (!expanded || !box || !scroller) return
        const measure = (): void => {
            box.style.height = `${Math.max(UNFOLDED_MIN_PX, Math.min(UNFOLDED_MAX_PX, scroller.clientHeight - UNFOLDED_SPARE_PX))}px`
        }
        measure()
        const resized = new ResizeObserver(measure)
        resized.observe(scroller)
        return () => {
            resized.disconnect()
            box.style.height = ''
        }
    }, [expanded])

    // folding a tall page leaves its card where it can be seen; either way the chat measures again whether it is at its end
    const first = useRef(true)
    useEffect(() => {
        if (first.current) {
            first.current = false
            return
        }
        card.current?.scrollIntoView({ block: 'nearest' })
        chat.current.onResized()
    }, [expanded])

    const name = path.split('/').pop() ?? path
    const folder = path.split('/').slice(-2, -1)[0]
    const toggle = (): void => remember({ ...UNREAD, expanded: !expanded })
    const drawn = opened?.status === 'ok' ? opened : null

    return (
        <div ref={card} className="chat-doc" data-testid="chat-doc" data-path={path} data-state={refused !== null ? 'refused' : expanded ? 'expanded' : 'folded'} data-up={drawn ? 'true' : undefined}>
            <div className="chat-doc-head">
                <FileText size={13} aria-hidden="true" />
                <span className="chat-doc-name" title={path}>{folder && <span className="chat-doc-folder">{folder}/</span>}{name}</span>
                {refused !== null ? (
                    <>
                        <span className="chat-doc-why" data-testid="chat-doc-refused" title={refused}>{refused}</span>
                        <button type="button" title="Try again" aria-label={`Try ${name} again`} data-testid="chat-doc-retry" onClick={() => remember(UNREAD)}><RotateCw size={13} /></button>
                    </>
                ) : (
                    <>
                        <button type="button" data-testid="chat-doc-toggle" aria-expanded={expanded} onClick={toggle}>{expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />} {expanded ? 'Fold' : 'Unfold'}</button>
                        <button type="button" data-testid="chat-doc-large" title="Open large — with Side by side, Source and Browser" aria-label={`Open ${name} large`} onClick={() => actions.openPath(path)}><Maximize2 size={13} /></button>
                    </>
                )}
            </div>
            {refused !== null && !short && <div className="chat-doc-body" />}
            {refused === null && (
                <div ref={body} className="chat-doc-body">
                    {/* folded: a still look at the page — the wheel, the keys and its own scripts' focus stay with the chat */}
                    <div className="chat-doc-page" inert={!expanded}>
                        {drawn && (
                            <Suspense fallback={null}>
                                <HtmlDocView
                                    path={drawn.path}
                                    source={false}
                                    opened={drawn}
                                    sandbox={INLINE_SANDBOX}
                                    folded={!expanded}
                                    onDirty={setUnsaved}
                                    onNavigate={expanded && !documents.remote ? (target) => actions.openPath(target) : undefined}
                                />
                            </Suspense>
                        )}
                        {!opened && <div className="chat-doc-wait"><Loader2 size={16} className={up ? 'animate-spin' : ''} aria-hidden="true" /></div>}
                    </div>
                    {opened?.status === 'large' && (
                        <div className="chat-doc-wait">
                            <button type="button" className="chat-link-button" data-testid="chat-doc-draw-large" onClick={() => setAsked(true)}>Large document — draw it here</button>
                        </div>
                    )}
                    {!expanded && drawn && <button type="button" className="chat-doc-cover" data-testid="chat-doc-cover" tabIndex={-1} aria-label={`Unfold ${name}`} title="Unfold" onClick={toggle} />}
                </div>
            )}
            {unsaved && refused === null && <p className="chat-doc-note" role="status" data-testid="chat-doc-unsaved">What you typed here is not copied yet — it goes when you leave this chat.</p>}
        </div>
    )
}
