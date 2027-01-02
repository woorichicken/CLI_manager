import { useCallback, useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import type { PhoneRole, PhoneTerminalClientMessage, PhoneTerminalServerMessage } from '../../../shared/phone'
import { PHONE_API, PHONE_ENTER_GAP_MS, PHONE_INPUT_ACK_MS, PHONE_MAX_INPUT_LENGTH } from '../../../shared/phone'
import { socketUrl } from './api'
import { keepDrawing } from '../../../shared/terminalCopy'
import { keepViewportInSync } from './xtermViewportSync'

/**
 * One phone view of a Mac terminal: xterm.js drawn at the Mac pty's size, fed by the
 * phone server's socket — the mirror's snapshot first, then live output (invariant 6).
 * It has no way to resize the pty: the only message it sends is input.
 */

export type TerminalStatus = 'connecting' | 'live' | 'exited' | 'closed'

/**
 * Reconnecting (ovis src/lib/ws.ts:37-38, 175-179): the wait doubles from 250 ms up to 5 s and
 * starts over only after a connection that stayed 10 s; coming back to the page or to the
 * network tries at once — iOS drops a backgrounded page's sockets, so the usual reason for a
 * closed socket is a phone taken out of a pocket, and 2 s of a dead screen then is the wait.
 */
export function reconnectDelay(retries: number): number {
    return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** retries)
}
/** the phone terminal's colours — the wrapped view draws with the same */
export const TERMINAL_THEME = { background: '#0f0f12', foreground: '#e0e0e0', cursor: '#ffffff' }
const RECONNECT_BASE_MS = 250
const RECONNECT_MAX_MS = 5000
const STABLE_MS = 10_000
const NO_CONFIRMATION = 'No confirmation. Check the terminal before sending again.'
/** Away from the page this long, the socket is not trusted on return — the chat's rule (phoneChatTransport.ts). */
const STALE_AFTER_MS = 5_000
/** A screen that takes longer than this to draw no longer keeps a line from being sent. */
const DRAW_WAIT_MS = 3_000
export const FONT_SIZE = 13
/** before the bundled font has loaded, and for what it does not hold (box drawing, symbols) */
const FALLBACK_FONT = 'Menlo, "SF Mono", Monaco, "Courier New", monospace'
/** the phone page's own font first (phone.css, G3): Hangul exactly two Latin cells wide */
export const FONT = `"CLIM Phone Mono", ${FALLBACK_FONT}`
const FONT_FACE = `${FONT_SIZE}px "CLIM Phone Mono"`

/**
 * xterm measures a cell once per font: a terminal opened before the font arrived would keep the
 * fallback's cell. So it opens with the fallback and switches when the font is in (a new family
 * string makes xterm measure again).
 */
function bundledFontLoaded(): boolean {
    try {
        return document.fonts.check(FONT_FACE)
    } catch {
        return false
    }
}

export interface PhoneTerminalHandle {
    status: TerminalStatus
    /** the number of the connection whose screen is on the grid; 0 until this one's is, when it holds the last one's or nothing */
    drawn: number
    /** the same, right now: a key pressed before React has drawn a lost connection asks here */
    isDrawn(): boolean
    /** this connection's screen came and is still not drawn after DRAW_WAIT_MS */
    late: boolean
    size: { cols: number; rows: number } | null
    /** what the server says this device may do */
    role: PhoneRole | null
    /** the last refusal from the server, shown briefly */
    notice: string | null
    /** bumps when the cell size changed without a new grid size (the bundled font arrived) */
    fontVersion: number
    send(data: string): boolean
    /** The line stays in its field until the Mac confirms both the text and Enter. */
    linePending: boolean
    sendLine(text: string, accepted?: () => void): boolean
    applicationCursorKeys(): boolean
    scrollPages(pages: number): void
    scrollToBottom(): void
    scrollLines(lines: number): void
    /** the xterm under the view — the wrapped view (terminalFold.ts) reads its buffer */
    terminal(): Terminal | null
    /** called (once a frame at most) when what the grid shows changed: output, a scroll, a new size */
    subscribe(listener: () => void): () => void
}

export function usePhoneTerminal(sessionId: string, host: React.RefObject<HTMLDivElement | null>): PhoneTerminalHandle {
    const termRef = useRef<Terminal | null>(null)
    const listeners = useRef(new Set<() => void>())
    const socketRef = useRef<WebSocket | null>(null)
    /** Lines whose Enter is still to go on this connection. */
    const entersDue = useRef(0)
    const lineAck = useRef(false)
    const elapsedMs = useRef<() => number>(() => 0)
    const [linePending, setLinePending] = useState(false)
    const nextLine = useRef(0)
    const pending = useRef<{ id: number; finish: (accepted: boolean, uncertain?: boolean) => void } | null>(null)
    const afterEnters = useRef<(() => void) | null>(null)
    const [status, setStatus] = useState<TerminalStatus>('connecting')
    const [drawn, setDrawn] = useState(0)
    const drawnRef = useRef(0)
    const [late, setLate] = useState(false)
    const [size, setSize] = useState<{ cols: number; rows: number } | null>(null)
    const [role, setRole] = useState<PhoneRole | null>(null)
    const [notice, setNotice] = useState<string | null>(null)
    const noticeTimer = useRef<number | null>(null)
    const showNotice = useCallback((message: string): void => {
        setNotice(message)
        if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current)
        noticeTimer.current = window.setTimeout(() => setNotice(null), 4000)
    }, [])
    const [fontVersion, setFontVersion] = useState(0)

    useEffect(() => {
        const element = host.current
        if (!element) return
        const term = new Terminal({
            theme: { ...TERMINAL_THEME, selectionBackground: 'rgba(255, 255, 255, 0.3)' },
            fontFamily: bundledFontLoaded() ? FONT : FALLBACK_FONT,
            fontSize: FONT_SIZE,
            scrollback: 5000,
            // same rule as the desktop view: a CLI's full clear goes to scrollback, not away
            scrollOnEraseInDisplay: true,
            // the phone types through the key bar and the input line, never xterm's own textarea
            disableStdin: true,
            cursorBlink: false,
            allowProposedApi: true
        })
        let ended: string | undefined
        const copy = keepDrawing(term, () => {
            ended = undefined
            const socket = socketRef.current
            const anew = (): void => { if (socketRef.current === socket) connectAnew() }
            // on another connection the Enter would not follow its text
            if (entersDue.current > 0) afterEnters.current = anew
            else anew()
        })
        term.open(element)
        termRef.current = term
        if (term.options.fontFamily !== FONT) {
            document.fonts
                ?.load(FONT_FACE)
                .then(() => {
                    if (termRef.current !== term) return
                    term.options.fontFamily = FONT
                    setFontVersion((version) => version + 1)
                })
                .catch(() => undefined) // not loaded: the fallback stays
        }
        let frame = 0
        // a snapshot is on its way into the emptied grid: what it shows until then is not the Mac's screen
        let filling = false
        const changed = (): void => {
            if (frame || filling || listeners.current.size === 0) return
            frame = window.requestAnimationFrame(() => {
                frame = 0
                if (filling) return
                for (const listener of listeners.current) listener()
            })
        }
        // the bundled font changes the cell size after the snapshot: the scroll area must follow, or a drag can't scroll
        const watchers = [term.onWriteParsed(changed), term.onScroll(changed), term.onResize(changed), keepViewportInSync(term)]

        let stopped = false
        let retry: number | null = null
        let retries = 0
        let liveSince = 0
        let connection = 0
        let drawWait: number | null = null
        const markDrawn = (value: number): void => {
            if (drawWait !== null) window.clearTimeout(drawWait)
            drawWait = null
            drawnRef.current = value
            setDrawn(value)
            setLate(false)
        }
        const open = (): void => {
            const number = ++connection
            setStatus(current => number > 1 && current === 'exited' ? current : 'connecting')
            markDrawn(0)
            const known = ended ? '&ended=' + encodeURIComponent(ended) : ''
            let last = { clock: performance.now(), date: Date.now() }
            let elapsed = 0
            // step by step: a phone's clock that was set and set back must not count as time that went by later
            elapsedMs.current = () => {
                const now = { clock: performance.now(), date: Date.now() }
                elapsed += Math.max(now.clock - last.clock, now.date - last.date)
                last = now
                return elapsed
            }
            const socket = new WebSocket(socketUrl(`${PHONE_API.terminal}?session=${encodeURIComponent(sessionId)}${known}`))
            lineAck.current = false
            socketRef.current = socket
            socket.onmessage = (event) => {
                let message: PhoneTerminalServerMessage
                try {
                    message = JSON.parse(String(event.data)) as PhoneTerminalServerMessage
                } catch {
                    return
                }
                switch (message.type) {
                    case 'snapshot': {
                        ended = undefined
                        lineAck.current = message.lineAck === true
                        let above = 0
                        filling = true
                        drawWait = window.setTimeout(() => setLate(true), DRAW_WAIT_MS)
                        // what was still waiting to be drawn belongs to the screen before
                        term.write('', () => {
                            if (termRef.current !== term) return
                            // read further up: as far from the end after the new history as before it, as the chat keeps its place
                            above = term.buffer.active.baseY - term.buffer.active.viewportY
                            term.reset()
                            term.resize(message.cols, message.rows)
                            copy.restored(null)
                        })
                        term.write(message.data, () => {
                            if (termRef.current !== term) return
                            filling = false
                            if (above > 0) term.scrollLines(-above)
                            // after what arrived with it: the output held for this view follows its snapshot at once
                            term.write('', () => {
                                if (termRef.current !== term || socketRef.current !== socket) return
                                if (message.exited) ended = message.screenId
                                markDrawn(number)
                            })
                            changed()
                        })
                        setSize({ cols: message.cols, rows: message.rows })
                        setRole(message.role)
                        setStatus(message.exited ? 'exited' : 'live')
                        liveSince = message.exited ? 0 : Date.now()
                        break
                    }
                    case 'output':
                        term.write(message.data)
                        break
                    case 'size':
                        term.write('', () => term.resize(message.cols, message.rows))
                        setSize({ cols: message.cols, rows: message.rows })
                        break
                    case 'exit':
                        setStatus('exited')
                        break
                    case 'accepted':
                        if (pending.current?.id === message.lineId) pending.current.finish(true)
                        break
                    case 'error':
                        if (pending.current && pending.current.id === message.lineId) pending.current.finish(false)
                        showNotice(message.message)
                        break
                }
            }
            socket.onclose = () => {
                if (socketRef.current === socket) {
                    socketRef.current = null
                    pending.current?.finish(false, true)
                }
                if (stopped) return
                setStatus((current) => (current === 'exited' ? current : 'closed'))
                markDrawn(0)
                if (liveSince && Date.now() - liveSince >= STABLE_MS) retries = 0
                liveSince = 0
                retry = window.setTimeout(() => {
                    retry = null
                    if (!stopped) open()
                }, reconnectDelay(retries++))
            }
        }
        open()
        const connectAnew = (): void => {
            const old = socketRef.current
            if (stopped || retry !== null) return
            if (old) {
                afterEnters.current = null
                pending.current?.finish(false, true)
                old.onclose = null
                old.onmessage = null
                old.close()
            }
            liveSince = 0
            open()
        }
        // Back on the page or the network: a waiting retry goes now. Back after a while away, the socket may look open and
        // be dead (Android froze the page): a line typed into it was cleared from the box and never reached the Mac.
        let hiddenAt: number | null = null
        const now = (event: Event): void => {
            if (document.visibilityState !== 'visible') {
                hiddenAt ??= Date.now()
                return
            }
            const away = (hiddenAt !== null && Date.now() - hiddenAt >= STALE_AFTER_MS) || (event as PageTransitionEvent).persisted === true
            hiddenAt = null
            if (stopped) return
            if (retry !== null) {
                window.clearTimeout(retry)
                retry = null
                open()
            } else if (away) connectAnew()
        }
        document.addEventListener('visibilitychange', now)
        window.addEventListener('online', now)
        window.addEventListener('pageshow', now)

        return () => {
            stopped = true
            document.removeEventListener('visibilitychange', now)
            window.removeEventListener('online', now)
            window.removeEventListener('pageshow', now)
            if (retry !== null) window.clearTimeout(retry)
            if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current)
            if (drawWait !== null) window.clearTimeout(drawWait)
            if (frame) window.cancelAnimationFrame(frame)
            for (const watcher of watchers) watcher.dispose()
            afterEnters.current = null
            pending.current?.finish(false)
            socketRef.current?.close()
            socketRef.current = null
            term.dispose()
            termRef.current = null
        }
    }, [sessionId, host, showNotice])

    const send = useCallback((data: string): boolean => {
        const socket = socketRef.current
        if (!socket || socket.readyState !== WebSocket.OPEN || !data) return false
        const message: PhoneTerminalClientMessage = { type: 'input', data, elapsedMs: lineAck.current ? elapsedMs.current() : undefined }
        socket.send(JSON.stringify(message))
        return true
    }, [])

    const sendLine = useCallback((text: string, accepted?: () => void): boolean => {
        const socket = socketRef.current
        if (!socket || socket.readyState !== WebSocket.OPEN || pending.current) return false
        // the Mac would refuse the text and still take the Enter after it
        if (text.length > PHONE_MAX_INPUT_LENGTH) {
            showNotice(`Input is limited to ${PHONE_MAX_INPUT_LENGTH} characters at a time.`)
            return false
        }
        if (!text) return send('\r')
        entersDue.current++
        const done = (): void => {
            if (--entersDue.current > 0) return
            const then = afterEnters.current
            afterEnters.current = null
            then?.()
        }
        if (!lineAck.current) {
            // Older Macs take separate keystrokes on the same socket.
            send(text)
            setNotice(null)
            accepted?.()
            window.setTimeout(() => {
                if (socketRef.current === socket) send('\r')
                done()
            }, PHONE_ENTER_GAP_MS)
            return true
        }
        const id = ++nextLine.current
        setLinePending(true)
        const timer = window.setTimeout(() => pending.current?.finish(false, true), PHONE_INPUT_ACK_MS)
        pending.current = {
            id,
            finish: (ok, uncertain) => {
                window.clearTimeout(timer)
                pending.current = null
                setLinePending(false)
                if (ok) {
                    setNotice(null)
                    accepted?.()
                } else if (uncertain) showNotice(NO_CONFIRMATION)
                done()
            }
        }
        const message: PhoneTerminalClientMessage = { type: 'line', data: text, lineId: id, elapsedMs: elapsedMs.current() }
        socket.send(JSON.stringify(message))
        return true
    }, [showNotice, send])

    const subscribe = useCallback((listener: () => void) => {
        listeners.current.add(listener)
        return () => {
            listeners.current.delete(listener)
        }
    }, [])

    return {
        status,
        drawn,
        isDrawn: () => drawnRef.current > 0,
        late,
        size,
        role,
        notice,
        fontVersion,
        send,
        sendLine,
        linePending,
        applicationCursorKeys: () => termRef.current?.modes.applicationCursorKeysMode ?? false,
        scrollPages: (pages) => termRef.current?.scrollPages(pages),
        scrollToBottom: () => termRef.current?.scrollToBottom(),
        scrollLines: (lines) => termRef.current?.scrollLines(lines),
        terminal: () => termRef.current,
        subscribe
    }
}
