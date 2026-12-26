import type { ComponentPropsWithRef, ReactNode } from 'react'
import clsx from 'clsx'

interface ListRowProps extends ComponentPropsWithRef<'button'> {
    selected: boolean
    leading?: ReactNode
    secondary?: ReactNode
}

/** A secondary line makes a narrow row. In a wide row the caller supplies the columns. */
export function ListRow({ selected, leading, secondary, children, className, ...props }: ListRowProps) {
    return (
        <button type="button" aria-pressed={props['aria-expanded'] == null ? selected : undefined} {...props}
            className={clsx('ds-focus flex w-full min-w-0 items-center gap-2 text-left text-ds-ink',
                selected ? 'bg-ds-selected' : 'hover:bg-white/5',
                secondary == null ? 'h-9 text-ds-control' : 'h-[52px] px-3', className)}>
            {leading}
            {secondary == null ? children : (
                <span className="min-w-0 flex-1">
                    <span className="block truncate text-ds-label font-medium">{children}</span>
                    <span className="flex items-center justify-between gap-2 text-ds-meta text-ds-ink-2">{secondary}</span>
                </span>
            )}
        </button>
    )
}
