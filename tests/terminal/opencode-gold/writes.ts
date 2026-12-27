import { EventEmitter } from 'node:events'
import { ControlApiService, type ControlApiDeps } from '../../../src/main/ControlApiService'

// Observe the production sender's writes with an echoing PTY. The live race test replays the
// first write after a real dialog opens, as if it arrived between the last check and the paste.
export async function chatWrites(agent: string, text: string, coveredAfterFirstWrite = false, bracketedPaste = true, before?: 'draft' | 'question') {
    const writes: string[] = []
    const session = { id: 's', cliToolName: agent }
    let typed = before === 'draft' ? 'mine' : ''
    const read = () => ({ typed, typedRows: typed ? 1 : 0 })
    const writeInput = (_id: string, data: string) => {
        writes.push(data)
        if (data === '\r') typed = ''
        else typed += data.replace(/\x1b\[20[01]~/g, '')
        return true
    }
    const quiet = new Proxy({}, { get: () => () => false })
    const api = new ControlApiService({
        store: { get: (key: string) => key === 'workspaces' ? [{ id: 'w', sessions: [session] }] : undefined },
        terminals: { events: new EventEmitter(), hasTerminal: () => true, writeInput },
        mirror: { flush: async () => true, bracketedPaste: () => bracketedPaste, asksQuestion: () => false, showsAwaitingInput: () => before === 'question' || coveredAfterFirstWrite && !!writes.length,
            hasExited: () => false, opencodeInput: read, codexInput: read, inputBox: read },
        broadcast: () => {}, hookStatus: () => null, relations: quiet, sessionFolders: { list: () => [] }, inbox: quiet, checklists: quiet
    } as unknown as ControlApiDeps)
    try {
        await api.typeForChat('s', text, undefined, agent)
        if (coveredAfterFirstWrite) throw new Error('Question did not stop Enter')
    } catch (error) {
        if (!coveredAfterFirstWrite || (error as { code?: string }).code !== 'awaiting_input') throw error
    }
    return writes
}
