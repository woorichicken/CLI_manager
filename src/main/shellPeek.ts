import type { ShellPeek, StyledLine } from '../shared/terminalStyle'
import { lineText } from '../shared/terminalStyle'
import type { TerminalMirror } from './TerminalMirror'
import { maskSecretLines, type MaskOptions } from './maskSecrets'

/** As many logical lines as a feedback report carries: about four screens. */
export const SHELL_PEEK_LINES = 200

const MAX_SESSION_ID_LENGTH = 128

export interface ShellPeekSources {
    mirror: Pick<TerminalMirror, 'has' | 'flush' | 'styledLogicalTail'>
    mask: MaskOptions
}

/**
 * A shell's last lines with their colours, masked as a feedback report masks them. Masking reads whole lines, the way
 * the plain tail is masked, so a secret drawn in two colours is still caught. What leaves main is exactly the masked
 * text: a line keeps its colours only when the mask left it as it was; a line the mask changed, or rows it joined into
 * one, come back as the masked text without colours.
 */
export function maskStyledLines(styled: StyledLine[], mask: MaskOptions): StyledLine[] {
    const plain = styled.map(lineText)
    const masked = maskSecretLines(plain, mask).lines
    const out: StyledLine[] = []
    let i = 0
    for (let j = 0; j < masked.length; j++) {
        if (plain[i] === masked[j]) {
            out.push(styled[i])
            i++
            continue
        }
        out.push([{ text: masked[j] }])
        i++
        // rows the mask joined into this one: as many as it joined in all, while the next line is not the next one out
        let joined = plain.length - i - (masked.length - j - 1)
        while (joined > 0 && i < plain.length && plain[i] !== masked[j + 1]) {
            i++
            joined--
        }
    }
    return out
}

export async function buildShellPeek(sessionId: unknown, sources: ShellPeekSources): Promise<ShellPeek> {
    if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > MAX_SESSION_ID_LENGTH) return { lines: [] }
    if (!sources.mirror.has(sessionId)) return { lines: [] }
    await sources.mirror.flush(sessionId)
    return { lines: maskStyledLines(sources.mirror.styledLogicalTail(sessionId, SHELL_PEEK_LINES), sources.mask) }
}
