import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { Button, FindField } from '../ui'
import { chatZoom } from './chatZoom'

/** The Custom Highlight API names (chat.css paints them): every match, and the one being read. */
const ALL_HIGHLIGHT = 'chat-find'
const CURRENT_HIGHLIGHT = 'chat-find-current'
/** Enough for any one conversation on screen; more would only slow the typing. */
const MAX_MATCHES = 2000

/** What the view draws for the turn's own chrome, not for its words. */
const NOT_SEARCHED = 'button[data-testid="chat-copy-mine"], .chat-turn-foot, .chat-picture-words'

/** Text nodes read as one line: what the person sees between two block edges (or two line breaks). */
interface TextRun {
    nodes: Text[]
    text: string
}

/**
 * The text a turn draws, in runs of inline text. Bold, italic and inline code split a sentence into several text nodes
 * (`ne<strong>ed</strong>le`); a run joins them, so a match may start in one and end in another — what a browser's find does
 * (QA 12-03 cbf35f46: «needle» was 3 on screen and 1 found).
 */
function textRuns(turn: HTMLElement): TextRun[] {
    const runs: TextRun[] = []
    // The box a line of text lives in: the nearest ancestor that is block-level. By the computed style, not the tag —
    // a <span class="block"> or a flex item starts a new line as much as a <p> does (PromptCard's option label).
    const boxes = new WeakMap<Element, Element | null>()
    const boxOf = (element: Element | null): Element | null => {
        if (!element) return null
        if (boxes.has(element)) return boxes.get(element) ?? null
        // inline-block / inline-flex (a file link, a chip, a button) sit inside the line: only the block-level kinds
        // (block · flex · grid · table* · list-item · flow-root) are line edges
        const display = getComputedStyle(element).display
        const box = display.startsWith('inline') || display === 'contents' ? boxOf(element.parentElement) : element
        boxes.set(element, box)
        return box
    }
    let current: TextRun | null = null
    let block: Element | null = null
    let lineBreak = false
    const walker = document.createTreeWalker(turn, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
        acceptNode: (node) => (node instanceof Element && node.matches(NOT_SEARCHED) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
    })
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node instanceof Element) {
            if (node.tagName === 'BR' || node.classList.contains('chat-remote-picture')) lineBreak = true
            continue
        }
        const text = node as Text
        const parent = text.parentElement
        const nodeBlock = boxOf(parent)
        if (!current || lineBreak || nodeBlock !== block) {
            current = { nodes: [], text: '' }
            runs.push(current)
            block = nodeBlock
            lineBreak = false
        }
        current.nodes.push(text)
        // lower-casing a few letters changes their length: those words are matched as they are, so offsets stay the node's own
        const value = text.nodeValue ?? ''
        const lower = value.toLowerCase()
        current.text += lower.length === value.length ? lower : value
    }
    return runs
}

/** The place `offset` characters into a run: the text node and the offset inside it (a node's end belongs to the next). */
function placeInRun(run: TextRun, offset: number, atEnd: boolean): { node: Text; offset: number } {
    let passed = 0
    for (const node of run.nodes) {
        const length = (node.nodeValue ?? '').length
        if (offset < passed + length || (atEnd && offset === passed + length)) return { node, offset: offset - passed }
        passed += length
    }
    const last = run.nodes[run.nodes.length - 1]
    return { node: last, offset: (last.nodeValue ?? '').length }
}

/**
 * Where `query` is in the turns on screen (fb-1201 69b80649 — «search the content too»): text ranges, in reading
 * order, case-insensitive. Read from what the view draws, so it finds what the person can see — a folded work block's
 * rows and turns not loaded yet («Show earlier») are not searched. A match may span the text nodes that bold, italic
 * and inline code split a line into; it never spans two lines.
 */
export function findInTurns(root: HTMLElement, query: string): Range[] {
    const wanted = query.trim().toLowerCase()
    if (!wanted) return []
    const ranges: Range[] = []
    for (const turn of Array.from(root.querySelectorAll<HTMLElement>('.chat-turn'))) {
        for (const run of textRuns(turn)) {
            for (let at = run.text.indexOf(wanted); at !== -1; at = run.text.indexOf(wanted, at + wanted.length)) {
                const from = placeInRun(run, at, false)
                const to = placeInRun(run, at + wanted.length, true)
                const range = document.createRange()
                range.setStart(from.node, from.offset)
                range.setEnd(to.node, to.offset)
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

    const [pictureVersion, setPictureVersion] = useState(0)
    useLayoutEffect(() => {
        const observer = new MutationObserver(() => setPictureVersion(n => n + 1))
        if (query && scroller.current) observer.observe(scroller.current, { subtree: true, attributeFilter: ['data-picture-fallback'] })
        return () => observer.disconnect()
    }, [query, scroller])
    // read the matches again when the words or the turns change; keep the place when it is still there
    useLayoutEffect(() => {
        const root = scroller.current
        const next = root ? findInTurns(root, query) : []
        setMatches(next)
        const selected = matches[current]
        const same = !selected || selected.collapsed ? -1 : next.findIndex(range =>
            range.startContainer === selected.startContainer && range.startOffset === selected.startOffset)
        setCurrent(same >= 0 ? same : Math.min(current, Math.max(0, next.length - 1)))
    }, [query, version, scroller, pictureVersion])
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
        if (box.top < view.top + 40 || box.bottom > view.bottom - 40) root.scrollTop += (box.top - view.top) / chatZoom() - root.clientHeight / 3
    }, [matches, current, scroller, bar])
    useEffect(() => () => paintFindMatches(bar, null), [bar])

    const step = (by: 1 | -1): void => {
        if (matches.length === 0) return
        scrollWanted.current = true
        setCurrent((at) => (at + by + matches.length) % matches.length)
    }

    return (
        <div className="chat-find" role="search" data-testid="chat-find">
            <FindField
                ref={input}
                label="Find in this chat"
                value={query}
                // the bar's own × closes it: a second one in the field would read as the same button
                clearable={false}
                className="w-[176px]"
                data-testid="chat-find-input"
                spellCheck={false}
                onChange={setQuery}
                onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return
                    if (event.key === 'Escape') {
                        event.preventDefault()
                        event.stopPropagation()
                        onClose()
                    } else if (event.key === 'Enter' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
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
            <Button iconOnly className="chat-find-button" data-testid="chat-find-prev" title="Previous match (⇧Enter)" aria-label="Previous match" disabled={matches.length === 0} onClick={() => step(-1)}>
                <ChevronUp />
            </Button>
            <Button iconOnly className="chat-find-button" data-testid="chat-find-next" title="Next match (Enter)" aria-label="Next match" disabled={matches.length === 0} onClick={() => step(1)}>
                <ChevronDown />
            </Button>
            <Button iconOnly className="chat-find-button" data-testid="chat-find-close" title="Close (Esc)" aria-label="Close find" onClick={onClose}>
                <X />
            </Button>
        </div>
    )
}
