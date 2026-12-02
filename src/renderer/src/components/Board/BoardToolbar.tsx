import React from 'react'
import { ChevronDown, Columns3, Eye, X } from 'lucide-react'
import type { SessionScreenState } from '../../../../shared/types'
import type { AgentCli } from '../../../../shared/gettingStarted'
import { SESSION_WORK_ROLES, SESSION_WORK_ROLE_LABELS } from '../../../../shared/sessionLabels'
import { BOARD_DISPLAY_KEYS, type BoardDisplay, type BoardFilter, type BoardGroup, type BoardStateFilter } from '../../utils/board'
import { BoardMenuButton } from './BoardMenu'

const DISPLAY_LABELS: Record<keyof BoardDisplay, { label: string; hint?: string }> = {
    statusIcon: { label: 'Status icon' },
    lastLine: { label: 'Last line', hint: 'or question' },
    agentLogo: { label: 'Agent logo' },
    time: { label: 'Time' },
    subDone: { label: 'Sub-sessions finished', hint: '↳ 1/3' },
    sessionId: { label: 'Session ID', hint: '#7e61' },
    leadName: { label: 'Lead name', hint: 'By status only' },
    tags: { label: 'Tags' },
    workspace: { label: 'Workspace' },
    progressBar: { label: 'Progress bar' },
    counts: { label: 'Counts' }
}
const LANE_HEADER_KEYS: Array<keyof BoardDisplay> = ['progressBar', 'counts']

const AGENT_LABELS: Record<AgentCli | 'none', string> = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', opencode: 'OpenCode', none: 'Shell (no agent)' }

const PILLS: Array<{ state: BoardStateFilter; label: string; tone: string }> = [
    { state: 'waiting', label: 'waiting', tone: 'text-amber-300 border-amber-400/45 bg-amber-400/10' },
    { state: 'error', label: 'error', tone: 'text-red-300 border-red-500/45 bg-red-500/10' },
    { state: 'done', label: 'not seen', tone: 'text-emerald-300 border-emerald-400/40 bg-emerald-400/[0.08]' }
]

function toggleIn<T>(list: T[], value: T): T[] {
    return list.includes(value) ? list.filter(item => item !== value) : [...list, value]
}

interface BoardToolbarProps {
    total: number
    counts: Record<SessionScreenState, number>
    filter: BoardFilter
    onFilter: React.Dispatch<React.SetStateAction<BoardFilter>>
    layout: 'board' | 'list'
    onLayout: (layout: 'board' | 'list') => void
    group: BoardGroup
    onGroup: (group: BoardGroup) => void
    display: BoardDisplay
    onToggleDisplay: (key: keyof BoardDisplay) => void
    onResetDisplay: () => void
    /** the agents the board's sessions use, `none` for a shell — the Agent ▾ choices */
    agents: Array<AgentCli | 'none'>
    onClose: () => void
}

/**
 * The Board's top row (mock A, r5): title and count · waiting · error · not seen pills (they filter) · Board | List ·
 * Group ▾ · Agent ▾ · Role ▾ · the eye menu (what cards show, saved per group) · close.
 */
export function BoardToolbar({ total, counts, filter, onFilter, layout, onLayout, group, onGroup, display, onToggleDisplay, onResetDisplay, agents, onClose }: BoardToolbarProps): React.ReactElement {
    const setFilter = onFilter
    const setLayout = onLayout
    const setGroup = onGroup
    const toggleDisplay = onToggleDisplay
    const resetDisplay = onResetDisplay
    const usedAgents = agents
    // wraps on a narrow window: the controls go to a second line rather than over the pills
    return (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3.5 py-2.5 border-b border-white/10 shrink-0 min-w-0" data-board-bar>
            <Columns3 size={14} className="shrink-0 text-blue-300" />
            <b className="text-sm text-gray-100 shrink-0">Board</b>
            <span className="text-gray-500 text-xs shrink-0" data-board-total>{total}</span>
            <div className="flex items-center gap-1 ml-1.5 min-w-0" data-board-pills>
                {PILLS.map(pill => {
                    const on = filter.states.includes(pill.state)
                    return (
                        <button
                            key={pill.state}
                            type="button"
                            data-board-pill={pill.state}
                            aria-pressed={on}
                            title={on ? 'Show every session again' : `Only the sessions ${pill.state === 'done' ? 'that finished while you were not looking' : pill.state === 'waiting' ? 'waiting for you' : 'whose last turn failed'}`}
                            onClick={() => setFilter(current => ({ ...current, states: toggleIn(current.states, pill.state) }))}
                            className={`shrink-0 text-[10.5px] rounded-full px-1.5 py-px border whitespace-nowrap ${pill.tone} ${on ? 'ring-1 ring-current' : ''}`}
                        >
                            {counts[pill.state]} {pill.label}
                        </button>
                    )
                })}
            </div>
            <div className="ml-auto flex items-center gap-1.5 shrink-0" data-board-controls>
                <div className="flex border border-white/10 rounded-md overflow-hidden text-xs" role="radiogroup" aria-label="Layout">
                    {(['board', 'list'] as const).map(option => (
                        <button
                            key={option}
                            type="button"
                            role="radio"
                            aria-checked={layout === option}
                            data-board-layout={option}
                            onClick={() => setLayout(option)}
                            className={`px-2.5 py-[3px] ${layout === option ? 'bg-[#22222b] text-gray-100' : 'text-gray-400 hover:text-gray-200'}`}
                        >
                            {option === 'board' ? 'Board' : 'List'}
                        </button>
                    ))}
                </div>
                {layout === 'board' && (
                    <BoardMenuButton
                        id="group"
                        ariaLabel={`Group: ${group === 'lead' ? 'Lead' : 'Status'}`}
                        label={<>Group: <b className="text-gray-100 font-medium">{group === 'lead' ? 'Lead' : 'Status'}</b> <ChevronDown size={11} /></>}
                        kind="radio"
                        width={170}
                        sections={[{ items: [
                            { key: 'lead', label: 'Lead', checked: group === 'lead', hint: 'a lane per lead' },
                            { key: 'status', label: 'Status', checked: group === 'status', hint: 'what each needs' }
                        ] }]}
                        onToggle={key => setGroup(key === 'status' ? 'status' : 'lead')}
                    />
                )}
                <BoardMenuButton
                    id="agent"
                    ariaLabel="Filter by agent"
                    label={<>Agent{filter.agents.length > 0 ? ` · ${filter.agents.length}` : ''} <ChevronDown size={11} /></>}
                    kind="check"
                    active={filter.agents.length > 0}
                    width={190}
                    sections={[{ items: usedAgents.map(agent => ({ key: agent, label: AGENT_LABELS[agent], checked: filter.agents.includes(agent) })) }]}
                    onToggle={key => setFilter(current => ({ ...current, agents: toggleIn(current.agents, key) }))}
                />
                <BoardMenuButton
                    id="role"
                    ariaLabel="Filter by role"
                    label={<>Role{filter.roles.length > 0 ? ` · ${filter.roles.length}` : ''} <ChevronDown size={11} /></>}
                    kind="check"
                    active={filter.roles.length > 0}
                    width={170}
                    sections={[{ items: [...SESSION_WORK_ROLES, 'none' as const].map(role => ({
                        key: role,
                        label: role === 'none' ? 'No role' : SESSION_WORK_ROLE_LABELS[role],
                        checked: filter.roles.includes(role)
                    })) }]}
                    onToggle={key => setFilter(current => ({ ...current, roles: toggleIn(current.roles, key) }))}
                />
                <BoardMenuButton
                    id="display"
                    ariaLabel="Display — what the cards show"
                    title="Display — what the cards show"
                    label={<Eye size={14} />}
                    iconOnly
                    alignRight
                    kind="check"
                    width={250}
                    sections={[
                        { title: 'Show on cards', items: BOARD_DISPLAY_KEYS.filter(key => !LANE_HEADER_KEYS.includes(key)).map(key => ({ key, ...DISPLAY_LABELS[key], checked: display[key] })) },
                        { title: 'Lane header', items: LANE_HEADER_KEYS.map(key => ({ key, ...DISPLAY_LABELS[key], checked: display[key] })) }
                    ]}
                    onToggle={key => toggleDisplay(key as keyof BoardDisplay)}
                    footer={() => (
                        <div className="border-t border-white/10 mt-1 px-2 pt-[7px] pb-[3px] text-[11px] text-gray-500">
                            Saved for this board ·{' '}
                            <button type="button" data-board-display-reset onClick={resetDisplay} className="hover:text-gray-300 underline-offset-2 hover:underline">Reset</button>
                        </div>
                    )}
                />
                <button
                    type="button"
                    data-board-close
                    onClick={onClose}
                    className="p-1 rounded hover:bg-red-500/20 text-gray-400 hover:text-red-400"
                    title="Close tab"
                    aria-label="Close Board"
                >
                    <X size={14} />
                </button>
            </div>
        </div>
    )
}
