import type { ResourceEvent, ResourceHistoryView } from '../../../../shared/resources'
import { eventMoment, momentWords } from './chartMath'

interface WhatHappenedProps {
    history: ResourceHistoryView | null
    moment: number | null
    onChoose: (moment: number) => void
}

export function WhatHappened({ history, moment, onChoose }: WhatHappenedProps) {
    const events = history?.events ?? []
    return (
        <section className="bg-[#1e1e20] border border-white/10 rounded-lg py-2 flex flex-col min-h-0 max-h-[420px]" aria-label="What happened" data-resource-events>
            <h3 className="px-3 pb-1 text-xs text-gray-400 shrink-0">What happened</h3>
            {events.length === 0 && <p className="px-3 py-2 text-[11px] text-gray-500">{history ? 'Nothing stood out in this stretch.' : 'Reading…'}</p>}
            <ul className="overflow-y-auto px-1">
                {events.map((event, index) => <EventRow key={`${event.at}-${event.kind}-${index}`} event={event} chosen={moment === eventMoment(event)} onChoose={onChoose} />)}
            </ul>
        </section>
    )
}

function EventRow({ event, chosen, onChoose }: { event: ResourceEvent; chosen: boolean; onChoose: (moment: number) => void }) {
    return (
        <li>
            <button
                onClick={() => onChoose(eventMoment(event))}
                aria-pressed={chosen}
                data-resource-event={event.kind}
                className={`w-full text-left flex gap-3 px-2 py-1.5 rounded ${chosen ? 'bg-white/[.07]' : 'hover:bg-white/5'}`}
            >
                <span className={`text-xs shrink-0 w-[4.5rem] tabular-nums ${event.severe ? 'text-red-300' : 'text-gray-400'}`}>{momentWords(event.at)}</span>
                <span className="min-w-0">
                    <span className={`block text-xs break-words ${event.severe ? 'text-red-200' : 'text-gray-200'}`}>{event.title}</span>
                    <span className="block text-[11px] text-gray-500 break-words">{event.detail}</span>
                </span>
            </button>
        </li>
    )
}
