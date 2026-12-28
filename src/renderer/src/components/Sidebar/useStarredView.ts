import { useCallback, useState } from 'react'
import type { TerminalSession, Workspace } from '../../../../shared/types'
import { conversationOf, isSameConversation, type StarredMessage } from '../../../../shared/stars'
import { goToStar, showStarWindow, startPicking, useStarredMessages, useStarWindow } from '../../utils/starred'
import { switchSessionView } from '../../utils/sessionViewSwitch'

/** Kept while the sidebar is closed; a restart opens on the sessions. */
let openThisRun = false

export interface StarredRow {
    star: StarredMessage
    /** the open session that holds the conversation now */
    session?: TerminalSession
    workspace?: Workspace
}

export function useStarredView({ workspaces, viewedSessionId, onSelect }: {
    workspaces: Workspace[]
    viewedSessionId: string | null
    onSelect: (workspace: Workspace, session: TerminalSession) => void
}) {
    const [open, setOpenState] = useState(openThisRun)
    const [openedId, setOpenedId] = useState<string | null>(null)
    const stars = useStarredMessages()
    const shown = useStarWindow()

    const setOpen = useCallback((next: boolean) => {
        openThisRun = next
        setOpenState(next)
    }, [])

    const rows: StarredRow[] = open ? withOpenSessions(stars, workspaces) : []
    const shownInSession = rows.find((row) => row.star.id === openedId && row.session?.id === viewedSessionId)
    const selectedId = shown?.star.id ?? shownInSession?.star.id ?? null

    const openRow = useCallback(async ({ star, session, workspace }: StarredRow): Promise<void> => {
        if (session && workspace) {
            setOpenedId(star.id)
            goToStar(session.id, star)
            switchSessionView(session.id, 'chat')
            onSelect(workspace, session)
            return
        }
        setOpenedId(null)
        const reach = await window.api.getStarReach(star.id)
        if (reach === null) return
        if (reach !== 'closed') return showStarWindow({ kind: 'kept', star, why: reach })
        const sessionMovedOn = workspaces.some((candidate) => candidate.sessions?.some((other) => other.id === star.sessionId))
        showStarWindow({ kind: 'reopen', star, sessionMovedOn })
    }, [onSelect, workspaces])

    const pickInChat = useCallback(({ star, session, workspace }: StarredRow): void => {
        if (!session || !workspace) return
        startPicking(star, session.id)
        switchSessionView(session.id, 'chat')
        onSelect(workspace, session)
    }, [onSelect])

    return { open, setOpen, rows, selectedId, openRow, pickInChat }
}

function withOpenSessions(stars: readonly StarredMessage[], workspaces: Workspace[]): StarredRow[] {
    const holders = new Map<string, { workspace: Workspace; session: TerminalSession }[]>()
    for (const workspace of workspaces) {
        for (const session of workspace.sessions ?? []) {
            const id = conversationOf(session)?.conversationId
            if (id) holders.set(id, [...(holders.get(id) ?? []), { workspace, session }])
        }
    }
    return stars.map((star) => {
        const open = holders.get(star.conversationId)?.filter(({ session }) => isSameConversation(conversationOf(session)!, star))
        return { star, ...(open?.find(({ session }) => session.id === star.sessionId) ?? open?.[0]) }
    })
}
