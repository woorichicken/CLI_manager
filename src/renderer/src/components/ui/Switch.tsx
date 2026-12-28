import { useId, type ComponentPropsWithRef, type ReactElement } from 'react'
import { Info } from 'lucide-react'
import clsx from 'clsx'

interface ControlProps extends ComponentPropsWithRef<'button'> {
    checked: boolean
}

function Control({ checked, className, role = 'switch', ...props }: ControlProps) {
    return (
        <button type="button" {...props} role={role} aria-checked={role === 'switch' ? checked : undefined}
            className={clsx('ds-focus flex h-6 w-11 shrink-0 items-center rounded-full p-1 disabled:opacity-40',
                checked ? 'bg-ds-switch-on justify-end' : 'bg-white/20', className)}>
            <span className="size-4 rounded-full bg-white" />
        </button>
    )
}

export const SwitchControl: (props: ControlProps & { 'aria-label': string }) => ReactElement = Control

interface SwitchProps extends ControlProps {
    label: string | ReactElement
    description: string
    more: string
    heading?: boolean
}

export function Switch({ label, description, more, heading, children, 'aria-describedby': describedBy, ...props }: SwitchProps) {
    const id = useId()
    const Title = heading ? 'h3' : 'p'
    return (
        <div className="flex min-h-[46px] items-center justify-between gap-4">
            <div className="min-w-0">
                <Title aria-labelledby={heading ? id : undefined}
                    className={clsx('flex items-center gap-1.5 text-ds-label text-ds-ink', heading ? 'font-semibold' : 'font-medium')}>
                    <span id={id}>{label}</span>
                    <span role="img" aria-label={more} title={more} className="mb-1 self-end text-ds-ink-2" data-setting-more>
                        <Info size={12} aria-hidden />
                    </span>
                </Title>
                <p id={id + '-description'} className="mt-1 text-ds-control text-ds-ink-2" data-setting-line>{description}</p>
                {children}
            </div>
            <Control aria-labelledby={props['aria-label'] ? undefined : id} {...props}
                aria-describedby={clsx(id + '-description', describedBy)} />
        </div>
    )
}
