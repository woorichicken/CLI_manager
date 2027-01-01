import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ListRow } from '../ui'
import { Bot } from 'lucide-react'
import type { Workspace } from '../../../../shared/types'
import { remoteBotKey, type BotCronView, type RemoteBotHost, type RemoteBotView } from '../../../../shared/remoteBots'
import { usePageTabFocus } from '../../hooks/usePageTabFocus'
import { usePageTabEscape } from '../../hooks/usePageTabEscape'
import { useBots } from '../../hooks/useBots'
import { reloadRemoteBots, useRemoteBots } from '../../hooks/useRemoteBots'
import { useRemoteBotConnection } from '../../hooks/useRemoteBotConnection'
import { setSessionViewMode } from '../../hooks/useSessionViewMode'
import { alsoOnWords, unreadOf } from '../../utils/bots'
import { noteScreenChoice, screenChoiceCount } from '../../utils/screenChoice'
import { BOTS_PAGE_REQUEST_EVENT, botsPageKey, takeBotsPageRequest, type BotsPageSection, type BotsPageTarget } from '../../utils/botsPageRequest'
import { botTitle } from '../../../../shared/bots'
import type { BotFaceInfo } from '../../hooks/useBotFaces'
import { BotFace, botFaceTitle } from '../BotFace'
import { RemoteHostMark } from '../RemoteHostMark'
import type { CronView } from '../../../../shared/autocron'
import type { OwnerMac } from '../../../../shared/sharedCrons'
import { showCronRuns } from '../LoopDashboard/loopPageActive'
import { ownerCronKey, useSharedCrons } from '../../hooks/useSharedCrons'
import { CronForm, type CronFormDefaults } from '../LoopDashboard/AutocronPanel'
import { BotDetail, type BotScreenActions } from './BotDetail'
import type { BotCronAction } from './BotCronSection'
import { cronsOfBot, reloadLocalCrons, useBotScreen, useLocalCrons, useLoopProjects } from './useBotScreen'

interface BotsPageProps {
    /** In front of the sessions; behind, the page reads nothing. */
    active: boolean
    workspaces: Workspace[]
    onShowSession: (sessionId: string) => void
    onBack: () => void
}

/** The line a new wake job starts with: the bot looks at its own items — it can be changed before saving. */
export function wakeJobPrompt(name: string): string {
    return `Look at your open items (clim items --bot ${name}) and work on the next one.`
}

function RemoteBotListRow({ host, bot, alsoOn, selected, onPick }: { host: RemoteBotHost; bot: RemoteBotView; alsoOn?: string; selected: boolean; onPick: () => void }): React.ReactElement {
    const connection = useRemoteBotConnection(host, bot.sessionId)
    return (
        <BotListRow
            testKey={remoteBotKey(host.hostId, bot.name)}
            bot={{ ...bot, hostId: host.hostId, hostName: host.hostName }}
            mark={<RemoteHostMark host={host.host} label={host.hostName} connection={connection} compact />}
            awake={bot.sessionId !== null}
            needsYou={bot.needsYou}
            unread={unreadOf(bot)}
            alsoOn={alsoOn}
            selected={selected}
            onPick={onPick}
        />
    )
}

function BotListRow({ bot, sub, alsoOn, mark, awake, needsYou, unread, selected, onPick, testKey }: { bot: BotFaceInfo; sub?: string; alsoOn?: string; mark?: React.ReactNode; awake: boolean; needsYou: number; unread: number; selected: boolean; onPick: () => void; testKey: string }): React.ReactElement {
    return (
        <ListRow
            selected={selected}
            leading={<BotFace bot={bot} size={18} awake={awake} />}
            className={`px-3 rounded transition-colors ${alsoOn ? '!h-[52px]' : ''}`}
            onClick={onPick}
            title={botFaceTitle(bot)}
            data-bots-page-row={testKey}
            aria-current={selected ? 'true' : undefined}
            aria-pressed={undefined}
        >
            <span className="flex-1 min-w-0">
                <span className={`block truncate ${alsoOn ? 'leading-5' : ''}`}>{botTitle(bot)}</span>
                {alsoOn && <span className="block truncate text-ds-meta text-gray-500" title={alsoOn} data-bots-page-also-on>{alsoOn}</span>}
            </span>
            {mark}
            {sub && <span className="shrink-0 text-ds-meta text-gray-500 truncate max-w-[90px]">{sub}</span>}
            {unread > 0 && <span className="shrink-0 text-ds-meta text-amber-300 tabular-nums" title={`${unread} waiting for you`}>{unread}</span>}
            {unread <= 0 && needsYou > 0 && <span className="shrink-0 text-ds-meta text-ds-ink-2 tabular-nums" title={`${needsYou} read, not answered`}>{needsYou}</span>}
        </ListRow>
    )
}

/**
 * The bot screen (app tab `app:bots`, decision 0027 2026-12-22): every bot — this Mac's and other Macs' — down the left;
 * the picked one on the right with what a wake starts, its notes, its items, its Autocron jobs and its
 * webhooks. The sidebar's Bots section stays where a bot is talked to; this is where one is looked after.
 */
export function BotsPage({ active, workspaces, onShowSession, onBack }: BotsPageProps): React.ReactElement {
    const root = useRef<HTMLDivElement>(null)
    usePageTabFocus(root, active)
    usePageTabEscape(root, active, onBack)
    return (
        <div
            ref={root}
            tabIndex={-1}
            data-bots-page
            data-active={active ? 'true' : undefined}
            aria-hidden={!active}
            className={`absolute inset-0 z-[60] flex overflow-hidden bg-ds-page outline-none ${active ? '' : 'invisible pointer-events-none'}`}
        >
            <BotsBody active={active} workspaces={workspaces} onShowSession={onShowSession} />
        </div>
    )
}

function BotsBody({ active, workspaces, onShowSession }: Omit<BotsPageProps, 'onBack'>): React.ReactElement {
    const { bots, root, reload } = useBots(active)
    const hosts = useRemoteBots(active)
    const allCrons = useLocalCrons(active)
    const { macs: otherMacs } = useSharedCrons(active)
    const loops = useLoopProjects(active)
    // a row's request that opened the tab is taken as the page is first drawn — before «the first bot» is picked
    const [first] = useState(() => takeBotsPageRequest())
    const [target, setTarget] = useState<BotsPageTarget | null>(first?.target ?? null)
    const [section, setSection] = useState<{ name: BotsPageSection; at: number } | null>(first ? { name: first.section, at: Date.now() } : null)
    const [editing, setEditing] = useState<{ cron?: CronView; defaults?: CronFormDefaults; there?: { mac: OwnerMac; rev?: string } } | null>(null)
    const [pendingTalk, setPendingTalk] = useState<{ sessionId: string; choice: number } | null>(null)
    // only the last Edit or New pressed on the bot in view opens a form
    const editAsked = useRef(0)
    const [notRun, setNotRun] = useState<{ cronId: string; message: string } | null>(null)
    useEffect(() => {
        editAsked.current++
        setNotRun(null)
    }, [target])
    const { bot, refresh } = useBotScreen(target, active, bots, hosts, reload)

    // a row's «Bot settings…» / «View memory…»: the bot it named, the part it asked for
    useEffect(() => {
        const take = (): void => {
            const request = takeBotsPageRequest()
            if (!request) return
            setTarget(request.target)
            setEditing(null)
            setSection({ name: request.section, at: Date.now() })
        }
        window.addEventListener(BOTS_PAGE_REQUEST_EVENT, take)
        return () => window.removeEventListener(BOTS_PAGE_REQUEST_EVENT, take)
    }, [])

    // nothing picked yet: the first bot
    useEffect(() => {
        if (target) return
        const first = bots?.[0]
        if (first) setTarget({ name: first.name })
        else {
            const host = hosts.find((entry) => entry.bots.length > 0)
            if (host) setTarget({ hostId: host.hostId, name: host.bots[0].name })
        }
    }, [target, bots, hosts])

    // Talk opened a session that the window lists a moment later: shown unless the person went on to something else
    useEffect(() => {
        if (!pendingTalk) return
        const { sessionId, choice } = pendingTalk
        if (screenChoiceCount() !== choice) {
            setPendingTalk(null)
            return
        }
        if (!workspaces.some((workspace) => (workspace.sessions ?? []).some((session) => session.id === sessionId))) return
        setPendingTalk(null)
        setSessionViewMode(sessionId, 'chat')
        onShowSession(sessionId)
    }, [pendingTalk, workspaces, onShowSession])

    const actions = useMemo<BotScreenActions | null>(() => {
        if (!target) return null
        const remote = target.hostId
        const newCronFor = (task: 'prompt' | 'tidy'): CronFormDefaults => task === 'tidy'
            ? { name: `Tidy ${target.name}'s memory`, mode: 'bot', bot: target.name, task: 'tidy' }
            : { name: `Wake ${target.name}`, mode: 'bot', bot: target.name, task: 'prompt', prompt: wakeJobPrompt(target.name) }
        const mac = remote ? otherMacs.find((entry) => entry.hostIds.includes(remote) && entry.reachable && !entry.older) : undefined
        const cronAction = async (cron: BotCronView, action: BotCronAction): Promise<string | null> => {
            if (remote) {
                const result = await window.api.remoteBotCron(remote, cron.id, action)
                void refresh()
                return result.ok ? null : result.message
            }
            const result = action === 'run' ? await window.api.runCron(cron.id) : await window.api.updateCron(cron.id, { enabled: action === 'resume' })
            reloadLocalCrons()
            return result.success ? null : result.error ?? 'Could not do that.'
        }
        return {
            onTalk: async () => {
                noteScreenChoice()
                const choice = screenChoiceCount()
                const result = remote ? await window.api.openRemoteBot(remote, target.name) : await window.api.openBot(target.name)
                if (!result.ok) return result.message
                if (remote) reloadRemoteBots()
                if (screenChoiceCount() === choice) setPendingTalk({ sessionId: result.sessionId, choice })
                return null
            },
            onWake: async (prompt) => {
                if (remote) {
                    const result = await window.api.wakeRemoteBot(remote, target.name, prompt)
                    void refresh()
                    return result.ok ? { ok: true, message: result.message ?? 'Woken.' } : { ok: false, message: result.message }
                }
                const result = await window.api.wakeBot(target.name, prompt)
                return result.ok ? { ok: true, message: result.note ?? `Woke ${target.name} (${result.status}).` } : { ok: false, message: result.message }
            },
            onUndo: async () => {
                const result = remote ? await window.api.undoRemoteBotMemoryTidy(remote, target.name) : await window.api.undoBotMemoryTidy(target.name)
                void refresh()
                if (!result.ok) return result.message
                return 'lines' in result ? `Undone — ${result.lines} lines.` : result.message ?? 'Undone.'
            },
            onCronAction: cronAction,
            onAllRuns: remote && !mac ? undefined : (cron) => showCronRuns(mac ? ownerCronKey(mac.id, cron.id) : cron.id),
            ...(remote ? {} : {
                // read as Edit is pressed: a form without the job would save a new one
                onEditCron: async (cron: BotCronView) => {
                    const asked = ++editAsked.current
                    const read = await window.api.listCrons().catch(() => null)
                    if (asked !== editAsked.current) return null
                    if (!read?.success || !read.data) return 'The job could not be read. Press Edit again.'
                    const job = read.data.crons.find((entry) => entry.id === cron.id)
                    if (!job) return 'This job was deleted meanwhile.'
                    setEditing({ cron: job })
                    return null
                },
                onNewCron: (task: 'prompt' | 'tidy') => {
                    editAsked.current++
                    setEditing({ defaults: newCronFor(task) })
                },
                onRevealHome: () => { if (bot?.details?.home) void window.api.revealInFinder(bot.details.home) },
                onOpenFile: (file: string) => { if (bot?.details?.home) void window.api.openChatPath(`${bot.details.home}/${file}`) }
            }),
            ...(mac ? {
                // the job is read whole from its Mac first: what is shown here is cut
                onEditCron: async (cron: BotCronView) => {
                    const asked = ++editAsked.current
                    const answer = await window.api.getOwnerCron(mac.id, cron.id)
                    if (asked !== editAsked.current) return null
                    if (!answer.ok) return answer.message
                    setEditing({ cron: answer.value.cron, there: { mac, rev: answer.value.rev } })
                    return null
                },
                onNewCron: (task: 'prompt' | 'tidy') => {
                    editAsked.current++
                    setEditing({ defaults: newCronFor(task), there: { mac } })
                }
            } : {}),
            onSaveText: (file, text, revision) => remote
                ? window.api.saveRemoteBotText(remote, target.name, file, text, revision)
                : window.api.saveBotText(target.name, file, text, revision),
            onSaveCommand: (command, revision) => remote
                ? window.api.saveRemoteBotCommand(remote, target.name, command, revision)
                : window.api.saveBotCommand(target.name, command, revision),
            onSaveProfile: async (change) => {
                const saved = await (remote ? window.api.saveRemoteBotProfile(remote, target.name, change) : window.api.saveBotProfile(target.name, change))
                if (saved.ok) {
                    if (remote) reloadRemoteBots()
                    else reload()
                    void refresh()
                }
                return saved
            },
            onRefresh: refresh
        }
    }, [target, refresh, reload, bot?.details?.home, otherMacs])

    const selectedKey = target ? botsPageKey(target) : null
    const pick = (next: BotsPageTarget): void => {
        const isAnotherBot = botsPageKey(next) !== selectedKey
        if (isAnotherBot) noteScreenChoice()
        setTarget(next)
        setEditing(null)
        setSection(null)
    }
    const isFormOpen = editing !== null && target !== null && (!target.hostId || Boolean(editing.there))
    const remoteHosts = hosts.filter((host: RemoteBotHost) => host.bots.length > 0 || host.problem)

    return (
        <>
            <div className="w-44 lg:w-56 shrink-0 border-r border-white/10 bg-black/30 flex flex-col overflow-hidden" data-bots-page-list>
                <div className="flex-1 overflow-y-auto p-2 space-y-3">
                    <div>
                        <p className="px-3 pb-1 text-ds-meta uppercase tracking-wide text-gray-500">This Mac</p>
                        {bots === null && <p className="px-3 text-ds-control text-gray-600">Reading…</p>}
                        {bots?.length === 0 && <p className="px-3 text-ds-control text-gray-500" title={root || undefined}>None yet — «+ New bot» in the sidebar makes one.</p>}
                        {(bots ?? []).map((entry) => (
                            <BotListRow
                                key={entry.name}
                                testKey={entry.name}
                                bot={{ ...entry, hostId: null }}
                                awake={entry.sessionId !== null}
                                needsYou={entry.needsYou}
                                unread={unreadOf(entry)}
                                alsoOn={alsoOnWords(entry.name, null, bots, hosts)}
                                selected={selectedKey === entry.name}
                                sub={(() => {
                                    const count = cronsOfBot(allCrons, entry.name)?.length ?? 0
                                    return count > 0 ? `${count} job${count === 1 ? '' : 's'}` : undefined
                                })()}
                                onPick={() => pick({ name: entry.name })}
                            />
                        ))}
                    </div>
                    {remoteHosts.map((host) => (
                        <div key={host.hostId} data-bots-page-host={host.hostId}>
                            <p className="px-3 pb-1 text-ds-meta uppercase tracking-wide text-gray-500 truncate" title={host.problem ?? undefined}>{host.hostName}</p>
                            {host.problem && <p className="px-3 pb-1 text-ds-meta text-gray-500 truncate" title={host.problem}>{host.problem}</p>}
                            {host.bots.map((entry) => {
                                const rowKey = remoteBotKey(host.hostId, entry.name)
                                return (
                                    <RemoteBotListRow
                                        key={rowKey}
                                        host={host}
                                        bot={entry}
                                        alsoOn={alsoOnWords(entry.name, host.hostId, bots, hosts)}
                                        selected={selectedKey === rowKey}
                                        onPick={() => pick({ hostId: host.hostId, name: entry.name })}
                                    />
                                )
                            })}
                        </div>
                    ))}
                </div>
            </div>
            <div className="flex-1 min-w-0 flex flex-col">
                {/* kept under the form: what was being written there is still there after it */}
                {bot && actions && (
                    <div className={isFormOpen ? 'hidden' : 'contents'}>
                        <BotDetail key={bot.key} bot={bot} active={active && !isFormOpen} actions={actions} section={section} cronMessage={notRun} />
                    </div>
                )}
                {editing && isFormOpen ? (
                    <CronForm
                        key={editing.cron?.id ?? 'new'}
                        initial={editing.cron}
                        owner={editing.there}
                        defaults={editing.defaults}
                        loopProjects={loops}
                        onCancel={() => setEditing(null)}
                        onSaved={(cron, runNow, there) => {
                            setEditing(null)
                            if (there) {
                                setNotRun(there.problem ? { cronId: cron.id, message: there.problem } : null)
                                void refresh()
                            } else {
                                reloadLocalCrons()
                                if (runNow) void window.api.runCron(cron.id).then(reloadLocalCrons)
                            }
                            setSection({ name: 'crons', at: Date.now() })
                        }}
                    />
                ) : !(bot && actions) && (
                    <div className="flex-1 flex flex-col items-center justify-center gap-2 text-center px-6" data-bots-page-empty>
                        <Bot size={32} className="text-gray-600" />
                        <p className="text-ds-label text-gray-400">No bot picked</p>
                        <p className="text-ds-control text-gray-600 max-w-xs">A bot is a folder with a SOUL.md and a MEMORY.md. Make one with «+ New bot» in the sidebar.</p>
                    </div>
                )}
            </div>
        </>
    )
}
