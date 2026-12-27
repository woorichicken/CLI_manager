import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const PREFIX = 'cmt-'
const RUN_NAME = /^cmt-[a-zA-Z0-9]{6}$/
const OWNER = '.climanager-test-pid'
const DAY = 24 * 60 * 60 * 1000

export function removeTestPath(target: string, original?: fs.Stats): void {
    try {
        if (original) {
            const current = fs.lstatSync(target)
            if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino) return
        }
        fs.rmSync(target, { recursive: true, force: true, maxRetries: 3 })
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'ENOENT') console.warn(`[test-tmp] Could not remove ${target}: ${code}`)
    }
}

function ownerExited(marker: string, cutoff: number, uid: number | undefined): boolean {
    const file = fs.lstatSync(marker)
    if (!file.isFile() || file.mtimeMs >= cutoff || file.size > 10 || file.nlink !== 1) return false
    if (uid !== undefined && file.uid !== uid) return false
    const fd = fs.openSync(marker, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    try {
        const opened = fs.fstatSync(fd)
        if (opened.dev !== file.dev || opened.ino !== file.ino) return false
        const value = fs.readFileSync(fd, 'utf8')
        if (!/^[1-9]\d{0,9}$/.test(value) || Number(value) > 0x7fffffff) return false
        try {
            process.kill(Number(value), 0)
            return false
        } catch (error) {
            return (error as NodeJS.ErrnoException).code === 'ESRCH'
        }
    } finally {
        fs.closeSync(fd)
    }
}

function removeAbandonedRuns(parent: string): void {
    const cutoff = Date.now() - DAY
    const uid = process.geteuid?.()
    let entries: string[]
    try {
        entries = fs.readdirSync(parent)
    } catch {
        return
    }
    for (const name of entries) {
        if (!RUN_NAME.test(name)) continue
        const dir = path.join(parent, name)
        try {
            const folder = fs.lstatSync(dir)
            if (!folder.isDirectory() || folder.mtimeMs >= cutoff) continue
            if (uid !== undefined && (folder.uid !== uid || (folder.mode & 0o077) !== 0)) continue
            if (ownerExited(path.join(dir, OWNER), cutoff, uid)) removeTestPath(dir, folder)
        } catch {
            continue
        }
    }
}

export default function setup(): () => void {
    const parent = path.resolve(os.tmpdir())
    removeAbandonedRuns(parent)
    const dir = fs.mkdtempSync(path.join(parent, PREFIX))
    const folder = fs.lstatSync(dir)
    const keep = process.env.KEEP_TEST_TMP === '1'
    if (keep) {
        console.log(`[test-tmp] Keeping ${dir}`)
    } else {
        try {
            fs.writeFileSync(path.join(dir, OWNER), String(process.pid), { flag: 'wx', mode: 0o600 })
        } catch (error) {
            removeTestPath(dir, folder)
            throw error
        }
    }

    const windows = process.platform === 'win32'
    const cache = windows ? 'playwright-transform-cache' : `playwright-transform-cache-${process.geteuid?.()}`
    const previous = {
        TMPDIR: process.env.TMPDIR,
        PWTEST_CACHE_DIR: process.env.PWTEST_CACHE_DIR,
        ...(windows ? { TEMP: process.env.TEMP } : {})
    }
    process.env.PWTEST_CACHE_DIR ||= path.join(parent, cache)
    process.env.TMPDIR = dir
    if (windows) process.env.TEMP = dir
    return () => {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
        }
        if (!keep) removeTestPath(dir, folder)
    }
}
