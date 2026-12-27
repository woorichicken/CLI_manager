import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, Loader2 } from 'lucide-react'
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter'
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism'
import type { DocPreviewOpenResult } from '../../../../shared/docPreview'
import { DOC_PREVIEW_CHAT_FRAME, DOC_PREVIEW_MESSAGE, DOC_PREVIEW_SANDBOX, docPreviewSibling } from '../../../../shared/docPreview'
import { nextDocZoom } from '../../utils/docZoom'
import { DocZoomControls } from './DocZoomControls'

/**
 * An HTML report, drawn or as its source — the preview window's body (A) and a split pane's (B).
 *
 * Drawn: a sandboxed frame on `climanager-doc:` (decision 0013). The page gets an opaque origin, so it cannot reach
 * `window.api`; its policy refuses every connection. It tells us only of a press inside it and a link to a page beside it
 * (the bridge in main/docPreview.ts) — Escape is the page's own (b6a75106).
 * Leaving (ec4c1682): when the person typed in the page and copied nothing (the bridge's `dirty`), whatever closes or replaces
 * this page asks first, in the app — an owner calls `leaveGuard.current(action)` instead of the action. The page's words stay
 * in the page; only the fact that there are uncopied ones crosses.
 * Source: the text preview's reader, so its 500 KB limit applies there — drawing has the phone's 64 MB.
 */
/** What an owner calls to close or replace the page: `action` runs now, or after «Close anyway» when writing would be lost. */
export type DocLeaveVerb = 'close' | 'switch'
export type DocLeaveGuard = MutableRefObject<((action: () => void, verb?: DocLeaveVerb) => void) | null>

interface HtmlDocViewProps {
    path: string
    line?: number
    source: boolean
    zoomSlot?: HTMLElement | null
    /** a link to another page of the folder: the owner shows that path instead */
    onNavigate?: (path: string) => void
    /** the page took the focus (a click inside it): clicks in a frame never reach this document */
    onFrameFocus?: () => void
    /** filled while the drawn page is up: ask it before closing or replacing the page */
    leaveGuard?: DocLeaveGuard
    /** opened already by the owner (the chat's cards): not opened again here */
    opened?: DocPreviewOpenResult
    /** fewer flags than the preview's */
    sandbox?: string
    /** drawn in the chat: while folded the page may not take the focus */
    folded?: boolean
    /** the page holds words typed and not copied, or no longer does */
    onDirty?: (dirty: boolean) => void
}

export function HtmlDocView({ line, source, ...frame }: HtmlDocViewProps) {
    return source ? <HtmlSource path={frame.path} line={line} /> : <HtmlFrame {...frame} />
}

/** each document's zoom while the app runs (memory only — not saved) */
const zoomByPath = new Map<string, number>()
/** the drawn frames on screen, each with its zoom key handler */
const zoomTargets = new Map<HTMLElement, (key: string) => void>()

/**
 * ⌘+ / ⌘- / ⌘0 (main sends them as `terminal-zoom`): zooms the document that has the focus — the page itself (a frame
 * with the focus is the window's active element) or its preview window or split pane (`data-doc-zoom-scope`) — and
 * returns true, so the terminals keep their font. False when no document has the focus.
 */
export function zoomFocusedDocument(key: string): boolean {
    const active = document.activeElement
    if (!active || active === document.body) return false
    for (const [target, zoom] of zoomTargets) {
        if (active === target || target.closest('[data-doc-zoom-scope]')?.contains(active)) {
            zoom(key)
            return true
        }
    }
    return false
}

function HtmlFrame({ path, zoomSlot, onNavigate, onFrameFocus, leaveGuard, opened: openedByOwner, sandbox = DOC_PREVIEW_SANDBOX, folded, onDirty }: Omit<HtmlDocViewProps, 'line' | 'source'>) {
    const [opened, setOpened] = useState<DocPreviewOpenResult | null>(openedByOwner ?? null)
    const frameRef = useRef<HTMLIFrameElement>(null)
    // ⌘+ / ⌘- (5c6ddf8f): the frame element is drawn larger and laid out smaller, as a browser zooms — the page's own
    // CSS, its policy and the bridge stay as they are (decision 0013)
    const [zoom, setZoom] = useState(() => zoomByPath.get(path) ?? 1)
    useEffect(() => setZoom(zoomByPath.get(path) ?? 1), [path])
    const changeZoom = useCallback((key: string) => {
        setZoom(current => {
            const next = nextDocZoom(current, key) ?? current
            if (next === 1) zoomByPath.delete(path)
            else zoomByPath.set(path, next)
            return next
        })
    }, [path])
    useLayoutEffect(() => {
        const target = zoomSlot ?? frameRef.current
        if (!target || opened?.status === 'refused') return
        zoomTargets.set(target, changeZoom)
        return () => {
            zoomTargets.delete(target)
        }
    }, [zoomSlot, opened, changeZoom])
    const tellFolded = useCallback(() => {
        // the page's origin is opaque, so the message can name no other target
        if (folded !== undefined) frameRef.current?.contentWindow?.postMessage({ type: DOC_PREVIEW_MESSAGE, folded }, '*')
    }, [folded])
    useEffect(tellFolded, [tellFolded])
    const handlers = useRef({ onNavigate, onFrameFocus, onDirty, path })
    handlers.current = { onNavigate, onFrameFocus, onDirty, path }
    // typed and not copied, as the bridge last said; and what waits for «Close anyway»
    const dirty = useRef(false)
    const [pending, setPending] = useState<{ action: () => void; verb: DocLeaveVerb } | null>(null)
    const pendingRef = useRef<typeof pending>(null)
    pendingRef.current = pending
    const guard = useCallback((action: () => void, verb: DocLeaveVerb = 'close'): void => {
        // asked again while the question is up (Escape, a click outside): that is «Keep open»
        if (pendingRef.current) return setPending(null)
        if (dirty.current) setPending({ action, verb })
        else action()
    }, [])
    useEffect(() => {
        if (!leaveGuard) return
        leaveGuard.current = guard
        return () => {
            if (leaveGuard.current === guard) leaveGuard.current = null
        }
    }, [leaveGuard, guard])

    useEffect(() => {
        let live = true
        setOpened(openedByOwner ?? null)
        // a new page starts clean
        dirty.current = false
        setPending(null)
        if (openedByOwner) return
        window.api.openDocPreview(path).then(
            (result) => live && setOpened(result),
            (error: unknown) => live && setOpened({ status: 'refused', reason: 'not_found', message: error instanceof Error ? error.message : String(error) })
        )
        return () => {
            live = false
        }
    }, [path, openedByOwner])

    useEffect(() => {
        const onMessage = (event: MessageEvent): void => {
            // only this frame's own page, and only the one thing it may say
            if (event.source !== frameRef.current?.contentWindow) return
            const data = event.data as { type?: unknown; open?: unknown; pressed?: unknown; dirty?: unknown } | null
            if (data?.type !== DOC_PREVIEW_MESSAGE) return
            if (typeof data.dirty === 'boolean') {
                dirty.current = data.dirty
                handlers.current.onDirty?.(data.dirty)
            }
            if (data.pressed === true) handlers.current.onFrameFocus?.()
            const sibling = docPreviewSibling(handlers.current.path, data.open)
            if (sibling && handlers.current.onNavigate) {
                const go = handlers.current.onNavigate
                guard(() => go(sibling), 'switch')
            }
        }
        // focus moving into the frame blurs this window; the frame is then the active element
        const onBlur = (): void => {
            setTimeout(() => {
                if (frameRef.current && document.activeElement === frameRef.current) handlers.current.onFrameFocus?.()
            }, 0)
        }
        window.addEventListener('message', onMessage)
        window.addEventListener('blur', onBlur)
        return () => {
            window.removeEventListener('message', onMessage)
            window.removeEventListener('blur', onBlur)
        }
    }, [guard])

    if (!opened) return <Centered><Loader2 size={20} className="text-blue-400 animate-spin" /></Centered>
    if (opened.status !== 'ok') {
        return (
            <Centered>
                <div className="flex items-center gap-2 text-red-400 text-sm" data-testid="html-doc-refused" data-reason={opened.reason}>
                    <AlertCircle size={16} />
                    <span>{opened.message}</span>
                </div>
            </Centered>
        )
    }
    return (
        <div className="relative w-full h-full overflow-hidden">
            <iframe
                ref={frameRef}
                data-testid="html-doc-frame"
                data-path={path}
                title={path.split('/').pop() ?? 'Document'}
                name={folded === undefined ? undefined : DOC_PREVIEW_CHAT_FRAME}
                onLoad={tellFolded}
                src={opened.url}
                sandbox={sandbox}
                referrerPolicy="no-referrer"
                data-zoom={zoom}
                className="w-full h-full border-0 bg-white block"
                style={zoom === 1 ? undefined : { width: `${100 / zoom}%`, height: `${100 / zoom}%`, transform: `scale(${zoom})`, transformOrigin: '0 0' }}
            />
            {zoomSlot ? createPortal(<DocZoomControls zoom={zoom} onZoom={changeZoom} />, zoomSlot) : zoom !== 1 && (
                <button
                    type="button"
                    data-testid="html-doc-zoom"
                    title="Zoom — ⌘0 or click for 100%"
                    onClick={() => changeZoom('0')}
                    className="absolute top-2 right-3 z-10 px-2 py-0.5 rounded-full bg-black/70 text-white text-[11px] tabular-nums shadow"
                >
                    {Math.round(zoom * 100)}%
                </button>
            )}
            {pending && (
                <div
                    role="alertdialog"
                    aria-label="Comments not copied"
                    data-testid="html-doc-leave-confirm"
                    className="absolute inset-x-0 bottom-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 border-t border-amber-500/40 bg-[#2a2418] text-amber-100 text-xs shadow-2xl"
                    onKeyDown={(event) => {
                        // these keys are this question's: the preview window behind it would read Space as close and Enter as Browser
                        if (event.key === 'Escape') {
                            event.preventDefault()
                            event.stopPropagation()
                            setPending(null)
                        } else if (event.key === 'Enter' || event.key === ' ') {
                            event.stopPropagation()
                        }
                    }}
                >
                    <span className="flex-1 min-w-48">Comments you typed here weren&apos;t copied. They&apos;ll be lost when this closes.</span>
                    <button
                        type="button"
                        autoFocus
                        data-testid="html-doc-leave-keep"
                        onClick={() => setPending(null)}
                        className="px-2.5 py-1 rounded bg-white/15 text-white hover:bg-white/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
                    >
                        Keep open
                    </button>
                    <button
                        type="button"
                        data-testid="html-doc-leave-anyway"
                        onClick={() => {
                            const { action } = pending
                            setPending(null)
                            action()
                        }}
                        className="px-2.5 py-1 rounded text-red-300 hover:bg-red-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-300"
                    >
                        {pending.verb === 'switch' ? 'Switch anyway' : 'Close anyway'}
                    </button>
                </div>
            )}
        </div>
    )
}

function HtmlSource({ path, line }: { path: string; line?: number }) {
    const [state, setState] = useState<{ content: string } | { error: string } | null>(null)
    const scrollRef = useRef<HTMLDivElement>(null)

    useEffect(() => {
        let live = true
        setState(null)
        window.api.readFileContent(path).then(
            (result) => live && setState(result.success && result.content !== undefined ? { content: result.content } : { error: result.error || 'Failed to read file' }),
            (error: unknown) => live && setState({ error: error instanceof Error ? error.message : String(error) })
        )
        return () => {
            live = false
        }
    }, [path])

    useEffect(() => {
        if (!state || !('content' in state) || !line) return
        const timer = setTimeout(() => scrollRef.current?.querySelector(`.line-${line}`)?.scrollIntoView({ block: 'center' }), 50)
        return () => clearTimeout(timer)
    }, [state, line])

    if (!state) return <Centered><Loader2 size={20} className="text-blue-400 animate-spin" /></Centered>
    if ('error' in state) {
        return (
            <Centered>
                <div className="flex items-center gap-2 text-red-400 text-sm">
                    <AlertCircle size={16} />
                    <span>{state.error}</span>
                </div>
            </Centered>
        )
    }
    return (
        <div ref={scrollRef} className="h-full overflow-auto bg-[#1e1e1e]" data-testid="html-doc-source">
            <SyntaxHighlighter
                language="html"
                style={vscDarkPlus}
                showLineNumbers
                wrapLines
                lineProps={(lineNumber) => ({
                    className: `line-${lineNumber}${lineNumber === line ? ' bg-yellow-500/20' : ''}`,
                    style: { display: 'block' }
                })}
                customStyle={{ margin: 0, padding: '0.75rem', fontSize: '12px', lineHeight: '1.4', background: 'transparent' }}
                codeTagProps={{ style: { fontFamily: "'SF Mono', 'Monaco', 'Inconsolata', 'Fira Code', monospace" } }}
            >
                {state.content}
            </SyntaxHighlighter>
        </div>
    )
}

const Centered = ({ children }: { children: ReactNode }) => <div className="flex items-center justify-center h-full min-h-32">{children}</div>
