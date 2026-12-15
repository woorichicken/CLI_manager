import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Bot, Crosshair, Globe, Plus, RotateCw, X } from 'lucide-react'
import { BROWSER_PARTITION, openerLabel, pickMessage, type BrowserPick, type BrowserState, type BrowserTab } from '../../../../shared/browser'
import { usePageTabFocus } from '../../hooks/usePageTabFocus'
import { usePageTabEscape } from '../../hooks/usePageTabEscape'
import { LoginImport } from './LoginImport'

export interface BrowserSessionChoice {
    id: string
    name: string
    /** An agent session with a Chat input box: a pick can go there. */
    chat: boolean
}

interface BrowserPageProps {
    active: boolean
    /** Every session a tab can belong to; the ones with `chat` can take a pick. */
    sessions: BrowserSessionChoice[]
    onBack: () => void
    onClose: () => void
    /** Puts the words in the session's input box without sending them, and shows the session. */
    onInsert: (sessionId: string, text: string) => void
}

const EMPTY: BrowserState = { tabs: [], activeId: null }

/** Keeps the window's copy of main's tab list (decision 0026 — main holds it, the window draws it). */
export function useBrowserState(): BrowserState {
    const [state, setState] = useState<BrowserState>(EMPTY)
    useEffect(() => {
        let alive = true
        void window.api.browser.state().then((result) => {
            if (alive && result.ok) setState(result.ok)
        })
        const off = window.api.browser.onState((next) => setState(next))
        return () => {
            alive = false
            off()
        }
    }, [])
    return state
}

export function BrowserPage({ active, sessions, onBack, onClose, onInsert }: BrowserPageProps) {
    const root = useRef<HTMLDivElement>(null)
    const state = useBrowserState()
    const [picking, setPicking] = useState(false)
    const [pick, setPick] = useState<{ tabId: string; pick: BrowserPick } | null>(null)
    usePageTabFocus(root, active)
    usePageTabEscape(root, active && !picking && !pick, onBack)

    const activeTab = state.tabs.find((tab) => tab.id === state.activeId) ?? null

    const startPick = useCallback(async () => {
        if (!activeTab || picking) return
        setPicking(true)
        const result = await window.api.browser.pick(activeTab.id)
        setPicking(false)
        if (result.ok) setPick({ tabId: activeTab.id, pick: result.ok })
    }, [activeTab, picking])

    const cancelPick = useCallback(() => {
        if (activeTab) void window.api.browser.cancelPick(activeTab.id)
    }, [activeTab])

    useEffect(() => {
        if (!picking) return
        const onKey = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            cancelPick()
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
    }, [picking, cancelPick])

    return (
        <div
            ref={root}
            tabIndex={-1}
            data-browser-page
            data-active={active ? 'true' : undefined}
            aria-hidden={!active}
            className={`absolute inset-0 z-[60] flex flex-col overflow-hidden bg-[#121216] outline-none ${active ? '' : 'invisible pointer-events-none'}`}
        >
            <BrowserTabStrip state={state} onClose={onClose} />
            <BrowserToolbar tab={activeTab} picking={picking} sessions={sessions} onPick={startPick} onCancelPick={cancelPick} />
            <div className="relative flex-1 min-h-0" data-browser-viewport>
                {state.tabs.map((tab) => (
                    <BrowserWebview key={tab.id} tab={tab} visible={active && tab.id === state.activeId} retained={tab.inUse !== null} />
                ))}
                {state.tabs.length === 0 && <EmptyBrowser />}
                {picking && (
                    <div data-browser-picking className="absolute top-2 left-1/2 -translate-x-1/2 z-10 px-3 py-1.5 rounded bg-amber-500/90 text-black text-xs shadow">
                        Click an element on the page · Esc to cancel
                    </div>
                )}
                {pick && (
                    <PickSheet
                        pick={pick.pick}
                        defaultSessionId={state.tabs.find((tab) => tab.id === pick.tabId)?.sessionId ?? null}
                        sessions={sessions.filter((entry) => entry.chat)}
                        onCancel={() => setPick(null)}
                        onInsert={(sessionId, comment) => {
                            setPick(null)
                            onInsert(sessionId, pickMessage(pick.pick, comment))
                        }}
                    />
                )}
            </div>
        </div>
    )
}

function BrowserTabStrip({ state, onClose }: { state: BrowserState; onClose: () => void }) {
    return (
        <div className="flex items-center gap-1 px-2 h-9 border-b border-white/10 shrink-0 overflow-x-auto" data-browser-tabs>
            {state.tabs.map((tab) => (
                <BrowserTabChip key={tab.id} tab={tab} active={tab.id === state.activeId} />
            ))}
            <button
                type="button"
                className="h-7 w-7 flex items-center justify-center rounded hover:bg-white/10 shrink-0"
                title="New tab"
                data-browser-new-tab
                onClick={() => void window.api.browser.open('about:blank')}
            >
                <Plus size={14} className="text-gray-400" />
            </button>
            <div className="flex-1" />
            <button type="button" className="h-7 w-7 flex items-center justify-center rounded hover:bg-white/10 shrink-0" title="Close the Browser page" onClick={onClose}>
                <X size={14} className="text-gray-400" />
            </button>
        </div>
    )
}

function BrowserTabChip({ tab, active }: { tab: BrowserTab; active: boolean }) {
    const by = openerLabel(tab.openedBy)
    const meta = [`by ${by}`, ...tab.tags.map((tag) => `#${tag}`)].join(' · ')
    return (
        <div
            role="tab"
            aria-selected={active}
            data-browser-tab={tab.id}
            data-opened-by={tab.openedBy.kind}
            data-session={tab.sessionId ?? undefined}
            data-in-use={tab.inUse ? tab.inUse.label : undefined}
            title={`${tab.title}\n${tab.url}\n${meta}${tab.inUse ? `\nIn use by ${tab.inUse.label}${tab.inUse.cdp ? ' (CDP)' : ''}` : ''}`}
            onClick={() => void window.api.browser.select(tab.id)}
            onAuxClick={(event) => { if (event.button === 1) void window.api.browser.close(tab.id) }}
            className={`group flex items-center gap-1.5 h-7 pl-2 pr-1 rounded min-w-[120px] max-w-[300px] cursor-pointer select-none shrink-0 ${active ? 'bg-white/10 text-white' : 'text-gray-400 hover:bg-white/5'}`}
        >
            <Globe size={12} className={tab.loading ? 'animate-pulse text-blue-300 shrink-0' : 'text-gray-500 shrink-0'} />
            <span className="flex flex-col min-w-0 leading-tight">
                <span className="truncate text-xs" data-browser-tab-title>{tab.title || tab.url}</span>
                <span className="truncate text-[10px] text-gray-500" data-browser-tab-meta>{meta}</span>
            </span>
            {tab.inUse && (
                <button
                    type="button"
                    data-browser-tab-release
                    title={`In use by ${tab.inUse.label}${tab.inUse.cdp ? ' over CDP' : ''} — other sessions wait. Click to take it back.`}
                    className="ml-1 shrink-0 flex items-center gap-1 h-5 px-1.5 rounded bg-amber-500/15 text-amber-300 text-[10px] hover:bg-amber-500/25"
                    onClick={(event) => {
                        event.stopPropagation()
                        void window.api.browser.release(tab.id)
                    }}
                >
                    <Bot size={10} />
                    <span className="max-w-[72px] truncate">{tab.inUse.label}</span>
                </button>
            )}
            <button
                type="button"
                aria-label="Close tab"
                className="ml-auto h-5 w-5 flex items-center justify-center rounded hover:bg-white/10 opacity-60 group-hover:opacity-100"
                onClick={(event) => {
                    event.stopPropagation()
                    void window.api.browser.close(tab.id)
                }}
            >
                <X size={11} />
            </button>
        </div>
    )
}

function BrowserToolbar({ tab, picking, sessions, onPick, onCancelPick }: {
    tab: BrowserTab | null
    picking: boolean
    sessions: BrowserSessionChoice[]
    onPick: () => void
    onCancelPick: () => void
}) {
    const [address, setAddress] = useState(tab?.url ?? '')
    const [error, setError] = useState<string | null>(null)
    const editing = useRef(false)
    useEffect(() => {
        if (!editing.current) setAddress(tab?.url === 'about:blank' ? '' : tab?.url ?? '')
        setError(null)
    }, [tab?.id, tab?.url])

    const go = async (): Promise<void> => {
        editing.current = false
        const result = tab ? await window.api.browser.navigate(tab.id, address) : await window.api.browser.open(address)
        setError(result.error ?? null)
    }
    const button = 'h-7 w-7 flex items-center justify-center rounded hover:bg-white/10 disabled:opacity-40 shrink-0'
    return (
        <div className="flex items-center gap-1 px-2 h-10 border-b border-white/10 shrink-0" data-browser-toolbar>
            <button type="button" className={button} title="Back" disabled={!tab} onClick={() => tab && void window.api.browser.history(tab.id, 'back')}>
                <ArrowLeft size={14} className="text-gray-300" />
            </button>
            <button type="button" className={button} title="Forward" disabled={!tab} onClick={() => tab && void window.api.browser.history(tab.id, 'forward')}>
                <ArrowRight size={14} className="text-gray-300" />
            </button>
            <button type="button" className={button} title="Reload" disabled={!tab} onClick={() => tab && void window.api.browser.history(tab.id, 'reload')}>
                <RotateCw size={13} className="text-gray-300" />
            </button>
            <form
                className="flex-1 min-w-0"
                onSubmit={(event) => {
                    event.preventDefault()
                    void go()
                }}
            >
                <input
                    data-browser-address
                    value={address}
                    spellCheck={false}
                    placeholder="Address — localhost:5173, https://…"
                    onChange={(event) => {
                        editing.current = true
                        setAddress(event.target.value)
                    }}
                    onBlur={() => { editing.current = false }}
                    className={`w-full h-7 px-2 rounded bg-black/30 border text-xs text-gray-200 outline-none focus:border-blue-500/60 ${error ? 'border-red-500/60' : 'border-white/10'}`}
                    title={error ?? undefined}
                />
            </form>
            <select
                data-browser-session
                disabled={!tab}
                value={tab?.sessionId ?? ''}
                title="The session this tab belongs to: picks go there first, and its agent may drive the tab"
                onChange={(event) => tab && void window.api.browser.assign(tab.id, event.target.value || null)}
                className="h-7 max-w-[180px] rounded bg-black/30 border border-white/10 text-xs text-gray-300 px-1"
            >
                <option value="">No session (yours)</option>
                {tab?.sessionId && !sessions.some((entry) => entry.id === tab.sessionId) && <option value={tab.sessionId}>{tab.sessionId.slice(0, 8)}</option>}
                {sessions.map((entry) => (
                    <option key={entry.id} value={entry.id}>{entry.name}</option>
                ))}
            </select>
            <LoginImport currentUrl={tab?.url} />
            <button
                type="button"
                data-browser-pick
                disabled={!tab || !tab.url.startsWith('http')}
                onClick={picking ? onCancelPick : onPick}
                className={`h-7 px-2 flex items-center gap-1 rounded text-xs shrink-0 disabled:opacity-40 ${picking ? 'bg-amber-500/30 text-amber-200' : 'hover:bg-white/10 text-gray-300'}`}
                title="Point at an element and put it in a session's input box"
            >
                <Crosshair size={13} />
                {picking ? 'Cancel' : 'Pick'}
            </button>
        </div>
    )
}

/** One tab's guest. Its address is set once; later loads go through main (back, forward, navigate). */
function BrowserWebview({ tab, visible, retained }: { tab: BrowserTab; visible: boolean; retained: boolean }) {
    const ref = useRef<HTMLElement | null>(null)
    const [initialUrl] = useState(tab.url)
    useEffect(() => {
        const element = ref.current as (HTMLElement & { getWebContentsId?: () => number }) | null
        if (!element) return
        const report = (): void => {
            const id = element.getWebContentsId?.()
            if (typeof id === 'number') void window.api.browser.attach(tab.id, id)
        }
        element.addEventListener('dom-ready', report)
        return () => element.removeEventListener('dom-ready', report)
    }, [tab.id])
    return React.createElement('webview', {
        ref,
        src: initialUrl,
        partition: BROWSER_PARTITION,
        allowpopups: 'true',
        'data-browser-webview': tab.id,
        // Orca browser-client-page-paint-retention: Chromium composites only a sized, onscreen guest — a tab an agent is using
        // stays drawn at opacity 0 (clicks pass through) so its captures and input work; others are hidden
        style: {
            position: 'absolute', inset: 0, width: '100%', height: '100%',
            visibility: visible || retained ? 'visible' : 'hidden',
            opacity: visible ? 1 : 0,
            pointerEvents: visible ? 'auto' : 'none'
        }
    })
}

function EmptyBrowser() {
    return (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-gray-500 text-sm" data-browser-empty>
            <Globe size={28} className="text-gray-600" />
            <p>Type an address above, or press + for a tab.</p>
            <p className="text-xs text-gray-600">Its own cookies — separate from the app and from Chrome.</p>
        </div>
    )
}

function PickSheet({ pick, defaultSessionId, sessions, onCancel, onInsert }: {
    pick: BrowserPick
    defaultSessionId: string | null
    sessions: BrowserSessionChoice[]
    onCancel: () => void
    onInsert: (sessionId: string, comment: string) => void
}) {
    const [comment, setComment] = useState('')
    const [sessionId, setSessionId] = useState(defaultSessionId && sessions.some((entry) => entry.id === defaultSessionId) ? defaultSessionId : sessions[0]?.id ?? '')
    const box = useRef<HTMLTextAreaElement>(null)
    useEffect(() => box.current?.focus(), [])
    return (
        <div
            data-browser-pick-sheet
            className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 w-[min(560px,calc(100%-24px))] rounded-lg border border-white/15 bg-[#1b1d24] shadow-2xl p-3 flex flex-col gap-2"
            onKeyDown={(event) => {
                if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    onCancel()
                }
            }}
        >
            <div className="text-xs text-gray-400 truncate" title={pick.selector}>
                <span className="text-amber-300">{pick.tag}</span>
                {pick.text ? ` "${pick.text}"` : ''} · {pick.selector}
            </div>
            <textarea
                ref={box}
                data-browser-pick-comment
                value={comment}
                onChange={(event) => setComment(event.target.value)}
                rows={3}
                placeholder="What should change here?"
                className="w-full rounded bg-black/30 border border-white/10 text-sm text-gray-200 p-2 outline-none focus:border-blue-500/60 resize-none"
            />
            <div className="flex items-center gap-2">
                <select
                    data-browser-pick-session
                    value={sessionId}
                    onChange={(event) => setSessionId(event.target.value)}
                    className="h-7 flex-1 min-w-0 rounded bg-black/30 border border-white/10 text-xs text-gray-300 px-1"
                >
                    {sessions.length === 0 && <option value="">No agent session to send to</option>}
                    {sessions.map((entry) => (
                        <option key={entry.id} value={entry.id}>{entry.name}</option>
                    ))}
                </select>
                <button type="button" className="h-7 px-3 rounded text-xs text-gray-300 hover:bg-white/10" onClick={onCancel}>Cancel</button>
                <button
                    type="button"
                    data-browser-pick-insert
                    disabled={!sessionId}
                    onClick={() => onInsert(sessionId, comment)}
                    className="h-7 px-3 rounded text-xs bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-40"
                    title="Puts it in the session's input box — you press Enter"
                >
                    Put in input box
                </button>
            </div>
        </div>
    )
}
