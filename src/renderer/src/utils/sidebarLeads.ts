import type { TerminalSession } from '../../../shared/types'
import type { MergedForest } from './otherMacs'
import type { SessionEntry } from './sessionNavigation'

export type BotsView = 'bots' | 'leads'
export type LeadEntry = SessionEntry & { below: number }

export function botsView(saved: string | null): BotsView {
    return saved === 'leads' ? 'leads' : 'bots'
}

export function waitingBadges(view: BotsView, bots: number, leads: number, folded = false) {
    return { bots: folded || view !== 'bots' ? bots : 0, leads: folded || view !== 'leads' ? leads : 0 }
}

export function sidebarLeads(
    entries: SessionEntry[],
    unlisted: ReadonlySet<string>,
    forest: MergedForest<SessionEntry>,
    isRemoteBot: (session: TerminalSession) => boolean
): LeadEntry[] {
    const below = new Map<string, number>()
    for (const rows of [forest.rows, ...forest.macs.map(mac => mac.rows)]) {
        const next: number[] = []
        for (let i = rows.length - 1; i >= 0; i--) {
            const { id, depth } = rows[i]
            while (next.length && rows[next[next.length - 1]].depth > depth) next.pop()
            below.set(id, (next[next.length - 1] ?? rows.length) - i - 1)
            next.push(i)
        }
    }
    return entries
        .filter(({ session }) => session.role === 'lead' && !unlisted.has(session.id) && !session.bot && !isRemoteBot(session))
        .map(entry => ({ ...entry, below: below.get(entry.session.id) ?? 0 }))
}
