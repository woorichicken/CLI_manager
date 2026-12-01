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
        const registry = highlights()
        if (registry) {
            const all = makeHighlight(matches)
            const now = matches[current] ? makeHighlight([matches[current]]) : null
            if (all) registry.set(ALL_HIGHLIGHT, all)
            if (now) registry.set(CURRENT_HIGHLIGHT, now)
            else registry.delete(CURRENT_HIGHLIGHT)
        }
        const range = matches[current]
        const root = scroller.current
        if (range && root && scrollWanted.current) {
            scrollWanted.current = false
            const box = range.getBoundingClientRect()
            const view = root.getBoundingClientRect()
            if (box.top < view.top + 40 || box.bottom > view.bottom - 40) root.scrollTop += box.top - view.top - root.clientHeight / 3
        }
    }, [matches, current, scroller])
    useEffect(() => () => {
        highlights()?.delete(ALL_HIGHLIGHT)
        highlights()?.delete(CURRENT_HIGHLIGHT)
    }, [])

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
