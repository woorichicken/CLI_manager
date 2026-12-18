import { exec } from 'child_process'
import { BrowserWindow, ipcMain } from 'electron'
import { PortInfo } from '../shared/types'
import { promisify } from 'util'

const execAsync = promisify(exec)

function samePorts(previous: PortInfo[], ports: PortInfo[]): boolean {
    return previous.length === ports.length && ports.every(({ port, pid, command, cwd }, i) => {
        const prior = previous[i]
        return prior.port === port && prior.pid === pid && prior.command === command && prior.cwd === cwd
    })
}

export class PortManager {
    private interval: NodeJS.Timeout | null = null
    private lastPorts?: PortInfo[]
    private activeScan?: { force: boolean }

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
                this.lastPorts = undefined
                polling = enabled
            }
            if (!enabled && !this.activeScan?.force) this.activeScan = undefined
            if (enabled && !this.activeScan) void this.checkPorts()
        }
        poll()
        this.interval = setInterval(poll, 5000)
    }

    private async checkPorts(force = false): Promise<void> {
        const scan = { force }
        this.activeScan = scan
        let ports: PortInfo[]
        try {
            const { stdout } = await execAsync('lsof -i -P -n -sTCP:LISTEN')
            if (this.activeScan !== scan) return
            ports = await this.parseLsof(stdout, this.lastPorts ?? [])
        } catch (error: any) {
            if (error.code !== 1) console.error('lsof error:', error)
            ports = []
        }
        if (this.activeScan !== scan) return
        this.activeScan = undefined
        if (!force && this.lastPorts && samePorts(this.lastPorts, ports)) return
        this.lastPorts = ports
        this.broadcast(ports)
    }

    private async parseLsof(output: string, previous: PortInfo[]): Promise<PortInfo[]> {
        const byPid = new Map(previous.map(info => [info.pid, info]))
        const lines = output.split('\n')
        const ports: PortInfo[] = []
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

            const portMatch = address.match(/:(\d+)/)
            if (portMatch) {
                const port = parseInt(portMatch[1])
                const key = `${port}-${pid}`

                if (!seen.has(key)) {
                    const cached = byPid.get(pid)
                    let cwd = cached?.command === command ? cached.cwd : undefined

                    if (cwd === undefined) {
                        cwd = ''
                        try {
                            // Use -a to ensure we get only the cwd entry for this specific pid
                            const { stdout } = await execAsync(`lsof -a -p ${pid} -d cwd -F n`)
                            const match = stdout.match(/^n(.+)$/m)
                            if (match) {
                                cwd = match[1]
                            }
                        } catch (e) {
                            // Ignore error
                        }
                    }

                    const info = { port, pid, command, cwd }
                    byPid.set(pid, info)
                    ports.push(info)
                    seen.add(key)
                }
            }
        }

        return ports.sort((a, b) => a.port - b.port)
    }

    private broadcast(ports: PortInfo[]) {
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('port-update', ports)
        }
    }

    public async killProcess(pid: number): Promise<boolean> {
        try {
            process.kill(pid)
            void this.checkPorts(true)
            return true
        } catch (e) {
            console.error(`Failed to kill process ${pid}:`, e)
            return false
        }
    }

    public stop() {
        this.activeScan = undefined
        if (this.interval) {
            clearInterval(this.interval)
        }
    }
}
