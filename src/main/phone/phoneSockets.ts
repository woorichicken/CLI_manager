import type { WebSocket } from 'ws'
import type { PhoneRole, PhoneTerminalServerMessage } from '../../shared/phone'
import { PHONE_ENTER_GAP_MS, PHONE_INPUT_ACK_MS, PHONE_MAX_INPUT_LENGTH } from '../../shared/phone'
import type { TerminalEventBus } from '../TerminalManager'

/**
 * The phone's two sockets.
 *
 * Terminal: the mirror's snapshot first, then live output, in order (invariant 6). The
 * phone draws at the Mac's size and is told when the Mac's window changes it. Input
 * from a `drive` connection goes to the pty like typed keys and lands in the session's
 * event log as from the phone. There is no resize message: one that arrives is answered
 * with an error and changes nothing — a phone must never repaint the Mac's agent at 40
 * columns (invariant 2; the width change is the cut-off case not fixed yet).
 *
 * Chat events: the revision each time the conversation, the working state or the
 * question changes, so the page fetches only then — and `{ type: 'threads' }` when a chip
 * under one of its replies changes (a thread's status, name, replies; phone gap ③), so the
 * page reads the threads again without a second socket.
 */

/** A phone that cannot keep up (a tunnel gone quiet) is dropped instead of buffered forever. */
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024
/** Proxies and phones drop sockets that say nothing; a ping keeps them. */
const PING_MS = 25_000

export interface PhoneSocketDeps {
    terminals: {
        attachRemote(id: string, sink: (data: string) => void): Promise<{ snapshot: string | null; cols: number; rows: number; detach: () => void } | null>
        writeInput(id: string, data: string): boolean
        attachedPty?(id: string): unknown
        isAlive?(id: string): boolean
        exitedScreenId?(id: string): string | undefined
        hasTerminal?(id: string): boolean
        awaitsNewShell?(id: string): boolean
        events: TerminalEventBus
    }
    recordPhoneInput(sessionId: string, detail: string): void
    /** see PhoneApiDeps.personWrites */
    personWrites?(sessionId: string): void
    /** ConversationService subscription for one socket; returns the unsubscribe */
    subscribeConversation(sessionId: string, onChange: (revision: number) => void): () => void
    /** the thread chips' tick for one parent (main chatThreads.ts); returns the unsubscribe. Absent: no thread events */
    subscribeThreads?(sessionId: string, onChange: () => void): () => void
    sessionExists(id: string): boolean
    /** tests: count of resize messages refused, read from main */
    onResizeRefused?(sessionId: string): void
}

function keepAlive(ws: WebSocket): () => void {
    let alive = true
    ws.on('pong', () => {
        alive = true
    })
    const timer = setInterval(() => {
        if (!alive) {
            ws.terminate()
            return
        }
        alive = false
        ws.ping()
    }, PING_MS)
    return () => clearInterval(timer)
}

interface FinishingLine { sessionId: string; keys: string[]; length: number }
const finishingLines = new Set<FinishingLine>()

/** Sessions with a line from a phone whose Enter, and what was typed behind it, is not in yet. */
export function phoneLinesUnderway(): string[] {
    return [...finishingLines].map((line) => line.sessionId)
}

/**
 * `stillAllowed`: the access this socket was opened with, asked again before each input — a revoked
 * device's socket is only closing (ws keeps emitting its frames until the phone answers the close).
 */
export function handleTerminalSocket(ws: WebSocket, sessionId: string, role: PhoneRole, deps: PhoneSocketDeps, stillAllowed: () => boolean, ended?: string | null): void {
    let ready = false
    let exitedDuringAttach = false
    let showingExit = false
    let closed = false
    const queued: string[] = []
    const shellExited = (): boolean =>
        deps.terminals.hasTerminal?.(sessionId) !== false && deps.terminals.isAlive?.(sessionId) === false && !deps.terminals.awaitsNewShell?.(sessionId)
    let detach: (() => void) | null = null
    const stopPing = keepAlive(ws)

    const sendMessage = (message: PhoneTerminalServerMessage): void => {
        if (closed || ws.readyState !== ws.OPEN) return
        if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
            ws.close(4408, 'too slow')
            return
        }
        ws.send(JSON.stringify(message))
    }
    const sink = (data: string): void => {
        if (ready) sendMessage({ type: 'output', data })
        else queued.push(data)
    }
    const onResized = (id: string, cols: number, rows: number): void => {
        if (id === sessionId) sendMessage({ type: 'size', cols, rows })
    }
    const reconnect = (id: string): void => {
        if (id === sessionId) ws.close(1000, 'terminal changed')
    }
    const onExited = (id: string): void => {
        if (showingExit) return reconnect(id)
        if (id !== sessionId || deps.terminals.awaitsNewShell?.(sessionId)) return
        if (!ready) {
            exitedDuringAttach = true
            return
        }
        sendMessage({ type: 'exit' })
        ws.close(1000, 'exited')
    }
    deps.terminals.events.on('resized', onResized)
    deps.terminals.events.on('exited', onExited)

    const cleanup = (): void => {
        if (closed) return
        closed = true
        stopPing()
        detach?.()
        deps.terminals.events.off('resized', onResized)
        deps.terminals.events.off('exited', onExited)
        deps.terminals.events.off('created', reconnect)
        deps.terminals.events.off('startFailed', reconnect)
    }
    ws.on('close', cleanup)
    ws.on('error', cleanup)

    let earliestStart = performance.now()
    let typed = false
    let tooLate = false
    let finishingLine: FinishingLine | null = null
    ws.on('message', (raw) => {
        // closing (revoked, Phone off, exited) or no longer allowed: nothing more reaches the pty
        if (closed || tooLate || showingExit || ws.readyState !== ws.OPEN || !stillAllowed()) return
        let message: { type?: unknown; data?: unknown; lineId?: unknown; elapsedMs?: unknown } | null = null
        try {
            message = JSON.parse(String(raw))
        } catch {
            message = null
        }
        if (!message || typeof message !== 'object') {
            sendMessage({ type: 'error', reason: 'bad_message', message: 'Not a message.' })
            return
        }
        if (message.type !== 'input' && message.type !== 'line') {
            const sizeLike = message.type === 'resize' || 'cols' in message || 'rows' in message
            if (sizeLike) deps.onResizeRefused?.(sessionId)
            sendMessage(
                sizeLike
                    ? { type: 'error', reason: 'resize_not_allowed', message: 'The phone shows the Mac terminal at its own size.' }
                    : { type: 'error', reason: 'bad_message', message: 'Unknown message.' }
            )
            return
        }
        const lineId = message.type === 'line' && typeof message.lineId === 'number' && Number.isSafeInteger(message.lineId) ? message.lineId : undefined
        if (message.type === 'line' && lineId === undefined) {
            sendMessage({ type: 'error', reason: 'bad_message', message: 'Invalid line number.' })
            return
        }
        if (role !== 'drive') {
            sendMessage({ type: 'error', lineId, reason: 'view_only', message: 'This device can only watch.' })
            return
        }
        if (typeof message.data !== 'string' || message.data.length === 0) return
        const pending = lineId === undefined ? finishingLine : null
        if ((pending?.length ?? 0) + message.data.length > PHONE_MAX_INPUT_LENGTH) {
            sendMessage({ type: 'error', lineId, reason: 'too_large', message: `Input is limited to ${PHONE_MAX_INPUT_LENGTH} characters at a time.` })
            return
        }
        if (typeof message.elapsedMs === 'number' && Number.isFinite(message.elapsedMs) && message.elapsedMs >= 0) {
            const estimatedStart = performance.now() - message.elapsedMs
            earliestStart = Math.min(earliestStart, estimatedStart)
            if (estimatedStart - earliestStart >= PHONE_INPUT_ACK_MS) {
                sendMessage({ type: 'error', lineId, reason: 'input_refused', message: 'Input arrived too late. Check the terminal and try again.' })
                // what was typed after it, and is on its way too, was meant to follow it: the phone connects anew
                tooLate = true
                if (!finishingLine) ws.close(1000, 'late input')
                return
            }
        }
        if (pending) {
            pending.keys.push(message.data)
            pending.length += message.data.length
            return
        }
        if (!typed) {
            typed = true
            deps.personWrites?.(sessionId)
        }
        const refused = (lineId?: number): void => sendMessage({
            type: 'error', lineId, reason: 'input_refused', message: 'The terminal did not accept the input. Check the connection.'
        })
        const starting = lineId !== undefined && deps.terminals.hasTerminal?.(sessionId) === false
        if (shellExited()) return refused(lineId)
        if (lineId !== undefined && (finishingLine || deps.terminals.awaitsNewShell?.(sessionId))) return refused(lineId)
        const pty = deps.terminals.attachedPty?.(sessionId)
        if (!deps.terminals.writeInput(sessionId, message.data)) return refused(lineId)
        deps.recordPhoneInput(sessionId, 'typed in the terminal')
        if (lineId === undefined) return

        // Accepted input stays with this terminal even when the phone stops listening.
        const canWrite = (): boolean => stillAllowed() && deps.sessionExists(sessionId) && (starting ||
            (deps.terminals.isAlive?.(sessionId) !== false && deps.terminals.attachedPty?.(sessionId) === pty))
        const enter = (): void => {
            const keys = finishingLine?.keys ?? []
            if (finishingLine) finishingLines.delete(finishingLine)
            finishingLine = null
            if (!canWrite() || !deps.terminals.writeInput(sessionId, '\r')) {
                sendMessage({ type: 'error', lineId, reason: 'input_refused', message: 'Enter was not sent. Check the terminal before sending again.' })
                return
            }
            deps.recordPhoneInput(sessionId, 'typed in the terminal')
            sendMessage({ type: 'accepted', lineId })
            for (const key of keys) {
                if (!canWrite()) break
                if (deps.terminals.writeInput(sessionId, key)) deps.recordPhoneInput(sessionId, 'typed in the terminal')
                else refused()
            }
        }
        // Queue both parts for the same start. A running shell needs the usual gap.
        if (starting) return enter()
        finishingLine = { sessionId, keys: [], length: 0 }
        finishingLines.add(finishingLine)
        setTimeout(() => {
            enter()
            if (tooLate) ws.close(1000, 'late input')
        }, PHONE_ENTER_GAP_MS)
    })

    // Keep the socket idle until a new shell or a reconnect prompt. Even cached pages
    // that cannot tell us which screen they have should not retry just because it ended.
    const showExit = (): void => {
        showingExit = true
        detach?.()
        detach = null
        deps.terminals.events.off('resized', onResized)
        deps.terminals.events.on('created', reconnect)
        deps.terminals.events.on('startFailed', reconnect)
        sendMessage({ type: 'exit' })
    }
    if (ended && shellExited() && deps.terminals.exitedScreenId?.(sessionId) === ended) return showExit()

    void deps.terminals.attachRemote(sessionId, sink).then((attached) => {
        if (closed) {
            attached?.detach()
            return
        }
        const exited = exitedDuringAttach || shellExited()
        if (attached) {
            detach = attached.detach
            sendMessage({
                type: 'snapshot', data: attached.snapshot ?? '', cols: attached.cols, rows: attached.rows, role, lineAck: true,
                ...(exited ? { exited: true, screenId: attached.snapshot === null ? undefined : deps.terminals.exitedScreenId?.(sessionId) } : {})
            })
            for (const data of queued.splice(0)) sendMessage({ type: 'output', data })
        }
        if (attached && exited) return showExit()
        if (!attached) {
            sendMessage({ type: 'exit' })
            ws.close(1000, 'not running')
            cleanup()
            return
        }
        ready = true
    })
}

export function handleChatSocket(ws: WebSocket, sessionId: string, deps: PhoneSocketDeps): void {
    const stopPing = keepAlive(ws)
    const off = deps.subscribeConversation(sessionId, (revision) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'changed', revision }))
    })
    const threadsChanged = (): void => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'threads' }))
    }
    const offThreads = deps.subscribeThreads?.(sessionId, threadsChanged)
    // the page read its chat and chips before this socket subscribed (on opening the chat, or waking): a change in
    // between would be missed when another viewer already holds this parent's tick — read once more now
    ws.send(JSON.stringify({ type: 'changed', revision: 0 }))
    if (offThreads) threadsChanged()
    let done = false
    const cleanup = (): void => {
        if (done) return
        done = true
        stopPing()
        off()
        offThreads?.()
    }
    ws.on('close', cleanup)
    ws.on('error', cleanup)
    // the page sends nothing here
    ws.on('message', () => undefined)
}
