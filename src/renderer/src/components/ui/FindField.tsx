import { useRef, type ComponentPropsWithRef } from 'react'
import { Search, X } from 'lucide-react'
import clsx from 'clsx'

type FindFieldProps = Omit<ComponentPropsWithRef<'input'>, 'onChange'> & {
    label: string
    value: string
    onChange: (value: string) => void
    shortcut?: boolean
    clearable?: boolean
    clearTestId?: string
} & ({ matches: number; total: number } | { matches?: never; total?: never })

export function FindField({ label, value, onChange, matches, total, shortcut, clearable = !!value, clearTestId, className, onKeyDown, ...props }: FindFieldProps) {
    const field = useRef<HTMLDivElement>(null)
    return (
        <div ref={field} className={clsx('flex h-7 min-w-0 items-center rounded-[5px] border border-ds-line bg-white/5 px-2 text-ds-control text-ds-ink-2 focus-within:border-ds-focus', matches === undefined ? 'gap-1' : 'gap-1.5')}>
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
            {(matches !== undefined || (!value && shortcut)) && (
                <span role="status" className={clsx('shrink-0 text-ds-meta tabular-nums', value && !matches && 'text-ds-warning')}>
                    {value ? (matches ? `${matches} / ${total}` : 'No match') : shortcut && '⌘F'}
                </span>
            )}
            {clearable && <button type="button" data-testid={clearTestId} aria-label="Clear search" className="ds-focus shrink-0 hover:text-white"
                onClick={() => {
                    onChange('')
                    field.current?.querySelector('input')?.focus()
                }}>
                <X size={14} />
            </button>}
        </div>
    )
}
