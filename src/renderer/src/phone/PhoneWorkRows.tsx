import { ChevronDown, ChevronRight, Moon } from 'lucide-react'
import type { PhoneSession } from '../../../shared/phone'
import { flatten, teamContents, wideTeam, type Branch } from '../utils/workViews'
import { PhoneBotFace } from './PhoneBotFace'
import { countWords, type PhoneWorkModel, type WorkLine } from './phoneWork'
import { SessionRow } from './SessionRow'
import type { PhoneBotPress } from './usePhoneBotPress'

/** How far a row moves right per level, and the level after which it stays: a phone is narrow. */
const INDENT_PX = 14
const MAX_INDENT_LEVEL = 5

export interface WorkRowProps {
    model: PhoneWorkModel
    logos: Readonly<Record<string, string>>
    attention: ReadonlySet<string>
    bots: PhoneBotPress
    canDrive: boolean
    onOpen: (session: PhoneSession) => void
}

const nothing = (): void => undefined

export function WorkSessionRow({ session, words, logos, onOpen }: { session: PhoneSession; words?: string } & Pick<WorkRowProps, 'logos' | 'onOpen'>) {
    return (
        <SessionRow
            session={session}
            testId="phone-board-row"
            logo={session.templateId ? logos[session.templateId] : undefined}
            badge={words ? <span className="phone-tree-count" data-testid="phone-work-counts">{words}</span> : undefined}
            active={false}
            renaming={false}
            canRename={false}
            onOpen={onOpen}
            onRename={nothing}
            onRenamed={nothing}
            onCancelRename={nothing}
        />
    )
}

/** A row of Tree or the head of a team: a session, or a bot that sleeps. */
function BranchRow({ row, words, ...props }: WorkRowProps & { row: Branch; words?: string }) {
    const { model, bots, canDrive } = props
    const session = model.sessions.get(row.id)
    if (session) return <WorkSessionRow {...props} session={session} words={words} />
    const { bot } = row
    if (!bot) return null
    const { name, displayName, picture } = bot.face
    const isWaking = bots.opening.has(name)
    return (
        <>
            <button type="button" className="phone-row phone-bot-row" data-testid="phone-work-asleep" data-bot={name} disabled={isWaking} onClick={() => void bots.press({ name, sessionId: null })}>
                <Moon size={10} className="phone-bot-moon" aria-hidden="true" />
                <PhoneBotFace bot={{ name, picture }} />
                <span className="phone-row-text">
                    <span className="phone-row-name">{displayName ?? name}</span>
                    <span className="phone-row-meta phone-bot-sub">{isWaking ? 'Waking…' : canDrive ? 'Asleep — tap to talk' : 'Asleep'}{bot.toDo > 0 ? ` · ${bot.toDo} to do` : ''}</span>
                </span>
            </button>
            {bots.problems.has(name) && <p className="phone-bot-problem" role="alert">{bots.problems.get(name)}</p>}
        </>
    )
}

const idsOf = (rows: readonly Branch[]): string[] => rows.flatMap(flatten).map((row) => row.id)

export function PhoneWorkTree({ lines, onFold, ...props }: WorkRowProps & { lines: readonly WorkLine[]; onFold: (key: string) => void }) {
    const { sessions } = props.model
    return (
        <div data-testid="phone-work-tree">
            {lines.map((line) => {
                const style = { paddingLeft: Math.min(line.depth, MAX_INDENT_LEVEL) * INDENT_PX }
                if (line.kind !== 'row') {
                    const isOpen = line.kind === 'bundle' && line.isOpen
                    const Arrow = isOpen ? ChevronDown : ChevronRight
                    return (
                        <div key={line.key} style={style}>
                            <button type="button" className="phone-work-bundle" data-testid="phone-work-bundle" aria-expanded={isOpen} onClick={() => onFold(line.key)}>
                                <Arrow size={14} aria-hidden="true" /> {line.kind === 'more' ? `${line.count} more` : countWords(idsOf(line.rows), 'work', sessions)}
                            </button>
                        </div>
                    )
                }
                const { row, isFolded } = line
                const name = sessions.get(row.id)?.name ?? row.bot?.face.name
                return (
                    <div key={line.key} className="phone-row-wrap" data-testid="phone-work-branch" data-session-id={row.id} data-tree-depth={line.depth} data-aside={row.match ? undefined : 'true'} style={style}>
                        {isFolded === null ? <span className="phone-tree-fold-space" aria-hidden="true" /> : (
                            <button type="button" className="phone-tree-fold" data-testid="phone-work-fold" aria-expanded={!isFolded} aria-label={`${isFolded ? 'Expand' : 'Collapse'} ${name}`} onClick={() => onFold(row.key)}>
                                {isFolded ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
                            </button>
                        )}
                        <BranchRow {...props} row={row} words={isFolded ? countWords(idsOf(row.children), 'below', sessions) : undefined} />
                    </div>
                )
            })}
        </div>
    )
}

function Team({ root, isInner = false, isFinding, openTeams, onOpenTeam, ...props }: WorkRowProps & {
    root: Branch
    isInner?: boolean
    isFinding: boolean
    openTeams: ReadonlySet<string>
    onOpenTeam: (key: string) => void
}) {
    const { model, attention } = props
    const isWhole = isFinding || openTeams.has(root.key)
    const { inner, work, members, more } = teamContents(root, attention, isInner)
    const under = idsOf(root.children)
    const rest = more + work.length
    // opened, a team shows everyone of its own; inner teams keep their cards
    const shown = isWhole ? root.children.filter((row) => !inner.includes(row)).flatMap(flatten).filter((row) => row.match) : members
    return (
        <li className="phone-work-team" data-testid="phone-work-team" data-session-id={root.id} data-inner={isInner ? 'true' : undefined} data-aside={root.match ? undefined : 'true'}>
            <BranchRow {...props} row={root} words={under.length > 0 ? countWords(under, 'below', model.sessions) : undefined} />
            {shown.length > 0 && <div className="phone-work-members">{shown.map((row) => <BranchRow key={row.key} {...props} row={row} />)}</div>}
            {!isFinding && rest > 0 && (
                <button type="button" className="phone-work-bundle" data-testid="phone-work-team-more" aria-expanded={isWhole} onClick={() => onOpenTeam(root.key)}>
                    {isWhole ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />} {isWhole ? 'Show less' : more > 0 ? `${rest} more` : countWords(idsOf(work), 'work', model.sessions)}
                </button>
            )}
            {inner.length > 0 && <ul className="phone-work-teams">{inner.map((row) => <Team key={row.key} {...props} root={row} isInner isFinding={isFinding} openTeams={openTeams} onOpenTeam={onOpenTeam} />)}</ul>}
        </li>
    )
}

export function PhoneWorkTeams({ isFinding, openTeams, onOpenTeam, ...props }: WorkRowProps & { isFinding: boolean; openTeams: ReadonlySet<string>; onOpenTeam: (key: string) => void }) {
    const { forest } = props.model
    const roots = [...forest.filter(wideTeam), ...forest.filter((row) => !wideTeam(row))]
    return (
        <ul className="phone-work-teams" data-testid="phone-work-teams">
            {roots.map((root) => <Team key={root.key} {...props} root={root} isFinding={isFinding} openTeams={openTeams} onOpenTeam={onOpenTeam} />)}
        </ul>
    )
}
