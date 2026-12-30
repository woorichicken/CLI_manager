import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react'
import { Infinity as InfinityIcon, CalendarClock, PanelLeft, BarChart3, RotateCcw, X } from 'lucide-react'
import { TerminalView } from '../TerminalView'
import { LoopList } from './LoopList'
import { LoopStatsModal } from './LoopStatsModal'
import { AutocronPanel } from './AutocronPanel'
import { useLoops } from '../../hooks/useLoops'
import { useOwnerCopies } from '../../hooks/useSharedCrons'
import { NewLoopForm, OwnerLoopDetail } from './OwnerLoops'
import { UserSettings, SessionStatus } from '../../../../shared/types'
import { LoopPageActiveContext, takeRequestedJob } from './loopPageActive'
import { computeLoopLayout, type LoopLayout } from './loopLayout'
import { NarrowListDrawer } from './NarrowListDrawer'

// -------------------------------------------------------
// Constants
// -------------------------------------------------------

type DashboardTab = 'loops' | 'autocron'

/**
 * Which tab and loop were on screen, kept for the app's run (memory only) — the Loop tab is not saved (fb-1204
 * 6a5d4ff2), and closing it and opening it again comes back where the person was, as the window used to.
 */
const remembered: { tab: DashboardTab; projectId: string | null; revealSeq: number | null } = { tab: 'loops', projectId: null, revealSeq: null }

// -------------------------------------------------------
// Helper: load settings once for terminal font/shell prefs
// -------------------------------------------------------

interface TerminalPrefs {
    fontFamily?: string
    shell?: string
}

function useTerminalPrefs(): TerminalPrefs {
    const [prefs, setPrefs] = useState<TerminalPrefs>({})

    useEffect(() => {
        window.api.getSettings().then((s: UserSettings) => {
            setPrefs({ fontFamily: s.terminalFontFamily, shell: s.defaultShell })
        }).catch(() => {/* stay at defaults */})
    }, [])

    return prefs
}

// -------------------------------------------------------
// Empty state shown when there are no loop projects
// -------------------------------------------------------

function EmptyDashboard() {
    return (
        <div className="flex-1 flex flex-col items-center justify-center gap-4 text-center px-6">
            <InfinityIcon size={40} className="text-purple-400/40" />
            <div>
                <p className="text-gray-400 text-sm font-medium">No loop projects</p>
                <p className="text-gray-600 text-xs mt-1">
                    Track Claude Code /loop iterations per workspace.
                </p>
            </div>
            <div className="p-3 bg-blue-500/10 border border-blue-500/20 rounded max-w-sm w-full">
                <p className="text-xs text-blue-200 text-left">
                    <strong>Tip:</strong> Switch the sidebar to <strong>Folders</strong> view, right-click a
                    workspace, and choose &ldquo;Promote to Loop&rdquo; to add it here.
                </p>
            </div>
        </div>
    )
}

// -------------------------------------------------------
// Main component
// -------------------------------------------------------

export interface LoopDashboardProps {
    /** the Loop tab is in front: behind, its terminals are hidden (no PTY resize) and nothing asks main anything */
    active: boolean
    /** the session terminals' size (⌘+ / ⌘-), shared with the loop terminals */
    terminalFontSize: number
    /** a loop terminal to show (an attach run's «Open session»); `seq` changes for each request */
    reveal?: { terminalId: string; seq: number } | null
}

/**
 * The Loop Dashboard: the promoted /loop terminals and the Autocron jobs. A tab of the main window since fb-1204
 * 6a5d4ff2 (LoopPage) — it was a window of its own (`?mode=loop`).
 */
export function LoopDashboard({ active, terminalFontSize, reveal }: LoopDashboardProps) {
    const { projects, sessions, sessionForProject, openTerminal, restart, remove } = useLoops(active)
    const prefs = useTerminalPrefs()

    // Loops (the /loop terminals) or Autocron (scheduled jobs). Loop terminals stay mounted while hidden.
    const [tab, setTabState] = useState<DashboardTab>(remembered.tab)
    const setTab = useCallback((next: DashboardTab) => {
        remembered.tab = next
        setTabState(next)
    }, [])

    const [requestedJob, setRequestedJob] = useState<{ key: string } | null>(null)
    useLayoutEffect(() => {
        if (!active) return
        const key = takeRequestedJob()
        if (key) {
            setTab('autocron')
            setRequestedJob({ key })
        }
    }, [active, setTab])

    // kept once it was shown, as behind another page tab: a job half written there stays while the person looks at a loop
    const autocronOpened = useRef(false)
    if (tab === 'autocron') autocronOpened.current = true

    // Which project is currently selected in the list
    const [selectedProjectId, setSelectedState] = useState<string | null>(remembered.projectId)
    const setSelectedProjectId = useCallback((id: string | null) => {
        remembered.projectId = id
        setSelectedState(id)
    }, [])

    // Track which project IDs have had terminals opened (so we mount TerminalView once and keep it)
    const [openedProjectIds, setOpenedProjectIds] = useState<string[]>([])
    const shownWithoutKeyboard = useRef<string | null>(null)

    // Which project's stats modal is open (null = closed)
    const [statsProjectId, setStatsProjectId] = useState<string | null>(null)

    // the other Macs' loops: looked at in the pane, where this Mac's have their terminals
    const { macs, copies: otherLoops } = useOwnerCopies('loop', active)
    const [pickedThere, setPickedThere] = useState<string | null>(null)
    const [making, setMaking] = useState(false)
    // nothing of this Mac's to show: the first of another's, until there is
    const there = otherLoops.find((entry) => entry.key === pickedThere) ?? (projects.length === 0 && !making ? otherLoops[0] : null) ?? null
    const makers = macs.filter((mac) => mac.direct)
    const paneTaken = making || there !== null
    const pickThere = useCallback((key: string) => {
        setMaking(false)
        setPickedThere(key)
    }, [])

    // Map from projectId → terminalId (the id passed to TerminalView)
    // When a loop session is created by the main process, it carries a terminalId.
    const terminalIdForProject = useCallback(
        (projectId: string): string | null => {
            const session = sessionForProject(projectId)
            return session?.terminalId ?? null
        },
        [sessionForProject]
    )

    // Auto-select first project when projects load
    useEffect(() => {
        if (projects.length > 0 && selectedProjectId === null) {
            setSelectedProjectId(projects[0].id)
        }
        // If selected project was removed, fall back to first available — once the list is loaded: the first render
        // has none yet, and reading that as «removed» wiped the remembered project (PR #288 review)
        if (
            projects.length > 0 &&
            selectedProjectId !== null &&
            !projects.find((p) => p.id === selectedProjectId)
        ) {
            if (active && tab === 'loops' && openedProjectIds.includes(selectedProjectId) && document.activeElement === document.body) shownWithoutKeyboard.current = projects[0].id
            setSelectedProjectId(projects[0].id)
        }
    }, [projects, selectedProjectId, setSelectedProjectId, openedProjectIds, active, tab])

    useEffect(() => {
        shownWithoutKeyboard.current = null
    }, [active, tab])

    // When a project is selected, ensure we request a terminal for it (once)
    const handleSelectProject = useCallback(
        async (projectId: string) => {
            setPickedThere(null)
            setMaking(false)
            shownWithoutKeyboard.current = null
            setSelectedProjectId(projectId)

            // Open terminal if not yet opened for this project
            if (!openedProjectIds.includes(projectId)) {
                setOpenedProjectIds((prev) => [...prev, projectId])
                await openTerminal(projectId)
            }
        },
        [openedProjectIds, openTerminal, setSelectedProjectId]
    )

    // On mount: open the terminal of the remembered project (or the first one) — once the Loops tab shows: a
    // terminal first drawn inside the hidden (display: none) Loops body would start its PTY with no box to fit
    const didInitRef = useRef(false)
    useEffect(() => {
        if (didInitRef.current) return
        if (projects.length === 0 || tab !== 'loops') return
        didInitRef.current = true

        const firstId = projects.find((p) => p.id === remembered.projectId)?.id ?? projects[0].id
        setSelectedProjectId(firstId)
        setOpenedProjectIds([firstId])
        openTerminal(firstId)
    }, [projects, tab, openTerminal, setSelectedProjectId])

    // An attach run's «Open session» named a loop terminal: its project, on the Loops tab. Applied once per request
    // for the app's run (module memory, not a ref): the tab closed and opened again must not take the person back
    // to that old loop (PR #288 review)
    useEffect(() => {
        if (!reveal || remembered.revealSeq === reveal.seq) return
        const session = sessions.find((s) => s.terminalId === reveal.terminalId)
        if (!session) return
        remembered.revealSeq = reveal.seq
        setTab('loops')
        void handleSelectProject(session.loopProjectId)
    }, [reveal, sessions, setTab, handleSelectProject])

    // Handle restart action
    const handleRestart = useCallback(
        (sessionId: string) => {
            restart(sessionId)
        },
        [restart]
    )

    // Handle remove action
    const handleRemove = useCallback(
        (projectId: string) => {
            remove(projectId)
            // Clean up opened tracking
            setOpenedProjectIds((prev) => prev.filter((id) => id !== projectId))
        },
        [remove]
    )

    // Open the stats modal for a project
    const handleShowStats = useCallback((projectId: string) => {
        setStatsProjectId(projectId)
    }, [])

    // Session status change handler (no-op for now; future: show in list)
    const handleSessionStatusChange = useCallback(
        (_sessionId: string, _status: SessionStatus, _isClaudeCode: boolean) => {
            // Future: could update local UI state based on terminal output detection
        },
        []
    )

    const rootRef = useRef<HTMLDivElement>(null)
    const listToggleRef = useRef<HTMLButtonElement>(null)
    // Measure this tab's own width (not the window's: an open sidebar takes ~256px).
    // Store only discrete layout tiers so resizing within a tier does not re-render.
    const [layout, setLayout] = useState<LoopLayout>(() => computeLoopLayout(0))
    const [listDrawerOpen, setListDrawerOpen] = useState(false)

    const closeListDrawer = useCallback((restoreFocus: boolean) => {
        setListDrawerOpen(false)
        if (restoreFocus) {
            window.requestAnimationFrame(() => listToggleRef.current?.focus())
        }
    }, [])

    useLayoutEffect(() => {
        const el = rootRef.current
        if (!el) return
        const measure = () => {
            const next = computeLoopLayout(el.clientWidth)
            setLayout((prev) => (prev.mode === next.mode && prev.listWidth === next.listWidth ? prev : next))
        }
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(el)
        return () => observer.disconnect()
    }, [])

    useEffect(() => {
        if (layout.mode !== 'collapsed' || !active || tab !== 'loops') setListDrawerOpen(false)
    }, [layout.mode, active, tab])

    const hasProjects = projects.length > 0
    const others = (closeDrawer: boolean) => ({
        loops: otherLoops,
        selectedKey: making ? null : there?.key ?? null,
        onSelect: (key: string) => {
            pickThere(key)
            if (closeDrawer) closeListDrawer(true)
        },
        ...(makers.length > 0 ? { onNew: () => {
            setMaking(true)
            if (closeDrawer) closeListDrawer(false)
        } } : {})
    })
    const localProject = paneTaken ? null : projects.find((p) => p.id === selectedProjectId)
    const selectedSession = localProject ? sessionForProject(localProject.id) : undefined
    const collapsed = layout.mode === 'collapsed'

    return (
        <LoopPageActiveContext.Provider value={active}>
        <div ref={rootRef} className="h-full w-full flex flex-col text-white overflow-hidden" data-loop-layout={layout.mode}>
            <div className="h-9 flex items-center px-3 shrink-0 border-b border-white/5">
                <div className="flex items-center gap-1 min-w-0">
                    <button
                        type="button"
                        onClick={() => setTab('loops')}
                        className={`flex items-center gap-1.5 px-2 py-0.5 rounded text-xs whitespace-nowrap ${tab === 'loops' ? 'bg-white/10 text-gray-200' : 'text-gray-500 hover:text-gray-300'}`}
                        data-testid="loop-tab-loops"
                    >
                        <InfinityIcon size={13} className="text-purple-400" />
                        <span className="font-semibold">Loops</span>
                        {projects.length + otherLoops.length > 0 && <span className="text-gray-600 font-mono">({projects.length + otherLoops.length})</span>}
                    </button>
                    <button
                        type="button"
                        onClick={() => setTab('autocron')}
                        className={`flex items-center gap-1.5 px-2 py-0.5 rounded text-xs whitespace-nowrap ${tab === 'autocron' ? 'bg-white/10 text-gray-200' : 'text-gray-500 hover:text-gray-300'}`}
                        data-testid="loop-tab-autocron"
                    >
                        <CalendarClock size={13} className="text-purple-400" />
                        <span className="font-semibold">Autocron</span>
                    </button>
                </div>
            </div>

            {autocronOpened.current && (
                <LoopPageActiveContext.Provider value={active && tab === 'autocron'}>
                    <div className="flex flex-1 min-h-0 min-w-0" style={{ display: tab === 'autocron' ? 'flex' : 'none' }}>
                        <AutocronPanel
                            requestedJob={requestedJob}
                            layout={layout}
                            loopProjects={projects}
                            onShowLoop={(loopProjectId) => {
                                void handleSelectProject(loopProjectId)
                                setTab('loops')
                            }}
                        />
                    </div>
                </LoopPageActiveContext.Provider>
            )}

            {/* Body */}
            <div className="flex flex-1 min-h-0 relative" style={{ display: tab === 'loops' ? 'flex' : 'none' }}>
                {/* Left sidebar: docked when wide/compact; collapsed into an overlay drawer when narrow so the terminal keeps readable width without extra PTY resizes */}
                {!collapsed && (
                    <div
                        className="flex flex-col border-r border-white/10 bg-black/30 shrink-0 overflow-hidden"
                        style={{ width: layout.listWidth }}
                    >
                        <LoopList
                            projects={projects}
                            sessions={sessions}
                            selectedProjectId={paneTaken ? null : selectedProjectId}
                            others={others(false)}
                            onSelectProject={handleSelectProject}
                        />
                    </div>
                )}

                <NarrowListDrawer
                    open={collapsed && listDrawerOpen}
                    label="Loop projects"
                    kind="loop"
                    onClose={closeListDrawer}
                >
                    <LoopList
                        projects={projects}
                        sessions={sessions}
                        selectedProjectId={paneTaken ? null : selectedProjectId}
                        others={others(true)}
                        onSelectProject={(id) => {
                            void handleSelectProject(id)
                            closeListDrawer(true)
                        }}
                    />
                </NarrowListDrawer>

                {/* Right pane: narrow toggle bar + terminal(s) — inert while the overlay drawer is open so Tab/keys never reach the covered terminal */}
                <div className="flex-1 min-w-0 flex flex-col" inert={collapsed && listDrawerOpen}>
                    {(collapsed || localProject) && (
                        <div className="flex items-center gap-2 h-8 px-3 shrink-0 border-b border-white/5 text-xs text-gray-400">
                            {collapsed ? (
                                <button
                                    ref={listToggleRef}
                                    type="button"
                                    onClick={() => setListDrawerOpen((open) => !open)}
                                    aria-expanded={listDrawerOpen}
                                    className="flex items-center gap-1.5 text-xs text-gray-300 hover:text-white min-w-0 mr-auto"
                                    data-loop-list-toggle
                                >
                                    <PanelLeft size={13} className="shrink-0 text-purple-400" />
                                    <span className="truncate">{localProject?.name ?? 'Loop Projects'}</span>
                                    {projects.length + otherLoops.length > 0 && <span className="text-gray-500 font-mono shrink-0">({projects.length + otherLoops.length})</span>}
                                </button>
                            ) : localProject && (
                                <span className="truncate mr-auto" title={localProject.path}>{localProject.name}</span>
                            )}
                            {localProject && <>
                                <button type="button" title="View loop statistics" className="p-1 hover:text-white" onClick={() => handleShowStats(localProject.id)}><BarChart3 size={14} /></button>
                                {selectedSession?.status === 'stopped' && (
                                    <button type="button" title="Restart loop" className="p-1 hover:text-white" onClick={() => handleRestart(selectedSession.id)}><RotateCcw size={14} /></button>
                                )}
                                <button type="button" title="Remove from Loop Dashboard" className="p-1 hover:text-red-400" onClick={() => handleRemove(localProject.id)}><X size={14} /></button>
                            </>}
                        </div>
                    )}
                    <div className="flex-1 min-w-0 relative bg-black/10">
                    {making ? (
                        <NewLoopForm macs={makers} onDone={() => setMaking(false)} />
                    ) : there ? (
                        <OwnerLoopDetail key={there.key} loop={there} />
                    ) : null}
                    {!hasProjects ? (
                        !paneTaken && <EmptyDashboard />
                    ) : (
                        <>
                            {/* Mount all opened terminals; show only the selected one */}
                            {openedProjectIds.map((projectId) => {
                                const terminalId = terminalIdForProject(projectId)
                                const project = projects.find((p) => p.id === projectId)
                                const isVisible = projectId === selectedProjectId && !paneTaken

                                if (!terminalId || !project) {
                                    // Terminal not yet created by main process — show loading placeholder
                                    return isVisible ? (
                                        <div
                                            key={projectId}
                                            className="absolute inset-0 flex items-center justify-center"
                                        >
                                            <div className="text-center">
                                                <div className="text-gray-600 text-sm">
                                                    Starting terminal…
                                                </div>
                                            </div>
                                        </div>
                                    ) : null
                                }

                                return (
                                    <div
                                        key={projectId}
                                        className="absolute inset-0"
                                        style={{ display: isVisible ? 'flex' : 'none' }}
                                    >
                                        <div className="flex-1 min-h-0 overflow-hidden">
                                            <TerminalView
                                                id={terminalId}
                                                cwd={project.path}
                                                // behind the sessions (or on Autocron) it is hidden: no PTY resize (rendering invariant 2)
                                                visible={active && tab === 'loops' && isVisible}
                                                shouldFocusOnShow={() => {
                                                    const quiet = shownWithoutKeyboard.current === projectId
                                                    shownWithoutKeyboard.current = null
                                                    return !quiet
                                                }}
                                                onSessionStatusChange={handleSessionStatusChange}
                                                fontSize={terminalFontSize}
                                                fontFamily={prefs.fontFamily}
                                                shell={prefs.shell}
                                            />
                                        </div>
                                    </div>
                                )
                            })}

                            {/* If selected project has no open terminal yet, show placeholder */}
                            {selectedProjectId !== null && !paneTaken &&
                                !openedProjectIds.includes(selectedProjectId) && (
                                    <div className="absolute inset-0 flex items-center justify-center">
                                        <div className="text-gray-600 text-sm">
                                            Select a project to open a terminal
                                        </div>
                                    </div>
                                )}
                        </>
                    )}
                    </div>
                </div>
            </div>

            {/* Per-loop statistics modal */}
            {statsProjectId &&
                (() => {
                    const p = projects.find((pr) => pr.id === statsProjectId)
                    if (!p) return null
                    return (
                        <LoopStatsModal
                            project={p}
                            session={sessionForProject(statsProjectId)}
                            onClose={() => setStatsProjectId(null)}
                        />
                    )
                })()}
        </div>
        </LoopPageActiveContext.Provider>
    )
}
