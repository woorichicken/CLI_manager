import { cutText } from '../../../../shared/cutText'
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
    screen_behind: 'its screen cannot be read now — look in its Terminal',
    failed: 'typing failed'
}

const reasonLabel = (reason: NonNullable<NoticeSessionView['reason']>): string => {
    if (reason === 'other_mac') return 'its Mac types it'
    if (reason === 'not_shown_there') return 'not listed on its Mac — turn on Settings › Remote hosts › Sessions from other Macs there'
    return reason === 'shell' ? 'shell' : NOTICE_WAIT_LABELS[reason]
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
    if (mac.state === 'api_off_here') return `${mac.name}: not sent — this Mac's Control API is off (Settings › Agents)`
    if (mac.state === 'api_off_there') return `${mac.name}: not sent — its Control API is off (Settings › Agents there)`
    if (mac.state === 'needs_update') return `Update CLI Manager on ${mac.name} to send this reply request`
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
            return `Left in input box${when}`
        case 'unknown':
            return `Submission unconfirmed · Check input box${when}`
        case 'skipped':
            return 'Skipped · shell session'
        case 'pending':
            if (!noticeActive) return 'Not sent · ended first'
            return row.reason ? `Waiting · ${reasonLabel(row.reason)}` : 'Waiting'
    }
}

export function releaseStateLabel(release: NonNullable<NoticeSessionView['release']>): string {
    if (release.state === 'sent') return `Release sent · ${formatNoticeTime(release.at)}`
    if (release.state === 'left') return `Release left in input box · ${formatNoticeTime(release.at)}`
    if (release.state === 'unknown') return `Release unconfirmed · Check input box · ${formatNoticeTime(release.at)}`
    return `Release waiting · ${release.reason ? NOTICE_WAIT_LABELS[release.reason] : ''}`
}

/** «Copy for agent»: what the notice says, who it is for and until when, and how an agent changes or ends it. */
export function noticeForAgent(notice: NoticeView): string {
    const chosen = (notice.target.sessionIds ?? []).map((id) => `- ${notice.sessions.find((row) => row.sessionId === id)?.name ?? 'closed session'} (climanager://session/${id.slice(0, 8)})`)
    const until = notice.status === 'released' ? 'released' : notice.until === null ? 'until released' : notice.status === 'expired' ? `ended ${notice.until}` : `${notice.until}, that day included`
    return [
        `Session notice in CLI Manager${notice.from ? `, made on ${notice.from}` : ''}:`,
        '',
        notice.text,
        '',
        ...(notice.requestReply && notice.status === 'active' ? ['Reply requested after the current task.'] : []),
        `For: ${notice.targetLabel}`,
        ...chosen,
        `Until: ${until}`,
        `Notice id: ${notice.id}`,
        ...(notice.status === 'active'
            ? [
                  '',
                  `Change it over the Control API (address and token in ~/.climanager/control-api.json): PATCH /v1/notices/${notice.id} with any of text, to, until, days, untilReleased. A session that already has it is not told again.`,
                  `End it: clim notice release ${notice.id}`
              ]
            : [])
    ].join('\n')
}

/** How many days from today (1 = today) a notice ending on `until` still runs. */
export function daysLeft(until: string, now = new Date()): number {
    const [year, month, day] = until.split('-').map(Number)
    return Math.round((new Date(year, month - 1, day).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000) + 1
}

const TITLE_LIMIT = 160

export function noticeParts(text: string): { title: string; body: string } {
    const markerLength = text.match(/^[ \t]*(?:\d+|[a-z가-힣])[.)](?=\s)/iu)?.[0].length ?? 0
    const firstWord = text.slice(markerLength).search(/[\p{L}\p{N}]/u)
    const start = firstWord < 0 ? 0 : markerLength + firstWord
    const line = text.slice(start).split(/[\r\n]/, 1)[0]
    const first = line.match(/^.*?(?:[.!?]+(?=\s|$)|[。！？])/u)?.[0] ?? line
    let title = text.slice(0, start + first.length).trimEnd()
    if (title.length > TITLE_LIMIT) {
        const space = title.slice(0, TITLE_LIMIT + 1).search(/\s\S*$/u)
        title = space > 0 ? title.slice(0, space).trimEnd() : cutText(title, TITLE_LIMIT)
    }
    return { title, body: text.slice(title.length) }
}

export const waitingForNotice = (row: NoticeSessionView): boolean => row.state === 'pending'

/** Typed once and never again: it is in the input box, or nobody saw it go. */
export const needsCheck = (row: NoticeSessionView): boolean => row.state === 'left' || row.state === 'unknown'
