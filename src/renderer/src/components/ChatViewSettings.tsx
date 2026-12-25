import { Info } from 'lucide-react'
import { DEFAULT_NEW_SESSION_VIEW, type UserSettings } from '../../../shared/types'
import { DEFAULT_QUICK_REPLIES } from '../../../shared/conversation'
import { MAC_MENTION_TRIGGERS, macMentionTrigger, DEFAULT_MAC_MENTION_TRIGGER, type MacMentionSetting } from '../../../shared/macMention'
import { QuickReplyEditor } from './QuickReplyEditor'
import { DictationLogSettings, type DescribeSetting } from './DictationLogSettings'
import { DictationLanguageSetting } from './DictationLanguageSetting'
import { PreviewMark } from './PreviewMark'
import { PREVIEW_SETTINGS } from '../../../shared/preview'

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
    const documentsInChat = settings.showDocumentsInChat === true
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

    const about: DescribeSetting = (title, line, more) => (
        <>
            <p className="flex items-center gap-1.5 text-sm text-white">
                {title}
                <span role="img" aria-label={more} title={more} className="text-gray-500 hover:text-gray-300" data-setting-more>
                    <Info size={12} aria-hidden />
                </span>
            </p>
            <p className="text-xs text-gray-400 mt-0.5" data-setting-line>{line}</p>
        </>
    )

    return (
        <div data-testid="chat-view-settings">
            <h3 className="text-sm font-semibold text-white mb-1">Chat view</h3>
            <p className="text-xs text-gray-400 mb-3">The Terminal / Chat switch in a Claude Code or Codex session&apos;s header.</p>
            <div className="space-y-3">
                <div className="p-4 bg-black/20 border border-white/10 rounded-lg flex items-center justify-between gap-3" data-testid="chat-setting-new-session-view">
                    <div>
                        {about('Open new sessions in', 'Where a new Claude Code or Codex session starts.', "A template's own «Open in» wins. A session whose agent does not start goes back to its terminal; shells, other programs, Antigravity, OpenCode and remote sessions always start on the terminal. Sessions that already exist keep their view.")}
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
                        {about('Enter sends', 'Off: Enter starts a new line and ⌘Enter sends.', 'On: Enter sends, Shift+Enter starts a new line.')}
                    </div>
                    {toggle(enterSends, () => update({ enterSends: !enterSends }), 'chat-setting-enter-sends', 'Enter sends')}
                </div>
                <div className="p-4 bg-black/20 border border-white/10 rounded-lg flex items-center justify-between gap-3">
                    <div>
                        {about('Collapse work', 'Tool calls stay folded until you open them.', 'Even while the agent works. A question still opens its block. Off: the running block opens.')}
                    </div>
                    {toggle(foldWork, () => update({ foldWork: !foldWork }), 'chat-setting-fold-work', 'Collapse work')}
                </div>
                <div className="p-4 bg-black/20 border border-white/10 rounded-lg flex items-center justify-between gap-3">
                    <div>
                        {about('Show progress reports', 'What the agent says between steps stands in the chat.', 'Between the folded work — Codex reports its progress this way. Off: it stays inside the work, under the line you open. A phone follows this.')}
                    </div>
                    {toggle(progressReports, () => setSettings((prev) => ({ ...prev, showProgressReports: !progressReports })), 'chat-setting-progress-reports', 'Show progress reports')}
                </div>
                <div className="p-4 bg-black/20 border border-white/10 rounded-lg flex items-center justify-between gap-3" data-testid="chat-setting-mac-mention">
                    <div>
                        {about('Send to a Mac', `«${macSymbol}Mini fix the build» starts a session on that Mac.`, `Open a message with ${macSymbol} and a host's name; it does not go to this chat. The folder, agent and account are the host's in Remote hosts. A plugin that uses the same symbol shares the menu.`)}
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
                <div className="p-4 bg-black/20 border border-white/10 rounded-lg flex items-center justify-between gap-3">
                    <div>
                        {about(PREVIEW_SETTINGS.has('showDocumentsInChat') ? <PreviewMark>Show documents in the chat</PreviewMark> : 'Show documents in the chat', 'An HTML document an answer names is drawn under it.', 'By its full path, folded: unfold it to scroll and click in it, or open it large. It runs without network access. A session on another Mac copies the file from there first. The phone keeps the link.')}
                    </div>
                    {toggle(documentsInChat, () => setSettings((prev) => ({ ...prev, showDocumentsInChat: !documentsInChat })), 'chat-setting-documents', 'Show documents in the chat')}
                </div>
                <div className="p-4 bg-black/20 border border-white/10 rounded-lg flex items-center justify-between gap-3" data-testid="chat-setting-other-sessions">
                    <div>
                        {about('Messages from other sessions', 'Dim: faded under «From <session>». Hide: left out.', "What another session, Autocron or an outside AI typed through the Control API, and the agent's answers to it. «Mine» leaves them out either way.")}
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
                        {about('Keep my last message on top', 'Stays over the chat once scrolled away. Click to go back.', 'A phone follows this until you set it on the phone.')}
                    </div>
                    {toggle(pinLast, () => update({ pinLastMessage: !pinLast }), 'chat-setting-pin-last', 'Keep my last message on top')}
                </div>
                <div className="p-4 bg-black/20 border border-white/10 rounded-lg flex items-center justify-between gap-3">
                    <div>
                        {about('Open files in the app', "Off: a file opens in the Mac's default app for it.", "On: a file path in the chat opens in the app's preview.")}
                    </div>
                    {toggle(openInApp, () => update({ openFilesInApp: !openInApp }), 'chat-setting-open-in-app', 'Open files in the app')}
                </div>
                <div className="p-4 bg-black/20 border border-white/10 rounded-lg space-y-3">
                    <div className="flex items-center justify-between gap-3">
                        <div>
                            {about('Quick replies', 'One tap sends a phrase from the empty message box.', 'Each sends at once; while the agent works, it waits for the turn to end.')}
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
                    about={about}
                />
                <DictationLanguageSetting locale={chat.dictationLocale ?? ''} update={update} about={about} />
            </div>
        </div>
    )
}
