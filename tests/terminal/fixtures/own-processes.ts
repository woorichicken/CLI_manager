import { execFileSync } from 'child_process'

/**
 * Ends only what a test started: the pids it names and their descendants, each checked by its start time. Never picked
 * by name, path or command line, and refused altogether when the list is empty-handed or suspiciously long.
 */
const MOST = 200

interface Row { pid: number; ppid: number; at: string }

function table(): Map<number, Row> {
    const out = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,lstart='], { maxBuffer: 1 << 26 }).toString()
    const rows = new Map<number, Row>()
    for (const line of out.split('\n')) {
        const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line)
        if (m) rows.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), at: m[3] })
    }
    return rows
}

export class OwnProcesses {
    private mine = new Map<number, string>()

    /** A pid this test started (or a child of one it did), named right after it started. */
    add(pid: number): void {
        if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || pid === process.ppid) throw new Error(`not a process this test started: ${pid}`)
        const row = table().get(pid)
        if (row) this.mine.set(pid, row.at)
    }

    /** What is still running of it, descendants included. */
    list(): number[] {
        const rows = table()
        for (let more = true; more;) {
            more = false
            for (const r of rows.values()) {
                const parentAt = this.mine.get(r.ppid)
                if (this.mine.has(r.pid) || r.pid === process.pid || parentAt === undefined || rows.get(r.ppid)?.at !== parentAt) continue
                this.mine.set(r.pid, r.at)
                more = true
            }
        }
        return [...this.mine].filter(([pid, at]) => rows.get(pid)?.at === at).map(([pid]) => pid)
    }

    stop(): void {
        const left = this.list()
        if (left.length > MOST) throw new Error(`${left.length} processes is more than a test starts; none ended`)
        for (const pid of left) {
            try {
                process.kill(pid, 'SIGCONT')
                process.kill(pid, 'SIGKILL')
            } catch { /* ended meanwhile */ }
        }
        this.mine.clear()
    }
}
