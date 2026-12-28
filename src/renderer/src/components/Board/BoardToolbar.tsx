import { WorkViewSwitch } from './WorkViewSwitch'
import type { WorkView } from '../../utils/workViews'
import React from 'react'
import { Bot, ChevronDown, Eye } from 'lucide-react'
import clsx from 'clsx'
import type { SessionScreenState } from '../../../../shared/types'
import { SESSION_WORK_ROLES, SESSION_WORK_ROLE_LABELS } from '../../../../shared/sessionLabels'
import { BOARD_AGENT_CHOICES, BOARD_DISPLAY_KEYS, type BoardAgentChoice, type BoardDisplay, type BoardFilter, type BoardGroup, type BoardStateFilter } from '../../utils/board'
import type { WorkScope } from '../../utils/work'
import { BoardStatusIcon } from './BoardCard'
import { FindField } from '../ui'
import { BoardMenuButton } from './BoardMenu'

const DISPLAY_LABELS: Record<keyof BoardDisplay, { label: string; hint?: string }> = {
    lastLine: { label: 'Last words' },
    counts: { label: 'Counts', hint: 'below · to do' },
    leadName: { label: 'Lead name' },
    time: { label: 'Time' },
    agentLogo: { label: 'Agent logo' },
    sessionId: { label: 'Session ID', hint: '#7e61' },
    tags: { label: 'Tags' },
    workspace: { label: 'Workspace' }
}

const AGENT_LABELS: Record<BoardAgentChoice, string> = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', opencode: 'OpenCode', none: 'Shell (no agent)' }

const PILLS: Array<{ state: BoardStateFilter; label: string; only: string }> = [
    { state: 'waiting', label: 'Waiting', only: 'waiting for you' },
    { state: 'error', label: 'Failed', only: 'whose last turn failed' },
    { state: 'done', label: 'Not seen', only: 'that finished while you were not looking' },
    { state: 'working', label: 'Working', only: 'working now' }
]

function toggleIn<T>(list: T[], value: T): T[] {
    return list.includes(value) ? list.filter(item => item !== value) : [...list, value]
}

interface ScopeSwitchProps {
    scope: WorkScope
    onScope: (scope: WorkScope) => void
    bots: number
    total: number
    /** sessions waiting that no bot's row speaks for: the yellow number while only the bots are shown */
    outside: number
}

function ScopeSwitch({ scope, onScope, bots, total, outside }: ScopeSwitchProps): React.ReactElement {
    const segment = (on: boolean): string => clsx('ds-focus inline-flex h-[26px] items-center gap-1.5 rounded-md px-2.5 text-ds-control', on ? 'bg-white/15 text-white' : 'text-ds-ink-2 hover:text-ds-ink')
    return (
        <div role="group" aria-label="Show" className="flex shrink-0 rounded-lg bg-white/[0.06] p-0.5">
            <button type="button" data-work-scope="bots" aria-pressed={scope === 'bots'} onClick={() => onScope('bots')} className={segment(scope === 'bots')}>
                <Bot size={13} /> Bots <b className="font-medium tabular-nums">{bots}</b>
            </button>
            <button type="button" data-work-scope="all" aria-pressed={scope === 'all'} onClick={() => onScope('all')} title={outside > 0 && scope === 'bots' ? `${outside} waiting for you outside the bots` : undefined} className={segment(scope === 'all')}>
                Everything <b className="font-medium tabular-nums" data-board-total>{total}</b>
                {scope === 'bots' && outside > 0 && <span data-work-outside className="grid h-[18px] min-w-[18px] place-items-center rounded-full bg-amber-400 px-1 font-semibold tabular-nums text-stone-900">{outside}</span>}
            </button>
        </div>
    )
}

interface BoardToolbarProps extends ScopeSwitchProps {
    find: React.RefObject<HTMLInputElement | null>
    query: string
    onQuery: (value: string) => void
    counts: Record<SessionScreenState, number>
    filter: BoardFilter
    onFilter: React.Dispatch<React.SetStateAction<BoardFilter>>
    view: WorkView
    onView: (view: WorkView) => void
    group: BoardGroup
    onGroup: (group: BoardGroup) => void
    display: BoardDisplay
    onToggleDisplay: (key: keyof BoardDisplay) => void
    onResetDisplay: () => void
    /** how many sessions each agent has (`none` = a shell): all five are listed, the empty ones greyed out */
    agentCounts: Record<BoardAgentChoice, number>
}

const ROLE = 'role:'
const AGENT = 'agent:'

/** The page's top row: Bots | Everything · how many are in each state (they filter) · Group ▾ · Filter ▾ · what rows show. */
export function BoardToolbar({ find, query, onQuery, scope, onScope, bots, total, outside, counts, filter, onFilter, view, onView, group, onGroup, display, onToggleDisplay, onResetDisplay, agentCounts }: BoardToolbarProps): React.ReactElement {
    const picked = filter.agents.length + filter.roles.length
    const toggleFilter = (key: string): void => onFilter(current => key.startsWith(ROLE)
        ? { ...current, roles: toggleIn(current.roles, key.slice(ROLE.length)) }
        : { ...current, agents: toggleIn(current.agents, key.slice(AGENT.length)) })
    return (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3.5 py-2.5 border-b border-white/10 shrink-0 min-w-0" data-board-bar>
            {bots > 0
                ? <ScopeSwitch scope={scope} onScope={onScope} bots={bots} total={total} outside={outside} />
                : <span className="shrink-0 text-ds-control text-ds-ink-2"><span data-board-total>{total}</span> {total === 1 ? 'session' : 'sessions'}</span>}
            <div className="min-w-44 flex-1">
                <FindField ref={find} label="Find bots or sessions" value={query} onChange={onQuery} shortcut />
            </div>
            <div className="ml-1.5 flex min-w-0 flex-wrap items-center gap-0.5" data-board-pills>
                {PILLS.map(({ state, label, only }) => {
                    const on = filter.states.includes(state)
                    if (state === 'error' && counts.error === 0 && !on) return null
                    return (
                        <button
                            key={state}
                            type="button"
                            data-board-pill={state}
                            aria-pressed={on}
                            title={on ? 'Show every session again' : `Only the sessions ${only}`}
                            onClick={() => onFilter(current => ({ ...current, states: toggleIn(current.states, state) }))}
                            className={clsx('ds-focus inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-ds-control', on ? 'bg-white/10 text-ds-ink' : 'text-ds-ink-2 hover:bg-white/5')}
                        >
                            <BoardStatusIcon state={state} size={12} /> {label} <b className="font-medium tabular-nums text-ds-ink">{counts[state]}</b>
                        </button>
                    )
                })}
            </div>
            <div className="ml-auto flex items-center gap-1.5 shrink-0" data-board-controls>
                {view === 'list' && scope === 'all' && (
                    <BoardMenuButton
                        id="group"
                        ariaLabel={`Group: ${group === 'lead' ? 'Lead' : 'Status'}`}
                        label={<>Group <b className="text-gray-100 font-medium">{group === 'lead' ? 'Lead' : 'Status'}</b> <ChevronDown size={11} /></>}
                        kind="radio"
                        width={190}
                        sections={[{ items: [
                            { key: 'lead', label: 'Lead', checked: group === 'lead', hint: 'who opened it' },
                            { key: 'status', label: 'Status', checked: group === 'status', hint: 'what it needs' }
                        ] }]}
                        onToggle={key => onGroup(key === 'status' ? 'status' : 'lead')}
                    />
                )}
                <WorkViewSwitch view={view} onView={onView} />
                <BoardMenuButton
                    id="filter"
                    ariaLabel="Filter by agent and role"
                    label={<>Filter{picked > 0 ? ` · ${picked}` : ''} <ChevronDown size={11} /></>}
                    kind="check"
                    active={picked > 0}
                    width={210}
                    sections={[
                        { title: 'Agent', items: BOARD_AGENT_CHOICES.map(agent => {
                            const checked = filter.agents.includes(agent)
                            // a ticked one stays clickable when its last session ends, or it could not be unticked
                            return { key: `${AGENT}${agent}`, label: AGENT_LABELS[agent], hint: String(agentCounts[agent]), checked, disabled: agentCounts[agent] === 0 && !checked }
                        }) },
                        { title: 'Role', items: [...SESSION_WORK_ROLES, 'none' as const].map(role => ({
                            key: `${ROLE}${role}`,
                            label: role === 'none' ? 'No role' : SESSION_WORK_ROLE_LABELS[role],
                            checked: filter.roles.includes(role)
                        })) }
                    ]}
                    onToggle={toggleFilter}
                />
                <BoardMenuButton
                    id="display"
                    ariaLabel="Display — what the rows show"
                    title="Display — what the rows show"
                    label={<Eye size={14} />}
                    iconOnly
                    alignRight
                    kind="check"
                    width={250}
                    sections={[{ title: 'Show on rows', items: BOARD_DISPLAY_KEYS.map(key => ({ key, ...DISPLAY_LABELS[key], checked: display[key] })) }]}
                    onToggle={key => onToggleDisplay(key as keyof BoardDisplay)}
                    footer={() => (
                        <div className="border-t border-white/10 mt-1 px-2 pt-[7px] pb-[3px] text-ds-meta text-gray-500">
                            Saved for this page ·{' '}
                            <button type="button" data-board-display-reset onClick={onResetDisplay} className="hover:text-gray-300 underline-offset-2 hover:underline">Reset</button>
                        </div>
                    )}
                />
            </div>
        </div>
    )
}
