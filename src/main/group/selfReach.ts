import { execFile } from 'child_process'
import { createHash } from 'crypto'
import fs from 'fs'
import net from 'net'
import os from 'os'
import { isEd25519Key, isGroupHost, isGroupUser, isPort, type GroupProblem } from '../../shared/macGroup'

const HOST_KEY_FILE = '/etc/ssh/ssh_host_ed25519_key.pub'
const SSH_PORT = 22
const ASK_MS = 5_000

/** How this Mac is signed in to, as it knows it itself. Read only: nothing here turns anything on. */
export interface SelfReach {
    user: string
    port: number
    /** Its Tailscale name first, then its name on the local network. */
    hosts: string[]
    hostKey: string | null
    /** Null: it can be signed in to. */
    problem: Extract<GroupProblem, 'remote_login_off' | 'user_not_allowed' | 'user_name' | 'no_host_key'> | null
}

export function keyFingerprint(key: string): string {
    return `SHA256:${createHash('sha256').update(Buffer.from(key.split(' ')[1] ?? '', 'base64')).digest('base64').replace(/=+$/, '')}`
}

function output(file: string, args: string[]): Promise<{ code: number; text: string }> {
    return new Promise((resolve) => {
        execFile(file, args, { timeout: ASK_MS }, (error, stdout, stderr) => {
            const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0
            resolve({ code, text: `${stdout}${stderr}`.trim() })
        })
    })
}

function listens(port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = net.connect({ host: '127.0.0.1', port })
        const end = (answer: boolean): void => {
            socket.destroy()
            resolve(answer)
        }
        socket.setTimeout(ASK_MS, () => end(false))
        socket.once('connect', () => end(true))
        socket.once('error', () => end(false))
    })
}

/** «Only these users» in Remote Login is a local group; a Mac without it lets every user in. */
async function userAllowed(user: string): Promise<boolean> {
    const said = await output('/usr/bin/dsmemberutil', ['checkmembership', '-U', user, '-G', 'com.apple.access_ssh'])
    return !(said.code === 0 && /is not a member/.test(said.text))
}

/** Test mode only: a throwaway sshd stands for this Mac's own. */
function testReach(): SelfReach | null {
    const file = process.env.CLIMANGER_TEST_USERDATA ? process.env.CLIMANAGER_TEST_GROUP_SELF : undefined
    if (!file) return null
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<SelfReach>
    return { user: raw.user ?? os.userInfo().username, port: isPort(raw.port) ? raw.port : SSH_PORT, hosts: (raw.hosts ?? []).filter(isGroupHost), hostKey: isEd25519Key(raw.hostKey) ? raw.hostKey : null, problem: raw.problem ?? null }
}

export async function readSelfReach(tailscaleName: () => Promise<string | null>): Promise<SelfReach> {
    const fake = testReach()
    if (fake) return fake
    // a test without its own sshd must not hand out this Mac's
    if (process.env.CLIMANGER_TEST_USERDATA) return { user: 'test', port: SSH_PORT, hosts: [], hostKey: null, problem: 'no_host_key' }
    const user = os.userInfo().username
    const [name, tailscale, on, allowed] = await Promise.all([output('/usr/sbin/scutil', ['--get', 'LocalHostName']), tailscaleName().catch(() => null), listens(SSH_PORT), userAllowed(user)])
    const hosts = [tailscale?.replace(/\.$/, ''), name.code === 0 && name.text ? `${name.text}.local` : null].filter(isGroupHost)
    let hostKey: string | null = null
    try {
        const key = fs.readFileSync(HOST_KEY_FILE, 'utf8').trim().split(/\s+/).slice(0, 2).join(' ')
        hostKey = isEd25519Key(key) ? key : null
    } catch {
        // Remote Login never was on: macOS makes the key when it is first used
    }
    const problem = !isGroupUser(user) ? 'user_name' : !on ? 'remote_login_off' : !allowed ? 'user_not_allowed' : !hostKey ? 'no_host_key' : null
    return { user, port: SSH_PORT, hosts, hostKey, problem }
}
