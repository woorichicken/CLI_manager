import React from 'react'
import { Flag } from 'lucide-react'
import type { SessionScreenState } from '../../../../shared/types'
import type { AgentCli } from '../../../../shared/gettingStarted'
import { AgentLogo } from '../Sidebar/AgentLogo'
import { useTemplateLogo } from '../../hooks/useTemplateLogos'
import type { BoardDisplay } from '../../utils/board'
import { hasPrimaryModifier } from '../../utils/platform'
import { pressAction } from '../../utils/sessionPeek'
import type { BotFaceInfo } from '../../hooks/useBotFaces'
import { BotFace, botFaceTitle } from '../BotFace'
import { RemoteHostMark } from '../RemoteHostMark'

/** One colour per state — the sidebar's dot colours (blue · amber · red · green · grey). */
export const BOARD_STATE_COLOURS: Record<SessionScreenState, string> = {
    waiting: '#fbbf24',
    error: '#ef4444',
    done: '#34d399',
    working: '#3b82f6',
    idle: '#4a4a54'
}

export const BOARD_STATE_LABELS: Record<SessionScreenState, string> = {
    waiting: 'Waiting for you',
    error: 'Last turn failed',
    done: 'Finished — not viewed yet',
    working: 'Working',
    idle: 'Idle'
}

/** A session whose shell has exited: its card and its panel's header say so (fb-1217 db194774). */
export const EXITED_LABEL = 'Exited'

/** Five shapes, so the state reads without colour too (mock `stIcon`): half-filled ring · ! · × · ✓ · dashed ring. */
export interface StatusIconColours {
    states: Record<SessionScreenState, string>
    /** the !, × and ✓ inside the filled ones */
    mark: string
}

const DARK_GROUND: StatusIconColours = { states: { ...BOARD_STATE_COLOURS, idle: '#5c5c66' }, mark: '#111' }

export function BoardStatusIcon({ state, size = 13, colours = DARK_GROUND }: { state: SessionScreenState; size?: number; colours?: StatusIconColours }): React.ReactElement {
    const c = colours.states[state]
    const common = { width: size, height: size, viewBox: '0 0 14 14', className: 'shrink-0', 'data-board-status-icon': state, 'aria-label': BOARD_STATE_LABELS[state], role: 'img' as const }
    if (state === 'working') {
        return <svg {...common}><circle cx="7" cy="7" r="5.5" fill="none" stroke={c} strokeWidth="1.6" /><path d="M7 3.2A3.8 3.8 0 0 1 7 10.8z" fill={c} /></svg>
    }
    if (state === 'waiting') {
        return <svg {...common}><circle cx="7" cy="7" r="6" fill={c} /><path d="M7 3.6v4.2M7 9.8v.6" stroke={colours.mark} strokeWidth="1.7" strokeLinecap="round" /></svg>
    }
    if (state === 'error') {
        return <svg {...common}><circle cx="7" cy="7" r="6" fill={c} /><path d="m4.8 4.8 4.4 4.4M9.2 4.8 4.8 9.2" stroke={colours.mark} strokeWidth="1.6" strokeLinecap="round" /></svg>
    }
    if (state === 'done') {
        return <svg {...common}><circle cx="7" cy="7" r="6" fill={c} /><path d="m4.3 7.2 1.9 1.9 3.6-3.8" stroke={colours.mark} strokeWidth="1.6" fill="none" strokeLinecap="round" /></svg>
    }
    return <svg {...common}><circle cx="7" cy="7" r="5.5" fill="none" stroke={c} strokeWidth="1.5" strokeDasharray="2.2 2" /></svg>
}

/** The agent's mark on a card: the template's logo when it has one, else the agent's, else nothing (a shell). */
export function BoardAgentMark({ agent, templateId }: { agent: AgentCli | null; templateId?: string }): React.ReactElement | null {
    const templateLogo = useTemplateLogo(templateId)
    if (!templateLogo && !agent) return null
    return (
        <span className="w-[18px] h-[18px] rounded-full bg-[#1f1f27] border border-white/10 inline-flex items-center justify-center shrink-0 text-gray-200" data-board-agent={agent ?? 'template'}>
            {templateLogo ? <img src={templateLogo} width={11} height={11} alt="" draggable={false} /> : agent ? <AgentLogo agent={agent} size={11} /> : null}
        </span>
    )
}

/** What a card says; the page assembles it from the session, the status store and the last peek. */
export interface BoardCardModel {
    id: string
    name: string
    state: SessionScreenState
    /** the question when waiting, the error's words when error, else the last line */
    line: string
    lineKind: 'question' | 'error' | 'line'
    ago: string
    agent: AgentCli | null
    templateId?: string
    sub: { finished: number; total: number } | null
    leadName: string | null
    tags: string[]
    workspaceName: string
    /** a remote session's host and folder there: the sidebar's host mark on the name's line (fb-1205 2081d033) */
    remoteHost?: string
    remoteCwd?: string
    /** the session's shell has exited (its peek): said on the card, whatever its last state */
    exited?: boolean
    bot?: BotFaceInfo
}

const CARD_TONES: Record<SessionScreenState, string> = {
    waiting: 'border-amber-400/55 bg-amber-400/[0.06]',
    error: 'border-red-500/55 bg-red-500/[0.06]',
    done: 'border-emerald-400/40 bg-[#141419]',
    working: 'border-white/10 bg-[#141419]',
    idle: 'border-white/10 bg-[#141419] opacity-[0.62]'
}

const LINE_TONES: Record<BoardCardModel['lineKind'], string> = {
    question: 'text-amber-300 text-[11.5px]',
    error: 'text-red-300 font-mono text-[11px]',
    line: 'text-gray-400 font-mono text-[11px]'
}

interface BoardCardProps {
    card: BoardCardModel
    display: BoardDisplay
    /** 1+ for a session under another card — drawn indented */
    depth?: number
    shortId: string
    /** a press: `byKeyboard` for Enter or Space (event.detail 0) */
    onShow: (id: string, byKeyboard: boolean) => void
}

/**
 * A session on the Board: status icon · name, its question (amber) or last line, then #id · lead · ↳ finished/all ·
 * tags · workspace · time · agent mark — each part as the eye menu says. A click opens the session in a panel beside
 * the Board (fb-1203 cd60f1da); Enter goes to the session (the Board goes to the back).
 */
export const BoardCard = React.memo(function BoardCard({ card, display, depth = 0, shortId, onShow }: BoardCardProps): React.ReactElement {
    const showLine = card.lineKind !== 'line' || display.lastLine
    return (
        <button
            type="button"
            data-board-card={card.id}
            data-state={card.state}
            data-exited={card.exited ? 'true' : undefined}
            data-depth={depth}
            onClick={event => onShow(card.id, pressAction(event.detail, hasPrimaryModifier(event)) === 'go')}
            title={`${card.name} — ${card.exited ? EXITED_LABEL : BOARD_STATE_LABELS[card.state]}\nClick to open it beside the Board · ⌘ Click or Enter to go to the session · Right-click for its menu`}
            style={depth > 0 ? { marginLeft: Math.min(depth, 2) * 12 } : undefined}
            className={`block w-auto min-w-0 text-left rounded-[7px] border px-2 py-1.5 transition-colors hover:border-white/25 focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-400 ${CARD_TONES[card.state]}`}
        >
            <div className="flex items-center gap-1.5 text-xs text-gray-100 min-w-0">
                {display.statusIcon && <BoardStatusIcon state={card.state} />}
                {card.bot && <BotFace bot={card.bot} size={14} fallback={null} />}
                <span className="truncate min-w-0" data-board-card-name title={card.bot && botFaceTitle(card.bot)}>{card.name}</span>
                {card.exited && <span className="shrink-0 rounded px-1 text-[10px] text-red-300 bg-red-500/15" data-board-card-exited>{EXITED_LABEL}</span>}
                {card.remoteHost && <RemoteHostMark host={card.remoteHost} sessionId={card.id} cwd={card.remoteCwd} compact />}
            </div>
            {showLine && card.line && (
                <div className={`mt-[3px] truncate ${LINE_TONES[card.lineKind]}`} data-board-card-line={card.lineKind}>{card.line}</div>
            )}
            <div className="flex items-center gap-1.5 mt-[5px] text-[10.5px] text-gray-500 min-w-0">
                {display.sessionId && <span className="font-mono shrink-0" data-board-card-id>#{shortId}</span>}
                {display.leadName && card.leadName && (
                    <span className="flex items-center gap-1 min-w-0 truncate" data-board-card-lead>
                        <Flag size={10} className="shrink-0 text-rose-400" />
                        <span className="truncate">{card.leadName}</span>
                    </span>
                )}
                {display.subDone && card.sub && <span className="shrink-0" data-board-card-sub>↳ {card.sub.finished}/{card.sub.total}</span>}
                {display.tags && card.tags.length > 0 && <span className="truncate min-w-0" data-board-card-tags>{card.tags.map(tag => `#${tag}`).join(' ')}</span>}
                {display.workspace && <span className="truncate min-w-0" data-board-card-workspace>{card.workspaceName}</span>}
                <span className="ml-auto shrink-0" data-board-card-time>{display.time ? card.ago : ''}</span>
                {display.agentLogo && <BoardAgentMark agent={card.agent} templateId={card.templateId} />}
            </div>
        </button>
    )
})
