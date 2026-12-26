import { execFile, spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import { aliasMac, isGroupHost, isPort, readGroupInfo, GROUP_PROBLEM_TEXT, liveRows, userRefusedText, type GroupAddPlan, type GroupAddStep, type GroupCard, type GroupData, type GroupInfo } from '../../shared/macGroup'
import { remoteHostDestination } from '../../shared/remoteHosts'
import { lastStderrLine, maskSshLine } from '../ptyDaemon/remoteTransport'
import { CHANGED_SINCE_SHOWN, type Agreed, type Door, type GroupAnswer, type NewMac } from './MacGroup'
import { privateFolder, signInControlPath, signInHostKeys } from './groupFiles'
import { NothingSaid } from './groupOverSsh'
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
    /** What that Mac's app says of itself, from the file only its user can write (`askOverSsh`). */
    ask(destination: string): Promise<unknown>
    /** CLI Manager is open there. */
    isOpen(destination: string): Promise<boolean>
    /** A member that still waits for a sign-in, and taking this one for it. */
    waitsForSignIn(macId: string): boolean
    signedInAgain(macId: string, hostKey: string, door: Door, own: boolean): GroupAnswer
    /** `group`, as that Mac says it, is one this Mac's cannot become. */
    isInAnotherGroup(macId: string, group: GroupData): boolean
    /** Why no Mac can be added here now, whichever it is. */
    cannotAdd(): string | null
    /** Macs listed here that a first group would leave out. */
    leftOut(): string[]
    me(): { id: string; name: string }
    /** The Macs that would get a login for the new one, this one included; null in it: not known to answer now. */
    macs(): Array<{ id: string; name: string; off: boolean }>
    confirm(added: NewMac, agreed: Agreed): Promise<GroupAnswer>
    onData(data: string): void
    onSignedIn(ok: boolean): void
}

interface Going {
    door: Door
    /** The name ssh keeps that machine's host key under. */
    knownAs: string
    ownLogin: boolean
    pty: SignInPty | null
    added: NewMac | null
    /** The Macs the person was shown. */
    shown: string
}

/**
 * Adding a Mac that is not registered here (decision 0035 slice 2): sign in once if no key lets this Mac in — ssh itself
 * asks, in a terminal; what is typed goes to ssh and is kept nowhere — then look, and change nothing before the person
 * confirms. One at a time.
 */
export class AddMac {
    private going: Going | null = null
    /** Bumped by every start and cancel: an answer of an older one is dropped. */
    private run = 0
    /** The machine whose host key was another one at the last start. */
    private changed: string | null = null

    constructor(private readonly deps: AddMacDeps) {}

    private options(batch: boolean): string[] {
        return [
            '-o', `BatchMode=${batch ? 'yes' : 'no'}`,
            '-o', `ConnectTimeout=${CONNECT_SECONDS}`,
            '-o', 'ControlMaster=auto',
            '-o', `ControlPath=${signInControlPath(this.deps.controlDir)}`,
            '-o', `ControlPersist=${KEEP_SECONDS}`,
            ...signInHostKeys(this.deps.dir, this.deps.knownHosts),
            '-o', 'StrictHostKeyChecking=ask',
            '-o', 'ForwardAgent=no'
        ]
    }

    /** `newKey`: the person takes the host key that machine shows now, in place of the one they said yes to here before. */
    async start(address: string, newKey = false): Promise<GroupAddStep> {
        this.cancel()
        const run = this.run
        const changed = this.changed
        this.changed = null
        const destination = remoteHostDestination(address)
        if (!destination || aliasMac(address.trim())) return { step: 'error', message: 'Use an address like you@studio.local, or a name from your ssh config.' }
        const cannot = this.deps.cannotAdd()
        if (cannot) return { step: 'error', message: cannot }
        try {
            privateFolder(this.deps.controlDir)
        } catch (error) {
            return { step: 'error', message: `Nothing was done: ${error instanceof Error ? error.message : error}.` }
        }
        fs.mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 })
        const { seen, knownAs } = await this.resolved(destination)
        const door: Door = { destination, address: address.trim(), seen }
        // only the app's own file, and only after it was said
        if (newKey && changed === knownAs) await this.forgetHostKey(knownAs)
        const tried = await this.try(destination)
        if (run !== this.run) return { step: 'error', message: 'Cancelled.' }
        if (tried.ok) {
            this.going = { door, knownAs, ownLogin: true, pty: null, added: null, shown: '' }
            return this.look()
        }
        if (/REMOTE HOST IDENTIFICATION HAS CHANGED/.test(tried.stderr)) {
            const now = /SHA256:[A-Za-z0-9+/]{43}/.exec(tried.stderr)?.[0] ?? 'not shown'
            const said = `${address.trim()} shows another ssh host key than before: ${now}. Either that Mac was set up anew, or another machine answers there. Nothing was done.`
            if (!/Offending .* key in .*known_hosts\.signin:\d+/.test(tried.stderr)) return { step: 'error', message: `${said} The key of before is in your own known hosts file, which CLI Manager does not change: if that Mac was set up anew, run ssh-keygen -R '${knownAs.replace(/[^\w.:[\]-]/g, '')}' and press Continue.` }
            this.changed = knownAs
            return { step: 'error', message: `${said} If it was set up anew, compare the key with the one shown on that Mac (Settings › Remote hosts › My Macs).`, newKey: true }
        }
        if (!/Permission denied|Host key verification failed|Too many authentication failures/i.test(tried.stderr)) {
            const why = maskSshLine(lastStderrLine(tried.stderr)) || 'No answer.'
            return { step: 'error', message: `Could not reach ${address.trim()}: ${why}`, remoteLogin: true }
        }
        this.going = { door, knownAs, ownLogin: false, pty: null, added: null, shown: '' }
        return { step: 'signin' }
    }

    private forgetHostKey(knownAs: string): Promise<void> {
        const file = path.join(this.deps.dir, 'known_hosts.signin')
        return new Promise((resolve) => {
            execFile('/usr/bin/ssh-keygen', ['-R', knownAs, '-f', file], { timeout: CONNECT_SECONDS * 1_000 }, () => {
                fs.rmSync(`${file}.old`, { force: true })
                resolve()
            })
        })
    }

    /** What the person typed as ssh reads it: an alias of their config means nothing on another Mac. */
    private resolved(destination: string): Promise<{ seen: Door['seen']; knownAs: string }> {
        return new Promise((resolve) => {
            execFile(this.deps.sshBinary ?? 'ssh', ['-G', destination], { timeout: CONNECT_SECONDS * 1_000 }, (_error, stdout) => {
                const value = (key: string): string | undefined => new RegExp(`^${key} (.+)$`, 'm').exec(stdout ?? '')?.[1]
                const [host, port] = [value('hostname'), Number(value('port'))]
                resolve({ seen: isGroupHost(host) && isPort(port) ? { host, port } : null, knownAs: value('hostkeyalias') ?? (port === 22 ? host ?? '' : `[${host}]:${port}`) })
            })
        })
    }

    /** The host keys ssh takes for that machine now: what the person said yes to, just now or before. */
    private async hostKeys(knownAs: string): Promise<string[]> {
        const files = [path.join(this.deps.dir, 'known_hosts.signin'), this.deps.knownHosts, '/etc/ssh/ssh_known_hosts']
        const found = await Promise.all(files.map((file) => new Promise<string>((resolve) => {
            execFile('/usr/bin/ssh-keygen', ['-F', knownAs, '-f', file], { timeout: CONNECT_SECONDS * 1_000 }, (_error, stdout) => resolve(stdout ?? ''))
        })))
        return found.join('\n').split('\n').filter((line) => !/^[#@]/.test(line)).map((line) => line.split(/\s+/).slice(1, 3).join(' '))
    }

    private try(destination: string): Promise<{ ok: boolean; stderr: string }> {
        return new Promise((resolve) => {
            // stderr of the kept connection's own process stays open: read until ssh itself has exited
            // a connection left from an earlier sign-in is not a key of the person's: it would be gone later
            const child = spawn(this.deps.sshBinary ?? 'ssh', ['-o', 'ControlPath=none', ...this.options(true), destination, 'exit 0'], { stdio: ['ignore', 'ignore', 'pipe'] })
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
        try {
            if (!(await this.deps.isOpen(door.destination))) return { step: 'error', message: `You are signed in, and CLI Manager does not answer on ${label}. Open it there (with its Control API on, Settings › Agents), then press Continue.`, again: true }
            info = readGroupInfo(await this.deps.ask(door.destination))
        } catch (error) {
            if (error instanceof NothingSaid) return { step: 'error', message: `CLI Manager on ${label} is too old for groups. Update it there, then press Continue.`, again: true }
            return { step: 'error', message: `Could not look at ${label}: ${error instanceof Error ? error.message : 'no answer'}`, again: true }
        }
        if (run !== this.run) return { step: 'error', message: 'Cancelled.' }
        if (info?.mac.userRefused) return { step: 'error', message: userRefusedText(info.mac.name) }
        const reach = info?.mac.reach
        if (!info || !reach) return { step: 'error', message: `CLI Manager on ${label} did not say how it is reached. Update it there, then press Continue.`, again: true }
        const { id, name } = info.mac
        const me = this.deps.me()
        const macs = this.deps.macs()
        if (id === me.id) return { step: 'error', message: `${label} is this Mac.` }
        const again = this.deps.waitsForSignIn(id)
        if (!again && macs.some((mac) => mac.id === id)) return { step: 'error', message: `${name} is one of your Macs already.` }
        // one that was taken out here while nothing reached it still says it is in this group
        if (!again && info.group && this.deps.isInAnotherGroup(id, info.group)) {
            const others = liveRows(info.group).filter((row) => row.id !== id).map((row) => row.name)
            return { step: 'error', message: `${name} is in a group with ${others.join(', ') || 'other Macs'}. Take it out there first.` }
        }
        if (!reach.hostKey) return { step: 'error', message: GROUP_PROBLEM_TEXT.no_host_key, again: true }
        if (!(await this.hostKeys(going.knownAs)).includes(reach.hostKey)) {
            return { step: 'error', message: `${name} names another ssh host key than the machine you signed in to at ${label} has. It is not added, and nothing was changed.` }
        }
        if (run !== this.run) return { step: 'error', message: 'Cancelled.' }
        if (again) {
            const answer = this.deps.signedInAgain(id, reach.hostKey, door, going.ownLogin)
            if (!answer.ok) return { step: 'error', message: answer.message }
            // the connection stays: the Mac is told over it
            this.going = null
            return { step: 'done' }
        }
        const seen = door.seen
        const hosts = [...new Set([...reach.hosts, ...(seen ? [seen.host] : [])])].slice(0, 4)
        if (!hosts.length) return { step: 'error', message: `${name} gave no address the other Macs could use.`, again: true }
        const card: GroupCard = { rev: 0, user: reach.user, port: reach.port !== 22 ? reach.port : seen?.port ?? reach.port, hosts, hostKey: reach.hostKey }
        going.added = { id, name, ownLogin: going.ownLogin, card, door, said: { group: info.group, left: info.left } }
        going.shown = this.members()
        const all = [{ id: me.id, name: me.name, off: false }, ...macs.filter((mac) => mac.id !== me.id)]
        const plan: GroupAddPlan = {
            name, address: label, version: info.mac.version ?? '', fingerprint: keyFingerprint(reach.hostKey), sameNetwork: !hosts.some((host) => host.endsWith('.ts.net')),
            macs: [...all.map((mac) => mac.name), name],
            lines: [{ name, count: all.length }, ...all.map((mac) => ({ name: mac.name, count: 1 }))],
            leftOut: this.deps.leftOut(),
            off: all.filter((mac) => mac.off).map((mac) => mac.name)
        }
        return { step: 'confirm', plan }
    }

    private members(): string {
        return this.deps.macs().map((mac) => mac.id).sort().join()
    }

    /** `changed`: the list the person saw is not the one there is now; `look` again gives the new one. */
    async confirm(): Promise<GroupAnswer & { changed?: true }> {
        const going = this.going
        const run = this.run
        if (!going?.added) return { ok: false, message: 'Start again with the address.' }
        const members = going.shown ? going.shown.split(',') : []
        const isChanged = (): boolean => this.members() !== going.shown
        if (isChanged()) return { ok: false, message: CHANGED_SINCE_SHOWN, changed: true }
        const answer = await this.deps.confirm(going.added, { shown: { members, logins: [] }, isWanted: () => run === this.run })
        // the connection is left open: the new Mac is told over it, and then it is closed (`MacGroup.closeDoor`)
        if (answer.ok && this.going === going) this.going = null
        return !answer.ok && isChanged() ? { ...answer, changed: true } : answer
    }

    cancel(): void {
        this.run += 1
        const going = this.going
        this.going = null
        going?.pty?.kill()
        if (!going || going.ownLogin) return
        this.closeConnection(going.door.destination)
    }

    closeConnection(destination: string): void {
        spawn(this.deps.sshBinary ?? 'ssh', ['-O', 'exit', '-o', `ControlPath=${signInControlPath(this.deps.controlDir)}`, destination], { stdio: 'ignore' }).on('error', () => undefined)
    }
}
