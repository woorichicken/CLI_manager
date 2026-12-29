import type { ReactNode } from 'react'

export type MacSelection = 'local' | 'group' | string[]

interface MacsPickerProps {
    name: string
    value: MacSelection
    onChange: (macs: MacSelection) => void
    localLabel?: string
    localFirst?: boolean
    localOnly?: boolean
    initialIds: string[]
    disabled?: boolean
    children: ReactNode
}

export function MacsPicker({ name, value, onChange, localLabel = 'This Mac only', localFirst, localOnly, initialIds, disabled, children }: MacsPickerProps) {
    const local = { text: localLabel, macs: 'local' } as const
    const group = { text: 'All Macs in group', macs: 'group' } as const
    const choices = [
        ...(localFirst ? [local, group] : [group, local]),
        { text: 'Choose Macs', macs: Array.isArray(value) ? value : initialIds }
    ]
    return (
        <fieldset className="min-w-0" disabled={disabled}>
            <legend className="text-ds-ink-2">On which Macs</legend>
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2">
                {choices.map(({ text, macs }) => (
                    <label key={text} className="flex items-center gap-2">
                        <input type="radio" name={name} className="accent-ds-focus" checked={value === macs}
                            disabled={localOnly && macs !== 'local'} onChange={() => onChange(macs)} />
                        {text}
                    </label>
                ))}
            </div>
            {children}
        </fieldset>
    )
}
