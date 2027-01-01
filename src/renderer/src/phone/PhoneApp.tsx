import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Bell, CalendarClock, Gauge, Layers, MessageSquareWarning, MoreHorizontal, Star } from 'lucide-react'
import type { PhoneDockItem, PhoneMac, PhoneMe, PhoneSession, PhoneSessionsResponse } from '../../../shared/phone'
import { getMe, getSessions, PhoneApiError } from './api'
import { candidateFallbackMacs, clearOfflineSelfRetry, fallbackTargetUrl, pickFirstReachableMac, probeMacImage, readStoredPhoneMacs, writeStoredPhoneMacs } from './macFallback'
import { badgeText } from '../components/Inbox/inboxFormat'
import { DropletPill } from './DropletPill'
import { dropletFor, nextSeen, waitingElsewhere, type Droplet, type SeenState } from './droplets'
import { PairScreen } from './PairScreen'
import { isOnWorkCard, PhoneWorkPanel } from './PhoneWorkPanel'
import { PhoneMapPanel } from './PhoneMapPanel'
import { afterHistoryBack } from './afterHistoryBack'
import { afterMemoStep, isListMemoEntry, isMemoEntry } from './usePhoneMemoEntry'
import { useForgetEndedAttachments } from './useForgetEndedAttachments'
import { PhoneInboxPanel } from './PhoneInboxPanel'
import { isJobsEntry, jobOfEntry, JOBS_ENTRY, PhoneJobsPanel } from './PhoneJobsPanel'
import { PhoneTabBar, type PhoneTab } from './PhoneTabBar'
import { keepLayout, readLayout, type ListLayout } from './phoneListLayout'
import { PhoneDockPanel } from './PhoneDockPanel'
import { PhoneDocPanel } from './PhoneDocPanel'
import { PhoneFilePanel, type PhoneDockDocTarget, type PhoneFileTarget } from './PhoneFilePanel'
import { openPhoneFeedback, phoneFeedbackConfigured, PhoneFeedback } from './feedback/PhoneFeedback'
import { PhoneSettingsMenu } from './PhoneSettingsMenu'
import { PhoneUsagePanel } from './PhoneUsagePanel'
import { isStarsEntry, PhoneStarredPanel, starOfEntry, STARS_ENTRY } from './PhoneStarredPanel'
import { HandoffNoticeToast } from '../components/ChatView/HandoffNoticeToast'
import { parseSessionLink } from '../utils/sessionLink'
import { setSessionCatalog } from '../utils/sessionMentions'
import { drawnState, type Workspace } from '../../../shared/types'
import { usePhoneChatSettings } from './phoneChatSettings'
import { botsWereListed } from './usePhoneBotPress'
import type { ChatPreferences } from '../../../shared/conversation'
import { phoneFeedbackAvailable } from './feedbackGate'
import { SessionList } from './SessionList'
import { opensAsDocument, SessionScreen, type SessionLens } from './SessionScreen'
import { reconnectDelay } from './usePhoneTerminal'

/**
 * The phone page: who am I → the session list → one session (Chat | Terminal).
 * Under 768px the list is a drawer (☰, or a swipe from the left edge); wider, it stays
 * beside the session as the Mac's sidebar does. The open session and view live in the
 * address (`?session=…&view=chat`), which is what an alert opens.
 */

const WIDE = '(min-width: 768px)'
const LIST_POLL_MS = 3000
const WORK_FIRST_CHECK_MS = 400
const EDGE_PX = 24
const SWIPE_PX = 60
const LENS_KEY = 'phone-session-lens'
/** the app icon the phone server already serves for the home screen (phone.html apple-touch-icon) */
const APP_LOGO = '/phone/icon-180.png'

/** `history.state` of the entry opening the Dock panel pushed: ✕ can go back to where it was instead of adding one. */
const DOCK_PANEL_ENTRY = 'phone-dock-panel'
/**
 * The entry a Dock row's document pushed: the same address, as a chat's file does, so no path enters the history. Not
 * DOCK_PANEL_ENTRY: a page in the frame can keep Back from reaching the panel's own entry, and ✕ must not go "back" to it.
 */
const DOCK_DOC_ENTRY = 'phone-dock-doc'
/** The entry opening the usage view pushed (same address): Back closes the view, as it closes the Dock and a file. */
const USAGE_ENTRY = 'phone-usage'
/**
 * The entry opening Work (the Board until 2026-12-29) pushed (same address). Unlike Usage, it is open whenever this entry is the
 * current one: a row tapped pushes the session after it, and Back lands here again with Work open.
 */
const BOARD_ENTRY = 'phone-board'
const MAP_ENTRY = 'phone-map'
/** The inbox, Autocron and the starred messages, each open while its entry is the current one, as the Board is: Back from a session opened there lands on it again. */
const WORK_ENTRIES = { inbox: 'phone-inbox', jobs: JOBS_ENTRY, stars: STARS_ENTRY } as const
type WorkPanel = keyof typeof WORK_ENTRIES
const workPanelOf = (state: unknown): WorkPanel | null => (state === WORK_ENTRIES.inbox ? 'inbox' : isJobsEntry(state) ? 'jobs' : isStarsEntry(state) ? 'stars' : null)
/** One job or one star: an entry of its own on its list's. */
const isItemEntry = (state: unknown): boolean => jobOfEntry(state) !== null || starOfEntry(state) !== null
/**
 * The entry the session's Related sheet pushed (same address). On a wide screen the list stays tappable beside the
 * sheet, so Board, Dock, Usage or a row can be opened over it: each takes this entry's place, as they take one
 * another's — only the last one is drawn and one ✕ goes back (Codex review, r3-pr4).
 */
const RELATED_ENTRY = 'phone-related'
/** entries one of these views pushed: the next view opened takes its place instead of adding one */
const isViewEntry = (state: unknown): boolean => state === USAGE_ENTRY || state === BOARD_ENTRY || state === MAP_ENTRY || workPanelOf(state) !== null || state === DOCK_PANEL_ENTRY || state === RELATED_ENTRY || isMemoEntry(state)

function addressOf(sessionId: string | null, view: SessionLens | null): string {
    const params = new URLSearchParams()
    if (sessionId) params.set('session', sessionId)
    if (sessionId && view) params.set('view', view)
    return params.toString() ? `/?${params}` : '/'
}

function readRoute(): { sessionId: string | null; view: SessionLens | null; dockPanel: boolean } {
    const params = new URLSearchParams(window.location.search)
    const view = params.get('view')
    return { sessionId: params.get('session'), view: view === 'chat' || view === 'terminal' ? view : null, dockPanel: params.get('panel') === 'dock' }
}

function addressWithDockPanel(open: boolean): string {
    const params = new URLSearchParams(window.location.search)
    if (open) params.set('panel', 'dock')
    else params.delete('panel')
    return params.toString() ? `/?${params}` : '/'
}

function rememberedLens(sessionId: string): SessionLens | null {
    try {
        const saved = JSON.parse(window.localStorage.getItem(LENS_KEY) ?? '{}') as Record<string, SessionLens>
        return saved[sessionId] ?? null
    } catch {
        return null
    }
}

function rememberLens(sessionId: string, lens: SessionLens): void {
    try {
        const saved = JSON.parse(window.localStorage.getItem(LENS_KEY) ?? '{}') as Record<string, SessionLens>
        saved[sessionId] = lens
        window.localStorage.setItem(LENS_KEY, JSON.stringify(saved))
    } catch {
        // not remembered
    }
}

function useWide(): boolean {
    const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches)
    useEffect(() => {
        const query = window.matchMedia(WIDE)
        const change = (): void => setWide(query.matches)
        query.addEventListener('change', change)
        return () => query.removeEventListener('change', change)
    }, [])
    return wide
}

/** Away from the page this long counts as coming back (the phone slept, another app was in front). */
const AWAY_MS = 5_000
/** «Refreshing…» stays at least this long — a blink would not be read. */
const REFRESH_MIN_MS = 600
/** connecting usually takes a blink; past this the screen says the Mac may be busy (fb-1112) */
const SLOW_CONNECT_MS = 4_000
const FALLBACK_RECHECK_MS = 10_000

function MacFallbackBanner({ currentMacName, nextMac }: { currentMacName: string; nextMac: PhoneMac }) {
    const href = fallbackTargetUrl(nextMac.url, window.location.search)
    return (
        <div className="phone-mac-fallback" data-testid="phone-mac-fallback-banner" role="status">
            <span className="phone-mac-fallback-text">{currentMacName} doesn&apos;t answer —</span>
            <a className="phone-mac-fallback-link" data-testid="phone-open-next-mac" href={href}>
                Open {nextMac.name}
            </a>
        </div>
    )
}

export function PhoneApp() {
    const [me, setMe] = useState<PhoneMe | null>(null)
    // still connecting after a while: say the Mac may be busy rather than only waiting (fb-1112)
    const [connectSlow, setConnectSlow] = useState(false)
    const connected = me !== null
    useEffect(() => {
        if (connected) return
        const timer = window.setTimeout(() => setConnectSlow(true), SLOW_CONNECT_MS)
        return () => window.clearTimeout(timer)
    }, [connected])
    const [list, setData] = useState<PhoneSessionsResponse | null>(null)
    const data = useMemo(() => list && { ...list, sessions: list.sessions.map((s) => ({ ...s, state: drawnState(s.state, s.agentsRun) })) }, [list])
    // List reads can cross: a poll that left before a pin or a folder move can land after the read that followed it
    // and put the row back where it was for a poll's length. Each read takes a number as it leaves; one that comes
    // back older than the list already shown is dropped (phone-gap ②, independent review).
    const listSeq = useRef(0)
    const shownSeq = useRef(0)
    // the box paints a picked `@` session — name and link — blue by its name (a9ed0f1c, mentionNameFor): on the Mac
    // App fills that catalog from its state; here the list's rows are the sessions the phone knows by name
    useEffect(() => {
        const sessions = (data?.sessions ?? []).map(({ id, name }) => ({ id, name }))
        // mentionNameFor reads only the sessions' ids and names
        setSessionCatalog({ workspaces: [{ sessions } as unknown as Workspace], relations: [] })
    }, [data])
    useForgetEndedAttachments(data?.sessions)
    const [route, setRoute] = useState(readRoute)
    const [drawer, setDrawer] = useState(() => isListMemoEntry(window.history.state))
    /** the usage view (3b4efdfc): over everything but the drawer is closed first */
    const [usageOpen, setUsageOpen] = useState(false)
    const [relatedOpen, setRelatedOpen] = useState(false)
    /** Work: open exactly while BOARD_ENTRY is the current history entry */
    const [boardOpen, setBoardOpen] = useState(() => window.history.state === BOARD_ENTRY)
    const [mapOpen, setMapOpen] = useState(() => window.history.state === MAP_ENTRY)
    const [workPanel, setWorkPanel] = useState<WorkPanel | null>(() => workPanelOf(window.history.state))
    const [listMore, setListMore] = useState(false)
    const listMoreRoot = useRef<HTMLDivElement>(null)
    useEffect(() => {
        if (!listMore) return
        const close = (event: PointerEvent): void => {
            if (!listMoreRoot.current?.contains(event.target as Node)) setListMore(false)
        }
        document.addEventListener('pointerdown', close)
        return () => document.removeEventListener('pointerdown', close)
    }, [listMore])
    const lastSessionId = useRef<string | null>(null)
    const [layout, setLayoutState] = useState<ListLayout>(readLayout)
    const setLayout = useCallback((next: ListLayout) => {
        setLayoutState(next)
        keepLayout(next)
    }, [])
    /** what a Dock row opened, over the panel: its document, or a file that document's link led to */
    const [dockFile, setDockFile] = useState<PhoneDockDocTarget | PhoneFileTarget | null>(null)
    const [offline, setOffline] = useState(false)
    const [fallbackMac, setFallbackMac] = useState<PhoneMac | null>(null)
    /** back on the page after a while away: the list and chat are being read again (e05bf978) */
    const [refreshing, setRefreshing] = useState(false)
    const refreshTicket = useRef(0)
    const wide = useWide()
    const session = data?.sessions.find((s) => s.id === route.sessionId) ?? null
    const showList = wide || !session || drawer
    const requestBots = showList && (wide || !route.sessionId || !!data) && !boardOpen && !mapOpen && !workPanel && !usageOpen && !route.dockPanel
    const readList = useCallback(async (): Promise<PhoneSessionsResponse | null> => {
        const seq = ++listSeq.current
        const next = await getSessions({ remoteBots: requestBots && document.visibilityState === 'visible', work: boardOpen })
        if (seq < shownSeq.current) return null
        shownSeq.current = seq
        return next
    }, [requestBots, boardOpen])
    const chatSettings = usePhoneChatSettings()
    const edge = useRef<{ x: number; y: number } | null>(null)
    const [droplet, setDroplet] = useState<Droplet | null>(null)
    const seen = useRef<Map<string, SeenState> | null>(null)
    const openIdRef = useRef<string | null>(route.sessionId)
    openIdRef.current = route.sessionId
    // turned off with a banner up: it goes, and does not come back when turned on again
    useEffect(() => {
        if (!chatSettings.alerts) setDroplet(null)
    }, [chatSettings.alerts])
    const alertsRef = useRef(chatSettings.alerts)
    alertsRef.current = chatSettings.alerts
    // Another session asked or finished a long turn while this page is open. Judged once the list is drawn: a card of
    // Work that has just come up on the screen says it already, one scrolled or searched away does not.
    useLayoutEffect(() => {
        if (!list) return
        const now = Date.now()
        const news = dropletFor(seen.current, list.sessions, openIdRef.current, now, isOnWorkCard)
        seen.current = nextSeen(seen.current, list.sessions, now)
        if (news && alertsRef.current) setDroplet(news)
        else setDroplet((shown) => (shown && isOnWorkCard(shown) ? null : shown))
    }, [list, boardOpen])

    useEffect(() => botsWereListed(data?.bots), [data])

    const [storedMacs, setStoredMacs] = useState(() => readStoredPhoneMacs(window.localStorage))
    const rememberMacs = useCallback((next: PhoneMe) => {
        // a device that lost access forgets where else to go; an empty list the Mac sends is the person's choice
        if (next.access !== 'full') writeStoredPhoneMacs(window.localStorage, null, [])
        else if (Array.isArray(next.macs)) writeStoredPhoneMacs(window.localStorage, next.macName ?? null, next.macs)
        else return
        setStoredMacs(readStoredPhoneMacs(window.localStorage))
    }, [])

    const access = useRef<string | null>(null)
    const takeMe = useCallback((next: PhoneMe): void => {
        const nextAccess = next.access === 'full' ? next.role : next.access
        if (access.current !== null && access.current !== nextAccess) {
            // read under the access it had: that list goes, and so do the answers still on the way
            shownSeq.current = ++listSeq.current
            setData(null)
        }
        access.current = nextAccess
        setMe(next)
    }, [])
    const loadMe = useCallback(() => {
        getMe()
            .then((next) => {
                takeMe(next)
                setOffline(false)
                clearOfflineSelfRetry(window.sessionStorage)
                rememberMacs(next)
            })
            .catch(() => setOffline(true))
    }, [rememberMacs, takeMe])
    useEffect(loadMe, [loadMe])

    const currentMacName = (me?.access === 'full' && me.macName) || storedMacs.currentName || 'This Mac'
    const knownMacs = me?.access === 'full' && Array.isArray(me.macs) ? me.macs : storedMacs.macs
    const knownMacsKey = knownMacs.map((m) => `${m.url}|${m.name}`).join('\n')

    useEffect(() => {
        if (!offline) {
            setFallbackMac(null)
            return
        }
        const candidates = candidateFallbackMacs(knownMacs, window.location.origin)
        if (candidates.length === 0) {
            setFallbackMac(null)
            return
        }
        let cancelled = false
        let probing = false
        const check = (): void => {
            if (cancelled || probing || document.visibilityState !== 'visible') return
            probing = true
            void pickFirstReachableMac(candidates, (mac) => probeMacImage(mac.url))
                .then((found) => {
                    if (!cancelled) setFallbackMac(found)
                })
                .finally(() => {
                    probing = false
                })
        }
        check()
        const timer = window.setInterval(check, FALLBACK_RECHECK_MS)
        document.addEventListener('visibilitychange', check)
        window.addEventListener('online', check)
        return () => {
            cancelled = true
            window.clearInterval(timer)
            document.removeEventListener('visibilitychange', check)
            window.removeEventListener('online', check)
        }
    }, [offline, knownMacsKey])

    // The first /me failed (the Mac asleep, the phone between networks): try again on a growing wait,
    // and at once when the page or the network comes back — the same rule as the terminal's socket
    // (ovis src/lib/ws.ts). A page that never got /me also never starts the list polling below.
    const unreachable = offline && !me
    useEffect(() => {
        if (!unreachable) return
        let retries = 0
        let timer: number | null = null
        const schedule = (): void => {
            timer = window.setTimeout(() => {
                timer = null
                if (document.visibilityState === 'visible') loadMe()
                retries++
                schedule()
            }, reconnectDelay(retries + 2))
        }
        const now = (): void => {
            if (document.visibilityState === 'visible') loadMe()
        }
        schedule()
        document.addEventListener('visibilitychange', now)
        window.addEventListener('online', now)
        window.addEventListener('pageshow', now)
        return () => {
            if (timer !== null) window.clearTimeout(timer)
            document.removeEventListener('visibilitychange', now)
            window.removeEventListener('online', now)
            window.removeEventListener('pageshow', now)
        }
    }, [unreachable, loadMe])

    // the list, every few seconds while the page is in front
    useEffect(() => {
        if (me?.access !== 'full') return
        let stopped = false
        let first = true
        let check: number | undefined
        const load = (): void => {
            if (document.visibilityState !== 'visible') return
            readList()
                .then((next) => {
                    if (next && !stopped) {
                        if (first && next.work?.checking) check = window.setTimeout(load, WORK_FIRST_CHECK_MS)
                        first = false
                        setData(next)
                        setOffline(false)
                        if (next.chatSettingsRev !== undefined && next.chatSettingsRev !== me.chatSettingsRev) loadMe()
                    }
                })
                .catch((error) => {
                    if (stopped) return
                    if (error instanceof PhoneApiError && (error.status === 401 || error.status === 403)) loadMe()
                    else setOffline(true)
                })
        }
        load()
        const timer = window.setInterval(load, LIST_POLL_MS)
        document.addEventListener('visibilitychange', load)
        return () => {
            stopped = true
            window.clearTimeout(check)
            window.clearInterval(timer)
            document.removeEventListener('visibilitychange', load)
        }
    }, [me, loadMe, readList])

    // Back after a while away: say so until the list is read again, so the old screen is not taken
    // for the current one (e05bf978 · 24ab5ab1). The chat reads itself again on its own (phoneChatTransport).
    useEffect(() => {
        if (me?.access !== 'full') return
        let hiddenAt: number | null = null
        let stopped = false
        const visibility = (event?: Event): void => {
            if (document.visibilityState === 'hidden') {
                hiddenAt ??= Date.now()
                return
            }
            const away = (hiddenAt !== null && Date.now() - hiddenAt >= AWAY_MS) || (event as PageTransitionEvent | undefined)?.persisted === true
            hiddenAt = null
            if (!away) return
            setRefreshing(true)
            const ticket = ++refreshTicket.current
            const shown = Date.now()
            void getMe()
                .then((next) => {
                    if (stopped) return
                    takeMe(next)
                    rememberMacs(next)
                })
                .catch(() => undefined)
            readList()
                .then((next) => {
                    if (stopped || !next) return
                    setData(next)
                    setOffline(false)
                })
                .catch(() => {
                    if (!stopped) setOffline(true)
                })
                // long enough to be seen, not a flicker
                .finally(() =>
                    window.setTimeout(() => {
                        if (ticket === refreshTicket.current) setRefreshing(false)
                    }, Math.max(0, REFRESH_MIN_MS - (Date.now() - shown)))
                )
        }
        document.addEventListener('visibilitychange', visibility)
        window.addEventListener('pageshow', visibility)
        return () => {
            stopped = true
            document.removeEventListener('visibilitychange', visibility)
            window.removeEventListener('pageshow', visibility)
        }
    }, [me, readList])

    const lensUnderListMemo = useRef<{ sessionId: string; view: SessionLens } | null>(null)
    const forgetLensUnderMemo = useCallback((sessionId: string | null) => {
        if (lensUnderListMemo.current?.sessionId === sessionId) lensUnderListMemo.current = null
    }, [])
    const navigate = useCallback((sessionId: string | null, view: SessionLens | null, replace = false) => afterMemoStep(() => {
        forgetLensUnderMemo(sessionId)
        const url = addressOf(sessionId, view)
        if (replace || isMemoEntry(window.history.state)) window.history.replaceState(null, '', url)
        else window.history.pushState(null, '', url)
        setRoute({ sessionId, view, dockPanel: false })
        setBoardOpen(false)
        setMapOpen(false)
        setWorkPanel(null)
        setRelatedOpen(false)
    }), [forgetLensUnderMemo])

    const showLens = useCallback((sessionId: string, view: SessionLens) => {
        if (!isListMemoEntry(window.history.state)) return navigate(sessionId, view, true)
        lensUnderListMemo.current = { sessionId, view }
        window.history.replaceState(window.history.state, '', addressOf(sessionId, view))
        setRoute({ sessionId, view, dockPanel: false })
    }, [navigate])

    /** A view opened over one job or one star takes the place of the panel, which is two entries deep there: the item's comes off first. */
    const overItem = useCallback((show: () => void) => afterMemoStep(() => {
        if (!isItemEntry(window.history.state)) return show()
        afterHistoryBack(show)
        window.history.back()
    }), [])

    const overMemo = useCallback((show: () => void) => {
        if (!isMemoEntry(window.history.state)) return show()
        window.history.replaceState(null, '', window.location.href)
        afterHistoryBack(show)
        window.history.back()
    }, [])

    const openDockPanel = useCallback(() => overItem(() => {
        setDrawer(false)
        // on a wide screen the list stays tappable under an open panel: a second entry would make ✕ take two presses
        if (readRoute().dockPanel) return
        setUsageOpen(false)
        setBoardOpen(false)
        setMapOpen(false)
        setWorkPanel(null)
        setRelatedOpen(false)
        // over the usage view, the Board or the Related sheet, the Dock takes its entry's place: ✕ then returns to where that was opened
        if (isViewEntry(window.history.state)) window.history.replaceState(DOCK_PANEL_ENTRY, '', addressWithDockPanel(true))
        else window.history.pushState(DOCK_PANEL_ENTRY, '', addressWithDockPanel(true))
        setRoute(readRoute())
    }), [overItem])

    const closeDockPanel = useCallback(() => {
        if (window.history.state === DOCK_PANEL_ENTRY) {
            // popstate reads the route again
            window.history.back()
            return
        }
        // reloaded at the panel's address: there is no entry of ours behind it
        window.history.replaceState(null, '', addressWithDockPanel(false))
        setRoute(readRoute())
    }, [])

    const openDockDoc = useCallback((item: PhoneDockItem) => {
        window.history.pushState(DOCK_DOC_ENTRY, '', window.location.href)
        setDockFile({ dock: item.key, title: item.title, sessionId: item.session?.id ?? null })
    }, [])
    // a page in the frame can add history of its own, and Back would walk through that first: this closes at once
    const closeDockFile = useCallback(() => {
        setDockFile(null)
        window.history.back()
    }, [])
    const openDockFileLink = useCallback((sessionId: string, path: string) => setDockFile({ sessionId, path }), [])
    const dockFileOpen = dockFile !== null
    useEffect(() => {
        if (!dockFileOpen) return
        const pop = (): void => setDockFile(null)
        window.addEventListener('popstate', pop)
        return () => window.removeEventListener('popstate', pop)
    }, [dockFileOpen])
    // an alert moved the page on: the document does not come back with it
    useEffect(() => {
        if (!route.dockPanel) setDockFile(null)
    }, [route.dockPanel])

    useEffect(() => {
        const pop = (): void => {
            const switched = lensUnderListMemo.current
            if (switched && window.history.state === null && readRoute().sessionId === switched.sessionId) {
                lensUnderListMemo.current = null
                window.history.replaceState(null, '', addressOf(switched.sessionId, switched.view))
            }
            setRoute(readRoute())
            setBoardOpen(window.history.state === BOARD_ENTRY)
            setMapOpen(window.history.state === MAP_ENTRY)
            setWorkPanel(workPanelOf(window.history.state))
            if (isListMemoEntry(window.history.state)) setDrawer(true)
        }
        window.addEventListener('popstate', pop)
        // an alert tapped while this page is open (sw.js posts where to go)
        const fromWorker = (event: MessageEvent): void => {
            const message = event.data as { type?: string; url?: string } | null
            if (message?.type === 'open' && message.url?.startsWith('/')) {
                if (isMemoEntry(window.history.state)) window.history.replaceState(null, '', message.url)
                else window.history.pushState(null, '', message.url)
                forgetLensUnderMemo(readRoute().sessionId)
                setRoute(readRoute())
                setBoardOpen(false)
        setMapOpen(false)
        setWorkPanel(null)
                setRelatedOpen(false)
            }
        }
        navigator.serviceWorker?.addEventListener('message', fromWorker)
        return () => {
            window.removeEventListener('popstate', pop)
            navigator.serviceWorker?.removeEventListener('message', fromWorker)
        }
    }, [forgetLensUnderMemo])

    const openUsage = useCallback(() => overItem(() => {
        setDrawer(false)
        // on a wide screen the list stays tappable under the view: a second entry would make ✕ take two presses
        if (window.history.state === USAGE_ENTRY) return
        // over the Board, the Dock or the Related sheet, usage takes that entry's place, as the Dock does. The address
        // drops `panel=dock` whichever way: left in, the route keeps the Dock drawn over usage (Codex review, r3-pr3)
        if (isViewEntry(window.history.state)) window.history.replaceState(USAGE_ENTRY, '', addressWithDockPanel(false))
        else window.history.pushState(USAGE_ENTRY, '', addressWithDockPanel(false))
        setRoute(readRoute())
        setBoardOpen(false)
        setMapOpen(false)
        setWorkPanel(null)
        setRelatedOpen(false)
        setUsageOpen(true)
    }), [overItem])
    const closeUsage = useCallback(() => {
        setUsageOpen(false)
        // ✕ takes back the entry opening it pushed, so the next Back leaves the page where it was
        if (window.history.state === USAGE_ENTRY) window.history.back()
    }, [])
    useEffect(() => {
        if (!usageOpen) return
        // Back onto the usage entry itself (from a page opened over it) keeps the view open
        const pop = (): void => {
            if (window.history.state !== USAGE_ENTRY) setUsageOpen(false)
        }
        window.addEventListener('popstate', pop)
        return () => window.removeEventListener('popstate', pop)
    }, [usageOpen])

    const openBoard = useCallback(() => overItem(() => {
        setDrawer(false)
        // on a wide screen the list stays tappable under the Board: a second entry would make ✕ take two presses
        if (window.history.state === BOARD_ENTRY) {
            setBoardOpen(true)
            return
        }
        setUsageOpen(false)
        setRelatedOpen(false)
        setMapOpen(false)
        setWorkPanel(null)
        // over usage, the Dock or the Related sheet, the Board takes that entry's place: ✕ then returns to where it was
        // opened. The address never keeps `panel=dock` — the route would draw the Dock over the Board (Codex review, r3-pr3)
        if (isViewEntry(window.history.state)) window.history.replaceState(BOARD_ENTRY, '', addressWithDockPanel(false))
        else window.history.pushState(BOARD_ENTRY, '', addressWithDockPanel(false))
        setRoute(readRoute())
        setBoardOpen(true)
    }), [overItem])
    const closeBoard = useCallback(() => {
        setBoardOpen(false)
        setMapOpen(false)
        setWorkPanel(null)
        // ✕ takes back the entry opening it pushed, so the next Back leaves the page where it was
        if (window.history.state === BOARD_ENTRY) window.history.back()
    }, [])

    const openMap = useCallback(() => overItem(() => {
        setDrawer(false)
        if (window.history.state === MAP_ENTRY) {
            setMapOpen(true)
            return
        }
        setUsageOpen(false)
        setRelatedOpen(false)
        setBoardOpen(false)
        setWorkPanel(null)
        if (isViewEntry(window.history.state)) window.history.replaceState(MAP_ENTRY, '', addressWithDockPanel(false))
        else window.history.pushState(MAP_ENTRY, '', addressWithDockPanel(false))
        setRoute(readRoute())
        setMapOpen(true)
    }), [overItem])
    const closeMap = useCallback(() => {
        setMapOpen(false)
        setWorkPanel(null)
        if (window.history.state === MAP_ENTRY) window.history.back()
    }, [])

    const openWorkPanel = useCallback((panel: WorkPanel) => overItem(() => {
        setDrawer(false)
        setUsageOpen(false)
        setRelatedOpen(false)
        setBoardOpen(false)
        setMapOpen(false)
        if (workPanelOf(window.history.state) !== panel) {
            if (isViewEntry(window.history.state)) window.history.replaceState(WORK_ENTRIES[panel], '', addressWithDockPanel(false))
            else window.history.pushState(WORK_ENTRIES[panel], '', addressWithDockPanel(false))
        }
        setRoute(readRoute())
        setWorkPanel(panel)
    }), [overItem])
    const closeWorkPanel = useCallback(() => {
        setWorkPanel(null)
        if (workPanelOf(window.history.state) !== null) window.history.go(isItemEntry(window.history.state) ? -2 : -1)
    }, [])

    // the session's Related sheet: drawn by SessionScreen, its entry kept here with the panels' (see RELATED_ENTRY)
    const openRelated = useCallback(() => {
        if (window.history.state === RELATED_ENTRY) {
            setRelatedOpen(true)
            return
        }
        setUsageOpen(false)
        setBoardOpen(false)
        setMapOpen(false)
        setWorkPanel(null)
        if (isViewEntry(window.history.state)) window.history.replaceState(RELATED_ENTRY, '', addressWithDockPanel(false))
        else window.history.pushState(RELATED_ENTRY, '', addressWithDockPanel(false))
        setRoute(readRoute())
        setRelatedOpen(true)
    }, [])
    const closeRelated = useCallback(() => {
        setRelatedOpen(false)
        // ✕ takes back the entry opening it pushed — only that one, never a panel's that took its place
        if (window.history.state === RELATED_ENTRY) window.history.back()
    }, [])
    useEffect(() => {
        if (!relatedOpen) return
        const pop = (): void => {
            if (window.history.state !== RELATED_ENTRY) setRelatedOpen(false)
        }
        window.addEventListener('popstate', pop)
        return () => window.removeEventListener('popstate', pop)
    }, [relatedOpen])

    const closeDroplet = useCallback(() => setDroplet(null), [])

    if (unreachable) {
        return (
            <div className="phone-empty phone-fill" data-testid="phone-unreachable">
                <p>The Mac is not answering. Is CLI Manager running, with Settings › Phone on?</p>
                <p className="phone-unreachable-note">Trying again by itself.</p>
                {fallbackMac && (
                    <div className="phone-unreachable-fallback">
                        <MacFallbackBanner currentMacName={currentMacName} nextMac={fallbackMac} />
                    </div>
                )}
                <button type="button" className="phone-retry" data-testid="phone-retry" onClick={loadMe}>
                    Retry now
                </button>
            </div>
        )
    }
    if (!me)
        return (
            <div className="phone-empty phone-fill" data-testid="phone-connecting">
                <p>Connecting to the Mac…</p>
                {connectSlow && (
                    <p className="phone-unreachable-note" data-testid="phone-connecting-slow">
                        Taking longer than usual — the Mac may be busy with other work.
                    </p>
                )}
            </div>
        )
    if (me.access === 'none') return <PairScreen reason={me.reason} onPaired={loadMe} />

    const lens: SessionLens = route.view ?? (session ? rememberedLens(session.id) : null) ?? 'chat'
    const open = (next: PhoneSession): void => {
        setDrawer(false)
        // a session tapped under the usage view or beside the Related sheet (wide screen): it replaces the view and its
        // history entry, so Back does not bring the sheet back over the session it was about
        const overView = (usageOpen && window.history.state === USAGE_ENTRY) || (relatedOpen && window.history.state === RELATED_ENTRY)
        setUsageOpen(false)
        navigate(next.id, next.agent ? rememberedLens(next.id) ?? 'chat' : 'terminal', overView)
    }
    // renamed from the list (ebf8dec6): the list and the open session's header show the Mac's name now, not at the next poll
    const renamedFromList = (id: string, name: string): void => {
        setData((current) => (current ? { ...current, sessions: current.sessions.map((s) => (s.id === id ? { ...s, name } : s)) } : current))
    }
    const sessionEnded = (id: string): void => {
        shownSeq.current = ++listSeq.current
        if (lastSessionId.current === id) lastSessionId.current = null
        if (openIdRef.current === id) {
            setDrawer(false)
            overMemo(() => navigate(null, null, true))
        }
        setData((current) => (current ? { ...current, sessions: current.sessions.filter((s) => s.id !== id) } : current))
    }
    // pinned or moved from the list (decision 0009 amendment 2026-12-03): main orders the list, so read it now
    const changedFromList = (): void => {
        void readList()
            .then((next) => next && setData(next))
            .catch(() => undefined)
    }
    // A session link in the chat (b2020233): the phone shows one session, so the first one the link names
    // that this list holds. Refs are full ids or their first 8+ characters, as on the Mac (sessionLink.ts).
    const openSessionLink = (uri: string): void => {
        const refs = parseSessionLink(uri) ?? []
        for (const ref of refs) {
            const target = data?.sessions.find((s) => s.id.toLowerCase().startsWith(ref))
            if (target) return open(target)
        }
    }
    // a thread chip under a reply (phone gap ③): the thread's own Chat, pushed so Back is the parent chat. A thread
    // forked a moment ago may not be in the list yet (it polls every few seconds): go there and read the list now.
    const openThread = (childId: string): void => {
        setDrawer(false)
        navigate(childId, 'chat')
        if (!data?.sessions.some((s) => s.id === childId)) {
            changedFromList()
        }
    }
    const openLead = (next: PhoneSession): void => {
        if (!next.agent) return open(next)
        openBotSession(next.id)
    }
    const openBotSession = (sessionId: string): void => {
        setDrawer(false)
        setUsageOpen(false)
        navigate(sessionId, 'chat')
        if (!data?.sessions.some((s) => s.id === sessionId)) {
            void readList()
                .then((next) => next && setData(next))
                .catch(() => undefined)
        }
    }
    const dockPanelOpen = route.dockPanel && me.dock === true
    // A session name in the Dock: it takes the panel's place in history, so back returns to where the panel was opened.
    const openDockSession = (sessionId: string): void => {
        const target = data?.sessions.find((s) => s.id === sessionId)
        if (target) navigate(target.id, target.agent ? rememberedLens(target.id) ?? 'chat' : 'terminal', true)
    }
    const tabbarShown = wide || (!dockPanelOpen && !usageOpen)
    const onSessionScreen = !wide && !!session && !drawer && !boardOpen && !mapOpen && !workPanel
    const activeTab: PhoneTab | null = workPanel ? null : mapOpen ? 'map' : boardOpen ? 'board' : onSessionScreen ? null : layout === 'tree' && data?.tree ? 'tree' : 'list'
    if (session) lastSessionId.current = session.id
    const feedback = phoneFeedbackAvailable(me, phoneFeedbackConfigured())
    const badge = data && chatSettings.alerts ? waitingElsewhere(data.sessions, session?.id ?? null) : 0
    const needs = data?.needs ?? 0
    // the Mac's say until this phone chose
    const quickRepliesOn = chatSettings.quickReplies ?? me.quickRepliesSet === true
    const pinLastOn = chatSettings.pinLastMessage ?? me.pinLastMessage === true
    const chatPreferences: ChatPreferences = {
        returnSendsOnTouch: chatSettings.returnSends,
        showQuickReplies: quickRepliesOn,
        quickReplies: me.quickReplies ?? [],
        quickReplyColors: me.quickReplyColors as ChatPreferences['quickReplyColors'],
        pinLastMessage: pinLastOn,
        // Settings › Chat «Collapse work» on the Mac — the phone has no switch of its own for it
        foldWork: me.foldWork !== false,
        progressReports: me.progressReports === true,
        // Settings › Chat «Messages from other sessions» on the Mac (efa3932b r2) — no switch on the phone
        messageVisibility: me.messageVisibility,
        hideRules: me.hideRules,
        otherSessionMessages: me.otherSessionMessages === 'hide' ? 'hide' : 'dim'
    }

    return (
        <div
            className={`phone-app ${wide ? 'phone-wide' : 'phone-narrow'}`}
            data-testid="phone-app"
            data-drawer={drawer ? 'open' : 'closed'}
            data-tabbar={tabbarShown ? 'shown' : 'hidden'}
            onTouchStart={(event) => {
                const touch = event.touches[0]
                edge.current = !wide && session && !dockPanelOpen && !boardOpen && !mapOpen && !workPanel && !relatedOpen && touch.clientX < EDGE_PX ? { x: touch.clientX, y: touch.clientY } : null
            }}
            onTouchMove={(event) => {
                const start = edge.current
                const touch = event.touches[0]
                if (start && touch.clientX - start.x > SWIPE_PX && Math.abs(touch.clientY - start.y) < SWIPE_PX) {
                    setDrawer(true)
                    edge.current = null
                }
            }}
        >
            {showList && (
                <aside className={`phone-sidebar ${!wide && session ? 'phone-drawer' : ''}`} data-testid="phone-sidebar">
                    <div className="phone-sidebar-head">
                        {/* the app's own icon (df190888) — the one the home screen already shows, served beside phone.html */}
                        <img src={APP_LOGO} alt="" width={18} height={18} className="phone-sidebar-logo" data-testid="phone-app-logo" />
                        <span className="phone-sidebar-title">CLI Manager</span>
                        <span className="phone-who" data-testid="phone-who">
                            {me.via === 'tailscale' ? me.login : me.deviceLabel}
                            {me.role === 'watch' ? ' · view only' : ''}
                        </span>
                        {feedback && (
                            <button
                                type="button"
                                className="phone-icon-button"
                                aria-label="Feedback"
                                title="Send feedback about this screen"
                                data-testid="phone-feedback-button"
                                onClick={() => {
                                    // the report captures the screen: the session, not the drawer over it
                                    setDrawer(false)
                                    void openPhoneFeedback()
                                }}
                            >
                                <MessageSquareWarning size={17} />
                            </button>
                        )}
                        <PhoneSettingsMenu quickReplies={me.quickReplies ?? []} quickRepliesOn={quickRepliesOn} pinLastOn={pinLastOn} drives={me.role === 'drive'} />
                        <button
                            type="button"
                            className="phone-icon-button phone-inbox-button"
                            aria-label={needs > 0 ? `Inbox — ${needs} waiting for you` : 'Inbox'}
                            data-testid="phone-inbox-button"
                            onClick={() => openWorkPanel('inbox')}
                        >
                            <Bell size={18} />
                            {needs > 0 && <span className="phone-menu-badge" data-testid="phone-inbox-badge">{badgeText(needs)}</span>}
                        </button>
                        <div className="phone-alerts phone-list-more" ref={listMoreRoot}>
                            <button
                                type="button"
                                className="phone-icon-button"
                                aria-label="More"
                                aria-expanded={listMore}
                                data-testid="phone-list-more"
                                onClick={() => setListMore((open) => !open)}
                            >
                                <MoreHorizontal size={18} />
                            </button>
                            {listMore && (
                                <div className="phone-menu" role="menu" data-testid="phone-list-more-menu" onClick={() => setListMore(false)}>
                                    <button type="button" role="menuitem" className="phone-menu-item" data-testid="phone-stars-entry" onClick={() => openWorkPanel('stars')}>
                                        <Star size={15} aria-hidden="true" /> Starred
                                    </button>
                                    <button type="button" role="menuitem" className="phone-menu-item" data-testid="phone-jobs-entry" onClick={() => openWorkPanel('jobs')}>
                                        <CalendarClock size={15} aria-hidden="true" /> Autocron
                                    </button>
                                    {me.dock && (
                                        <button type="button" role="menuitem" className="phone-menu-item" data-testid="phone-dock-entry" onClick={openDockPanel}>
                                            <Layers size={15} aria-hidden="true" /> Dock
                                        </button>
                                    )}
                                    <button type="button" role="menuitem" className="phone-menu-item" data-testid="phone-usage-entry" onClick={openUsage}>
                                        <Gauge size={15} aria-hidden="true" /> Usage
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                    {offline && (fallbackMac ? <MacFallbackBanner currentMacName={currentMacName} nextMac={fallbackMac} /> : <div className="phone-offline">Reconnecting to the Mac…</div>)}
                    {!offline && refreshing && (
                        <div className="phone-refreshing" data-testid="phone-list-refreshing">
                            <span className="phone-spinner" aria-hidden="true" /> Refreshing…
                        </div>
                    )}
                    <SessionList macName={me.macName} onLead={openLead} data={data} layout={layout} activeId={session?.id ?? null} canRename={me.role === 'drive'} onOpen={open} onRenamed={renamedFromList} onEnded={sessionEnded} onChanged={changedFromList} onOpenBotSession={openBotSession} />
                </aside>
            )}
            {tabbarShown && (
                <PhoneTabBar
                    active={activeTab}
                    treeOffered={!!data?.tree}
                    waiting={data && chatSettings.alerts ? waitingElsewhere(data.sessions, onSessionScreen ? session.id : null) : 0}
                    onTab={(tab: PhoneTab) => {
                        if (tab === 'board') return openBoard()
                        if (tab === 'map') return openMap()
                        setLayout(tab)
                        if (!wide && session && !drawer) {
                            overItem(() => navigate(null, null, isViewEntry(window.history.state)))
                            return
                        }
                        if (boardOpen) closeBoard()
                        if (mapOpen) closeMap()
                        if (workPanel) closeWorkPanel()
                    }}
                />
            )}
            {!wide && session && drawer && <div className="phone-scrim" onClick={() => setDrawer(false)} data-testid="phone-scrim" />}
            {session && (
                <main className="phone-main">
                    <SessionScreen
                        onEnded={sessionEnded}
                        session={session}
                        lens={lens}
                        role={me.role}
                        showMenuButton={!wide}
                        menuBadge={badge}
                        inboxWaiting={chatSettings.alerts ? needs : 0}
                        offline={offline}
                        fallbackBanner={offline && fallbackMac ? <MacFallbackBanner currentMacName={currentMacName} nextMac={fallbackMac} /> : null}
                        refreshing={refreshing}
                        chatPreferences={chatPreferences}
                        onSessionLink={openSessionLink}
                        stateOf={(id) => data?.sessions.find((s) => s.id === id)?.state}
                        onOpenSession={(id) => {
                            const target = data?.sessions.find((s) => s.id === id)
                            if (target) open(target)
                        }}
                        relatedOpen={relatedOpen}
                        onOpenRelated={openRelated}
                        onCloseRelated={closeRelated}
                        onOpenThread={openThread}
                        onMenu={() => setDrawer(true)}
                        onLens={(next) => {
                            rememberLens(session.id, next)
                            showLens(session.id, next)
                        }}
                    />
                </main>
            )}
            {wide && !session && <main className="phone-main phone-empty">Pick a session.</main>}
            {/* a view-only device gets the list alone (decision 0010): a row only shows its whole folder name */}
            {usageOpen && <PhoneUsagePanel onClose={closeUsage} />}
            {/* a row pushes its session after the Board's entry (navigate closes the Board): Back opens it again */}
            {boardOpen && <PhoneWorkPanel data={data} role={me.role} onClose={closeBoard} onOpen={open} onOpenBotSession={openBotSession} onChanged={changedFromList} />}
            {mapOpen && <PhoneMapPanel data={data} startId={session?.id ?? lastSessionId.current} onClose={closeMap} onOpen={open} />}
            {workPanel === 'inbox' && (
                <PhoneInboxPanel
                    role={me.role}
                    bots={data?.bots}
                    {...(me.push ? { pushKey: me.push.publicKey } : {})}
                    isHere={(id) => data?.sessions.some((s) => s.id === id) === true}
                    onClose={closeWorkPanel}
                    onOpenSession={openBotSession}
                    onChanged={changedFromList}
                />
            )}
            {workPanel === 'jobs' && <PhoneJobsPanel role={me.role} macName={me.macName ?? 'This Mac'} onClose={closeWorkPanel} onOpenSession={openBotSession} />}
            {workPanel === 'stars' && <PhoneStarredPanel onClose={closeWorkPanel} onOpenSession={openBotSession} />}
            {dockPanelOpen && <PhoneDockPanel onClose={closeDockPanel} onOpenSession={openDockSession} {...(me.role === 'drive' ? { onOpenDoc: openDockDoc } : {})} />}
            {dockPanelOpen && dockFile && me.role === 'drive' && ('dock' in dockFile || opensAsDocument(dockFile) ? (
                <PhoneDocPanel
                    key={'dock' in dockFile ? dockFile.dock : dockFile.path}
                    target={dockFile}
                    onClose={closeDockFile}
                    onOpenFile={openDockFileLink}
                    onOpenChat={(id) => {
                        // after Back has landed on the panel's entry, which the session then takes the place of
                        afterHistoryBack(() => openDockSession(id))
                        closeDockFile()
                    }}
                />
            ) : (
                <PhoneFilePanel key={`${dockFile.path}:${dockFile.line ?? ''}`} target={dockFile} onClose={closeDockFile} />
            ))}
            <HandoffNoticeToast />
            <PhoneFeedback me={me} sessionId={session?.id ?? null} lens={session ? (session.agent ? lens : 'terminal') : null} />
            {droplet && (
                <DropletPill
                    droplet={droplet}
                    onClose={closeDroplet}
                    onOpen={() => {
                        const target = data?.sessions.find((s) => s.id === droplet.sessionId)
                        setDroplet(null)
                        if (target) {
                            setDrawer(false)
                            navigate(target.id, target.agent ? 'chat' : 'terminal')
                        }
                    }}
                />
            )}
        </div>
    )
}
