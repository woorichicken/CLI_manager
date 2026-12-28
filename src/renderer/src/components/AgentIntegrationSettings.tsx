import React, { useCallback, useEffect, useState } from 'react'
import { Terminal, CheckCircle2, AlertTriangle, Loader2, Bell, MinusCircle } from 'lucide-react'
import {
    DEFAULT_HOOK_INTEGRATION,
    DEFAULT_USAGE_ALERTS,
    HookInstallState,
    HookIntegrationSettings,
    HookTargetState,
    UsageAlertSettings
} from '../../../shared/types'
import { Switch, SwitchControl } from './ui'

interface AgentIntegrationSettingsProps {
    hooks?: HookIntegrationSettings
    usageAlerts?: UsageAlertSettings
    onChange: (next: { agentHooks: HookIntegrationSettings; usageAlerts: UsageAlertSettings }) => void
}

/** Renders what is actually on disk, including the command we are chaining to. */
function TargetStatus({ state }: { state?: HookTargetState }) {
    if (!state) return null

    // A skipped target is reported before an error is even considered: it is a
    // description of the machine, not a fault, and must not look like one.
    if (state.skipped) {
        return (
            <p className="text-ds-meta text-ds-ink-2 mt-1 flex items-start gap-1">
                <MinusCircle size={11} className="mt-0.5 shrink-0" />
                <span>{state.skipReason ?? 'Not applicable on this machine'}</span>
            </p>
        )
    }

    if (state.error) {
        return (
            <p className="text-ds-meta text-ds-warning mt-1 flex items-start gap-1">
                <AlertTriangle size={11} className="mt-0.5 shrink-0" />
                <span>{state.error}</span>
            </p>
        )
    }

    if (!state.installed) return null

    return (
        <p className="text-ds-meta text-ds-success mt-1 flex items-start gap-1">
            <CheckCircle2 size={11} className="mt-0.5 shrink-0" />
            <span>
                Connected
                {state.wrapped && (
                    <span className="text-ds-ink-2"> · chaining to your existing command ({state.wrapped.slice(0, 60)})</span>
                )}
            </span>
        </p>
    )
}

/** The connections that are off, and that could not be taken out of their file. */
function leftInPlace(result: HookInstallState, hooks: HookIntegrationSettings) {
    return [
        { label: 'Claude Code — session events', on: hooks.claudeHooks, state: result.claudeHooks },
        { label: 'Claude Code — usage', on: hooks.claudeStatusLine, state: result.claudeStatusLine },
        { label: 'Codex — turn completion', on: hooks.codexNotify, state: result.codexNotify }
    ].filter(({ on, state }) => state.error && !(hooks.enabled && on))
}

/** What turning the integration or a connection off could not take out of a file: the same words as a connection that failed. */
function LeftInPlace({ result, hooks }: { result: HookInstallState; hooks: HookIntegrationSettings }) {
    const failed = leftInPlace(result, hooks)
    if (failed.length === 0) return null
    return (
        <div className="mt-4 space-y-2" role="alert" data-testid="agent-hooks-left">
            {failed.map(({ label, state }) => (
                <div key={label}>
                    <p className="text-ds-label text-ds-ink">{label} — not taken out</p>
                    <TargetStatus state={state} />
                </div>
            ))}
        </div>
    )
}

const SWITCHES = ['enabled', 'claudeHooks', 'claudeStatusLine', 'codexNotify'] as const

function ThresholdRow({
    label,
    hint,
    warning,
    value,
    onChange
}: {
    label: string
    hint: string
    /** Why this alert cannot fire right now, shown in place of nothing happening silently */
    warning?: string
    value: number
    onChange: (next: number) => void
}) {
    return (
        <div className="flex items-center justify-between gap-4 py-2">
            <div className="min-w-0">
                <p className="text-ds-label text-ds-ink">{label}</p>
                <p className="text-ds-control text-ds-ink-2 mt-0.5">{hint}</p>
                {warning && (
                    <p className="text-ds-control text-ds-warning mt-1 flex items-start gap-1">
                        <AlertTriangle size={11} className="mt-0.5 shrink-0" />
                        <span>{warning}</span>
                    </p>
                )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
                <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={value}
                    onChange={(e) => onChange(Number(e.target.value))}
                    className="w-32 accent-blue-500"
                />
                <span className={`text-ds-control font-mono w-10 text-right ${value === 0 ? 'text-ds-ink-2' : 'text-ds-ink'}`}>
                    {value === 0 ? 'off' : `${value}%`}
                </span>
            </div>
        </div>
    )
}

/**
 * Settings for the official CLI integrations.
 *
 * This is opt-in and stays opt-in: turning it on edits files the user owns
 * (`~/.claude/settings.json`, `~/.codex/config.toml`). The panel therefore
 * always shows the verified on-disk state rather than what we intended to
 * write, and names any command we are chaining to so nothing looks lost.
 */
export function AgentIntegrationSettings({ hooks, usageAlerts, onChange }: AgentIntegrationSettingsProps) {
    const current = { ...DEFAULT_HOOK_INTEGRATION, ...(hooks ?? {}) }
    const alerts = { ...DEFAULT_USAGE_ALERTS, ...(usageAlerts ?? {}) }

    const [installState, setInstallState] = useState<HookInstallState | null>(null)
    // Only what a switch-off just answered: `verify()` also reports a broken file to someone who never turned this on.
    const [offResult, setOffResult] = useState<HookInstallState | null>(null)
    const [busy, setBusy] = useState(false)

    const refresh = useCallback(async () => {
        try {
            setInstallState(await window.api.getHookState())
        } catch (error) {
            console.error('Failed to read hook state:', error)
        }
    }, [])

    useEffect(() => {
        void refresh()
    }, [refresh])

    /**
     * Applies a change immediately rather than on a Save button: installing
     * writes to disk, and the verified result is the only honest confirmation
     * we can show.
     */
    const apply = async (next: HookIntegrationSettings) => {
        setBusy(true)
        try {
            const result = await window.api.setHookIntegration(next)
            if (result.success && result.data) setInstallState(result.data)
            else await refresh()
            const isSwitchOff = SWITCHES.some((name) => current[name] && !next[name])
            const isLeftNamed = offResult !== null && leftInPlace(offResult, current).length > 0
            setOffResult((isSwitchOff || isLeftNamed) && result.success && result.data ? result.data : null)
            onChange({ agentHooks: next, usageAlerts: alerts })
        } finally {
            setBusy(false)
        }
    }

    const updateAlerts = async (next: UsageAlertSettings) => {
        await window.api.setUsageAlerts(next)
        onChange({ agentHooks: current, usageAlerts: next })
    }

    return (
        <>
            <div>
                <h3 className="text-ds-label font-semibold text-ds-ink mb-1">Official Agent Hooks</h3>
                <p className="text-ds-control text-ds-ink-2 mb-4">
                    Read session status and usage straight from Claude Code and Codex instead of guessing from
                    terminal output. Your existing hooks and status line keep running — CLI Manager chains to them.
                </p>

                <Switch
                    label={<span className="flex items-center gap-2">
                        Enable Official Integration
                        {busy && <Loader2 size={14} className="text-ds-ink-2 animate-spin" aria-hidden />}
                    </span>}
                    description="Edits Claude and Codex settings. Turn off to restore them."
                    more="Edits ~/.claude/settings.json and ~/.codex/config.toml. Turning this off restores them."
                    checked={current.enabled}
                    disabled={busy}
                    onClick={() => void apply({ ...current, enabled: !current.enabled })}
                />

                {offResult && <LeftInPlace result={offResult} hooks={current} />}

                {current.enabled && (
                    <div className="mt-6 pt-4 border-t border-ds-line space-y-4">
                        <h4 className="text-ds-label font-medium text-ds-ink flex items-center gap-2">
                            <Terminal size={14} className="text-blue-400" />
                            Connections
                        </h4>

                        <Switch
                            label="Claude Code — session events"
                            description="Show when Claude runs, finishes or needs approval."
                            more="Exact running / finished / waiting-for-approval status, including for the tab you are viewing."
                            checked={current.claudeHooks}
                            disabled={busy}
                            onClick={() => void apply({ ...current, claudeHooks: !current.claudeHooks })}
                        >
                            {current.claudeHooks && <TargetStatus state={installState?.claudeHooks} />}
                        </Switch>

                        <Switch
                            label="Claude Code — usage"
                            description="Set a status line for 5-hour and weekly subscription limits."
                            more="Official 5-hour and weekly limits. Claude Code exposes these only through the status line, so enabling this sets one — subscription plans only."
                            checked={current.claudeStatusLine}
                            disabled={busy}
                            onClick={() => void apply({ ...current, claudeStatusLine: !current.claudeStatusLine })}
                        >
                            {current.claudeStatusLine && <TargetStatus state={installState?.claudeStatusLine} />}
                        </Switch>

                        <Switch
                            label="Codex — turn completion"
                            description="Use Codex to detect when a turn ends. Typing marks the start."
                            more="Codex only reports when a turn finishes; the start of a turn is still detected from your typing. Codex usage is read from its session files and needs no hook."
                            checked={current.codexNotify}
                            disabled={busy}
                            onClick={() => void apply({ ...current, codexNotify: !current.codexNotify })}
                        >
                            {current.codexNotify && <TargetStatus state={installState?.codexNotify} />}
                        </Switch>

                        <p className="text-ds-meta text-ds-ink-2 pt-2">
                            Sessions without hooks keep using the existing output-based detection, so nothing stops working
                            if a connection fails.
                        </p>
                    </div>
                )}
            </div>

            <div className="mt-8 pt-6 border-t border-ds-line">
                <h3 className="text-ds-label font-semibold text-ds-ink mb-1 flex items-center gap-2">
                    <Bell size={14} className="text-ds-warning" />
                    Usage Alerts
                </h3>
                <p className="text-ds-control text-ds-ink-2 mb-3">
                    Get a desktop notification before a limit cuts your agents off. Fires once per window and re-arms
                    when the window resets. Set to 0 to disable a tool.
                </p>

                <div className="flex items-center justify-between py-2 border-b border-ds-line">
                    <p className="text-ds-label text-ds-ink">Enable usage alerts</p>
                    <SwitchControl
                        aria-label="Enable usage alerts"
                        checked={alerts.enabled}
                        onClick={() => void updateAlerts({ ...alerts, enabled: !alerts.enabled })}
                    />
                </div>

                {alerts.enabled && (
                    <div className="divide-y divide-ds-line">
                        <ThresholdRow
                            label="Claude Code"
                            hint="Alerts on whichever of the 5-hour or weekly windows crosses first"
                            // Claude only reports usage through the status line this integration installs,
                            // so with it off the alert never receives a number and stays silent.
                            warning={
                                current.enabled && current.claudeStatusLine
                                    ? undefined
                                    : 'Never fires while "Claude Code — usage" is off under Official Agent Hooks above.'
                            }
                            value={alerts.claudeThresholdPercent}
                            onChange={(value) => void updateAlerts({ ...alerts, claudeThresholdPercent: value })}
                        />
                        <ThresholdRow
                            label="Codex"
                            hint="Weekly window"
                            value={alerts.codexThresholdPercent}
                            onChange={(value) => void updateAlerts({ ...alerts, codexThresholdPercent: value })}
                        />
                    </div>
                )}

                <div className="p-3 bg-blue-500/10 border border-blue-500/20 rounded mt-4">
                    <p className="text-ds-control text-blue-200">
                        <strong>Tip:</strong> Claude Code reports usage only after a session's first response, and only on
                        subscription plans. Codex usage appears as soon as a session file exists.
                    </p>
                </div>
            </div>
        </>
    )
}
