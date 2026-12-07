import type { ReactNode } from 'react'
import { Check } from 'lucide-react'

export const PRIMARY_BUTTON = 'rounded-lg bg-purple-600 px-4 py-2 text-sm font-semibold text-white hover:bg-purple-500 disabled:opacity-45 disabled:hover:bg-purple-600'
export const GHOST_BUTTON = 'rounded px-2 py-1 text-[13px] text-gray-400 hover:text-white hover:bg-white/5'
export const SECONDARY_BUTTON = 'rounded-md bg-blue-500/20 px-3.5 py-1.5 text-[13px] font-semibold text-blue-100 hover:bg-blue-500/30 disabled:opacity-50'
export const ROW = 'flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2.5 text-[13px] text-gray-200'

export function StatusPill({ tone, children, testId }: { tone: 'ok' | 'muted' | 'busy' | 'warn'; children: ReactNode; testId?: string }) {
    const colour = tone === 'ok'
        ? 'bg-green-500/10 text-green-400'
        : tone === 'busy'
            ? 'bg-purple-400/15 text-purple-200'
            : tone === 'warn'
                ? 'bg-amber-500/10 text-amber-300'
                : 'bg-slate-400/10 text-slate-300'
    return (
        <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${colour}`} data-testid={testId}>
            {tone === 'ok' && <Check size={11} />}
            {children}
        </span>
    )
}

export function StepFooter({ left, right }: { left?: ReactNode; right: ReactNode }) {
    return (
        <div className="mt-auto flex items-center justify-between gap-3 pt-5">
            <div className="flex items-center gap-1">{left}</div>
            <div className="flex items-center gap-2">{right}</div>
        </div>
    )
}

export function StepTitle({ title, optional, icon, sub }: { title: ReactNode; optional?: boolean; icon?: ReactNode; sub: ReactNode }) {
    return (
        <>
            <h2 className="mb-1.5 flex items-center gap-2 text-xl font-semibold text-white">
                {icon}
                <span>{title}</span>
                {optional && <span className="text-[13px] font-normal text-gray-500">· optional</span>}
            </h2>
            <p className="mb-4 text-[13.5px] text-gray-400">{sub}</p>
        </>
    )
}
