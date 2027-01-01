import type { ComponentProps, ReactNode } from 'react'
import clsx from 'clsx'

export function ScopeSwitch({ label, children }: { label: string; children: ReactNode }) {
    return <div role="group" aria-label={label} className="flex shrink-0 rounded-lg bg-white/[0.06] p-0.5">{children}</div>
}

export function ScopeButton({ selected, children, ...props }: ComponentProps<'button'> & { selected: boolean }) {
    return (
        <button type="button" aria-pressed={selected} {...props}
            className={clsx('ds-focus inline-flex h-[26px] items-center gap-1.5 rounded-md px-2.5 text-ds-control', selected ? 'bg-white/15 text-white' : 'text-ds-ink-2 hover:text-ds-ink')}>
            {children}
        </button>
    )
}

export function WaitingCount(props: ComponentProps<'span'>) {
    return <span {...props} className="grid h-[18px] min-w-[18px] shrink-0 place-items-center rounded-full bg-amber-400 px-1 font-semibold tabular-nums text-stone-900" />
}
