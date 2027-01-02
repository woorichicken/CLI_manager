import React, { useState, useRef, useCallback } from 'react'
import { Input } from '../ui'
import { RemoteHostMark } from '../RemoteHostMark'
import { describeSessionLabels } from '../../../../shared/sessionLabels'
import { SessionRoleIcon } from './SessionRoleIcon'
import { createPortal } from 'react-dom'
import { Terminal, Trash2, GripVertical, Bot, BotMessageSquare, Pin, ChevronDown, ChevronRight } from 'lucide-react'
import clsx from 'clsx'
import { Reorder, useDragControls, AnimatePresence, motion } from 'framer-motion'
import { aiControlTitle, TerminalSession, Workspace, SessionStatus } from '../../../../shared/types'
import { useSessionScreenStatus } from '../../hooks/useSessionScreenStatus'
import { TreeBranchCount } from './TreeBranchCount'
import { useTemplateLogo } from '../../hooks/useTemplateLogos'
import { getSessionViewMode } from '../../hooks/useSessionViewMode'
import { sendChatCommand } from '../ChatView/chatContext'
import { InboxDot } from '../Inbox/InboxDot'
import { SESSION_DRAG_TYPE, isSessionDrag, useDropHighlight, useSessionDrop } from './sessionDrop'
import type { TreeGuide } from '../../utils/relatedSessions'
import { splitGraphemes, splitMiddleName } from '../../utils/middleTruncate'
import type { SessionSelection } from './SessionSelectionBar'
import { returnFocusToSession } from '../../utils/sessionInputFocus'
import { runsOnAfterEnd, SHOW_CLOSED_HERE } from '../../utils/endSessionPrompt'
import { botSessionTitle } from '../../../../shared/bots'
import { useBotFaceOf } from '../../hooks/useBotFaces'
import { BotFace } from '../BotFace'
import { useUnreachableHostOf } from '../../hooks/useHostCatalog'

// Session status colors (claude-squad 방식)
const SESSION_STATUS_COLORS: Record<SessionStatus, string> = {
    idle: 'bg-gray-500',
    running: 'bg-blue-500 animate-pulse',
    ready: 'bg-amber-500',
    error: 'bg-red-500'
}

const SESSION_STATUS_TITLES: Record<SessionStatus, string> = {
    idle: 'Idle',
    running: 'Running (output being generated)',
    ready: 'Ready (waiting for input)',
    error: 'Error occurred'
}

// "Blocked on a human" is a different situation from "finished and quiet", and
// it is the one worth interrupting the user for. Official hooks can tell the
// two apart (PermissionRequest / Notification); the screen heuristic cannot.
const AWAITING_INPUT_COLOR = 'bg-amber-400 animate-pulse ring-2 ring-amber-400/30'

// Dots read from the screen in main (Settings > Sidebar "Show Session Status").
// No pulse on "working": dozens of rows animating at once is noise, and the
// dot itself already says the agent is mid-turn.
export const SCREEN_STATUS_COLORS = {
    working: 'bg-blue-500',
    waiting: 'bg-amber-400 ring-2 ring-amber-400/30',
    // the last turn ended on an API error — a dropped connection (fb-1123 3239a243)
    error: 'bg-red-500 ring-2 ring-red-500/30',
    // the turn ended while you were not looking (main UnseenDone) — the agent-visualisation mock's green (#34d399)
    done: 'bg-emerald-400 ring-2 ring-emerald-400/30'
} as const

/** A status dot's tooltip (the sidebar row and the session tab show the same words). */
export function screenStatusTitle(status: { state: string; question?: string; error?: string; retry?: string }): string {
    if (status.state === 'working' && status.retry) return status.retry
    if (status.state === 'waiting') return `Waiting for you${status.question ? ` — ${status.question}` : ''}`
    if (status.state === 'error') return `Turn ended on an error — ${(status.error ?? 'API Error').replace(/^API Error:\s*/, '')}`
    if (status.state === 'done') return 'Finished — not viewed yet'
    return 'Working'
}

// Sessions an AI drives through the Control API are green instead of blue, so
// the user can tell at a glance which terminals something else may type into.
// A session that opened others is no longer drawn apart (decision 0020: reaching or
// opening is not managing) — a lead shows by its role icon (decision 0015).
type SessionRole = 'ai' | 'user'

const ROW_CLASSES: Record<SessionRole, { active: string; idle: string }> = {
    user: {
        active: 'bg-blue-500/20 text-blue-200',
        idle: 'text-gray-400 hover:bg-white/5 hover:text-gray-300'
    },
    ai: {
        active: 'bg-emerald-500/20 text-emerald-200',
        idle: 'text-emerald-300/80 hover:bg-emerald-500/10 hover:text-emerald-200'
    }
}

// Hover timing constants
const HOVER_DELAY_MS = 300     // Delay before showing preview
const HOVER_LINGER_MS = 400    // Keep preview visible after mouse leaves

interface SessionItemProps {
    session: TerminalSession
    /**
     * All sessions view only: the row icon turns into a check box on hover (on every
     * row once something is picked). Ticking it picks the row without opening it.
     */
    selection?: SessionSelection
    workspace: Workspace
    isActive: boolean
    sessionStatus?: SessionStatus
    /** Agent is blocked on a human (permission prompt / idle nudge). */
    awaitingInput?: boolean
    isClaudeCodeSession?: boolean
    showStatusInSidebar?: boolean
    fontSize?: number  // Sidebar font size
    terminalPreview?: {
        enabled: boolean
        lineCount: number
    }
    onSelect: (workspace: Workspace, session: TerminalSession) => void
    onRemove: (workspaceId: string, sessionId: string, skipConfirm?: boolean) => void
    onRename: (workspaceId: string, sessionId: string, newName: string) => void
    isRenaming?: boolean
    onContextMenu: (e: React.MouseEvent, workspaceId: string, sessionId: string) => void
    onRenameCancel: () => void
    // Split view props
    isInSplit?: boolean
    onDragStartSession?: (sessionId: string) => void
    onDragEndSession?: () => void
    /** Dimmed text after the name — the "All sessions" list shows which workspace a row belongs to. */
    workspaceLabel?: string
    /** Reordering means nothing in a flat list that mixes workspaces. */
    hideDragHandle?: boolean
    /** Cut a long `workspaceLabel` at the front, so a path keeps its last folder in view. */
    workspaceLabelFromEnd?: boolean
    /** Levels below the tree root in the All sessions tree; drawn as indent. */
    treeDepth?: number
    /**
     * A Tree row's fold button (report dca55fd6), drawn ahead of the icon. `null` for a tree row
     * with nothing under it — a blank of the button's width, so the icons stay in line; left out
     * everywhere else.
     */
    treeBranch?: TreeBranch | null
    /** A Tree row's guide lines — ├ │ └ joining it to the rows above and below (report a35f1aa1). */
    treeGuide?: TreeGuide
}

export interface TreeBranch {
    collapsed: boolean
    /** Every session under this row, at any depth. */
    hiddenCount: number
    /** Their ids, while folded (the folded row's status summary — agent visualisation ②). */
    hiddenIds?: readonly string[]
    /** The active session is in the folded part: this row stands in for it. */
    holdsActive: boolean
    onToggle: () => void
}

// Indent per tree level in the All sessions tree (px). Small: a deep row still needs room for its name.
export const TREE_INDENT_PX = 10
// A row's own left padding (px-1.5) and the fold button's width (w-3) — where a tree row's guide lines go.
export const TREE_ROW_PAD_PX = 6
const TREE_SLOT_PX = 12
// The space between Tree rows (`space-y-0.5` in SidebarSessionTree): a line that runs on crosses it.
const TREE_ROW_GAP_PX = 2
// The fold button's chevron is 12px tall; a line down to the children starts just under it.
const TREE_CHEVRON_HALF_PX = 6
// A path label gets onto the name's line only with room for about its last folder (in `ch`, capped).
const PATH_LABEL_MIN_CH = 16
// A tree row's name is cut in the middle: this many last characters always stay.
const NAME_TAIL_CHARS = 12
// …and the front keeps at least this many (in `ch`): a folded row's `+4 · 1 waiting` once left one letter of it,
// «T… ded lead». Past that the tail gives way at its front instead.
const NAME_HEAD_MIN_CHARS = 5
// A front this short is never cut: a `ch` floor wider than its letters would open a gap before the tail («T251   home»).
const NAME_HEAD_KEEP_WHOLE_CHARS = 8

/**
 * A tree row's name and path. The path is cut at the front and yields to the name: it takes only the
 * room the name leaves, down to about its last folder, and below that it wraps onto a clipped second
 * line — hidden — so the name gets the whole width. A name that still does not fit is cut in the
 * middle, keeping its end: sessions named alike differ there, not in the path.
 */
function NameWithPath({ name, path, fontSize }: { name: string; path: string; fontSize: number }) {
    const lastFolder = path.split(/[\\/]/).filter(Boolean).pop() ?? path
    const lastFolderLen = splitGraphemes(lastFolder).length
    const lineHeight = Math.round(fontSize * 1.5)
    const { head, tail, headCount } = splitMiddleName(name, NAME_TAIL_CHARS)
    return (
        <span
            data-testid="session-name-with-path"
            className="flex flex-wrap items-baseline gap-x-1.5 flex-1 min-w-0 overflow-hidden"
            style={{ height: lineHeight, lineHeight: `${lineHeight}px` }}
            title={`${name}\n${path}`}
        >
            {/* Cut in the middle: the end is where batch names differ ("…CLI-Manager api" / "…CLI-Manager ui"). */}
            <span data-testid="session-name" className="flex min-w-0 max-w-full" style={{ fontSize: `${fontSize}px` }}>
                {/* the front gives way first (shrink 1000), down to a few letters; then the tail, cut at its front (rtl) */}
                <span
                    className="truncate min-w-0"
                    style={
                        headCount <= NAME_HEAD_KEEP_WHOLE_CHARS
                            ? { whiteSpace: 'pre', flexShrink: 0 }
                            : { whiteSpace: 'pre', flexShrink: 1000, minWidth: `${NAME_HEAD_MIN_CHARS}ch` }
                    }
                >
                    {head}
                </span>
                <span data-session-name-tail className="min-w-0 overflow-hidden [direction:rtl]" style={{ whiteSpace: 'pre', flexShrink: 1 }}>
                    <bdi dir="ltr">{tail}</bdi>
                </span>
            </span>
            <span
                data-testid="session-workspace-label"
                // rtl box cuts at the front; the bdi keeps the text itself left-to-right.
                className="min-w-0 truncate text-[10px] text-gray-500 text-left [direction:rtl]"
                style={{ flex: `1 1000 ${Math.min(lastFolderLen + 2, PATH_LABEL_MIN_CH)}ch` }}
            >
                <bdi dir="ltr">{path}</bdi>
            </span>
        </span>
    )
}

/** Where a level's line runs, from the row's left edge. */
export const treeLineX = (level: number): number => TREE_ROW_PAD_PX + (level - 1) * TREE_INDENT_PX + TREE_SLOT_PX / 2

/**
 * The ├ │ └ of a Tree row, drawn over its left padding. A level's line sits under the fold button
 * of the row it hangs from, so a parent, its children and their siblings read as one connected
 * list. A line that runs on reaches through the gap into the next row, where that row's own
 * piece of it starts at its top.
 */
export function TreeGuideLines({ depth, guide, leaf }: { depth: number; guide: TreeGuide; leaf: boolean }) {
    const lineX = treeLineX
    const slotStart = TREE_ROW_PAD_PX + depth * TREE_INDENT_PX
    // A leaf's arm crosses its empty slot toward the icon; a parent's stops at its fold button.
    const armEnd = leaf ? slotStart + TREE_SLOT_PX - 2 : slotStart + 2
    const vertical = 'pointer-events-none absolute w-px bg-gray-600'
    return (
        <>
            {guide.through.map(level => (
                <span key={level} aria-hidden data-tree-line="v" className={vertical} style={{ left: lineX(level), top: 0, bottom: -TREE_ROW_GAP_PX }} />
            ))}
            {depth > 0 && (
                <>
                    {/* ├ runs on to the next sibling, └ stops at the arm. */}
                    <span
                        aria-hidden
                        data-tree-line="v"
                        className={vertical}
                        style={{ left: lineX(depth), top: 0, bottom: guide.continues ? -TREE_ROW_GAP_PX : 'calc(50% - 0.5px)' }}
                    />
                    <span
                        aria-hidden
                        data-tree-line="arm"
                        className="pointer-events-none absolute h-px bg-gray-600"
                        style={{ left: lineX(depth), top: 'calc(50% - 0.5px)', width: armEnd - lineX(depth) }}
                    />
                </>
            )}
            {guide.opensDown && (
                <span
                    aria-hidden
                    data-tree-line="down"
                    className={vertical}
                    style={{ left: lineX(depth + 1), top: `calc(50% + ${TREE_CHEVRON_HALF_PX}px)`, bottom: -TREE_ROW_GAP_PX }}
                />
            )}
        </>
    )
}

/** Hands keyboard focus to the selected session's Chat composer or xterm input. */
function focusSessionInput(sessionId: string): void {
    if (getSessionViewMode(sessionId) === 'chat' && sendChatCommand(sessionId, 'focus')) return
    document.querySelector<HTMLTextAreaElement>(
        `[data-session-id="${CSS.escape(sessionId)}"] .xterm-helper-textarea`
    )?.focus()
}

/**
 * 터미널 세션 항목 컴포넌트
 * 세션 선택, 알림 표시, 삭제 기능 제공
 * 드래그 앤 드롭으로 같은 워크스페이스 내에서 순서 변경 가능
 */
export function SessionItem({
    session,
    selection,
    workspace,
    isActive,
    sessionStatus,
    awaitingInput,
    isClaudeCodeSession,
    showStatusInSidebar = true,
    fontSize = 14,
    terminalPreview,
    onSelect,
    onRemove,
    onRename,
    isRenaming,
    onContextMenu,
    onRenameCancel,
    isInSplit,
    onDragStartSession,
    onDragEndSession,
    workspaceLabel,
    hideDragHandle = false,
    workspaceLabelFromEnd = false,
    treeDepth = 0,
    treeBranch,
    treeGuide
}: SessionItemProps) {
    const botFace = useBotFaceOf(session)
    const title = botSessionTitle(session.name, botFace)
    const hostReach = useUnreachableHostOf(session.remote?.host, session.id)
    const nameAtEditStart = useRef<string | null>(null)
    const [previewLines, setPreviewLines] = useState<string[] | null>(null)
    const [showPreview, setShowPreview] = useState(false)
    const inputRef = useRef<HTMLInputElement>(null)
    const hoverTimeoutRef = useRef<NodeJS.Timeout | null>(null)
    const lingerTimeoutRef = useRef<NodeJS.Timeout | null>(null)
    const itemRef = useRef<HTMLDivElement>(null)
    const dragControls = useDragControls()
    const screenStatus = useSessionScreenStatus(session.id)
    const aiTitle = aiControlTitle(session)
    const role: SessionRole = aiTitle ? 'ai' : 'user'
    const templateLogo = useTemplateLogo(session.templateId)
    const labelsTitle = describeSessionLabels(session)
    const tagsText = session.tags?.length ? `#${session.tags[0]}${session.tags.length > 1 ? ` +${session.tags.length - 1}` : ''}` : ''
    const plainIcon = session.role ? (
        // The session's role (decision 0015) takes the slot ahead of the template logo and the robot:
        // it says what the session is for. The row's colour still says AI.
        <span
            className="shrink-0 flex"
            data-work-role-icon={session.role}
            title={[labelsTitle, aiTitle].filter(Boolean).join(' — ')}
        >
            <SessionRoleIcon role={session.role} />
        </span>
    ) : templateLogo ? (
        <span
            className="shrink-0 flex"
            title={aiTitle}
        >
            <img
                src={templateLogo}
                alt=""
                draggable={false}
                data-template-logo
                className="w-[14px] h-[14px] object-contain"
            />
        </span>
    ) : aiTitle ? (
        <span
            className="shrink-0 flex"
            title={aiTitle}
        >
            <Bot size={14} className="text-emerald-400" />
        </span>
    ) : (
        <Terminal size={14} className="shrink-0" />
    )
    // a bot's picture says who it is: it takes the slot, the role stays in its tooltip
    const roleIcon = botFace ? <span className="shrink-0 flex" title={labelsTitle || undefined}><BotFace bot={botFace} size={14} fallback={plainIcon} /></span> : plainIcon
    const rowClasses = ROW_CLASSES[role]
    // Another session dropped on this row joins its Related sessions (report 269168e4).
    const drop = useSessionDrop()
    const takesDrop = !!drop?.draggingId && drop.draggingId !== session.id
    const relateTarget = useDropHighlight(takesDrop)
    // dragenter and dragover both accept: the browser fires dragover on a timer, and a drop
    // goes only to the element that accepted the last one of them.
    const acceptRelate = (e: React.DragEvent): void => {
        if (!takesDrop || !isSessionDrag(e)) return
        e.preventDefault()
        e.stopPropagation()
        relateTarget.enter()
    }

    React.useEffect(() => {
        if (isRenaming && inputRef.current) {
            nameAtEditStart.current = inputRef.current.value
            inputRef.current.focus()
            inputRef.current.select()
        }
    }, [isRenaming])

    // Cleanup timers on unmount
    React.useEffect(() => {
        return () => {
            if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current)
            if (lingerTimeoutRef.current) clearTimeout(lingerTimeoutRef.current)
        }
    }, [])

    // Handle mouse enter - start hover timer
    const handleMouseEnter = useCallback(() => {
        // Don't show preview for active session or if disabled
        // Default to disabled (false) if terminalPreview is undefined
        if (isActive || !(terminalPreview?.enabled ?? false)) return

        // Clear any existing linger timeout
        if (lingerTimeoutRef.current) {
            clearTimeout(lingerTimeoutRef.current)
            lingerTimeoutRef.current = null
        }

        // If preview is already showing, keep it
        if (showPreview) return

        // Start hover delay timer
        hoverTimeoutRef.current = setTimeout(async () => {
            try {
                const lines = await window.api.getTerminalPreview(
                    session.id,
                    terminalPreview?.lineCount ?? 5
                )
                if (lines && lines.length > 0) {
                    setPreviewLines(lines)
                    setShowPreview(true)
                }
            } catch (e) {
                console.error('Failed to get terminal preview:', e)
            }
        }, HOVER_DELAY_MS)
    }, [isActive, terminalPreview, session.id, showPreview])

    // Handle mouse leave - start linger timer
    const handleMouseLeave = useCallback(() => {
        // Clear hover timer if still waiting
        if (hoverTimeoutRef.current) {
            clearTimeout(hoverTimeoutRef.current)
            hoverTimeoutRef.current = null
        }

        // Start linger timer to keep preview visible briefly
        if (showPreview) {
            lingerTimeoutRef.current = setTimeout(() => {
                setShowPreview(false)
                setPreviewLines(null)
            }, HOVER_LINGER_MS)
        }
    }, [showPreview])

    const handleRenameSubmit = () => {
        const original = nameAtEditStart.current
        if (original === null) return
        nameAtEditStart.current = null
        const name = inputRef.current?.value.trim()
        if (name && name !== original.trim() && name !== session.name) onRename(workspace.id, session.id, name)
        else onRenameCancel()
    }

    // A search draws a session under its project and again among the sessions: the second box takes the keyboard from the first.
    const handleRenameBlur = (e: React.FocusEvent<HTMLInputElement>) => {
        const toItsOtherBox = e.relatedTarget instanceof HTMLElement && e.relatedTarget.dataset.renameSession === session.id
        if (toItsOtherBox && e.currentTarget.value === nameAtEditStart.current) return
        handleRenameSubmit()
    }

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
        if (e.key === 'Enter') {
            handleRenameSubmit()
            // back to the terminal or Chat box the person was typing in — not the first terminal in the page, which is
            // most often a hidden one (2436e3ba: the keyboard fell to the body)
            returnFocusToSession()
        } else if (e.key === 'Escape') {
            nameAtEditStart.current = null
            onRenameCancel()
            returnFocusToSession()
        }
    }

    // Session status indicator for Claude Code sessions
    const getSessionStatusBadge = () => {
        // Don't show for active session (user is already looking at it)
        if (isActive) return null
        // The screen-read dots replace the older badges while that setting is on.
        if (screenStatus.enabled) {
            const status = screenStatus.status
            if (!status || status.state === 'idle') return null
            return (
                <div
                    data-session-status={status.state}
                    className={`w-2 h-2 rounded-full shrink-0 ${SCREEN_STATUS_COLORS[status.state]}`}
                    title={screenStatusTitle(status)}
                />
            )
        }
        // Only show if enabled and it's a Claude Code session
        if (!showStatusInSidebar || !isClaudeCodeSession || !sessionStatus) return null
        // Don't show idle status to reduce visual noise
        if (sessionStatus === 'idle') return null

        return (
            <div
                className={`w-2 h-2 rounded-full shrink-0 ${awaitingInput ? AWAITING_INPUT_COLOR : SESSION_STATUS_COLORS[sessionStatus]}`}
                title={awaitingInput ? 'Waiting for you (approval or input needed)' : SESSION_STATUS_TITLES[sessionStatus]}
            />
        )
    }

    return (
        <div
            className="relative"
            ref={itemRef}
            // while the name is being edited a drag in it selects letters, not the row (0444a98b)
            draggable={!isRenaming}
            onDragStart={(e) => {
                // HTML5 drag of the whole row: onto the terminal area for split view, onto another
                // row to relate the two, onto a session folder in the All sessions view to file it
                e.dataTransfer.setData(SESSION_DRAG_TYPE, session.id)
                e.dataTransfer.setData('application/x-workspace-id', workspace.id)
                e.dataTransfer.effectAllowed = 'move'
                drop?.beginDrag(session.id)
                onDragStartSession?.(session.id)
            }}
            onDragEnd={() => {
                drop?.endDrag()
                onDragEndSession?.()
            }}
            onDragEnter={acceptRelate}
            onDragOver={acceptRelate}
            onDragLeave={relateTarget.leave}
            onDrop={(e) => {
                if (!takesDrop || !isSessionDrag(e)) return
                e.preventDefault()
                e.stopPropagation()
                relateTarget.clear()
                drop?.onRelate(session.id, e.dataTransfer.getData(SESSION_DRAG_TYPE) || drop.draggingId!)
            }}
        >
            {relateTarget.over && (
                <div
                    data-session-relate-target={session.id}
                    className="pointer-events-none absolute inset-0 z-10 rounded ring-1 ring-inset ring-emerald-400/70 bg-emerald-500/10"
                >
                    <span className="absolute right-1 top-1/2 -translate-y-1/2 px-1.5 py-px rounded bg-emerald-600/90 text-[10px] text-white">Relate</span>
                </div>
            )}
            <Reorder.Item
                value={session}
                dragListener={false}
                dragControls={dragControls}
                transition={{ layout: { duration: 0 } }}
                data-session-item={session.id}
                data-session-role={role}
                data-work-role={session.role}
                data-session-tags={session.tags?.join(' ') || undefined}
                data-tree-depth={treeDepth > 0 ? treeDepth : undefined}
                data-tree-holds-active={treeBranch?.holdsActive ? session.id : undefined}
                data-tree-connector={treeGuide && treeDepth > 0 ? (treeGuide.continues ? 'tee' : 'elbow') : undefined}
                data-tree-through={treeGuide?.through.length ? treeGuide.through.join(' ') : undefined}
                data-tree-opens-down={treeGuide?.opensDown ? '' : undefined}
                style={treeDepth > 0 ? { paddingLeft: TREE_ROW_PAD_PX + treeDepth * TREE_INDENT_PX } : undefined}
                className={clsx(
                    "flex items-center gap-1 py-1 px-1.5 rounded transition-colors text-sm group",
                    treeGuide && 'relative',
                    isActive ? rowClasses.active : rowClasses.idle,
                    treeBranch?.holdsActive && 'shadow-[inset_2px_0_0_0_rgba(96,165,250,0.9)] bg-blue-500/5'
                )}
                onContextMenu={(e) => onContextMenu(e, workspace.id, session.id)}
                onMouseEnter={handleMouseEnter}
                onMouseLeave={handleMouseLeave}
                whileDrag={{
                    scale: 1.02,
                    boxShadow: "0 4px 12px rgba(0,0,0,0.3)"
                    // Note: backgroundColor 제거 - 드래그 종료 후에도 색상이 유지되는 버그 방지
                }}
            >
                {treeGuide && <TreeGuideLines depth={treeDepth} guide={treeGuide} leaf={!treeBranch} />}
                {/* One slot ahead of the icon: the fold button where there is something under the row, else a blank
                    that a child's guide arm crosses. */}
                {treeBranch ? (
                    <button
                        type="button"
                        data-tree-toggle={session.id}
                        aria-expanded={!treeBranch.collapsed}
                        onClick={(e) => {
                            e.stopPropagation()
                            treeBranch.onToggle()
                        }}
                        className="shrink-0 w-3 flex justify-center rounded text-gray-500 hover:text-white hover:bg-white/10"
                        title={treeBranch.collapsed ? `Show the ${treeBranch.hiddenCount} below` : 'Fold what is below'}
                    >
                        {treeBranch.collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    </button>
                ) : treeBranch === null && (
                    <span aria-hidden className="shrink-0 w-3" />
                )}
                {/* Split indicator */}
                {isInSplit && (
                    <div className="w-1.5 h-1.5 rounded-full bg-blue-500 shrink-0" title="In split view" />
                )}

                {/* 드래그 핸들 - framer-motion drag only for reorder within workspace */}
                {!hideDragHandle && <div
                    draggable={false}
                    onDragStart={(e) => {
                        // Prevent HTML5 drag on handle - let framer-motion handle it
                        e.preventDefault()
                        e.stopPropagation()
                    }}
                    onPointerDown={(e) => {
                        // framer-motion drag for reorder within workspace
                        // Only start if left-click
                        if (e.button === 0) {
                            e.preventDefault()
                            e.stopPropagation()
                            dragControls.start(e)
                        }
                    }}
                    className="cursor-grab active:cursor-grabbing p-0.5 opacity-0 group-hover:opacity-50 hover:!opacity-100 transition-opacity shrink-0"
                    title="Drag to reorder"
                >
                    <GripVertical size={12} className="text-gray-500" />
                </div>}

                <div
                    role="button"
                    tabIndex={isRenaming ? -1 : 0}
                    onClick={(e) => {
                        if (isRenaming) return
                        const rowEl = e.currentTarget
                        // Mouse clicks (`detail > 0`) on a tabIndex=0 div focus the row; blur it without
                        // calling mousedown preventDefault (which would cancel HTML5 row drag-and-drop)
                        // and hand focus to the session's input so typing never stalls on the sidebar row.
                        if (e.detail > 0 && document.activeElement === rowEl) {
                            rowEl.blur()
                        }
                        onSelect(workspace, session)
                        if (e.detail > 0) {
                            requestAnimationFrame(() => {
                                const active = document.activeElement
                                // Respect dialogs/inputs that claimed focus during onSelect (e.g. leave confirm).
                                if (active && active !== document.body && active !== rowEl) return
                                focusSessionInput(session.id)
                            })
                        }
                    }}
                    onKeyDown={(e) => {
                        if (isRenaming || e.repeat || e.target !== e.currentTarget) return
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            const rowEl = e.currentTarget
                            onSelect(workspace, session)
                            requestAnimationFrame(() => {
                                const active = document.activeElement
                                if (active && active !== document.body && active !== rowEl) return
                                focusSessionInput(session.id)
                            })
                        }
                    }}
                    data-host-unreachable={hostReach?.unreachable ? 'true' : undefined}
                    className={clsx(
                        'flex items-center gap-2 flex-1 min-w-0 cursor-pointer rounded focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-400',
                        hostReach?.unreachable && 'opacity-60'
                    )}
                >
                    {selection ? (
                        // Same 14px slot as the icon, so names do not shift when the box appears.
                        <span className="relative shrink-0 flex w-[14px] h-[14px]">
                            <span className={clsx('flex', selection.active ? 'invisible' : 'group-hover:invisible')}>
                                {roleIcon}
                            </span>
                            <input
                                type="checkbox"
                                data-session-select={session.id}
                                checked={selection.isSelected(session.id)}
                                onClick={(e) => e.stopPropagation()}
                                onChange={() => selection.toggle(session.id)}
                                aria-label={`Select ${session.name}`}
                                title="Select — copy IDs or open side by side"
                                className={clsx(
                                    'absolute inset-0 m-0 w-[14px] h-[14px] cursor-pointer accent-blue-500',
                                    selection.active ? 'visible' : 'invisible group-hover:visible'
                                )}
                            />
                        </span>
                    ) : roleIcon}
                    {isRenaming ? (
                        <Input
                            aria-label="Session name"
                            ref={inputRef}
                            type="text"
                            defaultValue={session.name}
                            data-rename-session={session.id}
                            onBlur={handleRenameBlur}
                            onKeyDown={handleKeyDown}
                            className="flex-1 !h-[22px] !px-1"
                            onClick={(e) => e.stopPropagation()}
                        />
                    ) : workspaceLabel && workspaceLabelFromEnd ? (
                        <NameWithPath name={title} path={workspaceLabel} fontSize={fontSize} />
                    ) : (
                        <span className={workspaceLabel ? 'truncate min-w-0' : 'truncate flex-auto min-w-0'} style={{ fontSize: `${fontSize}px` }}>{title}</span>
                    )}
                    {session.remote && !isRenaming && <RemoteHostMark host={session.remote.host} sessionId={session.id} cwd={session.remote.cwd} yields />}
                    {botFace && !isRenaming && (
                        <span title={`Bot: ${botFace.name}${botFace.hostName ? ` on ${botFace.hostName}` : ''}`} data-session-bot={botFace.name} data-session-bot-host={botFace.hostName} className="shrink-0">
                            <BotMessageSquare size={10} className="text-violet-400" />
                        </span>
                    )}
                    {session.isPinned && !isRenaming && (
                        <span title="Pinned to the top of All sessions" data-session-pinned={session.id} className="shrink-0">
                            <Pin size={10} className="text-blue-400" />
                        </span>
                    )}
                    {treeBranch?.collapsed && !isRenaming && (
                        <TreeBranchCount sessionId={session.id} hiddenIds={treeBranch.hiddenIds ?? []} />
                    )}
                    {workspaceLabel && !workspaceLabelFromEnd && !isRenaming && (
                        <span
                            data-testid="session-workspace-label"
                            className="flex-1 min-w-0 truncate text-[10px] text-gray-500"
                            title={labelsTitle ? `${workspaceLabel} · ${labelsTitle}` : workspaceLabel}
                        >
                            {workspaceLabel}
                            {/* Tags ride in the dim label, which gives way before the name does. */}
                            {tagsText && <span data-session-tags-text>{` · ${tagsText}`}</span>}
                        </span>
                    )}
                    {getSessionStatusBadge()}
                    <InboxDot sessionId={session.id} />
                </div>
                {!isRenaming && (
                    <button
                        type="button"
                        tabIndex={-1}
                        onClick={(e) => {
                            e.stopPropagation()
                            onRemove(workspace.id, session.id)
                        }}
                        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-red-400 p-1 hover:bg-red-500/20 rounded transition-all shrink-0"
                        title={session.remote?.hostOwned || session.fromOtherMac
                            ? `Delete session from this list only. It keeps running ${runsOnAfterEnd(session)}. ${SHOW_CLOSED_HERE}`
                            : 'Delete session'}
                    >
                        <Trash2 size={12} className="text-gray-500 hover:text-red-400" />
                    </button>
                )}
            </Reorder.Item>

            {/* Terminal Preview Popover - rendered via Portal to escape overflow:hidden */}
            {createPortal(
                <AnimatePresence>
                    {showPreview && previewLines && previewLines.length > 0 && itemRef.current && (() => {
                        const rect = itemRef.current.getBoundingClientRect()
                        return (
                            <motion.div
                                initial={{ opacity: 0, x: -8 }}
                                animate={{ opacity: 1, x: 0 }}
                                exit={{ opacity: 0, x: -8 }}
                                transition={{ duration: 0.15 }}
                                className="fixed pointer-events-none"
                                style={{
                                    top: rect.top,
                                    left: rect.right + 8,
                                    minWidth: '280px',
                                    maxWidth: '400px',
                                    zIndex: 9999
                                }}
                            >
                                <div className="bg-gray-900/95 backdrop-blur-sm border border-gray-700/50 rounded-lg shadow-xl overflow-hidden">
                                    {/* Header */}
                                    <div className="px-3 py-1.5 bg-gray-800/50 border-b border-gray-700/50 flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-2 min-w-0">
                                            <Terminal size={12} className="text-gray-400 shrink-0" />
                                            <span className="text-xs text-gray-400 truncate">{title}</span>
                                        </div>
                                        <span className="text-[10px] text-gray-500 shrink-0">Disable in Settings → Terminal</span>
                                    </div>
                                    {/* Preview content */}
                                    <div className="p-2">
                                        <pre className="text-xs text-gray-300 font-mono whitespace-pre-wrap break-all leading-relaxed">
                                            {previewLines.join('\n')}
                                        </pre>
                                    </div>
                                </div>
                            </motion.div>
                        )
                    })()}
                </AnimatePresence>,
                document.body
            )}
        </div>
    )
}
