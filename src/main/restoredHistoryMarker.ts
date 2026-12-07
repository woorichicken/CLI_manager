/**
 * The line between restored history and the new run: when the copy was saved (the disk copy) or when its program
 * ended (a tombstone the terminal daemon kept — decision 0023).
 */
export function restoredHistoryMarker(at: number, kind: 'saved' | 'ended'): string {
    const when = new Date(at)
    const pad = (n: number): string => String(n).padStart(2, '0')
    const stamp = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`
    return `\x1b[2m── Restored from previous session · ${kind} ${stamp} ──\x1b[0m\r\n`
}
