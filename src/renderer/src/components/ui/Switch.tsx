import { useId, type ComponentPropsWithRef, type ReactElement } from 'react'
import { Info } from 'lucide-react'
import clsx from 'clsx'

interface SwitchProps extends ComponentPropsWithRef<'button'> {
    label: string | ReactElement
    description: string
    more: string
    checked: boolean
}

export function Switch({ label, description, more, checked, className, 'aria-describedby': describedBy, ...props }: SwitchProps) {
    const id = useId()
    return (
        <div className="flex min-h-[46px] items-center justify-between gap-4">
            <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-ds-label font-medium text-ds-ink">
                    <span id={id}>{label}</span>
                    <span role="img" aria-label={more} title={more} className="mb-1 self-end text-ds-ink-2" data-setting-more>
                        <Info size={12} aria-hidden />
                    </span>
                </p>
                <p id={id + '-description'} className="mt-1 text-ds-control text-ds-ink-2" data-setting-line>{description}</p>
            </div>
            <button type="button" aria-labelledby={props['aria-label'] ? undefined : id} {...props} role="switch" aria-checked={checked}
                aria-describedby={clsx(id + '-description', describedBy)}
                className={clsx('ds-focus flex h-6 w-11 shrink-0 items-center rounded-full p-1 disabled:opacity-40',
                    checked ? 'bg-ds-switch-on justify-end' : 'bg-white/20', className)}>
                <span className="size-4 rounded-full bg-white" />
            </button>
        </div>
    )
}
