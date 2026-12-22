import React, { useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import type { CronInput } from '../../../../shared/autocron'
import { climCronNew, cronApiBody, cronForAgent, cronMissing } from '../../utils/cronForAgent'

const COPIED_MS = 1500

/** Under a new job's form: how an agent makes the same job, following the form as it is filled in. */
export function CronAgentCommand({ input, problem }: { input: CronInput; problem?: string }): React.ReactElement {
    const [copied, setCopied] = useState<'yes' | 'failed' | null>(null)
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
    useEffect(() => () => {
        if (timer.current) clearTimeout(timer.current)
    }, [])
    const missing = cronMissing(input)
    const why = missing.length > 0 ? `Fill in ${missing.join(', ')} first.` : problem
    const line = climCronNew(input) ?? `POST /v1/crons ${JSON.stringify(cronApiBody(input))}`
    const copy = async (): Promise<void> => {
        const done = await navigator.clipboard.writeText(cronForAgent(input)).then(() => 'yes' as const, () => 'failed' as const)
        setCopied(done)
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(null), COPIED_MS)
    }
    return (
        <section className="mt-6 max-w-xl border-t border-white/10 pt-4 space-y-2" data-testid="autocron-for-agent">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[11px] uppercase tracking-wide text-gray-500">For an agent: the same job as a command</h3>
                <span title={why ?? 'The command, and the same over the Control API, to paste to an agent'}>
                    <button
                        type="button"
                        disabled={why !== undefined}
                        onClick={() => void copy()}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-white/10 text-xs text-gray-300 hover:text-white hover:border-white/25 disabled:opacity-40 whitespace-nowrap"
                        data-testid="autocron-copy-for-agent"
                    >
                        {copied === 'yes' ? <Check size={12} /> : <Copy size={12} />}
                        {copied === 'yes' ? 'Copied' : copied === 'failed' ? 'Could not copy' : 'Copy for agent'}
                    </button>
                </span>
            </div>
            <pre className="max-h-40 overflow-auto rounded border border-white/5 bg-black/30 p-2 text-[11.5px] leading-relaxed text-gray-300 whitespace-pre-wrap break-words font-mono" data-testid="autocron-command">{line}</pre>
            <p className="text-[11px] text-gray-500">{why ?? 'A job an agent makes runs only while the AI Control API is on (Settings › Agents).'}</p>
        </section>
    )
}
