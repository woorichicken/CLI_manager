import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BotDetails, BotView } from '../../../../shared/bots'
import { botOfCron, type CronState, type CronView } from '../../../../shared/autocron'
import type { BotCronView, RemoteBotDetails, RemoteBotHost } from '../../../../shared/remoteBots'
import type { LoopProject } from '../../../../shared/types'
import type { BotWebhookState } from '../../../../shared/botWebhooks'
import { botItemsOf } from '../../../../shared/botItems'
import { useChecklists } from '../../hooks/useChecklists'
import { useRemoteBotItems } from '../../hooks/useRemoteBotItems'
import { reloadRemoteBots } from '../../hooks/useRemoteBots'
import type { BotsPageTarget } from '../../utils/botsPageRequest'
import type { BotScreenBot } from './BotDetail'

/** The screen reads this Mac's jobs again this often while it is in front (main sends cron-state to the Loop tab only). */
export const BOT_SCREEN_CRONS_REFRESH_MS = 5_000

const cronListeners = new Set<() => void>()

/** Read this Mac's jobs again now — after Run now, Pause, Resume or a save on the bot screen. */
export function reloadLocalCrons(): void {
    for (const listener of cronListeners) listener()
}

/**
 * This Mac's Autocron jobs while the screen is in front: read when it comes to the front, every few seconds, after an
 * action (reloadLocalCrons), and from cron-state when main sends it (only while the Loop tab is in front — decision of
 * fb-1204). Nothing while it is behind.
 */
export function useLocalCrons(active: boolean): CronView[] | null {
    const [crons, setCrons] = useState<CronView[] | null>(null)
    useEffect(() => {
        if (!active) return
        let cancelled = false
        const read = (): void => {
            window.api.listCrons().then((result) => {
                if (!cancelled && result.success && result.data) setCrons(result.data.crons)
            }).catch(() => {})
        }
        read()
        cronListeners.add(read)
        const timer = setInterval(read, BOT_SCREEN_CRONS_REFRESH_MS)
        const off = window.api.onCronState((state: CronState) => setCrons(state.crons))
        return () => {
            cancelled = true
            cronListeners.delete(read)
            clearInterval(timer)
            off()
        }
    }, [active])
    return crons
}

/** This Mac's loops, for the form of a job that types into one: read each time the screen comes to the front. */
export function useLoopProjects(active: boolean): LoopProject[] {
    const [projects, setProjects] = useState<LoopProject[]>([])
    useEffect(() => {
        if (!active) return undefined
        let alive = true
        window.api.listLoops().then((result) => {
            if (alive && result.success && result.data) setProjects(result.data.projects)
        }).catch(() => {})
        return () => {
            alive = false
        }
    }, [active])
    return projects
}

const webhookListeners = new Set<() => void>()

/** Read this Mac's webhooks again now — a replaced bot folder sends no change. */
function reloadLocalWebhooks(): void {
    for (const listener of webhookListeners) listener()
}

/** This Mac's webhooks while the screen is in front: read as it comes to the front, on every change, and with the bot (Refresh, window focus). */
function useLocalWebhooks(active: boolean): { state: BotWebhookState | null; problem: string | null } {
    const [read, setRead] = useState<{ state: BotWebhookState | null; problem: string | null }>({ state: null, problem: null })
    useEffect(() => {
        if (!active) return
        let latest = 0
        const refresh = (): void => {
            const asked = ++latest
            window.api.getBotWebhooks()
                .then((state) => { if (asked === latest) setRead({ state, problem: null }) })
                .catch(() => { if (asked === latest) setRead({ state: null, problem: 'Could not read the webhooks.' }) })
        }
        refresh()
        webhookListeners.add(refresh)
        const off = window.api.onBotWebhooksChanged(refresh)
        return () => {
            latest = -1
            webhookListeners.delete(refresh)
            off()
        }
    }, [active])
    return read
}

/** The jobs of `name`: those that wake it, and those put under it. */
export function cronsOfBot(crons: readonly CronView[] | null, name: string): BotCronView[] | null {
    return crons ? crons.filter((cron) => botOfCron(cron) === name) : null
}

interface BotScreenData {
    bot: BotScreenBot | null
    /** Reads the picked bot again — its home's text, and another Mac's jobs. */
    refresh: () => Promise<void>
}

/**
 * The picked bot as the screen shows it. This Mac's: the bots folder's row, `bot-details` (SOUL · MEMORY · command),
 * this Mac's jobs, checklists and webhooks. Another Mac's: its row from the hosts' list and one read of that Mac's API when it is
 * picked (or Refresh) — `remote-bot-details` — and its items while it stays picked.
 */
export function useBotScreen(target: BotsPageTarget | null, active: boolean, bots: BotView[] | null, hosts: RemoteBotHost[], reloadBots: () => void): BotScreenData {
    const crons = useLocalCrons(active)
    const checklists = useChecklists()
    const webhooks = useLocalWebhooks(active)
    const remote = target?.hostId ? { hostId: target.hostId, name: target.name } : null
    const remoteItems = useRemoteBotItems(active ? remote : null)
    const [localDetails, setLocalDetails] = useState<{ name: string; details: BotDetails | null; problem: string | null } | null>(null)
    const [remoteDetails, setRemoteDetails] = useState<{ key: string; read: RemoteBotDetails } | null>(null)
    const key = target ? (target.hostId ? `${target.hostId}/${target.name}` : target.name) : null
    const keyRef = useRef(key)
    keyRef.current = key

    const refresh = useCallback(async (): Promise<void> => {
        if (!target || !key) return
        const asked = key
        if (target.hostId) {
            reloadRemoteBots()
            await window.api.remoteBotDetails(target.hostId, target.name).then((read) => {
                if (keyRef.current === asked) setRemoteDetails({ key: asked, read })
            }).catch(() => {})
            return
        }
        reloadBots()
        reloadLocalWebhooks()
        await window.api.botDetails(target.name).then((answer) => {
            if (keyRef.current !== asked) return
            setLocalDetails(answer.ok ? { name: target.name, details: answer.details, problem: null } : { name: target.name, details: null, problem: answer.message })
        }).catch(() => {})
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key])

    useEffect(() => {
        if (!active || !key) return
        const read = (): void => void refresh()
        read()
        window.addEventListener('focus', read)
        return () => window.removeEventListener('focus', read)
    }, [active, key, refresh])

    const bot = useMemo<BotScreenBot | null>(() => {
        if (!target || !key) return null
        if (target.hostId) {
            const host = hosts.find((entry) => entry.hostId === target.hostId)
            const row = host?.bots.find((entry) => entry.name === target.name)
            const read = remoteDetails?.key === key ? remoteDetails.read : null
            return {
                key,
                name: target.name,
                displayName: row?.displayName,
                picture: row?.picture,
                host: host ?? { hostId: target.hostId, hostName: 'another Mac', host: '', bots: [], problem: 'no longer on in Settings › Remote hosts' },
                sessionId: row?.sessionId ?? null,
                awake: Boolean(row?.sessionId),
                openItems: row?.openItems ?? 0,
                needsYou: row?.needsYou ?? 0,
                memory: read?.memory ?? null,
                memoryProblem: read ? read.problems.memory ?? (read.memory ? null : read.problems.details ?? null) : 'Reading…',
                details: read?.details ?? null,
                detailsProblem: read?.problems.details ?? null,
                crons: read ? read.crons : null,
                cronsProblem: read?.problems.crons ?? null,
                items: remoteItems.list ? remoteItems.list.items : null,
                itemsProblem: remoteItems.list?.problem ?? null,
                webhooks: read?.webhooks ?? null,
                webhooksProblem: read?.problems.webhooks ?? null
            }
        }
        const row = (bots ?? []).find((entry) => entry.name === target.name)
        const read = localDetails?.name === target.name ? localDetails : null
        return {
            key,
            name: target.name,
            displayName: row?.displayName,
            picture: row?.picture,
            awake: Boolean(row?.sessionId),
            openItems: row?.openItems ?? 0,
            needsYou: row?.needsYou ?? 0,
            memory: row?.memory ?? null,
            memoryProblem: row && !row.memory ? 'MEMORY.md could not be read (a link in the home?)' : null,
            details: read?.details ?? null,
            detailsProblem: read?.problem ?? null,
            crons: cronsOfBot(crons, target.name),
            cronsProblem: null,
            items: botItemsOf(checklists, target.name),
            itemsProblem: null,
            webhooks: webhooks.state && { ...webhooks.state, hooks: webhooks.state.hooks.filter((hook) => hook.bot === target.name) },
            webhooksProblem: webhooks.problem,
            webhookPort: webhooks.state?.port
        }
    }, [target, key, hosts, remoteDetails, remoteItems.list, bots, localDetails, crons, checklists, webhooks])

    return { bot, refresh }
}
