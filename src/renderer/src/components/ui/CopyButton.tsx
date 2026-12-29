import { useEffect, useRef, useState, type ComponentPropsWithRef } from 'react'
import { Check, CircleAlert, Copy } from 'lucide-react'
import clsx from 'clsx'

interface CopyButtonProps extends ComponentPropsWithRef<'button'> {
    label: string
    value: string
    /** Only the picture says the result, the words are read out: for a row of buttons, where none may move. */
    keepWidth?: boolean
}

export function CopyButton({ label, value, onClick, ...props }: CopyButtonProps) {
    const [result, setResult] = useState<'Copied' | 'Could not copy' | null>(null)
    const [resultId, setResultId] = useState(0)
    const attempt = useRef(0)
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
    useEffect(() => {
        setResult(null)
        return () => {
            attempt.current++
            clearTimeout(timer.current)
        }
    }, [value])

    async function copy() {
        const id = ++attempt.current
        clearTimeout(timer.current)
        let copied = false
        try {
            await navigator.clipboard.writeText(value)
            copied = true
        } catch {
            // The same feedback is used for permission errors and an unavailable clipboard.
        }
        if (attempt.current !== id) return
        setResult(copied ? 'Copied' : 'Could not copy')
        setResultId(id)
        timer.current = setTimeout(() => setResult(null), 1500)
    }

    return (
        <CopyControl {...props} label={label} result={result} resultId={resultId}
            onClick={event => {
                onClick?.(event)
                if (!event.defaultPrevented) void copy()
            }} />
    )
}

/** The gallery can show both outcomes without touching the clipboard. */
export function CopyControl({ label, result, resultId, keepWidth, className, ...props }: Omit<CopyButtonProps, 'value'> & { result: 'Copied' | 'Could not copy' | null; resultId?: number }) {
    const Icon = !result ? Copy : result === 'Copied' ? Check : CircleAlert
    return (
        <button type="button" title={`Copy ${label}`} aria-label={`Copy ${label}`} {...props}
            className={clsx('ds-focus inline-flex h-7 shrink-0 items-center justify-center rounded-[5px] text-ds-control font-medium whitespace-nowrap hover:bg-white/5',
                !result ? 'text-ds-ink-2' : result === 'Copied' ? 'text-ds-success' : 'text-ds-danger',
                keepWidth ? 'relative w-7' : result ? 'gap-1.5 px-1.5' : 'w-7', className)}>
            <Icon size={14} aria-hidden />
            <span role="status" className={keepWidth ? 'sr-only' : undefined}>{result && <span key={resultId}>{result}</span>}</span>
        </button>
    )
}
