import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'

/** The Custom Highlight API names (chat.css paints them): every match, and the one being read. */
const ALL_HIGHLIGHT = 'chat-find'
const CURRENT_HIGHLIGHT = 'chat-find-current'
/** Enough for any one conversation on screen; more would only slow the typing. */
const MAX_MATCHES = 2000

/**
 * Where `query` is in the turns on screen (fb-1201 69b80649 — «search the content too»): text ranges, in reading
 * order, case-insensitive. Read from what the view draws, so it finds what the person can see — a folded work block's
 * rows and turns not loaded yet («Show earlier») are not searched.
 */
export function findInTurns(root: HTMLElement, query: string): Range[] {
    const wanted = query.trim().toLowerCase()
    if (!wanted) return []
    const ranges: Range[] = []
    for (const turn of Array.from(root.querySelectorAll<HTMLElement>('.chat-turn'))) {
        const walker = document.createTreeWalker(turn, NodeFilter.SHOW_TEXT, {
            acceptNode: (node) => ((node.parentElement?.closest('button[data-testid="chat-copy-mine"], .chat-turn-foot') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT))
        })
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const text = (node.nodeValue ?? '').toLowerCase()
            for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, at + wanted.length)) {
                const range = document.createRange()
                range.setStart(node, at)
                range.setEnd(node, at + wanted.length)
                ranges.push(range)
                if (ranges.length >= MAX_MATCHES) return ranges
            }
        }
    }
    return ranges
}

interface HighlightRegistry {
    set(name: string, highlight: unknown): void
    delete(name: string): void
}
const highlights = (): HighlightRegistry | null => ((globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights ?? null)
const makeHighlight = (ranges: Range[]): unknown => {
    const Highlight = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
    return Highlight ? new Highlight(...ranges) : null
}

/**
 * Every open find bar's matches, by bar (fb-1201 r3): the two highlight names are one per page (chat.css paints them),
 * so two Chats side by side each with a bar open share them. Each bar keeps its own ranges here and the highlights are
 * painted from all of them — one bar's typing or closing no longer wipes the other's.
 */
const paintedByBar = new Map<symbol, { all: Range[]; current: Range | null }>()

export function paintFindMatches(bar: symbol, all: Range[] | null, current: Range | null = null): void {
    if (all) paintedByBar.set(bar, { all, current })
    else paintedByBar.delete(bar)
    const registry = highlights()
    if (!registry) return
    const every = Array.from(paintedByBar.values())
    const lit = every.flatMap((entry) => entry.all)
    const now = every.flatMap((entry) => (entry.current ? [entry.current] : []))
    const allHighlight = lit.length ? makeHighlight(lit) : null
    const nowHighlight = now.length ? makeHighlight(now) : null
    if (allHighlight) registry.set(ALL_HIGHLIGHT, allHighlight)
    else registry.delete(ALL_HIGHLIGHT)
    if (nowHighlight) registry.set(CURRENT_HIGHLIGHT, nowHighlight)
    else registry.delete(CURRENT_HIGHLIGHT)
}

/**
 * The find bar over a chat (⌘F): type, and every match on screen is lit, the current one brighter and scrolled into
 * view; Enter / ↓ next, ⇧Enter / ↑ previous, Esc closes and gives the keyboard back to the message box. The page's
 * text is never rewritten — the matches are painted with the Custom Highlight API, so React's turns stay as they are.
 */
export function ChatFind({ scroller, version, focusKey, partial, onClose }: {
    scroller: RefObject<HTMLDivElement | null>
    /** changes when the turns on screen change: the matches are read again */
    version: unknown
    /** bumped by ⌘F while the bar is open: the box takes the keyboard again, its words selected */
    focusKey: number
    /** earlier turns are not loaded: the bar says it searches the ones shown */
    partial: boolean
    onClose: () => void
}) {
    const [query, setQuery] = useState('')
    const [matches, setMatches] = useState<Range[]>([])
    const [current, setCurrent] = useState(0)
    const input = useRef<HTMLInputElement>(null)
    /** the view moves to the current match only when the person asked (new words, a step) — not when a working
     *  agent's new turns make the matches read again, or the chat would be pulled back while they scroll away */
    const scrollWanted = useRef(false)
    /** this bar's own key among the bars painting the page's highlights */
    const bar = useRef(Symbol('chat-find')).current

    useEffect(() => {
        input.current?.focus()
        input.current?.select()
    }, [focusKey])

    // read the matches again when the words or the turns change; keep the place when it is still there
    useLayoutEffect(() => {
        const root = scroller.current
        const next = root ? findInTurns(root, query) : []
        setMatches(next)
        setCurrent((at) => (next.length === 0 ? 0 : Math.min(at, next.length - 1)))
    }, [query, version, scroller])
    // a new query starts at the first match
    useEffect(() => {
        setCurrent(0)
        scrollWanted.current = true
    }, [query])

    // paint them; the current one in view
    useLayoutEffect(() => {
        paintFindMatches(bar, matches, matches[current] ?? null)
        const range = matches[current]
        const root = scroller.current
        if (!scrollWanted.current) return
        // asked once: no match now (or one not drawn — a folded block) is not a request left for a later turn to answer
        scrollWanted.current = false
        if (!range || !root) return
        const box = range.getBoundingClientRect()
        if (box.width === 0 && box.height === 0) return
        const view = root.getBoundingClientRect()
        if (box.top < view.top + 40 || box.bottom > view.bottom - 40) root.scrollTop += box.top - view.top - root.clientHeight / 3
    }, [matches, current, scroller, bar])
    useEffect(() => () => paintFindMatches(bar, null), [bar])

    const step = (by: 1 | -1): void => {
        if (matches.length === 0) return
        scrollWanted.current = true
        setCurrent((at) => (at + by + matches.length) % matches.length)
    }

    return (
        <div className="chat-find" role="search" data-testid="chat-find">
            <Search size={13} className="chat-find-icon" aria-hidden="true" />
            <input
                ref={input}
                type="text"
                value={query}
                data-testid="chat-find-input"
                placeholder="Find in this chat"
                aria-label="Find in this chat"
                spellCheck={false}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                        event.preventDefault()
                        event.stopPropagation()
                        onClose()
                    } else if (event.key === 'Enter' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                        if (event.nativeEvent.isComposing) return
                        // ⌘↑ / ⌘↓ are the Chat's (top / bottom of the conversation), not a step through the matches
                        if (event.key !== 'Enter' && (event.metaKey || event.ctrlKey)) return
                        event.preventDefault()
                        step(event.key === 'ArrowUp' || (event.key === 'Enter' && event.shiftKey) ? -1 : 1)
                    }
                }}
            />
            <span className="chat-find-count" data-testid="chat-find-count" aria-live="polite">
                {query.trim() ? (matches.length ? `${current + 1} / ${matches.length}` : 'No match') : ''}
            </span>
            {partial && query.trim() && (
                <span className="chat-find-note" data-testid="chat-find-partial" title="Earlier turns are not loaded — «Show earlier» at the top adds them to the search">
                    shown turns
                </span>
            )}
            <button type="button" className="chat-find-button" data-testid="chat-find-prev" title="Previous match (⇧Enter)" aria-label="Previous match" disabled={matches.length === 0} onClick={() => step(-1)}>
                <ChevronUp size={14} />
            </button>
            <button type="button" className="chat-find-button" data-testid="chat-find-next" title="Next match (Enter)" aria-label="Next match" disabled={matches.length === 0} onClick={() => step(1)}>
                <ChevronDown size={14} />
            </button>
            <button type="button" className="chat-find-button" data-testid="chat-find-close" title="Close (Esc)" aria-label="Close find" onClick={onClose}>
                <X size={14} />
            </button>
        </div>
    )
}
