import { ChatViewSettings } from './ChatViewSettings'
import { MemoPaperSetting } from './MemoPaperSetting'
import { KeptSessionsNote } from './KeptSessionsNote'
import { PreviewMark } from './PreviewMark'
import { PREVIEW_SETTINGS } from '../../../shared/preview'
import React, { useState, useEffect, useRef } from 'react'
import { UserSettings, EditorType, TerminalTemplate, HooksSettings, LoopDetectionConfig, LoopCountMode, DEFAULT_LOOP_DETECTION, DEFAULT_PHONE, effectiveShortcuts, mergeChangedFields, withChangedSettings, playgroundShown, sessionStatusShown } from '../../../shared/types'
import { BotMessageSquare, Smartphone, PanelLeft, MessageSquare, Puzzle, Server, BookOpen } from 'lucide-react'
import { X, Check, AlertCircle, CircleAlert, Plus, Trash2, Code2, Play, Package, GitBranch, Terminal, Settings as SettingsIcon, Monitor, Github, FolderOpen, Folder, Download, RefreshCw, Loader2, Home, Keyboard, Bug, HelpCircle, ExternalLink, GripVertical, Bot } from 'lucide-react'
import { Reorder } from 'framer-motion'
import { v4 as uuidv4 } from 'uuid'
import { KeyboardSettings } from './KeyboardSettings'
import { AgentIntegrationSettings } from './AgentIntegrationSettings'
import { AgentSkillSettings } from './AgentSkillSettings'
import { FinishedSessionsSetting } from './FinishedSessionsSetting'
import { LocalClaudeAccountSetting } from './LocalClaudeAccountSetting'
import { BotWebhookSettings } from './Bots/BotWebhookSettings'
import { BotsFolderSetting } from './BotsFolderSetting'
import { ControlApiSettings } from './ControlApiSettings'
import { PluginSettings } from './Plugins/PluginSettings'
import { PhoneSettings } from './PhoneSettings'
import { RemoteHostsSettings } from './RemoteHosts/RemoteHostsSettings'
import { CHANGELOG_URL } from '../constants/links'
import { FeedbackModeSetting } from './Feedback/FeedbackModeSetting'
import { AppLogSetting } from './AppLogSetting'
import { TerminalLinkSchemesSetting } from './TerminalLinkSchemesSetting'
import { ResourceHistorySetting } from './ResourceHistorySetting'
import { StatusCommandSetting } from './StatusCommandSetting'
import { SessionStatusOptions } from './SessionStatusOptions'
import { HeaderButtonsSetting } from './HeaderButtonsSetting'
import { GuideSettings } from './GuideSettings'
import { requestAppPageTab } from '../hooks/usePluginTabs'
import type { PtyDaemonRunning } from '../../../shared/types'
import { DaemonVersion } from './DaemonVersion'
import { requestSidebarBots } from '../utils/sidebarViewRequest'
import { SidebarBotsSetting } from './SidebarBotsSetting'
import { SettingsCategoryList, revealSetting } from './SettingsCategoryList'
import type { SettingsCategory } from './settingsIndex'
import { ThirdPartyNotices } from './ThirdPartyNotices'
import { TemplateLogoField } from './TemplateLogoField'
import { useModalKeyboard } from '../hooks/useModalKeyboard'
import { useLocalClaudeAccountDraft } from '../hooks/useLocalClaudeAccountDraft'

type UpdateStatus = 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'ready' | 'error'

interface UpdateState {
    status: UpdateStatus
    version?: string
    percent?: number
    message?: string
}

interface SettingsProps {
    isOpen: boolean
    onClose: () => void
    onSave?: (settings: UserSettings) => void
    initialCategory?: SettingsCategory
    onResetOnboarding?: () => void
    /** Plugins › «Open in a tab» (fb-1203 49215849): the App opens the Plugins tab */
    onOpenPluginsTab?: () => void
}

/** How long the search keeps looking for a found setting's title while its tab draws (some load their parts). */
const REVEAL_TRIES = 20
const REVEAL_TRY_MS = 50

/** The settings as a person edits them: `github` is filled in by the git check that runs as Settings opens, not by them. */
function comparableSettings(value: UserSettings): string {
    return JSON.stringify({ ...value, github: undefined })
}

export function Settings({ isOpen, onClose, onSave, initialCategory = 'general', onResetOnboarding, onOpenPluginsTab }: SettingsProps) {
    /** What was loaded on open, to tell whether «Open in a tab» may close the window without dropping an edit. */
    const loadedRef = useRef<{ settings?: string; templates?: string; loop?: string }>({})
    const [settings, setSettings] = useState<UserSettings>({
        theme: 'dark',
        fontSize: 14,
        fontFamily: 'Monaco, Courier New, monospace',
        defaultShell: 'zsh',
        defaultEditor: 'vscode',
        portFilter: {
            enabled: true,
            minPort: 3000,
            maxPort: 9000
        },
        github: undefined,
        notifications: {
            enabled: false,  // 기본값을 false로 설정 (알림 끄기)
            tools: {
                cc: true,
                codex: true,
                gemini: true,
                generic: true
            }
        }
    })
    /** The saved settings have arrived: until then the switches show the defaults above, not the person's. */
    const [settingsLoaded, setSettingsLoaded] = useState(false)
    const [githubCheckStatus, setGithubCheckStatus] = useState<'checking' | 'success' | 'error' | null>(null)
    const [templates, setTemplates] = useState<TerminalTemplate[]>([])
    const [editingTemplate, setEditingTemplate] = useState<TerminalTemplate | null>(null)
    const [activeCategory, setActiveCategory] = useState<SettingsCategory>(initialCategory)
    const claudeAccount = useLocalClaudeAccountDraft(isOpen)
    /** the setting the search opened (74c893e6): its tab scrolls to it once drawn */
    const [revealTitle, setRevealTitle] = useState<{ title: string; at: number } | null>(null)
    const contentRef = useRef<HTMLDivElement>(null)
    /** the whole of it (the template editor is a window beside the main one) and the main window */
    const layerRef = useRef<HTMLDivElement>(null)
    const dialogRef = useRef<HTMLDivElement>(null)
    useEffect(() => {
        if (!revealTitle) return
        let tries = 0
        let timer = 0
        const look = (): void => {
            if (revealSetting(contentRef.current, revealTitle.title) || ++tries >= REVEAL_TRIES) return
            timer = window.setTimeout(look, REVEAL_TRY_MS)
        }
        timer = window.setTimeout(look, 0)
        return () => window.clearTimeout(timer)
    }, [revealTitle, activeCategory])
    const [appVersion, setAppVersion] = useState<string>('')
    const [daemon, setDaemon] = useState<PtyDaemonRunning | null>(null)
    const [updateState, setUpdateState] = useState<UpdateState>({ status: 'idle' })
    const [showUpdateHelp, setShowUpdateHelp] = useState(false)
    // Shell configuration states
    const [isCustomShell, setIsCustomShell] = useState(false)
    const [shellValidation, setShellValidation] = useState<{ status: 'idle' | 'checking' | 'valid' | 'invalid', message?: string }>({ status: 'idle' })
    const standardShells = ['zsh', 'bash', 'fish', 'sh', '/bin/zsh', '/bin/bash']
    // Editor configuration states
    const [isCustomEditor, setIsCustomEditor] = useState(false)
    const [editorValidation, setEditorValidation] = useState<{ status: 'idle' | 'checking' | 'valid' | 'invalid', message?: string }>({ status: 'idle' })
    const [customEditorPath, setCustomEditorPath] = useState('')
    const standardEditors: EditorType[] = ['vscode', 'cursor', 'antigravity']

    // Loop detection config state (separate from UserSettings)
    const [loopConfig, setLoopConfig] = useState<LoopDetectionConfig>(DEFAULT_LOOP_DETECTION)

    useEffect(() => {
        if (isOpen) {
            setActiveCategory(initialCategory)
            // Load settings from main process
            loadedRef.current = {}
            window.api.getSettings().then((loadedSettings: UserSettings) => {
                if (loadedSettings) {
                    // Auto-fix: trim custom editor path if it has whitespace
                    const trimmedEditorPath = (loadedSettings.customEditorPath || '').trim()
                    const needsAutoFix = loadedSettings.customEditorPath !== trimmedEditorPath

                    // Update settings with trimmed value
                    const cleanedSettings = {
                        ...loadedSettings,
                        customEditorPath: trimmedEditorPath || undefined
                    }

                    setSettings(cleanedSettings)
                    loadedRef.current.settings = comparableSettings(cleanedSettings)
                    // Check if current shell is a custom path
                    setIsCustomShell(!standardShells.includes(loadedSettings.defaultShell))
                    // Check if current editor is custom
                    setIsCustomEditor(loadedSettings.defaultEditor === 'custom')
                    // Trim custom editor path to remove any accidental whitespace
                    setCustomEditorPath(trimmedEditorPath)

                    // Auto-save if we fixed whitespace
                    if (needsAutoFix) {
                        window.api.saveSettings(cleanedSettings).then(() => {
                            console.log('[Settings] Auto-fixed custom editor path whitespace')
                        })
                    }
                }
                setSettingsLoaded(true)
            }).catch(() => {
                // If getSettings is not available, use defaults
                setSettingsLoaded(true)
            })

            // Load templates
            window.api.getTemplates().then((loaded) => {
                loadedRef.current.templates = JSON.stringify(loaded)
                setTemplates(loaded)
            }).catch(() => {
                // If getTemplates is not available, use empty array
            })

            // Load loop detection config
            window.api.getLoopConfig().then((result) => {
                if (result?.success && result.data) {
                    loadedRef.current.loop = JSON.stringify(result.data)
                    setLoopConfig(result.data)
                }
            }).catch(() => {
                // Fall back to defaults if the call fails
            })

            // Automatically check git config when settings open
            checkGitConfig()

            // Get app version
            window.api.getAppVersion().then(setAppVersion)
            window.api.ptyDaemonRunning().then(setDaemon).catch(() => setDaemon(null))
        }
    }, [isOpen, initialCategory])

    const isOpenRef = useRef(isOpen)
    isOpenRef.current = isOpen
    useEffect(() => window.api.onUpdateStatus((data) => {
        const followedWhileClosed = data.status === 'downloading' || data.status === 'ready' || data.downloadFailed
        if (!isOpenRef.current && !followedWhileClosed) return
        setUpdateState({
            status: data.status as UpdateStatus,
            version: data.version,
            percent: data.percent,
            message: data.message
        })
    }), [])

    const handleCheckForUpdate = async () => {
        setUpdateState({ status: 'checking' })
        try {
            const result = await window.api.checkForUpdate() as any

            if (result.isDev) {
                // Dev mode - can't check updates
                setUpdateState({ status: 'error', message: 'Dev mode' })
                return
            }

            if (!result.success) {
                setUpdateState({ status: 'error', message: result.error })
                return
            }

            if (result.hasUpdate) {
                // Update available - autoUpdater events will handle the rest
                setUpdateState({ status: 'available', version: result.version })
            } else {
                // Already up to date
                setUpdateState({ status: 'not-available' })
            }
        } catch (error: any) {
            setUpdateState({ status: 'error', message: error.message })
        }
    }

    const handleDownloadUpdate = () => {
        setUpdateState(prev => ({ ...prev, status: 'downloading', percent: 0 }))
        window.api.downloadUpdate()
    }

    const handleInstallUpdate = () => {
        window.api.installUpdate()
    }

    // what the window holds right now, also between the awaits of Save — an API change can land while it saves
    const settingsNowRef = useRef(settings)
    settingsNowRef.current = settings
    const loopNowRef = useRef(loopConfig)
    loopNowRef.current = loopConfig

    const handleSave = async () => {
        if (claudeAccount.changed && !claudeAccount.nameOk) {
            void claudeAccount.save()
            setActiveCategory('agents')
            claudeAccount.reveal()
            return
        }
        // loop detection is edited apart from the rest; the App saves `settings` back whole after this, so it carries the same value
        await window.api.saveSettings({ ...settings, loopDetection: loopConfig })
        await window.api.saveTemplates(templates)
        await window.api.setLoopConfig(loopNowRef.current).catch(() => {
            // Ignore errors saving loop config
        })
        onSave?.({ ...settingsNowRef.current, loopDetection: loopNowRef.current })
        if (!(await claudeAccount.save())) {
            setActiveCategory('agents')
            claudeAccount.reveal()
            return
        }
        onClose()
    }

    // The Control API changed settings while this window is open: take in what it changed, keep the person's other edits.
    useEffect(() => {
        if (!isOpen) return
        return window.api.onSettingsChanged?.(({ changed, settings: saved, previous }) => {
            const loaded = loadedRef.current.settings ? (JSON.parse(loadedRef.current.settings) as UserSettings) : undefined
            const next = withChangedSettings(settingsNowRef.current, saved, changed, previous ?? {})
            settingsNowRef.current = next
            setSettings(next)
            if (loaded) loadedRef.current.settings = comparableSettings(withChangedSettings(loaded, saved, changed))
            if (changed.includes('defaultShell')) setIsCustomShell(!standardShells.includes(next.defaultShell))
            if (changed.includes('defaultEditor')) setIsCustomEditor(next.defaultEditor === 'custom')
            if (changed.includes('customEditorPath')) setCustomEditorPath(next.customEditorPath ?? '')
            if (changed.includes('loopDetection')) {
                const savedLoop = { ...DEFAULT_LOOP_DETECTION, ...(saved.loopDetection ?? {}) }
                const loop = mergeChangedFields(loopNowRef.current, savedLoop, previous?.loopDetection)
                loopNowRef.current = loop
                setLoopConfig(loop)
                loadedRef.current.loop = JSON.stringify(savedLoop)
            }
        })
    }, [isOpen])

    const handleAddTemplate = async () => {
        const newTemplate: TerminalTemplate = {
            id: uuidv4(),
            name: 'New Template',
            icon: 'terminal',
            description: '',
            command: ''
        }
        setEditingTemplate(newTemplate)
    }

    const handleSaveTemplate = () => {
        if (editingTemplate) {
            const existingIndex = templates.findIndex(t => t.id === editingTemplate.id)
            if (existingIndex >= 0) {
                setTemplates(prev => prev.map((t, i) => i === existingIndex ? editingTemplate : t))
            } else {
                setTemplates(prev => [...prev, editingTemplate])
            }
            setEditingTemplate(null)
        }
    }

    const handleDeleteTemplate = (id: string) => {
        setTemplates(prev => prev.filter(t => t.id !== id))
    }

    const getTemplateIcon = (iconName: string) => {
        switch (iconName) {
            case 'code': return <Code2 size={16} />
            case 'play': return <Play size={16} />
            case 'package': return <Package size={16} />
            case 'git': return <GitBranch size={16} />
            default: return <Terminal size={16} />
        }
    }

    const checkGitConfig = async () => {
        setGithubCheckStatus('checking')
        try {
            const config = await window.api.checkGitConfig()
            if (config) {
                setSettings(prev => ({
                    ...prev,
                    github: {
                        username: config.username || '',
                        email: config.email || '',
                        isAuthenticated: !!(config.username && config.email)
                    }
                }))
                setGithubCheckStatus('success')
            } else {
                setGithubCheckStatus('error')
            }
        } catch (error) {
            setGithubCheckStatus('error')
        }
    }

    // the keyboard stays in Settings while it is open, Esc closes it, and it goes back where it was (101a2274 · 4573feea)
    useModalKeyboard(layerRef, dialogRef, isOpen, {
        initialFocus: () => layerRef.current?.querySelector<HTMLElement>('[data-testid="settings-search"]') ?? null,
        // a window inside first (the template editor, Update help); then Settings itself, as Cancel — unsaved edits go
        onEscape: () => {
            if (editingTemplate) setEditingTemplate(null)
            else if (showUpdateHelp) setShowUpdateHelp(false)
            else onClose()
        },
    })

    if (!isOpen) return null

    // Grouped so a long flat list reads as four places (e3ac1981). Ids, labels and stored values are
    // unchanged; only the order and the headings are new.
    const categoryGroups: { label: string; items: { id: SettingsCategory; label: string; icon: React.ReactNode }[] }[] = [
        {
            label: 'App',
            items: [
                { id: 'general', label: 'General', icon: <SettingsIcon size={16} /> },
                { id: 'keyboard', label: 'Keyboard', icon: <Keyboard size={16} /> },
                { id: 'sidebar', label: 'Sidebar', icon: <PanelLeft size={16} /> },
            ],
        },
        {
            label: 'Sessions',
            items: [
                { id: 'terminal', label: 'Terminal', icon: <Terminal size={16} /> },
                { id: 'chat', label: 'Chat', icon: <MessageSquare size={16} /> },
                { id: 'templates', label: 'Templates', icon: <Play size={16} /> },
                { id: 'agents', label: 'Agents', icon: <Bot size={16} /> },
                { id: 'bots', label: 'Bots', icon: <BotMessageSquare size={16} /> },
            ],
        },
        {
            label: 'Connections',
            items: [
                { id: 'phone', label: 'Phone', icon: <Smartphone size={16} /> },
                { id: 'remote-hosts', label: 'Remote hosts', icon: <Server size={16} /> },
                { id: 'git', label: 'Git (Local)', icon: <GitBranch size={16} /> },
                { id: 'github', label: 'GitHub', icon: <Github size={16} /> },
                { id: 'port-monitoring', label: 'Port Monitoring', icon: <Monitor size={16} /> },
                { id: 'loop', label: 'Loop', icon: <RefreshCw size={16} /> },
                { id: 'plugins', label: 'Plugins', icon: <Puzzle size={16} /> },
            ],
        },
        {
            label: 'Editor',
            items: [
                { id: 'editor', label: 'Editor', icon: <Code2 size={16} /> },
                // Developer tools - uncomment to enable testing dialogs
                // { id: 'developer', label: 'Developer', icon: <Bug size={16} /> },
            ],
        },
        {
            label: 'Help',
            items: [
                { id: 'guide', label: 'Guide', icon: <BookOpen size={16} /> },
            ],
        },
    ]

    /** Settings was edited since it opened: closing it for a tab would drop the edit, so the tab opens behind it. */
    const editedSinceOpen = (): boolean => {
        const loaded = loadedRef.current
        return (loaded.settings !== undefined && loaded.settings !== comparableSettings(settings))
            || (loaded.templates !== undefined && loaded.templates !== JSON.stringify(templates))
            || (loaded.loop !== undefined && loaded.loop !== JSON.stringify(loopConfig))
            || claudeAccount.changed
    }
    const OPENED_BEHIND = 'Opened in a tab. Save or Cancel your other changes to see it.'

    return (
        <div ref={layerRef} className="contents" data-settings-layer>
            <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/60 backdrop-blur-sm">
                <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="Settings" tabIndex={-1} data-settings-dialog
                    className="bg-[#1e1e20] border border-white/10 rounded-lg w-[800px] h-[600px] overflow-hidden shadow-2xl flex flex-col outline-none">
                    {/* Header */}
                    <div className="flex items-center justify-between p-4 border-b border-white/10">
                        <h2 className="text-lg font-semibold text-white">Settings</h2>
                        <button
                            onClick={onClose}
                            title="Close Settings"
                            aria-label="Close Settings"
                            data-testid="settings-close"
                            className="p-1 hover:bg-white/10 rounded transition-colors"
                        >
                            <X size={18} className="text-gray-400" />
                        </button>
                    </div>

                    {/* Content - Split Layout */}
                    <div className="flex flex-1 overflow-hidden">
                        {/* Left Sidebar - Categories */}
                        <div className="w-48 border-r border-white/10 bg-black/20 overflow-hidden flex flex-col">
                            {/* the search over the tabs (74c893e6) and the tabs, grouped */}
                            <SettingsCategoryList
                                groups={categoryGroups}
                                activeCategory={activeCategory}
                                shortcuts={effectiveShortcuts(settings.keyboard?.shortcuts)}
                                onOpen={(category, entry) => {
                                    setActiveCategory(category)
                                    setRevealTitle(entry ? { title: entry.title, at: Date.now() } : null)
                                }}
                            />
                            {/* Version and Update Section */}
                            <div className="p-3 border-t border-white/5 space-y-2">
                                {appVersion && (
                                    <div className="text-center leading-tight relative">
                                        <div className="text-[10px] text-gray-500 flex items-center justify-center gap-1">
                                            v{appVersion}
                                            <button
                                                onClick={() => setShowUpdateHelp(!showUpdateHelp)}
                                                className="text-gray-500 hover:text-gray-300 transition-colors"
                                                title="Update help"
                                            >
                                                <HelpCircle size={10} />
                                            </button>
                                        </div>
                                        {daemon && <DaemonVersion daemon={daemon} appVersion={appVersion} />}
                                        <a
                                            href={CHANGELOG_URL}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="text-[9px] text-blue-500 hover:text-blue-400"
                                        >
                                            view changelog
                                        </a>
                                        <span className="text-[9px] text-gray-600"> · </span>
                                        <ThirdPartyNotices />
                                    </div>
                                )}

                                {/* Update Status */}
                                {updateState.status === 'checking' && (
                                    <div className="flex items-center justify-center gap-1 text-[10px] text-blue-400">
                                        <Loader2 size={10} className="animate-spin" />
                                        <span>Checking...</span>
                                    </div>
                                )}

                                {updateState.status === 'available' && (
                                    <button
                                        onClick={handleDownloadUpdate}
                                        className="w-full px-2 py-1 text-[10px] bg-blue-600 hover:bg-blue-500 text-white rounded transition-colors flex items-center justify-center gap-1"
                                    >
                                        <Download size={10} />
                                        Download v{updateState.version}
                                    </button>
                                )}

                                {updateState.status === 'downloading' && (
                                    <div className="space-y-1">
                                        <div className="text-[10px] text-blue-400 text-center">
                                            Downloading... {updateState.percent}%
                                        </div>
                                        <div className="h-1 bg-white/10 rounded-full overflow-hidden">
                                            <div
                                                className="h-full bg-blue-500 transition-all duration-300"
                                                style={{ width: `${updateState.percent || 0}%` }}
                                            />
                                        </div>
                                    </div>
                                )}

                                {updateState.status === 'ready' && (
                                    <button
                                        onClick={handleInstallUpdate}
                                        className="w-full px-2 py-1 text-[10px] bg-green-600 hover:bg-green-500 text-white rounded transition-colors flex items-center justify-center gap-1"
                                    >
                                        <Download size={10} />
                                        Install v{updateState.version}
                                    </button>
                                )}

                                {updateState.status === 'not-available' && (
                                    <div className="text-[10px] text-gray-500 text-center">
                                        Up to date
                                    </div>
                                )}

                                {updateState.status === 'error' && (
                                    <div className="text-[10px] text-red-400 text-center truncate" title={updateState.message}>
                                        Update error
                                    </div>
                                )}

                                {(updateState.status === 'idle' || updateState.status === 'not-available' || updateState.status === 'error') && (
                                    <button
                                        onClick={handleCheckForUpdate}
                                        className="w-full px-2 py-1 text-[10px] bg-white/10 hover:bg-white/20 text-gray-300 rounded transition-colors flex items-center justify-center gap-1"
                                    >
                                        <RefreshCw size={10} />
                                        Check Updates
                                    </button>
                                )}

                                {/* Update Help Modal */}
                                {showUpdateHelp && (
                                    <div className="fixed inset-0 z-[100] flex items-center justify-center">
                                        {/* Backdrop */}
                                        <div
                                            className="absolute inset-0 bg-black/50"
                                            onClick={() => setShowUpdateHelp(false)}
                                        />
                                        {/* Modal */}
                                        <div className="relative w-72 p-4 bg-[#1e1e1e] border border-white/10 rounded-lg shadow-2xl text-left">
                                            <div className="flex items-center justify-between mb-3">
                                                <span className="text-sm font-medium text-white">Update Troubleshooting</span>
                                                <button
                                                    onClick={() => setShowUpdateHelp(false)}
                                                    className="text-gray-400 hover:text-white"
                                                >
                                                    <X size={14} />
                                                </button>
                                            </div>

                                            {updateState.status === 'error' && updateState.message && (
                                                <div className="mb-3 p-2 bg-red-500/10 border border-red-500/20 rounded text-xs text-red-300">
                                                    <strong>Error:</strong> {updateState.message}
                                                </div>
                                            )}

                                            <div className="mb-4 space-y-3">
                                                <p className="text-xs text-gray-300">If update fails, check:</p>

                                                <div>
                                                    <p className="text-xs text-white mb-1">1. App Location</p>
                                                    <p className="text-[11px] text-gray-400">
                                                        App must be in /Applications folder. If you run directly from DMG, updates won't work. Drag the app to Applications first.
                                                    </p>
                                                </div>

                                                <div>
                                                    <p className="text-xs text-white mb-1">2. Firewall Settings</p>
                                                    <p className="text-[11px] text-gray-400">
                                                        System Settings → Network → Firewall. Make sure CLI Manager is not blocked.
                                                    </p>
                                                </div>

                                                <div>
                                                    <p className="text-xs text-white mb-1">3. Network</p>
                                                    <p className="text-[11px] text-gray-400">
                                                        Check internet connection. VPN or proxy may interfere with updates.
                                                    </p>
                                                </div>
                                            </div>

                                            <div className="pt-3 border-t border-white/10">
                                                <p className="text-xs text-gray-400 mb-2">Still having issues? Open an issue:</p>
                                                <a
                                                    href="https://github.com/woorichicken/CLI_manager/issues"
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="text-xs text-blue-400 hover:text-blue-300"
                                                >
                                                    github.com/woorichicken/CLI_manager/issues
                                                </a>
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Right Content Area */}
                        <div ref={contentRef} className="flex-1 overflow-y-auto p-6 space-y-6">
                            {/* General Settings */}
                            {activeCategory === 'general' && (
                                <>
                                    <div>
                                        <h3 className="text-sm font-semibold text-white mb-3">Appearance</h3>
                                        <div className="space-y-4">
                                            <div>
                                                <label className="block text-xs text-gray-400 mb-1">Theme</label>
                                                {/* Only the dark theme is drawn: the light one's rules were never checked, so picking it did
                                                    nothing (c684259e). It cannot be picked until it is ready; a stored «light» shows as Dark
                                                    and is left as stored. */}
                                                <select
                                                    value="dark"
                                                    data-testid="settings-theme"
                                                    aria-label="Theme"
                                                    aria-describedby="settings-theme-note"
                                                    onChange={e => setSettings(prev => ({ ...prev, theme: e.target.value as 'dark' | 'light' }))}
                                                    className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                                >
                                                    <option value="dark">Dark</option>
                                                    <option value="light" disabled>Light (not ready yet)</option>
                                                </select>
                                                <p id="settings-theme-note" className="text-xs text-gray-500 mt-1">Only the dark theme is ready.</p>
                                            </div>
                                            <MemoPaperSetting settings={settings} setSettings={setSettings} />
                                        </div>
                                    </div>
                                    
                                    <div className="mt-6 pt-6 border-t border-white/10">
                                        <h3 className="text-sm font-semibold text-white mb-3">Feedback</h3>
                                        <div>
                                            <label className="block text-xs text-gray-400 mb-1">Feedback Email</label>
                                            <p className="text-xs text-gray-500 mb-2">
                                                Email address to receive issue reports from users
                                            </p>
                                            <input
                                                type="email"
                                                placeholder="e.g. support@example.com"
                                                value={settings.feedbackEmail ?? ''}
                                                onChange={e => setSettings(prev => ({ ...prev, feedbackEmail: e.target.value }))}
                                                className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500 placeholder-gray-600"
                                            />
                                        </div>
                                        <FeedbackModeSetting />
                                        <AppLogSetting on={settings.appLog !== false} onChange={appLog => setSettings(prev => ({ ...prev, appLog }))} />
                                    </div>

                                    <div className="mt-6 pt-6 border-t border-white/10">
                                        <h3 className="text-sm font-semibold text-white mb-3">Onboarding</h3>
                                        <div className="flex items-center justify-between">
                                            <div>
                                                <p className="text-sm text-gray-300">Show Intro and Setup</p>
                                                <p className="text-xs text-gray-500 mt-1">
                                                    Play the intro film, then the setup wizard
                                                </p>
                                            </div>
                                            <button
                                                onClick={async () => {
                                                    const newSettings = { ...settings, hasCompletedOnboarding: false }
                                                    setSettings(newSettings)
                                                    await window.api.saveSettings(newSettings)
                                                    onResetOnboarding?.()
                                                    onClose()
                                                }}
                                                className="px-3 py-1.5 text-xs bg-white/10 hover:bg-white/20 text-white rounded transition-colors"
                                            >
                                                Show Again
                                            </button>
                                        </div>
                                    </div>

                                    <ResourceHistorySetting on={settings.resourceHistory !== false} onChange={next => setSettings(prev => ({ ...prev, resourceHistory: next }))} />

                                    <StatusCommandSetting
                                        command={settings.statusCommand}
                                        onChange={next => setSettings(prev => ({ ...prev, statusCommand: next }))}
                                        actionCommand={settings.statusActionCommand}
                                        onActionChange={next => setSettings(prev => ({ ...prev, statusActionCommand: next }))}
                                    />
                                </>
                            )}

                            {/* Sidebar — what the sidebar and header show */}
                            {activeCategory === 'sidebar' && (
                                <>
                                    <div>
                                        <h3 className="text-sm font-semibold text-white mb-1">Sidebar</h3>
                                        <p className="text-xs text-gray-400 mb-4">
                                            What the sidebar and header show
                                        </p>
                                        <div className="space-y-4">
                                            <div>
                                                <label className="block text-xs text-gray-400 mb-1">Sidebar Font Size</label>
                                                <p className="text-xs text-gray-500 mb-2">
                                                    Adjust the font size for workspace and session names in the sidebar
                                                </p>
                                                <input
                                                    type="number"
                                                    min={10}
                                                    max={18}
                                                    value={settings.fontSize}
                                                    onChange={e => setSettings(prev => ({ ...prev, fontSize: parseInt(e.target.value) || 14 }))}
                                                    className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                                />
                                            </div>

                                            {/* Session Count Badge */}
                                            <div className="flex items-center justify-between">
                                                <div>
                                                    <p className="text-sm text-gray-300">Show Session Count</p>
                                                    <p className="text-xs text-gray-500 mt-1">
                                                        Display the number of open sessions next to workspace names
                                                    </p>
                                                </div>
                                                <button
                                                    onClick={() => setSettings(prev => ({
                                                        ...prev,
                                                        showSessionCount: !(prev.showSessionCount ?? false)
                                                    }))}
                                                    className={`relative w-11 h-6 rounded-full transition-colors ${
                                                        (settings.showSessionCount ?? false)
                                                            ? 'bg-blue-600'
                                                            : 'bg-gray-600'
                                                    }`}
                                                >
                                                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                                                        (settings.showSessionCount ?? false)
                                                            ? 'translate-x-6'
                                                            : 'translate-x-1'
                                                    }`} />
                                                </button>
                                            </div>

                                            {/* Show / hide worktrees */}
                                            <div className="flex items-center justify-between">
                                                <div>
                                                    <p className="text-sm text-gray-300">Show Worktrees</p>
                                                    <p className="text-xs text-gray-500 mt-1">
                                                        Off hides worktree workspaces and their menu entries, and skips
                                                        the worktree scan on startup. Running sessions are left alone.
                                                    </p>
                                                </div>
                                                <button
                                                    onClick={() => setSettings(prev => ({
                                                        ...prev,
                                                        showWorktrees: !(prev.showWorktrees ?? true)
                                                    }))}
                                                    className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ml-4 ${
                                                        (settings.showWorktrees ?? true)
                                                            ? 'bg-emerald-600'
                                                            : 'bg-white/20'
                                                    }`}
                                                >
                                                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                                                        (settings.showWorktrees ?? true)
                                                            ? 'translate-x-6'
                                                            : 'translate-x-1'
                                                    }`} />
                                                </button>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Home Workspace Settings */}
                                    <div className="mt-6 pt-6 border-t border-white/10">
                                        <h3 className="text-sm font-semibold text-white mb-1 flex items-center gap-2">
                                            <Home size={14} className="text-emerald-400" />
                                            Home Workspace
                                        </h3>
                                        <p className="text-xs text-gray-400 mb-4">
                                            Configure the home workspace that appears at the top of the sidebar
                                        </p>

                                        <div className="space-y-4">
                                            {/* Toggle */}
                                            <div className="flex items-center justify-between">
                                                <div>
                                                    <p className="text-sm text-gray-300">Show Home Workspace</p>
                                                    <p className="text-xs text-gray-500 mt-1">
                                                        Display home directory as a workspace in the sidebar
                                                    </p>
                                                </div>
                                                <button
                                                    onClick={() => setSettings(prev => ({
                                                        ...prev,
                                                        showHomeWorkspace: !(prev.showHomeWorkspace ?? true)
                                                    }))}
                                                    className={`relative w-11 h-6 rounded-full transition-colors ${
                                                        (settings.showHomeWorkspace ?? true)
                                                            ? 'bg-emerald-600'
                                                            : 'bg-white/20'
                                                    }`}
                                                >
                                                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                                                        (settings.showHomeWorkspace ?? true)
                                                            ? 'translate-x-6'
                                                            : 'translate-x-1'
                                                    }`} />
                                                </button>
                                            </div>

                                            <SidebarBotsSetting settings={settings} setSettings={setSettings} />

                                            {/* Playground toggle */}
                                            <div className="flex items-center justify-between">
                                                <div>
                                                    <p className="text-sm text-gray-300">Show Playground</p>
                                                    <p className="text-xs text-gray-500 mt-1">
                                                        Off hides the Playground section at the bottom of the sidebar.
                                                        Running sessions are left alone.
                                                    </p>
                                                </div>
                                                <button
                                                    data-testid="settings-show-playground"
                                                    onClick={() => setSettings(prev => ({
                                                        ...prev,
                                                        showPlayground: !playgroundShown(prev)
                                                    }))}
                                                    className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ml-4 ${
                                                        playgroundShown(settings)
                                                            ? 'bg-emerald-600'
                                                            : 'bg-white/20'
                                                    }`}
                                                >
                                                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                                                        playgroundShown(settings)
                                                            ? 'translate-x-6'
                                                            : 'translate-x-1'
                                                    }`} />
                                                </button>
                                            </div>

                                            {/* Tab row toggle */}
                                            <div className="flex items-center justify-between">
                                                <div>
                                                    <p className="text-sm text-gray-300">Show Session Tabs</p>
                                                    <p className="text-xs text-gray-500 mt-1">
                                                        A tab row at the top for the sessions you open, apart from the sidebar. Closing a tab keeps the session;
                                                        ⌘W still ends it. ⌘⇧. and ⌘⇧, (⌘&gt; ⌘&lt;) move between tabs.
                                                    </p>
                                                </div>
                                                <button
                                                    data-testid="settings-show-session-tabs"
                                                    aria-pressed={settings.showSessionTabs ?? true}
                                                    onClick={() => setSettings(prev => ({
                                                        ...prev,
                                                        showSessionTabs: !(prev.showSessionTabs ?? true)
                                                    }))}
                                                    className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ml-4 ${
                                                        (settings.showSessionTabs ?? true)
                                                            ? 'bg-emerald-600'
                                                            : 'bg-white/20'
                                                    }`}
                                                >
                                                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                                                        (settings.showSessionTabs ?? true)
                                                            ? 'translate-x-6'
                                                            : 'translate-x-1'
                                                    }`} />
                                                </button>
                                            </div>

                                            {/* Preview tabs toggle (only matters while the tab row is on) */}
                                            <div className={`flex items-center justify-between ${(settings.showSessionTabs ?? true) ? '' : 'opacity-40'}`}>
                                                <div>
                                                    <p className="text-sm text-gray-300">Open Sessions as Preview Tabs</p>
                                                    <p className="text-xs text-gray-500 mt-1">
                                                        A session you open gets an <em>italic</em> tab that the next one replaces, so walking through
                                                        sessions leaves one tab. Typing in it does not keep it — drag it, rename it or right-click › Keep Open;
                                                        right-click › Unpin turns a kept tab back.
                                                        Off: every session you open keeps a tab.
                                                    </p>
                                                </div>
                                                <button
                                                    data-testid="settings-preview-session-tabs"
                                                    aria-pressed={settings.previewSessionTabs ?? true}
                                                    disabled={!(settings.showSessionTabs ?? true)}
                                                    onClick={() => setSettings(prev => ({
                                                        ...prev,
                                                        previewSessionTabs: !(prev.previewSessionTabs ?? true)
                                                    }))}
                                                    className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ml-4 ${
                                                        (settings.previewSessionTabs ?? true)
                                                            ? 'bg-emerald-600'
                                                            : 'bg-white/20'
                                                    }`}
                                                >
                                                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                                                        (settings.previewSessionTabs ?? true)
                                                            ? 'translate-x-6'
                                                            : 'translate-x-1'
                                                    }`} />
                                                </button>
                                            </div>

                                            {/* Undo after ending a session (decision 0036) */}
                                            <div className="flex items-center justify-between">
                                                <div>
                                                    <p className="text-sm text-gray-300">Undo After Ending a Session</p>
                                                    <p className="text-xs text-gray-500 mt-1">
                                                        A session you end leaves the list, and for 15 seconds an Undo at the bottom of the window
                                                        brings it back as it was — what runs in it keeps running until then.
                                                        End All ends at once.
                                                    </p>
                                                </div>
                                                <button
                                                    data-testid="settings-undo-session-end"
                                                    aria-pressed={settings.undoSessionEnd ?? false}
                                                    onClick={() => setSettings(prev => ({
                                                        ...prev,
                                                        undoSessionEnd: !(prev.undoSessionEnd ?? false)
                                                    }))}
                                                    className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ml-4 ${
                                                        (settings.undoSessionEnd ?? false)
                                                            ? 'bg-emerald-600'
                                                            : 'bg-white/20'
                                                    }`}
                                                >
                                                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                                                        (settings.undoSessionEnd ?? false)
                                                            ? 'translate-x-6'
                                                            : 'translate-x-1'
                                                    }`} />
                                                </button>
                                            </div>

                                            {/* All sessions tree toggle */}
                                            <div className="flex items-center justify-between">
                                                <div>
                                                    <p className="text-sm text-gray-300">Show Session Tree</p>
                                                    <p className="text-xs text-gray-500 mt-1">
                                                        Offers a Tree layout in the sidebar's All sessions view: each session under the session that opened it.
                                                        Off shows the list only.
                                                    </p>
                                                </div>
                                                <button
                                                    data-testid="settings-show-session-tree"
                                                    aria-pressed={settings.showSessionTree ?? true}
                                                    onClick={() => setSettings(prev => ({
                                                        ...prev,
                                                        showSessionTree: !(prev.showSessionTree ?? true)
                                                    }))}
                                                    className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ml-4 ${
                                                        (settings.showSessionTree ?? true)
                                                            ? 'bg-emerald-600'
                                                            : 'bg-white/20'
                                                    }`}
                                                >
                                                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                                                        (settings.showSessionTree ?? true)
                                                            ? 'translate-x-6'
                                                            : 'translate-x-1'
                                                    }`} />
                                                </button>
                                            </div>

                                            {/* Header buttons — each one can be hidden (d5efaf86); Source Control's switch (fb-1117 0e6c4a0a) is one of them */}
                                            <HeaderButtonsSetting settings={settings} onChange={setSettings} />

                                            {/* Sidebar status dots read from the screen */}
                                            <div className="flex items-center justify-between">
                                                <div>
                                                    <p className="text-sm text-gray-300">Show Session Status</p>
                                                    <p className="text-xs text-gray-500 mt-1">
                                                        A dot on sidebar session rows: blue while an agent is working, yellow when it is waiting
                                                        for you (hover for the question), red when its last turn failed. Read from each terminal's screen — no hooks, no files.
                                                        While on, it replaces the status badges from Agents &gt; Session Monitoring.
                                                    </p>
                                                </div>
                                                <button
                                                    data-testid="settings-show-session-status"
                                                    aria-pressed={sessionStatusShown(settings)}
                                                    onClick={() => setSettings(prev => ({
                                                        ...prev,
                                                        showSessionStatus: !sessionStatusShown(prev)
                                                    }))}
                                                    className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ml-4 ${
                                                        sessionStatusShown(settings)
                                                            ? 'bg-emerald-600'
                                                            : 'bg-white/20'
                                                    }`}
                                                >
                                                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                                                        sessionStatusShown(settings)
                                                            ? 'translate-x-6'
                                                            : 'translate-x-1'
                                                    }`} />
                                                </button>
                                            </div>
                                            {/* What the dots add: unseen-done green, the summary above the list, folded-branch counts */}
                                            <SessionStatusOptions settings={settings} onChange={setSettings} ready={settingsLoaded} />

                                            {/* Custom Path */}
                                            {(settings.showHomeWorkspace ?? true) && (
                                                <div>
                                                    <label className="block text-xs text-gray-400 mb-1">Custom Home Path (Optional)</label>
                                                    <div className="flex gap-2">
                                                        <input
                                                            type="text"
                                                            value={settings.homeWorkspacePath || ''}
                                                            onChange={e => setSettings(prev => ({
                                                                ...prev,
                                                                homeWorkspacePath: e.target.value || undefined
                                                            }))}
                                                            placeholder="Leave empty for system home directory"
                                                            className="flex-1 bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                                        />
                                                        <button
                                                            onClick={async () => {
                                                                const result = await window.api.selectDirectory?.()
                                                                if (result) {
                                                                    setSettings(prev => ({ ...prev, homeWorkspacePath: result }))
                                                                }
                                                            }}
                                                            className="px-3 py-2 bg-white/10 hover:bg-white/20 text-white text-sm rounded transition-colors flex items-center gap-1"
                                                            title="Browse folder"
                                                        >
                                                            <FolderOpen size={14} />
                                                        </button>
                                                    </div>
                                                    <p className="text-xs text-gray-500 mt-2">
                                                        Set a custom directory to use as your home workspace instead of the system home
                                                    </p>
                                                    {settings.homeWorkspacePath && (
                                                        <button
                                                            onClick={() => setSettings(prev => ({ ...prev, homeWorkspacePath: undefined }))}
                                                            className="mt-2 text-xs text-red-400 hover:text-red-300 transition-colors"
                                                        >
                                                            Reset to system home
                                                        </button>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </>
                            )}

                            {/* Editor Settings */}
                            {activeCategory === 'editor' && (
                                <>
                                    <div>
                                        <h3 className="text-sm font-semibold text-white mb-1">Default Editor</h3>
                                        <p className="text-xs text-gray-400 mb-3">
                                            Choose which editor to open workspace folders with
                                        </p>
                                        <div className="space-y-3">
                                            {!isCustomEditor ? (
                                                <select
                                                    value={settings.defaultEditor}
                                                    onChange={e => {
                                                        if (e.target.value === 'custom') {
                                                            setIsCustomEditor(true)
                                                            setEditorValidation({ status: 'idle' })
                                                            setSettings(prev => ({ ...prev, defaultEditor: 'custom' }))
                                                        } else {
                                                            setSettings(prev => ({ ...prev, defaultEditor: e.target.value as EditorType }))
                                                            setEditorValidation({ status: 'idle' })
                                                        }
                                                    }}
                                                    className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                                >
                                                    <option value="vscode">VS Code</option>
                                                    <option value="cursor">Cursor</option>
                                                    <option value="antigravity">Antigravity</option>
                                                    <option value="custom">Custom command...</option>
                                                </select>
                                            ) : (
                                                <div className="space-y-2">
                                                    <div className="flex gap-2">
                                                        <input
                                                            type="text"
                                                            value={customEditorPath}
                                                            onChange={e => {
                                                                const trimmedValue = e.target.value.trim()
                                                                setCustomEditorPath(trimmedValue)
                                                                setSettings(prev => ({ ...prev, customEditorPath: trimmedValue }))
                                                                setEditorValidation({ status: 'idle' })
                                                            }}
                                                            placeholder="e.g., /usr/local/bin/subl or sublime"
                                                            className="flex-1 bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                                        />
                                                        <button
                                                            onClick={async () => {
                                                                setEditorValidation({ status: 'checking' })
                                                                try {
                                                                    const result = await window.api.validateEditorPath(customEditorPath)
                                                                    if (result.valid) {
                                                                        setEditorValidation({ status: 'valid', message: 'Editor opened successfully!' })
                                                                    } else {
                                                                        setEditorValidation({ status: 'invalid', message: result.error || 'Failed to open' })
                                                                    }
                                                                } catch {
                                                                    setEditorValidation({ status: 'invalid', message: 'Failed to open editor' })
                                                                }
                                                            }}
                                                            disabled={editorValidation.status === 'checking' || !customEditorPath}
                                                            className="px-3 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-600 disabled:cursor-not-allowed text-white text-sm rounded transition-colors"
                                                        >
                                                            {editorValidation.status === 'checking' ? 'Opening...' : 'Test'}
                                                        </button>
                                                        <button
                                                            onClick={() => {
                                                                setIsCustomEditor(false)
                                                                setSettings(prev => ({ ...prev, defaultEditor: 'vscode', customEditorPath: undefined }))
                                                                setCustomEditorPath('')
                                                                setEditorValidation({ status: 'idle' })
                                                            }}
                                                            className="px-3 py-2 bg-gray-600 hover:bg-gray-700 text-white text-sm rounded transition-colors"
                                                        >
                                                            Cancel
                                                        </button>
                                                    </div>
                                                    {editorValidation.status === 'valid' && (
                                                        <p className="text-xs text-green-400 flex items-center gap-1">
                                                            <Check size={12} /> {editorValidation.message}
                                                        </p>
                                                    )}
                                                    {editorValidation.status === 'invalid' && (
                                                        <p className="text-xs text-red-400 flex items-center gap-1">
                                                            <CircleAlert size={12} /> {editorValidation.message}
                                                        </p>
                                                    )}
                                                    <p className="text-xs text-gray-500">
                                                        Enter a command (e.g., open -a "Antigravity") and click Test to verify it opens.
                                                    </p>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </>
                            )}

                            {/* Terminal Settings */}
                            {activeCategory === 'terminal' && (
                                <>
                                    <div>
                                        <h3 className="text-sm font-semibold text-white mb-3">Terminal Configuration</h3>
                                        <div className="space-y-4">
                                            <div>
                                                <label className="block text-xs text-gray-400 mb-1">Default Shell</label>
                                                {!isCustomShell ? (
                                                    <select
                                                        value={settings.defaultShell}
                                                        onChange={e => {
                                                            if (e.target.value === 'custom') {
                                                                setIsCustomShell(true)
                                                                setShellValidation({ status: 'idle' })
                                                            } else {
                                                                setSettings(prev => ({ ...prev, defaultShell: e.target.value }))
                                                                setShellValidation({ status: 'idle' })
                                                            }
                                                        }}
                                                        className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                                    >
                                                        <option value="zsh">zsh</option>
                                                        <option value="bash">bash</option>
                                                        <option value="fish">fish</option>
                                                        <option value="sh">sh</option>
                                                        <option value="/bin/zsh">/bin/zsh</option>
                                                        <option value="/bin/bash">/bin/bash</option>
                                                        <option value="custom">Custom path...</option>
                                                    </select>
                                                ) : (
                                                    <div className="space-y-2">
                                                        <div className="flex gap-2">
                                                            <input
                                                                type="text"
                                                                value={settings.defaultShell}
                                                                onChange={e => {
                                                                    setSettings(prev => ({ ...prev, defaultShell: e.target.value }))
                                                                    setShellValidation({ status: 'idle' })
                                                                }}
                                                                placeholder="/usr/local/bin/fish"
                                                                className="flex-1 bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                                            />
                                                            <button
                                                                onClick={async () => {
                                                                    setShellValidation({ status: 'checking' })
                                                                    try {
                                                                        const result = await window.api.validateShellPath(settings.defaultShell)
                                                                        if (result.valid) {
                                                                            setShellValidation({ status: 'valid', message: `Found: ${result.resolvedPath}` })
                                                                        } else {
                                                                            setShellValidation({ status: 'invalid', message: result.error || 'Invalid path' })
                                                                        }
                                                                    } catch {
                                                                        setShellValidation({ status: 'invalid', message: 'Failed to validate' })
                                                                    }
                                                                }}
                                                                disabled={shellValidation.status === 'checking'}
                                                                className="px-3 py-2 bg-blue-600 hover:bg-blue-500 disabled:bg-gray-600 rounded text-sm text-white transition-colors"
                                                            >
                                                                {shellValidation.status === 'checking' ? 'Checking...' : 'Verify'}
                                                            </button>
                                                        </div>
                                                        <button
                                                            onClick={() => {
                                                                setIsCustomShell(false)
                                                                setSettings(prev => ({ ...prev, defaultShell: 'zsh' }))
                                                                setShellValidation({ status: 'idle' })
                                                            }}
                                                            className="text-xs text-blue-400 hover:text-blue-300"
                                                        >
                                                            ← Back to preset options
                                                        </button>
                                                        {shellValidation.status === 'valid' && (
                                                            <p className="text-xs text-green-400 flex items-center gap-1">
                                                                <Check size={12} /> {shellValidation.message}
                                                            </p>
                                                        )}
                                                        {shellValidation.status === 'invalid' && (
                                                            <p className="text-xs text-red-400 flex items-center gap-1">
                                                                <CircleAlert size={12} /> {shellValidation.message}
                                                            </p>
                                                        )}
                                                    </div>
                                                )}
                                                <p className="text-xs text-gray-500 mt-1">
                                                    Shell used for new terminal sessions. Changes apply to new terminals only.
                                                </p>
                                            </div>

                                            {/* Terminal Font Family */}
                                            <div>
                                                <label className="block text-xs text-gray-400 mb-1">Terminal Font</label>
                                                <p className="text-xs text-gray-500 mb-2">
                                                    Select a Nerd Font for Powerlevel10k or Oh My Zsh themes with icons
                                                </p>
                                                <select
                                                    value={settings.terminalFontFamily || ''}
                                                    onChange={e => {
                                                        const value = e.target.value
                                                        if (value === 'custom') {
                                                            // Show custom input
                                                            setSettings(prev => ({ ...prev, terminalFontFamily: '' }))
                                                        } else {
                                                            setSettings(prev => ({ ...prev, terminalFontFamily: value || undefined }))
                                                        }
                                                    }}
                                                    className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                                >
                                                    <option value="">Default (Menlo, Monaco)</option>
                                                    <option value="MesloLGS NF">MesloLGS NF (Powerlevel10k)</option>
                                                    <option value="MesloLGM Nerd Font">MesloLGM Nerd Font</option>
                                                    <option value="FiraCode Nerd Font">FiraCode Nerd Font</option>
                                                    <option value="JetBrainsMono Nerd Font">JetBrainsMono Nerd Font</option>
                                                    <option value="Hack Nerd Font">Hack Nerd Font</option>
                                                    <option value="SauceCodePro Nerd Font">SauceCodePro Nerd Font</option>
                                                    <option value="UbuntuMono Nerd Font">UbuntuMono Nerd Font</option>
                                                    <option value="D2Coding">D2Coding</option>
                                                    <option value="custom">Custom font...</option>
                                                </select>
                                                {settings.terminalFontFamily === '' && (
                                                    <div className="mt-2">
                                                        <input
                                                            type="text"
                                                            placeholder="Enter font name (e.g., 'Cascadia Code NF')"
                                                            onChange={e => setSettings(prev => ({ ...prev, terminalFontFamily: e.target.value || undefined }))}
                                                            className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                                        />
                                                    </div>
                                                )}
                                                <div className="mt-2 p-3 bg-blue-500/10 border border-blue-500/20 rounded">
                                                    <p className="text-xs text-blue-200">
                                                        <strong>Tip:</strong> Install a Nerd Font first. For Powerlevel10k, download MesloLGS NF from <span className="text-blue-300">github.com/romkatv/powerlevel10k#fonts</span>
                                                    </p>
                                                </div>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Terminal Preview */}
                                    <div className="mt-6 pt-6 border-t border-white/10">
                                        <h3 className="text-sm font-semibold text-white mb-3">Terminal Preview</h3>
                                        <div className="space-y-4">
                                            {/* Enable/Disable Toggle */}
                                            <div className="p-4 bg-black/20 border border-white/10 rounded-lg">
                                                <div className="flex items-center justify-between">
                                                    <div className="flex items-center gap-3">
                                                        <div className="flex-1">
                                                            <p className="text-sm text-white">Show Preview on Hover</p>
                                                            <p className="text-xs text-gray-400 mt-0.5">
                                                                Show last few lines when hovering over sessions
                                                            </p>
                                                        </div>
                                                    </div>
                                                    <button
                                                        onClick={() => setSettings(prev => ({
                                                            ...prev,
                                                            terminalPreview: {
                                                                enabled: !(prev.terminalPreview?.enabled ?? false),
                                                                lineCount: prev.terminalPreview?.lineCount ?? 5
                                                            }
                                                        }))}
                                                        className={`relative w-11 h-6 rounded-full transition-colors ${
                                                            (settings.terminalPreview?.enabled ?? false)
                                                                ? 'bg-blue-600'
                                                                : 'bg-gray-600'
                                                        }`}
                                                    >
                                                        <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                                                            (settings.terminalPreview?.enabled ?? false)
                                                                ? 'translate-x-6'
                                                                : 'translate-x-1'
                                                        }`} />
                                                    </button>
                                                </div>
                                            </div>

                                            {/* Line Count Selector */}
                                            {(settings.terminalPreview?.enabled ?? false) && (
                                                <div>
                                                    <label className="block text-xs text-gray-400 mb-1">Preview Lines</label>
                                                    <select
                                                        value={settings.terminalPreview?.lineCount ?? 5}
                                                        onChange={e => setSettings(prev => ({
                                                            ...prev,
                                                            terminalPreview: {
                                                                enabled: prev.terminalPreview?.enabled ?? false,
                                                                lineCount: parseInt(e.target.value)
                                                            }
                                                        }))}
                                                        className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                                    >
                                                        <option value={3}>3 lines</option>
                                                        <option value={5}>5 lines</option>
                                                        <option value={7}>7 lines</option>
                                                        <option value={10}>10 lines</option>
                                                    </select>
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    {/* Terminal File Links */}
                                    <div className="mt-6 pt-6 border-t border-white/10">
                                        <h3 className="text-sm font-semibold text-white mb-1">File Links in Terminal</h3>
                                        <p className="text-xs text-gray-400 mb-4">
                                            Underline file paths in terminal output so they can be opened in your editor
                                        </p>

                                        <div className="flex items-center justify-between">
                                            <div>
                                                <p className="text-sm text-gray-300">Open File Paths on ⌘-Click</p>
                                                <p className="text-xs text-gray-500 mt-1">
                                                    Off means terminal output is never scanned for file paths, and no
                                                    click can pull the editor in front of this window
                                                </p>
                                            </div>
                                            <button
                                                onClick={() => setSettings(prev => ({
                                                    ...prev,
                                                    terminalFileLinks: !(prev.terminalFileLinks ?? true)
                                                }))}
                                                className={`relative w-11 h-6 rounded-full transition-colors ${
                                                    (settings.terminalFileLinks ?? true)
                                                        ? 'bg-emerald-600'
                                                        : 'bg-white/20'
                                                }`}
                                            >
                                                <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                                                    (settings.terminalFileLinks ?? true)
                                                        ? 'translate-x-6'
                                                        : 'translate-x-1'
                                                }`} />
                                            </button>
                                        </div>
                                    </div>

                                    <TerminalLinkSchemesSetting
                                        schemes={settings.terminalLinkSchemes}
                                        onChange={next => setSettings(prev => ({ ...prev, terminalLinkSchemes: next }))}
                                    />

                                    {/* Terminal daemon (decision 0023, Preview) */}
                                    <div className="mt-6 pt-6 border-t border-white/10" data-setting="keep-sessions-across-restarts">
                                        <div className="flex items-center justify-between">
                                            <div>
                                                <h3 className="text-sm font-semibold text-white mb-1">
                                                    {PREVIEW_SETTINGS.has('keepSessionsAcrossRestarts')
                                                        ? <PreviewMark>Keep Sessions Across Restarts</PreviewMark>
                                                        : 'Keep Sessions Across Restarts'}
                                                </h3>
                                                <p className="text-xs text-gray-400">
                                                    New terminals run in a separate background process, so updating the
                                                    app does not end them — the next start picks them up where they were.
                                                    Applies to terminals opened after you save; Terminate All &amp; Quit
                                                    still ends everything
                                                </p>
                                                <KeptSessionsNote on={settings.keepSessionsAcrossRestarts ?? false} />
                                            </div>
                                            <button
                                                role="switch"
                                                aria-checked={settings.keepSessionsAcrossRestarts ?? false}
                                                aria-label="Keep Sessions Across Restarts"
                                                data-testid="keep-sessions-switch"
                                                onClick={() => setSettings(prev => ({
                                                    ...prev,
                                                    keepSessionsAcrossRestarts: !(prev.keepSessionsAcrossRestarts ?? false)
                                                }))}
                                                className={`relative w-11 h-6 shrink-0 ml-4 rounded-full transition-colors ${
                                                    (settings.keepSessionsAcrossRestarts ?? false)
                                                        ? 'bg-emerald-600'
                                                        : 'bg-white/20'
                                                }`}
                                            >
                                                <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                                                    (settings.keepSessionsAcrossRestarts ?? false)
                                                        ? 'translate-x-6'
                                                        : 'translate-x-1'
                                                }`} />
                                            </button>
                                        </div>
                                    </div>

                                    <div className="mt-6 pt-6 border-t border-white/10" data-setting="update-terminal-host-in-place">
                                        <div className="flex items-center justify-between">
                                            <div>
                                                <h3 className="text-sm font-semibold text-white mb-1">
                                                    {PREVIEW_SETTINGS.has('updateTerminalHostInPlace')
                                                        ? <PreviewMark>Update the Background Process in Place</PreviewMark>
                                                        : 'Update the Background Process in Place'}
                                                </h3>
                                                <p className="text-xs text-gray-400">
                                                    After an app update, the process that keeps your terminals changes to
                                                    the new version while they run. Off: it stays on the version it has
                                                    until every session in it has ended
                                                </p>
                                            </div>
                                            <button
                                                role="switch"
                                                aria-checked={settings.updateTerminalHostInPlace ?? true}
                                                aria-label="Update the Background Process in Place"
                                                data-testid="update-host-switch"
                                                onClick={() => setSettings(prev => ({
                                                    ...prev,
                                                    updateTerminalHostInPlace: !(prev.updateTerminalHostInPlace ?? true)
                                                }))}
                                                className={`relative w-11 h-6 shrink-0 ml-4 rounded-full transition-colors ${
                                                    (settings.updateTerminalHostInPlace ?? true)
                                                        ? 'bg-emerald-600'
                                                        : 'bg-white/20'
                                                }`}
                                            >
                                                <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                                                    (settings.updateTerminalHostInPlace ?? true)
                                                        ? 'translate-x-6'
                                                        : 'translate-x-1'
                                                }`} />
                                            </button>
                                        </div>
                                    </div>

                                    <div className="mt-6 pt-6 border-t border-white/10">
                                        <div className="p-3 bg-blue-500/10 border border-blue-500/20 rounded">
                                            <p className="text-xs text-blue-200">
                                                <strong>Tip:</strong> Use <kbd className="px-1 py-0.5 bg-white/10 rounded text-[10px]">⌘+</kbd> / <kbd className="px-1 py-0.5 bg-white/10 rounded text-[10px]">⌘-</kbd> to adjust terminal font size, <kbd className="px-1 py-0.5 bg-white/10 rounded text-[10px]">⌘0</kbd> to reset
                                            </p>
                                        </div>
                                    </div>

                                    <div className="mt-4">
                                        <div className="p-3 bg-blue-500/10 border border-blue-500/20 rounded">
                                            <p className="text-xs text-blue-200">
                                                <strong>Tip:</strong> If the screen freezes, please press Enter
                                            </p>
                                        </div>
                                    </div>
                                </>
                            )}

                            {/* Chat view (the Terminal / Chat switch in agent sessions' headers) */}
                            {activeCategory === 'chat' && (
                                <ChatViewSettings settings={settings} setSettings={setSettings} />
                            )}

                            {/* Keyboard Settings */}
                            {activeCategory === 'keyboard' && (
                                <KeyboardSettings settings={settings} setSettings={setSettings} />
                            )}

                            {/* Hooks Settings (Session Monitoring) */}
                            {activeCategory === 'agents' && (
                                <ControlApiSettings
                                    config={settings.controlApi}
                                    onChange={(controlApi) => setSettings(prev => ({ ...prev, controlApi }))}
                                />
                            )}
                            {activeCategory === 'agents' && (
                                <AgentSkillSettings apiEnabled={settings.controlApi?.enabled ?? false} />
                            )}
                            {activeCategory === 'agents' && <FinishedSessionsSetting settings={settings} setSettings={setSettings} />}
                            {activeCategory === 'agents' && <LocalClaudeAccountSetting draft={claudeAccount} />}
                            {activeCategory === 'agents' && (
                                <BotsFolderSetting
                                    value={settings.botsFolder}
                                    onChange={(botsFolder) => setSettings(prev => ({ ...prev, botsFolder }))}
                                />
                            )}
                            {activeCategory === 'agents' && (
                                <AgentIntegrationSettings
                                    hooks={settings.agentHooks}
                                    usageAlerts={settings.usageAlerts}
                                    onChange={({ agentHooks, usageAlerts }) =>
                                        setSettings(prev => ({ ...prev, agentHooks, usageAlerts }))
                                    }
                                />
                            )}
                            {/* Session Monitoring (sidebar status badges) — was its own Hooks tab */}
                            {activeCategory === 'agents' && (
                                <div className="mt-6 pt-6 border-t border-white/10">
                                        <div>
                                            <h3 className="text-sm font-semibold text-white mb-1">Session Monitoring</h3>
                                            <p className="text-xs text-gray-400 mb-4">
                                                Show status indicator next to AI tool sessions in the sidebar
                                            </p>

                                            {/* Master Toggle */}
                                            <div className="flex items-center justify-between">
                                                <div>
                                                    <p className="text-sm text-gray-300">Enable Session Monitoring</p>
                                                    <p className="text-xs text-gray-500 mt-1">
                                                        Monitor AI tool session status
                                                    </p>
                                                </div>
                                                <button
                                                    onClick={() => {
                                                        const newEnabled = !(settings.hooks?.enabled ?? false)
                                                        setSettings(prev => ({
                                                            ...prev,
                                                            hooks: {
                                                                enabled: newEnabled,
                                                                claudeCode: prev.hooks?.claudeCode ?? {
                                                                    enabled: true,
                                                                    detectRunning: true,
                                                                    detectReady: true,
                                                                    detectError: false,
                                                                    showInSidebar: true,
                                                                    autoDismissSeconds: 5
                                                                }
                                                            }
                                                        }))
                                                    }}
                                                    className={`relative w-11 h-6 rounded-full transition-colors ${
                                                        (settings.hooks?.enabled ?? false)
                                                            ? 'bg-blue-600'
                                                            : 'bg-white/20'
                                                    }`}
                                                >
                                                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                                                        (settings.hooks?.enabled ?? false)
                                                            ? 'translate-x-6'
                                                            : 'translate-x-1'
                                                    }`} />
                                                </button>
                                            </div>

                                            {/* Claude Code Section - only show when enabled */}
                                            {(settings.hooks?.enabled ?? false) && (
                                                <div className="mt-6 pt-4 border-t border-white/10">
                                                    <h4 className="text-sm font-medium text-white mb-3 flex items-center gap-2">
                                                        <Terminal size={14} className="text-blue-400" />
                                                        Claude Code
                                                    </h4>

                                                    {/* Status toggles */}
                                                    <div className="space-y-3">
                                                        {/* Running */}
                                                        <div className="flex items-center justify-between">
                                                            <div className="flex items-center gap-2">
                                                                <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse"></span>
                                                                <span className="text-sm text-gray-300">Running</span>
                                                            </div>
                                                            <button
                                                                onClick={() => setSettings(prev => ({
                                                                    ...prev,
                                                                    hooks: {
                                                                        ...prev.hooks!,
                                                                        claudeCode: {
                                                                            ...prev.hooks!.claudeCode,
                                                                            detectRunning: !(prev.hooks?.claudeCode?.detectRunning ?? true)
                                                                        }
                                                                    }
                                                                }))}
                                                                className={`relative w-9 h-5 rounded-full transition-colors ${
                                                                    (settings.hooks?.claudeCode?.detectRunning ?? true)
                                                                        ? 'bg-blue-600'
                                                                        : 'bg-white/20'
                                                                }`}
                                                            >
                                                                <div className={`absolute top-0.5 w-4 h-4 bg-white rounded-full transition-transform ${
                                                                    (settings.hooks?.claudeCode?.detectRunning ?? true)
                                                                        ? 'translate-x-4'
                                                                        : 'translate-x-0.5'
                                                                }`} />
                                                            </button>
                                                        </div>

                                                        {/* Ready */}
                                                        <div className="flex items-center justify-between">
                                                            <div className="flex items-center gap-2">
                                                                <span className="w-2 h-2 rounded-full bg-amber-500"></span>
                                                                <span className="text-sm text-gray-300">Ready (Waiting)</span>
                                                            </div>
                                                            <button
                                                                onClick={() => setSettings(prev => ({
                                                                    ...prev,
                                                                    hooks: {
                                                                        ...prev.hooks!,
                                                                        claudeCode: {
                                                                            ...prev.hooks!.claudeCode,
                                                                            detectReady: !(prev.hooks?.claudeCode?.detectReady ?? true)
                                                                        }
                                                                    }
                                                                }))}
                                                                className={`relative w-9 h-5 rounded-full transition-colors ${
                                                                    (settings.hooks?.claudeCode?.detectReady ?? true)
                                                                        ? 'bg-blue-600'
                                                                        : 'bg-white/20'
                                                                }`}
                                                            >
                                                                <div className={`absolute top-0.5 w-4 h-4 bg-white rounded-full transition-transform ${
                                                                    (settings.hooks?.claudeCode?.detectReady ?? true)
                                                                        ? 'translate-x-4'
                                                                        : 'translate-x-0.5'
                                                                }`} />
                                                            </button>
                                                        </div>

                                                        {/* Error */}
                                                        <div className="flex items-center justify-between">
                                                            <div className="flex items-center gap-2">
                                                                <span className="w-2 h-2 rounded-full bg-red-500"></span>
                                                                <span className="text-sm text-gray-300">Error</span>
                                                            </div>
                                                            <button
                                                                onClick={() => setSettings(prev => ({
                                                                    ...prev,
                                                                    hooks: {
                                                                        ...prev.hooks!,
                                                                        claudeCode: {
                                                                            ...prev.hooks!.claudeCode,
                                                                            detectError: !(prev.hooks?.claudeCode?.detectError ?? true)
                                                                        }
                                                                    }
                                                                }))}
                                                                className={`relative w-9 h-5 rounded-full transition-colors ${
                                                                    (settings.hooks?.claudeCode?.detectError ?? true)
                                                                        ? 'bg-blue-600'
                                                                        : 'bg-white/20'
                                                                }`}
                                                            >
                                                                <div className={`absolute top-0.5 w-4 h-4 bg-white rounded-full transition-transform ${
                                                                    (settings.hooks?.claudeCode?.detectError ?? true)
                                                                        ? 'translate-x-4'
                                                                        : 'translate-x-0.5'
                                                                }`} />
                                                            </button>
                                                        </div>
                                                    </div>

                                                    {/* Tip Box */}
                                                    <div className="p-3 bg-blue-500/10 border border-blue-500/20 rounded mt-4">
                                                        <p className="text-xs text-blue-200">
                                                            <strong>Tip:</strong> Currently only Claude Code is supported. More AI tools will be added in future updates.
                                                        </p>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                </div>
                            )}

                            {activeCategory === 'bots' && <BotWebhookSettings />}

                            {activeCategory === 'plugins' && (
                                <PluginSettings
                                    onOpenAsTab={onOpenPluginsTab ? () => {
                                        onOpenPluginsTab()
                                        // an unsaved edit elsewhere in Settings stays: the tab opens behind, Save or Cancel shows it
                                        if (editedSinceOpen()) return OPENED_BEHIND
                                        onClose()
                                    } : undefined}
                                />
                            )}
                            {activeCategory === 'remote-hosts' && <RemoteHostsSettings />}

                            {activeCategory === 'guide' && (
                                <GuideSettings
                                    shortcuts={effectiveShortcuts(settings.keyboard?.shortcuts)}
                                    onOpenKeyboard={() => setActiveCategory('keyboard')}
                                    onShow={(item) => {
                                        if (item.place.kind === 'settings') {
                                            setActiveCategory(item.place.tab)
                                            return
                                        }
                                        if (item.place.kind === 'sidebar') requestSidebarBots()
                                        else requestAppPageTab(item.place.tabId, item.place.tabName)
                                        if (editedSinceOpen()) return OPENED_BEHIND
                                        onClose()
                                    }}
                                />
                            )}

                            {activeCategory === 'phone' && (
                                <PhoneSettings
                                    onEnabledChange={(enabled) => setSettings(prev => ({ ...prev, phone: { ...DEFAULT_PHONE, ...(prev.phone ?? {}), enabled } }))}
                                />
                            )}

                            {/* Port Monitoring Settings */}
                            {activeCategory === 'port-monitoring' && (
                                <>
                                    <div className="mb-6 pb-6 border-b border-white/10">
                                        <h3 className="text-sm font-semibold text-white mb-1">Port Monitoring</h3>
                                        <p className="text-xs text-gray-400 mb-3">
                                            Detect local dev servers by polling every 5 seconds.
                                        </p>
                                        <div className="flex items-center justify-between">
                                            <div className="pr-4">
                                                <p className="text-sm text-gray-300">Enable background polling</p>
                                                <p className="text-xs text-gray-500 mt-1">
                                                    This is the app's most expensive recurring task — it runs one{' '}
                                                    <code className="text-gray-400">lsof</code> for the port list plus one
                                                    per listening process. Turning it off stops all of it; the refresh
                                                    button in the status bar still works on demand.
                                                </p>
                                            </div>
                                            <button
                                                onClick={() => setSettings(prev => ({
                                                    ...prev,
                                                    portMonitorEnabled: !(prev.portMonitorEnabled !== false)
                                                }))}
                                                className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${
                                                    settings.portMonitorEnabled !== false ? 'bg-blue-600' : 'bg-white/20'
                                                }`}
                                            >
                                                <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${
                                                    settings.portMonitorEnabled !== false ? 'translate-x-6' : 'translate-x-1'
                                                }`} />
                                            </button>
                                        </div>
                                    </div>

                                    <div>
                                        <h3 className="text-sm font-semibold text-white mb-1">Port Filter</h3>
                                        <p className="text-xs text-gray-400 mb-3">
                                            Enable filter to show only development server ports
                                        </p>

                                        <div className="space-y-4">
                                            <div className="flex items-center gap-3">
                                                <input
                                                    type="checkbox"
                                                    checked={settings.portFilter?.enabled ?? true}
                                                    onChange={e => setSettings(prev => ({
                                                        ...prev,
                                                        portFilter: {
                                                            enabled: e.target.checked,
                                                            minPort: prev.portFilter?.minPort ?? 3000,
                                                            maxPort: prev.portFilter?.maxPort ?? 9000
                                                        }
                                                    }))}
                                                    className="w-4 h-4 rounded border-white/10 bg-black/30 text-blue-600 focus:ring-blue-500"
                                                />
                                                <label className="text-sm text-gray-300">Enable port filter</label>
                                            </div>

                                            {settings.portFilter?.enabled && (
                                                <div className="grid grid-cols-2 gap-3">
                                                    <div>
                                                        <label className="block text-xs text-gray-400 mb-1">Min Port</label>
                                                        <input
                                                            type="number"
                                                            min={1}
                                                            max={65535}
                                                            value={settings.portFilter?.minPort ?? 3000}
                                                            onChange={e => setSettings(prev => ({
                                                                ...prev,
                                                                portFilter: {
                                                                    enabled: prev.portFilter?.enabled ?? true,
                                                                    minPort: parseInt(e.target.value) || 3000,
                                                                    maxPort: prev.portFilter?.maxPort ?? 9000
                                                                }
                                                            }))}
                                                            className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                                        />
                                                    </div>
                                                    <div>
                                                        <label className="block text-xs text-gray-400 mb-1">Max Port</label>
                                                        <input
                                                            type="number"
                                                            min={1}
                                                            max={65535}
                                                            value={settings.portFilter?.maxPort ?? 9000}
                                                            onChange={e => setSettings(prev => ({
                                                                ...prev,
                                                                portFilter: {
                                                                    enabled: prev.portFilter?.enabled ?? true,
                                                                    minPort: prev.portFilter?.minPort ?? 3000,
                                                                    maxPort: parseInt(e.target.value) || 9000
                                                                }
                                                            }))}
                                                            className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                                        />
                                                    </div>
                                                </div>
                                            )}

                                            <p className="text-xs text-gray-500">
                                                Common dev ports: 3000 (React), 5173 (Vite), 8080 (Server)
                                            </p>
                                        </div>
                                    </div>

                                    {/* Ignored Items Section */}
                                    <div className="mt-8 pt-8 border-t border-white/10">
                                        <h3 className="text-sm font-semibold text-white mb-3">Ignored Items</h3>
                                        <p className="text-xs text-gray-400 mb-4">
                                            Ports and processes that are hidden from monitoring
                                        </p>

                                        {/* Ignored Ports */}
                                        <div className="mb-4">
                                            <label className="block text-xs text-gray-400 mb-2">Ignored Ports</label>
                                            <div className="flex flex-wrap gap-2">
                                                {settings.ignoredPorts && settings.ignoredPorts.length > 0 ? (
                                                    settings.ignoredPorts.map(port => (
                                                        <div
                                                            key={port}
                                                            className="flex items-center gap-1.5 px-2 py-1 bg-yellow-500/10 border border-yellow-500/20 rounded text-xs"
                                                        >
                                                            <span className="text-yellow-300 font-mono">{port}</span>
                                                            <button
                                                                onClick={() => setSettings(prev => ({
                                                                    ...prev,
                                                                    ignoredPorts: prev.ignoredPorts?.filter(p => p !== port)
                                                                }))}
                                                                className="p-0.5 hover:bg-white/10 rounded transition-colors"
                                                                title="Remove from ignored"
                                                            >
                                                                <X size={12} className="text-yellow-400 hover:text-white" />
                                                            </button>
                                                        </div>
                                                    ))
                                                ) : (
                                                    <span className="text-xs text-gray-600 italic">No ignored ports</span>
                                                )}
                                            </div>
                                        </div>

                                        {/* Ignored Processes */}
                                        <div>
                                            <label className="block text-xs text-gray-400 mb-2">Ignored Processes (Folders)</label>
                                            <div className="flex flex-wrap gap-2">
                                                {settings.ignoredProcesses && settings.ignoredProcesses.length > 0 ? (
                                                    settings.ignoredProcesses.map(process => (
                                                        <div
                                                            key={process}
                                                            className="flex items-center gap-1.5 px-2 py-1 bg-blue-500/10 border border-blue-500/20 rounded text-xs"
                                                        >
                                                            <Folder size={12} className="text-blue-400" />
                                                            <span className="text-blue-300">{process}</span>
                                                            <button
                                                                onClick={() => setSettings(prev => ({
                                                                    ...prev,
                                                                    ignoredProcesses: prev.ignoredProcesses?.filter(p => p !== process)
                                                                }))}
                                                                className="p-0.5 hover:bg-white/10 rounded transition-colors"
                                                                title="Remove from ignored"
                                                            >
                                                                <X size={12} className="text-blue-400 hover:text-white" />
                                                            </button>
                                                        </div>
                                                    ))
                                                ) : (
                                                    <span className="text-xs text-gray-600 italic">No ignored processes</span>
                                                )}
                                            </div>
                                        </div>
                                    </div>

                                    <div className="mt-8 pt-8 border-t border-white/10">
                                        <h3 className="text-sm font-semibold text-white mb-3">Action Logs</h3>
                                        <p className="text-xs text-gray-400 mb-3">
                                            History of port and process actions
                                        </p>

                                        <div className="border border-white/10 rounded overflow-hidden">
                                            <table className="w-full text-left text-xs">
                                                <thead className="bg-white/5 text-gray-400">
                                                    <tr>
                                                        <th className="px-3 py-2 font-medium">Time</th>
                                                        <th className="px-3 py-2 font-medium">Action</th>
                                                        <th className="px-3 py-2 font-medium">Port</th>
                                                        <th className="px-3 py-2 font-medium">Target</th>
                                                        <th className="px-3 py-2 font-medium">Details</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-white/5">
                                                    {settings.portActionLogs?.slice().reverse().map((log, i) => (
                                                        <tr key={i} className="hover:bg-white/5">
                                                            <td className="px-3 py-2 text-gray-400 whitespace-nowrap">
                                                                {new Date(log.timestamp).toLocaleString()}
                                                            </td>
                                                            <td className="px-3 py-2">
                                                                <span className={`px-1.5 py-0.5 rounded text-[10px] uppercase font-medium ${
                                                                    log.action === 'kill' ? 'bg-red-500/20 text-red-300' :
                                                                    log.action === 'ignore-port' ? 'bg-yellow-500/20 text-yellow-300' :
                                                                    'bg-blue-500/20 text-blue-300'
                                                                }`}>
                                                                    {log.action.replace('-', ' ')}
                                                                </span>
                                                            </td>
                                                            <td className="px-3 py-2 text-blue-300 font-mono">
                                                                {log.port || '-'}
                                                            </td>
                                                            <td className="px-3 py-2 text-white font-mono">
                                                                {log.target}
                                                            </td>
                                                            <td className="px-3 py-2 text-gray-500">
                                                                {log.details || '-'}
                                                            </td>
                                                        </tr>
                                                    ))}
                                                    {(!settings.portActionLogs || settings.portActionLogs.length === 0) && (
                                                        <tr>
                                                            <td colSpan={5} className="px-3 py-8 text-center text-gray-500">
                                                                No actions recorded yet
                                                            </td>
                                                        </tr>
                                                    )}
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                </>
                            )}

                            {/* Terminal Templates */}
                            {activeCategory === 'templates' && (
                                <>
                                    <div>
                                        <div className="flex items-center justify-between mb-3">
                                            <div>
                                                <h3 className="text-sm font-semibold text-white">Terminal Templates</h3>
                                                <p className="text-xs text-gray-400 mt-1">
                                                    Create custom terminal templates with preset commands
                                                </p>
                                            </div>
                                            <button
                                                onClick={handleAddTemplate}
                                                className="px-3 py-1.5 text-xs bg-blue-600 hover:bg-blue-500 text-white rounded transition-colors flex items-center gap-1"
                                            >
                                                <Plus size={14} />
                                                Add Template
                                            </button>
                                        </div>

                                        <Reorder.Group
                                            axis="y"
                                            values={templates}
                                            onReorder={setTemplates}
                                            className="space-y-2"
                                        >
                                            {templates.map((template, index) => (
                                                <Reorder.Item
                                                    key={template.id}
                                                    value={template}
                                                    className="p-3 bg-black/20 border border-white/10 rounded hover:border-white/20 transition-colors cursor-grab active:cursor-grabbing"
                                                >
                                                    <div className="flex items-start justify-between gap-3">
                                                        <div className="flex items-start gap-2 flex-1">
                                                            <div className="flex items-center gap-1.5 text-gray-400 mt-0.5">
                                                                <GripVertical size={12} className="text-gray-600" />
                                                                {template.logo
                                                                    ? <img src={template.logo} alt="" className="w-4 h-4 object-contain" />
                                                                    : getTemplateIcon(template.icon)}
                                                                <span className="text-[10px] text-gray-500 font-mono bg-white/5 px-1 rounded">
                                                                    ⌘T+{index + 1}
                                                                </span>
                                                            </div>
                                                            <div className="flex-1 min-w-0">
                                                                <div className="text-sm font-medium text-white">{template.name}</div>
                                                                {template.description && (
                                                                    <div className="text-xs text-gray-500 mt-0.5">{template.description}</div>
                                                                )}
                                                                {template.command && (
                                                                    <code className="block text-xs text-blue-300 mt-1 bg-black/30 px-2 py-1 rounded">
                                                                        {template.command}
                                                                    </code>
                                                                )}
                                                            </div>
                                                        </div>
                                                        <div className="flex items-center gap-1">
                                                            <button
                                                                onClick={() => setEditingTemplate(template)}
                                                                className="p-1 hover:bg-white/10 rounded transition-colors"
                                                                title="Edit"
                                                            >
                                                                <SettingsIcon size={12} className="text-gray-400" />
                                                            </button>
                                                            <button
                                                                onClick={() => handleDeleteTemplate(template.id)}
                                                                className="p-1 hover:bg-red-500/20 rounded transition-colors"
                                                                title="Delete"
                                                            >
                                                                <Trash2 size={12} className="text-gray-400 hover:text-red-400" />
                                                            </button>
                                                        </div>
                                                    </div>
                                                </Reorder.Item>
                                            ))}
                                        </Reorder.Group>

                                        {templates.length === 0 && (
                                            <div className="text-center py-12 text-gray-500 text-sm">
                                                No templates yet. Click "Add Template" to create one.
                                            </div>
                                        )}
                                    </div>
                                </>
                            )}

                            {/* Git (Local) Settings */}
                            {activeCategory === 'git' && (
                                <>
                                    <div>
                                        <h3 className="text-sm font-semibold text-white mb-1">Git Worktree Settings</h3>
                                        <p className="text-xs text-gray-400 mb-4">
                                            Configure local Git worktree storage location
                                        </p>

                                        <div className="space-y-4">
                                            <div>
                                                <label className="block text-xs text-gray-400 mb-1">Worktree Storage Path</label>
                                                <div className="flex gap-2">
                                                    <input
                                                        type="text"
                                                        value={settings.worktreePath || ''}
                                                        onChange={e => setSettings(prev => ({ ...prev, worktreePath: e.target.value || undefined }))}
                                                        placeholder="Leave empty for default (next to workspace)"
                                                        className="flex-1 bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                                    />
                                                    <button
                                                        onClick={async () => {
                                                            // Open folder selection dialog
                                                            const result = await window.api.selectDirectory?.()
                                                            if (result) {
                                                                setSettings(prev => ({ ...prev, worktreePath: result }))
                                                            }
                                                        }}
                                                        className="px-3 py-2 bg-white/10 hover:bg-white/20 text-white text-sm rounded transition-colors flex items-center gap-1"
                                                        title="Browse folder"
                                                    >
                                                        <FolderOpen size={14} />
                                                    </button>
                                                </div>
                                                <p className="text-xs text-gray-500 mt-2">
                                                    Default: <code className="bg-black/30 px-1 rounded">{'<workspace>/../<name>-worktrees/<branch>'}</code>
                                                </p>
                                                <p className="text-xs text-gray-500 mt-1">
                                                    Custom: <code className="bg-black/30 px-1 rounded">{'<custom-path>/<workspace-name>/<branch>'}</code>
                                                </p>
                                            </div>

                                            {settings.worktreePath && (
                                                <button
                                                    onClick={() => setSettings(prev => ({ ...prev, worktreePath: undefined }))}
                                                    className="text-xs text-red-400 hover:text-red-300 transition-colors"
                                                >
                                                    Reset to default path
                                                </button>
                                            )}
                                        </div>
                                    </div>

                                    <div className="mt-8 pt-8 border-t border-white/10">
                                        <h3 className="text-sm font-semibold text-white mb-1">Worktree Deletion Options</h3>
                                        <p className="text-xs text-gray-400 mb-4">
                                            Configure what happens when deleting a worktree
                                        </p>

                                        <div className="p-3 bg-yellow-500/10 border border-yellow-500/20 rounded">
                                            <p className="text-xs text-yellow-200">
                                                <strong>Note:</strong> Deleting a worktree removes the local directory and git worktree metadata.
                                                The local branch is also deleted by default. If another branch is checked out there, both are kept. Remote branches on GitHub are not affected.
                                            </p>
                                        </div>
                                    </div>
                                </>
                            )}

                            {/* GitHub Settings */}
                            {activeCategory === 'github' && (
                                <>
                                    <div>
                                        <h3 className="text-sm font-semibold text-white mb-1">GitHub Configuration</h3>
                                        <p className="text-xs text-gray-400 mb-3">
                                            Check your local Git configuration for GitHub authentication
                                        </p>

                                        <button
                                            onClick={checkGitConfig}
                                            disabled={githubCheckStatus === 'checking'}
                                            className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-sm rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                        >
                                            {githubCheckStatus === 'checking' ? 'Checking...' : 'Check Git Config'}
                                        </button>

                                        {settings.github && githubCheckStatus === 'success' && (
                                            <div className="mt-3 p-3 bg-green-500/10 border border-green-500/20 rounded">
                                                <div className="flex items-start gap-2">
                                                    <Check size={16} className="text-green-400 mt-0.5" />
                                                    <div className="flex-1">
                                                        <p className="text-sm text-green-300 font-medium">Git configured</p>
                                                        <p className="text-xs text-gray-400 mt-1">
                                                            Username: <span className="text-white">{settings.github.username}</span>
                                                        </p>
                                                        <p className="text-xs text-gray-400">
                                                            Email: <span className="text-white">{settings.github.email}</span>
                                                        </p>
                                                    </div>
                                                </div>
                                            </div>
                                        )}

                                        {githubCheckStatus === 'error' && (
                                            <div className="mt-3 p-3 bg-red-500/10 border border-red-500/20 rounded">
                                                <div className="flex items-start gap-2">
                                                    <AlertCircle size={16} className="text-red-400 mt-0.5" />
                                                    <div className="flex-1">
                                                        <p className="text-sm text-red-300 font-medium">Git not configured</p>
                                                        <p className="text-xs text-gray-400 mt-1">
                                                            Git is not installed or configured. Set it up with these commands:
                                                        </p>
                                                        <div className="mt-2 space-y-1">
                                                            <code className="block text-xs text-white bg-black/30 px-2 py-1 rounded">
                                                                git config --global user.name "Your Name"
                                                            </code>
                                                            <code className="block text-xs text-white bg-black/30 px-2 py-1 rounded">
                                                                git config --global user.email "your@email.com"
                                                            </code>
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </>
                            )}

                            {/* Loop Detection Settings */}
                            {activeCategory === 'loop' && (
                                <>
                                    <div>
                                        <h3 className="text-sm font-semibold text-white mb-1">Loop Detection</h3>
                                        <p className="text-xs text-gray-400 mb-4">
                                            Configure how the Loop Dashboard counts iterations for running sessions
                                        </p>

                                        <div className="space-y-6">
                                            {/* Count Mode */}
                                            <div>
                                                <label className="block text-xs text-gray-400 mb-1">Count Mode</label>
                                                <select
                                                    value={loopConfig.countMode}
                                                    onChange={e => setLoopConfig(prev => ({ ...prev, countMode: e.target.value as LoopCountMode }))}
                                                    className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                                >
                                                    <option value="settle">On completion (running → ready)</option>
                                                    <option value="start">On start (ready → running)</option>
                                                </select>
                                                <p className="text-xs text-gray-500 mt-1">
                                                    Determines which state transition increments the iteration counter.
                                                </p>
                                            </div>

                                            {/* Debounce Ms */}
                                            <div>
                                                <label className="block text-xs text-gray-400 mb-1">Debounce (ms)</label>
                                                <input
                                                    type="number"
                                                    min={0}
                                                    step={250}
                                                    value={loopConfig.debounceMs}
                                                    onChange={e => setLoopConfig(prev => ({ ...prev, debounceMs: Math.max(0, parseInt(e.target.value) || 0) }))}
                                                    className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                                />
                                                <p className="text-xs text-gray-500 mt-1">
                                                    Window (in milliseconds) to absorb brief mid-iteration pauses such as context compaction or tool waits.
                                                    Transitions that reverse within this window are not counted.
                                                </p>
                                            </div>

                                            {/* Stopped-after idle (seconds) */}
                                            <div>
                                                <label className="block text-xs text-gray-400 mb-1">Mark as stopped after (seconds idle)</label>
                                                <input
                                                    type="number"
                                                    min={10}
                                                    step={10}
                                                    value={Math.round((loopConfig.stoppedIdleMs ?? DEFAULT_LOOP_DETECTION.stoppedIdleMs ?? 120000) / 1000)}
                                                    onChange={e => setLoopConfig(prev => ({ ...prev, stoppedIdleMs: Math.max(10, parseInt(e.target.value) || 10) * 1000 }))}
                                                    className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                                />
                                                <p className="text-xs text-gray-500 mt-1">
                                                    Total silence before a loop is shown as &quot;stopped&quot;. Raise this if a slow or paused loop is wrongly marked stopped.
                                                </p>
                                            </div>

                                            {/* Custom Pattern */}
                                            <div>
                                                <label className="block text-xs text-gray-400 mb-1">Custom Pattern (regex, optional)</label>
                                                <input
                                                    type="text"
                                                    value={loopConfig.customPattern ?? ''}
                                                    onChange={e => setLoopConfig(prev => ({
                                                        ...prev,
                                                        customPattern: e.target.value || undefined
                                                    }))}
                                                    placeholder="Leave empty to use status transitions"
                                                    className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500 font-mono"
                                                />
                                                <p className="text-xs text-gray-500 mt-1">
                                                    If set, each terminal output line matching this regex increments the counter instead of tracking status transitions.
                                                </p>
                                            </div>
                                        </div>

                                        {/* Tip Box */}
                                        <div className="mt-6 p-3 bg-blue-500/10 border border-blue-500/20 rounded">
                                            <p className="text-xs text-blue-200">
                                                <strong>Tip:</strong> These settings tune how loop iterations are counted in the Loop Dashboard.
                                                Increase the debounce value if brief pauses (e.g., tool calls, compaction) cause false iteration increments.
                                            </p>
                                        </div>
                                    </div>
                                </>
                            )}

                            {/* Developer Tools */}
                            {activeCategory === 'developer' && (
                                <>
                                    <div>
                                        <h3 className="text-sm font-semibold text-white mb-1">Developer Tools</h3>
                                        <p className="text-xs text-gray-400 mb-4">
                                            Test feature limit messages and dialogs
                                        </p>

                                        <div className="p-3 bg-yellow-500/10 border border-yellow-500/20 rounded mb-4">
                                            <p className="text-xs text-yellow-200">
                                                <strong>Warning:</strong> This section is for development and testing only. These buttons will show actual upgrade dialogs.
                                            </p>
                                        </div>

                                        {/* Test Buttons Grid */}
                                        <div className="space-y-3">
                                            {/* Test Workspace Limit */}
                                            <div className="p-4 bg-white/5 border border-white/10 rounded-lg">
                                                <h4 className="text-sm font-medium text-white mb-2">Test Workspace Limit</h4>
                                                <p className="text-xs text-gray-400 mb-3">
                                                    Triggers the upgrade dialog shown when workspace limit is reached
                                                </p>
                                                <button
                                                    onClick={async () => {
                                                        const { response } = await window.api.showMessageBox({
                                                            type: 'info',
                                                            title: 'Upgrade to Pro',
                                                            message: 'Free plan allows up to 3 workspaces. Upgrade to Pro for unlimited workspaces.',
                                                            detail: 'Visit https://github.com/woorichicken/CLI_manager for more details',
                                                            buttons: ['Later', 'Upgrade']
                                                        })
                                                        if (response === 1) {
                                                            window.api.openExternal('https://github.com/woorichicken/CLI_manager')
                                                        }
                                                    }}
                                                    className="px-4 py-2 bg-purple-600 hover:bg-purple-500 text-white text-sm rounded transition-colors"
                                                >
                                                    Show Dialog
                                                </button>
                                            </div>

                                            {/* Test Session Limit */}
                                            <div className="p-4 bg-white/5 border border-white/10 rounded-lg">
                                                <h4 className="text-sm font-medium text-white mb-2">Test Session Limit</h4>
                                                <p className="text-xs text-gray-400 mb-3">
                                                    Triggers the upgrade dialog shown when session limit is reached
                                                </p>
                                                <button
                                                    onClick={async () => {
                                                        const { response } = await window.api.showMessageBox({
                                                            type: 'info',
                                                            title: 'Upgrade to Pro',
                                                            message: 'Free plan allows up to 5 sessions per workspace. Upgrade to Pro for unlimited sessions.',
                                                            detail: 'Visit https://github.com/woorichicken/CLI_manager for more details',
                                                            buttons: ['Later', 'Upgrade']
                                                        })
                                                        if (response === 1) {
                                                            window.api.openExternal('https://github.com/woorichicken/CLI_manager')
                                                        }
                                                    }}
                                                    className="px-4 py-2 bg-purple-600 hover:bg-purple-500 text-white text-sm rounded transition-colors"
                                                >
                                                    Show Dialog
                                                </button>
                                            </div>

                                            {/* Test Template Limit */}
                                            <div className="p-4 bg-white/5 border border-white/10 rounded-lg">
                                                <h4 className="text-sm font-medium text-white mb-2">Test Template Limit</h4>
                                                <p className="text-xs text-gray-400 mb-3">
                                                    Triggers the upgrade dialog shown when template limit is reached
                                                </p>
                                                <button
                                                    onClick={async () => {
                                                        const { response } = await window.api.showMessageBox({
                                                            type: 'info',
                                                            title: 'Upgrade to Pro',
                                                            message: 'Free plan allows up to 3 templates. Upgrade to Pro for unlimited templates.',
                                                            detail: 'Visit https://github.com/woorichicken/CLI_manager for more details',
                                                            buttons: ['Later', 'Upgrade']
                                                        })
                                                        if (response === 1) {
                                                            window.api.openExternal('https://github.com/woorichicken/CLI_manager')
                                                        }
                                                    }}
                                                    className="px-4 py-2 bg-purple-600 hover:bg-purple-500 text-white text-sm rounded transition-colors"
                                                >
                                                    Show Dialog
                                                </button>
                                            </div>

                                            {/* Test Worktree Feature */}
                                            <div className="p-4 bg-white/5 border border-white/10 rounded-lg">
                                                <h4 className="text-sm font-medium text-white mb-2">Test Worktree Feature</h4>
                                                <p className="text-xs text-gray-400 mb-3">
                                                    Triggers the upgrade dialog shown when trying to use Git Worktree (Pro feature)
                                                </p>
                                                <button
                                                    onClick={async () => {
                                                        const { response } = await window.api.showMessageBox({
                                                            type: 'info',
                                                            title: 'Upgrade to Pro',
                                                            message: 'Git Worktree is a Pro feature. Upgrade to unlock.',
                                                            detail: 'Visit https://github.com/woorichicken/CLI_manager for more details',
                                                            buttons: ['Later', 'Upgrade']
                                                        })
                                                        if (response === 1) {
                                                            window.api.openExternal('https://github.com/woorichicken/CLI_manager')
                                                        }
                                                    }}
                                                    className="px-4 py-2 bg-purple-600 hover:bg-purple-500 text-white text-sm rounded transition-colors"
                                                >
                                                    Show Dialog
                                                </button>
                                            </div>
                                        </div>

                                        {/* Info Box */}
                                        <div className="mt-6 p-3 bg-blue-500/10 border border-blue-500/20 rounded">
                                            <p className="text-xs text-blue-200">
                                                <strong>Tip:</strong> Click "Upgrade" button in any dialog to test the external link opening to pricing page.
                                            </p>
                                        </div>
                                    </div>
                                </>
                            )}


                        </div>
                    </div>

                    {/* Footer */}
                    <div className="flex items-center justify-end gap-2 p-4 border-t border-white/10">
                        <button
                            onClick={onClose}
                            className="px-4 py-2 text-sm text-gray-400 hover:text-white transition-colors"
                        >
                            Cancel
                        </button>
                        <button
                            onClick={handleSave}
                            className="px-4 py-2 text-sm bg-blue-600 hover:bg-blue-500 text-white rounded transition-colors"
                        >
                            Save
                        </button>
                    </div>
                </div>
            </div>

            {/* Template Edit Modal */}
            {editingTemplate && (
                <div className="fixed inset-0 z-[400] flex items-center justify-center bg-black/60 backdrop-blur-sm">
                    <div className="bg-[#1e1e20] border border-white/10 rounded-lg w-[500px] shadow-2xl" onClick={e => e.stopPropagation()} data-testid="template-edit-dialog">
                        {/* Header */}
                        <div className="flex items-center justify-between p-4 border-b border-white/10">
                            <h3 className="text-lg font-semibold text-white">
                                {templates.find(t => t.id === editingTemplate.id) ? 'Edit Template' : 'New Template'}
                            </h3>
                            <button
                                onClick={() => setEditingTemplate(null)}
                                className="p-1 hover:bg-white/10 rounded transition-colors"
                            >
                                <X size={18} className="text-gray-400" />
                            </button>
                        </div>

                        {/* Content */}
                        <div className="p-4 space-y-4">
                            <div>
                                <label className="block text-xs text-gray-400 mb-1">Template Name</label>
                                <input
                                    type="text"
                                    value={editingTemplate.name}
                                    onChange={e => setEditingTemplate({ ...editingTemplate, name: e.target.value })}
                                    placeholder="e.g., Claude Code, npm dev"
                                    className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                />
                            </div>

                            <div>
                                <label className="block text-xs text-gray-400 mb-1">Description (optional)</label>
                                <input
                                    type="text"
                                    value={editingTemplate.description}
                                    onChange={e => setEditingTemplate({ ...editingTemplate, description: e.target.value })}
                                    placeholder="Brief description"
                                    className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                                />
                            </div>

                            <div>
                                <label className="block text-xs text-gray-400 mb-1">Command</label>
                                <input
                                    type="text"
                                    value={editingTemplate.command}
                                    onChange={e => setEditingTemplate({ ...editingTemplate, command: e.target.value })}
                                    placeholder="e.g., cld, npm run dev, pnpm dev"
                                    className="w-full bg-black/30 border border-white/10 rounded px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500 font-mono"
                                />
                                <p className="text-xs text-gray-500 mt-1">
                                    Command will be executed when terminal is created
                                </p>
                            </div>

                            <div>
                                <label className="block text-xs text-gray-400 mb-1">Icon</label>
                                <div className="grid grid-cols-5 gap-2">
                                    {['terminal', 'code', 'play', 'package', 'git'].map(iconName => (
                                        <button
                                            key={iconName}
                                            onClick={() => setEditingTemplate({ ...editingTemplate, icon: iconName })}
                                            className={`p-3 rounded border transition-colors flex items-center justify-center ${editingTemplate.icon === iconName
                                                    ? 'border-blue-500 bg-blue-500/20 text-blue-300'
                                                    : 'border-white/10 bg-black/30 text-gray-400 hover:border-white/20'
                                                }`}
                                        >
                                            {getTemplateIcon(iconName)}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs text-gray-400 mb-1">Open in</label>
                                <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Open in" data-testid="template-open-in">
                                    {(['default', 'chat', 'terminal'] as const).map(view => {
                                        const checked = (editingTemplate.openIn ?? 'default') === view
                                        return (
                                            <button
                                                key={view}
                                                type="button"
                                                role="radio"
                                                aria-checked={checked}
                                                data-testid={`template-open-in-${view}`}
                                                onClick={() => {
                                                    const { openIn: _dropped, ...rest } = editingTemplate
                                                    setEditingTemplate(view === 'default' ? rest : { ...rest, openIn: view })
                                                }}
                                                className={`px-3 py-2 rounded border text-sm transition-colors ${checked
                                                        ? 'border-blue-500 bg-blue-500/20 text-blue-300'
                                                        : 'border-white/10 bg-black/30 text-gray-400 hover:border-white/20'
                                                    }`}
                                            >
                                                {view === 'default' ? 'Default' : view === 'chat' ? 'Chat' : 'Terminal'}
                                            </button>
                                        )
                                    })}
                                </div>
                                <p className="text-xs text-gray-500 mt-1">
                                    How a new session from this template first shows. Default follows Settings › Chat «Open new sessions in». Sessions that already exist keep their view. Applies to templates that start Claude Code or Codex.
                                </p>
                            </div>

                            <TemplateLogoField
                                logo={editingTemplate.logo}
                                onChange={logo => {
                                    // Removing deletes the key, so a template without a logo stores as before.
                                    const { logo: _dropped, ...rest } = editingTemplate
                                    setEditingTemplate(logo ? { ...rest, logo } : rest)
                                }}
                            />
                        </div>

                        {/* Footer */}
                        <div className="flex items-center justify-end gap-2 p-4 border-t border-white/10">
                            <button
                                onClick={() => setEditingTemplate(null)}
                                className="px-4 py-2 text-sm text-gray-400 hover:text-white transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleSaveTemplate}
                                disabled={!editingTemplate.name.trim()}
                                className="px-4 py-2 text-sm bg-blue-600 hover:bg-blue-500 text-white rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                Save Template
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
