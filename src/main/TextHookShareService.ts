import { randomUUID } from 'node:crypto'
import type { HookRequest, TextHookResult } from '../shared/textHooks'
import type { HostSessionsHost } from './HostSessions'
import type { RemoteApiRequest } from './RemoteControlApi'
import { conflict, sameReceipt, type HookGroup, type HookReceipt, type HookSnapshot } from './TextHookGroup'
import { validReceipt, TextHookShare, type HookDelivery, type HookHello, type HookLink } from './TextHookShare'
import type { TextHooks, TextHookWho } from './TextHooks'

const CLIENT = 'hook-share'
export const HOOK_COPIES_PATH = '/v1/hook-copies'

export interface TextHookShareServiceDeps {
    hooks: TextHooks
    me(): string
    group(): HookGroup | null
    apiOn(): boolean
    isAt(id: string, target: string): boolean
    hostOf(id: string): { host: HostSessionsHost; reachable: boolean; older: boolean } | null
    nameOf(id: string): string | undefined
    call(host: HostSessionsHost, request: RemoteApiRequest): Promise<{ status: number; body: Buffer }>
    onChange(): void
}

type HookMark = { applying: boolean; groupId: string; receiving: boolean; receipt: HookReceipt | null }

type Offer =
    | { kind: 'copy'; packet: HookSnapshot }
    | { kind: 'change'; request: HookRequest; who: TextHookWho }
    | { kind: 'read' }
type Pending = { to: string; groupId: string; target: string; offer: Offer }
type Answer = { id: string; groupId: string; hello?: HookHello; offer?: Offer; accepted?: boolean; applying?: boolean; packet?: HookSnapshot | null; result?: TextHookResult }

const refused = (status: number, message: string): TextHookResult => ({ ok: false, status, message })

export class TextHookShareService {
    private readonly share: TextHookShare
    private readonly pending = new Map<string, Pending>()
    private readonly checked = new Map<string, number>()
    private readonly mismatches = new Set<string>()
    private stopped = false
    private started = false
    private readonly marks = new Map<string, HookMark | 'old'>()

    constructor(private readonly deps: TextHookShareServiceDeps) {
        this.share = new TextHookShare({
            me: deps.me, group: deps.group,
            snapshot: (id) => deps.hooks.snapshot(id),
            receipt: (id) => deps.hooks.receipt(id),
            applying: () => deps.hooks.applying(),
            receiving: () => deps.hooks.receiving(),
            accept: (id, snapshot) => deps.hooks.accept(id, snapshot),
            connect: (id) => this.connect(id),
            settled: (id) => this.settled(id),
            onChange: () => deps.onChange(),
            onMismatch: (id, mismatch) => this.mismatch(id, mismatch)
        })
    }

    start(): void {
        this.stopped = false
        this.started = true
        void this.tick()
    }

    stop(): void {
        this.stopped = true
        this.started = false
        this.marks.clear()
        this.pending.clear()
    }

    rangeChanged(): void {
        this.pending.clear()
        const members = new Set(this.deps.group()?.members)
        for (const [id, mark] of this.marks) {
            if (!members.has(id) || mark !== 'old' && mark.groupId !== this.deps.group()?.id) this.marks.delete(id)
        }
        for (const id of this.checked.keys()) if (!members.has(id)) this.checked.delete(id)
        for (const id of this.mismatches) if (!members.has(id)) this.mismatches.delete(id)
        this.share.invalidate()
        this.deps.hooks.rangeChanged()
        this.deps.onChange()
        if (this.started) void this.tick()
    }

    status(id: string): HookDelivery {
        return this.deps.apiOn() ? this.share.status(id) : 'Waiting'
    }

    checkedAt(id: string): number | undefined {
        return this.checked.get(id)
    }

    problem(): string | undefined {
        const members = this.deps.group()?.members
        const id = members?.find((peer) => this.mismatches.has(peer))
        if (!id) return undefined
        const name = this.deps.nameOf(id) ?? 'Another Mac'
        return `${name} has a newer or different copy of this Mac’s hooks. Check this Mac’s backup before sharing again.`
    }

    mark(id: string): HookMark | null {
        const group = this.deps.group()
        const me = this.deps.me()
        if (!group || this.stopped || me === id || !group.members.includes(me) || !group.members.includes(id)) return null
        const receiving = this.deps.hooks.receiving()
        return { groupId: group.id, receiving, applying: this.deps.hooks.applying(), receipt: receiving ? this.deps.hooks.receipt(id) : null }
    }

    seen(id: string, raw: unknown): void {
        const group = this.deps.group()
        if (!group || this.stopped || !group.members.includes(id) || id === this.deps.me()) return
        this.remember(id, raw, group.id)
        if (this.started) void this.tick(id)
    }

    private remember(id: string, raw: unknown, groupId: string): void {
        const mark = raw as HookMark | null
        if (raw === undefined) this.marks.set(id, 'old')
        else if (mark && mark.groupId === groupId && typeof mark.receiving === 'boolean' && (mark.receipt === null || validReceipt(mark.receipt) && /^[a-f0-9]{64}$/.test(mark.receipt.revision ?? ''))) {
            const receipt = mark.receipt && { generation: mark.receipt.generation, version: mark.receipt.version, revision: mark.receipt.revision }
            this.marks.set(id, { groupId, receiving: mark.receiving, applying: mark.applying === true, receipt })
            this.checked.set(id, Date.now())
            if (!receipt) this.deps.hooks.noteReceipt(id, null)
        } else this.marks.delete(id)
    }

    receipts(): Record<string, HookReceipt> {
        const group = this.deps.group()
        return Object.fromEntries([...this.marks].flatMap(([id, mark]) =>
            mark !== 'old' && mark.groupId === group?.id && mark.receipt && group.members.includes(id) ? [[id, mark.receipt]] : []
        ))
    }

    private mismatch(id: string, mismatch: boolean): void {
        if (this.mismatches.has(id) === mismatch) return
        if (mismatch) this.mismatches.add(id)
        else this.mismatches.delete(id)
        this.deps.onChange()
    }

    private settled(id: string): HookDelivery | undefined {
        const mark = this.marks.get(id)
        if (mark === 'old' || mark?.receiving === false) this.mismatch(id, false)
        if (mark === 'old') return 'Update needed'
        if (!mark || !mark.receiving || mark.groupId !== this.deps.group()?.id) return 'Waiting'
        const { receipt } = mark
        const { hooks } = this.deps
        let current = hooks.outgoing(id)
        if (receipt && current && receipt.generation !== current.generation && !current.replace) {
            hooks.noteReceipt(id, receipt)
            current = hooks.outgoing(id)
        }
        const mismatch = !!receipt && (!current || conflict(receipt, current))
        this.mismatch(id, mismatch)
        if (mismatch) return 'Waiting'
        if (!receipt) return current?.hasHooks ? undefined : 'Added'
        if (current && current.generation === receipt.generation) {
            hooks.noteReceipt(id, receipt)
            if (sameReceipt(receipt, current)) return mark.applying ? 'Added' : 'Waiting'
        }
        return undefined
    }

    tick(only?: string): Promise<void> {
        return this.share.tick(only)
    }

    private peer(id: string) {
        const group = this.deps.group()
        const me = this.deps.me()
        if (this.stopped || !this.deps.apiOn() || !group || id === me || !group.members.includes(me) || !group.members.includes(id)) return null
        const peer = this.deps.hostOf(id)
        return peer?.reachable && this.deps.isAt(id, peer.host.target) ? { ...peer, groupId: group.id, me } : null
    }

    private async post(to: string, kind: string, key?: string): Promise<Answer | 'old' | null> {
        const peer = this.peer(to)
        if (!peer || peer.older) return peer ? 'old' : null
        const { groupId, host, me } = peer
        const answer = await this.deps.call(host, {
            client: CLIENT, method: 'POST', path: HOOK_COPIES_PATH, contentType: 'application/json',
            body: Buffer.from(JSON.stringify({ from: me, to, groupId, kind, key }))
        })
        const now = this.peer(to)
        if (!now || now.me !== me || now.groupId !== groupId || now.host.target !== host.target) return null
        if (answer.status === 404) return 'old'
        if (answer.status !== 200) return null
        const parsed = JSON.parse(answer.body.toString('utf8')) as Answer
        return parsed?.id === to && parsed.groupId === groupId ? parsed : null
    }

    private async connect(id: string): Promise<HookLink | null> {
        const reply = await this.post(id, 'hello')
        if (reply === 'old') return { id, groupId: null, supported: false, receiving: false, receipt: null, send: async () => false }
        if (!reply?.hello || reply.hello.id !== id || reply.hello.groupId !== reply.groupId) return null
        this.remember(id, reply.hello, reply.groupId)
        return {
            ...reply.hello,
            send: async (packet) => {
                const sent = await this.offer(id, { kind: 'copy', packet })
                if (!sent || sent === 'old' || sent.accepted !== true) return false
                const receipt = { generation: packet.generation, version: packet.version, revision: packet.revision }
                this.marks.set(id, { groupId: packet.groupId, receiving: true, applying: sent.applying === true, receipt })
                this.deps.hooks.noteReceipt(id, receipt)
                return sent.applying === true
            }
        }
    }

    private async offer(to: string, offer: Offer): Promise<Answer | 'old' | null> {
        const peer = this.peer(to)
        if (!peer) return null
        const key = randomUUID()
        this.pending.set(key, { to, offer, groupId: peer.groupId, target: peer.host.target })
        try {
            const reply = await this.post(to, offer.kind, key).catch(() => null)
            if (!reply && offer.kind === 'change' && this.pending.has(key)) {
                return { id: to, groupId: peer.groupId, result: refused(503, 'The owner did not receive the edit. Nothing was changed.') }
            }
            return reply
        } finally {
            this.pending.delete(key)
        }
    }

    async handle(body: Record<string, unknown>, client: string, forwarded: boolean): Promise<Answer | null> {
        const { from, to, groupId, kind, key } = body
        if (!forwarded || !client.startsWith(CLIENT + '@') || typeof from !== 'string') return null
        const peer = this.peer(from)
        if (!peer || peer.older || to !== peer.me || groupId !== peer.groupId) return null
        const base = { id: peer.me, groupId: peer.groupId }
        if (kind === 'hello') return { ...base, hello: this.share.hello(from) }
        if (typeof key !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key)) return null
        if (kind === 'take') {
            const entry = this.pending.get(key)
            if (!entry || entry.to !== from || entry.groupId !== groupId || entry.target !== peer.host.target) return null
            this.pending.delete(key)
            if (entry.offer.kind === 'copy') {
                const current = this.deps.hooks.snapshot(from)
                const { packet } = entry.offer
                if (!current || !sameReceipt(current, packet)) return null
            } else if (!this.deps.hooks.receiving()) return null
            return { ...base, offer: entry.offer }
        }
        if (kind !== 'copy' && kind !== 'change' && kind !== 'read') return null
        if (kind === 'copy' && !this.deps.hooks.receiving()) return null
        const response = await this.post(from, 'take', key).catch(() => null)
        if (!response || response === 'old' || response.groupId !== groupId || response.offer?.kind !== kind) return null
        const offer = response.offer
        if (offer.kind === 'copy') return { ...base, accepted: this.accept(from, offer.packet), applying: this.deps.hooks.applying() }
        if (offer.kind === 'read') return { ...base, packet: this.deps.hooks.snapshot(from) }
        const { request, who } = offer
        if (who?.via !== 'api' && who?.via !== 'app') return null
        if (who.by !== undefined && (typeof who.by !== 'string' || who.by.length > 200 || /[\x00-\x1f\x7f-\x9f]/.test(who.by))) return null
        if (request?.ownerId !== to || !['update', 'undo', 'remove'].includes(request.change)) return null
        if (typeof request.id !== 'string' || !request.id || typeof request.rev !== 'string' || !request.rev) return null
        if (!request.input || typeof request.input !== 'object' || Array.isArray(request.input)) return null
        const saved = await this.deps.hooks.changeWithFiles(request, { via: who.via, by: who.by, macId: from })
        const packet = this.deps.hooks.snapshot(from)
        if (!saved.ok) return { ...base, result: saved, packet }
        const row = saved.hook
        const scope = row && { id: saved.id, ownerId: peer.me, rev: row.rev, macs: row.macs ?? 'local' }
        this.changed()
        return { ...base, result: { ok: true, id: saved.id, scope }, packet }
    }

    private changed(): void {
        this.share.invalidate()
        this.deps.onChange()
        if (this.started) void this.tick()
    }

    private async read(ownerId: string): Promise<void> {
        const reply = await this.offer(ownerId, { kind: 'read' })
        if (reply && reply !== 'old' && reply.packet) this.accept(ownerId, reply.packet)
    }

    private accept(id: string, packet: HookSnapshot): boolean {
        const accepted = this.share.receive(id, packet)
        if (accepted) this.checked.set(id, Date.now())
        return accepted
    }

    async change(request: HookRequest, who: TextHookWho, forwarded = false): Promise<TextHookResult> {
        const { hooks } = this.deps
        let ownerId = request.ownerId
        if (!ownerId && who.via === 'api' && request.id) {
            const matches = hooks.state().hooks.filter((hook) => hook.id === request.id)
            if (matches.length > 1) return refused(409, 'More than one Mac has this hook. Specify ownerId.')
            ownerId = matches[0]?.ownerId
        }
        if (!ownerId || ownerId === this.deps.me() || request.change === 'mute' || request.change === 'receive') {
            const wasReceiving = hooks.receiving()
            const saved = await hooks.changeWithFiles({ ...request, ownerId }, who)
            if (saved.ok && request.change === 'recover') this.mismatches.clear()
            if (saved.ok && request.change === 'receive') {
                if (wasReceiving === hooks.receiving()) return saved
                for (const [key, entry] of this.pending) if (entry.offer.kind !== 'copy') this.pending.delete(key)
                if (hooks.receiving()) {
                    for (const peer of this.deps.group()?.members ?? []) {
                        if (peer !== this.deps.me()) void this.read(peer).catch(() => undefined)
                    }
                }
            } else if (saved.ok && request.change !== 'mute') this.changed()
            return hooks.resultWithFiles(saved)
        }
        if (forwarded || request.change === 'create' || !hooks.receiving()) return refused(403, 'Ask the Mac that owns this hook directly.')
        if (!request.rev) return refused(409, 'Read the hook first and include its revision.')
        const name = this.deps.nameOf(ownerId) ?? 'That Mac'
        const peer = this.peer(ownerId)
        if (!peer) return refused(503, `${name} is unavailable. Nothing was changed.`)
        const reply = await this.offer(ownerId, { kind: 'change', request: { ...request, ownerId }, who }).catch(() => null)
        if (reply === 'old') return refused(409, `Update CLI Manager on ${name}. Nothing was changed.`)
        if (!reply?.result) {
            await this.read(ownerId).catch(() => undefined)
            return refused(502, `No answer from ${name}. The hook may have changed. Read it before trying again.`)
        }
        if (reply.packet) this.accept(ownerId, reply.packet)
        if (!reply.result.ok) return reply.result
        const hook = (await hooks.stateWithFiles()).hooks.find((row) => row.id === request.id && row.ownerId === ownerId)
        return { ok: true, id: reply.result.id, hook, scope: reply.result.scope }
    }
}
