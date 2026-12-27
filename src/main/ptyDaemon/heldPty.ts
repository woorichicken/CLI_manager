import net from 'net'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const nodePty = require('node-pty')

/** patches/node-pty@1.0.0.patch, macOS only: absent from a node-pty built without it. */
interface HandoffNative {
    keepExitStatus(): void
    watch(pid: number, onexit: (exitCode: number, signal: number) => void): void
    /** Again, for descriptors that came through `replaceProcess`: it leaves them open for whatever is started or execed next. */
    closeOnExec(fds: number[]): void
    replaceProcess(path: string, argv: string[], env: string[], keepFds: number[], ignoreSignals: number[]): number
}

const native = nodePty.native as HandoffNative & { resize(fd: number, cols: number, rows: number): void }

export const handoffNative: HandoffNative | null = typeof native?.replaceProcess === 'function' ? native : null

export interface HeldPtyExit {
    exitCode: number
    signal?: number
}

interface ReadHandle {
    reading: boolean
    readStop(): void
    readStart(): void
    writeQueueSize: number
}
type PtySocket = net.Socket & {
    _handle: ReadHandle | null
    _readableState: { decoder?: { lastNeed: number; lastTotal: number; lastChar: Buffer; write(bytes: Buffer): string } }
    _writableState: { writelen: number }
}

/** The first bytes of a character whose rest `socket` has not read yet. */
export function partialCharacterOf(socket: net.Socket): Buffer {
    const { decoder } = (socket as PtySocket)._readableState
    if (!decoder || !(decoder.lastNeed > 0)) return Buffer.alloc(0)
    return Buffer.from(decoder.lastChar.subarray(0, decoder.lastTotal - decoder.lastNeed))
}

/** The rest of the character comes next on `socket`. */
export function givePartialCharacter(socket: net.Socket, bytes: Buffer): void {
    if (bytes.length > 0) (socket as PtySocket)._readableState.decoder?.write(bytes)
}

/** Null once it is closed: its number may be another file's by now. */
export function descriptorOf(socket: net.Socket): number | null {
    const fd = (socket as unknown as { _handle?: { fd?: number } | null })._handle?.fd
    return !socket.destroyed && typeof fd === 'number' && fd >= 0 ? fd : null
}

/** node-pty's own wait for the output side to close after the program ended (macOS sometimes never closes it). */
const CLOSE_WAIT_MS = 200

/** One pty this process holds: started here, or taken over from the process image before an exec. */
export abstract class HeldPty {
    private unwritten: Buffer[] = []
    private frozen = false
    private wasReading = false
    private wantsPause = false

    constructor(readonly pid: number, readonly fd: number, protected readonly socket: PtySocket | null) {}

    abstract onData(listener: (data: string) => void): void
    abstract onExit(listener: (exit: HeldPtyExit) => void): void
    abstract resize(cols: number, rows: number): void
    protected abstract put(bytes: Buffer): void
    /** The program ended and its status is taken, but its exit is not announced yet: only this process knows it. */
    abstract get settling(): boolean

    write(data: string | Buffer): void {
        const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
        this.put(bytes)
        this.unwritten.push(bytes)
        this.forgetWritten()
    }

    private forgetWritten(): void {
        const waiting = this.socket?.writableLength ?? 0
        let total = this.unwritten.reduce((n, b) => n + b.length, 0)
        while (this.unwritten.length > 0 && total - this.unwritten[0].length >= waiting) total -= this.unwritten.shift()!.length
    }

    /** Input the pty has not taken yet (a program that does not read). */
    pendingInput(): Buffer {
        const handle = this.socket?._handle
        if (!this.socket || this.socket.destroyed || !handle) return Buffer.alloc(0)
        this.forgetWritten()
        const inFlight = this.socket._writableState.writelen
        const bytes = this.socket.writableLength - inFlight + (inFlight > 0 ? handle.writeQueueSize : 0)
        const all = Buffer.concat(this.unwritten)
        return bytes > 0 ? all.subarray(Math.max(0, all.length - bytes)) : Buffer.alloc(0)
    }

    /** The first bytes of a character whose rest was not read yet. */
    partialCharacter(): Buffer {
        return this.socket ? partialCharacterOf(this.socket) : Buffer.alloc(0)
    }

    pause(): void {
        this.wantsPause = true
        if (!this.frozen) this.socket?.pause()
    }

    resume(): void {
        this.wantsPause = false
        if (!this.frozen) this.socket?.resume()
    }

    /** The program closed its terminal: the descriptor is gone and its number may be another file's by now. */
    get terminalClosed(): boolean {
        return !this.socket || this.socket.destroyed || !this.socket._handle
    }

    /** Stop reading and hand on what was read already. True when there was something to do. */
    freeze(): boolean {
        const handle = this.socket?._handle
        if (!this.socket || !handle) return false
        const first = !this.frozen
        this.frozen = true
        this.socket.pause()
        let drained = false
        while (this.socket.read() !== null) drained = true
        this.wasReading = this.wasReading || handle.reading
        handle.readStop()
        handle.reading = false
        return first || drained
    }

    thaw(): void {
        if (!this.frozen) return
        this.frozen = false
        const handle = this.socket?._handle
        if (!this.socket || !handle) return
        if (this.wasReading) {
            handle.reading = true
            handle.readStart()
        }
        this.wasReading = false
        if (!this.wantsPause) this.socket.resume()
    }

    kill(): void {
        try {
            process.kill(this.pid, 'SIGHUP')
        } catch { /* ended already */ }
    }
}

class SpawnedPty extends HeldPty {
    private exited = false

    constructor(private readonly terminal: any) {
        super(terminal.pid, terminal.fd, terminal._socket)
        terminal.onExit(() => {
            this.exited = true
        })
    }

    onData(listener: (data: string) => void): void {
        this.terminal.onData(listener)
    }

    onExit(listener: (exit: HeldPtyExit) => void): void {
        this.terminal.onExit(listener)
    }

    resize(cols: number, rows: number): void {
        this.terminal.resize(cols, rows)
    }

    protected put(bytes: Buffer): void {
        this.terminal.write(bytes)
    }

    get settling(): boolean {
        return this.terminal._boundClose === true && !this.exited
    }
}

/** A pty is not a pipe to Node's handle guessing, so the handle is made as node-pty makes it. */
function openPty(fd: number): PtySocket {
    const { Pipe, constants } = (process as unknown as { binding(name: string): any }).binding('pipe_wrap')
    const handle = new Pipe(constants.SOCKET)
    const failed = handle.open(fd)
    if (failed) throw new Error(`could not open descriptor ${fd}: ${failed}`)
    const socket = new net.Socket({ handle } as unknown as net.SocketConstructorOpts) as PtySocket
    socket.setEncoding('utf8')
    return socket
}

/** As node-pty's UnixTerminal, for a descriptor and a child that were there before this process image. */
class AdoptedPty extends HeldPty {
    private closed = false
    private ended: HeldPtyExit | null = null
    private announced = false
    private exitListeners: Array<(exit: HeldPtyExit) => void> = []

    constructor(pid: number, fd: number | null, partialCharacter: Buffer) {
        const socket = fd === null ? null : openPty(fd)
        super(pid, fd ?? -1, socket)
        if (socket) givePartialCharacter(socket, partialCharacter)
        this.closed = socket === null
        // EIO: the program's side closed. EAGAIN: nothing to read yet.
        socket?.on('error', (e: NodeJS.ErrnoException) => {
            if (!e.code?.includes('EAGAIN')) this.close()
        })
        socket?.on('close', () => this.close())
        handoffNative!.watch(pid, (exitCode, signal) => {
            this.ended = { exitCode, ...(signal ? { signal } : {}) }
            if (this.closed) this.announce()
            else setTimeout(() => socket?.destroy(), CLOSE_WAIT_MS)
        })
    }

    private close(): void {
        this.closed = true
        this.announce()
    }

    private announce(): void {
        if (!this.ended || this.announced) return
        this.announced = true
        for (const listener of this.exitListeners) listener(this.ended)
    }

    onData(listener: (data: string) => void): void {
        this.socket?.on('data', listener)
    }

    onExit(listener: (exit: HeldPtyExit) => void): void {
        this.exitListeners.push(listener)
    }

    resize(cols: number, rows: number): void {
        if (!this.closed) native.resize(this.fd, cols, rows)
    }

    protected put(bytes: Buffer): void {
        if (!this.closed) this.socket?.write(bytes)
    }

    get settling(): boolean {
        return this.ended !== null && !this.announced
    }
}

/** The record of a pty whose program is not here: one that ended, or any pty in a rehearsal. */
class AbsentPty extends HeldPty {
    constructor(pid: number) {
        super(pid, -1, null)
    }

    onData(): void { /* nothing will come */ }
    onExit(): void { /* nothing will come */ }
    resize(): void { /* nothing to resize */ }
    protected put(): void { /* nowhere to write */ }
    override kill(): void { /* its pid is not ours to signal */ }
    get settling(): boolean {
        return false
    }
}

export function spawnPty(file: string, args: string[], options: { cols: number; rows: number; cwd: string; env: Record<string, string> }): HeldPty {
    return new SpawnedPty(nodePty.spawn(file, args, { name: 'xterm-256color', encoding: 'utf8', ...options }))
}

/** `fd` null: the program runs on without its terminal. */
export function adoptPty(pid: number, fd: number | null, partialCharacter: Buffer): HeldPty {
    return new AdoptedPty(pid, fd, partialCharacter)
}

export function absentPty(pid: number): HeldPty {
    return new AbsentPty(pid)
}
