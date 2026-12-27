import type { ComponentPropsWithRef, ReactNode } from 'react'
import clsx from 'clsx'

const control = 'block w-full min-w-0 rounded-[5px] border border-ds-line bg-white/5 px-2 text-ds-control text-ds-ink outline-none focus:border-ds-focus'

export function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
    return (
        <div className="min-w-0">
            <label htmlFor={htmlFor} className="mb-1 block text-ds-control text-ds-ink-2">{label}</label>
            {children}
        </div>
    )
}

export function Input({ className, ...props }: ComponentPropsWithRef<'input'>) {
    return <input {...props} className={clsx(control, 'h-7', className)} />
}

export function Select(props: ComponentPropsWithRef<'select'>) {
    return <select {...props} className={clsx(control, 'h-7', props.className)} />
}

export function TextArea(props: ComponentPropsWithRef<'textarea'>) {
    return <textarea {...props} className={clsx(control, 'resize-none py-[5px]', props.className)} />
}
