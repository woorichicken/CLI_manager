import { useCallback, useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import { TerminalTemplate, Workspace } from '../../../shared/types'
import { isValidRemoteCwd, remoteCodeFolder, type NewRemoteSessionRequest, type RemoteCodePreview } from '../../../shared/remoteSession'
import { remoteHostDestination } from '../../../shared/remoteHosts'
import { useRemoteHosts } from './RemoteHosts/RemoteHostsSettings'
import { requestSettingsTab } from '../utils/openSettings'
import { builtinTemplatesFor, type AgentCli } from '../../../shared/gettingStarted'
import { useAgentCliStatus } from '../hooks/useAgentCliStatus'
import { useMainAgent } from '../hooks/useMainAgent'
import { noteScreenChoice } from '../utils/screenChoice'
import { Button, CopyButton, Dialog, DialogActions, Field, Input, Select, Switch, TextArea } from './ui'
import { ProjectPicker } from './ProjectPicker'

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
    onCreate: (workspaceId: string, template: TerminalTemplate, name: string, remote?: NewRemoteSessionRequest) => Promise<boolean>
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

export class SendCodeError extends Error {}

function useRemoteCode(workspaceId: string, source: string | null) {
    const [revision, setRevision] = useState(0)
    const [preview, setPreview] = useState<{
        source: string
        code: RemoteCodePreview | null
        choice: 'on' | 'off' | 'review' | 'changed'
    } | null>(null)
    useEffect(() => {
        setPreview(null)
        if (!source) return
        let cancelled = false
        void window.api.remoteCodePreview(workspaceId).then(result => {
            if (!cancelled && result) setPreview({ code: result, source, choice: 'off' })
        }).catch(() => undefined)
        return () => { cancelled = true }
    }, [workspaceId, source, revision])
    const current = preview?.source === source ? preview : null
    const checked = current?.choice === 'on'
    const changed = current?.choice === 'changed'
    const needsChoice = changed || current?.choice === 'review'
    const toggle = (): void => {
        if (checked) setRevision(n => n + 1)
        else if (current) setPreview({ ...current, choice: 'on' })
    }
    // A failed upload may have reserved its folder. Losing consent to send is never consent to run without code.
    const refreshAfterFailure = async (): Promise<void> => {
        if (!current) return
        const next = await window.api.remoteCodePreview(workspaceId).catch(() => null)
        const differentCommit = checked && next && next.commit !== current.code?.commit
        setPreview(previous => previous !== current ? previous : {
            source: current.source, code: next,
            choice: differentCommit ? 'changed' : checked && next && !next.problem ? 'on' : 'review'
        })
    }
    return { code: current?.code, checked, changed, needsChoice, toggle, refreshAfterFailure }
}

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
    const [creating, setCreating] = useState<{ uploadId?: string } | null>(null)
    const [failure, setFailure] = useState('')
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

    useEffect(noteScreenChoice, [])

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

    const project = workspaces.find(entry => entry.id === workspaceId)
    const codeSource = allowRemote && hostEntry && !hostEntry.runsCliManager && !attachTo && project
        ? JSON.stringify([workspaceId, project.path, hostId, host]) : null
    const { code, checked, changed, needsChoice, toggle, refreshAfterFailure } = useRemoteCode(workspaceId, codeSource)
    const sendCode = checked && code ? { id: code.id, commit: code.commit } : undefined
    const codeFolder = sendCode ? remoteCodeFolder(sendCode.id) : undefined
    const sending = !!creating?.uploadId
    const cancel = useCallback(() => {
        if (creating?.uploadId) window.api.cancelRemoteCode(creating.uploadId)
        onCancel()
    }, [creating, onCancel])
    const remoteValid = !!sendCode || host === THIS_MAC || remoteCwd === '' || isValidRemoteCwd(remoteCwd)

    useEffect(() => {
        if (overlay !== 'window') return
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') cancel()
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
    }, [overlay, cancel])

    useEffect(() => setFailure(''), [codeSource])

    const create = async (): Promise<void> => {
        if (creating || needsChoice) return
        setCreating({ uploadId: sendCode?.id })
        setFailure('')
        let created = false
        const fallback = 'Could not start the session. Try again.'
        try {
            const remote = host === THIS_MAC
                ? undefined
                : attachRef
                    ? { hostId, tmux: { socket: attachRef.socket, name: attachRef.name } }
                    : { hostId, ...(sendCode ? { sendCode } : remoteCwd.trim() ? { cwd: remoteCwd.trim() } : {}) }
            // attaching runs nothing of ours: no template, and the tmux session's name unless one is typed
            created = await onCreate(workspaceId, attachRef ? PLAIN_TERMINAL : template, name.trim() || (attachRef ? attachRef.name : ''), remote)
            if (!created) setFailure(fallback)
        } catch (error) {
            setFailure(error instanceof SendCodeError ? error.message : fallback)
        } finally {
            if (!created && sendCode) await refreshAfterFailure()
            setCreating(null)
        }
    }

    return (
        <Dialog
            title="New session"
            overlay={overlay}
            layer={{ role: 'dialog', 'aria-modal': true, 'aria-label': 'New session', 'data-new-session-dialog': source }}
            onBackdropClick={cancel}
            data-related-new-form
        >
            <div className="space-y-3" inert={sending}>
                <Field label="Project" htmlFor="related-new-workspace">
                    <ProjectPicker
                        id="related-new-workspace"
                        workspaces={workspaces}
                        value={workspaceId}
                        onChange={setWorkspaceId}
                        onSubmit={() => void create()}
                    />
                </Field>
                {allowRemote && hosts.length > 0 && (
                    <Field label="Where" htmlFor="new-session-host">
                        <Select
                            id="new-session-host"
                            value={hostId}
                            onChange={e => pickHost(e.target.value)}
                            data-new-session-host
                        >
                            <option value={THIS_MAC} className="bg-gray-900">This Mac</option>
                            {hosts.map(entry => (
                                <option key={entry.id} value={entry.id} className="bg-gray-900">{entry.name} (ssh)</option>
                            ))}
                        </Select>
                    </Field>
                )}
                {allowRemote && allHosts !== null && hosts.length === 0 && (
                    <Field label="Where">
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
                    </Field>
                )}
                {host !== THIS_MAC && (
                    <Field label="Session" htmlFor="new-session-attach">
                        <Select
                            id="new-session-attach"
                            value={attachTo}
                            onChange={e => setAttachTo(e.target.value)}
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
                        </Select>
                    </Field>
                )}
                {code && (
                    <Switch
                        label="Send this project's code"
                        description={`Commit ${changed ? 'changed to ' : ''}${code.commit.slice(0, 7)} · ${code.changes} uncommitted ${code.changes === 1 ? 'file' : 'files'} excluded`}
                        more={template.command?.trim()
                            ? 'Review the commit before sending. The host keeps the command output in a private log.'
                            : 'Review the commit before sending.'}
                        checked={checked}
                        onClick={() => { setFailure(''); toggle() }}
                        disabled={!!creating || !!code.problem}
                        aria-describedby="new-session-exclusions"
                    >
                        <div id="new-session-exclusions" className="text-ds-control text-ds-ink-2">
                            {code.problem !== failure && <p>{code.problem ?? 'Only committed files are sent.'}</p>}
                            {code.excluded.length > 0 && (
                                <div role="region" aria-label="Excluded files" tabIndex={0}
                                    className="ds-focus max-h-[72px] overflow-y-auto break-all">
                                    Excluded: {code.excluded.join(', ')}
                                </div>
                            )}
                        </div>
                    </Switch>
                )}
                {needsChoice && (
                    <div className="flex items-center justify-between gap-2 text-ds-control text-ds-ink-2">
                        {!code || code.problem ? (
                            <>
                                <span>{code ? 'Choose a smaller commit and reload.' : 'Could not read the project commit.'}</span>
                                <Button onClick={() => { setFailure(''); void refreshAfterFailure() }}>Reload preview</Button>
                            </>
                        ) : 'Review this commit and turn on sending again.'}
                    </div>
                )}
                {codeFolder ? (
                    <Field label="Folder on host" htmlFor="new-session-remote-cwd">
                        <div className="flex items-center gap-1">
                            <TextArea id="new-session-remote-cwd" value={codeFolder} rows={2} readOnly data-new-session-remote-cwd />
                            <CopyButton label="folder on host" value={codeFolder} keepWidth />
                        </div>
                    </Field>
                ) : host !== THIS_MAC && !attachRef && (
                    <Field label="Folder on host" htmlFor="new-session-remote-cwd">
                        <Input
                            id="new-session-remote-cwd"
                            value={remoteCwd}
                            onChange={e => setRemoteCwd(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter') void create() }}
                            placeholder="~"
                            className="placeholder-gray-600"
                            data-new-session-remote-cwd
                        />
                    </Field>
                )}
                {!attachRef && (
                    <Field label="Run" htmlFor="related-new-template">
                        <Select
                            id="related-new-template"
                            value={templateId}
                            onChange={e => setTemplateId(e.target.value)}
                            data-related-new-template
                        >
                            {choices.map(choice => (
                                <option key={choice.id} value={choice.id} className="bg-gray-900" data-builtin-template={agentOf.get(choice.id)}>
                                    {choiceLabel(choice)}
                                </option>
                            ))}
                        </Select>
                    </Field>
                )}
                <Field label="Name" htmlFor="related-new-name">
                    <Input
                        id="related-new-name"
                        value={name}
                        onChange={e => setName(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') void create() }}
                        placeholder={attachRef ? attachRef.name : template.name}
                        className="placeholder-gray-600"
                        data-related-new-name
                        autoFocus
                    />
                </Field>
            </div>
            <DialogActions>
                {failure
                    ? <span className="min-w-0 flex-1 text-ds-meta text-ds-danger" role="alert" data-new-session-error>{failure}</span>
                    : <span className="min-w-0 flex-1 text-ds-meta text-gray-500">{codeFolder ? `No Git history is sent. The folder stays on ${hostName} after the session ends.` : host === THIS_MAC ? note : (attachRef
                        ? `Shows ${attachRef.name} on ${hostName}. Ending this session ${attachRef.socket === 'default' ? 'only detaches — your tmux session keeps running' : 'stops it there'}.`
                        : `Runs on ${hostName} over ssh, inside tmux when the host has it.`)}</span>}
                <Button onClick={cancel}>Cancel</Button>
                <Button
                    variant="primary"
                    onClick={() => void create()}
                    disabled={!!creating || needsChoice || !workspaceId || !remoteValid}
                    data-related-new-create
                >
                    <Plus size={12} />
                    {sending ? 'Sending…' : 'Create'}
                </Button>
            </DialogActions>
        </Dialog>
    )
}
