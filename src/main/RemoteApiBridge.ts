import { spawn } from 'child_process'
import { join } from 'path'
import { isValidRemoteHost, shQuote } from '../shared/remoteSession'

export const REMOTE_API_RETRY_MS = 60_000
const REMOTE_API_SSH_TIMEOUT_MS = 15_000
const HOST_DISCOVERY_DIR = '.climanager'
const HOST_DISCOVERY_FILE = 'control-api.json'
const FOREIGN_DISCOVERY_EXIT = 3

export interface RemoteApiTarget {
    port: number
    token: string
}

export interface RemoteApiBridgeDeps {
    apiTarget: () => RemoteApiTarget | null
    instanceId: string
    pid: number
    controlDir: string
    sshBinary?: string
    now?: () => number
    log?: (line: string) => void
}

export type RemoteApiHostStatus =
    | { state: 'ready'; port: number }
    | { state: 'forward_failed'; port: number; at: number }
    | { state: 'foreign_discovery'; port: number; at: number }
    | { state: 'write_failed'; port: number; at: number }

interface HostRecord {
    status: RemoteApiHostStatus
    target: RemoteApiTarget
}

export function remoteForwardSpec(port: number): string {
    return `127.0.0.1:${port}:127.0.0.1:${port}`
}

export function hostDiscoveryJson(target: RemoteApiTarget, instanceId: string, pid: number): string {
    const url = `http://127.0.0.1:${target.port}`
    return JSON.stringify({ url, mcpUrl: `${url}/mcp`, token: target.token, pid, remoteFrom: instanceId }, null, 2) + '\n'
}

export function writeHostDiscoveryScript(): string {
    const file = `"$HOME"/${HOST_DISCOVERY_DIR}/${HOST_DISCOVERY_FILE}`
    return [
        'umask 077',
        `mkdir -p "$HOME"/${HOST_DISCOVERY_DIR} || exit 1`,
        `if [ -f ${file} ] && ! grep -q '"remoteFrom"' ${file}; then cat > /dev/null; exit ${FOREIGN_DISCOVERY_EXIT}; fi`,
        `tmp=${file}.$$`,
        `cat > "$tmp" && chmod 600 "$tmp" && mv -f "$tmp" ${file}`
    ].join('\n')
}

export function removeHostDiscoveryScript(instanceId: string): string {
    const file = `"$HOME"/${HOST_DISCOVERY_DIR}/${HOST_DISCOVERY_FILE}`
    return `[ -f ${file} ] && grep -qF ${shQuote(`"remoteFrom": "${instanceId}"`)} ${file} && rm -f ${file}; exit 0`
}

export class RemoteApiBridge {
    private readonly hosts = new Map<string, HostRecord>()
    private readonly busy = new Set<string>()

    constructor(private readonly deps: RemoteApiBridgeDeps) {}

    status(host: string): RemoteApiHostStatus | undefined {
        return this.hosts.get(host)?.status
    }

    async hostReachable(host: string): Promise<void> {
        if (!isValidRemoteHost(host) || this.busy.has(host)) return
        const wanted = this.deps.apiTarget()
        const record = this.hosts.get(host)
        if (!this.needsWork(record, wanted)) return
        this.busy.add(host)
        try {
            await this.reconcile(host, record, wanted)
        } finally {
            this.busy.delete(host)
        }
    }

    hostLost(host: string): void {
        this.hosts.delete(host)
    }

    withdrawAll(): void {
        for (const [host, record] of this.hosts) {
            this.spawnDetached(['-O', 'cancel', '-R', remoteForwardSpec(record.target.port), host])
            this.spawnDetached([host, this.shellCommand(removeHostDiscoveryScript(this.deps.instanceId))])
        }
        this.hosts.clear()
    }

    private needsWork(record: HostRecord | undefined, wanted: RemoteApiTarget | null): boolean {
        if (!record) return wanted !== null
        if (!wanted) return true
        if (record.target.port !== wanted.port || record.target.token !== wanted.token) return true
        if (record.status.state === 'ready') return false
        return this.now() - record.status.at >= REMOTE_API_RETRY_MS
    }

    private async reconcile(host: string, record: HostRecord | undefined, wanted: RemoteApiTarget | null): Promise<void> {
        const portChanged = record !== undefined && (!wanted || record.target.port !== wanted.port)
        if (record && portChanged) {
            await this.ssh(['-O', 'cancel', '-R', remoteForwardSpec(record.target.port), host])
        }
        if (!wanted) {
            if (record) await this.ssh([host, this.shellCommand(removeHostDiscoveryScript(this.deps.instanceId))])
            this.hosts.delete(host)
            this.log(`${host}: withdrawn`)
            return
        }
        if (!record || portChanged || record.status.state === 'forward_failed') {
            const forwarded = await this.ssh(['-O', 'forward', '-R', remoteForwardSpec(wanted.port), host])
            if (forwarded !== 0) {
                this.hosts.set(host, { target: wanted, status: { state: 'forward_failed', port: wanted.port, at: this.now() } })
                this.log(`${host}: could not forward port ${wanted.port} (ssh exit ${forwarded})`)
                return
            }
        }
        const written = await this.ssh([host, this.shellCommand(writeHostDiscoveryScript())], hostDiscoveryJson(wanted, this.deps.instanceId, this.deps.pid))
        if (written === FOREIGN_DISCOVERY_EXIT) {
            this.hosts.set(host, { target: wanted, status: { state: 'foreign_discovery', port: wanted.port, at: this.now() } })
            this.log(`${host}: ~/${HOST_DISCOVERY_DIR}/${HOST_DISCOVERY_FILE} belongs to an app on that host; left alone`)
            return
        }
        if (written !== 0) {
            this.hosts.set(host, { target: wanted, status: { state: 'write_failed', port: wanted.port, at: this.now() } })
            this.log(`${host}: could not write the discovery file (ssh exit ${written})`)
            return
        }
        this.hosts.set(host, { target: wanted, status: { state: 'ready', port: wanted.port } })
        this.log(`${host}: Control API reachable at 127.0.0.1:${wanted.port}`)
    }

    private shellCommand(script: string): string {
        return `exec /bin/sh -c ${shQuote(script)}`
    }

    private baseArgs(): string[] {
        return ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', `ControlPath=${join(this.deps.controlDir, '%C')}`]
    }

    private ssh(args: string[], stdin?: string): Promise<number | null> {
        return new Promise((resolve) => {
            let child
            try {
                child = spawn(this.deps.sshBinary ?? 'ssh', [...this.baseArgs(), ...args], { stdio: [stdin === undefined ? 'ignore' : 'pipe', 'ignore', 'ignore'] })
            } catch {
                resolve(null)
                return
            }
            const timer = setTimeout(() => child.kill('SIGKILL'), REMOTE_API_SSH_TIMEOUT_MS)
            child.on('error', () => {
                clearTimeout(timer)
                resolve(null)
            })
            child.on('close', (code) => {
                clearTimeout(timer)
                resolve(code)
            })
            if (stdin !== undefined && child.stdin) {
                child.stdin.on('error', () => undefined)
                child.stdin.end(stdin)
            }
        })
    }

    private spawnDetached(args: string[]): void {
        try {
            const child = spawn(this.deps.sshBinary ?? 'ssh', [...this.baseArgs(), ...args], { stdio: 'ignore', detached: true })
            child.on('error', () => undefined)
            child.unref()
        } catch {
            return
        }
    }

    private now(): number {
        return this.deps.now?.() ?? Date.now()
    }

    private log(line: string): void {
        ;(this.deps.log ?? ((text: string) => console.log(text)))(`[remote-api] ${line}`)
    }
}
