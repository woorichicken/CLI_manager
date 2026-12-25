import type { Terminal, ILinkProvider, ILink, IDisposable } from '@xterm/xterm'
import { stitchPathRows, type PathBuffer, type StitchedEntry } from './terminalPathSelection'

/**
 * File Path Link Provider for xterm.js
 * Reads the rows a path was broken over as one line, by the same rules as a selection (terminalPathSelection).
 */

// File extensions to recognize: code, pictures, documents
export const FILE_EXTENSIONS = 'tsx|jsx|cjs|mjs|cts|mts|ts|js|json|mdx|md|scss|sass|less|css|html|vue|svelte|py|rb|go|rs|java|kt|swift|cpp|hpp|cs|c|h|bash|zsh|sh|fish|yaml|yml|toml|ini|env|sql|graphql|prisma|php|htm' +
    '|jpeg|jpg|png|gif|webp|avif|heic|heif|svg|ico|bmp|tiff|tif' +
    '|pdf|docx|doc|xlsx|xls|pptx|ppt|hwpx|hwp|csv|tsv|txt|rtf|xml|log'

// Guards shared by both patterns.
//
// LEADING: a path may not start right after `:` `/` or a word character. This is
// what keeps URLs out — in `https://github.com/o/r/pull/1` the `//github.c` slice
// would otherwise match, because `c` is a valid extension and `.com` contains it.
//
// TRAILING: the extension may not be followed by another word character, so
// `.com` no longer matches `c` and `.tsx:411` still does. Nor by a longer name:
// `app.log.1` and `a.ts.map` are other files than `app.log` and `a.ts`.
//
// Nor may it start inside a longer path: the tail of `my-app/src/a.ts`, `../src/a.ts` or `(site)/a.ts` names another file.
// What stands for the project's folder is no part of one: webpack's `webpack-internal:///(rsc)/./src/a.ts`, Turbopack's
// `[project]/src/a.ts`, a shell's `$(pwd)/src/a.ts`.
const PATH_START_GUARD = '(?<![:/\\w.])(?<![\\p{L}\\p{M}\\p{N}_)\\]}]-+)(?<![/\\w]@)'
const RELATIVE_START_GUARD = `(?:${PATH_START_GUARD}|(?=\\.\\.?/)(?<=webpack(?:-internal)?://\\S*/))`
const PROJECT_FOLDER = '(?<![\\p{L}\\p{M}\\p{N}_.)\\]}-]/)\\[project\\]|\\$\\([^()]*\\)|\\$\\{(?!HOME\\})\\w+\\}'
const ROOT_START_GUARD = `${PATH_START_GUARD}(?:(?<![~)\\]}\\p{L}\\p{M}\\p{N}])|(?<=${PROJECT_FOLDER}))`
const EXTENSION_END_GUARD = '(?!\\w|\\.\\w)'
const NAME_CHARACTERS = '[\\w\\p{L}\\p{M}\\p{N}\\-./\\[\\]]+'

// Regex for file paths
// Group 1: path, Group 2: line, Group 3: column
const FILE_PATH_REGEX = new RegExp(
    RELATIVE_START_GUARD +
    '(' +
    // Relative path starting with known dirs (supports [id], [slug], etc.)
    `(?:\\.\\.?/|(?:src|app|lib|pages|components|utils|hooks|types|styles|tests?|spec|__tests__|public|assets|api|services|models|packages|modules|features|core|common|shared|apps)/)` +
    `${NAME_CHARACTERS}\\.(?:${FILE_EXTENSIONS})` +
    ')' +
    EXTENSION_END_GUARD +
    // Optional line number
    `(?::(\\d+))?` +
    // Optional column number
    `(?::(\\d+))?`,
    'giu'
)

// Separate regex for absolute paths or project-root paths
// Matches /path/to/file.ext and ~/file.ext (will be resolved by main process)
const ABSOLUTE_PATH_REGEX = new RegExp(
    ROOT_START_GUARD +
    '(' +
    `~?/${NAME_CHARACTERS}\\.(?:${FILE_EXTENSIONS})` +
    ')' +
    EXTENSION_END_GUARD +
    `(?::(\\d+))?` +
    `(?::(\\d+))?`,
    'giu'
)

// An address: a path inside it is on that server. A bundler's own names the project's file (see ROOT_START_GUARD).
const ADDRESS_REGEX = /[a-z][a-z0-9+.-]*:\/\/[^\s<>'")\]]+/gi
const BUNDLER_ADDRESS = /webpack(?:-internal)?:\/\//i

const EXTENSIONS = new Set(FILE_EXTENSIONS.split('|'))
const WHOLE_PATH_END = new RegExp(`\\.(${FILE_EXTENSIONS})((?::\\d+){0,2})$`, 'i')

/** Where the last path of a text begins: `/Users/`, `~/work/`, `src/`. */
const LAST_PATH_FIRST_FOLDER = /(?:^|[\s'"`([<=])((?:~?\/)?[^\s/'"`([<=]+\/)[^\s'"`([<]*$/u

/**
 * Rows joined at an indent are two paths when the lower one begins in the upper one's first folder again (a list), or
 * when the upper one ends in a whole path that the lower one does not add to. `config.js` above «on the server» is one:
 * `on` is a word of its own there, not the end of `.json`.
 */
function nextRowIsApart(upper: string, lower: string): boolean {
    const firstFolder = LAST_PATH_FIRST_FOLDER.exec(upper)?.[1]
    if (firstFolder && lower.startsWith(firstFolder)) return true
    const end = WHOLE_PATH_END.exec(upper)
    if (!end || /^(?::\d|\.\w)/.test(lower)) return false
    if (/^on\s/.test(lower)) return true
    const more = /^\w*/.exec(lower)![0]
    if (end[2]) return !/^\d/.test(more)
    return more === '' || !EXTENSIONS.has((end[1] + more).toLowerCase())
}

interface Range {
    start: number
    end: number
}

const overlaps = (one: Range, others: readonly Range[]): boolean => others.some((other) => one.start < other.end && one.end > other.start)

interface FileLink {
    path: string
    line?: number
    column?: number
    text: string
    range: ILink['range']
}

/** The line around a row as one text, and the cell each of its characters is in. */
function readLine(buffer: PathBuffer, columns: number, row: number): { text: string; cells: StitchedEntry[] } {
    const { entries } = stitchPathRows(buffer, columns, row, row)
    let text = ''
    const cells: StitchedEntry[] = []
    const add = (entry: StitchedEntry, ch: string): void => {
        text += ch
        for (let i = 0; i < ch.length; i++) cells.push(entry)
    }
    entries.forEach((entry, i) => {
        const joinedAtIndent = i > 0 && entry.row !== entries[i - 1].row && !buffer.getLine(entry.row)?.isWrapped
        if (joinedAtIndent) {
            const lower = entries.slice(i).filter((other) => other.row === entry.row).map((other) => other.ch).join('')
            if (nextRowIsApart(text, lower)) add(entry, '\n')
        }
        add(entry, entry.ch)
    })
    return { text, cells }
}

function findFileLinks(buffer: PathBuffer, columns: number, row: number): FileLink[] {
    const { text, cells } = readLine(buffer, columns, row)
    if (!text.trim()) return []

    const taken: Range[] = []
    for (const address of text.matchAll(ADDRESS_REGEX)) {
        if (!BUNDLER_ADDRESS.test(address[0])) taken.push({ start: address.index, end: address.index + address[0].length })
    }
    // the reading began in the middle of a wrapped line: what is there may be the rest of a path
    if (buffer.getLine(cells[0].row)?.isWrapped) taken.push({ start: 0, end: 1 })

    const links: FileLink[] = []
    for (const regex of [FILE_PATH_REGEX, ABSOLUTE_PATH_REGEX]) {
        for (const match of text.matchAll(regex)) {
            const range = { start: match.index, end: match.index + match[0].length }
            if (overlaps(range, taken)) continue
            taken.push(range)
            const first = cells[range.start]
            const last = cells[range.end - 1]
            links.push({
                path: match[1],
                line: match[2] ? parseInt(match[2], 10) : undefined,
                column: match[3] ? parseInt(match[3], 10) : undefined,
                text: match[0],
                range: { start: { x: first.col + 1, y: first.row + 1 }, end: { x: last.col + last.width, y: last.row + 1 } }
            })
        }
    }
    return links
}

class FilePathLinkProvider implements ILinkProvider {
    constructor(
        private _terminal: Terminal,
        private _handler: (path: string, line?: number, column?: number) => void
    ) {}

    provideLinks(lineNumber: number, callback: (links: ILink[] | undefined) => void): void {
        const links = findFileLinks(this._terminal.buffer.active, this._terminal.cols, lineNumber - 1).map((link): ILink => ({
            range: link.range,
            text: link.text,
            activate: (event: MouseEvent) => {
                // xterm activates links on a plain click. Opening an editor from
                // that steals window focus, so a bare click — placing the cursor,
                // starting a selection — must not launch anything. Require the
                // same modifier VS Code and iTerm use.
                if (!event.metaKey && !event.ctrlKey) return
                this._handler(link.path, link.line, link.column)
            }
        }))
        callback(links.length > 0 ? links : undefined)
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
            .then(result => {
                if (!result.success) {
                    console.warn('[FilePathLink] Failed to open file:', result.error)
                }
            })
            .catch(err => {
                console.error('[FilePathLink] Error:', err)
            })
    }

    return term.registerLinkProvider(new FilePathLinkProvider(term, handler))
}
