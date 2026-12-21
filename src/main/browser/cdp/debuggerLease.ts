// Ported from Orca (stablyai/orca @04039cd, MIT) src/main/browser/cdp/debugger/electron-debugger-lease.ts
import type { WebContents } from 'electron'

interface DebuggerLeaseState {
    attachedByLease: boolean
    owners: Set<symbol>
}

export interface DebuggerLease {
    release: () => void
}

const leases = new WeakMap<WebContents, DebuggerLeaseState>()

/** Electron allows one debugger per WebContents: users share it and the last one out detaches. */
export function acquireDebugger(contents: WebContents): DebuggerLease {
    if (contents.isDestroyed()) throw new Error('Browser tab is no longer available')
    const debuggerHandle = contents.debugger
    let state = leases.get(contents)
    if (!state) {
        state = { attachedByLease: false, owners: new Set() }
        leases.set(contents, state)
    }
    if (!debuggerHandle.isAttached()) {
        debuggerHandle.attach('1.3')
        state.attachedByLease = true
    }
    const owner = Symbol('debugger-lease')
    state.owners.add(owner)
    let released = false
    const held = state
    return {
        release: () => {
            if (released) return
            released = true
            held.owners.delete(owner)
            if (held.owners.size > 0) return
            leases.delete(contents)
            if (!held.attachedByLease || contents.isDestroyed() || !debuggerHandle.isAttached()) return
            try {
                debuggerHandle.detach()
            } catch {
                // the tab may be gone, or DevTools took the debugger
            }
        }
    }
}
