import { cursorRowsText, secretPrompt, SECRET_PROMPT_ROWS } from '../renderer/src/phone/secretPrompt'
import { canTakeLine, sameFront, shellLineProblem, showsWordsAfterPrompt, type ShellFront, type ShellLineRequest, type ShellLineResult } from '../shared/shellLine'
import { maskSecretLines, type MaskOptions } from './maskSecrets'
import type { TerminalManager } from './TerminalManager'
import type { Flushes, TerminalMirror } from './TerminalMirror'

const CLEAR_LINE = '\x15'
const INTERRUPT = '\x03'

export interface ShellLineDeps {
    terminals: Pick<TerminalManager, 'hasTerminal' | 'frontProgram' | 'mayHoldLine' | 'sharesKeyboard' | 'startFailure' | 'awaitsNewShell' | 'writeInput' | 'heldRefused'>
    mirror: Pick<TerminalMirror, 'has' | 'hasExited' | 'usesWholeScreen' | 'rowsToCursor' | 'lineToCursor' | 'size'> & Flushes
    /** why nothing can be typed into a session on another machine, or null */
    refusal: (sessionId: string) => string | null
    /** one writer at a time per terminal: the Chat's, the Control API's and this one's lines never mix */
    inLane: <T>(sessionId: string, work: () => Promise<T>) => Promise<T>
    mask: MaskOptions
}

export async function readShellFront(sessionId: string, deps: Omit<ShellLineDeps, 'inLane' | 'mask'>): Promise<ShellFront> {
    const { terminals, mirror } = deps
    const notStarted = terminals.startFailure(sessionId)
    if (notStarted) return { kind: 'closed', reason: `Not started — ${notStarted}. Go to the session and press Enter to try again.` }
    if (terminals.awaitsNewShell(sessionId)) return { kind: 'closed', reason: 'This shell was lost. Go to the session and press Enter to start again.' }
    const refusal = deps.refusal(sessionId)
    if (refusal) return { kind: 'closed', reason: refusal }
    if (!mirror.has(sessionId) || !terminals.hasTerminal(sessionId) || mirror.hasExited(sessionId)) {
        return { kind: 'closed', reason: 'The shell has ended.' }
    }
    const front = await terminals.frontProgram(sessionId)
    if ((await mirror.flush(sessionId)) === false) return { kind: 'closed', reason: 'What this terminal shows cannot be read right now, so nothing is typed from here. Go to the session.' }
    const name = front.kind === 'program' ? front.name : undefined
    if (mirror.usesWholeScreen(sessionId)) return { kind: 'fullscreen', ...(name ? { name } : {}) }
    const prompt = secretPrompt(cursorRowsText(mirror.rowsToCursor(sessionId, SECRET_PROMPT_ROWS)), mirror.size(sessionId)?.cols)
    if (prompt) return { kind: 'secret', prompt }
    if (front.kind === 'none') return { kind: 'closed', reason: 'The shell has ended.' }
    return front.kind === 'program' ? { kind: 'program', name: front.name } : { kind: front.kind }
}

const CHANGED: Record<'secret' | 'other', string> = {
    secret: 'The password question is gone, so nothing was typed.',
    other: 'What runs in the terminal changed meanwhile, so nothing was typed. Look above, then press Enter again.'
}

/**
 * One line from the panel beside the Board or the Map, typed as the person's own keys: `claude` typed here is linked to
 * its conversation as when typed in the terminal. What reads it is looked at again right before typing — a password must
 * not land on a shell's prompt, nor a program's «y» run as a command.
 */
export async function sendShellLine(sessionId: string, request: ShellLineRequest, deps: ShellLineDeps): Promise<ShellLineResult> {
    const problem = shellLineProblem(request.text)
    if (problem) return { status: 'rejected', reason: 'bad_line', message: problem }
    return deps.inLane(sessionId, async () => {
        const now = await readShellFront(sessionId, deps)
        if (!canTakeLine(now)) {
            return { status: 'rejected', reason: 'closed', message: now.kind === 'closed' ? now.reason : 'A program uses the whole screen now — go to the session.' }
        }
        if (!sameFront(now, request.front)) {
            return { status: 'rejected', reason: 'changed', message: CHANGED[request.front.kind === 'secret' ? 'secret' : 'other'] }
        }
        const write = (data: string): boolean => deps.terminals.writeInput(sessionId, data, 'direct')
        const failed: ShellLineResult = { status: 'rejected', reason: 'failed', message: 'The terminal did not take the line.' }
        const enter = async (): Promise<ShellLineResult> => (write('\r') && !(await deps.terminals.heldRefused(sessionId)) ? { status: 'sent' } : failed)
        if (now.kind === 'secret') return write(request.text) ? enter() : failed
        const line = deps.mirror.lineToCursor(sessionId)
        const byAnotherMac = now.kind !== 'program' && deps.terminals.sharesKeyboard(sessionId) && showsWordsAfterPrompt(line)
        if (deps.terminals.mayHoldLine(sessionId) || byAnotherMac) {
            if (!request.clear) {
                return {
                    status: 'rejected', reason: 'line_busy',
                    message: 'Something was typed in the terminal and not sent. This would run together with it.',
                    held: maskSecretLines([line.trimEnd()], deps.mask).lines[0] ?? ''
                }
            }
            if (!write(CLEAR_LINE)) return failed
        }
        // key by key, as typed: the app reads a typed command to link its agent, a paste it lets through unread
        for (const letter of request.text) if (!write(letter)) return failed
        return enter()
    })
}

/** ⌃C to the program in front. Nothing when the shell's own prompt is up. */
export async function interruptShellProgram(sessionId: string, deps: ShellLineDeps): Promise<boolean> {
    return deps.inLane(sessionId, async () => {
        const front = await readShellFront(sessionId, deps)
        return front.kind !== 'shell' && canTakeLine(front) && deps.terminals.writeInput(sessionId, INTERRUPT, 'direct')
    })
}
