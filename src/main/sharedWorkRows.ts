import { createHash } from 'crypto'
import path from 'path'
import type { CronView } from '../shared/autocron'
import { itemState } from '../shared/bots'
import { readSharedItem, SHARED_ITEMS_MAX, type MaskText, type SharedItem, type SharedKind } from '../shared/sharedWork'
import type { Checklist, ChecklistItem, InboxRequest, LoopProject, LoopState } from '../shared/types'
import type { CronJob } from '../shared/autocron'
import { normalizeTags } from '../shared/sessionLabels'
import { isAboutMac } from '../shared/sharedInbox'
import { isComplete } from './ChecklistStore'

/** Rows are made again when their source says it changed, and at least this often (names, a job's problem, its next run). */
export const SHARED_ROWS_REFRESH_MS = 60_000

/** Digest of what an edit would change. What the app notes itself (a run, a wake) stays out: it must not refuse an edit. */
function revOf(editable: unknown[]): string {
    return createHash('sha256').update(JSON.stringify(editable.map((value) => value ?? null))).digest('hex').slice(0, 16)
}

/** Not `ownerBot` or `summary`: a Mac whose app does not know the field makes the digest from what it read, and every press from it would be refused. */
export function cronRev(job: CronJob): string {
    return revOf([job.name, job.enabled, job.schedule, job.mode, job.agent, job.template, job.cwd, job.loopProjectId, job.bot, job.task, job.prompt, job.missed.policy, job.missed.withinMinutes])
}

/** What its title line says: another item on it does not refuse a new title. */
export function checklistHeadRev(checklist: Checklist): string {
    return revOf(checklistHead(checklist))
}

function checklistHead(checklist: Checklist): unknown[] {
    const fields: unknown[] = [checklist.title, checklist.due, checklist.workspaceId]
    const tags = normalizeTags(checklist.tags)
    if (tags.length) fields.push(tags)
    return fields
}

export function checklistRev(checklist: Checklist): string {
    // which items it has: a checklist seen with one item is not removed once it has four
    const fields = checklistHead(checklist)
    if (checklist.starred) fields.push(true)
    return revOf([...fields, checklist.items.map((item) => item.id)])
}

export function checklistItemRev(item: ChecklistItem): string {
    const assignee = item.assignee ? [item.assignee.kind, item.assignee.kind === 'bot' ? item.assignee.name : item.assignee.id] : null
    const fields: unknown[] = [item.text, itemState(item), assignee, item.doneMeans, item.wait, item.ask?.id ?? item.ask?.at, item.ask?.text, item.answer?.id ?? item.answer?.at, item.answer?.text]
    if (item.due) fields.push(item.due)
    return revOf(fields)
}

export interface SharedWorkSources {
    crons(): CronView[]
    checklists(): Checklist[]
    loops(): LoopState
    loopRunning(terminalId: string): boolean
    /** Why the last start of a loop did not go all the way. */
    loopProblem?(projectId: string): string | null
    inbox(): InboxRequest[]
    /** Names of this Mac's workspaces and sessions, read once for one making of the rows. */
    names(): { workspaces: ReadonlyMap<string, string>; sessions: ReadonlyMap<string, string> }
    mask: MaskText
    homeDir: string
}

type Names = ReturnType<SharedWorkSources['names']>
type SourceKind = Exclude<SharedKind, 'checklist-item'>
const SOURCE_KINDS: readonly SourceKind[] = ['cron', 'loop', 'inbox', 'checklist']

/** The home folder's own name is the account's. */
const folderName = (dir: string | undefined, homeDir: string): string | null => (!dir ? null : path.resolve(dir) === homeDir ? '~' : path.basename(dir) || null)

function cronRow(job: CronView, homeDir: string): Record<string, unknown> {
    return {
        kind: 'cron', id: job.id, rev: cronRev(job), name: job.name, about: job.about, summarized: !!job.summary, enabled: job.enabled, schedule: job.schedule, mode: job.mode,
        runs: job.template ?? job.agent ?? job.bot ?? job.loopProjectId ?? '', folder: folderName(job.cwd, homeDir), tidy: job.task === 'tidy',
        prompt: job.prompt, createdBy: job.createdBy, nextRunAt: job.nextRunAt, problem: job.problem,
        lastRun: job.lastRun, ownerBot: job.mode === 'bot' ? undefined : job.ownerBot
    }
}

function checklistRows(checklist: Checklist, names: Names): Record<string, unknown>[] {
    return [
        {
            kind: 'checklist', id: checklist.id, rev: checklistRev(checklist), title: checklist.title, starred: checklist.starred === true, tags: normalizeTags(checklist.tags),
            project: checklist.workspaceId ? names.workspaces.get(checklist.workspaceId) : undefined,
            due: checklist.due, createdAt: checklist.createdAt,
            createdBy: (checklist.createdBy && names.sessions.get(checklist.createdBy)) || checklist.client
        },
        ...checklist.items.map((item, index) => ({
            kind: 'checklist-item', id: item.id, rev: checklistItemRev(item), checklistId: checklist.id, n: index + 1, text: item.text,
            status: itemState(item), doneAt: item.doneAt, due: item.due, wait: item.wait, ask: item.ask, askRead: itemState(item) === 'needs_you' && !!item.ask?.readAt, answer: item.answer?.text,
            ...(item.answer?.recordedInSession ? { recordedInSession: true as const } : {}),
            assignee: item.assignee?.kind === 'bot'
                ? { kind: 'bot', id: item.assignee.name, name: item.assignee.name }
                : item.assignee && { kind: 'session', id: item.assignee.id, name: names.sessions.get(item.assignee.id) }
        }))
    ]
}

export function loopRev(project: Pick<LoopProject, 'name' | 'path'>): string {
    return revOf([project.name, project.path])
}

function loopRows(state: LoopState, { loopRunning: running, loopProblem, homeDir }: SharedWorkSources): Record<string, unknown>[] {
    return state.projects.map((project) => {
        const session = state.sessions.find((entry) => entry.loopProjectId === project.id)
        return {
            kind: 'loop', id: project.id, rev: loopRev(project), name: project.name, folder: folderName(project.path, homeDir),
            running: !!session && running(session.terminalId), status: session?.status, loopCount: session?.loopCount, lastLoopAt: session?.lastLoopAt,
            problem: loopProblem?.(project.id)
        }
    })
}

function inboxRow(request: InboxRequest, names: Names): Record<string, unknown> {
    return {
        kind: 'inbox', id: request.id, rev: revOf([request.text, request.url]), sessionId: request.sessionId,
        sessionName: names.sessions.get(request.sessionId), wants: request.kind, text: request.text, url: request.url, at: request.at, readAt: request.readAt
    }
}

/**
 * This Mac's own jobs, checklists, loops and inbox requests as the other Macs keep them (decision 0034). Each read of a
 * source reads all of config.json, and the exchange asks every few seconds: a kind is made again only after its source
 * changed, or once a minute.
 */
export class SharedWorkRows {
    private readonly made = new Map<SourceKind, { at: number; items: SharedItem[] }>()

    constructor(private readonly sources: SharedWorkSources) {}

    changed(kind: SourceKind): void {
        this.made.delete(kind)
    }

    /** Jobs, loops and requests first, open checklists before finished ones: what goes past the limit is the least live. */
    rows(now: number): SharedItem[] {
        const stale = SOURCE_KINDS.filter((kind) => {
            const made = this.made.get(kind)
            return !made || now - made.at >= SHARED_ROWS_REFRESH_MS || now < made.at
        })
        if (stale.length) {
            const names = this.sources.names()
            for (const kind of stale) this.made.set(kind, { at: now, items: this.make(kind, names) })
        }
        return SOURCE_KINDS.flatMap((kind) => this.made.get(kind)!.items).slice(0, SHARED_ITEMS_MAX)
    }

    private make(kind: SourceKind, names: Names): SharedItem[] {
        return this.raw(kind, names).map((row) => readSharedItem(row, this.sources.mask, 4)).filter((item): item is SharedItem => !!item)
    }

    private raw(kind: SourceKind, names: Names): Record<string, unknown>[] {
        switch (kind) {
            case 'cron': return this.sources.crons().map((job) => cronRow(job, this.sources.homeDir))
            case 'loop': return loopRows(this.sources.loops(), this.sources)
            case 'inbox': return this.sources.inbox().filter((request) => !isAboutMac(request)).map((request) => inboxRow(request, names))
            case 'checklist': {
                const all = this.sources.checklists()
                return [...all.filter((c) => !isComplete(c)), ...all.filter(isComplete)].flatMap((c) => checklistRows(c, names))
            }
        }
    }
}
