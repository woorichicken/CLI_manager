import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'

/** Which row of «Waiting for you» and «Your turn» is unfolded: one at a time. */
export interface OpenLine {
    key: string | null
    toggle: (key: string) => void
    /** only when it is still that one */
    close: (key: string) => void
}

/** Brings what a row unfolded into sight, never at the cost of its head. `pressedAt`: where the head was; another row folding above moves it. */
function reveal(row: HTMLElement, pressedAt: number | null): void {
    const list = row.closest('.phone-dock-list')
    if (!list) return
    if (pressedAt !== null) list.scrollTop += row.getBoundingClientRect().top - pressedAt
    const [at, within] = [row.getBoundingClientRect(), list.getBoundingClientRect()]
    const hidden = at.bottom - within.bottom
    if (hidden > 0) list.scrollBy(0, Math.max(0, Math.min(hidden, at.top - within.top)))
}

/** One line — dot, name, words — that unfolds where it stands. A press on it only folds and unfolds. */
export function PhoneWorkLine({ kind, sessionId, press: standsFor, turnKind, tone, name, by, ago, words, hasDraft, isOpen, onToggle, action, below, bodyKey, children }: {
    kind: 'question' | 'turn'
    sessionId: string
    /** what a press on this row's buttons is for (usePressGuard) */
    press: string
    turnKind?: string
    tone: 'waiting' | 'done' | 'error' | 'idle'
    name: string
    by: string
    ago?: string
    words: string
    hasDraft: boolean
    isOpen: boolean
    onToggle: () => void
    /** stays on the line, folded or not */
    action?: ReactNode
    /** what became of something pressed here, folded or not */
    below?: ReactNode
    /** what is unfolded came in later than the press */
    bodyKey?: string
    children: ReactNode
}) {
    const id = useId()
    const row = useRef<HTMLElement>(null)
    const pressedAt = useRef<number | null>(null)
    useLayoutEffect(() => {
        if (isOpen && row.current) reveal(row.current, pressedAt.current)
        pressedAt.current = null
    }, [isOpen, bodyKey])
    const press = (): void => {
        pressedAt.current = row.current?.getBoundingClientRect().top ?? null
        onToggle()
    }
    const Arrow = isOpen ? ChevronDown : ChevronRight
    return (
        <article ref={row} className="phone-work-item" data-testid={`phone-work-${kind}`} data-session-id={sessionId} data-press={standsFor} data-turn-kind={turnKind} data-open={isOpen || undefined}>
            <div className="phone-work-line">
                <button type="button" className="phone-work-line-open" aria-expanded={isOpen} aria-controls={isOpen ? id : undefined} data-testid={`phone-work-${kind}-open`} onClick={press}>
                    <span className={`phone-dot phone-dot-${tone}`} aria-hidden="true" />
                    <span className="phone-row-name">{name}</span>
                    {isOpen
                        ? <><span className="phone-work-by">{by}</span>{ago && <span className="phone-work-ago">{ago}</span>}</>
                        : <span className={`phone-work-line-words${tone === 'error' ? ' phone-row-error' : ''}`} data-testid="phone-work-words">{words}</span>}
                    {hasDraft && !isOpen && <span className="phone-work-draft" data-testid="phone-work-draft">Draft</span>}
                    <Arrow size={14} aria-hidden="true" />
                </button>
                {action}
            </div>
            {isOpen && <div id={id} className="phone-work-body">{children}</div>}
            {below}
        </article>
    )
}
