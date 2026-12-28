import React, { useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Terminal, GitBranch, Settings as SettingsIcon, Edit2, Trash2, GitMerge, Download, HardDrive, Copy, RefreshCw, FolderOpen, SquareX, Eraser, Pin, Folder, FolderMinus, ChevronRight, Repeat, Type, Hash, Link2, Plus, Bot, LocateFixed, Send, Eye, EyeOff } from 'lucide-react'
import { Workspace, TerminalTemplate, TerminalSession, type ShortcutAction } from '../../../../shared/types'
import { TemplateIcon } from '../TemplateIcon'
import { AgentTemplateRows } from './AgentTemplateRows'
import { MENU_Z_INDEX } from '../../constants/styles'
import { requestAppPageTab, LOOP_TAB_ID } from '../../hooks/usePluginTabs'
import type { SessionWorkRole } from '../../../../shared/sessionLabels'
import { SessionLabelMenuItems, SUBMENU_ATTRIBUTE } from './SessionLabelMenuItems'
import { SessionBotMenuItem } from './SessionBotMenuItem'
import { HideInMapMenuItems, type HideInMapOptions } from './HideInMapMenuItems'
import { requestSendToAgent } from '../SendToAgentDialog'
import { useShortcutKeys } from '../../utils/shortcutHints'

/**
 * Closes the menu on a press anywhere outside it, and on Esc (report 540ceb60). A window `click`
 * listener was not enough: a right-click on another row sends no click, and the session folder menu
 * had no listener at all. Both listen in the capture phase on window, so nothing under the pointer —
 * the terminal, a drag handle that cancels its pointerdown — sees the event first.
 */
export function useCloseOnOutside(onClose: () => void): React.RefObject<HTMLDivElement | null> {
    const menuRef = useRef<HTMLDivElement>(null)
    const closeRef = useRef(onClose)
    closeRef.current = onClose
    useEffect(() => {
        const onPointerDown = (e: PointerEvent): void => {
            const target = e.target as Node
            // A submenu portalled out of the menu (the session menu's Role ▸) counts as inside.
            const inSubmenu = target instanceof Element && target.closest(`[${SUBMENU_ATTRIBUTE}]`) !== null
            if (menuRef.current && !menuRef.current.contains(target) && !inSubmenu) closeRef.current()
        }
        const onKeyDown = (e: KeyboardEvent): void => {
            if (e.key !== 'Escape') return
            // Kept from the terminal behind the menu: Esc there would interrupt the agent.
            e.preventDefault()
            e.stopPropagation()
            closeRef.current()
        }
        window.addEventListener('pointerdown', onPointerDown, true)
        window.addEventListener('keydown', onKeyDown, true)
        return () => {
            window.removeEventListener('pointerdown', onPointerDown, true)
            window.removeEventListener('keydown', onKeyDown, true)
        }
    }, [])
    return menuRef
}

interface WorkspaceContextMenuProps {
    x: number
    y: number
    workspaceId: string
    workspaceName: string
    workspacePath: string
    sessions: TerminalSession[]
    templates: TerminalTemplate[]
    isPinned?: boolean
    folders?: { id: string; name: string }[]
    currentFolderId?: string
    onMoveToFolder?: (folderId: string | null) => void
    onTogglePin: () => void
    onAddSession: (type: 'regular' | 'worktree', template?: TerminalTemplate) => void
    onTerminateAll: () => void
    onReloadWorktrees?: () => void | Promise<void>
    onOpenSettings: () => void
    onClose: () => void
    /** Writes to the clipboard and shows the sidebar's "Copied" notice. */
    onCopy: (text: string, label: string) => void
    showWorktrees?: boolean  // Hide worktree entries when the feature is turned off
}

/**
 * 워크스페이스 우클릭 컨텍스트 메뉴
 * 일반 터미널, 커스텀 템플릿, Worktree 생성 옵션 제공
 */
export function WorkspaceContextMenu({
    x,
    y,
    workspaceId,
    workspaceName,
    workspacePath,
    sessions,
    templates,
    isPinned,
    folders,
    currentFolderId,
    onMoveToFolder,
    onTogglePin,
    onAddSession,
    onTerminateAll,
    onReloadWorktrees,
    onOpenSettings,
    onClose,
    onCopy,
    showWorktrees = true
}: WorkspaceContextMenuProps) {
    const menuRef = useCloseOnOutside(onClose)
    const handleCopy = (text: string, label: string) => {
        onCopy(text, label)
        onClose()
    }

    const handleRevealInFinder = async () => {
        try {
            await window.api.revealInFinder(workspacePath)
        } catch (err) {
            console.error('Failed to reveal in finder:', err)
        }
        onClose()
    }

    const handleReloadWorktrees = async () => {
        try {
            await onReloadWorktrees?.()
        } catch (err) {
            console.error('Failed to reload worktrees:', err)
        }
        onClose()
    }

    const handlePromoteToLoop = async () => {
        try {
            await window.api.promoteToLoop(workspaceId)
            // the Loop tab of this window (fb-1204 6a5d4ff2 — it opened the Loop window)
            requestAppPageTab(LOOP_TAB_ID, 'Loop')
        } catch (err) {
            console.error('Failed to promote to loop:', err)
        }
        onClose()
    }

    return createPortal(
        <div
            ref={menuRef}
            data-sidebar-menu="workspace"
            className={`fixed z-[${MENU_Z_INDEX}] bg-[#1e1e20] border border-white/10 rounded shadow-xl py-0.5 w-44 backdrop-blur-md`}
            style={{ top: y, left: x }}
            onClick={e => e.stopPropagation()}
        >
            {/* Pin / Unpin */}
            <button
                className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                onClick={() => {
                    onTogglePin()
                    onClose()
                }}
            >
                <Pin size={12} className={isPinned ? "text-blue-400 shrink-0" : "text-gray-400 shrink-0"} />
                <span className="truncate">{isPinned ? 'Unpin' : 'Pin to Top'}</span>
            </button>

            {/* Move to Folder - hover submenu */}
            {folders && onMoveToFolder && folders.length > 0 && (
                <>
                    <div className="border-t border-white/10 my-0.5"></div>
                    <div className="relative group/subfolder">
                        <div className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2 cursor-pointer">
                            <Folder size={12} className="text-amber-400/70 shrink-0" />
                            <span className="truncate flex-1">Move to Folder</span>
                            <ChevronRight size={12} className="text-gray-500 shrink-0" />
                        </div>
                        <div
                            className="invisible group-hover/subfolder:visible absolute left-full top-0 ml-1 bg-[#1e1e20] border border-white/10 rounded shadow-xl py-0.5 w-40 backdrop-blur-md max-h-64 overflow-y-auto"
                            style={{ zIndex: MENU_Z_INDEX + 1 }}
                        >
                            {currentFolderId && (
                                <button
                                    className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                                    onClick={() => {
                                        onMoveToFolder(null)
                                        onClose()
                                    }}
                                >
                                    <FolderMinus size={12} className="text-gray-400 shrink-0" />
                                    <span className="truncate">Remove from Folder</span>
                                </button>
                            )}
                            {currentFolderId && folders.filter(f => f.id !== currentFolderId).length > 0 && (
                                <div className="border-t border-white/10 my-0.5"></div>
                            )}
                            {folders.filter(f => f.id !== currentFolderId).map(folder => (
                                <button
                                    key={folder.id}
                                    className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                                    onClick={() => {
                                        onMoveToFolder(folder.id)
                                        onClose()
                                    }}
                                >
                                    <Folder size={12} className="text-amber-400/70 shrink-0" />
                                    <span className="truncate">{folder.name}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                </>
            )}

            {/* Copy Name / Path - for pasting into an agent prompt */}
            <button
                className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                onClick={() => handleCopy(workspaceName, 'name')}
                title={workspaceName}
            >
                <Type size={12} className="text-gray-400 shrink-0" />
                <span className="truncate">Copy Name</span>
            </button>
            <button
                className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                onClick={() => handleCopy(workspacePath, 'path')}
                title={workspacePath}
            >
                <Copy size={12} className="text-gray-400 shrink-0" />
                <span className="truncate">Copy Path</span>
            </button>

            {/* Reveal in Finder */}
            <button
                className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                onClick={handleRevealInFinder}
                title="Open in Finder"
            >
                <FolderOpen size={12} className="text-gray-400 shrink-0" />
                <span className="truncate">Reveal in Finder</span>
            </button>

            {/* Reload Worktrees */}
            {showWorktrees && onReloadWorktrees && (
                <button
                    className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                    onClick={handleReloadWorktrees}
                    title="Sync worktree workspaces from git"
                >
                    <RefreshCw size={12} className="text-gray-400 shrink-0" />
                    <span className="truncate">Reload Worktrees</span>
                </button>
            )}

            {/* Terminate All Terminals */}
            {sessions.length > 0 && (
                <button
                    className="w-full text-left px-2.5 py-1.5 text-xs text-red-300 hover:bg-red-500/20 hover:text-red-200 transition-colors flex items-center gap-2"
                    onClick={() => {
                        onTerminateAll()
                        onClose()
                    }}
                    title={`Terminate all ${sessions.length} terminal(s)`}
                >
                    <SquareX size={12} className="text-red-400 shrink-0" />
                    <span className="truncate">Terminate All ({sessions.length})</span>
                </button>
            )}

            <div className="border-t border-white/10 my-0.5"></div>

            {/* Promote to Loop */}
            <button
                className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                onClick={handlePromoteToLoop}
                title="Add to the Loop Dashboard and open its tab"
            >
                <Repeat size={12} className="text-emerald-400 shrink-0" />
                <span className="truncate">Promote to Loop</span>
            </button>

            <div className="border-t border-white/10 my-0.5"></div>

            <div className="px-2.5 py-1 text-[10px] font-semibold text-gray-500 uppercase tracking-wider">
                New Terminal
            </div>

            {/* Claude Code · Codex — built in, dim when the program is not found (fb-1120b) */}
            <AgentTemplateRows
                customTemplates={templates}
                onPick={(_e, template) => {
                    onAddSession('regular', template)
                    onClose()
                }}
                rowClassName="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                iconSize={12}
            />

            {/* Plain Terminal */}
            <button
                className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                onClick={() => {
                    onAddSession('regular', {
                        id: 'plain',
                        name: 'Plain Terminal',
                        icon: 'terminal',
                        description: 'Basic terminal',
                        command: ''
                    })
                    onClose()
                }}
                title="Basic terminal"
            >
                <Terminal size={12} className="text-gray-400 shrink-0" />
                <span className="truncate">Plain Terminal</span>
            </button>

            {/* Custom Templates */}
            {templates.map(template => (
                <button
                    key={template.id}
                    className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                    onClick={() => {
                        onAddSession('regular', template)
                        onClose()
                    }}
                    title={template.description || template.command}
                >
                    <span className="text-gray-400 shrink-0 flex">
                        <TemplateIcon template={template} />
                    </span>
                    <span className="truncate">{template.name}</span>
                </button>
            ))}

            <div className="border-t border-white/10 my-0.5"></div>

            {/* Worktree */}
            {showWorktrees && (
                <>
                    <button
                        className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                        onClick={() => {
                            onAddSession('worktree')
                            onClose()
                        }}
                        title="Create git worktree"
                    >
                        <GitBranch size={12} className="text-gray-400 shrink-0" />
                        <span className="truncate">New Worktree</span>
                    </button>

                    <div className="border-t border-white/10 my-0.5"></div>
                </>
            )}

            {/* Manage Templates */}
            <button
                className="w-full text-left px-2.5 py-1 text-[10px] text-gray-500 hover:text-gray-300 transition-colors flex items-center gap-1.5"
                onClick={() => {
                    onClose()
                    onOpenSettings()
                }}
            >
                <SettingsIcon size={10} />
                <span>Manage Templates...</span>
            </button>
        </div>,
        document.body
    )
}

interface WorktreeContextMenuProps {
    x: number
    y: number
    workspace: Workspace
    templates: TerminalTemplate[]
    parentWorkspacePath?: string  // 부모 워크스페이스 경로 (merge용)
    onMergeToMain: () => void  // 현재 브랜치를 main으로 머지
    onPullFromMain: () => void  // main에서 현재 브랜치로 머지
    onReloadWorktrees: () => void | Promise<void>
    onAddSession: (workspaceId: string, template?: TerminalTemplate) => void
    onClose: () => void
    /** Writes to the clipboard and shows the sidebar's "Copied" notice. */
    onCopy: (text: string, label: string) => void
}

/**
 * Worktree 우클릭 컨텍스트 메뉴
 * 로컬 Git 작업, 터미널 추가 기능 제공
 */
export function WorktreeContextMenu({
    x,
    y,
    workspace,
    templates,
    onMergeToMain,
    onPullFromMain,
    onReloadWorktrees,
    onAddSession,
    onClose,
    onCopy
}: WorktreeContextMenuProps) {
    const menuRef = useCloseOnOutside(onClose)
    const handleCopy = (e: React.MouseEvent, text: string, label: string) => {
        e.preventDefault()
        e.stopPropagation()
        onCopy(text, label)
        onClose()
    }

    const handleRevealInFinder = async (e: React.MouseEvent) => {
        e.preventDefault()
        e.stopPropagation()
        try {
            await window.api.revealInFinder(workspace.path)
        } catch (err) {
            console.error('Failed to reveal in finder:', err)
        }
        onClose()
    }

    const handleMergeToMainClick = (e: React.MouseEvent) => {
        e.preventDefault()
        e.stopPropagation()
        onMergeToMain()
        onClose()
    }

    const handlePullFromMainClick = (e: React.MouseEvent) => {
        e.preventDefault()
        e.stopPropagation()
        onPullFromMain()
        onClose()
    }

    const handleTerminalClick = (e: React.MouseEvent) => {
        e.preventDefault()
        e.stopPropagation()
        onAddSession(workspace.id)
        onClose()
    }

    const handleReloadWorktrees = async (e: React.MouseEvent) => {
        e.preventDefault()
        e.stopPropagation()
        try {
            await onReloadWorktrees()
        } catch (err) {
            console.error('Failed to reload worktrees:', err)
        }
        onClose()
    }

    const handleTemplateClick = (e: React.MouseEvent, template: TerminalTemplate) => {
        e.preventDefault()
        e.stopPropagation()
        onAddSession(workspace.id, template)
        onClose()
    }

    return createPortal(
        <div
            ref={menuRef}
            data-sidebar-menu="worktree"
            className="fixed bg-[#1e1e20] border border-white/10 rounded shadow-xl py-1 w-48 backdrop-blur-md max-h-[400px] overflow-y-auto"
            style={{
                top: y,
                left: x,
                zIndex: MENU_Z_INDEX
            }}
            onClick={e => e.stopPropagation()}
        >
            {/* Copy Branch / Path */}
            {workspace.branchName && (
                <button
                    className="w-full text-left px-3 py-2 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-all duration-150 flex items-center gap-2 cursor-pointer"
                    onClick={(e) => handleCopy(e, workspace.branchName!, 'branch')}
                    onMouseDown={(e) => e.stopPropagation()}
                    title={workspace.branchName}
                    type="button"
                >
                    <GitBranch size={13} className="text-gray-400 shrink-0" />
                    <span className="truncate">Copy Branch</span>
                </button>
            )}
            <button
                className="w-full text-left px-3 py-2 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-all duration-150 flex items-center gap-2 cursor-pointer"
                onClick={(e) => handleCopy(e, workspace.path, 'path')}
                onMouseDown={(e) => e.stopPropagation()}
                title={workspace.path}
                type="button"
            >
                <Copy size={13} className="text-gray-400 shrink-0" />
                <span className="truncate">Copy Path</span>
            </button>

            {/* Reveal in Finder */}
            <button
                className="w-full text-left px-3 py-2 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-all duration-150 flex items-center gap-2 cursor-pointer"
                onClick={handleRevealInFinder}
                onMouseDown={(e) => e.stopPropagation()}
                title="Open in Finder"
                type="button"
            >
                <FolderOpen size={13} className="text-gray-400 shrink-0" />
                <span className="truncate">Reveal in Finder</span>
            </button>

            <button
                className="w-full text-left px-3 py-2 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-all duration-150 flex items-center gap-2 cursor-pointer"
                onClick={handleReloadWorktrees}
                onMouseDown={(e) => e.stopPropagation()}
                title="Sync worktree workspaces from git"
                type="button"
            >
                <RefreshCw size={13} className="text-gray-400 shrink-0" />
                <span className="truncate">Reload Worktrees</span>
            </button>

            <div className="border-t border-white/10 my-1"></div>

            {/* Local Git Section - 로컬 작업 */}
            <div className="px-3 py-1.5 text-[10px] font-semibold text-gray-500 uppercase tracking-wider flex items-center gap-1.5">
                <HardDrive size={10} />
                Local Git
            </div>

            <button
                className="w-full text-left px-3 py-2 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-all duration-150 flex items-center gap-2 cursor-pointer"
                onClick={handleMergeToMainClick}
                onMouseDown={(e) => e.stopPropagation()}
                title="Merge this branch into main/master"
                type="button"
            >
                <GitMerge size={13} className="text-purple-400 shrink-0" />
                <span className="truncate">Merge to main</span>
            </button>

            <button
                className="w-full text-left px-3 py-2 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-all duration-150 flex items-center gap-2 cursor-pointer"
                onClick={handlePullFromMainClick}
                onMouseDown={(e) => e.stopPropagation()}
                title="Merge main/master into this branch"
                type="button"
            >
                <Download size={13} className="text-cyan-400 shrink-0" />
                <span className="truncate">Pull from main</span>
            </button>

            <div className="border-t border-white/10 my-1"></div>

            {/* Terminal Section */}
            <div className="px-3 py-1.5 text-[10px] font-semibold text-gray-500 uppercase tracking-wider">
                New Terminal
            </div>

            {/* Claude Code · Codex — built in (fb-1120b) */}
            <AgentTemplateRows
                customTemplates={templates}
                onPick={handleTemplateClick}
                rowClassName="w-full text-left px-3 py-2 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-all duration-150 flex items-center gap-2 cursor-pointer"
                iconSize={13}
            />

            {/* Plain Terminal */}
            <button
                className="w-full text-left px-3 py-2 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-all duration-150 flex items-center gap-2 cursor-pointer"
                onClick={handleTerminalClick}
                onMouseDown={(e) => e.stopPropagation()}
                title="Basic terminal"
                type="button"
            >
                <Terminal size={13} className="text-gray-400 shrink-0" />
                <span className="truncate">Plain Terminal</span>
            </button>

            {/* Custom Templates */}
            {templates.map(template => (
                <button
                    key={template.id}
                    className="w-full text-left px-3 py-2 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-all duration-150 flex items-center gap-2 cursor-pointer"
                    onClick={(e) => handleTemplateClick(e, template)}
                    onMouseDown={(e) => e.stopPropagation()}
                    title={template.description || template.command}
                    type="button"
                >
                    <span className="text-gray-400 shrink-0 flex">
                        <TemplateIcon template={template} />
                    </span>
                    <span className="truncate">{template.name}</span>
                </button>
            ))}
        </div>,
        document.body
    )
}

interface BranchMenuProps {
    x: number
    y: number
    branches: string[]
    currentBranch: string
    worktreeBranches?: string[]  // Branches checked out in worktrees (disabled)
    loading?: boolean
    failed?: boolean
    onCheckout: (branchName: string) => void
    onRefresh: () => void  // Refresh branch list
    onClose: () => void
}

/**
 * 브랜치 선택 메뉴
 * Git 브랜치 전환 기능 제공
 * Worktree로 체크아웃된 브랜치는 비활성화 + "(worktree)" 표시
 */
export function BranchMenu({
    x,
    y,
    branches,
    currentBranch,
    worktreeBranches = [],
    loading = false,
    failed = false,
    onCheckout,
    onRefresh,
    onClose
}: BranchMenuProps) {
    const menuRef = useCloseOnOutside(onClose)
    const handleRefresh = (e: React.MouseEvent) => {
        e.stopPropagation()
        onRefresh()
    }

    return createPortal(
        <div
            ref={menuRef}
            data-sidebar-menu="branch"
            className={`fixed z-[${MENU_Z_INDEX}] bg-[#1e1e20] border border-white/10 rounded shadow-xl py-0.5 w-52 backdrop-blur-md max-h-64 overflow-y-auto`}
            style={{ top: y, left: x }}
            onClick={e => e.stopPropagation()}
        >
            <div className="px-2.5 py-1 text-[10px] font-semibold text-gray-500 uppercase tracking-wider flex items-center justify-between">
                <span>Switch Branch</span>
                <button
                    onClick={handleRefresh}
                    disabled={loading}
                    className="p-0.5 hover:bg-white/10 rounded transition-colors disabled:opacity-50"
                    title="Refresh branches"
                >
                    <RefreshCw size={10} className={loading ? 'animate-spin' : ''} />
                </button>
            </div>

            {failed && <div className="px-2.5 py-1.5 text-xs text-gray-500">Could not read the branches</div>}

            {branches.map(branch => {
                const isCurrentBranch = branch === currentBranch
                // Check if this branch is used in a worktree (excluding current branch)
                const isWorktreeBranch = !isCurrentBranch && worktreeBranches.includes(branch)
                const isDisabled = isCurrentBranch || isWorktreeBranch

                return (
                    <button
                        key={branch}
                        className={`w-full text-left px-2.5 py-1.5 text-xs transition-colors flex items-center gap-2 ${isCurrentBranch
                            ? "bg-blue-500/20 text-blue-300 font-medium"
                            : isWorktreeBranch
                                ? "text-gray-500 cursor-not-allowed"
                                : "text-gray-300 hover:bg-white/10 hover:text-white"
                            }`}
                        onClick={() => {
                            if (!isDisabled) {
                                onCheckout(branch)
                            }
                            onClose()
                        }}
                        disabled={isDisabled}
                    >
                        <GitBranch size={12} className={isCurrentBranch ? "text-blue-400" : isWorktreeBranch ? "text-gray-600" : "text-gray-400"} />
                        <span className="truncate">{branch}</span>
                        {isCurrentBranch && <span className="ml-auto text-[9px] text-blue-400">✓</span>}
                        {isWorktreeBranch && <span className="ml-auto text-[9px] text-amber-500/70">(worktree)</span>}
                    </button>
                )
            })}
        </div>,
        document.body
    )
}

/** Hide takes a session and what is under it in the Tree out of the lists, and Show again brings that group back (6781dcc3). */
export interface SessionHideItem {
    hidden: boolean
    /** The sessions that go with it: under it now, or hidden together with it. */
    others: number
    run: () => void
}

export function sessionHideLabel({ hidden, others }: Pick<SessionHideItem, 'hidden' | 'others'>): string {
    if (hidden) return others > 0 ? `Show again with ${others} more` : 'Show again'
    return others > 0 ? `Hide with ${others} below` : 'Hide'
}

export const SESSION_HIDE_TITLE = 'Leaves the sidebar, Work, the Map and the phone — it keeps running. Bring it back from «Hidden» under the list'

interface SessionContextMenuProps {
    x: number
    y: number
    sessionId: string
    sessionName: string
    /** Directory the session's shell started in. */
    sessionPath: string
    /** Pinned sessions stay at the top of the "All sessions" list. */
    isPinned: boolean
    onTogglePin: () => void
    /** Writes to the clipboard and shows the sidebar's "Copied" notice. */
    onCopy: (text: string, label: string) => void
    /** The Related list's "Copy for agent" text for this session (69f47a30). */
    onCopyForAgent?: () => void
    onRename: () => void
    onDelete: () => void
    onClear: () => void
    /**
     * Absent for a session that already has an agent conversation (a saved one, or its CLI running):
     * there is nothing to connect it to (report 2ea599ad).
     */
    onConnectConversation?: () => void
    /** All sessions only: show the session where it lives in the Folders view (report 14d866d3). */
    onGoToFolder?: () => void
    /** The session's role and tags (decision 0015). */
    role?: SessionWorkRole
    tagCount: number
    onSetRole: (role: SessionWorkRole | null) => void
    onEditLabels: () => void
    onClose: () => void
    /**
     * Each item's shortcut at its right edge (default). Off where the keys do something else — over a page tab (Board ·
     * Map) ⌘W closes the tab and ⌘K clears nothing (#260 review 6).
     */
    showShortcuts?: boolean
    hideInMap?: HideInMapOptions
    hideItem?: SessionHideItem
}

/**
 * 세션 우클릭 컨텍스트 메뉴
 * 이름 변경, 삭제, 터미널 클리어 기능 제공
 */
export function SessionContextMenu({
    x,
    y,
    sessionId,
    sessionName,
    sessionPath,
    isPinned,
    onTogglePin,
    onCopy,
    onCopyForAgent,
    onRename,
    onDelete,
    onClear,
    onConnectConversation,
    onGoToFolder,
    role,
    tagCount,
    onSetRole,
    onEditLabels,
    onClose,
    showShortcuts = true,
    hideInMap,
    hideItem
}: SessionContextMenuProps) {
    const menuRef = useCloseOnOutside(onClose)
    const keys = useShortcutKeys()
    const shortcut = (action: ShortcutAction): React.ReactElement | null => {
        if (!showShortcuts) return null
        const label = keys(action)
        return label ? <span className="ml-auto pl-3 text-[10px] text-gray-500 shrink-0" data-menu-shortcut>{label}</span> : null
    }
    useLayoutEffect(() => {
        const menu = menuRef.current
        if (!menu) return
        // The conversation entry wraps onto two lines; keep the whole menu reachable near an edge.
        const margin = 8
        const { width, height } = menu.getBoundingClientRect()
        menu.style.left = `${Math.max(margin, Math.min(x, window.innerWidth - width - margin))}px`
        menu.style.top = `${Math.max(margin, Math.min(y, window.innerHeight - height - margin))}px`
    }, [x, y])
    const handleCopy = (text: string, label: string) => {
        onCopy(text, label)
        onClose()
    }

    return createPortal(
        <div
            ref={menuRef}
            data-sidebar-menu="session"
            className={`fixed z-[${MENU_Z_INDEX}] bg-[#1e1e20] border border-white/10 rounded shadow-xl py-0.5 w-48 backdrop-blur-md`}
            style={{ top: y, left: x, maxHeight: 'calc(100vh - 16px)', overflowY: 'auto' }}
            onClick={e => e.stopPropagation()}
        >
            <button
                className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                onClick={() => {
                    onClear()
                    onClose()
                }}
                title={showShortcuts ? 'Clear scrollback buffer (⌘K)' : 'Clear scrollback buffer'}
            >
                <Eraser size={12} className="text-gray-400 shrink-0" />
                <span className="truncate">Clear Terminal</span>
                {shortcut('clearSession')}
            </button>
            {onGoToFolder && (
                <button
                    data-testid="session-menu-go-to-folder"
                    className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                    onClick={() => {
                        onGoToFolder()
                        onClose()
                    }}
                    title="Show this session in the Folders view, inside its workspace"
                >
                    <LocateFixed size={12} className="text-gray-400 shrink-0" />
                    <span className="truncate">Go to Folder</span>
                </button>
            )}
            <div className="border-t border-white/10 my-0.5"></div>
            {/* Copy - for handing a session to an agent (the ID is what the Control API takes) */}
            <button
                className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                onClick={() => handleCopy(sessionName, 'name')}
                title={sessionName}
            >
                <Type size={12} className="text-gray-400 shrink-0" />
                <span className="truncate">Copy Name</span>
            </button>
            <button
                className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                onClick={() => handleCopy(sessionPath, 'path')}
                title={sessionPath}
            >
                <Copy size={12} className="text-gray-400 shrink-0" />
                <span className="truncate">Copy Path</span>
            </button>
            <button
                className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                onClick={() => handleCopy(sessionId, 'session ID')}
                title={`${sessionId} — the ID the AI Control API uses for this session`}
            >
                <Hash size={12} className="text-gray-400 shrink-0" />
                <span className="truncate">Copy Session ID</span>
            </button>
            {onCopyForAgent && (
                <button
                    data-testid="session-menu-copy-for-agent"
                    className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                    onClick={() => {
                        onCopyForAgent()
                        onClose()
                    }}
                    title="This session, its ID, its related sessions and how an agent reaches them — the Related list's Copy for agent"
                >
                    <Bot size={12} className="text-gray-400 shrink-0" />
                    <span className="truncate">Copy for agent</span>
                </button>
            )}
            <button
                data-testid="session-menu-send-to-agent"
                className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                onClick={() => {
                    requestSendToAgent(sessionId)
                    onClose()
                }}
                title="Send this session's link, folder and state to another session's agent, with a message"
            >
                <Send size={12} className="text-gray-400 shrink-0" />
                <span className="truncate">Send to agent…</span>
            </button>
            {onConnectConversation && (
                <button
                    data-testid="connect-agent-conversation"
                    className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                    onClick={() => {
                        onConnectConversation()
                        onClose()
                    }}
                >
                    <Link2 size={12} className="text-gray-400 shrink-0" />
                    <span>Connect to agent conversation…</span>
                </button>
            )}
            <div className="border-t border-white/10 my-0.5"></div>
            <SessionLabelMenuItems
                sessionId={sessionId}
                role={role}
                tagCount={tagCount}
                onSetRole={onSetRole}
                onEditLabels={onEditLabels}
                onClose={onClose}
            />
            <SessionBotMenuItem sessionId={sessionId} onClose={onClose} />
            <button
                className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                onClick={() => {
                    onTogglePin()
                    onClose()
                }}
                title={isPinned ? 'Let it move with the recently viewed sessions again' : 'Keep it at the top of All sessions'}
                data-session-pin-toggle={sessionId}
            >
                <Pin size={12} className={isPinned ? 'text-blue-400 shrink-0' : 'text-gray-400 shrink-0'} />
                <span className="truncate">{isPinned ? 'Unpin' : 'Pin to Top'}</span>
            </button>
            {hideItem && (
                <button
                    className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                    onClick={() => {
                        hideItem.run()
                        onClose()
                    }}
                    title={hideItem.hidden ? 'Back in the sidebar, Work, the Map and the phone' : SESSION_HIDE_TITLE}
                    data-session-hide={hideItem.hidden ? 'show' : 'hide'}
                >
                    {hideItem.hidden ? <Eye size={12} className="text-gray-400 shrink-0" /> : <EyeOff size={12} className="text-gray-400 shrink-0" />}
                    <span className="truncate">{sessionHideLabel(hideItem)}</span>
                </button>
            )}
            <button
                className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                onClick={() => {
                    onRename()
                    onClose()
                }}
            >
                <Edit2 size={12} className="text-gray-400 shrink-0" />
                <span className="truncate">Rename</span>
                {shortcut('renameSession')}
            </button>
            <button
                className="w-full text-left px-2.5 py-1.5 text-xs text-red-300 hover:bg-red-500/20 hover:text-red-200 transition-colors flex items-center gap-2"
                onClick={() => {
                    onDelete()
                    onClose()
                }}
            >
                <Trash2 size={12} className="text-red-400 shrink-0" />
                <span className="truncate">Delete</span>
                {shortcut('closeSession')}
            </button>
            {hideInMap && (
                <>
                    <div className="border-t border-white/10 my-0.5"></div>
                    <HideInMapMenuItems sessionId={sessionId} {...hideInMap} onClose={onClose} />
                </>
            )}
        </div>,
        document.body
    )
}

interface FolderContextMenuProps {
    x: number
    y: number
    /** Absent on All sessions' "No folder" row, which can only start a session (b9038a0e). */
    onRename?: () => void
    onDelete?: () => void
    onClose: () => void
    /** Session folders: start a session that goes straight into this folder (b9038a0e). */
    onNewSession?: () => void
    /** Session folders only: copy the folder name / its sessions' IDs (report 88d69c82). */
    onCopyName?: () => void
    onCopySessionIds?: () => void
    /** How many sessions Copy Session IDs would copy — 0 disables it. */
    sessionCount?: number
}

/**
 * Folder right-click context menu
 * Provides rename and delete options for workspace folders, plus copy options for session folders
 */
export function FolderContextMenu({
    x,
    y,
    onRename,
    onDelete,
    onClose,
    onCopyName,
    onCopySessionIds,
    sessionCount = 0,
    onNewSession
}: FolderContextMenuProps) {
    const menuRef = useCloseOnOutside(onClose)
    const hasCopy = Boolean(onCopyName || onCopySessionIds)
    return createPortal(
        <div
            ref={menuRef}
            data-sidebar-menu="folder"
            className={`fixed z-[${MENU_Z_INDEX}] bg-[#1e1e20] border border-white/10 rounded shadow-xl py-0.5 ${hasCopy ? 'w-44' : 'w-36'} backdrop-blur-md`}
            style={{ top: y, left: x }}
            onClick={e => e.stopPropagation()}
        >
            {onNewSession && (
                <>
                    <button
                        data-testid="folder-menu-new-session"
                        className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                        onClick={() => {
                            onNewSession()
                            onClose()
                        }}
                    >
                        <Plus size={12} className="text-gray-400 shrink-0" />
                        <span className="truncate">New Session…</span>
                    </button>
                    {onRename && <div className="border-t border-white/10 my-0.5"></div>}
                </>
            )}
            {onRename && (
            <button
                className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                onClick={() => {
                    onRename()
                    onClose()
                }}
            >
                <Edit2 size={12} className="text-gray-400 shrink-0" />
                <span className="truncate">Rename</span>
            </button>
            )}
            {hasCopy && (
                <>
                    <div className="border-t border-white/10 my-0.5"></div>
                    {/* Copy - for handing a whole folder of sessions to an agent, one ID per line like Copy IDs */}
                    {onCopyName && (
                        <button
                            data-testid="folder-menu-copy-name"
                            className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                            onClick={() => {
                                onCopyName()
                                onClose()
                            }}
                        >
                            <Type size={12} className="text-gray-400 shrink-0" />
                            <span className="truncate">Copy Name</span>
                        </button>
                    )}
                    {onCopySessionIds && (
                        <button
                            data-testid="folder-menu-copy-ids"
                            className="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                            disabled={sessionCount === 0}
                            title={sessionCount === 0 ? 'No sessions in this folder' : `The ${sessionCount} session IDs in this folder, one per line`}
                            onClick={() => {
                                onCopySessionIds()
                                onClose()
                            }}
                        >
                            <Hash size={12} className="text-gray-400 shrink-0" />
                            <span className="truncate">Copy Session IDs</span>
                            {sessionCount > 0 && <span className="ml-auto text-[10px] text-gray-500 shrink-0">{sessionCount}</span>}
                        </button>
                    )}
                    <div className="border-t border-white/10 my-0.5"></div>
                </>
            )}
            {onDelete && (
            <button
                className="w-full text-left px-2.5 py-1.5 text-xs text-red-300 hover:bg-red-500/20 hover:text-red-200 transition-colors flex items-center gap-2"
                onClick={() => {
                    onDelete()
                    onClose()
                }}
            >
                <Trash2 size={12} className="text-red-400 shrink-0" />
                <span className="truncate">Delete Folder</span>
            </button>
            )}
        </div>,
        document.body
    )
}
