import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'

const MOST_BYTES = 256 * 1024

/**
 * The plan file of `folder` that the dialog's hint names by its end, or null. Claude ends the name with the conversation's
 * id (2.1.358); `conversationId` is the one running in that terminal, so a file left by another is not taken for it.
 */
export function readPlanFile(folder: string, nameEnd: string, conversationId: string): { text: string; writtenAt: number } | null {
    const ownEnd = `-${conversationId}.md`
    if (!conversationId || !(ownEnd.endsWith(nameEnd) || nameEnd.endsWith(ownEnd)) || /[\\/]/.test(nameEnd)) return null
    try {
        const named = readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith(ownEnd) && entry.name.endsWith(nameEnd))
        if (named.length !== 1) return null
        const file = join(folder, named[0].name)
        const { size, mtimeMs } = statSync(file)
        return size <= MOST_BYTES ? { text: readFileSync(file, 'utf8'), writtenAt: mtimeMs } : null
    } catch {
        return null
    }
}

/** Enough of a plan on screen to tell it from another. */
const LEAST_ROWS = 3
/** A code block's fence with its language, also inside a quote or a list: neither is drawn. */
const FENCE = /^(\s*(?:(?:>|[-*+]|\d+[.)])\s*)*)(?:```|~~~)/
const RULE = /^(?:-{3,}|\*{3,}|_{3,})$/

const oneSpaced = (text: string): string => text.normalize('NFC').replace(/\s+/g, ' ').trim()
const unquoted = (line: string): string => line.replace(/^\s*(?:>\s?)+/, '')

/** A line of Markdown as Claude draws it (2.1.358): its marks gone, a link as `text (address)`, code as it is. */
function drawn(line: string): string {
    return line
        .trim()
        .replace(/^#{1,6}\s+/, '')
        .split(/(`[^`]+`)/)
        .map((part, at) => at % 2 === 1 ? part.slice(1, -1) : part
            .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1 ($2)')
            .replace(/\*\*(?=\S)|(?<=\S)\*\*/g, '')
            .replace(/(?<![\w*])\*(?=[^\s*])|(?<=[^\s*])\*(?![\w*])/g, ''))
        .join('')
}

/** The lines of a plan as they are drawn, before a pane wraps them. A table is not among what is known here. */
function drawnLines(markdown: string): string[] {
    const lines: string[] = []
    let inCode = false
    let before = ''
    for (const written of markdown.split(/\r?\n/)) {
        const fence = FENCE.exec(written)
        if (fence) {
            before = inCode ? '' : unquoted(fence[1])
            inCode = !inCode
            continue
        }
        const line = oneSpaced(before + (inCode ? unquoted(written) : drawn(unquoted(written))))
        if (!line || RULE.test(line)) continue
        lines.push(line)
        before = ''
    }
    return lines
}

/** Which part of a plan its rows are: `first`, `last`: they begin, end where it does. */
export interface PlanPart {
    rows: string[]
    first: boolean
    last: boolean
}

/** Whether the rows on screen are lines of `file`, one after the other and all of each: none more, none fewer, none other. */
export function isPartOf(file: string, { rows, first, last }: PlanPart): boolean {
    const lines = drawnLines(file)
    const shown = rows.map((row) => oneSpaced(row.replace(/^\s*▎/, ''))).filter((row) => row && !RULE.test(row))
    if (shown.length < LEAST_ROWS) return false
    const endFrom = (start: number): number => {
        let at = start
        let line = ''
        for (const row of shown) {
            line = line ? `${line} ${row}` : row
            if (line === lines[at]) [at, line] = [at + 1, '']
            else if (!lines[at]?.startsWith(`${line} `)) return -1
        }
        return line ? -1 : at
    }
    return (first ? [0] : lines.map((_line, at) => at)).some((start) => {
        const end = endFrom(start)
        return end >= 0 && (!last || end === lines.length)
    })
}
