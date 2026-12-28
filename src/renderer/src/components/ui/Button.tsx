import type { ComponentPropsWithRef } from 'react'
import clsx from 'clsx'

type ButtonProps = ComponentPropsWithRef<'button'> & {
    variant?: 'default' | 'primary' | 'danger'
    confirming?: boolean
} & ({ iconOnly: true; 'aria-label': string } | { iconOnly?: false })

export function Button({ type = 'button', variant = 'default', confirming, iconOnly, className, ...props }: ButtonProps) {
    const confirmDelete = variant === 'danger' && confirming
    return (
        <button {...props} type={type} className={clsx(
            'ds-focus inline-flex shrink-0 items-center justify-center gap-1.5 h-7 rounded-[5px] border text-ds-control font-medium whitespace-nowrap disabled:opacity-40 [&_svg]:size-3.5',
            iconOnly ? 'w-7' : 'px-2.5',
            variant === 'primary' || confirmDelete
                ? ['text-white border-transparent enabled:hover:brightness-110 enabled:active:brightness-100',
                    confirmDelete ? 'bg-red-600 enabled:active:bg-red-700' : 'bg-ds-primary enabled:active:bg-ds-primary-pressed']
                : ['border-ds-line enabled:hover:border-white/25 enabled:active:bg-white/10', variant === 'danger' ? 'text-ds-danger' : 'text-ds-ink'],
            className
        )} />
    )
}
