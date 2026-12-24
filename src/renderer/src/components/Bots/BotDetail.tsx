import React, { useEffect, useRef, useState } from 'react'
import { FolderOpen, MessageSquare, RefreshCw, Sunrise, Undo2 } from 'lucide-react'
import { BOT_CONFIG_FILE, BOT_MEMORY_FILE, BOT_SOUL_FILE, type BotDetails, type BotProfileChange, type BotSaveResult, type BotTextName } from '../../../../shared/bots'
import type { BotWebhookList } from '../../../../shared/botWebhooks'
import type { BotMemoryView } from '../../../../shared/botMemoryTidy'
import type { BotCronView, RemoteBotHost } from '../../../../shared/remoteBots'
import type { RemoteConnectionState } from '../../../../shared/remoteSession'
import type { BotItemView } from '../../../../shared/botItems'
import { botItemSections } from '../../../../shared/botItems'
import { tidiedWords, wakePromptProblem } from '../../utils/bots'
import { keptDrafts } from '../../utils/keptDrafts'
import type { BotsPageSection } from '../../utils/botsPageRequest'
import { useRemoteBotConnection } from '../../hooks/useRemoteBotConnection'
import { RemoteHostMark, type RemoteMarkConnection } from '../RemoteHostMark'
import { BotCommandEditor } from './BotCommandEditor'
import { BotCronSection, type BotCronAction } from './BotCronSection'
import { BotProfileHeader } from './BotProfileHeader'
import { BotTextEditor } from './BotTextEditor'
import { BotWebhookSection } from './BotWebhookSection'

/** One bot as the screen shows it — this Mac's or another Mac's, read the same way. */
export interface BotScreenBot {
    key: string
    name: string
    displayName?: string
    /** its picture's version */
    picture?: string
    /** Another Mac's bot: its Remote hosts entry, as last read. */
    host?: RemoteBotHost
    /** Its session on that Mac. */
    sessionId?: string | null
    awake: boolean
    openItems: number
    needsYou: number
    memory: BotMemoryView | null
    memoryProblem: string | null
    details: BotDetails | null
    detailsProblem: string | null
    crons: BotCronView[] | null
    cronsProblem: string | null
    items: BotItemView[] | null
    itemsProblem: string | null
    webhooks: BotWebhookList | null
    webhooksProblem: string | null
    /** This Mac's receiver port — another Mac does not tell its own. */
    webhookPort?: number
}

export interface BotScreenActions {
    onTalk: () => Promise<string | null>
    onWake: (prompt: string) => Promise<{ ok: boolean; message: string }>
    onUndo: () => Promise<string>
    onCronAction: (cron: BotCronView, action: BotCronAction) => Promise<string | null>
    onEditCron?: (cron: BotCronView) => void | Promise<string | null>
    onNewCron?: (task: 'prompt' | 'tidy') => void
    /** This Mac's bots: its home in Finder and a file of it in the default app. */
    onRevealHome?: () => void
    onOpenFile?: (file: string) => void
    onSaveText: (file: BotTextName, text: string, revision: string) => Promise<BotSaveResult>
    onSaveCommand: (command: string, revision: string) => Promise<BotSaveResult>
    onSaveProfile: (change: BotProfileChange) => Promise<BotSaveResult>
    onRefresh: () => Promise<void>
}

const BUTTON = 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-white/10 text-xs text-gray-300 hover:text-white hover:border-white/25 disabled:opacity-40 disabled:hover:text-gray-300 disabled:hover:border-white/10 whitespace-nowrap'
/** This Mac's own bots: the hook is called either way, its answer unused. */
const NO_PROBLEM = { problem: null }
const HEADING = 'text-[11px] uppercase tracking-wide text-gray-500'

const CONNECTION_COLOUR: Record<RemoteConnectionState, string> = {
    connected: 'text-teal-300',
    connecting: 'text-teal-300/70',
    waiting: 'text-amber-300',
    failing: 'text-red-300'
}

/** Which Mac the bot lives on, said on its own line with how that Mac is reached. */
function BotHostLine({ host, connection }: { host: RemoteBotHost; connection: RemoteMarkConnection }): React.ReactElement {
    return (
        <p className="text-xs text-gray-400 mt-1 break-words" data-bot-detail-host data-connection={connection.state}>
            On {host.hostName} — <span className={CONNECTION_COLOUR[connection.state]}>{connection.words}</span>
        </p>
    )
}

function ItemsList({ items, problem }: { items: BotItemView[] | null; problem: string | null }): React.ReactElement {
    if (problem && !items?.length) return <p className="text-xs text-amber-300">{problem}</p>
    if (!items) return <p className="text-xs text-gray-600">Reading…</p>
    const sections = botItemSections(items)
    const open = [...sections.needsYou, ...sections.upNext]
    if (open.length === 0) return <p className="text-xs text-gray-500">Nothing open. Give it work with Wake…, or assign it a checklist item.</p>
    return (
        <ul className="space-y-1 text-xs" data-bot-detail-items>
            {open.slice(0, 12).map((item) => (
                <li key={`${item.checklistId}/${item.itemId}`} className="flex gap-2 min-w-0" data-bot-detail-item={item.state}>
                    <span className={`shrink-0 w-[70px] ${item.state === 'needs_you' ? 'text-amber-300' : 'text-gray-500'}`}>{item.state === 'needs_you' ? 'needs you' : item.state}</span>
                    <span className="min-w-0 text-gray-300 truncate" title={`${item.checklistTitle} #${item.n}`}>{item.ask && item.state === 'needs_you' ? item.ask.text : item.text}</span>
                </li>
            ))}
            {open.length > 12 && <li className="text-gray-500">and {open.length - 12} more</li>}
        </ul>
    )
}

interface BotMessage { text: string; bad: boolean }
interface WakeStatus { waking: boolean; message: BotMessage | null }
const QUIET: WakeStatus = { waking: false, message: null }
const WAKING: WakeStatus = { waking: true, message: null }
/** by bot: looking at another bot loses neither the line nor what became of it */
const wakeDrafts = keptDrafts<WakeStatus>(QUIET)

/**
 * One bot on the bot screen (decision 0027, 2026-12-22): talk and Wake…, then what it holds — the command a wake
 * starts, its memory and soul (read and edited here), its items, the Autocron jobs that wake it, and its webhooks.
 */
export function BotDetail({ bot, actions, section, cronMessage }: { bot: BotScreenBot; actions: BotScreenActions; section: { name: BotsPageSection; at: number } | null; cronMessage?: { cronId: string; message: string } | null }): React.ReactElement {
    const root = useRef<HTMLDivElement>(null)
    const { text: prompt, status } = wakeDrafts.use(bot.key)
    const { message } = status
    const [doing, setDoing] = useState<'talk' | 'undo' | null>(null)
    const busy = status.waking ? 'wake' : doing
    // an answer to Talk or Undo can come while a wake is on its way: only the wake's own end ends it
    const setMessage = (message: BotMessage): void => wakeDrafts.set(bot.key, { status: { ...wakeDrafts.get(bot.key).status, message } })
    const connection = useRemoteBotConnection(bot.host ?? NO_PROBLEM, bot.sessionId)
    const openFile = actions.onOpenFile
    const editorWhy = bot.host ? `The file is on ${bot.host.hostName} — open it there, or use Edit here.` : undefined
    const offWhy = !bot.host
        ? undefined
        : bot.host.apiOff || bot.host.problem
            ? `${bot.host.hostName}: ${connection.words}`
            : bot.details ? undefined : bot.detailsProblem ?? `Not read from ${bot.host.hostName} yet.`
    const where = bot.host ? ` on ${bot.host.hostName}` : ''
    const memory = bot.memory

    // what went well was read here; what did not go stays said, with its words
    useEffect(() => () => {
        const last = wakeDrafts.get(bot.key).status
        if (last.message && !last.message.bad) wakeDrafts.set(bot.key, { status: { ...last, message: null } })
    }, [bot.key])
    useEffect(() => {
        if (!section || section.name === 'overview') return
        root.current?.querySelector(`[data-bot-section="${section.name}"]`)?.scrollIntoView({ block: 'start' })
    }, [section])

    const talk = async (): Promise<void> => {
        setDoing('talk')
        const failed = await actions.onTalk()
        setDoing(null)
        if (failed) setMessage({ text: failed, bad: true })
    }
    const wake = async (): Promise<void> => {
        const why = wakePromptProblem(prompt)
        if (why) {
            setMessage({ text: why, bad: true })
            return
        }
        wakeDrafts.set(bot.key, { status: WAKING })
        const result = await actions.onWake(prompt.trim()).catch((error: unknown) => ({ ok: false, message: error instanceof Error ? error.message : 'Could not wake it.' }))
        const ended = { waking: false, message: { text: result.message, bad: !result.ok } }
        if (result.ok) wakeDrafts.sent(bot.key, prompt, ended)
        else wakeDrafts.set(bot.key, { status: ended })
    }
    const undo = async (): Promise<void> => {
        setDoing('undo')
        setMessage({ text: await actions.onUndo(), bad: false })
        setDoing(null)
    }
    const undoWhy = !memory
        ? bot.memoryProblem ?? 'MEMORY.md could not be read.'
        : memory.canUndo
            ? 'Put MEMORY.md back as it was before the last tidy-up'
            : memory.changedSinceTidy
                ? 'MEMORY.md changed after the last tidy-up — Undo would overwrite that edit.'
                : memory.tidiedAt === null ? 'Nothing to undo: it was never tidied.' : 'Nothing to undo.'

    return (
        <div ref={root} className="flex-1 min-w-0 overflow-y-auto p-5 space-y-6" data-bot-detail={bot.key}>
            <section data-bot-section="overview" className="space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                        <BotProfileHeader
                            bot={{ name: bot.name, displayName: bot.displayName, picture: bot.picture, hostId: bot.host?.hostId ?? null }}
                            awake={bot.awake}
                            mark={bot.host && <RemoteHostMark host={bot.host.host} label={bot.host.hostName} connection={connection} />}
                            offWhy={bot.host?.apiOff || bot.host?.problem ? offWhy : undefined}
                            onSave={actions.onSaveProfile}
                        />
                        {bot.host && <BotHostLine host={bot.host} connection={connection} />}
                        <p className="text-xs text-gray-500 mt-0.5" data-bot-detail-state>
                            {bot.awake ? `Awake${where}` : `Asleep${where}`} · {bot.openItems} open · {bot.needsYou} needs you
                        </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <button type="button" className={BUTTON} disabled={busy !== null} onClick={() => void talk()} data-bot-talk>
                            <MessageSquare size={12} /> {busy === 'talk' ? 'Opening…' : 'Talk'}
                        </button>
                        {actions.onRevealHome && (
                            <button type="button" className={BUTTON} onClick={actions.onRevealHome} title={bot.details?.home}>
                                <FolderOpen size={12} /> Home folder
                            </button>
                        )}
                        <button type="button" className={BUTTON} onClick={() => void actions.onRefresh()} title="Read it again" data-bot-refresh>
                            <RefreshCw size={12} />
                        </button>
                    </div>
                </div>
                <form
                    className="flex gap-2"
                    data-bot-wake-form
                    onSubmit={(event) => {
                        event.preventDefault()
                        void wake()
                    }}
                >
                    <input
                        value={prompt}
                        onChange={(event) => wakeDrafts.set(bot.key, { text: event.target.value })}
                        placeholder={`One line of work for ${bot.name}${where}`}
                        aria-label={`Wake ${bot.name}`}
                        data-bot-wake-input
                        className="flex-1 min-w-0 bg-white/5 border border-white/10 rounded px-2 py-1.5 text-sm text-gray-200 focus:outline-none focus:border-purple-400/60"
                    />
                    <button type="submit" className={BUTTON} disabled={busy !== null || wakePromptProblem(prompt) !== null} data-bot-wake-send>
                        <Sunrise size={12} /> {busy === 'wake' ? 'Waking…' : 'Wake'}
                    </button>
                </form>
                {message && <p className={`text-xs ${message.bad ? 'text-amber-300' : 'text-gray-400'}`} role="status" data-bot-detail-message>{message.text}</p>}
                <dl className="grid grid-cols-[minmax(80px,auto)_1fr] gap-x-4 gap-y-1.5 text-xs">
                    <dt className="text-gray-500">Wake starts</dt>
                    <dd className="min-w-0">
                        <BotCommandEditor
                            botKey={bot.key}
                            details={bot.details}
                            offWhy={offWhy}
                            onSave={actions.onSaveCommand}
                            reread={actions.onRefresh}
                            onOpenInEditor={openFile ? () => openFile(BOT_CONFIG_FILE) : undefined}
                        />
                    </dd>
                    <dt className="text-gray-500">Home</dt>
                    <dd className="text-gray-300 font-mono min-w-0 break-all">{bot.details?.home || '—'}</dd>
                </dl>
                {bot.detailsProblem && <p className="text-xs text-amber-300" data-bot-details-problem>{bot.detailsProblem}</p>}
            </section>

            <section data-bot-section="items" className="space-y-2">
                <h3 className={HEADING}>Items</h3>
                <ItemsList items={bot.items} problem={bot.itemsProblem} />
            </section>

            <BotCronSection
                bot={bot.name}
                crons={bot.crons}
                problem={bot.cronsProblem}
                onAction={actions.onCronAction}
                onEdit={actions.onEditCron}
                onNew={actions.onNewCron}
                message={cronMessage}
                editWhy={bot.host ? `${bot.host.hostName} can't be asked to change its jobs now — it does not answer, runs an older CLI Manager, or is not one of your Macs (Settings › Remote hosts).` : undefined}
            />

            <section data-bot-section="memory" className="space-y-2">
                <h3 className={HEADING}>Memory</h3>
                <p className="text-xs text-gray-400" data-bot-memory-line>
                    {memory ? `${memory.lines} line${memory.lines === 1 ? '' : 's'} · ${tidiedWords(memory.tidiedAt, Date.now())}` : bot.memoryProblem ?? 'Not readable (a link in the home?)'}
                </p>
                {memory?.lastRefusal && (
                    <p className="text-xs text-amber-300/90" data-bot-detail-refused={memory.lastRefusal.code}>Last tidy-up draft refused: {memory.lastRefusal.message}</p>
                )}
                {memory?.changedSinceTidy && (
                    <p className="text-xs text-gray-500" data-bot-undo-off>Undo last tidy-up is off: MEMORY.md was edited after it.</p>
                )}
                <BotTextEditor
                    botKey={bot.key}
                    name="memory"
                    file={bot.details?.memory ?? null}
                    empty={bot.details ? 'No MEMORY.md, or it is a link.' : 'Read on its own Mac only.'}
                    offWhy={offWhy}
                    onSave={(text, revision) => actions.onSaveText('memory', text, revision)}
                    reread={actions.onRefresh}
                    onOpenInEditor={openFile ? () => openFile(BOT_MEMORY_FILE) : undefined}
                    editorWhy={editorWhy}
                    saveNote={memory?.canUndo ? 'Saving turns off Undo last tidy-up.' : undefined}
                >
                    <span title={undoWhy}>
                        <button type="button" className={BUTTON} disabled={busy !== null || !memory?.canUndo} onClick={() => void undo()} data-bot-detail-undo>
                            <Undo2 size={12} /> Undo last tidy-up
                        </button>
                    </span>
                </BotTextEditor>
            </section>

            <section data-bot-section="soul" className="space-y-2">
                <h3 className={HEADING}>Soul</h3>
                <BotTextEditor
                    botKey={bot.key}
                    name="soul"
                    file={bot.details?.soul ?? null}
                    empty={bot.details ? 'No SOUL.md, or it is a link.' : 'Read on its own Mac only.'}
                    offWhy={offWhy}
                    onSave={(text, revision) => actions.onSaveText('soul', text, revision)}
                    reread={actions.onRefresh}
                    onOpenInEditor={openFile ? () => openFile(BOT_SOUL_FILE) : undefined}
                    editorWhy={editorWhy}
                />
            </section>

            <BotWebhookSection
                bot={bot.name}
                webhooks={bot.webhooks}
                problem={bot.webhooksProblem}
                port={bot.webhookPort}
                hostName={bot.host?.hostName}
            />
        </div>
    )
}
