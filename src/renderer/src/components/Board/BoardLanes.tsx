import React, { useState } from 'react'
import { Crown, Flag } from 'lucide-react'
import type { SessionScreenState } from '../../../../shared/types'
import {
    boardEmptyMessage,
    countStates,
    shortSessionId,
    splitMore,
    STATUS_COLUMN_LIMIT,
    type BoardDisplay,
    type LeadBoard,
    type StatusColumn
} from '../../utils/board'
import { hasPrimaryModifier } from '../../utils/platform'
import { pressAction } from '../../utils/sessionPeek'
import { BOARD_STATE_COLOURS, BoardCard, BoardStatusIcon, type BoardCardModel } from './BoardCard'
import { BotFace } from '../BotFace'

interface LanesProps {
    cards: ReadonlyMap<string, BoardCardModel>
    display: BoardDisplay
    /** whether any state/agent/role filter is active (affects empty wording — fb-1205b a9c40760) */
    filtered: boolean
    /** a press on a card: `byKeyboard` for Enter/Space (event.detail 0) or ⌘-click (fb-1205b 6df972f9) — see BoardPage */
    onShow: (id: string, byKeyboard: boolean) => void
}

const stateOfCards = (cards: ReadonlyMap<string, BoardCardModel>) => (id: string): SessionScreenState => cards.get(id)?.state ?? 'idle'

/**
 * Lanes share the width (mock: five lanes beside a 256px sidebar at 1280) down to this floor; more lanes than fit
 * scroll sideways. The basis is 0, not the content: a card's nowrap line would otherwise widen its lane to the cap.
 */
const LANE = 'flex-[1_1_0] min-w-[148px] max-w-[360px] flex flex-col gap-1.5'

/** Bar segments in the mock's order: finished, waiting, error, working (the rest is the track). */
const BAR: SessionScreenState[] = ['done', 'waiting', 'error', 'working']

function Header({ card, members, display, stateOf, onShow }: {
    card: BoardCardModel
    members: string[]
    display: BoardDisplay
    stateOf: (id: string) => SessionScreenState
    onShow: (id: string, byKeyboard: boolean) => void
}): React.ReactElement {
    const counts = countStates(members, stateOf)
    // finished = done (unseen) + idle, as the cards' ↳ — 「done」 is kept for the unseen ones only (the sidebar's green)
    const finished = counts.done + counts.idle
    const total = members.length
    const segments: Record<SessionScreenState, number> = { ...counts, done: finished }
    const tone = card.state === 'waiting' ? 'border-amber-400/55' : card.state === 'error' ? 'border-red-500/55' : 'border-white/10'
    return (
        <button
            type="button"
            data-board-lane-head={card.id}
            data-state={card.state}
            onClick={event => onShow(card.id, pressAction(event.detail, hasPrimaryModifier(event)) === 'go')}
            title={`${card.name}\nClick to open it beside the Board · ⌘ Click or Enter to go to the session · Right-click for its menu`}
            className={`block text-left rounded-lg border bg-[#17171d] px-2 py-[7px] hover:border-white/25 focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-400 ${tone}`}
        >
            <div className="flex items-center gap-1.5 font-semibold text-[12.5px] text-gray-100 min-w-0">
                {display.statusIcon && <BoardStatusIcon state={card.state} />}
                <Flag size={13} className="shrink-0 text-rose-400" />
                {card.bot && <BotFace bot={card.bot} size={16} fallback={null} />}
                <span className="truncate min-w-0" data-board-lane-name>{card.name}</span>
            </div>
            {card.line && (card.lineKind !== 'line' || display.lastLine) && (
                <div className={`mt-[3px] truncate ${card.lineKind === 'question' ? 'text-amber-300 text-[11.5px]' : card.lineKind === 'error' ? 'text-red-300 font-mono text-[11px]' : 'text-gray-400 font-mono text-[11px]'}`}>{card.line}</div>
            )}
            {display.progressBar && total > 0 && (
                <div className="h-1 rounded-sm bg-[#26262e] overflow-hidden mt-1.5 flex" data-board-lane-progress>
                    {BAR.map(state => (
                        <i key={state} className="block h-full" style={{ width: `${(segments[state] / total) * 100}%`, background: BOARD_STATE_COLOURS[state] }} />
                    ))}
                </div>
            )}
            {display.counts && total > 0 && (
                <div className="flex flex-wrap items-center gap-x-1.5 mt-[5px] text-[10.5px] text-gray-500" data-board-lane-counts>
                    <span className="whitespace-nowrap">{finished}/{total} finished</span>
                    {counts.waiting > 0 && <span className="text-amber-300">{counts.waiting} waiting</span>}
                    {counts.error > 0 && <span className="text-red-300">{counts.error} error</span>}
                    {display.sessionId && <span className="ml-auto font-mono">#{shortSessionId(card.id)}</span>}
                </div>
            )}
        </button>
    )
}

function ChiefRow({ card, display, onShow }: { card: BoardCardModel; display: BoardDisplay; onShow: (id: string, byKeyboard: boolean) => void }): React.ReactElement {
    return (
        <button
            type="button"
            data-board-chief={card.id}
            data-state={card.state}
            onClick={event => onShow(card.id, pressAction(event.detail, hasPrimaryModifier(event)) === 'go')}
            title={`${card.name}\nClick to open it beside the Board · ⌘ Click or Enter to go to the session · Right-click for its menu`}
            className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg border border-white/10 bg-[#15151b] text-left min-w-0 hover:border-white/25 focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-400"
        >
            {display.statusIcon && <BoardStatusIcon state={card.state} />}
            <Crown size={14} className="shrink-0 text-rose-400" />
            {card.bot && <BotFace bot={card.bot} size={16} fallback={null} />}
            <b className="text-[12.5px] text-gray-100 font-semibold shrink-0 max-w-[40%] truncate">{card.name}</b>
            {card.line && <span className={`truncate min-w-0 text-[11.5px] ${card.lineKind === 'question' ? 'text-amber-300' : 'text-gray-400 font-mono'}`}>{card.line}</span>}
            <span className="ml-auto shrink-0 text-[11px] text-gray-500">{display.time ? card.ago : ''}</span>
        </button>
    )
}

/** Group: Lead — the chiefs on top, a lane per lead, each chief's sessions that opened nothing, then 「Not in a tree」. */
export function LeadLanes({ board, cards, display, filtered, onShow }: LanesProps & { board: LeadBoard }): React.ReactElement {
    const stateOf = stateOfCards(cards)
    const card = (id: string) => cards.get(id)
    return (
        <div className="flex-1 min-h-0 flex flex-col" data-board-group-body="lead">
            {board.chiefs.length > 0 && (
                <div className="px-3.5 pt-2.5 flex flex-col gap-1.5">
                    {board.chiefs.map(id => card(id) && <ChiefRow key={id} card={card(id)!} display={display} onShow={onShow} />)}
                </div>
            )}
            <div className="flex-1 min-h-0 overflow-auto px-3.5 py-2.5" data-board-scroll>
                <div className="flex gap-2 items-start">
                    {board.lanes.map(lane => {
                        const lead = card(lane.leadId)
                        if (!lead) return null
                        return (
                            <section key={lane.leadId} className={LANE} data-board-lane={lane.leadId}>
                                <Header card={lead} members={lane.members} display={display} stateOf={stateOf} onShow={onShow} />
                                {/* a lead (role lead) that opened nothing yet: say so, not an empty box (board-lead-role-1204) */}
                                {lane.members.length === 0 && (
                                    <div className="flex items-center px-2 py-1.5 text-[11.5px] text-gray-500 rounded-lg border border-dashed border-white/10">
                                        <span data-board-lane-empty>No sessions yet</span>
                                        {/* the counts row (where the id sits) is hidden on an empty lane: the id comes here */}
                                        {display.sessionId && <span className="ml-auto font-mono text-[10.5px]">#{shortSessionId(lane.leadId)}</span>}
                                    </div>
                                )}
                                {lane.cards.map(entry => {
                                    const model = card(entry.id)
                                    return model ? <BoardCard key={entry.id} card={model} display={display} depth={entry.depth} shortId={shortSessionId(entry.id)} onShow={onShow} /> : null
                                })}
                            </section>
                        )
                    })}
                    {board.direct.map(group => {
                        const chief = card(group.chiefId)
                        return (
                            <section key={`direct:${group.chiefId}`} className={LANE} data-board-lane="direct" data-board-direct={group.chiefId}>
                                <div
                                    className="rounded-lg border border-white/10 bg-[#17171d] px-2 py-[7px]"
                                    title={`Sessions straight under ${chief?.name ?? 'this session'} that opened none of their own`}
                                >
                                    <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-gray-400 min-w-0">
                                        <Crown size={12} className="shrink-0 text-rose-400/70" />
                                        <span className="truncate min-w-0" data-board-direct-name>Under {chief?.name ?? ''}</span>
                                    </div>
                                    <div className="mt-[5px]"><span className="text-[10.5px] rounded-full px-1.5 py-px border border-white/10 text-gray-400">{group.ids.length}</span></div>
                                </div>
                                {group.ids.map(id => {
                                    const model = card(id)
                                    return model ? <BoardCard key={id} card={model} display={display} shortId={shortSessionId(id)} onShow={onShow} /> : null
                                })}
                            </section>
                        )
                    })}
                    {board.loose.length > 0 && (
                        <section className={LANE} data-board-lane="loose">
                            <div className="rounded-lg border border-white/10 bg-[#17171d] px-2 py-[7px]">
                                <div className="text-[12.5px] font-semibold text-gray-400">Not in a tree</div>
                                <div className="mt-[5px]"><span className="text-[10.5px] rounded-full px-1.5 py-px border border-white/10 text-gray-400">{board.loose.length}</span></div>
                            </div>
                            {board.loose.map(id => {
                                const model = card(id)
                                return model ? <BoardCard key={id} card={model} display={display} shortId={shortSessionId(id)} onShow={onShow} /> : null
                            })}
                        </section>
                    )}
                    {board.lanes.length === 0 && board.direct.length === 0 && board.loose.length === 0 && (
                        <div className="text-xs text-gray-500 px-1 py-6" data-board-empty>{boardEmptyMessage(filtered)}</div>
                    )}
                </div>
            </div>
        </div>
    )
}

/** Group: Status — Needs you · Done, not seen · Working · Idle, long columns folded into 「+N more」. */
export function StatusColumns({ columns, cards, display, filtered, onShow }: LanesProps & { columns: StatusColumn[] }): React.ReactElement {
    const [expanded, setExpanded] = useState<Set<string>>(new Set())
    // a filter that leaves nothing says so, as the Lead group does (QA 12-03 45c5863b) — four empty columns read as «still loading»
    if (columns.every(column => column.ids.length === 0)) {
        return (
            <div className="flex-1 min-h-0 overflow-auto px-3.5 py-2.5" data-board-scroll data-board-group-body="status">
                <div className="text-xs text-gray-500 px-1 py-6" data-board-empty>{boardEmptyMessage(filtered)}</div>
            </div>
        )
    }
    return (
        <div className="flex-1 min-h-0 overflow-auto px-3.5 py-2.5" data-board-scroll data-board-group-body="status">
            <div className="flex gap-2 items-start">
                {columns.map(column => {
                    const { shown, more } = splitMore(column.ids, STATUS_COLUMN_LIMIT, expanded.has(column.key))
                    return (
                        <section key={column.key} className={LANE} data-board-column={column.key}>
                            <div className="flex items-center gap-1.5 font-semibold text-[12.5px] text-gray-100 px-0.5 pb-1">
                                <BoardStatusIcon state={column.states[0]} />
                                <span>{column.title}</span>
                                <span className="text-gray-500 font-normal" data-board-column-count>{column.ids.length}</span>
                            </div>
                            {shown.map(id => {
                                const model = cards.get(id)
                                return model ? <BoardCard key={id} card={model} display={display} shortId={shortSessionId(id)} onShow={onShow} /> : null
                            })}
                            {more > 0 && (
                                <button
                                    type="button"
                                    data-board-more={column.key}
                                    onClick={() => setExpanded(prev => new Set(prev).add(column.key))}
                                    className="text-left text-[11.5px] text-gray-500 hover:text-gray-300 px-1 py-0.5"
                                >
                                    +{more} more
                                </button>
                            )}
                        </section>
                    )
                })}
            </div>
        </div>
    )
}
