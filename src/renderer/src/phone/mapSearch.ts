import type { PhoneSession, PhoneSessionsResponse } from '../../../shared/phone'
import { searchLines } from './sessionListLines'

/** The list's search over the sessions the map draws; a Mac's file-style names (NFD) match what a phone types (NFC). */
export function searchMapSessions(data: PhoneSessionsResponse, query: string): PhoneSession[] | null {
    const composed: PhoneSessionsResponse = {
        ...data,
        sessions: data.sessions
            .filter((session) => !session.thread)
            .map((session) => ({ ...session, name: session.name.normalize('NFC'), workspaceName: session.workspaceName.normalize('NFC') })),
        sessionFolders: data.sessionFolders.map((folder) => ({ ...folder, name: folder.name.normalize('NFC') })),
        otherMacs: []
    }
    const found = searchLines(composed, query.normalize('NFC'))
    return found && found.flatMap((line) => (line.kind === 'row' ? [line.session] : []))
}
