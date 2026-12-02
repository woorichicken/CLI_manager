import { remoteHostLabel } from '../../../shared/remoteSession'

interface RemoteHostMarkProps {
    host: string
    cwd?: string
    /** Smaller for a tab; the sidebar row's default otherwise. */
    compact?: boolean
}

/**
 * The host a remote session runs on (decision 0018): the only thing that sets it apart in the
 * lists. Kept short — the alias without `user@` — and never truncated before the session name.
 */
export function RemoteHostMark({ host, cwd, compact = false }: RemoteHostMarkProps) {
    const label = remoteHostLabel(host)
    return (
        <span
            data-session-host={host}
            title={`Runs on ${host} over ssh${cwd ? ` · ${cwd}` : ''}`}
            className={`shrink-0 max-w-[96px] truncate rounded border border-teal-400/30 bg-teal-500/10 text-teal-300 ${compact ? 'px-1 text-[9px] leading-[14px]' : 'px-1 text-[10px] leading-4'}`}
        >
            {label}
        </span>
    )
}
