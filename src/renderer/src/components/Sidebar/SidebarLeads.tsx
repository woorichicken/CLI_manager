import type { MouseEvent } from 'react'
import { ListTree } from 'lucide-react'
import { useScreenStatusCounts } from '../../hooks/useSessionScreenStatus'
import type { BotsView, LeadEntry } from '../../utils/sidebarLeads'
import { RemoteHostMark } from '../RemoteHostMark'
import { ListRow, ScopeButton, ScopeSwitch, WaitingCount } from '../ui'
import { BotState } from './SidebarBotRow'
import { SessionRoleIcon } from './SessionRoleIcon'

const VIEWS = [{ key: 'bots', name: 'Bots' }, { key: 'leads', name: 'Leads' }] as const
const LABEL = 'col-start-1 row-start-1 flex flex-wrap items-center justify-center gap-x-1.5'

export function BotsScope({ view, select, leads, questions }: {
    view: BotsView
    select: (view: BotsView, event: MouseEvent) => void
    leads: LeadEntry[]
    questions: number
}) {
    const counts = useScreenStatusCounts(leads.map(({ session }) => session.id))
    const badges = { bots: questions, leads: counts.waiting }
    return (
        <div className="[&>div]:flex-wrap [&_button]:grid [&_button]:h-auto [&_button]:min-h-[26px] [&_button]:flex-auto [@container(max-width:94px)]:[&_button]:px-0.5">
            <ScopeSwitch label="Show bots or leads">
                {VIEWS.map(({ key, name }) => (
                    <ScopeButton key={key} title={name} selected={view === key} data-bots-view={key} onClick={event => select(key, event)}>
                        <span className={LABEL}>
                            <span className="whitespace-nowrap">{name}</span>
                            {badges[key] > 0 && <WaitingCount aria-label={`${badges[key]} waiting`}>{badges[key]}</WaitingCount>}
                        </span>
                        {/* both labels, unseen, in both buttons: the longer one is the width of each */}
                        {VIEWS.map(label => (
                            <span key={label.key} aria-hidden data-label={label.name} className={`${LABEL} invisible h-0 overflow-hidden before:content-[attr(data-label)]`}>
                                {badges[label.key] > 0 && <WaitingCount><span data-count={badges[label.key]} className="before:content-[attr(data-count)]" /></WaitingCount>}
                            </span>
                        ))}
                    </ScopeButton>
                ))}
            </ScopeSwitch>
        </div>
    )
}

export function SidebarLeads({ leads, onScreen, onOpen, onMenu, fontSize }: {
    leads: LeadEntry[]
    onScreen: readonly string[]
    onOpen: (entry: LeadEntry) => void
    onMenu: (event: MouseEvent, workspaceId: string, sessionId: string) => void
    fontSize: number
}) {
    if (!leads.length) return (
        <div className="px-2 text-ds-control text-ds-ink-2" data-sidebar-leads-empty>
            <div>No leads yet</div>
            Session menu › Role › Lead
        </div>
    )
    return (
        <div className="space-y-0.5">
            {leads.map(entry => {
                const { session, workspace, below } = entry
                const active = onScreen.includes(session.id)
                return (
                    <ListRow key={session.id} data-sidebar-lead={session.id} data-active={active || undefined}
                        selected={active} aria-pressed={undefined} aria-current={active || undefined}
                        title={session.name} className="rounded px-2" leading={<SessionRoleIcon role="lead" />}
                        onClick={() => onOpen(entry)}
                        onContextMenu={event => onMenu(event, workspace.id, session.id)}>
                        <span className="min-w-0 flex-1 truncate font-medium" style={{ fontSize }}>{session.name}</span>
                        {session.remote && <RemoteHostMark sessionId={session.id} host={session.remote.host} compact yields />}
                        <BotState sessionId={session.id} opening={false} />
                        {below > 0 && (
                            <span className="inline-flex shrink-0 items-center gap-[3px] h-4 px-[5px] rounded-full text-ds-meta tabular-nums bg-white/10 text-ds-ink-2" aria-label={`${below} below`}>
                                <ListTree size={11} aria-hidden />{below}
                            </span>
                        )}
                    </ListRow>
                )
            })}
        </div>
    )
}
