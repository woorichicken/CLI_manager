import { resourceStatus, type ResourcesNow } from '../../../../shared/resources'
import { momentWords } from './chartMath'
import { nowOf, type MacChoice, type Shown } from './useResources'

const WORDS = { ok: 'OK', 'memory-short': 'Memory short', 'disk-low': 'Disk almost full' } as const

interface MacPickerProps {
    macs: MacChoice[]
    now: Record<string, Shown<ResourcesNow>>
    chosen: string | null
    onChoose: (macId: string | null) => void
}

export function macProblem(mac: MacChoice, shown: Shown<ResourcesNow>): string | null {
    if (mac.id === null) return null
    if (!mac.reachable) return mac.asOf ? `as of ${momentWords(mac.asOf)}` : 'not reached'
    return shown.problem ? 'no answer' : null
}

export function MacPicker({ macs, now, chosen, onChoose }: MacPickerProps) {
    return (
        <div className="flex items-center gap-1 flex-wrap min-w-0" role="group" aria-label="Mac">
            {macs.map((mac) => {
                const shown = nowOf(now, mac.id)
                const problem = macProblem(mac, shown)
                const status = shown.value ? resourceStatus(shown.value.now) : null
                const bad = !problem && status !== null && status !== 'ok'
                const words = problem ?? (status && shown.value?.now ? WORDS[status] : '')
                return (
                    <button
                        key={mac.id ?? 'here'}
                        onClick={() => onChoose(mac.id)}
                        aria-pressed={chosen === mac.id}
                        data-resource-mac={mac.id ?? 'here'}
                        data-status={problem ? 'unreachable' : status ?? 'unknown'}
                        title={problem ? shown.problem ?? `${mac.name} can't be reached` : mac.name}
                        className={`h-7 px-2.5 rounded text-xs flex items-center gap-1.5 transition-colors ${chosen === mac.id ? 'bg-white/10 text-gray-100' : 'text-gray-400 hover:bg-white/5'}`}
                    >
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${bad ? 'bg-red-400' : problem || !words ? 'bg-gray-500' : 'bg-emerald-400'}`} />
                        <span className="truncate max-w-[160px]">{mac.name}</span>
                        {words && <span className={bad ? 'text-red-300' : 'text-gray-500'}>{words}</span>}
                    </button>
                )
            })}
        </div>
    )
}
