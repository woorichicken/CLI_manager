import type { NoticeMacView, NoticeSessionView, NoticeView, NoticeWaitReason } from '../../../../shared/types'

/** Why a notice is not in a session yet, in the words the list shows. */
export const NOTICE_WAIT_LABELS: Record<NoticeWaitReason, string> = {
    working: 'agent is working',
    awaiting_input: 'a question is open',
    input_busy: 'text in the input box',
    starting: 'agent not ready yet',
    no_agent: 'agent not running',
    not_running: 'terminal not running',
    exited: 'shell exited',
    remote_disconnected: 'host not connected',
    failed: 'typing failed'
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** YYYY-MM-DD in this Mac's time zone — the same day the main process counts. */
export function todayKey(now = new Date()): string {
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** The last day of a notice running `days` days from today (1 = today). */
export function untilForDays(days: number, now = new Date()): string {
    return todayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days - 1))
}

/** The prefix main types before the text (NoticeStore.noticePrefix), for the form's preview. */
export function previewPrefix(until: string | null): string {
    return until === null ? '[Notice · until released]' : `[Notice · until ${until.slice(5)}]`
}

/** "14:05" today, "12-18 14:05" another day. */
export function formatNoticeTime(at: number, now = new Date()): string {
    const date = new Date(at)
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
    return todayKey(date) === todayKey(now) ? time : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`
}

export function noticeStatusLabel(notice: Pick<NoticeView, 'status' | 'until' | 'releasedAt'>): string {
    if (notice.status === 'released') return notice.releasedAt ? `Released ${formatNoticeTime(notice.releasedAt)}` : 'Released'
    if (notice.status === 'expired') return `Ended ${notice.until?.slice(5) ?? ''}`.trim()
    return notice.until === null ? 'Until released' : notice.until === todayKey() ? 'Today only' : `Until ${notice.until.slice(5)}`
}

export function noticeMacLabel(mac: NoticeMacView): string {
    if (mac.state === 'sent') return `${mac.name} has it`
    if (mac.state === 'older') return `${mac.name} runs an older app · typed from here`
    return `${mac.name} gets it when it answers`
}

/** One session's cell: what happened, and when or why. */
export function sessionStateLabel(row: NoticeSessionView, noticeActive: boolean): string {
    const when = row.at !== undefined ? ` · ${formatNoticeTime(row.at)}` : ''
    switch (row.state) {
        case 'read':
            return `Read${when}`
        case 'sent':
            return `Sent${when}`
        case 'left':
            return `Left in its input box${when}`
        case 'skipped':
            return 'Skipped · shell session'
        case 'pending':
            if (!noticeActive) return 'Not sent · ended first'
            return row.reason && row.reason !== 'shell' ? `Waiting · ${NOTICE_WAIT_LABELS[row.reason]}` : 'Waiting'
    }
}

export function releaseStateLabel(release: NonNullable<NoticeSessionView['release']>): string {
    if (release.state === 'sent') return `Release sent · ${formatNoticeTime(release.at)}`
    if (release.state === 'left') return `Release left in its input box · ${formatNoticeTime(release.at)}`
    return `Release waiting · ${release.reason ? NOTICE_WAIT_LABELS[release.reason] : ''}`
}
