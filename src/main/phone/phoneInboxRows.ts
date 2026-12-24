import type { PhoneInboxRequest, PhoneInboxResponse, PhoneOwnerMac, PhoneSentAnswer, PhoneUndeliveredAnswer } from '../../shared/phoneInbox'
import { canSendAnswerAgain, isItemClosed } from '../../shared/bots'
import type { HostReachView } from '../../shared/hostCatalog'
import type { OwnerMac } from '../../shared/sharedCrons'
import type { InboxRow } from '../../shared/sharedInbox'
import type { Checklist, PhoneMacItem } from '../../shared/types'
import type { PhoneBotAnswered, PhoneRefusal } from './phoneApi'
import { phoneAddressOf } from './phoneOtherMacs'

/** The Mac's bell, every Mac's requests in it (InboxStore and SharedInbox). */
export interface PhoneBell {
    rows(): InboxRow[]
    /** False: no such request. */
    markRead(id: string): boolean
    markAllRead(): void
    clearRead(): number
}

/** What the inbox routes answer from, unmasked: the routes mask it. */
export interface PhoneInboxDeps extends Omit<PhoneBell, 'rows'> {
    read(): PhoneInboxResponse
    sendAgain(checklistId: string, itemId: string, answerId: string | undefined): PhoneBotAnswered | PhoneRefusal
}

export interface PhoneInboxParts {
    bell: PhoneBell
    /** The names this Mac's sessions are shown by. */
    sessionNames(): ReadonlyMap<string, string>
    hosts(): HostReachView[]
    /** Settings › Phone «Mac order». */
    macs(): readonly PhoneMacItem[]
    checklists(): Checklist[]
    /** The bots this phone shows. */
    botNames(): string[]
    answer(input: { checklistId: string; itemId: string; askId?: string; text: string }): PhoneBotAnswered | PhoneRefusal
}

/** Another Mac as a row names it: its phone page when the person's Mac order has it on, by any of the names it is listed under. */
export function phoneOwnerMac(owner: OwnerMac, hosts: readonly HostReachView[], macs: readonly PhoneMacItem[]): PhoneOwnerMac {
    const addresses = hosts.filter((host) => owner.hostIds.includes(host.hostId) || host.hostId === `mac:${owner.id}`).map((host) => phoneAddressOf(host, macs))
    const address = addresses.find((entry) => entry.url !== null) ?? addresses[0] ?? { url: null, why: `This Mac does not know where ${owner.name}'s phone page is.` }
    return { id: owner.id, name: owner.name, reachable: owner.reachable, url: address.url, ...(address.url === null ? { why: address.why } : {}) }
}

/** The answers to `bots`' questions they are not known to have, the last given first. */
export function sentAnswers(checklists: readonly Checklist[], botNames: () => readonly string[]): PhoneSentAnswer[] {
    const open = checklists.flatMap((checklist) => checklist.items.flatMap((item, index) => {
        const wake = item.answer?.wake
        if (item.assignee?.kind !== 'bot' || !item.answer || isItemClosed(item) || (wake?.status !== 'failed' && wake?.status !== 'pending')) return []
        const state: PhoneSentAnswer['state'] = wake.status === 'pending' ? 'sending' : canSendAnswerAgain(item) ? 'undelivered' : 'unconfirmed'
        return [{
            at: item.answer.at,
            row: {
                ...(item.answer.id ? { answerId: item.answer.id } : {}), checklistId: checklist.id, checklistTitle: checklist.title, itemId: item.id, n: index + 1,
                bot: item.assignee.name, text: item.text, answer: item.answer.text, note: wake.note ?? null, state
            }
        }]
    }))
    if (open.length === 0) return []
    const shown = new Set(botNames())
    return open.filter(({ row }) => shown.has(row.bot)).sort((a, b) => b.at - a.at).map(({ row }) => row)
}

const withoutState = ({ state: _state, ...row }: PhoneSentAnswer): PhoneUndeliveredAnswer => row
const NOT_WAITING: PhoneRefusal = { refused: { status: 409, code: 'not_undelivered', message: 'This answer is not waiting to be sent again — it is on its way or has arrived.' } }

export function phoneInbox(parts: PhoneInboxParts): PhoneInboxDeps & { /** `PhoneSessionsResponse.needs` */ needs(): number } {
    const sent = (): PhoneSentAnswer[] => sentAnswers(parts.checklists(), parts.botNames)
    return {
        needs: () => parts.bell.rows().filter((row) => !row.readAt).length + sent().filter((row) => row.state === 'undelivered').length,
        read() {
            const rows = parts.bell.rows()
            const hosts = rows.some((row) => row.owner) ? parts.hosts() : []
            const macs = hosts.length > 0 ? parts.macs() : []
            const names = parts.sessionNames()
            const answers = sent()
            const pending = answers.filter((row) => row.state !== 'undelivered')
            return {
                requests: rows.map((row): PhoneInboxRequest => ({
                    id: row.id, mac: row.owner ? phoneOwnerMac(row.owner, hosts, macs) : null, sessionId: row.sessionId,
                    sessionName: names.get(row.sessionId) ?? row.sessionName ?? null, kind: row.kind, text: row.text,
                    ...(row.url ? { url: row.url } : {}), ...(row.linkHidden ? { linkHidden: true as const } : {}), at: row.at, ...(row.readAt ? { readAt: row.readAt } : {})
                })),
                undelivered: answers.filter((row) => row.state === 'undelivered').map(withoutState),
                ...(pending.length > 0 ? { pending } : {})
            }
        },
        markRead(id) {
            const row = parts.bell.rows().find((entry) => entry.id === id)
            return !!row && (row.readAt !== undefined || parts.bell.markRead(id))
        },
        markAllRead: () => parts.bell.markAllRead(),
        clearRead: () => parts.bell.clearRead(),
        sendAgain(checklistId, itemId, answerId) {
            const row = sent().find((entry) => entry.checklistId === checklistId && entry.itemId === itemId)
            if (row?.state !== 'undelivered' || row.answerId !== answerId) return NOT_WAITING
            return parts.answer({ checklistId, itemId, text: row.answer })
        }
    }
}
