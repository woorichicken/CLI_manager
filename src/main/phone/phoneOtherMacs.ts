import type { PhoneOtherMac } from '../../shared/phone'
import type { PhoneMacItem } from '../../shared/types'
import { catalogRowState, cannotReachWords, refusalLabel, type HostReachView } from '../../shared/hostCatalog'
import { isSessionWorkRole } from '../../shared/sessionLabels'
import { mergedForest, type MergedForest } from '../../renderer/src/utils/otherMacs'
import type { ForestEntry } from '../../renderer/src/utils/relatedSessions'

/** The address a tap opens, or why there is none: only one the person's own Mac order has switched on (decision 0024). */
export function phoneAddressOf(host: Pick<HostReachView, 'name' | 'phoneUrl'>, macs: readonly PhoneMacItem[]): { url: string } | { url: null; why: string } {
    if (host.phoneUrl === undefined) return { url: null, why: `Update CLI Manager on ${host.name} to open its sessions from here.` }
    if (host.phoneUrl === '') return { url: null, why: `Turn on Phone in Settings on ${host.name} to open its sessions from here.` }
    const item = macs.find((mac) => mac.url === host.phoneUrl)
    if (!item?.enabled) return { url: null, why: `${host.name} is not in this Mac's Mac order (Settings › Phone).` }
    return { url: item.url }
}

/** The other Macs' list rows for the phone: the sidebar's groups, with where a tap goes. */
export function phoneOtherMacs<E extends ForestEntry>(input: {
    hosts: readonly HostReachView[]
    forest: MergedForest<E>
    macs: readonly PhoneMacItem[]
    maskLine: (line: string) => string
}): PhoneOtherMac[] {
    const flat = mergedForest([], [], input.hosts)
    const treeOf = new Map(input.forest.macs.map((group) => [group.host.hostId, group.rows]))
    const listOf = new Map(flat.macs.map((group) => [group.host.hostId, group.rows]))
    const places = (rows: Array<{ id: string; depth: number }> | undefined): Array<{ id: string; depth: number }> => (rows ?? []).map(({ id, depth }) => ({ id, depth }))
    return input.hosts
        .filter((host) => host.rows.length > 0 || host.unreachable)
        .map((host) => {
            const address = phoneAddressOf(host, input.macs)
            return {
                id: host.hostId,
                name: host.name,
                unreachable: host.unreachable,
                note: host.unreachable ? cannotReachWords(host.name, host.asOf) : refusalLabel(host),
                url: address.url,
                ...(address.url === null ? { noUrl: address.why } : {}),
                sessions: host.rows.map((row) => ({
                    id: row.id,
                    name: row.name,
                    state: catalogRowState(row).state,
                    line: input.maskLine(row.lastLine),
                    ...(isSessionWorkRole(row.role) ? { workRole: row.role } : {})
                })),
                tree: places(treeOf.get(host.hostId)),
                list: places(listOf.get(host.hostId))
            }
        })
}
