import { execFile, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { aliasMac, appLogin, groupAlias, isEd25519Key, type GroupCard, type GroupData } from '../../shared/macGroup'
import { remoteHostDestination, type RemoteHost } from '../../shared/remoteHosts'
import { shQuote } from '../../shared/remoteSession'

/** The app's own folder for the group: its key, the other Macs' host keys, ssh's config for them and the gate. */
export const groupDir = (): string => path.join(process.env.CLIMANAGER_HOME ?? path.join(os.homedir(), '.climanager'), 'group')

/** Where the entries lead that the person made: ssh goes there without the app's config, so with their own keys. */
export const ownDestinations = (entries: readonly RemoteHost[]): string[] => entries.flatMap((entry) => {
    const destination = remoteHostDestination(entry.target)
    return destination && !aliasMac(destination) ? [destination] : []
})

/**
 * ssh's options for a destination: a member reached with the app's key is known only to the app's own config, so ssh gets
 * it with `-F`. Every other destination is the person's and goes through their config as always.
 */
export function groupSshArgs(destination: string, dir = groupDir()): string[] {
    return aliasMac(destination) ? ['-F', path.join(dir, 'config')] : []
}

/**
 * Where ssh keeps a connection open. `%C` is the machine, port and user, however it was named: a member reached with the
 * app's key must not go through a connection of the person's own key, which our line and the gate never see.
 */
export const sshControlPath = (destination: string, controlDir: string): string => path.join(controlDir, aliasMac(destination) ? 'g-%C' : '%C')
/** The connection a person signed in for, by hand: only for looking at a new Mac and telling it. */
export const signInControlPath = (controlDir: string): string => path.join(controlDir, 'in-%C')

/**
 * Which host key ssh takes while a Mac is being added: one the person says yes to goes into the app's own file, theirs is
 * only read. Every call about that Mac needs these, also one that opens a connection of its own.
 */
export const signInHostKeys = (dir: string, knownHosts: string): string[] => [
    '-o', `UserKnownHostsFile="${path.join(dir, 'known_hosts.signin')}" "${knownHosts}"`,
    '-o', 'HostKeyAlgorithms=ssh-ed25519',
    '-o', 'UpdateHostKeys=no'
]

/** Written beside and renamed: another Mac may be reading it over ssh. */
export function writePrivate(file: string, text: string, mode = 0o600): void {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    try {
        if (fs.readFileSync(file, 'utf8') === text && (fs.statSync(file).mode & 0o777) === mode) return
    } catch {
        // not there yet
    }
    const temp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(temp, text, { mode })
    fs.chmodSync(temp, mode)
    fs.renameSync(temp, file)
}

/**
 * ssh's kept connections live in a folder with a name anyone can guess: one that is a link, or another user's, would hand
 * them this Mac's connections.
 */
export function privateFolder(dir: string): string {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const stat = fs.lstatSync(dir)
    if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) throw new Error(`${dir} is not this user's own folder`)
    if ((stat.mode & 0o077) !== 0) fs.chmodSync(dir, 0o700)
    return dir
}

/** `ssh-ed25519 …` without its comment, or null. */
export function readPublicKey(file: string): string | null {
    try {
        const key = fs.readFileSync(file, 'utf8').trim().split(/\s+/).slice(0, 2).join(' ')
        return isEd25519Key(key) ? key : null
    } catch {
        return null
    }
}

let making: Promise<string> | null = null

/** This Mac's key for the group, made if it has none; the public half. The private half stays in `dir`, 0600. */
export async function ensureGroupKey(dir = groupDir()): Promise<string> {
    const file = path.join(dir, 'id_ed25519')
    const kept = fs.existsSync(file) ? readPublicKey(`${file}.pub`) : null
    if (kept) return kept
    making ??= new Promise<string>((resolve, reject) => {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        fs.chmodSync(dir, 0o700)
        const temp = path.join(dir, `.new-key-${process.pid}`)
        for (const name of [temp, `${temp}.pub`]) fs.rmSync(name, { force: true })
        execFile('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'climanager-group', '-f', temp], { timeout: 20_000 }, (error) => {
            try {
                const key = error ? null : readPublicKey(`${temp}.pub`)
                if (!key) throw new Error('ssh-keygen made no key')
                fs.renameSync(`${temp}.pub`, `${file}.pub`)
                fs.renameSync(temp, file)
                resolve(key)
            } catch (failed) {
                reject(failed)
            }
        })
    }).finally(() => { making = null })
    return making
}

export function forgetGroupKey(dir = groupDir()): void {
    for (const name of ['id_ed25519', 'id_ed25519.pub']) fs.rmSync(path.join(dir, name), { force: true })
}

/**
 * What sshd runs in place of every command of a member (`command=` in our line): is that Mac still one, then the command
 * or a login shell, as sshd itself would. It also writes down the connection, so removing the Mac can end it — and asks
 * again after that: a Mac taken off the list in between is either refused here or found by its note. If this file is
 * gone, or the note cannot be written, nobody gets in. Some login shells stay between sshd and this script.
 */
export const GATE = `#!/bin/sh
# CLI Manager: another Mac of your group signs in here (Settings > Remote hosts > My Macs).
d=$(/usr/bin/dirname "$0")
mac=$1
member() { [ -n "$mac" ] && [ -e "$d/members/$mac" ] || { echo 'climanager: this Mac is not in the group' >&2; exit 77; }; }
member
p=$PPID
case $(/bin/ps -o ucomm= -p "$p") in
sshd*) ;;
*)  q=$(/bin/ps -o ppid= -p "$p" | /usr/bin/tr -d ' ')
    case $(/bin/ps -o ucomm= -p "$q" 2>/dev/null) in sshd*) p=$q ;; esac ;;
esac
note="$d/open/.$mac.$p.$$"
(umask 077; LC_ALL=C TZ=UTC /bin/ps -o lstart= -p "$p" > "$note" && [ -s "$note" ] && /bin/mv -f "$note" "$d/open/$mac.$p") 2>/dev/null || { /bin/rm -f "$note" 2>/dev/null; echo 'climanager: this connection could not be written down there' >&2; exit 77; }
member
if [ -n "$SSH_ORIGINAL_COMMAND" ]; then exec "\${SHELL:-/bin/sh}" -c "$SSH_ORIGINAL_COMMAND"; fi
exec "\${SHELL:-/bin/sh}" -l
`

export const gatePath = (dir = groupDir()): string => path.join(dir, 'gate')

/** The members the gate lets in: exactly these. */
export function writeGate(macIds: readonly string[], dir = groupDir()): void {
    writePrivate(gatePath(dir), GATE, 0o700)
    for (const name of ['members', 'open']) fs.mkdirSync(path.join(dir, name), { recursive: true, mode: 0o700 })
    const members = path.join(dir, 'members')
    for (const name of fs.readdirSync(members)) if (!macIds.includes(name)) fs.rmSync(path.join(members, name), { force: true })
    for (const id of macIds) if (!fs.existsSync(path.join(members, id))) fs.writeFileSync(path.join(members, id), '', { mode: 0o600 })
}

/** The connections the gate wrote down, by the Mac that signed in; one whose process is another one by now is forgotten. */
export function openConnections(dir = groupDir()): Array<{ macId: string; pid: number; started: string }> {
    const open = path.join(dir, 'open')
    let names: string[]
    try {
        names = fs.readdirSync(open)
    } catch {
        return []
    }
    const noted = names.flatMap((name) => {
        const match = /^([A-Za-z0-9-]{1,64})\.([1-9][0-9]{0,9})$/.exec(name)
        try {
            return match ? [{ name, macId: match[1], pid: Number(match[2]), started: fs.readFileSync(path.join(open, name), 'utf8').trim() }] : []
        } catch {
            return []
        }
    })
    const starts = startsOf(noted.map((entry) => entry.pid))
    // nothing is known of them now: a note that is lost is a connection nobody ends
    if (!starts) return noted.filter((entry) => entry.started).map(({ macId, pid, started }) => ({ macId, pid, started }))
    return noted.flatMap(({ name, macId, pid, started }) => {
        if (!started) return []
        if (starts.get(pid) === started) return [{ macId, pid, started }]
        fs.rmSync(path.join(open, name), { force: true })
        return []
    })
}

/** When each process started, as the gate writes it; null when ps did not run. A number used again starts at another time. */
function startsOf(pids: readonly number[]): Map<number, string> | null {
    if (!pids.length) return new Map()
    // ps ends with 1 when one of them is gone, and still says the rest
    const { stdout, stderr, error, status } = spawnSync('/bin/ps', ['-o', 'pid=,lstart=', '-p', pids.join(',')], { encoding: 'utf8', timeout: 5_000, env: { LC_ALL: 'C', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'pipe'] })
    if (error || status === null || status > 1 || stderr) return null
    return new Map(stdout.split('\n').flatMap((line): Array<[number, string]> => {
        const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line)
        return match ? [[Number(match[1]), match[2]]] : []
    }))
}

const END_GRACE_MS = 2_000

/** Ends the open connections of every Mac but `kept`: taking its line out stops only the next login. */
export function endConnections(kept: readonly string[], dir = groupDir()): number {
    let ended = 0
    for (const { macId, pid, started } of openConnections(dir)) {
        if (kept.includes(macId) || startsOf([pid])?.get(pid) !== started) continue
        try {
            process.kill(pid, 'SIGTERM')
            ended += 1
        } catch {
            continue // ended by itself
        }
        setTimeout(() => {
            if (startsOf([pid])?.get(pid) === started) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
        }, END_GRACE_MS).unref()
    }
    return ended
}

/** Our line for a member, or null when this folder's name cannot stand in one. */
export function gateLine(groupId: string, macId: string, key: string, dir = groupDir()): string | null {
    const gate = gatePath(dir)
    // eslint-disable-next-line no-control-regex
    if (/["\\\u0000-\u001f]/.test(gate) || !isEd25519Key(key)) return null
    return `restrict,pty,command="${shQuote(gate)} ${macId}" ${key} climanager-group:${groupId}:${macId}`
}

/** ssh's config and known hosts for the members this Mac opens with the app's key. `chosen`: the name that answered. */
export function writeSshConfig(group: GroupData | null, me: string, chosen: Record<string, string>, dir = groupDir(), leaving: Readonly<Record<string, GroupCard>> = {}): void {
    const cards: Record<string, GroupCard> = { ...leaving }
    for (const row of group?.rows ?? []) if (appLogin(group!, me, row.id) && group!.cards?.[row.id]?.hostKey) cards[row.id] = group!.cards[row.id]
    const reached = Object.entries(cards)
    const quoted = (name: string): string => `"${path.join(dir, name)}"`
    const blocks = reached.map(([id, card]) => {
        return [
            `Host ${groupAlias(id)}`,
            `  HostName ${chosen[id] && card.hosts.includes(chosen[id]) ? chosen[id] : card.hosts[0]}`,
            `  Port ${card.port}`,
            `  User ${card.user}`,
            `  HostKeyAlias ${groupAlias(id)}`,
            `  IdentityFile ${quoted('id_ed25519')}`,
            '  IdentitiesOnly yes',
            '  IdentityAgent none',
            '  PreferredAuthentications publickey',
            `  UserKnownHostsFile ${quoted('known_hosts')}`,
            '  GlobalKnownHostsFile /dev/null',
            '  StrictHostKeyChecking yes',
            '  HostKeyAlgorithms ssh-ed25519',
            '  UpdateHostKeys no',
            '  ForwardAgent no'
        ].join('\n')
    })
    if (!reached.length && !fs.existsSync(path.join(dir, 'config'))) return
    writePrivate(path.join(dir, 'known_hosts'), reached.map(([id, card]) => `${groupAlias(id)} ${card.hostKey}\n`).join(''))
    writePrivate(path.join(dir, 'config'), `# Written by CLI Manager for the Macs of your group; not a part of ~/.ssh/config.\n\n${blocks.join('\n\n')}\n`)
}
