import { ipcMain } from 'electron'
import { isPtySize } from './ptyDaemon/protocol'
import type { FitHereReason, FitHereResult, GridSize } from '../shared/types'
import type { TerminalManager } from './TerminalManager'

/** An older daemon does not tell another Mac a new size: without a word from it this long after the answer, attach again. */
const SIZE_TOLD_WAIT_MS = 500

export interface SizeAnswer extends GridSize {
    changed: boolean
}

export type SizeRefusal = { status: number; code: string; message: string }

/** `Mini` of `host-size@Mini`, as RemoteControlApi names a forwarded caller. */
export function macOfClient(client: string): string {
    return client.slice(client.lastIndexOf('@') + 1).trim() || 'another Mac'
}

export function readSizeAnswer(body: string): SizeAnswer | null {
    try {
        const raw = JSON.parse(body) as Partial<SizeAnswer> | null
        if (!raw || !isPtySize(raw.cols, raw.rows) || typeof raw.changed !== 'boolean') return null
        return { cols: raw.cols as number, rows: raw.rows as number, changed: raw.changed }
    } catch {
        return null
    }
}

export interface SizeHandoverDeps {
    terminals: Pick<TerminalManager, 'lendSize' | 'takeBackSize' | 'sizeLender' | 'getSize' | 'hostSizesTold' | 'redrawFromHost' | 'isHostOwned'>
    personHere(): boolean
    /** Asks the app on the Mac the session runs on; null when that Mac is not one to ask. */
    askHost(sessionId: string, size: GridSize): Promise<{ status: number; body: string }> | null
}

/**
 * Whose size a session has when two Macs show it (decision 0024, «Whose size a session has»): the Mac where a person
 * last brought its terminal on screen. Only the app of the Mac it runs on ever resizes the pty.
 */
export class SizeHandover {
    private readonly asking = new Map<string, Promise<FitHereResult>>()
    private readonly next = new Map<string, GridSize>()

    constructor(private readonly deps: SizeHandoverDeps) {}

    registerIpc(): void {
        ipcMain.handle('terminal-fit-here', (_, id: unknown, cols: unknown, rows: unknown, reason: unknown) => {
            if (typeof id !== 'string' || !isPtySize(cols, rows)) return { fitted: false, why: 'bad-size' } satisfies FitHereResult
            return this.fitHere(id, { cols: cols as number, rows: rows as number }, reason as FitHereReason)
        })
    }

    /** A view here of a session at another Mac's size is on screen in a box of `size`. */
    async fitHere(id: string, size: GridSize, reason: FitHereReason): Promise<FitHereResult> {
        const { terminals } = this.deps
        if (reason !== 'asked' && !this.deps.personHere()) return { fitted: false, why: 'nobody-here' }
        if (!terminals.isHostOwned(id)) {
            // This Mac's own session: its view fits its box again once the loan is over.
            if (reason === 'shown' || reason === 'asked') terminals.takeBackSize(id)
            return { fitted: terminals.sizeLender(id) === null }
        }
        this.next.set(id, size)
        const running = this.asking.get(id)
        if (running) return running
        const asked = this.askUntilSettled(id).finally(() => this.asking.delete(id))
        this.asking.set(id, asked)
        return asked
    }

    /** One request at a time for a session; sizes that came in meanwhile become one more request with the last of them. */
    private async askUntilSettled(id: string): Promise<FitHereResult> {
        let result: FitHereResult = { fitted: false, why: 'no-answer' }
        for (let size = this.next.get(id); size; size = this.next.get(id)) {
            this.next.delete(id)
            result = await this.ask(id, size)
        }
        return result
    }

    private async ask(id: string, size: GridSize): Promise<FitHereResult> {
        const { terminals } = this.deps
        const told = terminals.hostSizesTold(id)
        const response = await Promise.resolve(this.deps.askHost(id, size)).catch(() => null)
        if (!response) return { fitted: false, why: 'no-answer' }
        const answer = response.status === 200 ? readSizeAnswer(response.body) : null
        if (!answer) return { fitted: false, why: response.status === 404 && /no_route/.test(response.body) ? 'older-app' : 'refused' }
        const stale = (): boolean => {
            const here = terminals.getSize(id)
            return here !== null && terminals.hostSizesTold(id) === told && (answer.changed || here.cols !== answer.cols || here.rows !== answer.rows)
        }
        if (stale()) await new Promise((resolve) => setTimeout(resolve, SIZE_TOLD_WAIT_MS))
        if (stale()) await terminals.redrawFromHost(id)
        return { fitted: true }
    }

    /** The other side: another Mac's app asks for its size on a session of this Mac (`POST /v1/sessions/:id/size`). */
    lend(id: string, cols: unknown, rows: unknown, client: string, forwarded: boolean): SizeAnswer | SizeRefusal {
        if (!forwarded) return { status: 403, code: 'not_another_mac', message: 'Only CLI Manager on another Mac asks for a size: a session here fits its own window.' }
        if (!isPtySize(cols, rows)) return { status: 400, code: 'bad_request', message: 'cols and rows must be whole numbers a terminal can have.' }
        const lent = this.deps.terminals.lendSize(id, cols as number, rows as number, macOfClient(client))
        return lent ?? { status: 409, code: 'not_running', message: 'No program of this Mac runs in that session now.' }
    }
}
