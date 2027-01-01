import React, { useEffect, useRef, useState } from 'react'
import { Button, CopyButton, Input } from '../ui'
import { FolderOpen, MessageSquare, RefreshCw, Sunrise, Undo2 } from 'lucide-react'
import { BOT_CONFIG_FILE, BOT_MEMORY_FILE, BOT_SOUL_FILE, BOT_TEXT_SHOWN_MAX, type BotDetails, type BotProfileChange, type BotSaveResult, type BotTextFile, type BotTextName } from '../../../../shared/bots'
import type { BotWebhookList } from '../../../../shared/botWebhooks'
import type { BotMemoryView } from '../../../../shared/botMemoryTidy'
import type { BotCronView, RemoteBotCopy, RemoteBotHost } from '../../../../shared/remoteBots'
import type { BotCopyText } from '../../../../shared/botCopies'
import { asOfWords } from '../../../../shared/hostCatalog'
import type { RemoteConnectionState } from '../../../../shared/remoteSession'
import type { BotItemView } from '../../../../shared/botItems'
import { botItemSections } from '../../../../shared/botItems'
import { tidiedWords, wakePromptProblem } from '../../utils/bots'
import { sayOfBot, sendWake, typeWake, useWakeDraft } from '../../utils/wakeDrafts'
import type { BotsPageSection } from '../../utils/botsPageRequest'
import { useRemoteBotConnection } from '../../hooks/useRemoteBotConnection'
import { RemoteHostMark, type RemoteMarkConnection } from '../RemoteHostMark'
import { BotCommandEditor } from './BotCommandEditor'
import { BotCronSection, type BotCronAction } from './BotCronSection'
import { BotProfileHeader } from './BotProfileHeader'
import { BotTextEditor } from './BotTextEditor'
import { BotHooksSection, OtherMacBotHooks } from './BotHooksSection'
import { BotWebhookSection } from './BotWebhookSection'
import './botDetail.css'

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
    /** Its notes as they were, where its Mac could not be read; null: none are here though that Mac is one of the group. */
    copy?: RemoteBotCopy | null
    /** Known only by that copy: whether it is awake and what it has to do is not. */
    isStateUnknown?: boolean
    /** Another Mac has a bot of this name too. */
    alsoOn?: string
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
    onAllRuns?: (cron: BotCronView) => void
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

/** This Mac's own bots: the hook is called either way, its answer unused. */
const NO_PROBLEM = { problem: null }
const HEADING = 'text-ds-meta uppercase tracking-wide text-gray-500'

const CONNECTION_COLOUR: Record<RemoteConnectionState, string> = {
    connected: 'text-teal-300',
    connecting: 'text-teal-300/70',
    waiting: 'text-amber-300',
    failing: 'text-red-300'
}

/** Which Mac the bot lives on, said on its own line with how that Mac is reached. */
function BotHostLine({ host, connection }: { host: RemoteBotHost; connection: RemoteMarkConnection }): React.ReactElement {
    return (
        <p className="text-ds-control text-gray-400 mt-2 break-words" data-bot-detail-host data-connection={connection.state}>
            On {host.hostName} — <span className={CONNECTION_COLOUR[connection.state]}>{connection.words}</span>
        </p>
    )
}

/** From when on the line says that the copy goes. */
const GOES_SOON_MS = 7 * 24 * 60 * 60 * 1000

/** That the note under it is not the bot's own file, and from when it is. */
function CopyLine({ copy, hostName }: { copy: RemoteBotCopy; hostName: string }): React.ReactElement {
    const goesSoon = copy.goesAt - Date.now() < GOES_SOON_MS
    return (
        <p className="text-ds-control text-amber-300" role="status" data-bot-copy>
            {hostName} can&apos;t be read now: this is a copy, read only.{copy.asOf !== null ? ` As of ${asOfWords(copy.asOf)}.` : ''}
            {goesSoon ? ` The copy goes on ${asOfWords(copy.goesAt)} unless ${hostName} answers.` : ''}
        </p>
    )
}

const NO_COPY = 'No copy of this bot is here.'

/** Without the file's version: nothing can be saved from it. */
const asFile = (text: BotCopyText | null | undefined): BotTextFile | null => (text ? { text: text.text, truncated: text.cut } : null)

function CopyTimes({ file, text }: { file: string; text: BotCopyText | null | undefined }): React.ReactElement | null {
    if (!text) return null
    return (
        <p className="text-ds-meta text-gray-500" data-bot-copy-changed={file}>
            {file} changed there {asOfWords(text.changedAt)}.{text.cut ? ` Only the first ${BOT_TEXT_SHOWN_MAX.toLocaleString('en-US')} characters are copied.` : ''}
        </p>
    )
}

function ItemsList({ items, problem }: { items: BotItemView[] | null; problem: string | null }): React.ReactElement {
    if (problem && !items?.length) return <p className="text-ds-control text-amber-300">{problem}</p>
    if (!items) return <p className="text-ds-control text-gray-600">Reading…</p>
    const sections = botItemSections(items)
    const open = [...sections.needsYou, ...sections.upNext]
    if (open.length === 0) return <p className="text-ds-control text-gray-500">Nothing open. Give it work with Wake…, or assign it a checklist item.</p>
    return (
        <ul className="space-y-1 text-ds-control" data-bot-detail-items>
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

/**
 * One bot on the bot screen (decision 0027, 2026-12-22): talk and Wake…, then what it holds — the command a wake
 * starts, its memory and soul (read and edited here), its items, the Autocron jobs that wake it, and its webhooks.
 */
export function BotDetail({ bot, active, actions, section, cronMessage }: { bot: BotScreenBot; /** In front: not behind another tab or a job form. */ active: boolean; actions: BotScreenActions; section: { name: BotsPageSection; at: number } | null; cronMessage?: { cronId: string; message: string } | null }): React.ReactElement {
    const root = useRef<HTMLDivElement>(null)
    const { text: prompt, status } = useWakeDraft(bot.key)
    const { message } = status
    const [doing, setDoing] = useState<'talk' | 'undo' | null>(null)
    const busy = status.waking ? 'wake' : doing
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
    const copy = bot.details ? undefined : bot.copy
    const copyLine = copy && bot.host ? <CopyLine copy={copy} hostName={bot.host.hostName} /> : null
    const noText = bot.details ? null : copy === null ? NO_COPY : copy ? 'It had none when it was copied.' : 'Read on its own Mac only.'

    // what went well was read here; what did not stays said until something is done about it
    const said = useRef(message)
    said.current = message
    useEffect(() => () => {
        if (said.current && !said.current.bad) sayOfBot(bot.key, null)
    }, [bot.key])
    useEffect(() => {
        if (!section || section.name === 'overview') return
        root.current?.querySelector(`[data-bot-section="${section.name}"]`)?.scrollIntoView({ block: 'start' })
    }, [section])

    const talk = async (): Promise<void> => {
        setDoing('talk')
        sayOfBot(bot.key, null)
        const failed = await actions.onTalk()
        setDoing(null)
        if (failed) sayOfBot(bot.key, { text: failed, bad: true })
    }
    const undo = async (): Promise<void> => {
        setDoing('undo')
        sayOfBot(bot.key, { text: await actions.onUndo(), bad: false })
        setDoing(null)
    }
    const undoWhy = copy ? 'This is a copy: nothing in it can be undone.' : !memory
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
                        {bot.alsoOn && <p className="mt-2 text-ds-control text-gray-400 break-words" data-bot-also-on>{bot.alsoOn}: another bot of this name, with notes of its own.</p>}
                        <p className="text-ds-control text-gray-500 mt-2" data-bot-detail-state>
                            {bot.isStateUnknown ? 'Whether it is awake is not known.' : `${bot.awake ? 'Awake' : 'Asleep'}${where} · ${bot.openItems} open · ${bot.needsYou} needs you`}
                        </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <Button disabled={busy !== null} onClick={() => void talk()} data-bot-talk>
                            <MessageSquare size={12} /> {busy === 'talk' ? 'Opening…' : 'Talk'}
                        </Button>
                        {actions.onRevealHome && (
                            <Button onClick={actions.onRevealHome} title={bot.details?.home}>
                                <FolderOpen size={12} /> Home folder
                            </Button>
                        )}
                        <Button iconOnly aria-label="Read it again" onClick={() => void actions.onRefresh()} title="Read it again" data-bot-refresh>
                            <RefreshCw size={12} />
                        </Button>
                    </div>
                </div>
                <form
                    className="flex gap-2"
                    data-bot-wake-form
                    onSubmit={(event) => {
                        event.preventDefault()
                        void sendWake(bot.key, actions.onWake)
                    }}
                >
                    <Input
                        value={prompt}
                        onChange={(event) => typeWake(bot.key, event.target.value)}
                        placeholder={`One line of work for ${bot.name}${where}`}
                        aria-label={`Wake ${bot.name}`}
                        data-bot-wake-input
                        className="flex-1"
                    />
                    <Button type="submit" disabled={busy !== null || wakePromptProblem(prompt) !== null} data-bot-wake-send>
                        <Sunrise size={12} /> {busy === 'wake' ? 'Waking…' : 'Wake'}
                    </Button>
                </form>
                {message && <p className={`text-ds-control ${message.bad ? 'text-amber-300' : 'text-gray-400'}`} role="status" data-bot-detail-message>{message.text}</p>}
                <dl className="grid grid-cols-[80px_minmax(0,1fr)] gap-x-4 gap-y-3 text-ds-control" data-bot-detail-fields>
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
                    <dd className="min-w-0">
                        <span className="relative inline-block max-w-full pr-8 align-top">
                            <span className="text-gray-300 font-mono break-all">{bot.details?.home || '—'}</span>
                            {bot.details?.home && <CopyButton label="home folder" value={bot.details.home} className="absolute right-0 -top-1.5 !bg-ds-page" />}
                        </span>
                    </dd>
                </dl>
                {bot.detailsProblem && <p className="text-ds-control text-amber-300" data-bot-details-problem>{bot.detailsProblem}</p>}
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
                onAllRuns={actions.onAllRuns}
                onEdit={actions.onEditCron}
                onNew={actions.onNewCron}
                message={cronMessage}
                editWhy={bot.host ? `${bot.host.hostName} can't be asked to change its jobs now — it does not answer, runs an older CLI Manager, or is not one of your Macs (Settings › Remote hosts).` : undefined}
            />

            <section data-bot-section="memory" className="space-y-2">
                <h3 className={HEADING}>Memory</h3>
                {copyLine ?? <p className="text-ds-control text-gray-400" data-bot-memory-line>
                    {memory ? `${memory.lines} line${memory.lines === 1 ? '' : 's'} · ${tidiedWords(memory.tidiedAt, Date.now())}` : bot.memoryProblem ?? 'Not readable (a link in the home?)'}
                </p>}
                {memory?.lastRefusal && (
                    <p className="text-ds-control text-amber-300/90" data-bot-detail-refused={memory.lastRefusal.code}>Last tidy-up draft refused: {memory.lastRefusal.message}</p>
                )}
                {memory?.changedSinceTidy && (
                    <p className="text-ds-control text-gray-500" data-bot-undo-off>Undo last tidy-up is off: MEMORY.md was edited after it.</p>
                )}
                <BotTextEditor
                    botKey={bot.key}
                    name="memory"
                    file={bot.details?.memory ?? asFile(copy?.memory)}
                    empty={noText ?? 'No MEMORY.md, or it is a link.'}
                    offWhy={offWhy}
                    onSave={(text, revision) => actions.onSaveText('memory', text, revision)}
                    reread={actions.onRefresh}
                    onOpenInEditor={openFile ? () => openFile(BOT_MEMORY_FILE) : undefined}
                    editorWhy={editorWhy}
                    saveNote={memory?.canUndo ? 'Saving turns off Undo last tidy-up.' : undefined}
                >
                    <span title={undoWhy}>
                        <Button disabled={busy !== null || Boolean(copy) || !memory?.canUndo} onClick={() => void undo()} data-bot-detail-undo>
                            <Undo2 size={12} /> Undo last tidy-up
                        </Button>
                    </span>
                </BotTextEditor>
                <CopyTimes file={BOT_MEMORY_FILE} text={copy?.memory} />
            </section>

            <section data-bot-section="soul" className="space-y-2">
                <h3 className={HEADING}>Soul</h3>
                {copyLine}
                <BotTextEditor
                    botKey={bot.key}
                    name="soul"
                    file={bot.details?.soul ?? asFile(copy?.soul)}
                    empty={noText ?? 'No SOUL.md, or it is a link.'}
                    offWhy={offWhy}
                    onSave={(text, revision) => actions.onSaveText('soul', text, revision)}
                    reread={actions.onRefresh}
                    onOpenInEditor={openFile ? () => openFile(BOT_SOUL_FILE) : undefined}
                    editorWhy={editorWhy}
                />
                <CopyTimes file={BOT_SOUL_FILE} text={copy?.soul} />
            </section>

            {bot.host ? <OtherMacBotHooks bot={bot.name} hostId={bot.host.hostId} active={active} /> : <BotHooksSection bot={bot.name} active={active} />}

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
