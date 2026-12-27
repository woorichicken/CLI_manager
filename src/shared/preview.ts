/**
 * Which features carry the «PREVIEW» mark (decision 0022). One list so adding or retiring a Preview feature is one
 * edit here plus its row in the decision's table. A mark only labels; nothing here switches a feature off.
 */

/** View ▾ rows that open an app tab (Board, Map — 12-02 · Bots — 12-22 · Memos — 12-23). */
export const PREVIEW_TAB_PAGES: ReadonlySet<string> = new Set(['board', 'map', 'bots', 'memos'])

/** The sidebar's own sections (Bots — 12-18, decision 0027): the mark sits on the section's heading. */
export const PREVIEW_SIDEBAR_SECTIONS: ReadonlySet<string> = new Set(['bots'])

/** The folder + menu's built-in agent rows (Antigravity 11-25, OpenCode 11-27). */
export const PREVIEW_AGENTS: ReadonlySet<string> = new Set(['agy', 'opencode'])

/** Settings list names (Remote hosts — 0018 · 0021, Plugins — 0016 · 0019, Hooks — 0040). */
export const PREVIEW_SETTINGS_CATEGORIES: ReadonlySet<string> = new Set(['remote-hosts', 'plugins', 'bots', 'hooks'])

/** Settings rows (Settings › Terminal «Keep Sessions Across Restarts» 12-06, «Update the Background Process in Place» 12-24 — the terminal daemon, 0023). */
export const PREVIEW_SETTINGS: ReadonlySet<string> = new Set(['keepSessionsAcrossRestarts', 'updateTerminalHostInPlace', 'phoneMacOrder', 'tellParentWhenDone', 'showDocumentsInChat'])
