import { useRef, type ComponentPropsWithRef } from 'react'
import { Search, X } from 'lucide-react'
import clsx from 'clsx'

interface FindFieldProps extends Omit<ComponentPropsWithRef<'input'>, 'onChange'> {
    label: string
    value: string
    onChange: (value: string) => void
    matches: number
    total: number
    shortcut?: boolean
}

export function FindField({ label, value, onChange, matches, total, shortcut, className, onKeyDown, ...props }: FindFieldProps) {
    const field = useRef<HTMLDivElement>(null)
    return (
        <div ref={field} className="flex h-7 min-w-0 items-center gap-1.5 rounded-[5px] border border-ds-line bg-white/5 px-2 text-ds-control text-ds-ink-2 focus-within:border-ds-focus">
            <Search size={14} aria-hidden className="shrink-0" />
            <input type="text" aria-label={label} placeholder={label} {...props} value={value}
                className={clsx('min-w-0 flex-1 bg-transparent text-ds-ink placeholder:text-ds-ink-2 outline-none', className)}
                onChange={event => onChange(event.target.value)}
                onKeyDown={event => {
                    onKeyDown?.(event)
                    if (event.defaultPrevented || event.key !== 'Escape' || !value || event.nativeEvent.isComposing) return
                    event.preventDefault()
                    event.stopPropagation()
                    onChange('')
                }} />
            <span role="status" className={clsx('shrink-0 text-ds-meta tabular-nums', value && !matches && 'text-ds-warning')}>
                {value ? (matches ? `${matches} / ${total}` : 'No match') : shortcut && '⌘F'}
            </span>
            {value && <button type="button" aria-label="Clear search" className="ds-focus shrink-0 hover:text-white"
                onClick={() => {
                    onChange('')
                    field.current?.querySelector('input')?.focus()
                }}>
                <X size={14} />
            </button>}
        </div>
    )
}
