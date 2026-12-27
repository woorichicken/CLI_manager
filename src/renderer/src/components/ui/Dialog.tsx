import type { ComponentPropsWithRef, ReactNode } from 'react'
import clsx from 'clsx'

type LayerProps = ComponentPropsWithRef<'div'> & { [key: `data-${string}`]: string }

interface DialogProps extends Omit<ComponentPropsWithRef<'div'>, 'title'> {
    title: ReactNode
    overlay?: 'parent' | 'window'
    layer?: LayerProps
    onBackdropClick?: () => void
}

export function Dialog({ title, overlay = 'window', layer, onBackdropClick, children, ...panel }: DialogProps) {
    return (
        <div {...layer} className={clsx(
            'inset-0 flex items-center justify-center bg-black/50 p-4 outline-none',
            overlay === 'parent' ? 'absolute z-10' : 'fixed z-50'
        )}>
            {onBackdropClick && <div className="absolute inset-0" onClick={onBackdropClick} />}
            <div {...panel} className="relative max-h-full w-full max-w-[420px] overflow-y-auto break-words rounded-lg border border-ds-line bg-ds-surface p-4 text-ds-control leading-[18px] text-ds-ink shadow-2xl outline-none">
                <div className="mb-3 text-ds-label font-semibold">{title}</div>
                {children}
            </div>
        </div>
    )
}

export function DialogActions({ children }: { children: ReactNode }) {
    return <div className="mt-4 flex flex-wrap items-center justify-end gap-2">{children}</div>
}
