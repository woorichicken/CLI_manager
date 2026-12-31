import type { ChildProcess } from 'child_process'

/**
 * Ends an ssh so that its 'close' comes. A client of a kept connection (ControlMaster) hands its stdout and stderr to
 * that connection's process, which can hold them after the client is gone: our ends are closed too, once what is
 * already in them was read.
 */
export function endSsh(child: ChildProcess): void {
    child.kill('SIGKILL')
    setImmediate(() => {
        child.stdout?.destroy()
        child.stderr?.destroy()
    })
}
