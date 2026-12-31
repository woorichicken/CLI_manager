import React from 'react'
import type { SessionScreenState } from '../../../../shared/types'
import type { AgentCli } from '../../../../shared/gettingStarted'
import { AgentLogo } from '../Sidebar/AgentLogo'
import { useTemplateLogo } from '../../hooks/useTemplateLogos'
import type { BotFaceInfo } from '../../hooks/useBotFaces'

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
    /** the question when waiting, the error's words when error, else the agent's last words or the last line on screen */
    line: string
    lineKind: 'question' | 'error' | 'line'
    ago: string
    agent: AgentCli | null
    templateId?: string
    leadName: string | null
    tags: string[]
    workspaceName: string
    /** a remote session's host and folder there: the sidebar's host mark on the name's line (fb-1205 2081d033) */
    remoteHost?: string
    remoteCwd?: string
    under?: SessionScreenState
    /** the session's shell has exited (its peek): said on the card, whatever its last state */
    exited?: boolean
    bot?: BotFaceInfo
    /** its conversation can be read, so its last words can stand for the last line on screen */
    chat: boolean
    talk?: boolean
    checkedThrough?: number
    seenFollowUp?: boolean
    conversationId?: string
    /** when it last printed (ms); absent while it works, where it moves on every read */
    quietSince?: number
    /** when its last turn nobody was watching ended (ms) */
    turnEndedAt?: number
}
