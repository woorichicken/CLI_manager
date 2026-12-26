import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { existsSync } from 'fs'
import { createInterface } from 'readline'
import {
    DICTATION_MAX_SECONDS,
    type DictationCancelReason,
    type DictationErrorCode,
    type DictationEvent,
    type DictationLocaleOption,
    type DictationLocalesResult,
    type DictationOutcome,
    type DictationStartContext,
    type DictationStartResult,
    type DictationStatus
} from '../shared/dictation'
import { addDictationResult, dictationTranscriptText, emptyDictationTranscript, type DictationTranscript } from '../shared/dictationTranscript'
import type { DictationRecorder } from './DictationLog'
import { appLog } from './appLog'

/**
 * Runs the dictation helper (native/dictation/main.swift) for the Chat view's mic button.
 * One run at a time — there is one microphone — owned by the window that started it.
 *
 * No Electron import, so the tests drive it with a fake helper (`CLIMANAGER_DICTATION_HELPER`).
 * index.ts registers the IPC and passes `send`.
 */

/** `status` answers in a few tens of ms; one that hangs must not hold the Chat view. */
const STATUS_TIMEOUT_MS = 5000
/** Mounting a Chat view per session asks for the status: answers this fresh are reused. */
const STATUS_CACHE_MS = 3000
/** The helper stops itself at DICTATION_MAX_SECONDS; past this, main stops waiting for it. */
const KILL_GRACE_MS = 10_000

export interface DictationServiceOptions {
    /** absolute path of the helper, or null when this build has none */
    helperPath(): string | null
    platform?: NodeJS.Platform
    /** delivers an event to the window that owns the run */
    send(owner: number, event: DictationEvent): void
    /** the dictation log (Settings › Chat view, default off); absent in tests that do not need it */
    recorder?: DictationRecorder
    /** configured locale (Settings › Chat › Dictation language); absent/empty follows Mac language */
    locale?: () => string | undefined
}

interface ActiveRun {
    id: number
    owner: number
    child: ChildProcessWithoutNullStreams
    /** `final` or `error` already reached the window: an exit after it is the normal end */
    settled: boolean
    cancelled: boolean
    /** why main killed it — the log tells Esc from a box that went away */
    cancelReason: DictationCancelReason
    /** the words across pauses (a result after a pause holds only the new words) */
    transcript: DictationTranscript
    killTimer: ReturnType<typeof setTimeout>
}

const HELPER_ERRORS = new Set<DictationErrorCode>([
    'speech_denied',
    'mic_denied',
    'no_microphone',
    'audio_failed',
    'recognition_failed',
    'unsupported'
])

const PERMISSION_STATES = new Set(['authorized', 'denied', 'restricted', 'notDetermined'])
const LOCALE_TAG = /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8}){0,3}$/

/** Accepts a plain locale tag (`en-US`, `ko_KR`, `zh-Hans-CN`); rejects empty strings, whitespace or flag-like text. */
export function normalizeDictationLocale(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined
    const trimmed = value.trim()
    return trimmed && LOCALE_TAG.test(trimmed) ? trimmed : undefined
}

function unavailable(reason: DictationStatus['reason']): DictationStatus {
    return { available: false, reason, locale: '', speech: 'unknown', mic: 'unknown' }
}

export class DictationService {
    private active: ActiveRun | null = null
    private nextId = 1
    private statusCache: { locale: string; value: DictationStatus; at: number } | null = null

    constructor(private readonly options: DictationServiceOptions) {}

    private helper(): string | null {
        if ((this.options.platform ?? process.platform) !== 'darwin') return null
        const helper = this.options.helperPath()
        return helper && existsSync(helper) ? helper : null
    }

    private configuredLocale(): string | undefined {
        return normalizeDictationLocale(this.options.locale?.())
    }

    async locales(): Promise<DictationLocalesResult> {
        const helper = this.helper()
        if (!helper) return { systemLocale: '', locales: [] }
        return await new Promise<DictationLocalesResult>((resolve) => {
            execFile(helper, ['locales'], { timeout: STATUS_TIMEOUT_MS }, (error, stdout) => {
                if (error) {
                    console.warn('[dictation] locales failed:', error.message)
                    resolve({ systemLocale: '', locales: [] })
                    return
                }
                resolve(parseLocales(stdout))
            })
        })
    }

    async status(): Promise<DictationStatus> {
        if ((this.options.platform ?? process.platform) !== 'darwin') return unavailable('not_mac')
        const helper = this.helper()
        if (!helper) return unavailable('no_helper')
        const locale = this.configuredLocale()
        const cacheKey = locale ?? ''
        if (this.statusCache && this.statusCache.locale === cacheKey && Date.now() - this.statusCache.at < STATUS_CACHE_MS) {
            return this.statusCache.value
        }
        const args = locale ? ['status', '--locale', locale] : ['status']
        const value = await new Promise<DictationStatus>((resolve) => {
            execFile(helper, args, { timeout: STATUS_TIMEOUT_MS }, (error, stdout) => {
                if (error) {
                    console.warn('[dictation] status failed:', error.message)
                    resolve(unavailable('helper_failed'))
                    return
                }
                resolve(parseStatus(stdout))
            })
        })
        this.statusCache = { locale: cacheKey, value, at: Date.now() }
        return value
    }

    start(owner: number, context: DictationStartContext = {}): DictationStartResult {
        const helper = this.helper()
        if (!helper) return { status: 'rejected', code: 'unsupported', message: 'Dictation is not available in this build.' }
        if (this.active) {
            return { status: 'rejected', code: 'busy', message: 'Dictation is already listening in another chat.' }
        }
        const id = this.nextId++
        // The answers can change at the first use (macOS asks): read them again next time.
        this.statusCache = null
        const recorder = this.options.recorder
        const locale = this.configuredLocale()
        let child: ChildProcessWithoutNullStreams
        try {
            // CLIMANAGER_DICTATION_DEBUG=1: the helper logs its microphone and audio levels (no sound vs. no words)
            const args = process.env.CLIMANAGER_DICTATION_DEBUG === '1' ? ['listen', '--debug'] : ['listen']
            if (locale) args.push('--locale', locale)
            const audioPath = recorder?.begin(id, owner, context).audioPath
            if (audioPath) args.push('--audio-out', audioPath)
            child = spawn(helper, args, { stdio: ['pipe', 'pipe', 'pipe'] })
        } catch (error) {
            recorder?.ended(id, 'discarded')
            return { status: 'rejected', code: 'helper_failed', message: error instanceof Error ? error.message : String(error) }
        }
        const run: ActiveRun = {
            id,
            owner,
            child,
            settled: false,
            cancelled: false,
            cancelReason: 'cancelled',
            transcript: emptyDictationTranscript(),
            killTimer: setTimeout(() => child.kill('SIGKILL'), DICTATION_MAX_SECONDS * 1000 + KILL_GRACE_MS)
        }
        this.active = run
        const deliver = (event: DictationEvent): void => {
            if (run.cancelled) return
            this.options.send(owner, event)
        }

        createInterface({ input: child.stdout }).on('line', (line) => {
            let event = parseHelperLine(id, line)
            if (!event || run.settled) return
            if (event.type === 'recognition-error') {
                const { domain, code, restarts } = event
                if (!run.cancelled && !run.child.stdin.writableEnded) {
                    appLog.event('dictation-recognition-error', { domain, code, restarts }, ['code'])
                }
                return
            }
            if (event.type === 'partial' || event.type === 'final') {
                run.transcript = addDictationResult(run.transcript, event.text)
                event = { ...event, text: dictationTranscriptText(run.transcript) }
            }
            if (event.type === 'final' || event.type === 'error') run.settled = true
            recorder?.heard(id, event, event.type === 'listening' ? listeningLocale(line) : undefined)
            deliver(event)
        })
        // the helper writes nothing there on purpose; macOS's own messages are worth a log line
        child.stderr.on('data', (chunk: Buffer) => console.warn('[dictation] helper:', chunk.toString().trim()))
        child.stdin.on('error', () => undefined) // a helper that already exited closes the pipe

        child.once('error', (error) => {
            console.warn('[dictation] helper did not start:', error.message)
        })
        child.once('close', (code, signal) => {
            clearTimeout(run.killTimer)
            if (this.active === run) this.active = null
            if (!run.settled) {
                run.settled = true
                // macOS ends a process with SIGABRT when the responsible app has no usage
                // description for what it asked — Speech Recognition, in a build without our Info.plist.
                const code_: DictationErrorCode = signal === 'SIGABRT' || code === 134 ? 'permission_setup' : 'helper_failed'
                const failure: DictationEvent = {
                    id,
                    type: 'error',
                    code: code_,
                    message:
                        code_ === 'permission_setup'
                            ? 'macOS stopped dictation: this build of CLI Manager cannot ask for Speech Recognition. Use an installed release.'
                            : `Dictation stopped unexpectedly (${signal ?? `exit ${code}`}).`
                }
                if (!run.cancelled) recorder?.heard(id, failure)
                deliver(failure)
            }
            recorder?.ended(id, run.cancelled ? run.cancelReason : undefined)
            deliver({ id, type: 'ended' })
        })
        return { status: 'started', id }
    }

    /** Stops listening; the helper still reports its last words as `final`. */
    stop(owner: number, id: number): void {
        const run = this.active
        if (!run || run.id !== id || run.owner !== owner) return
        if (!run.child.stdin.writableEnded) run.child.stdin.end('stop\n')
    }

    /**
     * Stops at once and drops the words not yet final; the window hears nothing more.
     * `reason`: Esc (`cancelled`) or the box went away (`discarded`) — only the dictation log reads it.
     */
    cancel(owner: number, id?: number, reason: DictationCancelReason = 'cancelled'): void {
        const run = this.active
        if (!run || run.owner !== owner || (id !== undefined && run.id !== id)) return
        if (run.cancelled) return
        run.cancelled = true
        run.cancelReason = reason
        run.child.kill('SIGTERM')
    }

    /** What the Chat view did with a finished run's words (sent / emptied) — for the dictation log. */
    report(owner: number, id: number, outcome: DictationOutcome): void {
        this.options.recorder?.report(id, owner, outcome)
    }

    /** A window closed or reloaded: its run must not keep the microphone open. */
    ownerGone(owner: number): void {
        this.cancel(owner, undefined, 'discarded')
        this.options.recorder?.ownerGone(owner)
    }

    /** App quit. */
    dispose(): void {
        if (this.active) this.active.child.kill('SIGTERM')
        this.options.recorder?.flush()
    }
}

export function parseLocales(stdout: string): DictationLocalesResult {
    try {
        const raw = JSON.parse(stdout.trim().split('\n').pop() ?? '') as Record<string, unknown>
        const systemLocale = typeof raw.systemLocale === 'string' ? raw.systemLocale.trim() : ''
        const list = Array.isArray(raw.locales) ? raw.locales : []
        const seen = new Set<string>()
        const locales: DictationLocaleOption[] = []
        for (const item of list) {
            if (!item || typeof item !== 'object') continue
            const row = item as Record<string, unknown>
            const id = normalizeDictationLocale(row.id)
            if (!id || seen.has(id)) continue
            seen.add(id)
            const rawLabel = typeof row.label === 'string' ? row.label.trim() : ''
            locales.push({ id, label: rawLabel || id })
        }
        return { systemLocale, locales }
    } catch {
        return { systemLocale: '', locales: [] }
    }
}

export function parseStatus(stdout: string): DictationStatus {
    try {
        const raw = JSON.parse(stdout.trim().split('\n').pop() ?? '') as Record<string, unknown>
        const permission = (value: unknown): DictationStatus['speech'] =>
            typeof value === 'string' && PERMISSION_STATES.has(value) ? (value as DictationStatus['speech']) : 'unknown'
        const supported = raw.supported === true && raw.onDevice === true
        return {
            available: supported,
            reason: supported ? null : 'unsupported',
            locale: typeof raw.locale === 'string' ? raw.locale : '',
            speech: permission(raw.speech),
            mic: permission(raw.mic)
        }
    } catch {
        return unavailable('helper_failed')
    }
}

/** The language a `listening` line names ("" when it names none). */
function listeningLocale(line: string): string {
    try {
        const raw = JSON.parse(line) as Record<string, unknown>
        return typeof raw.locale === 'string' ? raw.locale : ''
    } catch {
        return ''
    }
}

type RecognitionDiagnostic = {
    type: 'recognition-error'
    domain: 'kAFAssistantErrorDomain' | 'kLSRErrorDomain' | 'other'
    code: number
    restarts: number
}

export function parseLine(id: number, line: string): DictationEvent | null {
    const event = parseHelperLine(id, line)
    return event?.type === 'recognition-error' ? null : event
}

function parseHelperLine(id: number, line: string): DictationEvent | RecognitionDiagnostic | null {
    let raw: Record<string, unknown>
    try {
        raw = JSON.parse(line) as Record<string, unknown>
    } catch {
        return null
    }
    if (!raw || typeof raw !== 'object') return null
    const text = typeof raw.text === 'string' ? raw.text : ''
    switch (raw.type) {
        case 'listening':
            return { id, type: 'listening' }
        case 'partial':
            return { id, type: 'partial', text }
        case 'final':
            return { id, type: 'final', text }
        case 'recognition-error': {
            const { domain, code, restarts } = raw
            if (typeof code !== 'number' || !Number.isSafeInteger(code) ||
                typeof restarts !== 'number' || !Number.isSafeInteger(restarts) || restarts < 0) return null
            return {
                type: 'recognition-error',
                domain: domain === 'kAFAssistantErrorDomain' || domain === 'kLSRErrorDomain' ? domain : 'other',
                code,
                restarts
            }
        }
        case 'error': {
            const code = typeof raw.code === 'string' && HELPER_ERRORS.has(raw.code as DictationErrorCode) ? (raw.code as DictationErrorCode) : 'helper_failed'
            return { id, type: 'error', code, message: typeof raw.message === 'string' ? raw.message : 'Dictation failed.' }
        }
        default:
            return null
    }
}
