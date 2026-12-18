const FRAME = 'relative mb-3 h-[92px] rounded-lg border border-white/10 bg-black/30 overflow-hidden'
const PILL = 'absolute flex h-6 items-center gap-1.5 rounded-full border border-white/15 bg-[#1f1f27] px-2.5 text-[10.5px] text-gray-200'
const DOT = 'h-1.5 w-1.5 rounded-full'

export function MapSample() {
    return (
        <div className={FRAME} aria-hidden="true" data-whats-new-sample="map">
            <svg className="absolute inset-0 h-full w-full" viewBox="0 0 300 92" preserveAspectRatio="none">
                <path d="M92 46 C 120 46, 120 22, 150 22" stroke="#a78bfa" strokeWidth="1.2" fill="none" />
                <path d="M92 46 C 120 46, 120 70, 150 70" stroke="#a78bfa" strokeWidth="1.2" fill="none" />
            </svg>
            <span className={`${PILL} left-3 top-[34px]`}><i className={`${DOT} bg-gray-400`} />lead</span>
            <span className={`${PILL} left-[150px] top-[10px]`}><i className={`${DOT} bg-blue-400`} />api · working</span>
            <span className={`${PILL} left-[150px] top-[58px]`}><i className={`${DOT} bg-amber-400`} />web · waiting</span>
        </div>
    )
}

const BOARD_COLUMNS: { name: string; cards: { label: string; dot: string }[] }[] = [
    { name: 'Needs you', cards: [{ label: 'web', dot: 'bg-amber-400' }] },
    { name: 'Working', cards: [{ label: 'api', dot: 'bg-blue-400' }, { label: 'docs', dot: 'bg-blue-400' }] },
    { name: 'Done', cards: [{ label: 'tests', dot: 'bg-emerald-400' }] }
]

export function BoardSample() {
    return (
        <div className={`${FRAME} grid grid-cols-3 gap-1.5 p-2`} aria-hidden="true" data-whats-new-sample="board">
            {BOARD_COLUMNS.map((column) => (
                <div key={column.name} className="rounded-md bg-white/[0.03] p-1.5">
                    <div className="mb-1 text-[9.5px] font-semibold uppercase tracking-wide text-gray-500">{column.name}</div>
                    <div className="space-y-1">
                        {column.cards.map((card) => (
                            <div key={card.label} className="flex items-center gap-1.5 rounded border border-white/10 bg-[#1f1f27] px-1.5 py-1 text-[10px] text-gray-200">
                                <i className={`${DOT} ${card.dot}`} />{card.label}
                            </div>
                        ))}
                    </div>
                </div>
            ))}
        </div>
    )
}

export function PhoneSample() {
    return (
        <div className={`${FRAME} flex items-center justify-center gap-4`} aria-hidden="true" data-whats-new-sample="phone">
            <div className="flex h-[78px] w-[44px] flex-col gap-1 rounded-[9px] border border-white/25 bg-[#1f1f27] p-1.5">
                <div className="h-1 w-3 self-center rounded-full bg-white/20" />
                <div className="flex items-center gap-1"><i className={`${DOT} bg-amber-400`} /><span className="h-1 flex-1 rounded bg-white/25" /></div>
                <div className="flex items-center gap-1"><i className={`${DOT} bg-blue-400`} /><span className="h-1 flex-1 rounded bg-white/15" /></div>
                <div className="flex items-center gap-1"><i className={`${DOT} bg-gray-400`} /><span className="h-1 flex-1 rounded bg-white/15" /></div>
            </div>
            <div className="max-w-[170px] rounded-lg border border-amber-400/30 bg-amber-500/10 px-2.5 py-1.5 text-[10.5px] leading-snug text-amber-100">
                web is waiting for you — «Use the staging database?»
            </div>
        </div>
    )
}

export function RemoteHostsSample() {
    return (
        <div className={FRAME} aria-hidden="true" data-whats-new-sample="remote-hosts">
            <svg className="absolute inset-0 h-full w-full" viewBox="0 0 300 92" preserveAspectRatio="none">
                <path d="M112 46 L 176 46" stroke="#94a3b8" strokeWidth="1.2" strokeDasharray="4 3" fill="none" />
            </svg>
            <span className="absolute left-[118px] top-[30px] text-[9.5px] text-gray-500">ssh · tmux</span>
            <div className="absolute left-3 top-[18px] w-[100px] rounded-md border border-white/15 bg-[#1f1f27] p-1.5 text-[10px] text-gray-300">
                <div className="mb-1 text-[9.5px] text-gray-500">This Mac</div>
                <div className="flex items-center gap-1.5"><i className={`${DOT} bg-blue-400`} />api</div>
            </div>
            <div className="absolute left-[180px] top-[18px] w-[108px] rounded-md border border-emerald-500/30 bg-[#1f1f27] p-1.5 text-[10px] text-gray-300">
                <div className="mb-1 text-[9.5px] text-emerald-300/80">mini</div>
                <div className="flex items-center gap-1.5"><i className={`${DOT} bg-blue-400`} />render</div>
            </div>
        </div>
    )
}

export function KeepSessionsSample() {
    return (
        <div className={FRAME} aria-hidden="true" data-whats-new-sample="keep-sessions">
            <svg className="absolute inset-0 h-full w-full" viewBox="0 0 300 92" preserveAspectRatio="none">
                <path d="M112 46 L 176 46" stroke="#a78bfa" strokeWidth="1.2" fill="none" />
            </svg>
            <span className="absolute left-[120px] top-[30px] text-[9.5px] text-gray-500">reattach</span>
            <div className="absolute left-3 top-[18px] w-[100px] rounded-md border border-dashed border-white/15 bg-[#1f1f27] p-1.5 text-[10px] text-gray-400">
                <div className="mb-1 text-[9.5px] text-gray-500">CLI Manager</div>
                <div>Updating…</div>
            </div>
            <div className="absolute left-[180px] top-[18px] w-[108px] rounded-md border border-violet-400/40 bg-[#1f1f27] p-1.5 text-[10px] text-gray-300">
                <div className="mb-1 text-[9.5px] text-violet-300/80">terminal host</div>
                <div className="flex items-center gap-1.5"><i className={`${DOT} bg-blue-400`} />claude · working</div>
            </div>
        </div>
    )
}

export function MapHideSample() {
    return (
        <div className={FRAME} aria-hidden="true" data-whats-new-sample="map-hide">
            <svg className="absolute inset-0 h-full w-full" viewBox="0 0 300 92" preserveAspectRatio="none">
                <path d="M92 46 C 120 46, 120 22, 150 22" stroke="#a78bfa" strokeWidth="1.2" fill="none" />
            </svg>
            <span className={`${PILL} left-3 top-[34px]`}><i className={`${DOT} bg-gray-400`} />lead</span>
            <span className={`${PILL} left-[150px] top-[10px]`}><i className={`${DOT} bg-blue-400`} />api · working</span>
            <span className={`${PILL} left-[150px] top-[58px] border-dashed opacity-40 line-through`}><i className={`${DOT} bg-gray-500`} />work · hidden</span>
            <span className="absolute right-2 top-2 rounded-full bg-white/10 px-2 py-0.5 text-[9.5px] text-gray-300">1 hidden · Show all</span>
        </div>
    )
}

export function PluginFeedbackSample() {
    return (
        <div className={`${FRAME} p-2`} aria-hidden="true" data-whats-new-sample="plugin-feedback">
            <div className="mb-1.5 flex items-center gap-1.5 text-[9.5px] text-gray-500">
                <span className="flex-1">Todos</span>
                <span className="rounded border border-blue-400/40 bg-blue-500/20 px-1.5 text-blue-200">Feedback · 1</span>
            </div>
            <div className="space-y-1 text-[10px] text-gray-300">
                <div className="rounded border-2 border-amber-400/70 bg-[#1f1f27] px-1.5 py-0.5">Buy milk</div>
                <div className="rounded border border-white/10 bg-[#1f1f27] px-1.5 py-0.5">Call home</div>
            </div>
            <div className="absolute right-2 bottom-2 max-w-[150px] rounded-md border border-amber-400/30 bg-amber-500/10 px-2 py-1 text-[9.5px] leading-snug text-amber-100">
                «The checkbox is too small»
            </div>
        </div>
    )
}

export function BotsSample() {
    return (
        <div className={`${FRAME} p-2 text-[9.5px] text-gray-300`} aria-hidden="true" data-whats-new-sample="bots">
            <div className="mb-1 font-semibold text-gray-500">BOTS</div>
            <div className="flex items-center gap-1.5 rounded px-1 py-0.5 bg-white/5">
                <span className="text-gray-500">▾</span>
                <span className="text-sky-300">◆</span>
                <span className="flex-1">release-notes</span>
                <i className={`${DOT} inline-block bg-blue-400`} />
                <span className="rounded-full bg-amber-400/20 px-1 text-amber-300">1</span>
            </div>
            <div className="ml-4 border-l border-white/10 pl-1.5 text-gray-400">release-notes · Claude Code</div>
            <div className="mt-0.5 flex items-center gap-1.5 px-1 py-0.5 text-gray-500">
                <span>▸</span>
                <span className="text-sky-300/60">◆</span>
                <span className="flex-1">triage</span>
                <span>☾</span>
            </div>
        </div>
    )
}
