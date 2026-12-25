import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SessionRelation, TerminalSession, Workspace, WorkspaceFolder } from '../../../shared/types'
import type { SessionWorkRole } from '../../../shared/sessionLabels'
import { MENU_Z_INDEX } from '../constants/styles'
import { SessionContextMenu, type SessionHideItem } from './Sidebar/ContextMenus'
import { CopyNotice, useCopyWithNotice } from './Sidebar/CopyNotice'
import { requestEditSessionLabels } from './Sidebar/SessionLabelsDialog'
import { sessionTreeFor, unlistedSessionIds, withoutThreadSessions } from '../utils/relatedSessions'
import { orderForAllSessions, sessionsInSidebarOrder } from '../utils/sessionNavigation'
import { hiddenSessionIds, projectOf } from './Map/mapHidden'
import { hideInMap } from './Map/mapHiddenStore'
import { relatedForAgent } from '../utils/relatedForAgent'

/**
 * The sidebar row's session menu, opened from a page tab — a Board card, a Map pill (fb-1203 6d9a9b3b). The same
 * SessionContextMenu, not a copy: what it can do lives in App's handlers, so the menu works with the sidebar closed.
 * One item stays sidebar-only: Connect to agent conversation (its dialog belongs to the sidebar). Rename, having no
 * row to edit in, asks in a small box where the menu was.
 */

const OPEN_EVENT = 'climanager:page-session-menu'
/** Keeps the rename box off the window edge, as the menus do. */
const EDGE_MARGIN_PX = 8

export interface PageSessionMenuRequest {
    x: number
    y: number
    sessionId: string
    inMap?: boolean
    /** What «This branch» hides besides the session, counted on the tree the Map draws now. */
    mapBranchBelow?: number
}

/** Opens the session menu at the pointer. Called from the Board and the Map; the App's host draws it. */
export function requestPageSessionMenu(request: PageSessionMenuRequest): void {
    window.dispatchEvent(new CustomEvent<PageSessionMenuRequest>(OPEN_EVENT, { detail: request }))
}

interface PageSessionMenuHostProps {
    workspaces: Workspace[]
    relations: SessionRelation[]
    /** what the sidebar's Folders view draws — Go to Folder is offered only for a session that has a row there */
    folders: WorkspaceFolder[]
    showWorktrees: boolean
    showPlayground: boolean
    /** A workspace the Folders view has no row in though it is listed — a bot's home whose bot is not drawn (decision 0027). */
    noFolderRow?: (workspace: Workspace) => boolean
    onTogglePin: (workspaceId: string, sessionId: string) => void
    onSetRole: (sessionId: string, role: SessionWorkRole | null) => void
    hideItem?: (session: TerminalSession) => SessionHideItem
    onRename: (sessionId: string, name: string) => Promise<boolean>
    /** Ends the session (asks first while a process runs), keeping the page in front. */
    onEnd: (workspaceId: string, sessionId: string) => void
    /** Opens the sidebar if it is closed and shows the session's row in the Folders view. */
    onGoToFolder: (workspaceId: string, sessionId: string) => void
}

/** Mounted once, in the App beside the page tabs. */
export function PageSessionMenuHost({ workspaces, relations, folders, showWorktrees, showPlayground, noFolderRow, onTogglePin, onSetRole, hideItem, onRename, onEnd, onGoToFolder }: PageSessionMenuHostProps): React.ReactElement | null {
    const [menu, setMenu] = useState<PageSessionMenuRequest | null>(null)
    const [renaming, setRenaming] = useState<PageSessionMenuRequest | null>(null)
    const { notice, copy } = useCopyWithNotice()

    useEffect(() => {
        const onOpen = (event: Event): void => {
            setRenaming(null)
            setMenu((event as CustomEvent<PageSessionMenuRequest>).detail)
        }
        window.addEventListener(OPEN_EVENT, onOpen)
        return () => window.removeEventListener(OPEN_EVENT, onOpen)
    }, [])

    const find = (sessionId: string) => {
        for (const workspace of workspaces) {
            const session = workspace.sessions.find(s => s.id === sessionId)
            if (session) return { workspace, session }
        }
        return null
    }
    const menuOwner = menu ? find(menu.sessionId) : null
    // A session the Folders view has no row for (a hidden worktree or Playground, a reply thread): no Go to Folder —
    // the sidebar would open and find nothing to show (#260 review 7). Read only while the menu is open.
    const listed = menuOwner ? sessionsInSidebarOrder(
        withoutThreadSessions(workspaces, unlistedSessionIds(relations, workspaces)), folders, showWorktrees, showPlayground
    ) : []
    const hasFolderRow = menuOwner !== null && listed.some(entry => entry.session.id === menuOwner.session.id) && !noFolderRow?.(menuOwner.workspace)
    const mapProject = menu?.inMap && menuOwner ? projectOf(workspaces, menuOwner.workspace.id) ?? menuOwner.workspace : null
    const hideOptions = menu && mapProject && menuOwner ? {
        projectName: mapProject.name,
        below: menu.mapBranchBelow ?? Math.max(0, hiddenSessionIds({ projects: [], branches: [menuOwner.session.id], sessions: [] }, workspaces, orderForAllSessions(listed, []), relations).size - 1),
        onHide: (unit: 'project' | 'branch' | 'session') => hideInMap(unit, unit === 'project' ? mapProject.id : menuOwner.session.id)
    } : undefined
    const renameOwner = renaming ? find(renaming.sessionId) : null

    return (
        <>
            {menu && menuOwner && (
                <SessionContextMenu
                    x={menu.x}
                    y={menu.y}
                    sessionId={menuOwner.session.id}
                    sessionName={menuOwner.session.name}
                    sessionPath={menuOwner.session.cwd || menuOwner.workspace.path}
                    isPinned={menuOwner.session.isPinned === true}
                    onTogglePin={() => onTogglePin(menuOwner.workspace.id, menuOwner.session.id)}
                    onCopy={copy}
                    onCopyForAgent={() => {
                        // The sidebar item's text: the Related list's defaults, states read once now.
                        const tree = sessionTreeFor(relations, menuOwner.session.id, workspaces)
                        const ids = [...tree.descendants, ...tree.ancestors, ...tree.siblings, ...tree.other].map(entry => entry.session.id)
                        const peeks = ids.length > 0 ? window.api.peekSessions(ids).catch(() => []) : Promise.resolve([])
                        void peeks.then(list => copy(
                            relatedForAgent({ id: menuOwner.session.id, name: menuOwner.session.name }, tree, new Map(list.map(peek => [peek.sessionId, peek]))),
                            'for agent'
                        ))
                    }}
                    onRename={() => setRenaming(menu)}
                    onDelete={() => onEnd(menuOwner.workspace.id, menuOwner.session.id)}
                    onClear={() => window.api.clearTerminal(menuOwner.session.id)}
                    onGoToFolder={hasFolderRow ? () => onGoToFolder(menuOwner.workspace.id, menuOwner.session.id) : undefined}
                    role={menuOwner.session.role}
                    tagCount={menuOwner.session.tags?.length ?? 0}
                    onSetRole={role => onSetRole(menuOwner.session.id, role)}
                    onEditLabels={() => requestEditSessionLabels(menuOwner.session.id)}
                    onClose={() => setMenu(null)}
                    showShortcuts={false}
                    hideInMap={hideOptions}
                    hideItem={hideItem?.(menuOwner.session)}
                />
            )}
            {renaming && renameOwner && (
                <RenameBox
                    key={renaming.sessionId}
                    x={renaming.x}
                    y={renaming.y}
                    name={renameOwner.session.name}
                    onSave={name => onRename(renaming.sessionId, name)}
                    // a save that ends late closes its own box, not one opened since
                    onClose={() => setRenaming(open => (open === renaming ? null : open))}
                />
            )}
            {notice && createPortal(
                // CopyNotice sits at the bottom of what holds it; here, a strip at the bottom right of the window.
                <div className="fixed right-4 bottom-10 w-80 h-9 pointer-events-none" style={{ zIndex: MENU_Z_INDEX }}>
                    <CopyNotice notice={notice} />
                </div>,
                document.body
            )}
        </>
    )
}

/**
 * The session's name in a small box where the menu was. Enter saves, Esc or a press outside leaves it as it was;
 * an empty name is not saved.
 */
function RenameBox({ x, y, name, onSave, onClose }: {
    x: number
    y: number
    name: string
    onSave: (name: string) => Promise<boolean>
    onClose: () => void
}): React.ReactElement {
    const [value, setValue] = useState(name)
    const [failed, setFailed] = useState(false)
    const boxRef = useRef<HTMLDivElement>(null)
    const inputRef = useRef<HTMLInputElement>(null)
    const closeRef = useRef(onClose)
    closeRef.current = onClose

    useLayoutEffect(() => {
        const box = boxRef.current
        if (!box) return
        const { width, height } = box.getBoundingClientRect()
        box.style.left = `${Math.max(EDGE_MARGIN_PX, Math.min(x, window.innerWidth - width - EDGE_MARGIN_PX))}px`
        box.style.top = `${Math.max(EDGE_MARGIN_PX, Math.min(y, window.innerHeight - height - EDGE_MARGIN_PX))}px`
        inputRef.current?.focus()
        inputRef.current?.select()
    }, [x, y])

    useEffect(() => {
        const onPointerDown = (event: PointerEvent): void => {
            if (boxRef.current && !boxRef.current.contains(event.target as Node)) closeRef.current()
        }
        // Capture phase: Esc must not reach the page (the Map would go back) or a terminal behind it.
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            closeRef.current()
        }
        window.addEventListener('pointerdown', onPointerDown, true)
        window.addEventListener('keydown', onKeyDown, true)
        return () => {
            window.removeEventListener('pointerdown', onPointerDown, true)
            window.removeEventListener('keydown', onKeyDown, true)
        }
    }, [])

    const save = async (): Promise<void> => {
        const next = value.trim()
        if (!next || next === name) {
            onClose()
            return
        }
        if (await onSave(next)) onClose()
        else setFailed(true)
    }

    return createPortal(
        <div
            ref={boxRef}
            role="dialog"
            aria-label="Rename session"
            data-page-rename
            className="fixed w-64 bg-[#1e1e20] border border-white/10 rounded shadow-xl p-2"
            style={{ top: y, left: x, zIndex: MENU_Z_INDEX }}
        >
            <input
                ref={inputRef}
                value={value}
                onChange={event => {
                    setValue(event.target.value)
                    setFailed(false)
                }}
                onKeyDown={event => {
                    // Korean input: Enter that ends a composition is not a save
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                        event.preventDefault()
                        void save()
                    }
                }}
                aria-label="Session name"
                data-page-rename-input
                className="w-full bg-black/30 border border-white/10 rounded px-2 py-1 text-xs text-gray-100 outline-none focus:border-blue-500"
            />
            <div className="mt-1 text-[10.5px] text-gray-500">
                {failed ? <span className="text-red-300">Could not rename — the session may be gone</span> : 'Enter to save · Esc to cancel'}
            </div>
        </div>,
        document.body
    )
}
