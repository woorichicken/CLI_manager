import { DEFAULT_NEW_SESSION_VIEW, type UserSettings } from '../../../shared/types'
import { DEFAULT_QUICK_REPLIES } from '../../../shared/conversation'
import { MAC_MENTION_TRIGGERS, macMentionTrigger, DEFAULT_MAC_MENTION_TRIGGER, type MacMentionSetting } from '../../../shared/macMention'
import { QuickReplyEditor } from './QuickReplyEditor'
import { DictationLogSettings } from './DictationLogSettings'

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((item, index) => item === b[index])

/**
 * Settings › Chat: how the chat's message box sends, and one-tap replies over the
 * empty box (ovis Settings → Chat → Composer). Kept with the app's settings, not per device.
 */
export function ChatViewSettings({ settings, setSettings }: { settings: UserSettings; setSettings: React.Dispatch<React.SetStateAction<UserSettings>> }) {
    const chat = settings.chat ?? {}
    const enterSends = chat.enterSends !== false
    const showQuick = chat.showQuickReplies === true
    const pinLast = chat.pinLastMessage === true
    const openInApp = chat.openFilesInApp !== false
    const foldWork = chat.foldWork !== false
    const progressReports = settings.showProgressReports === true
    const macMention = settings.macMention
    const macOn = macMention?.enabled !== false
    const macSymbol = macMentionTrigger({ ...macMention, enabled: true }) ?? DEFAULT_MAC_MENTION_TRIGGER
    const updateMac = (patch: MacMentionSetting): void => setSettings((prev) => ({ ...prev, macMention: { ...prev.macMention, ...patch } }))
    const otherSessions = chat.otherSessionMessages === 'hide' ? 'hide' : 'dim'
    const replies = chat.quickReplies ?? DEFAULT_QUICK_REPLIES
    const newSessionView = settings.newSessionView ?? DEFAULT_NEW_SESSION_VIEW

    const update = (patch: Partial<NonNullable<UserSettings['chat']>>): void => setSettings((prev) => ({ ...prev, chat: { ...prev.chat, ...patch } }))

    // `label`: the row's own name, which a screen reader says for the switch (e3e6d682 — the switches had no name)
    const toggle = (on: boolean, onClick: () => void, testId: string, label: string, disabled = false) => (
        <button
            type="button"
            data-testid={testId}
            aria-label={label}
            aria-pressed={on}
            disabled={disabled}
            onClick={onClick}
            className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${on ? 'bg-blue-600' : 'bg-gray-600'} ${disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
        >
            <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${on ? 'translate-x-6' : 'translate-x-1'}`} />
        </button>
    )

    return (
        <div data-testid="chat-view-settings">
            <h3 className="text-sm font-semibold text-white mb-1">Chat view</h3>
            <p className="text-xs text-gray-400 mb-3">The Terminal / Chat switch in a Claude Code or Codex session&apos;s header.</p>
            <div className="space-y-3">
                <div className="p-4 bg-black/20 border border-white/10 rounded-lg flex items-center justify-between gap-3" data-testid="chat-setting-new-session-view">
                    <div>
                        <p className="text-sm text-white">Open new sessions in</p>
                        <p className="text-xs text-gray-400 mt-0.5">The view a new Claude Code or Codex session starts on. A template&apos;s own «Open in» wins. A session whose agent does not start goes back to its terminal; shells, other programs, Antigravity, OpenCode and remote sessions always start on the terminal. Sessions that already exist keep their view.</p>
                    </div>
                    <div className="flex shrink-0 rounded-md border border-white/15 overflow-hidden" role="radiogroup" aria-label="Open new sessions in">
                        {(['chat', 'terminal'] as const).map((value) => (
                            <button
                                key={value}
                                type="button"
                                role="radio"
                                aria-checked={newSessionView === value}
                                data-testid={`chat-setting-new-session-view-${value}`}
                                onClick={() => setSettings((prev) => ({ ...prev, newSessionView: value }))}
                                className={`px-3 py-1 text-xs ${newSessionView === value ? 'bg-blue-600 text-white' : 'text-gray-300 hover:bg-white/10'}`}
                            >
                                {value === 'chat' ? 'Chat' : 'Terminal'}
                            </button>
                        ))}
                    </div>
                </div>
                <div className="p-4 bg-black/20 border border-white/10 rounded-lg flex items-center justify-between gap-3">
                    <div>
                        <p className="text-sm text-white">Enter sends</p>
                        <p className="text-xs text-gray-400 mt-0.5">On: Enter sends, Shift+Enter starts a new line. Off: Enter starts a new line and ⌘Enter sends.</p>
                    </div>
                    {toggle(enterSends, () => update({ enterSends: !enterSends }), 'chat-setting-enter-sends', 'Enter sends')}
                </div>
                <div className="p-4 bg-black/20 border border-white/10 rounded-lg flex items-center justify-between gap-3">
                    <div>
                        <p className="text-sm text-white">Collapse work</p>
                        <p className="text-xs text-gray-400 mt-0.5">On: tool calls stay folded under one line, even while the agent works, until you open them. A question still opens its block. Off: the running block opens.</p>
                    </div>
                    {toggle(foldWork, () => update({ foldWork: !foldWork }), 'chat-setting-fold-work', 'Collapse work')}
                </div>
                <div className="p-4 bg-black/20 border border-white/10 rounded-lg flex items-center justify-between gap-3">
                    <div>
                        <p className="text-sm text-white">Show progress reports</p>
                        <p className="text-xs text-gray-400 mt-0.5">On: what the agent says between steps — Codex reports its progress this way — stands in the chat, between the folded work. Off: it stays inside the work, under the line you open. A phone follows this.</p>
                    </div>
                    {toggle(progressReports, () => setSettings((prev) => ({ ...prev, showProgressReports: !progressReports })), 'chat-setting-progress-reports', 'Show progress reports')}
                </div>
                <div className="p-4 bg-black/20 border border-white/10 rounded-lg flex items-center justify-between gap-3" data-testid="chat-setting-mac-mention">
                    <div>
                        <p className="text-sm text-white">Send to a Mac</p>
                        <p className="text-xs text-gray-400 mt-0.5">
                            Open a message with {macSymbol} and a host&apos;s name — «{macSymbol}Mini fix the build» — and it starts a session on that Mac instead of going to this chat.
                            The folder, agent and account are the host&apos;s in Remote hosts. A plugin that uses the same symbol shares the menu.
                        </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                        <select
                            aria-label="Symbol for a Mac"
                            value={macSymbol}
                            disabled={!macOn}
                            onChange={(event) => updateMac({ trigger: event.target.value })}
                            className="bg-white/5 border border-white/15 rounded px-2 py-1 text-sm font-mono text-white outline-none focus:border-blue-500/50 disabled:opacity-40"
                            data-testid="chat-setting-mac-symbol"
                        >
                            {MAC_MENTION_TRIGGERS.map((symbol) => <option key={symbol} value={symbol} className="bg-gray-900">{symbol}</option>)}
                        </select>
                        {toggle(macOn, () => updateMac({ enabled: !macOn }), 'chat-setting-mac-on', 'Send to a Mac')}
                    </div>
                </div>
                <div className="p-4 bg-black/20 border border-white/10 rounded-lg flex items-center justify-between gap-3" data-testid="chat-setting-other-sessions">
                    <div>
                        <p className="text-sm text-white">Messages from other sessions</p>
                        <p className="text-xs text-gray-400 mt-0.5">What another session, Autocron or an outside AI typed through the Control API, and the agent&apos;s answers to it. Dim: shown faded under «From &lt;session&gt;». Hide: left out of the chat. «Mine» leaves them out either way.</p>
                    </div>
                    <div className="flex shrink-0 rounded-md border border-white/15 overflow-hidden" role="radiogroup" aria-label="Messages from other sessions">
                        {(['dim', 'hide'] as const).map((value) => (
                            <button
                                key={value}
                                type="button"
                                role="radio"
                                aria-checked={otherSessions === value}
                                data-testid={`chat-setting-other-sessions-${value}`}
                                onClick={() => update({ otherSessionMessages: value })}
                                className={`px-3 py-1 text-xs ${otherSessions === value ? 'bg-blue-600 text-white' : 'text-gray-300 hover:bg-white/10'}`}
                            >
                                {value === 'dim' ? 'Dim' : 'Hide'}
                            </button>
                        ))}
                    </div>
                </div>
                <div className="p-4 bg-black/20 border border-white/10 rounded-lg flex items-center justify-between gap-3">
                    <div>
                        <p className="text-sm text-white">Keep my last message on top</p>
                        <p className="text-xs text-gray-400 mt-0.5">Once it has scrolled out of view, your last message stays over the chat. Click it to go back there. A phone follows this until you set it on the phone.</p>
                    </div>
                    {toggle(pinLast, () => update({ pinLastMessage: !pinLast }), 'chat-setting-pin-last', 'Keep my last message on top')}
                </div>
                <div className="p-4 bg-black/20 border border-white/10 rounded-lg flex items-center justify-between gap-3">
                    <div>
                        <p className="text-sm text-white">Open files in the app</p>
                        <p className="text-xs text-gray-400 mt-0.5">On: a file path in the chat opens in the app&apos;s preview. Off: it opens in the Mac&apos;s default app for that file.</p>
                    </div>
                    {toggle(openInApp, () => update({ openFilesInApp: !openInApp }), 'chat-setting-open-in-app', 'Open files in the app')}
                </div>
                <div className="p-4 bg-black/20 border border-white/10 rounded-lg space-y-3">
                    <div className="flex items-center justify-between gap-3">
                        <div>
                            <p className="text-sm text-white">Quick replies</p>
                            <p className="text-xs text-gray-400 mt-0.5">One-tap replies over the empty message box. Each sends at once; while the agent works, it waits for the turn to end.</p>
                        </div>
                        {toggle(showQuick, () => update({ showQuickReplies: !showQuick }), 'chat-setting-quick-replies', 'Quick replies')}
                    </div>
                    {showQuick && (
                        <QuickReplyEditor
                            replies={replies}
                            colors={chat.quickReplyColors}
                            onChange={(quickReplies, quickReplyColors) =>
                                update({
                                    // no list saved and still the default one (only a colour picked): keep it unsaved, so a
                                    // phone keeps following its own default instead of reading «the Mac set a list»
                                    quickReplies: chat.quickReplies === undefined && sameList(quickReplies, DEFAULT_QUICK_REPLIES) ? undefined : quickReplies,
                                    quickReplyColors
                                })
                            }
                        />
                    )}
                </div>
                <DictationLogSettings
                    logOn={chat.dictationLog === true}
                    audioOn={chat.dictationLog === true && chat.dictationLogAudio === true}
                    update={update}
                    toggle={toggle}
                />
            </div>
        </div>
    )
}
