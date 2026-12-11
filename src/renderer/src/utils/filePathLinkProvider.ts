import { Terminal, ILinkProvider, ILink, IDisposable } from '@xterm/xterm'
import { stitchPathRows, type PathBuffer } from './terminalPathSelection'

/**
 * File Path Link Provider for xterm.js
 * Reuses terminalPathSelection's row-stitching rules so both xterm soft-wraps and Claude Code's
 * hard-broken indented continuations resolve to a single clickable link with wide-char coordinates.
 */

// File extensions to recognize: code + images + documents (longer extensions first to avoid partial matches)
export const FILE_EXTENSIONS =
    'tsx|jsx|cjs|mjs|cts|mts|ts|js|json|mdx|md|scss|sass|less|css|html|htm|vue|svelte|py|rb|go|rs|java|kt|swift|cpp|hpp|cs|c|h|bash|zsh|sh|fish|yaml|yml|toml|ini|env|sql|graphql|prisma|php' +
    '|jpeg|jpg|png|gif|webp|avif|heic|heif|svg|ico|bmp|tiff|tif' +
    '|pdf|docx|doc|xlsx|xls|pptx|ppt|hwpx|hwp|csv|tsv|txt|rtf|xml|log'

// Hangul syllables, NFD Jamo (macOS APFS/HFS+ decomposed names), and compatibility Jamo
const HANGUL = '\\uAC00-\\uD7A3\\u1100-\\u11FF\\u3130-\\u318F'

// Guards shared by both patterns.
//
// LEADING: a path may not start right after `:`, `/`, an ASCII word char, or Hangul.
// Keeps URLs and mid-word slashes out (combined with URL_SPAN_REGEX below for URLs
// containing Korean or non-word path segments).
//
// TRAILING: the extension may not be followed by an ASCII word character, so `.com`
// does not match `.c`, while `.tsx:411` and Korean particles like `.jpg를` still match.
const PATH_START_GUARD = `(?<![:/\\w${HANGUL}])`
const EXTENSION_END_GUARD = '(?![\\w])'

// Any scheme URL (`https://…`, `http://…`, `file://…`, `obsidian://…`) whose span must never yield a file path link.
const URL_SPAN_REGEX = /[a-z][a-z0-9+.-]*:\/\/[^\s<>'")\]]+/gi

// Regex for relative file paths starting with `./` or known project directories
// Group 1: path, Group 2: line, Group 3: column
const FILE_PATH_REGEX = new RegExp(
    PATH_START_GUARD +
    '(' +
    `(?:\\./|(?:src|app|lib|pages|components|utils|hooks|types|styles|tests?|spec|__tests__|public|assets|api|services|models|packages|modules|features|core|common|shared|apps)/)` +
    `[\\w\\-./\\[\\]]+\\.(?:${FILE_EXTENSIONS})` +
    ')' +
    EXTENSION_END_GUARD +
    `(?::(\\d+))?` +
    `(?::(\\d+))?`,
    'gi'
)

// Absolute paths (`/path/to/file.ext`) and home-relative paths (`~/path/to/file.ext`), including Hangul characters
const ABSOLUTE_PATH_REGEX = new RegExp(
    PATH_START_GUARD +
    '(' +
    `(?:~)?/[\\w${HANGUL}\\-./\\[\\]]+\\.(?:${FILE_EXTENSIONS})` +
    ')' +
    EXTENSION_END_GUARD +
    `(?::(\\d+))?` +
    `(?::(\\d+))?`,
    'gi'
)

export interface FilePathLinkMatch {
    filePath: string
    line?: number
    column?: number
    text: string
    range: {
        start: { x: number; y: number }
        end: { x: number; y: number }
    }
}

function overlapsRange(start: number, end: number, ranges: ReadonlyArray<{ start: number; end: number }>): boolean {
    return ranges.some(
        (r) =>
            (start >= r.start && start < r.end) ||
            (end > r.start && end <= r.end) ||
            (start <= r.start && end >= r.end)
    )
}

/**
 * Finds clickable file path links in the stitched logical line containing 1-based `lineNumber`.
 */
export function findFilePathLinks(buffer: PathBuffer, columns: number, lineNumber: number): FilePathLinkMatch[] {
    const matches: FilePathLinkMatch[] = []
    const row = lineNumber - 1
    if (row < 0 || !buffer.getLine(row)) return matches

    const { entries } = stitchPathRows(buffer, columns, row, row)
    if (entries.length === 0) return matches

    let lineStr = ''
    const charToEntry: number[] = []
    for (let i = 0; i < entries.length; i++) {
        const ch = entries[i].ch
        lineStr += ch
        for (let k = 0; k < ch.length; k++) charToEntry.push(i)
    }

    if (!lineStr.trim()) return matches

    // Guard against matching path-shaped slices inside URLs (including URLs with Korean segments)
    const urlSpans: Array<{ start: number; end: number }> = []
    const urlRegex = new RegExp(URL_SPAN_REGEX.source, URL_SPAN_REGEX.flags)
    let urlMatch: RegExpExecArray | null
    while ((urlMatch = urlRegex.exec(lineStr)) !== null) {
        urlSpans.push({ start: urlMatch.index, end: urlMatch.index + urlMatch[0].length })
    }

    const regexes = [
        new RegExp(FILE_PATH_REGEX.source, FILE_PATH_REGEX.flags),
        new RegExp(ABSOLUTE_PATH_REGEX.source, ABSOLUTE_PATH_REGEX.flags)
    ]

    const matchedRanges: Array<{ start: number; end: number }> = []

    for (const regex of regexes) {
        let match: RegExpExecArray | null
        while ((match = regex.exec(lineStr)) !== null) {
            const matchStart = match.index
            const matchEnd = match.index + match[0].length

            if (overlapsRange(matchStart, matchEnd, urlSpans) || overlapsRange(matchStart, matchEnd, matchedRanges)) {
                continue
            }

            const startIdx = charToEntry[matchStart]
            const endIdx = charToEntry[matchEnd - 1]
            if (startIdx === undefined || endIdx === undefined) continue

            const startEntry = entries[startIdx]
            const endEntry = entries[endIdx]
            if (!startEntry || !endEntry) continue

            matchedRanges.push({ start: matchStart, end: matchEnd })

            matches.push({
                filePath: match[1],
                line: match[2] ? parseInt(match[2], 10) : undefined,
                column: match[3] ? parseInt(match[3], 10) : undefined,
                text: match[0],
                range: {
                    start: { x: startEntry.col + 1, y: startEntry.row + 1 },
                    end: { x: endEntry.col + endEntry.width, y: endEntry.row + 1 }
                }
            })
        }
    }

    return matches
}

/**
 * Link provider using terminalPathSelection's coordinate-preserving row stitching
 */
class FilePathLinkProvider implements ILinkProvider {
    constructor(
        private _terminal: Terminal,
        private _handler: (path: string, line?: number, column?: number) => void
    ) {}

    provideLinks(lineNumber: number, callback: (links: ILink[] | undefined) => void): void {
        const found = findFilePathLinks(this._terminal.buffer.active, this._terminal.cols, lineNumber)
        if (found.length === 0) {
            callback(undefined)
            return
        }
        const links: ILink[] = found.map((item) => ({
            range: item.range,
            text: item.text,
            activate: (event: MouseEvent) => {
                // xterm activates links on a plain click. Opening an editor from
                // that steals window focus, so a bare click — placing the cursor,
                // starting a selection — must not launch anything. Require the
                // same modifier VS Code and iTerm use.
                if (!event.metaKey && !event.ctrlKey) return
                this._handler(item.filePath, item.line, item.column)
            }
        }))
        callback(links)
    }
}

/**
 * Register file path link provider to a terminal.
 * Returns the disposable so callers can turn the feature off without
 * rebuilding the terminal.
 */
export function registerFilePathLinks(term: Terminal, cwd: string): IDisposable {
    const handler = (path: string, line?: number, column?: number) => {
        window.api.openTerminalFileLink(path, cwd, line, column)
            .then((result) => {
                if (!result.success) {
                    console.warn('[FilePathLink] Failed to open file:', result.error)
                }
            })
            .catch((err) => {
                console.error('[FilePathLink] Error:', err)
            })
    }

    return term.registerLinkProvider(new FilePathLinkProvider(term, handler))
}
