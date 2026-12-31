import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Bot, Check, Copy, Crosshair, Globe, LockKeyhole, Plus, RotateCw, X } from 'lucide-react'
import { BROWSER_PARTITION, PRIVATE_BROWSER_PARTITION, openerLabel, pickMessage, type BrowserPick, type BrowserWindowState, type BrowserTab } from '../../../../shared/browser'
import { usePageTabFocus } from '../../hooks/usePageTabFocus'
import { hasPageTabEscapeLayer, usePageTabEscape } from '../../hooks/usePageTabEscape'
import { BrowserExtensions } from './BrowserExtensions'
import { BrowserLoginSuggestion, LoginImport } from './LoginImport'
import { AddressSuggestions, SUGGESTION_LIST_ID, suggestionId, useAddressSuggestions } from './AddressSuggestions'
import { nextBrowserZoom, setBrowserZoomTarget } from './browserZoom'

export interface BrowserSessionChoice {
    id: string
    name: string
    /** An agent session with a Chat input box: a pick can go there. */
    chat: boolean
}

interface BrowserPageProps {
    active: boolean
    /** The web tab whose tab in the main row is in front (each page has its own tab there). */
    shownId: string | null
    state: BrowserWindowState
    /** Every session a tab can belong to; the ones with `chat` can take a pick. */
    sessions: BrowserSessionChoice[]
    onBack: () => void
    /** A blank tab, shown in front. */
    onNewTab: () => void
    /** Puts the words in the session's input box without sending them, and shows the session. */
    onInsert: (sessionId: string, text: string) => void
}

const EMPTY: BrowserWindowState = { tabs: [], activeId: null, revision: -1 }

/** Keeps the window's copy of main's tab list (decision 0026 — main holds it, the window draws it). */
export function useBrowserState(): BrowserWindowState {
    const [state, setState] = useState<BrowserWindowState>(EMPTY)
    useEffect(() => {
        let alive = true
        const receive = (next: BrowserWindowState): void => {
            if (alive) setState(current => next.revision > current.revision ? next : current)
        }
        const off = window.api.browser.onState(receive)
        void window.api.browser.state().then(result => {
            if (result.ok) receive(result.ok)
        })
        return () => {
            alive = false
            off()
        }
    }, [])
    return state
}

export function BrowserPage({ active, shownId, state, sessions, onBack, onNewTab, onInsert }: BrowserPageProps) {
    const root = useRef<HTMLDivElement>(null)
    const [picking, setPicking] = useState(false)
    const [pick, setPick] = useState<{ tabId: string; pick: BrowserPick } | null>(null)
    usePageTabFocus(root, active)

    const activeTab = state.tabs.find((tab) => tab.id === shownId) ?? null
    const held = Boolean(activeTab?.inUse)
    usePageTabEscape(root, active && !held && !picking && !pick, onBack, true)
    useEffect(() => {
        if (!active || !shownId || held || picking || pick) return
        return window.api.browser.onEscape((id) => {
            const page = root.current
            const focused = document.activeElement
            if (id !== shownId || !page || !(focused instanceof HTMLElement) ||
                !page.contains(focused) || focused.getAttribute('data-browser-webview') !== id ||
                hasPageTabEscapeLayer(page)) return
            focused.blur()
            onBack()
        })
    }, [active, held, onBack, pick, picking, shownId])
    const tabsRef = useRef(state.tabs)
    tabsRef.current = state.tabs
    const asked = useRef(new Map<string, number>())
    const zoomTab = useCallback((id: string, key: string): void => {
        const tab = tabsRef.current.find((entry) => entry.id === id)
        if (!tab) return
        const from = asked.current.get(id) ?? tab.zoom
        const next = nextBrowserZoom(from, key)
        if (next === null || next === from) return
        asked.current.set(id, next)
        void window.api.browser.zoom(id, next).finally(() => {
            if (asked.current.get(id) === next) asked.current.delete(id)
        })
    }, [])
    useEffect(() => window.api.browser.onZoomKey((request) => zoomTab(request.id, request.key)), [zoomTab])
    useEffect(() => {
        const element = root.current
        if (!active || !element || !shownId) return
        const entry = { root: element, zoom: (key: string) => zoomTab(shownId, key) }
        setBrowserZoomTarget(entry)
        return () => setBrowserZoomTarget(null)
    }, [active, shownId, zoomTab])

    const startPick = useCallback(async () => {
        if (!activeTab || activeTab.isPrivate || picking) return
        setPicking(true)
        const result = await window.api.browser.pick(activeTab.id)
        setPicking(false)
        if (result.ok) setPick({ tabId: activeTab.id, pick: result.ok })
    }, [activeTab, picking])

    const cancelPick = useCallback(() => {
        if (activeTab) void window.api.browser.cancelPick(activeTab.id)
    }, [activeTab])

    useEffect(() => {
        if (!active || !picking) return
        const onKey = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            cancelPick()
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
    }, [active, picking, cancelPick])

    const logins = useBrowserLogins(activeTab, state.tabs, !activeTab?.isPrivate && active && state.activeId === shownId)
    return (
        <div
            ref={root}
            tabIndex={-1}
            data-browser-page
            data-feedback-kit={activeTab?.isPrivate ? 'private' : undefined}
            data-feedback-private={activeTab?.isPrivate ? '' : undefined}
            data-active={active ? 'true' : undefined}
            aria-hidden={!active}
            className={`absolute inset-0 z-[60] flex flex-col overflow-hidden bg-[#121216] outline-none ${active ? '' : 'invisible pointer-events-none'}`}
        >
            <BrowserToolbar key={activeTab?.isPrivate ? 'private' : 'regular'} active={active} loginButton={logins.button} tab={activeTab} picking={picking} sessions={sessions} onPick={startPick} onCancelPick={cancelPick} onNewTab={onNewTab} />
            <div className="relative flex-1 min-h-0 mb-4 rounded-b-md overflow-hidden" data-browser-viewport>
                {state.tabs.map((tab) => (
                    <BrowserWebview key={tab.id} tab={tab} visible={active && tab.id === shownId} retained={tab.inUse !== null} />
                ))}
                {(!activeTab || activeTab.url === 'about:blank') && <EmptyBrowser isPrivate={activeTab?.isPrivate} />}
                {logins.card}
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

function useBrowserLogins(tab: BrowserTab | null, tabs: BrowserTab[], loginHintActive: boolean) {
    const [open, setOpen] = useState(false)
    const [closed, setClosed] = useState(new Map<string, string>())
    useEffect(() => {
        setClosed((previous) => {
            if (!previous.size) return previous
            const remaining = new Map([...previous].filter(([id, host]) => {
                const entry = tabs.find((tab) => tab.id === id)
                if (!entry) return false
                const url = new URL(entry.url)
                return !['http:', 'https:'].includes(url.protocol) || url.hostname === host
            }))
            return remaining.size === previous.size ? previous : remaining
        })
    }, [tabs])
    const [loginHintsEnabled, setLoginHintsEnabled] = useState<boolean | null>(null)
    const loginTabId = tab?.id
    const loginUrl = tab?.url
    const loginLoading = tab?.loading
    const loginHeld = Boolean(tab?.inUse)
    const loginPage = useMemo(
        () => ({ active: loginHintActive, id: loginTabId, url: loginUrl, loading: loginLoading, held: loginHeld }),
        [loginHintActive, loginTabId, loginUrl, loginLoading, loginHeld]
    )
    const currentLoginPage = useRef(loginPage)
    currentLoginPage.current = loginPage
    const [clearedLoginPage, setClearedLoginPage] = useState<typeof loginPage | null>(null)
    useEffect(() => {
        let current = true
        void window.api.browser.loginHintSettings().then((result) => {
            if (current && result.ok !== undefined) setLoginHintsEnabled(result.ok)
        }).catch(() => undefined)
        return () => { current = false }
    }, [])
    const updateLoginHints = async (enabled: boolean): Promise<boolean> => {
        const result = await window.api.browser.setLoginHintEnabled(enabled).catch(() => null)
        if (result?.ok === undefined) return false
        setLoginHintsEnabled(result.ok)
        return true
    }

    return {
        button: (
            <LoginImport
                open={open}
                setOpen={setOpen}
                currentUrl={tab?.url}
                onReload={tab ? () => void window.api.browser.history(tab.id, 'reload') : undefined}
                suggestionsEnabled={loginHintsEnabled}
                onToggleSuggestions={updateLoginHints}
                onClear={() => setClearedLoginPage(currentLoginPage.current)}
            />
        ),
        card: loginHintActive && loginHintsEnabled && tab && !loginHeld && tab.url !== 'about:blank'
            && clearedLoginPage !== loginPage && !closed.has(tab.id) && (
                <BrowserLoginSuggestion
                    key={tab.id}
                    tabId={tab.id}
                    url={tab.url}
                    loading={tab.loading}
                    hidden={open}
                    onClose={() => setClosed((previous) => new Map(previous).set(tab.id, new URL(tab.url).hostname))}
                />
            )
    }
}

function BrowserToolbar({ active, loginButton, tab, picking, sessions, onPick, onCancelPick, onNewTab }: {
    active: boolean
    loginButton: React.ReactNode
    tab: BrowserTab | null
    picking: boolean
    sessions: BrowserSessionChoice[]
    onPick: () => void
    onCancelPick: () => void
    onNewTab: () => void
}) {
    const [draft, setDraft] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [suggesting, setSuggesting] = useState(false)
    const [pickedUrl, setPickedUrl] = useState<string | null>(null)
    const suggestions = useAddressSuggestions(suggesting && !tab?.isPrivate, draft ?? '')
    const field = useRef<HTMLInputElement>(null)
    const blank = !tab || tab.url === 'about:blank'
    useEffect(() => {
        setDraft(null)
        setError(null)
        setSuggesting(false)
    }, [tab?.id])
    useEffect(() => setPickedUrl(null), [suggesting, draft])
    useEffect(() => {
        if (!active || !blank) return
        const timer = window.setTimeout(() => field.current?.focus(), 0)
        return () => window.clearTimeout(timer)
    }, [active, blank, tab?.id])

    const heldBy = tab?.inUse ?? null
    useEffect(() => {
        if (!heldBy) return
        setDraft(null)
        setSuggesting(false)
    }, [heldBy])
    const listed = suggesting && suggestions.rows.length > 0
    const picked = listed && pickedUrl !== null ? suggestions.rows.findIndex((row) => row.url === pickedUrl) : -1
    const go = async (address = draft ?? tab?.failedUrl ?? ''): Promise<void> => {
        if (heldBy) return
        setSuggesting(false)
        const typed = address
        const result = tab ? await window.api.browser.navigate(tab.id, typed) : await window.api.browser.open(typed)
        setError(result.error ?? null)
        if (!result.error) setDraft(null)
    }
    const busyWhy = heldBy ? `${heldBy.label} is using this tab — take it back first` : undefined
    const meta = tab && (tab.openedBy.kind !== 'person' || tab.tags.length > 0)
        ? [`by ${openerLabel(tab.openedBy)}`, ...tab.tags.map((tag) => `#${tag}`)].join(' · ')
        : ''
    const button = 'h-7 w-7 flex items-center justify-center rounded hover:bg-white/10 disabled:opacity-40 disabled:hover:bg-transparent shrink-0'
    return (
        <div className="relative shrink-0 border-b border-white/10" data-browser-toolbar>
            <div className="flex items-center gap-1.5 px-3.5 h-10">
                <button type="button" className={button} title={busyWhy ?? 'Back'} aria-label="Back" disabled={!tab?.canGoBack || Boolean(heldBy)} onClick={() => tab && void window.api.browser.history(tab.id, 'back')}>
                    <ArrowLeft size={14} className="text-gray-300" />
                </button>
                <button type="button" className={button} title={busyWhy ?? 'Forward'} aria-label="Forward" disabled={!tab?.canGoForward || Boolean(heldBy)} onClick={() => tab && void window.api.browser.history(tab.id, 'forward')}>
                    <ArrowRight size={14} className="text-gray-300" />
                </button>
                {tab?.loading ? (
                    <button type="button" className={button} title="Stop" aria-label="Stop" data-browser-stop disabled={Boolean(heldBy)} onClick={() => void window.api.browser.history(tab.id, 'stop')}>
                        <X size={14} className="text-gray-300" />
                    </button>
                ) : (
                    <button type="button" className={button} title={busyWhy ?? 'Reload'} aria-label="Reload" disabled={!tab || blank || Boolean(heldBy)} onClick={() => tab && void window.api.browser.history(tab.id, 'reload')}>
                        <RotateCw size={13} className="text-gray-300" />
                    </button>
                )}
                {tab?.isPrivate && (
                    <span data-browser-private-lock className="inline-flex items-center gap-1.5 text-xs font-medium text-violet-300" title="Private tab · No agent access">
                        <LockKeyhole size={14} />Private
                    </span>
                )}
                <form
                    className="relative flex-1 min-w-[110px]"
                    onSubmit={(event) => {
                        event.preventDefault()
                        void go(suggestions.rows[picked]?.url)
                    }}
                >
                    <input
                        ref={field}
                        data-browser-address
                        value={draft ?? tab?.failedUrl ?? (blank ? '' : tab?.url ?? '')}
                        readOnly={Boolean(heldBy)}
                        spellCheck={false}
                        placeholder="Type an address — localhost:5173, https://…"
                        aria-invalid={error ? true : undefined}
                        role="combobox"
                        aria-autocomplete="list"
                        aria-expanded={listed}
                        aria-controls={listed ? SUGGESTION_LIST_ID : undefined}
                        aria-activedescendant={picked >= 0 ? suggestionId(picked) : undefined}
                        onFocus={() => setSuggesting(!heldBy)}
                        onClick={() => setSuggesting(!heldBy)}
                        onBlur={() => setSuggesting(false)}
                        onChange={(event) => {
                            setDraft(event.target.value)
                            setPickedUrl(null)
                            setSuggesting(true)
                        }}
                        onKeyDown={(event) => {
                            if (event.nativeEvent.isComposing) return
                            if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !heldBy) {
                                event.preventDefault()
                                if (!listed) {
                                    setSuggesting(true)
                                    return
                                }
                                const last = suggestions.rows.length - 1
                                const next = event.key === 'ArrowDown' ? (picked >= last ? 0 : picked + 1) : (picked <= 0 ? last : picked - 1)
                                setPickedUrl(suggestions.rows[next].url)
                                return
                            }
                            if (event.key === 'Escape' && listed) {
                                setSuggesting(false)
                                // a blank tab with nothing typed: this Esc still leaves the page, as it did without the list
                                if (draft === null && blank) return
                                event.preventDefault()
                                event.stopPropagation()
                                return
                            }
                            if (event.key === 'Escape' && draft !== null) {
                                event.preventDefault()
                                event.stopPropagation()
                                setDraft(null)
                                setError(null)
                            }
                        }}
                        className={`w-full h-7 px-2 rounded bg-black/30 border text-xs text-gray-200 outline-none focus:border-blue-500/60 read-only:text-gray-400 ${error ? 'border-red-500/60' : 'border-white/10'}`}
                        title={busyWhy}
                    />
                    {listed && (
                        <AddressSuggestions
                            rows={suggestions.rows}
                            picked={picked}
                            hasHistory={suggestions.hasHistory}
                            onHover={(row) => setPickedUrl(row.url)}
                            onChoose={(row) => void go(row.url)}
                            onClear={suggestions.clear}
                        />
                    )}
                </form>
                {tab && Math.abs(tab.zoom - 1) > 0.001 && (
                    <button
                        type="button"
                        data-browser-zoom={tab.zoom}
                        onClick={() => void window.api.browser.zoom(tab.id, 1)}
                        className="h-7 px-2 rounded text-[11px] tabular-nums text-gray-300 border border-white/10 hover:bg-white/10 shrink-0"
                        title="Page zoom — click for 100% (⌘0). ⌘+ and ⌘- step it; ⌘ or a pinch on the page zooms too."
                        aria-label={`Zoom ${Math.round(tab.zoom * 100)}% — reset to 100%`}
                    >
                        {Math.round(tab.zoom * 100)}%
                    </button>
                )}
                {meta && <span className="hidden lg:inline text-[11px] text-gray-400 truncate max-w-[160px] shrink-0" data-browser-tab-meta title={meta}>{meta}</span>}
                {!tab?.isPrivate && <>
                    <label className="flex items-center gap-1 shrink-0 text-[11px] text-gray-400" title="Picks from this tab go to this session first, and its agent may drive the tab">
                        <span className="shrink-0">For</span>
                        <select
                            data-browser-session
                            disabled={!tab || Boolean(heldBy)}
                            value={tab?.sessionId ?? ''}
                            onChange={(event) => tab && void window.api.browser.assign(tab.id, event.target.value || null)}
                            className="h-7 w-[112px] min-[1100px]:w-[140px] rounded bg-black/30 border border-white/10 text-xs text-gray-300 px-1"
                        >
                            <option value="">No session</option>
                            {tab?.sessionId && !sessions.some((entry) => entry.id === tab.sessionId) && <option value={tab.sessionId}>{tab.sessionId.slice(0, 8)}</option>}
                            {sessions.map((entry) => (
                                <option key={entry.id} value={entry.id}>{entry.name}</option>
                            ))}
                        </select>
                    </label>
                    {loginButton}
                    <button
                        type="button"
                        data-browser-pick
                        disabled={!tab || !tab.url.startsWith('http') || (Boolean(heldBy) && !picking)}
                        onClick={picking ? onCancelPick : onPick}
                        className={`h-7 px-2 flex items-center gap-1 rounded text-xs shrink-0 disabled:opacity-40 ${picking ? 'bg-amber-500/30 text-amber-200' : 'hover:bg-white/10 text-gray-300'}`}
                        title={!tab || !tab.url.startsWith('http') ? 'Open a web page first' : busyWhy ?? 'Point at an element: copy it, or put it in a session\'s input box'}
                        aria-label={picking ? 'Cancel pick' : 'Pick an element'}
                    >
                        <Crosshair size={13} />
                        <span className="hidden min-[1100px]:inline">{picking ? 'Cancel' : 'Pick'}</span>
                    </button>
                </>}
                <BrowserExtensions key={active ? tab?.id : undefined} privateTabId={active && tab?.isPrivate ? tab.id : undefined} />
                <button type="button" className={button} title="New tab" aria-label="New tab" data-browser-new-tab onClick={onNewTab}>
                    <Plus size={14} className="text-gray-300" />
                </button>
            </div>
            {error && !heldBy && (
                <p className="absolute left-3.5 top-full mt-1 z-20 max-w-[min(560px,calc(100%-28px))] px-2 py-1 rounded bg-[#1b1d24] border border-red-500/40 text-[11px] text-red-300 shadow-lg" data-browser-address-error>{error}</p>
            )}
            {heldBy && tab && (
                <div className="absolute left-0 right-0 top-full z-20 flex items-center gap-2 px-3.5 h-8 bg-[#2a2214]/95 border-b border-amber-500/30 text-xs text-amber-200 shadow-md" data-browser-in-use-strip>
                    <Bot size={13} className="shrink-0" />
                    <span className="truncate">
                        <b className="font-medium">{heldBy.label}</b> is using this tab{heldBy.cdp ? ' over CDP' : ''} — other sessions wait.
                    </span>
                    <button
                        type="button"
                        data-browser-take-back
                        className="ml-auto shrink-0 h-6 px-2 rounded border border-amber-400/40 text-amber-100 hover:bg-amber-500/20"
                        onClick={() => void window.api.browser.release(tab.id)}
                    >
                        Take it back
                    </button>
                </div>
            )}
            <div className={`h-0.5 ${tab?.loading ? 'bg-blue-400/70' : 'bg-transparent'}`} data-browser-loading={tab?.loading ? 'true' : undefined} aria-hidden />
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
        partition: tab.isPrivate ? PRIVATE_BROWSER_PARTITION : BROWSER_PARTITION,
        'data-feedback-kit': tab.isPrivate ? 'private' : undefined,
        'data-feedback-private': tab.isPrivate ? '' : undefined,
        allowpopups: 'true',
        'data-browser-webview': tab.id,
        // Orca browser-client-page-paint-retention: Chromium composites only a sized, onscreen guest — a tab an agent is using
        // stays drawn at opacity 0 (clicks pass through) so its captures and input work; others are hidden
        style: {
            position: 'absolute', inset: 0, width: '100%', height: '100%',
            // a guest is transparent: a page that sets no background would draw on the app's dark one, not a browser's white
            background: tab.url === 'about:blank' ? 'transparent' : '#ffffff',
            visibility: visible || retained ? 'visible' : 'hidden',
            opacity: visible ? 1 : 0,
            pointerEvents: visible ? 'auto' : 'none'
        }
    })
}

function EmptyBrowser({ isPrivate }: { isPrivate?: boolean }) {
    if (isPrivate) return (
        <div data-browser-empty className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm text-gray-400">
            <LockKeyhole size={26} className="text-violet-300" />
            <p className="text-gray-200 font-medium">Private tab</p>
            <p className="text-xs">Only you and enabled extensions can use this tab. Site data stays on this Mac.</p>
        </div>
    )
    return (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-gray-500 text-sm" data-browser-empty>
            <Globe size={28} className="text-gray-600" />
            <p className="text-gray-400">Type an address above — <span className="font-mono text-gray-300">localhost:5173</span> or a site.</p>
            <p className="text-xs text-gray-500">Its own cookies, separate from the app and from Chrome. Logins brings yours over.</p>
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
    const [copied, setCopied] = useState<'done' | 'failed' | null>(null)
    const copy = async (): Promise<void> => {
        try {
            await navigator.clipboard.writeText(pickMessage(pick, comment))
            setCopied('done')
        } catch {
            setCopied('failed')
        }
        window.setTimeout(() => setCopied(null), 1500)
    }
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
                onKeyDown={(event) => {
                    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && sessionId) {
                        event.preventDefault()
                        onInsert(sessionId, comment)
                    }
                }}
                rows={3}
                placeholder="What should change here?"
                className="w-full rounded bg-black/30 border border-white/10 text-sm text-gray-200 p-2 outline-none focus:border-blue-500/60 resize-none"
            />
            <p className="text-[11px] text-gray-500" data-browser-pick-summary>
                Goes with it: the page address, the element's size and colours{pick.screenshotPath ? ', and a screenshot of it' : ''}.
            </p>
            <div className="flex items-center gap-2">
                <span className="text-[11px] text-gray-400 shrink-0">Send to</span>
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
                    data-browser-pick-copy
                    data-copied={copied ?? undefined}
                    onClick={() => void copy()}
                    className="h-7 px-3 flex items-center gap-1 rounded text-xs text-gray-200 border border-white/15 hover:bg-white/10"
                    title="Copy the element and your comment as text, to paste anywhere"
                >
                    {copied === 'done' ? <Check size={12} className="text-emerald-300" /> : <Copy size={12} />}
                    {copied === 'done' ? 'Copied' : copied === 'failed' ? 'Copy failed' : 'Copy'}
                </button>
                <button
                    type="button"
                    data-browser-pick-insert
                    disabled={!sessionId}
                    onClick={() => onInsert(sessionId, comment)}
                    className="h-7 px-3 rounded text-xs bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-40"
                    title="Puts it in the session's input box — you press Enter there (⌘↩ here)"
                >
                    Put in input box
                </button>
            </div>
        </div>
    )
}
