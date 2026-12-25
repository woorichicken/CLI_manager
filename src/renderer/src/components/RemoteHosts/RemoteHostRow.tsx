import { oldDaemonWords } from '../../../../shared/hostCatalog'
import { useEffect, useRef, useState } from 'react'
import { Loader2, Server } from 'lucide-react'
import { remoteHostDestination, type CliManagerSessions, type RemoteHost, type RemoteHostCheckResult } from '../../../../shared/remoteHosts'
import { RemoteHostForm } from './RemoteHostForm'

/** How long «Delete» waits for the second press. */
const CONFIRM_MS = 4000

function Toggle({ on, onClick, label }: { on: boolean; onClick: () => void; label: string }) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label={label}
            title={on ? 'On — offered for new sessions' : 'Off — not offered for new sessions; open ones keep running'}
            onClick={onClick}
            data-testid="remote-host-enabled"
            className={`relative w-9 h-5 rounded-full transition-colors shrink-0 ${on ? 'bg-emerald-600' : 'bg-white/20'}`}
        >
            <div className={`absolute top-0.5 w-4 h-4 bg-white rounded-full transition-transform ${on ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
        </button>
    )
}

/** One Check line: what was asked about and what the host said. */
function CheckLine({ line, label, value, tone }: { line: string; label: string; value: string; tone: 'ok' | 'warn' | 'bad' }) {
    const color = tone === 'ok' ? 'text-emerald-300' : tone === 'warn' ? 'text-amber-300' : 'text-red-300'
    return (
        <div className="flex gap-2 text-[11px]" data-testid="remote-host-check-line" data-line={line} data-tone={tone}>
            <span className="w-24 shrink-0 text-gray-500">{label}</span>
            <span className={`min-w-0 break-words font-mono ${color}`}>{value}</span>
        </div>
    )
}

const CLI_MANAGER_SESSIONS_TEXT: Record<Exclude<CliManagerSessions, 'daemon-too-old'>, string> = {
    ok: 'ready for sessions from this Mac',
    'no-daemon': 'not running, or «Sessions from other Macs» is off there',
    unknown: 'an older version — update it there',
    refused: 'its terminal host refused this Mac',
    'no-answer': 'its terminal host did not answer'
}

function cliManagerLine(result: RemoteHostCheckResult, hostName: string): { value: string; tone: 'ok' | 'warn' } | null {
    if (result.cliManager === undefined) return result.incomplete ? { value: 'Unknown', tone: 'warn' } : null
    if (result.cliManager === null) return { value: 'Not installed', tone: 'warn' }
    if (result.incomplete && !result.cliManagerSessions) return { value: result.cliManager, tone: 'ok' }
    const sessions = result.cliManagerSessions ?? 'unknown'
    if (sessions === 'daemon-too-old') {
        const { why, fix } = oldDaemonWords(hostName)
        return { value: `${result.cliManager} · ${why} ${fix}`, tone: 'warn' }
    }
    return { value: `${result.cliManager} · ${CLI_MANAGER_SESSIONS_TEXT[sessions]}`, tone: sessions === 'ok' ? 'ok' : 'warn' }
}

export function CheckResult({ result, hostName }: { result: RemoteHostCheckResult; hostName: string }) {
    if (!result.connected) {
        return (
            <div className="mt-2 space-y-0.5" data-testid="remote-host-check-result" data-connected="false">
                <CheckLine line="connection" label="Connection" value={result.error ?? 'Could not connect.'} tone="bad" />
            </div>
        )
    }
    const program = (value: string | null | undefined, missing = 'Not installed'): string => value === undefined ? 'Unknown' : value ?? missing
    const login = result.claudeLogin === 'logged-in'
        ? `Logged in${result.claudeAuthMethod ? ` (${result.claudeAuthMethod})` : ''}`
        : result.claudeLogin === 'logged-out'
            ? 'Not logged in — over ssh a Mac\'s keychain is locked; a setup token is needed'
            : 'Unknown'
    const cliManager = cliManagerLine(result, hostName)
    return (
        <div className="mt-2 space-y-0.5" data-testid="remote-host-check-result" data-connected="true">
            <CheckLine line="connection" label="Connection" value={`Connected (${(result.tookMs / 1000).toFixed(1)} s)`} tone="ok" />
            {cliManager && <CheckLine line="cli-manager" label="CLI Manager" value={cliManager.value} tone={cliManager.tone} />}
            <CheckLine line="tmux" label="tmux" value={program(result.tmux, 'Not installed — sessions end when the connection drops')} tone={result.tmux ? 'ok' : 'warn'} />
            <CheckLine line="claude" label="Claude Code" value={program(result.claude)} tone={result.claude ? 'ok' : 'warn'} />
            <CheckLine line="codex" label="Codex" value={program(result.codex)} tone={result.codex ? 'ok' : 'warn'} />
            {result.claude && <CheckLine line="login" label="Claude login" value={login} tone={result.claudeLogin === 'logged-in' ? 'ok' : 'warn'} />}
            {result.claude && (
                <CheckLine
                    line="tokens"
                    label="Setup tokens"
                    value={result.claudeTokens?.length
                        ? result.claudeTokens.map((token) => `${token.name} ${token.loggedIn === true ? '✓' : token.loggedIn === false ? '✗ not logged in' : '?'}`).join(' · ') + (result.incomplete ? ' · the rest not checked' : '')
                        : result.incomplete ? 'Unknown' : 'None in ~/.config/climanager-tokens'}
                    tone={result.claudeTokens?.length && !result.incomplete && result.claudeTokens.every((token) => token.loggedIn === true) ? 'ok' : 'warn'}
                />
            )}
        </div>
    )
}

/** Check on one entry: `run` asks, `result` is the last answer about the machine the entry names now. */
export function useHostCheck(host: Pick<RemoteHost, 'id' | 'target'> | undefined): { checking: boolean; result: RemoteHostCheckResult | null; run: () => void } {
    const [checking, setChecking] = useState(false)
    const [result, setResult] = useState<RemoteHostCheckResult | null>(null)
    // Each Check gets a number; an answer whose number is not the latest is dropped. An edited target makes an
    // old answer — and one still on its way — about another machine (independent review 2026-12-03).
    const last = useRef(0)
    useEffect(() => {
        last.current += 1
        setResult(null)
        setChecking(false)
    }, [host?.target])
    const run = (): void => {
        if (checking || !host) return
        const number = ++last.current
        setChecking(true)
        setResult(null)
        void window.api.checkRemoteHost(host.id)
            .then((answer) => { if (number === last.current) setResult(answer) })
            .catch(() => { if (number === last.current) setResult({ connected: false, error: 'The check did not finish.', tookMs: 0 }) })
            .finally(() => { if (number === last.current) setChecking(false) })
    }
    return { checking, result, run }
}

/**
 * One entry of Settings › Remote hosts: on/off, Check, Edit, Delete (decision 0021). Turning it off or
 * deleting it never touches a session already open on that host.
 */
export function RemoteHostRow({ host }: { host: RemoteHost }) {
    const [editing, setEditing] = useState(false)
    const { checking, result: check, run: runCheck } = useHostCheck(host)
    const [confirmDelete, setConfirmDelete] = useState(false)

    useEffect(() => {
        if (!confirmDelete) return
        const timer = setTimeout(() => setConfirmDelete(false), CONFIRM_MS)
        return () => clearTimeout(timer)
    }, [confirmDelete])

    if (editing) {
        return (
            <li data-remote-host={host.id}>
                <RemoteHostForm host={host} onSave={(input) => window.api.updateRemoteHost(host.id, input)} onDone={() => setEditing(false)} />
            </li>
        )
    }

    const buttonClass = 'px-2 py-1 text-[11px] rounded bg-white/10 hover:bg-white/15 text-gray-200 disabled:opacity-50'
    return (
        <li className="rounded border border-white/10 bg-black/20 p-3" data-remote-host={host.id} data-enabled={host.enabled ? 'true' : 'false'}>
            <div className="flex items-start gap-3">
                <Server size={15} className={`mt-0.5 shrink-0 ${host.enabled ? 'text-teal-300' : 'text-gray-600'}`} />
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                        <span className={`text-sm truncate ${host.enabled ? 'text-white' : 'text-gray-400'}`} data-testid="remote-host-row-name">{host.name}</span>
                        {!host.enabled && <span className="text-[11px] px-1.5 py-0.5 rounded shrink-0 text-gray-400 bg-white/5">Off</span>}
                        {host.addedBy === 'api' && (
                            <span
                                className="text-[11px] px-1.5 py-0.5 rounded shrink-0 text-violet-300 bg-violet-500/10"
                                title="Added through the AI Control API — an agent may edit or remove it; you can too"
                                data-testid="remote-host-added-by-api"
                            >
                                Added by API
                            </span>
                        )}
                    </div>
                    <p className="text-[11px] text-gray-500 truncate font-mono" title={remoteHostDestination(host.target) ?? host.target} data-testid="remote-host-row-target">
                        {host.target}{host.defaultCwd ? ` · ${host.defaultCwd}` : ''}
                    </p>
                    {host.runsCliManager && (
                        <p className="text-[11px] text-gray-500 truncate" data-testid="remote-host-row-runs-cli-manager">
                            Sessions run in CLI Manager there
                        </p>
                    )}
                    {host.runsCliManager && host.enabled && (
                        <p
                            className="text-[11px] text-gray-500 truncate"
                            data-testid="remote-host-row-host-sessions"
                            title="Sessions that Mac opens itself are listed here, in a folder with its name — only while «Keep Sessions Across Restarts» (Settings › Terminal) is on there. Closing one here lets go of it; it is ended on that Mac."
                        >
                            Its own sessions show here while «Keep Sessions Across Restarts» is on there
                        </p>
                    )}
                    {host.claudeAccount && (
                        <p className="text-[11px] text-gray-500 truncate" data-testid="remote-host-row-account">
                            Claude: {host.claudeAccount.mode === 'aswap' ? 'follows aswap on this Mac' : host.claudeAccount.name}
                        </p>
                    )}
                </div>
                <Toggle on={host.enabled} label={`${host.enabled ? 'Turn off' : 'Turn on'} ${host.name}`} onClick={() => void window.api.updateRemoteHost(host.id, { enabled: !host.enabled })} />
            </div>
            <div className="mt-2 flex items-center gap-2">
                <button type="button" onClick={runCheck} disabled={checking} className={`${buttonClass} flex items-center gap-1`} data-testid="remote-host-check">
                    {checking && <Loader2 size={11} className="animate-spin" />}
                    {checking ? 'Checking…' : 'Check'}
                </button>
                <button type="button" onClick={() => setEditing(true)} className={buttonClass} data-testid="remote-host-edit">Edit</button>
                <button
                    type="button"
                    onClick={() => {
                        if (confirmDelete) void window.api.removeRemoteHost(host.id)
                        else setConfirmDelete(true)
                    }}
                    className={`${buttonClass} ml-auto ${confirmDelete ? '!bg-red-600/80 hover:!bg-red-600 text-white' : ''}`}
                    title="Open sessions on this host keep running"
                    data-testid="remote-host-delete"
                    data-state={confirmDelete ? 'confirm' : 'idle'}
                >
                    {confirmDelete ? 'Delete — sure?' : 'Delete'}
                </button>
            </div>
            {check && <CheckResult result={check} hostName={host.name} />}
        </li>
    )
}
