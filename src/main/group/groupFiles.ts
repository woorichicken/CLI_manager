import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { aliasMac, appLogin, groupAlias, isEd25519Key, type GroupData } from '../../shared/macGroup'
import { shQuote } from '../../shared/remoteSession'

/** The app's own folder for the group: its key, the other Macs' host keys, ssh's config for them and the gate. */
export const groupDir = (): string => path.join(process.env.CLIMANAGER_HOME ?? path.join(os.homedir(), '.climanager'), 'group')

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
            const key = error ? null : readPublicKey(`${temp}.pub`)
            if (!key) return reject(new Error('ssh-keygen made no key'))
            fs.renameSync(`${temp}.pub`, `${file}.pub`)
            fs.renameSync(temp, file)
            resolve(key)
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

/** Our line for a member, or null when this folder's name cannot stand in one. */
export function gateLine(groupId: string, macId: string, key: string, dir = groupDir()): string | null {
    const gate = gatePath(dir)
    // eslint-disable-next-line no-control-regex
    if (/["\\\u0000-\u001f]/.test(gate) || !isEd25519Key(key)) return null
    return `restrict,pty,command="${shQuote(gate)} ${macId}" ${key} climanager-group:${groupId}:${macId}`
}

/** ssh's config and known hosts for the members this Mac opens with the app's key. `chosen`: the name that answered. */
export function writeSshConfig(group: GroupData | null, me: string, chosen: Record<string, string>, dir = groupDir()): void {
    const reached = group ? group.rows.filter((row) => appLogin(group, me, row.id) && group.cards?.[row.id]?.hostKey) : []
    const quoted = (name: string): string => `"${path.join(dir, name)}"`
    const blocks = reached.map((row) => {
        const card = group!.cards![row.id]
        return [
            `Host ${groupAlias(row.id)}`,
            `  HostName ${chosen[row.id] && card.hosts.includes(chosen[row.id]) ? chosen[row.id] : card.hosts[0]}`,
            `  Port ${card.port}`,
            `  User ${card.user}`,
            `  HostKeyAlias ${groupAlias(row.id)}`,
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
    writePrivate(path.join(dir, 'known_hosts'), reached.map((row) => `${groupAlias(row.id)} ${group!.cards![row.id].hostKey}\n`).join(''))
    writePrivate(path.join(dir, 'config'), `# Written by CLI Manager for the Macs of your group; not a part of ~/.ssh/config.\n\n${blocks.join('\n\n')}\n`)
}
