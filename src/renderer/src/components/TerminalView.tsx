import React, { useEffect, useRef, useState, useCallback } from 'react'
import { HostWaitingNotice } from './HostWaitingNotice'
import { HostSizeNote } from './HostSizeNote'
import { createPortal } from 'react-dom'
import { Terminal } from '@xterm/xterm'
import { FitAddon, ITerminalDimensions } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import { ChevronUp, ChevronDown, FolderOpen, ExternalLink, Code, Globe } from 'lucide-react'
import { TerminalPatternMatcher } from '../utils/terminalPatterns'
import { registerFilePathLinks } from '../utils/filePathLinkProvider'
import { SESSION_LINK_PROTOCOL, SESSION_LINK_REGEX } from '../utils/sessionLink'
import { buildLinkSchemeRegex, isLinkAllowed, webAddressOf } from '../utils/terminalLinks'
import { deferHiddenRows } from '../utils/hiddenTerminalPaint'
import { TerminalResizeManager } from '../utils/terminalResizeManager'
import { resolvePathSelection, joinedPathForCopy } from '../utils/terminalPathSelection'
import {
    debugRegisterTerminal,
    debugUnregisterTerminal,
    debugCountPtyResize,
    debugCountWrite,
    debugCountWriteError
} from '../utils/terminalDebug'
import { SessionStatus, HooksSettings, type TerminalAttachResult } from '../../../shared/types'
import { resizeKeepingBottom } from '../../../shared/terminalResize'
import { keepDrawing } from '../../../shared/terminalCopy'
import { fontToFitHostSize, type GridSize } from '../utils/hostSizedTerminal'
import { BROWSER_LINK_HINT_WIDTH, browserLinkHint, isBrowserLinkPress, isMenuPress, movedSincePress } from '../utils/platform'
import type { HostSize } from '../../../shared/types'
import { useFitHere } from '../hooks/useFitHere'
import { noteRemoteTyping, useSessionViewMode } from '../hooks/useSessionViewMode'
import { inputOf } from '../utils/sessionInputFocus'
import { watchStartupPrompts } from '../utils/startupPrompts'

interface TerminalViewProps {
    id: string
    cwd: string
    visible: boolean
    /** An app page (Board, Map, …) lies over this terminal. */
    covered?: boolean
    /** This session can be on its Chat view, which lies over the terminal. */
    hasChat?: boolean
    /**
     * Asked once when this terminal becomes visible: should it take the
     * keyboard? A click should (you typed to get here); a switch the AI asked
     * for should not — the user may be typing in another terminal.
     */
    shouldFocusOnShow?: () => boolean
    onSessionStatusChange?: (sessionId: string, status: SessionStatus, isClaudeCode: boolean) => void
    onFocus?: (sessionId: string) => void  // Called when terminal gains focus (for split view active pane)
    fontSize?: number
    fontFamily?: string  // User's preferred terminal font from settings
    initialCommand?: string
    resumeCommand?: string  // CLI tool resume command (takes priority over initialCommand)
    /** Runs on another machine (decision 0018): main writes its ssh launcher, which takes priority over both. */
    remote?: boolean
    workspaceId?: string    // Workspace ID for CLI session tracking
    shell?: string  // User's preferred shell from settings
    keyboardSettings?: {
        scrollShortcuts: boolean
        showScrollButtons: boolean
    }
    hooksSettings?: HooksSettings
    // Cmd/Ctrl+Click on a file path opens it in the editor. Off means the
    // provider is never registered, so terminal output carries no file links.
    fileLinksEnabled?: boolean
    // Grid Window에서는 PTY resize를 비활성화 (메인 앱과 크기 충돌 방지)
    disablePtyResize?: boolean
    // Clicking `climanager://session/<id>` in the output calls this. Without it
    // (windows that cannot switch sessions) such text is not a link.
    onSessionLink?: (uri: string) => void
    // App schemes the user allowed in Settings > Terminal (`obsidian`, …), on top
    // of the built-in ones. They open on click like web links.
    linkSchemes?: string[]
    /** Right-click «Open in App» on a web address (653bead0). Absent (a Grid window, which has no Browser tab): no such item. */
    onOpenLinkInApp?: (sessionId: string, url: string) => void
}

// Default terminal font family (fallback when no custom font is set)
const DEFAULT_TERMINAL_FONT_FAMILY = 'Menlo, Monaco, "Courier New", monospace'

const NO_LINK_SCHEMES: string[] = []

const NO_CONTEXT_MENU = { visible: false, x: 0, y: 0, selectedText: '', pathCandidates: [], address: null, onLink: false }

// The allowlist lives in utils/terminalLinks.ts — terminal output is untrusted.
function openLinkExternally(uri: string, extraSchemes: readonly string[]): void {
    if (!isLinkAllowed(uri, extraSchemes)) {
        console.warn('[Terminal] Blocked link with a scheme that is not allowed:', uri.split(':')[0])
        return
    }

    window.api.openExternal(uri)
}

const VIEWPORT_REFRESH_ANSI_REGEX = /\x1b\[[0-9;?]*[HJKf]|\x1b\[\?1049[hl]/

/** Size a pty starts at when its box gives nothing better. */
const FALLBACK_PTY_COLS = 80
const FALLBACK_PTY_ROWS = 30
/**
 * Smallest box a terminal that starts hidden trusts. Mid-layout the box can be
 * non-zero yet tiny; a pty started there makes a resumed agent draw its whole
 * history that narrow, and the first look leaves it behind as a cut copy.
 */
const MIN_HIDDEN_FIT_COLS = 20
const MIN_HIDDEN_FIT_ROWS = 5

/**
 * The Reveal in Finder / Open in Editor shortcuts are matched in App, but the
 * selection lives in this view's xterm — App names the session, the view acts.
 */
const OPEN_PATH_EVENT = 'climanager:open-terminal-path'

interface OpenPathRequest {
    sessionId: string
    target: 'finder' | 'editor'
}

/** Opens the path selected in that session's terminal, or the session folder when nothing is selected. */
export function requestOpenTerminalPath(sessionId: string, target: OpenPathRequest['target']): void {
    window.dispatchEvent(new CustomEvent<OpenPathRequest>(OPEN_PATH_EVENT, { detail: { sessionId, target } }))
}

/**
 * The Scroll pane up / down shortcut (ovis Mod+Shift+PageUp/PageDown) on a session shown as its
 * terminal: one page of its scrollback, keeping one row of the last page in view. Scrolls the
 * view only — nothing reaches the program, the size does not change.
 */
const PAGE_EVENT = 'climanager:page-terminal'
export function requestTerminalPage(sessionId: string, direction: 1 | -1): void {
    window.dispatchEvent(new CustomEvent<{ sessionId: string; direction: 1 | -1 }>(PAGE_EVENT, { detail: { sessionId, direction } }))
}

/** Paths the current selection may mean, best first; null when nothing is selected. */
function selectedPathCandidates(term: Terminal): string[] | null {
    const pos = term.getSelectionPosition()
    if (!pos) return null
    return resolvePathSelection(term.buffer.active, term.cols, pos)?.candidates ?? null
}

export function TerminalView({
    id,
    cwd,
    visible,
    covered = false,
    hasChat = false,
    shouldFocusOnShow,
    onSessionStatusChange,
    onFocus,
    fontSize = 14,
    fontFamily,
    initialCommand,
    resumeCommand,
    remote = false,
    workspaceId,
    shell,
    keyboardSettings,
    hooksSettings,
    fileLinksEnabled = true,
    disablePtyResize = false,
    onSessionLink,
    linkSchemes = NO_LINK_SCHEMES,
    onOpenLinkInApp
}: TerminalViewProps) {
    // Compute effective font family with fallback
    // Empty string means user selected "Custom" but didn't enter a value yet
    const effectiveFontFamily = fontFamily && fontFamily.trim() !== ''
        ? fontFamily
        : DEFAULT_TERMINAL_FONT_FAMILY
    const terminalRef = useRef<HTMLDivElement>(null)
    const xtermRef = useRef<Terminal | null>(null)
    const fitAddonRef = useRef<FitAddon | null>(null)
    const matcherRef = useRef<TerminalPatternMatcher>(new TerminalPatternMatcher())
    // 초기화 직후 불필요한 resize를 방지하기 위한 플래그
    const isInitializedRef = useRef<boolean>(false)
    // 스크롤 중인지 추적 (스크롤 중에는 ResizeObserver 무시)
    const isScrollingRef = useRef<boolean>(false)
    // A size change that arrived mid-scroll is dropped by the observer; remember it so the
    // terminal can catch up once the scrolling stops (otherwise the bottom rows stay clipped).
    const resizeSkippedWhileScrollingRef = useRef<boolean>(false)
    // 마지막 크기 추적 (1px 이상 변화만 감지)
    const lastSizeRef = useRef<{ width: number; height: number } | null>(null)
    // VS Code식 visible-aware resize coordinator
    const resizeManagerRef = useRef<TerminalResizeManager | null>(null)
    const wasNearBottomBeforeHideRef = useRef<boolean>(true)
    const pendingViewportRefreshWritesRef = useRef<number>(0)
    // initialCommand가 이미 실행되었는지 추적 (StrictMode에서 2번 실행 방지)
    const initialCommandExecutedRef = useRef<boolean>(false)
    // This component asked for the pty that main spawned — possibly from a mount
    // React already discarded (StrictMode runs effects twice in development).
    // The start command is still ours to type; a pty found running is not.
    const spawnedHereRef = useRef<boolean>(false)
    // keyboardSettings를 ref로 저장하여 실시간 적용 지원
    const keyboardSettingsRef = useRef(keyboardSettings)
    // The terminal is built once; a link click must reach the latest handler.
    const onSessionLinkRef = useRef(onSessionLink)
    onSessionLinkRef.current = onSessionLink
    const onOpenLinkInAppRef = useRef(onOpenLinkInApp)
    onOpenLinkInAppRef.current = onOpenLinkInApp
    // Read at click time: the OSC 8 handler is installed once when xterm is created.
    const linkSchemesRef = useRef(linkSchemes)
    linkSchemesRef.current = linkSchemes

    // Context menu state
    const [contextMenu, setContextMenu] = useState<{
        visible: boolean
        x: number
        y: number
        selectedText: string
        /** Paths the selection may mean (whole path first) — read when the menu opens, before a click clears the selection. */
        pathCandidates: string[]
        /** The web address the menu acts on: the link under the pointer, or the words picked when they are one. */
        address: string | null
        /** Opened on a link with nothing picked: no file items. */
        onLink: boolean
    }>(NO_CONTEXT_MENU)
    const hoveredLinkRef = useRef<string | null>(null)
    const [linkHint, setLinkHint] = useState<{ x: number; y: number } | null>(null)

    // keyboardSettings가 변경될 때 ref 업데이트 (실시간 적용)
    useEffect(() => {
        keyboardSettingsRef.current = keyboardSettings
    }, [keyboardSettings])

    // hooksSettings를 ref로 저장하여 실시간 적용 지원
    const hooksSettingsRef = useRef(hooksSettings)
    useEffect(() => {
        hooksSettingsRef.current = hooksSettings
    }, [hooksSettings])

    // Track last session status to avoid duplicate callbacks
    const lastSessionStatusRef = useRef<SessionStatus>('idle')
    // claude-squad 방식 폴링 타이머 (500ms마다 상태 체크)
    const pollTimerRef = useRef<NodeJS.Timeout | null>(null)
    // 세션을 떠난 시점 기록 (쿨다운용)
    const leftSessionTimeRef = useRef<number>(0)
    // 쿨다운 시간 (ms) - 세션 떠난 후 이 시간 동안은 상태 업데이트 무시
    const STATUS_COOLDOWN_MS = 1500
    // 쿨다운이 끝난 후 첫 폴링인지 추적 (해시 동기화용)
    const needsSyncAfterCooldownRef = useRef<boolean>(false)
    // Ready → Running 전환 debounce (깜빡임 방지)
    // 2초(4회 폴링) 동안 연속 Running 판정 시에만 전환
    const runningCountRef = useRef<number>(0)
    const RUNNING_DEBOUNCE_COUNT = 4  // 500ms * 4 = 2초

    // 가시성 effect 안에서 최신 값을 읽어야 해서 ref 로 들고 있는다.
    const shouldFocusOnShowRef = useRef(shouldFocusOnShow)
    shouldFocusOnShowRef.current = shouldFocusOnShow

    // visible을 ref로 추적 (closure 문제 해결)
    const visibleRef = useRef<boolean>(visible)
    useEffect(() => {
        // visible이 true→false로 바뀔 때 (세션을 나올 때)
        if (visibleRef.current && !visible) {
            leftSessionTimeRef.current = Date.now()
            // 쿨다운 후 첫 폴링에서 해시 동기화 필요 표시
            needsSyncAfterCooldownRef.current = true
            const terminal = xtermRef.current
            if (terminal) {
                const buffer = terminal.buffer.active
                wasNearBottomBeforeHideRef.current = buffer.viewportY + terminal.rows >= buffer.length - 2
            }
        }
        visibleRef.current = visible
    }, [visible])

    // 마지막으로 PTY에 전달한 터미널 크기 (중복 호출 방지)
    const lastPtySizeRef = useRef<{ cols: number; rows: number } | null>(null)
    /** What the box last gave this view, a new object each time: a copy laid over it may be of the size before. */
    const fittedRef = useRef<GridSize | null>(null)

    // A hidden terminal takes a font change only when it is shown. Setting the font
    // re-measures the cell and re-renders every row, hidden or not: with 39 sessions
    // one Cmd+- took 925ms, nearly all of it in terminals nobody was looking at
    // (report f800638c). Read through refs so the visibility effect sees the latest.
    const fontSizeRef = useRef(fontSize)
    fontSizeRef.current = fontSize
    const fontFamilyRef = useRef(effectiveFontFamily)
    fontFamilyRef.current = effectiveFontFamily

    const applyFontOptions = useCallback((terminal: Terminal) => {
        if (terminal.options.fontSize !== fontSizeRef.current) {
            terminal.options.fontSize = fontSizeRef.current
        }
        if (terminal.options.fontFamily !== fontFamilyRef.current) {
            terminal.options.fontFamily = fontFamilyRef.current
        }
    }, [])

    const forceViewportRefresh = useCallback((terminal?: Terminal | null) => {
        const target = terminal ?? xtermRef.current
        if (!target) return
        const terminalCore = (target as Terminal & {
            _core?: { viewport?: { _innerRefresh?: () => void } }
        })._core
        terminalCore?.viewport?._innerRefresh?.()
    }, [])

    // A session at the size another Mac gave it (decision 0024): this view draws that grid and only the font follows
    // the box, until this window gives it its own size (useFitHere). Null for every other session.
    const hostSizeRef = useRef<HostSize | null>(null)
    const [hostSizeNote, setHostSizeNote] = useState<(HostSize & { box: GridSize }) | null>(null)
    /** What this view's box held when it was last measured at the person's own font. */
    const measuredRef = useRef<(GridSize & { width: number; height: number; font: number; family: string }) | null>(null)

    const applyHostSize = useCallback((terminal: Terminal, host: GridSize) => {
        if (terminal.cols === host.cols && terminal.rows === host.rows) return
        resizeKeepingBottom(terminal, host.cols, host.rows)
        requestAnimationFrame(() => forceViewportRefresh(terminal))
    }, [forceViewportRefresh])

    const applyTerminalDimensions = useCallback((
        dimensions: ITerminalDimensions,
        options?: { focus?: boolean }
    ) => {
        const terminal = xtermRef.current
        if (!terminal) return

        // Hidden terminals defer the pty resize until they become visible.
        // Every pty resize SIGWINCHes the shell, and CLI TUIs respond with a
        // full repaint — with many sessions a single window drag multiplies
        // into dozens of repaints that pollute every session's scrollback.
        // When the terminal becomes visible, the visibility effect clears
        // lastPtySizeRef and re-applies the latest dimensions exactly once.
        //
        // The view waits with its pty. The program keeps drawing for the pty's
        // size; a view of another size wraps those lines and places its
        // redraws on other rows, and that garbage stays in the scrollback
        // after the session is shown (the mirror in main, sized like the pty,
        // never had it).
        if (!disablePtyResize && !visibleRef.current) {
            return
        }

        const host = hostSizeRef.current
        if (host) {
            const rect = terminalRef.current?.getBoundingClientRect()
            const own = measuredRef.current
            // xterm rounds the width of a cell over the whole grid: the box measured again at the new grid can come out
            // one column short of the size it gave itself.
            const isOwnSize = own !== null && own.cols === host.cols && own.rows === host.rows &&
                own.font === fontSizeRef.current && own.width === rect?.width && own.height === rect?.height
            const box = isOwnSize ? host : dimensions
            const font = isOwnSize ? own.font : fontToFitHostSize(host, box, terminal.options.fontSize ?? fontSizeRef.current, fontSizeRef.current)
            if (terminal.options.fontSize !== font) terminal.options.fontSize = font
            applyHostSize(terminal, host)
            setHostSizeNote({ ...host, box: { cols: box.cols, rows: box.rows } })
            if (options?.focus) terminal.focus()
            return
        }

        fittedRef.current = { cols: dimensions.cols, rows: dimensions.rows }
        let didResize = false
        if (terminal.cols !== dimensions.cols || terminal.rows !== dimensions.rows) {
            // Rows leave from the top and come back from the scrollback, the way the
            // agent's repaint expects — the same function the mirror in main uses.
            resizeKeepingBottom(terminal, dimensions.cols, dimensions.rows)
            didResize = true
        }

        if (options?.focus) {
            terminal.focus()
        }

        if (didResize) {
            requestAnimationFrame(() => {
                forceViewportRefresh(terminal)
            })
        }

        if (disablePtyResize) {
            return
        }

        const lastSize = lastPtySizeRef.current
        if (!lastSize || lastSize.cols !== dimensions.cols || lastSize.rows !== dimensions.rows) {
            lastPtySizeRef.current = dimensions
            debugCountPtyResize(id)
            window.api.resizeTerminal(id, dimensions.cols, dimensions.rows)
        }
    }, [applyHostSize, disablePtyResize, forceViewportRefresh, id])

    const getProposedDimensions = useCallback((): ITerminalDimensions | null => {
        const fitAddon = fitAddonRef.current
        const terminal = xtermRef.current
        const terminalElement = terminalRef.current
        if (!fitAddon || !terminal || !terminalElement) {
            return null
        }

        const rect = terminalElement.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) {
            return null
        }

        const proposed = fitAddon.proposeDimensions()
        if (!proposed || Number.isNaN(proposed.cols) || Number.isNaN(proposed.rows)) {
            return null
        }

        return proposed
    }, [])

    const chatCovers = useSessionViewMode(id) === 'chat' && hasChat
    const { askSoon: fitHereSoon, ask: fitHere, asking: fitAsking, refused: fitRefused } = useFitHere({
        id,
        onScreen: visible && !covered && !chatCovers && !disablePtyResize,
        hostSize: useCallback(() => hostSizeRef.current, []),
        measure: useCallback(() => {
            const terminal = xtermRef.current
            const rect = terminalRef.current?.getBoundingClientRect()
            if (!terminal || !rect) return null
            const own = measuredRef.current
            // The same box at the same font gives the same answer, whatever grid it draws now (see the rounding above):
            // asking for a column more or less each time would redraw the program each time.
            if (own && own.width === rect.width && own.height === rect.height && own.font === fontSizeRef.current && own.family === fontFamilyRef.current) return own
            const drawnAt = terminal.options.fontSize
            applyFontOptions(terminal)
            const box = getProposedDimensions()
            if (terminal.options.fontSize !== drawnAt) terminal.options.fontSize = drawnAt
            measuredRef.current = box && { cols: box.cols, rows: box.rows, width: rect.width, height: rect.height, font: fontSizeRef.current, family: fontFamilyRef.current }
            return box
        }, [applyFontOptions, getProposedDimensions])
    })

    const requestResize = useCallback((options?: {
        immediate?: boolean
        focus?: boolean
        flush?: boolean
    }) => {
        if (options?.flush) {
            resizeManagerRef.current?.flush()
        }

        const dimensions = getProposedDimensions()
        if (!dimensions) return

        if (options?.immediate || options?.focus) {
            applyTerminalDimensions(dimensions, options)
            return
        }

        resizeManagerRef.current?.resize(dimensions.cols, dimensions.rows, false)
    }, [applyTerminalDimensions, getProposedDimensions])

    /**
     * 터미널 출력 처리
     * 버퍼만 업데이트하고, 상태 결정은 pollStatus()에서 처리
     */
    const detectOutput = (text: string) => {
        const hooks = hooksSettingsRef.current

        // Check if hooks are globally enabled
        if (!hooks?.enabled) return

        // Check if Claude Code monitoring is enabled
        if (!hooks?.claudeCode?.enabled) return

        // 버퍼 업데이트만 수행 (상태 변경은 pollStatus에서)
        matcherRef.current.processWithStatus(text)
    }

    /**
     * claude-squad 방식 폴링
     * 500ms마다 버퍼 해시 비교로 상태 결정
     *
     * claude-squad 로직 (app.go):
     * updated, prompt := instance.HasUpdated()
     * if updated {
     *     instance.SetStatus(Running)   // 해시가 다르면 = Running
     * } else {
     *     instance.SetStatus(Ready)     // 해시가 같으면 = Ready
     * }
     */
    const pollStatus = () => {
        // 현재 보고 있는 세션에는 상태 업데이트 하지 않음
        if (visibleRef.current) return

        // 쿨다운 체크
        const isInCooldown = Date.now() - leftSessionTimeRef.current < STATUS_COOLDOWN_MS
        if (isInCooldown) return

        // 쿨다운이 끝난 후 첫 폴링: 해시만 동기화하고 상태는 변경하지 않음
        // 이렇게 하면 세션 나온 후 파란색 깜빡임 방지
        if (needsSyncAfterCooldownRef.current) {
            needsSyncAfterCooldownRef.current = false
            matcherRef.current.syncHash()
            return  // 이번 폴링은 스킵
        }

        const hooks = hooksSettingsRef.current
        if (!hooks?.enabled || !hooks?.claudeCode?.enabled || !hooks?.claudeCode?.showInSidebar) return

        // 폴링으로 상태 결정
        const { status, isClaudeCode } = matcherRef.current.pollStatus()

        if (!isClaudeCode) return

        // 설정에 따라 상태 필터링
        let newStatus: SessionStatus = status
        if (status === 'running' && !(hooks.claudeCode.detectRunning ?? true)) {
            newStatus = 'idle'
        }
        if (status === 'ready' && !hooks.claudeCode.detectReady) {
            newStatus = 'idle'
        }

        // Ready → Running 전환에 debounce 적용 (깜빡임 방지)
        // 현재 Ready이고 새 상태가 Running이면 debounce
        if (lastSessionStatusRef.current === 'ready' && newStatus === 'running') {
            runningCountRef.current++
            // 2초(4회) 연속 Running 판정이 아니면 전환하지 않음
            if (runningCountRef.current < RUNNING_DEBOUNCE_COUNT) {
                return  // Ready 유지
            }
            // 2초 지났으면 Running으로 전환
        } else {
            // Running 판정이 아니면 카운터 리셋
            runningCountRef.current = 0
        }

        if (newStatus !== lastSessionStatusRef.current) {
            lastSessionStatusRef.current = newStatus
            onSessionStatusChange?.(id, newStatus, isClaudeCode)
        }
    }

    // claude-squad 방식 폴링 타이머 설정 (500ms 간격)
    useEffect(() => {
        const pollInterval = matcherRef.current.getPollInterval()

        pollTimerRef.current = setInterval(() => {
            pollStatus()
        }, pollInterval)

        return () => {
            if (pollTimerRef.current) {
                clearInterval(pollTimerRef.current)
            }
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id, onSessionStatusChange])

    // Listen for terminal clear events (Cmd+K)
    useEffect(() => {
        const cleanup = window.api.onTerminalClear(id, () => {
            if (xtermRef.current) {
                xtermRef.current.clear()  // Clear scrollback buffer and screen
            }
        })
        return cleanup
    }, [id])

    // Handle visibility changes
    useEffect(() => {
        // 초기화 직후에는 resize 건너뛰기 (createTerminal에서 이미 올바른 크기로 생성됨)
        if (!isInitializedRef.current) return

        if (visible && fitAddonRef.current && xtermRef.current) {
            // A font change made while hidden lands now, before the fit below measures cells.
            applyFontOptions(xtermRef.current)
            // VS Code setVisible 흐름처럼 pending resize를 flush한 뒤 최신 dimensions로 다시 맞춘다.
            lastPtySizeRef.current = null
            pendingViewportRefreshWritesRef.current = 4
            requestAnimationFrame(() => {
                const takesKeyboard = shouldFocusOnShowRef.current?.() ?? true
                requestResize({
                    immediate: true,
                    flush: true,
                    focus: takesKeyboard && !chatCovers
                })
                // under its Chat it stays without the keyboard, also when that Chat has no box to give it to
                if (takesKeyboard && chatCovers) inputOf(id)?.focus()
                requestAnimationFrame(() => {
                    forceViewportRefresh()
                    if (wasNearBottomBeforeHideRef.current) {
                        xtermRef.current?.scrollToBottom()
                    }
                })
            })
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [visible, id])

    // fontSize/fontFamily 변경 시 터미널 재생성 없이 동적으로 업데이트
    // IMPORTANT: visible은 의존성에서 제거 - visible 변경 시에는 visibility useEffect에서 처리함
    // visible을 의존성에 넣으면 세션 전환 시 불필요한 resize가 먼저 실행될 수 있음
    useEffect(() => {
        // Hidden terminals keep their font until the visibility effect shows them (see applyFontOptions).
        if (visible && xtermRef.current && fitAddonRef.current && isInitializedRef.current) {
            applyFontOptions(xtermRef.current)
            requestResize({ immediate: true })
            fitHereSoon('box')
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [fontSize, fontFamily, id])  // visible 제거! effectiveFontFamily는 fontFamily에서 파생됨

    useEffect(() => {
        if (!terminalRef.current) return

        let press: { x: number; y: number } | null = null
        const rememberPress = (event: MouseEvent): void => {
            press = { x: event.clientX, y: event.clientY }
            setLinkHint(null)
        }
        const activateWebLink = (event: MouseEvent, uri: string): void => {
            if (isMenuPress(event)) return
            const openInApp = onOpenLinkInAppRef.current
            const address = openInApp ? webAddressOf(uri) : null
            if (openInApp && address && isBrowserLinkPress(event)) {
                if (event.detail < 2 && !movedSincePress(press, event)) openInApp(id, address)
                return
            }
            openLinkExternally(uri, linkSchemesRef.current)
        }
        const hoverLink = (event: MouseEvent, uri: string): void => {
            hoveredLinkRef.current = uri
            if (onOpenLinkInAppRef.current && webAddressOf(uri)) setLinkHint({ x: event.clientX, y: event.clientY })
        }
        const leaveLink = (): void => {
            hoveredLinkRef.current = null
            setLinkHint(null)
        }

        const term = new Terminal({
            theme: {
                background: '#0f0f1200', // Transparent
                foreground: '#e0e0e0',
                cursor: '#ffffff',
                selectionBackground: 'rgba(255, 255, 255, 0.3)'
            },
            fontFamily: effectiveFontFamily,
            fontSize,
            allowProposedApi: true,
            cursorBlink: true,
            scrollback: 10000,  // 기본값 1000 → 10000 (더 많은 히스토리 보관)
            // CLI TUIs (Claude Code, Codex) clear the screen when repainting.
            // Without this, ED2 (CSI 2J) permanently destroys the viewport
            // portion of the conversation; with it, erased content is pushed
            // into scrollback instead (PuTTY behavior, also used by VS Code).
            scrollOnEraseInDisplay: true,
            // OSC 8 hyperlinks (Codex emits these for links and file citations).
            // Without a handler xterm falls back to confirm() + window.open() with
            // no URL, which Electron's window-open handler denies — the click then
            // goes nowhere at all. allowNonHttpProtocols lets editor schemes through;
            // openLinkExternally is the allowlist that keeps that safe.
            linkHandler: {
                allowNonHttpProtocols: true,
                activate: (event, uri) => {
                    if (isMenuPress(event)) return
                    // A session link is the app's own address, never the OS's.
                    if (uri.startsWith(SESSION_LINK_PROTOCOL)) {
                        onSessionLinkRef.current?.(uri)
                        return
                    }
                    activateWebLink(event, uri)
                },
                hover: hoverLink,
                leave: leaveLink
            }
        })

        const fitAddon = new FitAddon()
        term.loadAddon(fitAddon)
        const copy = keepDrawing(term, () => drawAgain('if-current'))

        // URL links addon (http://, https://, localhost, etc.)
        const webLinksAddon = new WebLinksAddon(activateWebLink, {
            hover: hoverLink,
            leave: leaveLink
        })
        term.loadAddon(webLinksAddon)

        term.open(terminalRef.current)
        terminalRef.current.addEventListener('mousedown', rememberPress, true)

        debugRegisterTerminal(id, term)

        xtermRef.current = term
        fitAddonRef.current = fitAddon
        resizeManagerRef.current = new TerminalResizeManager(
            () => visibleRef.current,
            () => xtermRef.current?.buffer.normal.length ?? 0,
            () => (xtermRef.current ? { cols: xtermRef.current.cols, rows: xtermRef.current.rows } : null),
            (cols, rows) => applyTerminalDimensions({ cols, rows })
        )

        // Context menu handler for right-click on selected text
        const contextMenuHandler = (e: MouseEvent) => {
            const selection = term.getSelection()?.trim()
            const linkUnder = hoveredLinkRef.current ? webAddressOf(hoveredLinkRef.current) : null
            // a word of the link may be picked (xterm picks one on a right-click): the link is what was meant
            const onLink = linkUnder !== null && (!selection || linkUnder.includes(selection))

            if (!selection && !onLink) {
                return // Nothing to act on, let default context menu show
            }

            e.preventDefault()
            e.stopPropagation()

            setContextMenu({
                visible: true,
                x: e.clientX,
                y: e.clientY,
                selectedText: onLink ? linkUnder : selection,
                pathCandidates: onLink ? [] : selectedPathCandidates(term) ?? [selection],
                address: onLink ? linkUnder : webAddressOf(selection),
                onLink
            })
        }

        // A path that Claude Code broke across rows with an indent copies as one path; any other copy is left to xterm.
        const copyHandler = (e: ClipboardEvent) => {
            const pos = term.getSelectionPosition()
            const joined = pos ? joinedPathForCopy(term.buffer.active, term.cols, pos) : null
            if (!joined || !e.clipboardData) return
            e.clipboardData.setData('text/plain', joined)
            e.preventDefault()
            // xterm's own copy handler sits on the textarea and would write the raw selection over ours.
            e.stopPropagation()
        }
        terminalRef.current?.addEventListener('copy', copyHandler, { capture: true })

        // Use capture phase to catch event before xterm.js handles it
        terminalRef.current?.addEventListener('contextmenu', contextMenuHandler, { capture: true })

        // Another Mac's grid can leave room beside it, and xterm takes a mouse event there for its nearest cell: the
        // program would hear a click nobody made. A drag that began inside the grid goes on as it is.
        const marginHandler = (event: MouseEvent): void => {
            if (!hostSizeRef.current || (event.type === 'mousemove' && event.buttons !== 0)) return
            if ((event.target as Element | null)?.closest?.('.scrollbar')) return
            const grid = term.element?.querySelector('.xterm-screen')?.getBoundingClientRect()
            if (!grid || (event.clientX >= grid.left && event.clientX < grid.right && event.clientY >= grid.top && event.clientY < grid.bottom)) return
            event.stopPropagation()
            if (event.type !== 'mousedown') return
            event.preventDefault()
            term.focus()
        }
        terminalRef.current?.addEventListener('mousedown', marginHandler, { capture: true })
        terminalRef.current?.addEventListener('mousemove', marginHandler, { capture: true })

        // Initialize backend terminal
        let initialCols = FALLBACK_PTY_COLS
        let initialRows = FALLBACK_PTY_ROWS

        // Data listener disposer — must be released in the effect cleanup,
        // otherwise removed sessions leak IPC listeners that keep writing
        // into disposed xterm instances.
        let dataCleanup: (() => void) | null = null
        let redrawCleanup: (() => void) | null = null
        /** While main is asked for a copy. What arrives meanwhile is in that copy, or drawn after all when this view does not take it. */
        let redrawing: 'always' | 'if-current' | null = null
        const arrived: string[] = []
        let receive: ((data: string) => void) | null = null
        let askedMeanwhile = false
        let drawings = 0
        /** In its place among what is still waiting to be drawn, which the copy replaces. */
        const layOver = (attach: TerminalAttachResult, fittedWhenAsked: GridSize | null): void => {
            hostSizeRef.current = attach.hostSize ?? hostSizeRef.current
            const size = attach.hostSize ?? attach.snapshotSize
            term.write('', () => {
                if (disposed) return
                term.reset()
                if (size && (term.cols !== size.cols || term.rows !== size.rows)) term.resize(size.cols, size.rows)
                copy.restored(null)
            })
            term.write(attach.snapshot ?? '', () => {
                if (attach.damage) copy.restored(attach.damage)
                // the box changed since main was asked, and the pty with it
                const fitted = fittedRef.current
                if (disposed || hostSizeRef.current || !fitted || fitted === fittedWhenAsked) return
                if (term.cols !== fitted.cols || term.rows !== fitted.rows) resizeKeepingBottom(term, fitted.cols, fitted.rows)
            })
        }
        const goOn = (): void => {
            arrived.forEach((data) => receive?.(data))
        }
        /** From main's copy; `if-current`: only one that shows the program's screen, else this view goes on with its own. */
        const drawAgain = (take: 'always' | 'if-current'): void => {
            if (redrawing === 'if-current' && take === 'always') askedMeanwhile = true
            if (disposed || redrawing || !receive) return
            redrawing = take
            const done = (): void => {
                redrawing = null
                arrived.length = 0
                if (disposed || !askedMeanwhile) return
                askedMeanwhile = false
                drawAgain('always')
            }
            const fittedWhenAsked = fittedRef.current
            window.api.createTerminal(id, cwd, term.cols, term.rows, shell).then((again) => {
                if (!disposed && take === 'if-current' && again.damage) {
                    goOn()
                    const { hostSize } = again
                    if (hostSize) {
                        hostSizeRef.current = hostSize
                        term.write('', () => { if (!disposed) applyHostSize(term, hostSize) })
                    }
                } else if (!disposed) {
                    try {
                        drawings++
                        layOver(again, fittedWhenAsked)
                    } catch (e) {
                        console.error(`[Terminal ${id.slice(0, 8)}] redraw failed:`, e)
                    }
                }
                window.api.terminalAttached(id, again.attachToken)
                if (!disposed && again.hostSize) requestResize({ immediate: true })
                done()
            }, (e) => {
                console.error(`[Terminal ${id.slice(0, 8)}] redraw attach failed:`, e)
                if (!disposed) goOn()
                done()
            })
        }
        const hostSizeCleanup = window.api.onTerminalHostSize(id, (size) => {
            if (redrawing) return
            const drawing = drawings
            // Shown or hidden (rendering invariant 2), once xterm has parsed the output that came before it.
            term.write('', () => {
                if (disposed || drawing !== drawings) return
                const first = size !== null && !size.lentTo && hostSizeRef.current === null
                hostSizeRef.current = size
                if (size) applyHostSize(term, size)
                else {
                    setHostSizeNote(null)
                    lastPtySizeRef.current = null
                    applyFontOptions(term)
                }
                requestResize({ immediate: true })
                if (first) fitHereSoon('shown')
            })
        })
        // Set by the effect cleanup; createTerminal can resolve after it.
        let disposed = false

        // Fit hidden terminals too: they are only `visibility: hidden`, so their box
        // already has the size they will be shown at. Restored sessions and sessions
        // the Control API opens start hidden; a pty started at 80x30 makes a resumed
        // Claude draw its whole history 80 columns wide, and the first look resizes it —
        // Claude then redraws only the rows on screen and leaves the narrow copy above.
        try {
            const proposed = getProposedDimensions()
            const tooSmallWhileHidden = !visible && proposed !== null &&
                (proposed.cols < MIN_HIDDEN_FIT_COLS || proposed.rows < MIN_HIDDEN_FIT_ROWS)
            if (proposed && !tooSmallWhileHidden) {
                initialCols = proposed.cols
                initialRows = proposed.rows
            }
        } catch (e) {
            console.error('Failed to fit terminal initially:', e)
        }
        // The view starts at its pty's size even on the fallback (xterm's own default is 80x24).
        if (term.cols !== initialCols || term.rows !== initialRows) {
            term.resize(initialCols, initialRows)
        }

        window.api.createTerminal(id, cwd, initialCols, initialRows, shell).then((attach) => {
            if (!attach.existed) spawnedHereRef.current = true
            if (disposed) {
                // Unmounted while waiting: release the output main is holding for us.
                window.api.terminalAttached(id, attach.attachToken)
                return
            }

            // History kept by the main process: what this terminal printed
            // before this view existed (a reopened window, a reloaded renderer,
            // a previous run). Live output is held back until we confirm below.
            try {
                // Replay at the size it was taken at; the usual fit resizes afterwards. An empty history too (a program
                // that printed nothing, a terminal just cleared): a hidden view taken over from the terminal daemon
                // stays at its pty's size, not the new window's box (rendering invariant 2, second review ①).
                hostSizeRef.current = attach.hostSize ?? hostSizeRef.current
                const size = attach.hostSize ?? attach.snapshotSize
                if (size && (term.cols !== size.cols || term.rows !== size.rows)) {
                    term.resize(size.cols, size.rows)
                }
                if (attach.snapshot) term.write(attach.snapshot, () => { if (attach.damage) copy.restored(attach.damage) })
            } catch (e) {
                console.error(`[Terminal ${id.slice(0, 8)}] history restore failed:`, e)
            }

            // Handle scroll shortcuts (⌘↑/⌘↓)
            term.attachCustomKeyEventHandler((event) => {
                const scrollShortcutsEnabled = keyboardSettingsRef.current?.scrollShortcuts ?? true
                if (scrollShortcutsEnabled) {
                    if (event.metaKey && event.key === 'ArrowUp') {
                        term.scrollToTop()
                        return false  // Prevent default
                    }
                    if (event.metaKey && event.key === 'ArrowDown') {
                        term.scrollToBottom()
                        return false  // Prevent default
                    }
                }
                return true  // Allow other keys
            })

            // Handle input
            term.onData((data) => {
                window.api.writeTerminal(id, data)
            })

            // Handle scroll events (스크롤 중에는 ResizeObserver 무시)
            let scrollTimeout: NodeJS.Timeout | null = null
            term.onScroll(() => {
                isScrollingRef.current = true

                // 스크롤 멈춘 지 200ms 후에 "스크롤 끝"으로 표시
                if (scrollTimeout) clearTimeout(scrollTimeout)
                scrollTimeout = setTimeout(() => {
                    isScrollingRef.current = false
                    // term.onScroll also fires for every line a streaming TUI pushes, so "scrolling"
                    // can last as long as the output does — apply the resize that was skipped meanwhile.
                    if (resizeSkippedWhileScrollingRef.current) {
                        resizeSkippedWhileScrollingRef.current = false
                        requestResize()
                        fitHereSoon('box')
                    }
                }, 200)
            })

            // Handle output
            let received = 0
            let drawn = 0
            receive = (data) => {
                debugCountWrite(id, data.length)
                const shouldRefreshViewport = VIEWPORT_REFRESH_ANSI_REGEX.test(data)
                try {
                    received++
                    term.write(data, () => {
                        drawn++
                        if (!visibleRef.current) return

                        if (pendingViewportRefreshWritesRef.current > 0) {
                            pendingViewportRefreshWritesRef.current--
                            forceViewportRefresh(term)
                            return
                        }

                        if (shouldRefreshViewport) {
                            forceViewportRefresh(term)
                        }
                    })
                } catch (e) {
                    // xterm throws "write data discarded" when its internal
                    // buffer exceeds 50MB. Keep the handler alive — losing one
                    // chunk is better than breaking the whole data listener.
                    debugCountWriteError()
                    console.error(`[Terminal ${id.slice(0, 8)}] write failed:`, e)
                }

                try {
                    detectOutput(data)
                } catch (e) {
                    console.error('Failed to detect terminal notification', e)
                }
            }
            dataCleanup = window.api.onTerminalData(id, (data) => (redrawing ? void arrived.push(data) : receive?.(data)))
            // The terminal daemon dropped output this view never got; main's history has it again (decision 0023).
            redrawCleanup = window.api.onTerminalRedraw(id, () => drawAgain('always'))
            window.api.terminalAttached(id, attach.attachToken)

            // Execute initial/resume command if provided (only once)
            if (!initialCommandExecutedRef.current) {
                if (!spawnedHereRef.current) {
                    // The session was already running (this window was reopened or
                    // the renderer reloaded). Whatever runs there would take the
                    // command as input — a live agent submits it as a prompt.
                    initialCommandExecutedRef.current = true
                } else if (remote) {
                    // A remote session: start (or, after a restart, reattach to) its tmux session on the host.
                    // The launcher is rewritten from the stored target each time, so nothing stale is typed.
                    initialCommandExecutedRef.current = true
                    setTimeout(async () => {
                        if (disposed) return
                        try {
                            const command = await window.api.getRemoteLaunchCommand(id)
                            if (disposed || !command) return
                            window.api.writeTerminal(id, command + '\n', 'startup')
                        } catch (error) {
                            console.error(`[Terminal ${id.slice(0, 8)}] remote launcher unavailable:`, error)
                        }
                    }, 500)
                } else if (resumeCommand) {
                    // Resume a previous CLI session (takes priority over initialCommand)
                    initialCommandExecutedRef.current = true
                    setTimeout(async () => {
                        if (disposed) return
                        try {
                            // Main knows the loaded shell aliases. Recheck the stored command
                            // read-only at the last moment; never type the renderer's earlier copy.
                            const command = await window.api.getSessionResumeCommand(id)
                            if (disposed || !command) return
                            window.api.writeRestoredTerminal(id, command + '\n')
                            // A restored agent can stop on a startup question: Claude's folder
                            // trust (cursor on "No, exit") or Codex's update offer (cursor on "Update now").
                            watchStartupPrompts(term, (key) => window.api.writeTerminal(id, key),
                                () => !disposed && received === drawn && copy.isCurrent(), () => window.api.startupRepository(id))
                        } catch (error) {
                            console.error(`[Terminal ${id.slice(0, 8)}] resume command unavailable:`, error)
                        }
                    }, 500)
                } else if (initialCommand) {
                    initialCommandExecutedRef.current = true
                    // Try to rewrite CLI tool commands to inject --session-id
                    setTimeout(async () => {
                        const rewritten = await window.api.rewriteCliCommand(initialCommand)
                        const firstPrompt = await window.api.takeFirstPrompt(id)
                        if (rewritten && workspaceId) {
                            // Store CLI session info and send rewritten command
                            window.api.updateSessionCliInfo(workspaceId, id, rewritten.cliSessionId, rewritten.cliToolName, rewritten.baseCommand)
                            window.api.writeTerminal(id, rewritten.command + firstPrompt + '\n', 'startup')
                        } else {
                            window.api.writeTerminal(id, initialCommand + firstPrompt + '\n', 'startup')
                            // Codex takes no session id; main finds the one it picks so a restart can resume it.
                            window.api.watchCodexSession(id, initialCommand)
                        }
                    }, 500)
                }
            }

            // 초기화 완료 표시 - 이후 resize 이벤트는 정상 처리됨
            // 약간의 딜레이를 두어 초기 프롬프트가 완전히 출력된 후에 resize 허용
            setTimeout(() => {
                isInitializedRef.current = true
                // Force resize after initialization to ensure proper display
                // This triggers SIGWINCH in the shell, causing it to redraw
                // Essential for Grid View where PTY already exists but xterm is new
                if (visibleRef.current) {
                    // A font change during startup was skipped by the font effect (not initialized yet).
                    applyFontOptions(term)
                    requestResize({ immediate: true })
                    fitHereSoon('shown')
                }
            }, 300)
        })

        // Container size changes are observed with a single ResizeObserver.
        // (A window `resize` listener used to coexist here — that fired the
        // same work twice per window drag, so it was removed.)
        // IMPORTANT: 스크롤 중 멈춤 현상 방지
        // - 스크롤 중에는 ResizeObserver 무시
        // - 1px 이상 변화만 감지 (불필요한 트리거 방지)
        const resizeObserver = new ResizeObserver(() => {
            if (!isInitializedRef.current) return

            // 스크롤 중이면 무시
            if (visibleRef.current && isScrollingRef.current) {
                resizeSkippedWhileScrollingRef.current = true
                return
            }

            const rect = terminalRef.current?.getBoundingClientRect()
            if (!rect) return

            const newWidth = Math.round(rect.width)
            const newHeight = Math.round(rect.height)

            // No baseline yet is not "nothing changed": the observer's own first call
            // arrives before initialization and is dropped above, so the first call
            // that gets here is already the first real change (a window resize, the
            // sidebar). Treating it as the baseline kept the terminal at its old size
            // with its bottom rows clipped. requestResize does nothing if the size holds.
            if (lastSizeRef.current) {
                // 1px 이상 변화만 감지
                const widthChanged = Math.abs(newWidth - lastSizeRef.current.width) >= 1
                const heightChanged = Math.abs(newHeight - lastSizeRef.current.height) >= 1

                if (!widthChanged && !heightChanged) {
                    return
                }
            }

            lastSizeRef.current = { width: newWidth, height: newHeight }

            requestResize()
            fitHereSoon('box')
        })

        if (terminalRef.current) {
            resizeObserver.observe(terminalRef.current)
        }

        // Store ref for cleanup
        const terminalElement = terminalRef.current

        return () => {
            resizeObserver.disconnect()
            terminalElement?.removeEventListener('contextmenu', contextMenuHandler, { capture: true })
            terminalElement?.removeEventListener('mousedown', marginHandler, { capture: true })
            terminalElement?.removeEventListener('mousedown', rememberPress, true)
            terminalElement?.removeEventListener('mousemove', marginHandler, { capture: true })
            terminalElement?.removeEventListener('copy', copyHandler, { capture: true })
            resizeManagerRef.current?.dispose()
            resizeManagerRef.current = null
            disposed = true
            dataCleanup?.()
            dataCleanup = null
            redrawCleanup?.()
            redrawCleanup = null
            hostSizeCleanup()
            debugUnregisterTerminal(id)
            term.dispose()
            // A frame queued before the unmount (the show effect's double rAF → scrollToBottom) must not reach the
            // disposed terminal: it threw «reading 'dimensions'» when a view went away right after it was shown — the
            // Loop tab closed by ⌘W just after it came to the front (fb-1204, T310 3 of 5 runs).
            if (xtermRef.current === term) xtermRef.current = null
            if (fitAddonRef.current === fitAddon) fitAddonRef.current = null
            // 폴링 타이머는 별도 useEffect에서 정리됨
        }
    // fontSize는 별도 useEffect에서 동적으로 처리하므로 의존성에서 제외
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id, cwd])

    useEffect(() => {
        const term = xtermRef.current
        if (visible || !term) return
        const resume = deferHiddenRows(term)
        return () => {
            if (xtermRef.current === term) resume?.()
        }
    }, [visible, id, cwd])

    // File path links live in their own effect so toggling the setting takes
    // effect immediately — rebuilding the terminal here would wipe scrollback.
    // Declared after the terminal effect so xtermRef is populated on mount.
    useEffect(() => {
        const term = xtermRef.current
        if (!term || !fileLinksEnabled) return

        const linkProvider = registerFilePathLinks(term, cwd)
        return () => {
            // The terminal may already be disposed when cwd changes; that
            // tears the provider down with it.
            try {
                linkProvider.dispose()
            } catch {
                // no-op
            }
        }
    }, [fileLinksEnabled, id, cwd])

    // Session links reuse WebLinksAddon with their own pattern, so wrapping and
    // wide-character handling match ordinary web links.
    const sessionLinksEnabled = Boolean(onSessionLink)
    useEffect(() => {
        const term = xtermRef.current
        if (!term || !sessionLinksEnabled) return

        const sessionLinksAddon = new WebLinksAddon(
            (event, uri) => { if (!isMenuPress(event)) onSessionLinkRef.current?.(uri) },
            { urlRegex: SESSION_LINK_REGEX }
        )
        term.loadAddon(sessionLinksAddon)
        return () => {
            try {
                sessionLinksAddon.dispose()
            } catch {
                // The terminal may already be disposed; that tears the addon down with it.
            }
        }
    }, [sessionLinksEnabled, id, cwd])

    // Plain-text links for the app schemes the user allowed (`obsidian://…`).
    // The addon's own pattern only knows http(s); OSC 8 links need no detector.
    const linkSchemesKey = linkSchemes.join(',')
    useEffect(() => {
        const term = xtermRef.current
        const urlRegex = buildLinkSchemeRegex(linkSchemesKey ? linkSchemesKey.split(',') : [])
        if (!term || !urlRegex) return

        const appLinksAddon = new WebLinksAddon(
            (event, uri) => { if (!isMenuPress(event)) openLinkExternally(uri, linkSchemesRef.current) },
            { urlRegex }
        )
        term.loadAddon(appLinksAddon)
        return () => {
            try {
                appLinksAddon.dispose()
            } catch {
                // The terminal may already be disposed; that tears the addon down with it.
            }
        }
    }, [linkSchemesKey, id, cwd])

    // Context menu handlers
    const closeContextMenu = useCallback(() => {
        setContextMenu(NO_CONTEXT_MENU)
    }, [])

    // The selection may be only a piece of a path, so each candidate is tried until one exists on disk.
    const openPathInEditor = useCallback(async (candidates: string[]) => {
        for (const text of candidates) {
            // Parse line:column if present (e.g., file.ts:42:10)
            const match = text.match(/^(.+?)(?::(\d+))?(?::(\d+))?$/)
            if (!match) continue
            const line = match[2] ? parseInt(match[2], 10) : undefined
            const column = match[3] ? parseInt(match[3], 10) : undefined
            const result = await window.api.openFileInEditor(match[1], cwd, line, column)
            if (result.success) return
        }
    }, [cwd])

    const revealPathInFinder = useCallback(async (candidates: string[]) => {
        for (const text of candidates) {
            // Remove line:column suffix if present
            if (await window.api.revealInFinder(text.replace(/:\d+(:\d+)?$/, ''), cwd)) return
        }
    }, [cwd])

    const handleOpenInEditor = useCallback(async () => {
        const candidates = contextMenu.pathCandidates
        closeContextMenu()
        await openPathInEditor(candidates)
    }, [contextMenu.pathCandidates, closeContextMenu, openPathInEditor])

    const handleRevealInFinder = useCallback(async () => {
        const candidates = contextMenu.pathCandidates
        closeContextMenu()
        await revealPathInFinder(candidates)
    }, [contextMenu.pathCandidates, closeContextMenu, revealPathInFinder])

    // Shortcuts (report 7d7abfff): the same two actions on the selected path, or on the session folder.
    useEffect(() => {
        const handleOpenPath = (event: Event) => {
            const { sessionId, target } = (event as CustomEvent<OpenPathRequest>).detail
            if (sessionId !== id) return
            const term = xtermRef.current
            const selected = term?.getSelection().trim() ?? ''
            const candidates = (term && selectedPathCandidates(term)) ?? (selected ? [selected] : [])
            if (target === 'finder') {
                void (candidates.length ? revealPathInFinder(candidates) : window.api.revealInFinder(cwd))
            } else {
                void (candidates.length ? openPathInEditor(candidates) : window.api.openInEditor(cwd))
            }
        }
        window.addEventListener(OPEN_PATH_EVENT, handleOpenPath)
        return () => window.removeEventListener(OPEN_PATH_EVENT, handleOpenPath)
    }, [id, cwd, openPathInEditor, revealPathInFinder])

    useEffect(() => {
        const handlePage = (event: Event) => {
            const { sessionId, direction } = (event as CustomEvent<{ sessionId: string; direction: 1 | -1 }>).detail
            const term = xtermRef.current
            if (sessionId !== id || !term) return
            term.scrollLines(direction * Math.max(1, term.rows - 1))
        }
        window.addEventListener(PAGE_EVENT, handlePage)
        return () => window.removeEventListener(PAGE_EVENT, handlePage)
    }, [id])

    const handleOpenAsLink = useCallback(async () => {
        let text = contextMenu.selectedText
        closeContextMenu()

        // Add https:// if no protocol
        if (!/^https?:\/\//i.test(text)) {
            text = `https://${text}`
        }
        await window.api.openExternal(text)
    }, [contextMenu.selectedText, closeContextMenu])

    const handleOpenInApp = useCallback(() => {
        const address = contextMenu.address
        closeContextMenu()
        if (address) onOpenLinkInApp?.(id, address)
    }, [contextMenu.address, closeContextMenu, onOpenLinkInApp, id])

    // Close context menu on click outside
    useEffect(() => {
        const handleClickOutside = () => {
            if (contextMenu.visible) {
                closeContextMenu()
            }
        }

        if (contextMenu.visible) {
            document.addEventListener('click', handleClickOutside)
            document.addEventListener('contextmenu', handleClickOutside)
        }

        return () => {
            document.removeEventListener('click', handleClickOutside)
            document.removeEventListener('contextmenu', handleClickOutside)
        }
    }, [contextMenu.visible, closeContextMenu])


    // 파일 드래그 앤 드롭 핸들러
    // 파일을 터미널로 드래그하면 경로가 입력됨
    const handleDragOver = (e: React.DragEvent) => {
        e.preventDefault()
        e.stopPropagation()
    }

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault()
        e.stopPropagation()

        const files = e.dataTransfer.files
        if (files.length > 0) {
            // 파일 경로들을 공백으로 구분하여 입력
            // 경로에 공백이 있으면 이스케이프 처리
            const paths = Array.from(files)
                .map(file => {
                    // Electron 9.0+ requires webUtils.getPathForFile()
                    // file.path is deprecated and removed in newer Electron versions
                    const filePath = window.api.getFilePath(file)
                    // 공백이 포함된 경로는 백슬래시로 이스케이프
                    return filePath.replace(/ /g, '\\ ')
                })
                .join(' ')

            // 터미널에 경로 입력
            if (xtermRef.current) {
                window.api.writeTerminal(id, paths)
            }
        }
    }

    const onRemoteInput = remote && !hasChat ? () => noteRemoteTyping(id) : undefined
    return (
        <div
            // clip, not hidden: a grid larger than the box (another Mac's size, a hidden terminal) must not make an
            // ancestor scrollable, or focusing the cursor scrolls the whole pane away.
            className="w-full h-full relative overflow-clip"
            onDragOver={handleDragOver}
            onDrop={handleDrop}
            onClick={() => onFocus?.(id)}
            onFocus={() => onFocus?.(id)}
        >
            <div
                className="w-full h-full"
                ref={terminalRef}
                onKeyDownCapture={onRemoteInput}
                onCompositionStartCapture={onRemoteInput}
                onPasteCapture={onRemoteInput}
            />
            <HostWaitingNotice id={id} />
            {visible && !covered && linkHint && onOpenLinkInApp && createPortal(
                <div
                    role="tooltip"
                    className="pointer-events-none fixed z-[9998] whitespace-nowrap rounded bg-gray-800 px-2 py-1 text-xs text-gray-100 shadow-lg"
                    style={{ left: Math.max(8, Math.min(linkHint.x, window.innerWidth - BROWSER_LINK_HINT_WIDTH)), top: Math.max(0, linkHint.y - 30) }}
                >
                    {browserLinkHint}
                </div>,
                document.body
            )}
            {hostSizeNote && !fitAsking && (
                <HostSizeNote
                    host={hostSizeNote}
                    box={hostSizeNote.box}
                    refused={fitRefused}
                    onFit={() => {
                        void fitHere('asked')
                        xtermRef.current?.focus()
                    }}
                />
            )}

            {/* Context Menu - rendered via Portal to avoid transform issues */}
            {contextMenu.visible && createPortal(
                <div
                    className="fixed z-[9999] bg-gray-800 border border-gray-600 rounded-lg shadow-xl py-1 min-w-[180px]"
                    style={{ left: contextMenu.x, top: contextMenu.y }}
                    onClick={(e) => e.stopPropagation()}
                >
                    {!contextMenu.onLink && <><button
                        className="w-full px-3 py-2 text-left text-sm text-gray-200 hover:bg-gray-700 flex items-center gap-2"
                        onClick={handleOpenInEditor}
                    >
                        <Code size={14} />
                        Open in Editor
                    </button>
                    <button
                        className="w-full px-3 py-2 text-left text-sm text-gray-200 hover:bg-gray-700 flex items-center gap-2"
                        onClick={handleRevealInFinder}
                    >
                        <FolderOpen size={14} />
                        Reveal in Finder
                    </button></>}
                    <button
                        className="w-full px-3 py-2 text-left text-sm text-gray-200 hover:bg-gray-700 flex items-center gap-2"
                        onClick={handleOpenAsLink}
                    >
                        <ExternalLink size={14} />
                        Open as Link
                    </button>
                    {contextMenu.address && onOpenLinkInApp && (
                        <button
                            data-testid="terminal-menu-link-in-app"
                            title="In the Browser tab, inside CLI Manager"
                            className="w-full px-3 py-2 text-left text-sm text-gray-200 hover:bg-gray-700 flex items-center gap-2"
                            onClick={handleOpenInApp}
                        >
                            <Globe size={14} />
                            Open in App
                        </button>
                    )}
                </div>,
                document.body
            )}

            {/* Floating Scroll Buttons */}
            {(keyboardSettings?.showScrollButtons ?? true) && (
                <div className="absolute right-2 bottom-20 flex flex-col gap-2 z-40 opacity-40 hover:opacity-100 transition-opacity duration-200">
                    <button
                        onClick={() => xtermRef.current?.scrollToTop()}
                        className="w-8 h-8 bg-blue-600/80 hover:bg-blue-500 backdrop-blur-sm rounded-lg flex items-center justify-center transition-all duration-200 shadow-lg hover:shadow-xl hover:scale-110"
                        title="Scroll to top (⌘↑)"
                    >
                        <ChevronUp size={18} className="text-white" />
                    </button>
                    <button
                        onClick={() => xtermRef.current?.scrollToBottom()}
                        className="w-8 h-8 bg-blue-600/80 hover:bg-blue-500 backdrop-blur-sm rounded-lg flex items-center justify-center transition-all duration-200 shadow-lg hover:shadow-xl hover:scale-110"
                        title="Scroll to bottom (⌘↓)"
                    >
                        <ChevronDown size={18} className="text-white" />
                    </button>
                </div>
            )}
        </div>
    )
}
