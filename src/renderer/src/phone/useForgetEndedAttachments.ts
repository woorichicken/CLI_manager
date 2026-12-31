import { useEffect, useRef } from 'react'
import type { PhoneSession } from '../../../shared/phone'
import { forgetAttachments } from '../components/ChatView/attachmentStore'

export function useForgetEndedAttachments(sessions: readonly PhoneSession[] | undefined): void {
    const listed = useRef<ReadonlySet<string>>(new Set())
    useEffect(() => {
        if (!sessions) return
        const now = new Set(sessions.map((session) => session.id))
        for (const id of listed.current) if (!now.has(id)) forgetAttachments(id)
        listed.current = now
    }, [sessions])
}
