import { execFile, spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import { aliasMac, isGroupHost, isPort, readGroupInfo, GROUP_PROBLEM_TEXT, liveRows, type GroupAddPlan, type GroupAddStep, type GroupCard, type GroupInfo } from '../../shared/macGroup'
import { remoteHostDestination } from '../../shared/remoteHosts'
import { lastStderrLine, maskSshLine } from '../ptyDaemon/remoteTransport'
import { RemoteApiError } from '../RemoteControlApi'
import type { Door, GroupAnswer, NewMac } from './MacGroup'
import { keyFingerprint } from './selfReach'

const CONNECT_SECONDS = 10
/** The connection the person signed in with stays this long: the new Mac is asked and told over it. */
const KEEP_SECONDS = 600
export const SIGNED_IN = '__CLIM_SIGNED_IN__'
const TAIL = 4_096

/** The part of a pty this needs; tests and the app give node-pty's. */
export interface SignInPty {
    onData(listener: (data: string) => void): void
    onExit(listener: (event: { exitCode: number }) => void): void
    write(data: string): void
    resize(cols: number, rows: number): void
    kill(): void
}

export interface AddMacDeps {
    sshBinary?: string
    controlDir: string
    /** The app's own folder for the group: the host key the person says yes to is kept there, not in `~/.ssh/known_hosts`. */
    dir: string
    /** The person's own known hosts, only read. */
    knownHosts: string
    spawnPty(file: string, args: string[], size: { cols: number; rows: number }): SignInPty
    /** `GET <path>` of the Control API behind that destination, over the kept connection. */
    ask(destination: string, label: string, path: string): Promise<unknown>
    me(): { id: string; name: string }
    /** The Macs that would get a login for the new one, this one included; null in it: not known to answer now. */
    macs(): Array<{ id: string; name: string; off: boolean }>
    confirm(added: NewMac): Promise<GroupAnswer>
    onData(data: string): void
    onSignedIn(ok: boolean): void
}

interface Going {
    door: Door
    ownLogin: boolean
    pty: SignInPty | null
    added: NewMac | null
}

const quoted = (file: string): string => `"${file}"`

/**
 * Adding a Mac that is not registered here (decision 0035 slice 2): sign in once if no key lets this Mac in — ssh itself
 * asks, in a terminal; what is typed goes to ssh and is kept nowhere — then look, and change nothing before the person
 * confirms. One at a time.
 */
export class AddMac {
    private going: Going | null = null
    /** Bumped by every start and cancel: an answer of an older one is dropped. */
    private run = 0

    constructor(private readonly deps: AddMacDeps) {}

    private options(batch: boolean): string[] {
        return [
            '-o', `BatchMode=${batch ? 'yes' : 'no'}`,
            '-o', `ConnectTimeout=${CONNECT_SECONDS}`,
            '-o', 'ControlMaster=auto',
            '-o', `ControlPath=${path.join(this.deps.controlDir, '%C')}`,
            '-o', `ControlPersist=${KEEP_SECONDS}`,
            // a new host key is written to the first file; the person's own is only read
            '-o', `UserKnownHostsFile=${quoted(path.join(this.deps.dir, 'known_hosts.signin'))} ${quoted(this.deps.knownHosts)}`,
            '-o', 'StrictHostKeyChecking=ask',
            '-o', 'HostKeyAlgorithms=ssh-ed25519',
            '-o', 'UpdateHostKeys=no',
            '-o', 'ForwardAgent=no'
        ]
    }

    async start(address: string): Promise<GroupAddStep> {
        this.cancel()
        const run = this.run
        const destination = remoteHostDestination(address)
        if (!destination || aliasMac(address.trim())) return { step: 'error', message: 'Use an address like you@studio.local, or a name from your ssh config.' }
        fs.mkdirSync(this.deps.controlDir, { recursive: true, mode: 0o700 })
        fs.mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 })
        const door: Door = { destination, address: address.trim(), seen: await this.resolved(destination) }
        const tried = await this.try(destination)
        if (run !== this.run) return { step: 'error', message: 'Cancelled.' }
        if (tried.ok) {
            this.going = { door, ownLogin: true, pty: null, added: null }
            return this.look()
        }
        if (/REMOTE HOST IDENTIFICATION HAS CHANGED/.test(tried.stderr)) {
            return { step: 'error', message: `Another machine answers at ${address.trim()} than the one you signed in to before: its ssh key is a different one. Nothing was done.` }
        }
        if (!/Permission denied|Host key verification failed|Too many authentication failures/i.test(tried.stderr)) {
            const why = maskSshLine(lastStderrLine(tried.stderr)) || 'No answer.'
            return { step: 'error', message: `Could not reach ${address.trim()}: ${why}`, remoteLogin: true }
        }
        this.going = { door, ownLogin: false, pty: null, added: null }
        return { step: 'signin' }
    }

    /** What the person typed as ssh reads it: an alias of their config means nothing on another Mac. */
    private resolved(destination: string): Promise<Door['seen']> {
        return new Promise((resolve) => {
            execFile(this.deps.sshBinary ?? 'ssh', ['-G', destination], { timeout: CONNECT_SECONDS * 1_000 }, (_error, stdout) => {
                const value = (key: string): string | undefined => new RegExp(`^${key} (.+)$`, 'm').exec(stdout ?? '')?.[1]
                const [host, port] = [value('hostname'), Number(value('port'))]
                resolve(isGroupHost(host) && isPort(port) ? { host, port } : null)
            })
        })
    }

    private try(destination: string): Promise<{ ok: boolean; stderr: string }> {
        return new Promise((resolve) => {
            // stderr of the kept connection's own process stays open: read until ssh itself has exited
            const child = spawn(this.deps.sshBinary ?? 'ssh', [...this.options(true), destination, 'exit 0'], { stdio: ['ignore', 'ignore', 'pipe'] })
            let stderr = ''
            const timer = setTimeout(() => child.kill('SIGKILL'), CONNECT_SECONDS * 2_000)
            const end = (ok: boolean): void => {
                clearTimeout(timer)
                child.stderr.destroy()
                resolve({ ok, stderr })
            }
            child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-TAIL) })
            child.once('error', () => end(false))
            child.once('exit', (code) => setTimeout(() => end(code === 0), 50))
        })
    }

    /** ssh in a terminal of the window: it shows the fingerprint and asks for the password itself. */
    signIn(size: { cols: number; rows: number }): boolean {
        const going = this.going
        if (!going || going.ownLogin) return false
        going.pty?.kill()
        const pty = this.deps.spawnPty(this.deps.sshBinary ?? 'ssh', [...this.options(false), going.door.destination, `echo ${SIGNED_IN}`], size)
        going.pty = pty
        let tail = ''
        let ended = false
        pty.onData((data) => {
            if (this.going?.pty !== pty) return
            tail = (tail + data).slice(-TAIL)
            if (ended) return
            if (tail.includes(SIGNED_IN)) {
                ended = true
                this.deps.onSignedIn(true)
                return
            }
            this.deps.onData(data)
        })
        pty.onExit(() => {
            if (this.going?.pty !== pty) return
            going.pty = null
            if (!ended) this.deps.onSignedIn(false)
            ended = true
        })
        return true
    }

    type(data: string): void {
        this.going?.pty?.write(data)
    }

    resize(cols: number, rows: number): void {
        this.going?.pty?.resize(cols, rows)
    }

    /** What would change, read only. */
    async look(): Promise<GroupAddStep> {
        const going = this.going
        const run = this.run
        if (!going) return { step: 'error', message: 'Start again with the address.' }
        const { door } = going
        const label = door.address
        let info: GroupInfo | null
        let version = ''
        try {
            info = readGroupInfo(await this.deps.ask(door.destination, label, '/v1/group'))
            const health = (await this.deps.ask(door.destination, label, '/v1/health')) as { version?: unknown }
            if (typeof health?.version === 'string' && /^[0-9A-Za-z.+-]{1,32}$/.test(health.version)) version = health.version
        } catch (error) {
            const code = error instanceof RemoteApiError ? error.code : ''
            if (code === 'remote_api_off') return { step: 'error', message: `You are signed in, and CLI Manager does not answer on ${label}. Open it there (with its Control API on, Settings › Agents), then press Continue.`, again: true }
            if (code === 'no_route') return { step: 'error', message: `CLI Manager on ${label} is too old for groups. Update it there, then press Continue.`, again: true }
            return { step: 'error', message: `Could not look at ${label}: ${error instanceof Error ? error.message : 'no answer'}`, again: true }
        }
        if (run !== this.run) return { step: 'error', message: 'Cancelled.' }
        const reach = info?.mac.reach
        if (!info || !reach) return { step: 'error', message: `CLI Manager on ${label} did not say how it is reached. Update it there, then press Continue.`, again: true }
        const { id, name } = info.mac
        const me = this.deps.me()
        const macs = this.deps.macs()
        if (id === me.id) return { step: 'error', message: `${label} is this Mac.` }
        if (macs.some((mac) => mac.id === id)) return { step: 'error', message: `${name} is one of your Macs already.` }
        if (info.group && liveRows(info.group).some((row) => row.id === id)) {
            const others = liveRows(info.group).filter((row) => row.id !== id).map((row) => row.name)
            return { step: 'error', message: `${name} is in a group with ${others.join(', ') || 'other Macs'}. Take it out there first.` }
        }
        if (!reach.hostKey) return { step: 'error', message: GROUP_PROBLEM_TEXT.no_host_key, again: true }
        const seen = door.seen
        const hosts = [...new Set([...reach.hosts, ...(seen ? [seen.host] : [])])].slice(0, 4)
        if (!hosts.length) return { step: 'error', message: `${name} gave no address the other Macs could use.`, again: true }
        const card: GroupCard = { rev: 0, user: reach.user, port: reach.port !== 22 ? reach.port : seen?.port ?? reach.port, hosts, hostKey: reach.hostKey }
        going.added = { id, name, ownLogin: going.ownLogin, card, door }
        const all = [{ id: me.id, name: me.name, off: false }, ...macs.filter((mac) => mac.id !== me.id)]
        const plan: GroupAddPlan = {
            name, address: label, version, fingerprint: keyFingerprint(reach.hostKey), sameNetwork: !hosts.some((host) => host.endsWith('.ts.net')),
            macs: [...all.map((mac) => mac.name), name],
            // the person's own key already lets this Mac in there: no line for that direction
            lines: [{ name, count: all.length - (going.ownLogin ? 1 : 0) }, ...all.map((mac) => ({ name: mac.name, count: 1 }))].filter((entry) => entry.count > 0),
            off: all.filter((mac) => mac.off).map((mac) => mac.name)
        }
        return { step: 'confirm', plan }
    }

    async confirm(): Promise<GroupAnswer> {
        const added = this.going?.added
        if (!added) return { ok: false, message: 'Start again with the address.' }
        const answer = await this.deps.confirm(added)
        // the connection is left open: the new Mac is told over it
        if (answer.ok) this.going = null
        return answer
    }

    cancel(): void {
        this.run += 1
        const going = this.going
        this.going = null
        going?.pty?.kill()
        if (!going || going.ownLogin) return
        const child = spawn(this.deps.sshBinary ?? 'ssh', ['-O', 'exit', '-o', `ControlPath=${path.join(this.deps.controlDir, '%C')}`, going.door.destination], { stdio: 'ignore' })
        child.on('error', () => undefined)
    }
}
