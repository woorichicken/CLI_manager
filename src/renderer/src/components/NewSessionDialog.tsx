import { useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import { TerminalTemplate, Workspace } from '../../../shared/types'
import { isValidRemoteCwd } from '../../../shared/remoteSession'
import { remoteHostDestination } from '../../../shared/remoteHosts'
import { useRemoteHosts } from './RemoteHosts/RemoteHostsSettings'
import { requestSettingsTab } from '../utils/openSettings'
import { builtinTemplatesFor, type AgentCli } from '../../../shared/gettingStarted'
import { useAgentCliStatus } from '../hooks/useAgentCliStatus'
import { useMainAgent } from '../hooks/useMainAgent'

/** What the sidebar's "New Terminal" menu calls a shell with nothing started in it. */
const PLAIN_TERMINAL: TerminalTemplate = {
    id: 'plain',
    name: 'Plain Terminal',
    icon: 'terminal',
    description: 'Basic terminal',
    command: ''
}

interface NewSessionDialogProps {
    /** Preselected project: where the caller's own session lives. */
    defaultWorkspaceId: string
    workspaces: Workspace[]
    templates: TerminalTemplate[]
    /** Resolves true once the session is made (the caller closes the dialog), false when it could not be. */
    onCreate: (workspaceId: string, template: TerminalTemplate, name: string, remote?: { host?: string; hostId?: string; cwd?: string; tmux?: { socket: 'climanager' | 'default'; name: string } }) => Promise<boolean>
    onCancel: () => void
    /** One line under the fields saying where the new session will show up. */
    note: string
    /**
     * `parent` covers the positioned element it sits in (the Related list (Map tab), which
     * handles Esc itself so Esc closes this first). `window` covers the whole window
     * (All sessions in the sidebar) and closes on Esc on its own.
     */
    overlay?: 'parent' | 'window'
    /** Which surface opened it — for tests and reports. */
    source: 'related' | 'all-sessions'
    /**
     * Offer «Where»: this Mac or a host that is on in Settings › Remote hosts (decisions 0018, 0021). The project
     * still files the session in the sidebar; on a host it starts in «Folder on host» instead of the project's folder.
     */
    allowRemote?: boolean
}

/** The «Where» choice that keeps the session on this Mac. */
const THIS_MAC = ''

/**
 * Start a session: pick the project and what runs in it, the way the sidebar's
 * "New Terminal" menu does — its built-in agent rows (main agent first), Plain Terminal, then the person's own
 * templates, in that order (fb-1218 d39de899) — and name it. Opened from the Related list (Map tab) and from
 * the All sessions list (report c63a93c0), so both make sessions the same way.
 * The `data-related-new-*` hooks predate the second caller and are kept as they are.
 */
export function NewSessionDialog({ defaultWorkspaceId, workspaces, templates, onCreate, onCancel, note, overlay = 'parent', source, allowRemote = false }: NewSessionDialogProps) {
    const [workspaceId, setWorkspaceId] = useState(defaultWorkspaceId)
    const allHosts = useRemoteHosts()
    const hosts = (allHosts ?? []).filter(entry => entry.enabled && remoteHostDestination(entry.target))
    // the picked entry's id ('' = this Mac); main turns it into the ssh destination (decision 0021)
    const [hostId, setHostId] = useState(THIS_MAC)
    const hostEntry = hosts.find(entry => entry.id === hostId)
    const host = hostEntry ? remoteHostDestination(hostEntry.target) ?? THIS_MAC : THIS_MAC
    const hostName = hostEntry?.name ?? host
    const [remoteCwd, setRemoteCwd] = useState('')
    // ④ attach: the host's running tmux sessions, and the one picked ('' = start a new one)
    const [hostSessions, setHostSessions] = useState<{ host: string; sessions: Array<{ socket: 'climanager' | 'default'; name: string; attached: number }>; error?: string } | null>(null)
    const [attachTo, setAttachTo] = useState('')
    const [templateId, setTemplateId] = useState(PLAIN_TERMINAL.id)
    const [name, setName] = useState('')
    const [creating, setCreating] = useState(false)
    // The app reports a failed start by resolving to nothing, not by throwing: say so and keep what was typed.
    const [failed, setFailed] = useState(false)
    const mainAgent = useMainAgent()
    const agentStatuses = useAgentCliStatus()
    const builtins = builtinTemplatesFor(templates, mainAgent)
    const agentOf = new Map<string, AgentCli>(builtins.map(({ id, agent }) => [id, agent]))
    const choices: TerminalTemplate[] = [...builtins.map(({ agent: _agent, ...row }) => row), PLAIN_TERMINAL, ...templates]
    const choiceLabel = (choice: TerminalTemplate): string => {
        const agent = agentOf.get(choice.id)
        const base = choice.command ? `${choice.name} — ${choice.command}` : choice.name
        if (!agent) return base
        const notes = [agent === mainAgent ? 'main' : null, agentStatuses[agent] === 'missing' ? 'not installed' : null].filter(Boolean)
        return notes.length ? `${base} (${notes.join(', ')})` : base
    }
    const template = choices.find(choice => choice.id === templateId) ?? PLAIN_TERMINAL

    // a host turned off or deleted while the dialog is open is no longer offered
    useEffect(() => {
        if (hostId !== THIS_MAC && allHosts !== null && !hostEntry) setHostId(THIS_MAC)
    }, [allHosts, hostId, hostEntry])

    const pickHost = (id: string): void => {
        setHostId(id)
        // the entry's default folder, still editable for this one session
        setRemoteCwd(hosts.find(entry => entry.id === id)?.defaultCwd ?? '')
    }

    useEffect(() => {
        setAttachTo('')
        setHostSessions(null)
        if (host === THIS_MAC) return
        let cancelled = false
        void window.api.listRemoteTmuxSessions(host)
            .then(found => { if (!cancelled) setHostSessions({ host, ...found }) })
            .catch(() => { if (!cancelled) setHostSessions({ host, sessions: [], error: `Could not reach ${host}` }) })
        return () => { cancelled = true }
    }, [host])
    const attachRef = attachTo ? hostSessions?.sessions.find(entry => `${entry.socket}:${entry.name}` === attachTo) : undefined

    const remoteValid = host === THIS_MAC || remoteCwd === '' || isValidRemoteCwd(remoteCwd)

    useEffect(() => {
        if (overlay !== 'window') return
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') onCancel()
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
    }, [overlay, onCancel])

    const create = async (): Promise<void> => {
        if (creating) return
        setCreating(true)
        setFailed(false)
        let created = false
        try {
            const remote = host === THIS_MAC
                ? undefined
                : attachRef
                    ? { hostId, tmux: { socket: attachRef.socket, name: attachRef.name } }
                    : { hostId, ...(remoteCwd.trim() ? { cwd: remoteCwd.trim() } : {}) }
            // attaching runs nothing of ours: no template, and the tmux session's name unless one is typed
            created = await onCreate(workspaceId, attachRef ? PLAIN_TERMINAL : template, name.trim() || (attachRef ? attachRef.name : ''), remote)
        } catch {
            created = false
        } finally {
            setCreating(false)
        }
        if (!created) setFailed(true)
    }

    const selectClass = 'min-w-0 bg-white/5 border border-white/10 rounded px-2 py-1 text-xs text-white outline-none focus:border-blue-500/50'
    const layerClass = overlay === 'window' ? 'fixed inset-0 z-50' : 'absolute inset-0 z-10'

    return (
        <div className={`${layerClass} flex items-center justify-center px-4`} role="dialog" aria-modal="true" aria-label="New session" data-new-session-dialog={source}>
            <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={onCancel} />
            <div className="relative w-full max-w-md glass-panel rounded-lg shadow-2xl border border-white/10 px-4 py-3 space-y-3" data-related-new-form>
            <div className="text-sm text-white">New session</div>
            <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2">
                <label className="text-[11px] text-gray-500" htmlFor="related-new-workspace">Project</label>
                <select
                    id="related-new-workspace"
                    value={workspaceId}
                    onChange={e => setWorkspaceId(e.target.value)}
                    className={selectClass}
                    data-related-new-workspace
                >
                    {workspaces.map(workspace => (
                        <option key={workspace.id} value={workspace.id} className="bg-gray-900">{workspace.name}</option>
                    ))}
                </select>
                {allowRemote && hosts.length > 0 && (
                    <>
                        <label className="text-[11px] text-gray-500" htmlFor="new-session-host">Where</label>
                        <select
                            id="new-session-host"
                            value={hostId}
                            onChange={e => pickHost(e.target.value)}
                            className={selectClass}
                            data-new-session-host
                        >
                            <option value={THIS_MAC} className="bg-gray-900">This Mac</option>
                            {hosts.map(entry => (
                                <option key={entry.id} value={entry.id} className="bg-gray-900">{entry.name} (ssh)</option>
                            ))}
                        </select>
                    </>
                )}
                {allowRemote && allHosts !== null && hosts.length === 0 && (
                    <>
                        <span className="text-[11px] text-gray-500">Where</span>
                        <span className="min-w-0 text-xs text-gray-400">
                            This Mac ·{' '}
                            <button
                                type="button"
                                onClick={() => { onCancel(); requestSettingsTab('remote-hosts') }}
                                className="text-blue-300 hover:text-blue-200 underline-offset-2 hover:underline"
                                data-new-session-add-host
                            >
                                Add a remote host…
                            </button>
                        </span>
                    </>
                )}
                {host !== THIS_MAC && (
                    <>
                        <label className="text-[11px] text-gray-500" htmlFor="new-session-attach">Session</label>
                        <select
                            id="new-session-attach"
                            value={attachTo}
                            onChange={e => setAttachTo(e.target.value)}
                            className={selectClass}
                            data-new-session-attach
                            data-state={hostSessions === null ? 'loading' : hostSessions.error ? 'error' : 'ready'}
                            title={hostSessions?.error ?? undefined}
                        >
                            <option value="" className="bg-gray-900">
                                {hostSessions === null ? 'New session (looking for running ones…)' : 'New session'}
                            </option>
                            {(hostSessions?.sessions ?? []).map(entry => (
                                <option key={`${entry.socket}:${entry.name}`} value={`${entry.socket}:${entry.name}`} className="bg-gray-900">
                                    {`Attach: ${entry.name}${entry.socket === 'default' ? ' (your tmux)' : ' (left by CLI Manager)'}${entry.attached > 0 ? ' · in use there' : ''}`}
                                </option>
                            ))}
                        </select>
                    </>
                )}
                {host !== THIS_MAC && !attachRef && (
                    <>
                        <label className="text-[11px] text-gray-500" htmlFor="new-session-remote-cwd">Folder on host</label>
                        <input
                            id="new-session-remote-cwd"
                            value={remoteCwd}
                            onChange={e => setRemoteCwd(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter') void create() }}
                            placeholder="~"
                            className={`${selectClass} placeholder-gray-600`}
                            data-new-session-remote-cwd
                        />
                    </>
                )}
                {!attachRef && <label className="text-[11px] text-gray-500" htmlFor="related-new-template">Run</label>}
                {!attachRef && <select
                    id="related-new-template"
                    value={templateId}
                    onChange={e => setTemplateId(e.target.value)}
                    className={selectClass}
                    data-related-new-template
                >
                    {choices.map(choice => (
                        <option key={choice.id} value={choice.id} className="bg-gray-900" data-builtin-template={agentOf.get(choice.id)}>
                            {choiceLabel(choice)}
                        </option>
                    ))}
                </select>}
                <label className="text-[11px] text-gray-500" htmlFor="related-new-name">Name</label>
                <input
                    id="related-new-name"
                    value={name}
                    onChange={e => setName(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') void create() }}
                    placeholder={attachRef ? attachRef.name : template.name}
                    className={`${selectClass} placeholder-gray-600`}
                    data-related-new-name
                    autoFocus
                />
            </div>
            <div className="flex items-center gap-2">
                {failed
                    ? <span className="text-[11px] text-red-400" role="alert" data-new-session-error>Could not start the session. Try again.</span>
                    : <span className="text-[11px] text-gray-500">{host === THIS_MAC ? note : (attachRef
                        ? `Shows ${attachRef.name} on ${hostName}. Ending this session ${attachRef.socket === 'default' ? 'only detaches — your tmux session keeps running' : 'stops it there'}.`
                        : `Runs on ${hostName} over ssh, inside tmux when the host has it.`)}</span>}
                <button
                    onClick={onCancel}
                    className="ml-auto px-2.5 py-1 rounded text-xs text-gray-400 hover:text-white hover:bg-white/10 transition-colors"
                >
                    Cancel
                </button>
                <button
                    onClick={() => void create()}
                    disabled={creating || !workspaceId || !remoteValid}
                    className="flex items-center gap-1 px-2.5 py-1 rounded text-xs text-white bg-blue-600 hover:bg-blue-500 disabled:bg-white/5 disabled:text-gray-500 transition-colors"
                    data-related-new-create
                >
                    <Plus size={12} />
                    Create
                </button>
            </div>
            </div>
        </div>
    )
}
