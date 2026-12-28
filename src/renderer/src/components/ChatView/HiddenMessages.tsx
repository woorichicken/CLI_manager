import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { EyeOff } from 'lucide-react'
import { hiddenSummary, type MessageRow } from './messageRows'

export function HiddenMessages({ rows, render, reveal }: { reveal: boolean; rows: MessageRow[]; render: (row: MessageRow) => ReactNode }) {
    const [open, setOpen] = useState(false)
    const expanded = open || reveal
    useLayoutEffect(() => {
        if (reveal) setOpen(true)
    }, [reveal])
    const bar = useRef<HTMLDivElement>(null)
    const anchor = useRef<number | null>(null)
    useLayoutEffect(() => {
        const container = bar.current?.closest('.chat-scroll')
        if (container && bar.current && anchor.current !== null) {
            container.scrollTop += bar.current.getBoundingClientRect().top - anchor.current
            anchor.current = null
        }
    }, [expanded])
    const summary = hiddenSummary(rows)
    return (
        <>
            <div ref={bar} className="chat-hidden" data-testid="chat-hidden">
                {!expanded && <EyeOff size={13} aria-hidden />}
                <span title={summary}>{!expanded && rows.length + ' hidden · '}{summary}</span>
                <button type="button" className="chat-link-button" aria-expanded={expanded} onClick={() => {
                    anchor.current = bar.current?.getBoundingClientRect().top ?? null
                    setOpen(!expanded)
                }}>{expanded ? 'Collapse' : 'Show'}</button>
            </div>
            {expanded && rows.map(render)}
        </>
    )
}
