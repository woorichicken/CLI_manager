import { exec } from 'child_process'
import { BrowserWindow, ipcMain } from 'electron'
import { PortInfo } from '../shared/types'
import { promisify } from 'util'

const execAsync = promisify(exec)
const LIST_LISTENERS = 'lsof -i -P -n -sTCP:LISTEN'
/** Refresh waits for the read that runs: one that never ends would stop the list for good. */
const READ_LIMIT = { timeout: 10_000 }

/** The program's own port: a connected UDP socket is listed as `127.0.0.1:51348->127.0.0.1:9`. */
function ownPort(address: string | undefined): number | undefined {
    const port = address?.match(/:(\d+)/)
    return port ? parseInt(port[1]) : undefined
}

function samePorts(previous: PortInfo[], ports: PortInfo[]): boolean {
    return previous.length === ports.length && ports.every(({ port, pid, command, cwd }, i) => {
        const prior = previous[i]
        return prior.port === port && prior.pid === pid && prior.command === command && prior.cwd === cwd
    })
}

interface PortScan {
    force: boolean
    done: Promise<void>
    /** The one scan that follows, for everyone who asked while this one ran. */
    next?: Promise<void>
}

export class PortManager {
    private interval: NodeJS.Timeout | null = null
    private lastPorts?: PortInfo[]
    private activeScan?: PortScan

    constructor(private readonly isEnabled: () => boolean = () => true) {
        ipcMain.on('ports-ready', event => {
            if (!this.lastPorts || !this.isEnabled()) return
            if (event.senderFrame !== event.sender.mainFrame || !BrowserWindow.fromWebContents(event.sender)) return
            event.reply('port-update', this.lastPorts)
        })

        ipcMain.handle('kill-process', async (_, pid: number) => {
            return this.killProcess(pid)
        })

        ipcMain.handle('refresh-ports', async () => {
            await this.checkPorts(true)
            return true
        })

        let polling = false
        const poll = () => {
            const enabled = this.isEnabled()
            if (polling !== enabled) {
                // no scan will correct the list any more: an old one would offer to kill what is gone
                if (!enabled && this.lastPorts?.length) this.broadcast([])
                this.lastPorts = undefined
                polling = enabled
            }
            if (!enabled && !this.activeScan?.force) this.activeScan = undefined
            if (enabled && !this.activeScan) void this.checkPorts()
        }
        poll()
        this.interval = setInterval(poll, 5000)
    }

    /** A refresh that is asked for during a refresh waits for it: dropping it each time would show nothing while someone keeps asking. */
    private checkPorts(force = false): Promise<void> {
        const running = this.activeScan
        if (force && running?.force) return running.next ??= running.done.then(() => this.checkPorts(true))
        const scan: PortScan = { force, done: Promise.resolve() }
        this.activeScan = scan
        scan.done = this.runScan(scan)
        return scan.done
    }

    private async runScan(scan: PortScan): Promise<void> {
        let ports: PortInfo[]
        try {
            const { stdout } = await execAsync(LIST_LISTENERS, READ_LIMIT)
            if (this.activeScan !== scan) return
            ports = await this.parseLsof(stdout, (this.lastPorts ?? []).filter(info => info.cwd || !scan.force))
        } catch (error: any) {
            if (error.code !== 1) console.error('lsof error:', error)
            ports = []
        }
        if (this.activeScan !== scan) return
        this.activeScan = undefined
        if (!scan.force && this.lastPorts && samePorts(this.lastPorts, ports)) return
        this.lastPorts = ports
        this.broadcast(ports)
    }

    private async parseLsof(output: string, previous: PortInfo[]): Promise<PortInfo[]> {
        const lines = output.split('\n')
        const listeners: Omit<PortInfo, 'cwd'>[] = []
        const seen = new Set<string>()

        for (let i = 1; i < lines.length; i++) {
            const line = lines[i].trim()
            if (!line) continue

            const parts = line.split(/\s+/)
            if (parts.length < 9) continue

            const command = parts[0]
            const pid = parseInt(parts[1])
            const address = parts[8]

            // 로컬에서 리슨하는 포트 감지 (localhost, 127.0.0.1, * 모두 포함)
            // *:port는 모든 인터페이스에서 리슨하는 것을 의미
            const isLocalPort = address.includes('localhost') ||
                address.includes('127.0.0.1') ||
                address.includes('*:')
            if (!isLocalPort) {
                continue
            }

            const port = ownPort(address)
            if (port !== undefined) {
                const key = `${port}-${pid}`

                if (!seen.has(key)) {
                    listeners.push({ port, pid, command })
                    seen.add(key)
                }
            }
        }

        const known = new Map(previous.map(info => [`${info.pid} ${info.command}`, info.cwd]))
        const folders = await this.foldersOf(listeners.filter(({ pid, command }) => !known.has(`${pid} ${command}`)).map(({ pid }) => pid))
        return listeners
            .map(info => ({ ...info, cwd: known.get(`${info.pid} ${info.command}`) ?? folders.get(info.pid) ?? '' }))
            .sort((a, b) => a.port - b.port)
    }

    /** One question for all of them. `lsof` exits with 1 when one of them has ended, and still prints the others. */
    private async foldersOf(pids: number[]): Promise<Map<number, string>> {
        const folders = new Map<number, string>()
        if (pids.length === 0) return folders
        const { stdout } = await execAsync(`lsof -a -p ${[...new Set(pids)].join(',')} -d cwd -F pn`, READ_LIMIT)
            .catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }))
        let pid = 0
        for (const line of stdout.split('\n')) {
            if (line.startsWith('p')) pid = Number(line.slice(1))
            else if (line.startsWith('n')) folders.set(pid, line.slice(1))
        }
        return folders
    }

    private broadcast(ports: PortInfo[]) {
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('port-update', ports)
        }
    }

    /**
     * Ends `pid` while it is still the program the status bar shows, on a port shown for it. The list can be old and the
     * number another program's since; when what listens now cannot be read, nothing is ended.
     */
    public async killProcess(pid: number): Promise<boolean> {
        const shown = (this.lastPorts ?? []).filter(info => info.pid === pid)
        try {
            const { stdout } = await execAsync(LIST_LISTENERS, READ_LIMIT)
            const stillThere = stdout.split('\n').some(line => {
                const [command, owner, , , , , , , address] = line.trim().split(/\s+/)
                return Number(owner) === pid && shown.some(info => info.command === command && info.port === ownPort(address))
            })
            if (stillThere) process.kill(pid)
            return stillThere
        } catch (e) {
            console.error(`Failed to kill process ${pid}:`, e)
            return false
        } finally {
            void this.checkPorts(true)
        }
    }

    public stop() {
        this.activeScan = undefined
        if (this.interval) {
            clearInterval(this.interval)
        }
    }
}
