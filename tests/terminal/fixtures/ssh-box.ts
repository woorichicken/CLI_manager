import { execFileSync, spawn, spawnSync, type ChildProcess } from 'child_process'
import { removeTestPath } from '../../runTemp'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { shQuote } from '../../../src/shared/remoteSession'
import { removeFolder } from './remove-folder'

/**
 * One Mac with a real sshd of its own on loopback and a home in a temp folder. The sshd sets HOME for what it runs, so a
 * command signed in there works on that folder; ssh gets a config of its own too. This Mac's `~/.ssh`, `~/.climanager` and
 * sshd are neither read nor written.
 */
export interface SshBox {
    name: string
    root: string
    home: string
    groupDir: string
    keysFile: string
    /** ssh as this Mac's person runs it: their config is `<root>/ssh_config`. */
    ssh: string
    controlDir: string
    port: number
    hostKey(): string
    /** Starts sshd again, with another host key when asked. */
    restart(newKey?: boolean): Promise<void>
    stop(): void
    log(): string
}

const user = os.userInfo().username
const publicPart = (file: string): string => fs.readFileSync(file, 'utf8').trim().split(' ').slice(0, 2).join(' ')

export function keygen(file: string, passphrase = ''): string {
    for (const name of [file, `${file}.pub`]) fs.rmSync(name, { force: true })
    execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', passphrase, '-C', '', '-f', file])
    return publicPart(`${file}.pub`)
}

function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer()
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address() as net.AddressInfo
            server.close(() => resolve(port))
        })
    })
}

async function answers(port: number): Promise<void> {
    for (let i = 0; i < 100; i++) {
        const up = await new Promise<boolean>((resolve) => {
            const socket = net.connect(port, '127.0.0.1')
            socket.once('connect', () => { socket.destroy(); resolve(true) })
            socket.once('error', () => resolve(false))
        })
        if (up) return
        await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error('the throwaway sshd did not start')
}

export async function sshBox(name: string): Promise<SshBox> {
    // short: a ControlPath under it is a unix socket
    const root = fs.mkdtempSync('/tmp/clmac.')
    try {
        return await startBox(name, root)
    } catch (error) {
        removeTestPath(root)
        throw error
    }
}

async function startBox(name: string, root: string): Promise<SshBox> {
    const home = path.join(root, 'home')
    const sshDir = path.join(home, '.ssh')
    fs.mkdirSync(sshDir, { recursive: true, mode: 0o700 })
    const keysFile = path.join(sshDir, 'authorized_keys')
    const controlDir = path.join(root, 'cm')
    fs.mkdirSync(controlDir, { mode: 0o700 })
    const port = await freePort()
    const hostFile = path.join(root, 'host')
    keygen(hostFile)
    keygen(path.join(sshDir, 'id_person'))
    fs.writeFileSync(path.join(sshDir, 'known_hosts'), '# the person wrote this\n', { mode: 0o600 })
    fs.writeFileSync(path.join(root, 'ssh_config'), '')
    const ssh = path.join(root, 'ssh')
    fs.writeFileSync(ssh, ['#!/bin/sh', 'for a in "$@"; do [ "$a" = -F ] && exec /usr/bin/ssh "$@"; done', `exec /usr/bin/ssh -F ${shQuote(path.join(root, 'ssh_config'))} "$@"`, ''].join('\n'), { mode: 0o755 })
    const logFile = path.join(root, 'sshd.log')
    let child: ChildProcess | null = null
    const box: SshBox = {
        name, root, home, groupDir: path.join(home, '.climanager', 'group'), keysFile, ssh, controlDir, port,
        hostKey: () => publicPart(`${hostFile}.pub`),
        restart: async (newKey = false) => {
            box.stop()
            if (newKey) keygen(hostFile)
            fs.writeFileSync(path.join(root, 'sshd_config'), [
                `Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${hostFile}`, `AuthorizedKeysFile ${keysFile}`, 'PidFile none', 'StrictModes no', 'UsePAM no',
                'PasswordAuthentication no', 'KbdInteractiveAuthentication no', 'LogLevel VERBOSE',
                // every Mac here has the one address: a refused login of one would shut the others out for a while
                'PerSourcePenalties no',
                `SetEnv HOME=${home} CLIMANAGER_HOME=${path.join(home, '.climanager')} SHELL=/bin/sh ZDOTDIR=${home}`, ''
            ].join('\n'))
            const out = fs.openSync(logFile, 'a')
            child = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', path.join(root, 'sshd_config')], { stdio: ['ignore', out, out] })
            fs.closeSync(out)
            await answers(port)
        },
        stop: () => {
            if (!child?.pid) return
            // its open connections too: they are children of this sshd
            spawnSync('/usr/bin/pkill', ['-KILL', '-P', String(child.pid)])
            child.kill('SIGKILL')
            child = null
        },
        log: () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '')
    }
    await box.restart()
    return box
}

/** `from` can sign in to `to` with a key of the person's, by the alias `to` of their ssh config. */
export function ownLogin(from: SshBox, to: SshBox, options: { alias?: string; keyFile?: string; known?: boolean } = {}): void {
    const alias = options.alias ?? to.name
    const key = options.keyFile ?? path.join(from.home, '.ssh', 'id_person')
    const kept = fs.existsSync(to.keysFile) ? fs.readFileSync(to.keysFile, 'utf8') : ''
    fs.writeFileSync(to.keysFile, `${kept}${kept && !kept.endsWith('\n') ? '\n' : ''}${publicPart(`${key}.pub`)} the person's key of ${from.name}\n`, { mode: 0o600 })
    fs.appendFileSync(path.join(from.root, 'ssh_config'), [
        `Host ${alias}`, '  HostName 127.0.0.1', `  Port ${to.port}`, `  User ${user}`, `  IdentityFile "${key}"`, '  IdentitiesOnly yes', '  IdentityAgent none',
        `  UserKnownHostsFile "${path.join(from.home, '.ssh', 'known_hosts')}"`, '  GlobalKnownHostsFile /dev/null', ''
    ].join('\n'))
    if (options.known !== false) fs.appendFileSync(path.join(from.home, '.ssh', 'known_hosts'), `[127.0.0.1]:${to.port} ${to.hostKey()}\n`)
}

/** Runs `command` over ssh as the app on `from` would; stdout and stderr together. */
export function sshRun(from: SshBox, args: string[], input = ''): { code: number | null; text: string } {
    const done = spawnSync(from.ssh, ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', ...args], { input, encoding: 'utf8', timeout: 15_000 })
    return { code: done.status, text: `${done.stdout}${done.stderr}`.trim() }
}

export async function closeBoxes(boxes: SshBox[]): Promise<void> {
    for (const box of boxes) {
        for (const name of fs.existsSync(box.controlDir) ? fs.readdirSync(box.controlDir) : []) {
            spawnSync('/usr/bin/ssh', ['-F', '/dev/null', '-O', 'exit', '-o', `ControlPath=${path.join(box.controlDir, name)}`, 'x'], { stdio: 'ignore', timeout: 3_000 })
        }
        box.stop()
        await removeFolder(box.root)
    }
}
