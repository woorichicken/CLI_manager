import { useCallback, useEffect, useState } from 'react'
import { Bot, CheckCircle2, AlertTriangle, Loader2, RefreshCw, Eye, EyeOff } from 'lucide-react'
import { ControlApiSettings as ControlApiConfig, ControlApiState, DEFAULT_CONTROL_API } from '../../../shared/types'
import { Button, CopyButton, Input, Switch } from './ui'

interface ControlApiSettingsProps {
    config?: ControlApiConfig
    onChange: (next: ControlApiConfig) => void
}

/** Ports below this need root on macOS; 0 (random) is only for tests. */
const MIN_PORT = 1024
const MAX_PORT = 65535
const ACCESS_WARNING = 'While enabled, the AI can read, type into and close every session in this app, including the ones you opened.'

/**
 * Settings for the local API an AI uses to open and drive sessions.
 *
 * Applied immediately (no Save button), like the hook toggle above it: the
 * panel shows the server as it actually is — listening, or why it is not.
 */
export function ControlApiSettings({ config, onChange }: ControlApiSettingsProps) {
    const current = { ...DEFAULT_CONTROL_API, ...(config ?? {}) }
    const [state, setState] = useState<ControlApiState | null>(null)
    const [busy, setBusy] = useState(false)
    const [portDraft, setPortDraft] = useState(String(current.port))
    const [folderDraft, setFolderDraft] = useState(current.aiFolderName)
    const [showToken, setShowToken] = useState(false)

    const refresh = useCallback(async () => {
        try {
            setState(await window.api.getControlApiState())
        } catch (error) {
            console.error('Failed to read Control API state:', error)
        }
    }, [])

    useEffect(() => {
        void refresh()
    }, [refresh])

    useEffect(() => {
        setPortDraft(String(current.port))
    }, [current.port])

    useEffect(() => {
        setFolderDraft(current.aiFolderName)
    }, [current.aiFolderName])

    const apply = async (next: ControlApiConfig) => {
        setBusy(true)
        try {
            setState(await window.api.setControlApi(next))
            onChange(next)
        } finally {
            setBusy(false)
        }
    }

    const commitPort = () => {
        const port = Number(portDraft)
        if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) {
            setPortDraft(String(current.port))
            return
        }
        if (port !== current.port) void apply({ ...current, port })
    }

    const commitFolder = () => {
        const aiFolderName = folderDraft.trim()
        if (aiFolderName !== current.aiFolderName) void apply({ ...current, aiFolderName })
    }

    const regenerate = async () => {
        setBusy(true)
        try {
            setState(await window.api.regenerateControlApiToken())
        } finally {
            setBusy(false)
        }
    }

    const token = state?.token ?? ''
    const mcpUrl = state?.mcpUrl ?? `http://127.0.0.1:${current.port}/mcp`
    const claudeCommand = `claude mcp add --scope user --transport http cli-manager ${mcpUrl} --header "Authorization: Bearer ${token}"`

    return (
        <div className="mb-8 pb-6 border-b border-ds-line">
            <h3 className="text-ds-label font-semibold text-ds-ink mb-1 flex items-center gap-2">
                <Bot size={14} className="text-ds-success" />
                AI Control API
            </h3>
            <p className="text-ds-control text-ds-ink-2 mb-4">
                Let an AI (Claude Code, Codex, scripts) open sessions here, run your templates, type prompts and read the
                results — in terminals you can watch and step into. Sessions it works in are shown in green.
            </p>

            <Switch
                label={<>
                    Enable AI Control API
                    {busy && <Loader2 size={14} className="inline ml-2 text-ds-ink-2 animate-spin" />}
                </>}
                description="Listen on 127.0.0.1 and require a token."
                more={`Local only (127.0.0.1) and token-protected. ${ACCESS_WARNING}`}
                checked={current.enabled}
                disabled={busy}
                aria-describedby="control-api-access-warning"
                onClick={() => void apply({ ...current, enabled: !current.enabled })}
            >
                <p id="control-api-access-warning" className="mt-1 text-ds-control text-ds-ink-2">{ACCESS_WARNING}</p>
            </Switch>

            {current.enabled && (
                <div className="mt-5 space-y-4">
                    {state?.error ? (
                        <p className="text-ds-meta text-ds-warning flex items-start gap-1">
                            <AlertTriangle size={11} className="mt-0.5 shrink-0" />
                            <span>{state.error}</span>
                        </p>
                    ) : state?.running ? (
                        <p className="text-ds-meta text-ds-success flex items-start gap-1">
                            <CheckCircle2 size={11} className="mt-0.5 shrink-0" />
                            <span>Listening on <code>{state.url}</code></span>
                        </p>
                    ) : null}

                    <div className="flex items-center justify-between gap-4">
                        <div className="min-w-0">
                            <label htmlFor="control-api-port" className="block text-ds-label text-ds-ink">Port</label>
                            <p className="text-ds-control text-ds-ink-2 mt-0.5">Changing it means re-running the connect command below.</p>
                        </div>
                        <Input
                            id="control-api-port"
                            type="number"
                            min={MIN_PORT}
                            max={MAX_PORT}
                            value={portDraft}
                            disabled={busy}
                            onChange={(e) => setPortDraft(e.target.value)}
                            onBlur={commitPort}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') commitPort()
                            }}
                            className="max-w-24 shrink-0 font-mono"
                        />
                    </div>

                    <div className="flex items-center justify-between gap-4">
                        <div className="min-w-0">
                            <label htmlFor="control-api-folder-name" className="block text-ds-label text-ds-ink">Sidebar folder for AI workspaces</label>
                            <p className="text-ds-control text-ds-ink-2 mt-0.5">
                                Folders the AI opens that are not registered yet go here (created on first use). Leave empty
                                for the top level. Folders you already registered stay where they are.
                            </p>
                        </div>
                        <Input
                            id="control-api-folder-name"
                            type="text"
                            value={folderDraft}
                            placeholder="Top level"
                            disabled={busy}
                            data-testid="control-api-folder-name"
                            onChange={(e) => setFolderDraft(e.target.value)}
                            onBlur={commitFolder}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') commitFolder()
                            }}
                            className="max-w-32 shrink-0"
                        />
                    </div>

                    <div>
                        <div className="flex items-center justify-between gap-2">
                            <p className="text-ds-label text-ds-ink">Token</p>
                            <div className="flex items-center gap-2">
                                <Button
                                    onClick={() => setShowToken((v) => !v)}
                                    iconOnly
                                    aria-label={showToken ? 'Hide token' : 'Show token'}
                                    title={showToken ? 'Hide token' : 'Show token'}
                                >
                                    {showToken ? <EyeOff size={12} /> : <Eye size={12} />}
                                </Button>
                                <CopyButton value={token} label="token" />
                                <Button
                                    onClick={() => void regenerate()}
                                    disabled={busy}
                                    title="Issue a new token. Clients using the old one stop working."
                                >
                                    <RefreshCw size={12} />
                                    Regenerate
                                </Button>
                            </div>
                        </div>
                        <code className="block mt-1 text-ds-meta text-ds-ink-2 font-mono break-all">
                            {showToken ? token : '•'.repeat(Math.min(token.length, 32))}
                        </code>
                    </div>

                    <div>
                        <div className="flex items-center justify-between gap-2">
                            <p className="text-ds-label text-ds-ink">Connect Claude Code (MCP)</p>
                            <CopyButton value={claudeCommand} label="command" />
                        </div>
                        <p className="text-ds-control text-ds-ink-2 mt-0.5 mb-1">
                            Run once in a terminal. Claude Code then gets tools like open_session, send_input and wait_for_idle.
                        </p>
                        <code className="block text-ds-meta text-ds-ink-2 font-mono break-all bg-ds-page rounded p-2">
                            {showToken ? claudeCommand : claudeCommand.replace(token, '<token>')}
                        </code>
                    </div>

                    {state?.discoveryPath && (
                        <p className="text-ds-meta text-ds-ink-2">
                            Scripts can read the URL and token from <code className="text-ds-ink-2">{state.discoveryPath}</code>{' '}
                            (owner-only, removed when the app quits).
                        </p>
                    )}

                    <div className="p-3 bg-blue-500/10 border border-blue-500/20 rounded">
                        <p className="text-ds-control text-blue-200">
                            <strong>Tip:</strong> Ask your AI something like "open a claude-code session in ~/project and have it
                            fix the failing test". A green session is one the AI has used; turn this switch off to end its
                            access.
                        </p>
                    </div>
                </div>
            )}
        </div>
    )
}
