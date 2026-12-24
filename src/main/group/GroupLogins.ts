import path from 'path'
import { spawn } from 'child_process'
import os from 'os'
import { appLogin, groupAlias, GROUP_HOSTS_MAX, GROUP_VERSION_MAX, isGroupHost, isGroupUser, liveRows, type GroupCard, type GroupData, type GroupProblem, type GroupTold } from '../../shared/macGroup'
import type { RemoteHost, RemoteHostInput } from '../../shared/remoteHosts'
import { KeysFileError, setOurLines } from './authorizedKeys'
import fs from 'fs'
import { endConnections, ensureGroupKey, forgetGroupKey, gateLine, gatePath, groupDir, groupSshArgs, writeGate, writeSshConfig } from './groupFiles'
import type { SelfReach } from './selfReach'

/** A member that does not answer is looked for under its other names this often. */
export const LOOK_FOR_MS = 60_000
const FILL_IN_MS = 10 * 60_000
const TRY_SECONDS = 5

export interface GroupLoginsDeps {
    me(): string
    reach(): Promise<SelfReach>
    hosts: { list(): RemoteHost[]; add(input: RemoteHostInput): { ok: boolean }; update(id: string, input: RemoteHostInput): { ok: boolean } }
    /** Other Macs may open sessions here (decision 0024): off, a member's new session would be refused. */
    letSessionsIn(): void
    sshBinary?: string
    dir?: string
    keysFile?: string
    now?(): number
}

/** What a round here came to: this Mac's own card when it changed, and what stands in the way. */
export interface AppliedLogins {
    card: GroupCard | null
    problems: GroupProblem[]
}

const sameCard = (a: GroupCard | undefined, b: Omit<GroupCard, 'rev'>): boolean => !!a && a.user === b.user && a.port === b.port && a.hostKey === b.hostKey && a.key === b.key && a.hosts.join() === b.hosts.join()
/** Changes whenever a Mac is taken in or out. */
const standing = (group: GroupData | null, macId: string): string => (group ? `${group.id} ${group.rows.find((row) => row.id === macId)?.version ?? ''}` : '')

type Heard = Pick<GroupTold, 'entries' | 'seen'>

/**
 * This Mac's half of the logins the group makes (decision 0035 slice 2). Every Mac writes only on itself: its key, its
 * lines in `~/.ssh/authorized_keys`, the other Macs' host keys, and a Remote hosts entry for each Mac it had none for.
 * Run again it changes nothing, so it runs after every change and again after a failure.
 */
export class GroupLogins {
    private readonly dir: string
    private readonly keysFile: string
    private chosen: Record<string, string> = {}
    private readonly looked = new Map<string, { at: number; as: string }>()
    private running: Promise<unknown> = Promise.resolve()
    /** Heard, and not written yet: by the standing of the Mac it is about. */
    private unwritten: { entries: Record<string, { of: string; said: NonNullable<GroupTold['entries']>[string] }>; seen?: { of: string; said: NonNullable<GroupTold['seen']> } } = { entries: {} }

    constructor(private readonly deps: GroupLoginsDeps) {
        this.dir = deps.dir ?? groupDir()
        this.keysFile = deps.keysFile ?? path.join(os.homedir(), '.ssh', 'authorized_keys')
    }

    /**
     * `heard`: what the confirming Mac said along with the group. `leaving`: Macs taken out here that have not heard yet,
     * reached with the app's login until then. `isCurrent`: the group did not change while this Mac's own state was read.
     */
    apply(group: GroupData | null, heard?: Heard, leaving: Readonly<Record<string, GroupCard>> = {}, isCurrent = (): boolean => true): Promise<AppliedLogins> {
        const run = (): Promise<AppliedLogins> => this.write(group, heard, leaving, isCurrent)
        const next = this.running.then(run, run)
        this.running = next.catch(() => undefined)
        return next
    }

    /**
     * With what a run before heard and did not write, the group having changed under it. Not of a Mac that has been out
     * since, or of another group.
     */
    private withUnwritten(group: GroupData | null, heard: Heard | undefined): Heard {
        const of = (id: string): string => standing(group, id)
        const me = this.deps.me()
        const entries = Object.fromEntries(Object.entries(this.unwritten.entries).filter(([id, kept]) => group && kept.of === of(id)))
        for (const [id, said] of Object.entries((group && heard?.entries) ?? {})) entries[id] = { of: of(id), said }
        const before = group && this.unwritten.seen?.of === of(me) ? this.unwritten.seen : undefined
        const seen = group && heard?.seen ? { of: of(me), said: heard.seen } : before
        this.unwritten = { entries, ...(seen ? { seen } : {}) }
        return { entries: Object.fromEntries(Object.entries(entries).map(([id, { said }]) => [id, said])), ...(seen ? { seen: seen.said } : {}) }
    }

    private async write(group: GroupData | null, justHeard: Heard | undefined, leaving: Readonly<Record<string, GroupCard>>, isCurrent: () => boolean): Promise<AppliedLogins> {
        const heard = this.withUnwritten(group, justHeard)
        const me = this.deps.me()
        const others = liveRows(group).filter((row) => row.id !== me).map((row) => row.id)
        const letsIn = group ? others.filter((id) => appLogin(group, id, me)) : []
        const signsIn = group ? others.filter((id) => appLogin(group, me, id)) : []
        const problems: GroupProblem[] = []
        // in or out since: its names are tried again without waiting
        for (const [id, { as }] of this.looked) if (as !== standing(group, id)) this.looked.delete(id)
        // a key outlives no group: also on a disk copied to another Mac, which would hold the first one's
        if (!group && !Object.keys(leaving).length) forgetGroupKey(this.dir)
        // first of all: reading this Mac's own state may take seconds, and a Mac that is out must not have them
        this.letIn(group, letsIn, problems)
        let card: GroupCard | null = null
        if (group && letsIn.length + signsIn.length > 0) {
            const own = await this.ownCard(group.cards?.[me], letsIn.length > 0, heard.seen, problems)
            if (own && !sameCard(group.cards?.[me], own)) card = { ...own, rev: ((group.cards?.[me]?.rev ?? 0) % GROUP_VERSION_MAX) + 1 }
        }
        // what was read is of a group that is gone: the next run writes the one that is
        if (!isCurrent()) return { card: null, problems }
        writeSshConfig(group, me, this.chosen, this.dir, leaving)
        if (group) this.enter(group, signsIn, heard.entries ?? {})
        this.unwritten = { entries: {} }
        return { card, problems }
    }

    private async ownCard(kept: GroupCard | undefined, isOpened: boolean, seen: GroupTold['seen'], problems: GroupProblem[]): Promise<Omit<GroupCard, 'rev'> | null> {
        const reach = await this.deps.reach()
        // no other Mac would read a card with it, nor this one when it starts again
        if (!isGroupUser(reach.user)) {
            problems.push('user_name')
            return null
        }
        if (isOpened && reach.problem) problems.push(reach.problem)
        let key: string
        try {
            key = await ensureGroupKey(this.dir)
        } catch (error) {
            console.warn('[group] could not make an ssh key:', error)
            problems.push('no_key')
            return null
        }
        const hostKey = reach.hostKey ?? kept?.hostKey
        // the address it was added by comes last: it may be of one network only
        const hosts = [...new Set([...reach.hosts, ...(seen ? [seen.host] : []), ...(kept?.hosts ?? [])])].filter(isGroupHost).slice(0, GROUP_HOSTS_MAX)
        // Remote Login was never on: nobody can come here, and the others still need this Mac's key to let it in
        if (!hostKey || !hosts.length) return { user: reach.user, port: reach.port, hosts: [], key }
        return { user: reach.user, port: reach.port !== 22 ? reach.port : seen?.port ?? kept?.port ?? reach.port, hosts, hostKey, key }
    }

    /**
     * The gate first: a line without it lets nobody in, and a Mac off its list is out also when the person's file cannot be
     * written now. Then the lines, then the connections that are still open.
     */
    private letIn(group: GroupData | null, macIds: string[], problems: GroupProblem[]): void {
        // a group that made no login here never looks at the person's file
        if (!macIds.length && !fs.existsSync(gatePath(this.dir))) return
        const lines = macIds.flatMap((id) => {
            const key = group!.cards?.[id]?.key
            const line = key ? gateLine(group!.id, id, key, this.dir) : null
            return line ? [line] : []
        })
        // once for each login that is new: switched off by the person afterwards, it stays off
        if (macIds.some((id) => !fs.existsSync(path.join(this.dir, 'members', id)))) this.deps.letSessionsIn()
        writeGate(macIds, this.dir)
        try {
            setOurLines(this.keysFile, lines)
        } catch (error) {
            console.warn(`[group] ~/.ssh/authorized_keys was left as it is: ${error instanceof KeysFileError ? error.message : error}`)
            problems.push('keys_file')
        }
        endConnections(macIds, this.dir)
    }

    /** An entry for each member this Mac signs in to with the app's key and has none for. */
    private enter(group: GroupData, macIds: string[], told: NonNullable<GroupTold['entries']>): void {
        for (const row of group.rows) {
            // the same Mac under a new id: its entry follows, with its name and account
            const moved = row.now && group.cards?.[row.now] ? this.deps.hosts.list().find((host) => host.target === groupAlias(row.id)) : undefined
            if (moved) this.deps.hosts.update(moved.id, { target: groupAlias(row.now!) })
        }
        for (const id of macIds) {
            if (!group.cards?.[id]?.hostKey) continue
            const name = group.rows.find((row) => row.id === id)!.name
            const { defaultCwd, account } = told[id] ?? {}
            const made = this.deps.hosts.list().find((host) => host.target === groupAlias(id))
            if (made) {
                // it was made on another Mac's word, before the one that knows its folder and account was read
                const isNew = (this.deps.now?.() ?? Date.now()) - made.createdAt < FILL_IN_MS
                if (isNew && defaultCwd && !made.defaultCwd) this.deps.hosts.update(made.id, { defaultCwd })
                if (isNew && account && !made.claudeAccount) this.deps.hosts.update(made.id, { claudeAccount: { mode: 'fixed', name: account } })
                continue
            }
            const input: RemoteHostInput = { target: groupAlias(id), enabled: true, runsCliManager: true }
            const more: RemoteHostInput = { ...(defaultCwd ? { defaultCwd } : {}), ...(account ? { claudeAccount: { mode: 'fixed', name: account } } : {}) }
            const names = [name, ...Array.from({ length: 8 }, (_, index) => `${name.slice(0, 58)} (${index + 2})`)]
            // what was told is checked by Settings' own rules: refused, the entry is made without it
            names.some((unique) => this.deps.hosts.add({ ...input, name: unique, ...more }).ok || this.deps.hosts.add({ ...input, name: unique }).ok)
        }
    }

    /**
     * Which of a member's names answers here: a Mac away from home is found by its Tailscale name, one at home by the
     * local one. Another machine at that name shows another host key and is refused by ssh.
     */
    async find(group: GroupData | null, macId: string, leaving: Readonly<Record<string, GroupCard>> = {}): Promise<boolean> {
        const card = group?.cards?.[macId] ?? leaving[macId]
        const now = this.deps.now?.() ?? Date.now()
        if (!card || card.hosts.length < 2 || now - (this.looked.get(macId)?.at ?? 0) < LOOK_FOR_MS) return false
        this.looked.set(macId, { at: now, as: standing(group, macId) })
        for (const host of card.hosts) {
            if (!(await this.answers(groupAlias(macId), host))) continue
            if ((this.chosen[macId] ?? card.hosts[0]) === host) return false
            // written by the next `apply`: the group may have changed while this was tried
            this.chosen = { ...this.chosen, [macId]: host }
            return true
        }
        return false
    }

    private answers(alias: string, host: string): Promise<boolean> {
        return new Promise((resolve) => {
            const child = spawn(this.deps.sshBinary ?? 'ssh', [
                ...groupSshArgs(alias, this.dir), '-o', `HostName=${host}`, '-o', 'BatchMode=yes', '-o', `ConnectTimeout=${TRY_SECONDS}`, '-o', 'ControlMaster=no', '-o', 'ControlPath=none', alias, 'exit 0'
            ], { stdio: 'ignore' })
            const timer = setTimeout(() => child.kill('SIGKILL'), TRY_SECONDS * 2_000)
            child.once('error', () => resolve(false))
            child.once('close', (code) => {
                clearTimeout(timer)
                resolve(code === 0)
            })
        })
    }
}
