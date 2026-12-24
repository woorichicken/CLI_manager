// Run as the app's Electron with ELECTRON_RUN_AS_NODE=1 (node-pty here is built for it). One JSON line per answer.
const path = require('path')
const net = require('net')
const fs = require('fs')
const { spawn } = require('child_process')
const pty = require(path.join(process.env.T995_ROOT, 'node_modules/node-pty'))
const { native } = pty
const SIGHUP = 1
const say = (o) => fs.writeSync(1, JSON.stringify(o) + '\n')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, ms = 8000) => { for (const t = Date.now(); Date.now() - t < ms;) { if (f()) return true; await sleep(10) } return false }
const env = (more) => Object.entries({ ...process.env, ELECTRON_RUN_AS_NODE: '1', ...more }).map(([k, v]) => `${k}=${v}`)
const again = (more, keep, file = process.execPath) => native.replaceProcess(file, [process.execPath, __filename, process.argv[2]], env(more), keep, [SIGHUP])
const wrap = (fd) => { const { Pipe, constants } = process.binding('pipe_wrap'); const h = new Pipe(constants.SOCKET); const r = h.open(fd); if (r) throw new Error(`open ${r}`); return new net.Socket({ handle: h }) }
/** The very file, not whatever the next image opened under that number. */
const isStill = (fd, ino) => { try { return fs.fstatSync(fd).ino === ino } catch { return false } }
const shell = (script) => pty.spawn('/bin/sh', ['-c', script], { cols: 80, rows: 24, env: { PATH: '/usr/bin:/bin' } })
const ended = (p) => new Promise((r) => p.onExit(r))

/** Seconds a debugger keeps a program after its attach, the program's end included. */
const HELD_S = 2
/** A program a debugger may be put on; it answers what it reads and ends with 7 on «bye». */
const debuggee = async () => {
    const reads = `process.stdin.on('data', (d) => { if (/bye/.test(d)) process.exit(7); console.log('got:' + String(d).trim()) })`
    native.keepExitStatus()
    const p = pty.spawn(process.env.DEBUGGEE, ['-e', reads], { cols: 80, rows: 24, env: { PATH: '/usr/bin:/bin', DYLD_LIBRARY_PATH: process.env.DEBUGGEE_LIBS } })
    p.out = ''
    p.onData((d) => { p.out += d })
    p.write('ready\r')
    if (!(await until(() => p.out.includes('got:ready')))) throw new Error(`the program to debug did not start: ${p.out}`)
    return p
}
/** Says so and ends when this machine lets no debugger attach. */
const debug = async (p, holdS) => {
    const tracer = spawn(process.env.PYTHON, ['-I', path.join(__dirname, 'attach-debugger.py'), String(p.pid), ...(holdS ? [String(holdS)] : [])], { stdio: ['pipe', 'pipe', 'pipe'] })
    let said = ''
    for (const s of [tracer.stdout, tracer.stderr]) s.on('data', (d) => { said += d })
    await until(() => said.includes('\n'))
    if (said.startsWith('attached')) return tracer
    say({ refused: said.trim() })
    p.kill('SIGKILL')
    process.exit(0)
}

const modes = {
    async exits() {
        const run = () => Promise.all([ended(shell('exit 0')), ended(shell('exit 7')), ended(shell('kill -TERM $$'))])
        const before = await run()
        native.keepExitStatus()
        const after = await run()
        say({ before, after })
    },
    async notOurs() {
        native.watch(process.ppid, (exitCode, signal) => say({ exitCode, signal }))
    },
    // A debugger on one shell while another ends: the first is still ours and still runs.
    async debugged() {
        const p = await debuggee()
        let exit = null
        p.onExit((e) => { exit = e })
        const tracer = await debug(p)
        await ended(shell('exit 0'))
        await sleep(600)
        const heardWhileDebugged = exit
        p.write('still\r')
        const answered = await until(() => p.out.includes('got:still'), 3000)
        tracer.stdin.write('\n')
        await new Promise((r) => tracer.once('exit', r))
        p.write('bye\r')
        await until(() => exit !== null)
        say({ heardWhileDebugged, answered, exit })
        p.kill('SIGKILL')
        process.exit(0)
    },
    // It ends with the debugger still holding it, and only then does the next image start to wait for it.
    async debuggedEnd() {
        if (process.env.HOP) {
            native.watch(Number(process.env.SHELL_PID), (exitCode, signal) => { say({ exitCode, signal }); process.exit(0) })
            return
        }
        const p = await debuggee()
        await debug(p, HELD_S)
        p.write('bye\r')
        await sleep(500)
        say({ failed: again({ HOP: '1', SHELL_PID: String(p.pid) }, []) })
    },
    async handover() {
        if (!process.env.HOP) {
            native.keepExitStatus()
            const p = shell('while read x; do [ "$x" = size ] && stty size; [ "$x" = bye ] && exit 42; echo "got:$x:$$"; done')
            await sleep(300)
            say({ failed: again({ HOP: '1', FD: String(p.fd), SHELL_PID: String(p.pid), SELF: String(process.pid) }, [p.fd]) })
            return
        }
        const fd = Number(process.env.FD)
        const pid = Number(process.env.SHELL_PID)
        let out = ''
        const s = wrap(fd)
        s.on('error', () => undefined)
        s.on('data', (d) => { out += d })
        const exit = new Promise((r) => native.watch(pid, (exitCode, signal) => r({ exitCode, signal })))
        s.write('hello\r')
        const answered = await until(() => out.includes(`got:hello:${pid}`))
        pty.native.resize(fd, 101, 33)
        s.write('size\r')
        const resized = await until(() => out.includes('33 101'))
        s.write('bye\r')
        say({ samePid: process.pid === Number(process.env.SELF), answered, resized, exit: await exit })
        process.exit(0)
    },
    async refused() {
        if (process.env.HOP) {
            say({ openInNext: isStill(Number(process.env.FD), Number(process.env.INO)) })
            process.exit(0)
        }
        let hups = 0
        process.on('SIGHUP', () => { hups++ })
        const p = shell('while read x; do echo "got:$x"; done')
        let out = ''
        p.onData((d) => { out += d })
        // Node opens files close-on-exec; the pty's descriptor is not, so it could not show the flag going back.
        const file = fs.openSync(__filename, 'r')
        const missing = again({ HOP: '1' }, [file, p.fd], '/nowhere/at-all')
        const badFd = again({ HOP: '1' }, [file, p.fd, 9999])
        process.kill(process.pid, 'SIGHUP')
        p.write('still\r')
        const answered = await until(() => out.includes('got:still'))
        const heardHup = await until(() => hups === 1)
        say({ missing, badFd, answered, heardHup })
        again({ HOP: '1', FD: String(file), INO: String(fs.fstatSync(file).ino) }, [])
    },
    // Shells that end around the exec: whoever is there when one ends must hear its code.
    async race() {
        const wrong = JSON.parse(process.env.WRONG || '[]')
        let right = Number(process.env.RIGHT || 0)
        const hop = Number(process.env.HOP || 0)
        const note = (code, exitCode) => { if (code === exitCode) right++; else wrong.push([code, exitCode]) }
        const waiting = new Map()
        native.keepExitStatus()
        const heard = JSON.parse(process.env.LEFT || '[]').map(([pid, code]) => new Promise((r) => native.watch(pid, (exitCode) => { note(code, exitCode); r() })))
        await Promise.all(heard)
        if (hop === Number(process.env.HOPS)) { say({ right, wrong }); process.exit(0) }
        for (let i = 0; i < 20; i++) {
            const code = i + 1
            const p = shell(`sleep ${(0.1 + i * 0.006).toFixed(3)}; exit ${code}`)
            waiting.set(p.pid, code)
            p.onExit(({ exitCode }) => { waiting.delete(p.pid); note(code, exitCode) })
            all.push(p)
        }
        await sleep(110 + (hop % 5) * 22)
        // node-pty has the status (the child is reaped) and waits for the socket to close.
        while (all.some((p) => p._boundClose && waiting.has(p.pid))) await sleep(1)
        say({ failed: again({ HOP: String(hop + 1), RIGHT: String(right), WRONG: JSON.stringify(wrong), LEFT: JSON.stringify([...waiting]) }, []) })
    }
}
const all = []
modes[process.argv[2]]().catch((e) => { say({ threw: String(e && e.stack) }); process.exit(1) })
