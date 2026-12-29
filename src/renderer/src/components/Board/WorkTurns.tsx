import React, { useLayoutEffect, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { lastWordsNow, subscribeLastWords, requestLastWords, type LastWords } from '../../hooks/useLastWords'
import clsx from 'clsx'
import { formatAgo } from '../../utils/board'
import { keepsTurn, turnSource, YOUR_TURN_ROWS_SHOWN, type WorkTurn } from '../../utils/work'
import { isLinkAllowed } from '../../utils/terminalLinks'
import { clearFinished, markYourTurnDone } from '../../hooks/useYourTurn'
import { BotFace } from '../BotFace'
import { InboxKeptReply, InboxReplyBox, replyDrafts, replyNeedsLook } from '../Inbox/InboxReply'
import { Button } from '../ui'
import { BoardStatusIcon, type BoardCardModel } from './BoardCard'
import { Capped, cardTurn, goes, Matched, Section, useCardWords, useWork } from './WorkRows'

export interface Row {
    turn: WorkTurn
    card: BoardCardModel
    kept?: boolean
    closed?: boolean
}

// A reply above can finish sending while the keyboard is on this row, changing its key.
function keepButtonFocus(row: HTMLDivElement | null) {
    if (!row) return
    return () => {
        const button = document.activeElement
        const list = row.parentElement
        if (!list || !button || !row.contains(button)) return
        const selector = ['[data-work-turn-done]', '[data-work-turn-reply]', '[data-work-turn-open]',
            '[data-work-turn-page]', '[data-testid="inbox-reply-kept"]'].find(one => button.matches(one))
        if (!selector) return
        const key = CSS.escape(row.dataset.workTurnKey!)
        queueMicrotask(() => {
            if (document.activeElement === document.body) {
                list.querySelector<HTMLButtonElement>(`[data-work-turn-key="${key}"] ${selector}`)?.focus()
            }
        })
    }
}

export function useTurnAction(card: BoardCardModel, turn: WorkTurn, kept?: boolean) {
    const words = useCardWords(card, !kept && turn.kind === 'finished')
    const [problem, setProblem] = useState<string | null>(null)
    const finish = (at: number): void => {
        setProblem(null)
        void markYourTurnDone(turn.id, at).then(setProblem)
    }
    const done = turn.kind === 'request' ? () => void window.api.markInboxRead(turn.requestId)
        : turn.kind === 'finished' ? () => finish(turn.at)
        : null
    return { ...words, done, finish, problem, isUnread: turn.kind === 'finished' && words.reading }
}

export function TurnRow({ children, turn, card, kept, closed, now, linkSchemes, replying, toggle }: Row & {
    children?: React.ReactNode
    now: number; linkSchemes: readonly string[]; replying: boolean; toggle: (open: boolean) => void
}): React.ReactElement {
    const { display, onOpen, peekId } = useWork()
    const close = (): void => {
        toggle(false)
        requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-work-turn-reply="${CSS.escape(turn.key)}"]`)?.focus())
    }
    const requestId = turn.kind === 'request' ? turn.requestId : `work:${turn.key}`
    const { text, isSaid, done, finish, problem, isUnread } = useTurnAction(card, turn, kept)
    const isHidden = card.lineKind === 'line' && (!display.lastLine || ((card.chat || card.agent || card.bot) && !isSaid))
    const words = kept || isUnread || isHidden ? '' : text
    const url = turn.kind === 'request' && turn.url && isLinkAllowed(turn.url, linkSchemes) ? turn.url : null
    const disabledReason = closed ? 'This session is closed' : card.exited ? 'The shell in this session has exited.'
        : !card.chat ? 'No agent in this session to read a reply — answer in its terminal' : null
    const canReply = kept || replying || (done && !disabledReason)
    const accepted = (): void => {
        if (turn.kind === 'request' && card.turnEndedAt !== undefined && card.turnEndedAt <= turn.at) finish(card.turnEndedAt)
        if (!kept || turn.kind === 'finished') done?.()
        toggle(false)
    }
    return (
        <div ref={keepButtonFocus} data-work-turn-key={turn.key} data-work-turn={turn.id} data-turn-kind={turn.kind} className={clsx('rounded-[7px] hover:bg-white/[0.045]', peekId === turn.id && 'bg-ds-selected')}>
            <div className={children ? 'flex min-h-10 flex-wrap items-center gap-1.5' : 'flex min-h-14 items-center gap-3 px-3'}>
                {children ?? <>
                    {card.bot ? <BotFace bot={card.bot} size={20} /> : <BoardStatusIcon state={turn.kind === 'request' ? 'waiting' : turn.kind === 'error' ? 'error' : 'done'} size={14} />}
                    <button type="button" data-work-turn-open={turn.id} disabled={closed} onClick={event => onOpen(turn.id, goes(event))} title="Click to open it beside the list" className="ds-focus min-w-0 flex-1 rounded py-2 text-left">
                        <span className="flex items-baseline gap-2">
                            <span className="truncate text-ds-label font-medium text-ds-ink"><Matched text={card.name} /></span>
                            {card.leadName && <span className="min-w-0 truncate text-ds-ink-2"><Matched text={card.leadName} /></span>}
                        </span>
                        <span className={clsx('line-clamp-2 break-words', turn.kind === 'error' ? 'text-ds-danger' : 'text-gray-300')} data-work-turn-text>{turn.kind === 'request' ? turn.text : words}</span>
                    </button>
                </>}
                {url && <Button data-work-turn-page onClick={() => void window.api.openExternal(url)}>Open page</Button>}
                {canReply
                    ? <Button data-work-turn-reply={turn.key} aria-expanded={replying} onClick={() => toggle(!replying)}>Reply</Button>
                    : !url && <Button data-work-turn-reply onClick={() => onOpen(turn.id, false)}>Open</Button>}
                {!kept && done && <Button data-work-turn-done disabled={isUnread} onClick={() => { done(); toggle(false) }}>Done</Button>}
                {(!children || display.time) && <span className="w-8 shrink-0 text-right tabular-nums text-gray-500">{formatAgo(turn.at, now)}</span>}
            </div>
            {problem && <p role="alert" data-work-turn-problem className="px-3 pb-2 text-ds-danger">{problem}</p>}
            {turn.kind !== 'error' && (replying
                ? <InboxReplyBox requestId={requestId} sessionId={turn.id} conversationId={card.conversationId} work={{ turn, card }}
                    disabledReason={disabledReason} onAccepted={accepted} onClose={close} />
                : <InboxKeptReply requestId={requestId} onOpen={() => toggle(true)} />)}
        </div>
    )
}

type Cards = ReadonlyMap<string, BoardCardModel>
type Results = ReadonlyMap<string, LastWords>
const FINISHED_OPEN = 'work-finished-open'

function useTurnResults(turns: readonly WorkTurn[], cards: Cards): Results {
    const { live } = useWork()
    const [results, setResults] = useState<Results>(() => new Map())
    useLayoutEffect(() => {
        if (!live) return
        const wanted = turns.flatMap(({ kind, id }) => {
            const card = cards.get(id)
            if (kind !== 'finished' || !card?.chat) return []
            const turn = cardTurn(card)
            return [{ id, turn, host: card.remoteHost, version: `${turn}:${card.quietSince ?? ''}` }]
        })
        if (!wanted.length) return
        const releases = wanted.map(requestLastWords)
        const publish = (): void => {
            if (wanted.some(item => lastWordsNow(item.id).turn !== item.turn)) return
            setResults(previous => previous.size === wanted.length && wanted.every(item => previous.get(item.id) === lastWordsNow(item.id))
                ? previous : new Map(wanted.map(item => [item.id, lastWordsNow(item.id)])))
        }
        publish()
        let timer: ReturnType<typeof setTimeout> | undefined
        const unsubscribe = subscribeLastWords(() => {
            if (timer) return
            timer = setTimeout(() => {
                timer = undefined
                publish()
            }, 100)
        })
        return () => {
            clearTimeout(timer)
            unsubscribe()
            releases.forEach(release => release())
        }
    }, [turns, cards, live])
    return results
}

function Finished({ turns, results, cards, now, searching }: {
    turns: WorkTurn[]; results: Results; cards: Cards; now: number; searching: boolean
}): React.ReactElement {
    const { display, onOpen, peekId } = useWork()
    const [expanded, setExpanded] = useState(() => {
        try { return localStorage.getItem(FINISHED_OPEN) === 'true' } catch { return false }
    })
    const [problem, setProblem] = useState<string | null>(null)
    const open = expanded || searching
    const toggle = (): void => {
        setExpanded(!expanded)
        try { localStorage.setItem(FINISHED_OPEN, String(!expanded)) } catch {}
    }
    const Arrow = open ? ChevronDown : ChevronRight
    return (
        <section className="mb-6 text-ds-ink-2" data-work-section="finished">
            <div className="flex items-center gap-2">
                <button type="button" data-work-finished-toggle aria-expanded={open} disabled={searching} onClick={toggle} className="ds-focus flex h-9 min-w-0 flex-1 items-center gap-2 rounded text-left hover:text-ds-ink">
                    <Arrow size={14} />
                    <span className="shrink-0 font-medium">Finished <span data-work-section-count>{turns.length}</span></span>
                    <span className="truncate text-gray-500">· automated or over 24h old</span>
                </button>
                <Button data-work-finished-clear onClick={() => void clearFinished(turns).then(setProblem)}>Clear</Button>
            </div>
            {problem && <p role="alert" data-work-turn-problem className="pb-2 text-ds-danger">{problem}</p>}
            {open && <div className="-mx-3">{turns.map(({ id, at }) => {
                const card = cards.get(id)!
                const result = results.get(id)
                const source = turnSource(result?.work)
                return (
                    <button key={id} type="button" data-work-finished={id} data-work-turn={id} onClick={event => onOpen(id, goes(event))}
                        className={clsx('ds-focus flex h-10 w-full items-center gap-3 rounded-[7px] px-3 text-left hover:bg-white/[0.045]', peekId === id && 'bg-ds-selected')}>
                        {card.bot ? <BotFace bot={card.bot} size={18} /> : <BoardStatusIcon state="done" size={14} />}
                        <span className="max-w-[35%] truncate font-medium text-ds-ink"><Matched text={card.name} /></span>
                        <span className="min-w-0 flex-1 truncate">{display.lastLine && result?.words}</span>
                        {source && <span className="max-w-[30%] truncate text-gray-500" title={source}>after {source}</span>}
                        <span className="w-8 shrink-0 text-right tabular-nums text-gray-500">{formatAgo(at, now)}</span>
                    </button>
                )
            })}</div>}
        </section>
    )
}

export function useTurnGroups(turns: readonly WorkTurn[], cards: Cards, now: number) {
    const results = useTurnResults(turns, cards)
    const waiting: WorkTurn[] = []
    const finished: WorkTurn[] = []
    const initial = useWork().live && !results.size && turns.filter(t => t.kind === 'finished' && cards.get(t.id)?.chat).length > 1
    for (const turn of turns) {
        const card = cards.get(turn.id)
        if (!card || (initial && turn.kind === 'finished' && card.chat)) continue
        const result = results.get(turn.id)
        const info = card.chat && result?.turn === cardTurn(card) ? result.work : undefined
        if (turn.kind !== 'finished' || keepsTurn(info, !!card.bot || !!card.talk, turn.at, now, card.checkedThrough, card.seenFollowUp)) waiting.push(turn)
        else if (!card.seenFollowUp) finished.push(turn)
    }
    return { results, initial, waiting, finished }
}

export function YourTurn({ turns, cards, now, linkSchemes, matches, searching = false }: {
    turns: readonly WorkTurn[]; cards: Cards; now: number; linkSchemes: readonly string[]; matches?: (id: string) => boolean; searching?: boolean
}): React.ReactElement | null {
    const { results, initial, waiting, finished } = useTurnGroups(turns, cards, now)
    return (
        <>
            <Waiting turns={waiting} matches={matches} cards={cards} now={now} linkSchemes={linkSchemes} />
            {initial && <p className="mb-6 h-9 text-ds-ink-2" role="status">Checking finished turns…</p>}
            {finished.length > 0 && <Finished turns={finished} results={results} cards={cards} now={now} searching={searching} />}
        </>
    )
}

function useEditors() {
    const [open, setOpen] = useState<ReadonlyMap<string, Row>>(new Map())
    const [order, setOrder] = useState<string[]>([])
    return { open, setOpen, order, setOrder }
}

const Editors = React.createContext<ReturnType<typeof useEditors> | null>(null)

export function WorkEditors({ children }: React.PropsWithChildren) {
    const editors = useEditors()
    return <Editors.Provider value={editors}>{children}</Editors.Provider>
}

export function useReplyRows(turns: readonly WorkTurn[], cards: Cards, matches?: (id: string) => boolean) {
    const drafts = replyDrafts.useAll()
    const drafted = new Set<string>()
    const local = useEditors()
    const { open, setOpen, order, setOrder } = React.useContext(Editors) ?? local
    const rows = new Map<string, Row>()
    for (const turn of turns) {
        const card = cards.get(turn.id)
        if (card) rows.set(turn.key, { turn, card })
    }
    const retain = ({ turn, card }: Row): void => {
        if (rows.has(turn.key)) return
        const current = cards.get(turn.id)
        rows.set(turn.key, { turn, card: current ?? { ...card, chat: false }, kept: true, closed: !current })
    }
    for (const draft of drafts.values()) {
        const work = draft.context?.work
        if (work && (!matches || matches(work.turn.id)) && (draft.text || draft.status.state === 'sending' || replyNeedsLook(draft))) {
            drafted.add(work.turn.key)
            retain(work)
        }
    }
    for (const row of open.values()) if (!matches || matches(row.turn.id)) retain(row)
    const items = [...rows.values()].filter(row => !open.has(row.turn.key))
    let limit = Math.max(YOUR_TURN_ROWS_SHOWN, open.size + 1)
    order.forEach((key, index) => {
        const row = rows.get(key)
        if (!row || !open.has(key)) return
        items.splice(index, 0, row)
        limit = Math.max(limit, index + 1)
    })
    // A row crossing an editor must not move that editor's DOM node during IME composition.
    let openBefore = 0
    const positioned = items.map(row => {
        const { turn, card } = row
        if (open.has(turn.key)) {
            openBefore++
            return { row, key: turn.key }
        }
        const key = `${turn.key}:${turn.at}:${card.conversationId ?? ''}`
        return { row, key: openBefore ? `${openBefore}:${key}` : key }
    })
    const toggle = (row: Row, show: boolean): void => {
        if (show) setOrder(items.map(item => item.turn.key))
        setOpen(previous => {
            const next = new Map(previous)
            if (show) next.set(row.turn.key, row)
            else next.delete(row.turn.key)
            return next
        })
    }
    return { open, positioned, limit, toggle, drafted }
}

/** What waits on the person with no question menu on screen: requests, turns that ended unseen, failed turns. */
function Waiting({ turns, cards, now, linkSchemes, matches }: { matches?: (id: string) => boolean; turns: readonly WorkTurn[]; cards: ReadonlyMap<string, BoardCardModel>; now: number; linkSchemes: readonly string[] }): React.ReactElement | null {
    const { open, positioned, limit, toggle } = useReplyRows(turns, cards, matches)
    if (!positioned.length) return null
    return (
        <Section name="your-turn" title="Your turn" count={positioned.length}>
            <Capped items={positioned} limit={limit} name="your-turn">
                {({ row, key }) => <TurnRow key={key} {...row} now={now} linkSchemes={linkSchemes}
                    replying={open.has(row.turn.key)} toggle={show => toggle(row, show)} />}
            </Capped>
        </Section>
    )
}
