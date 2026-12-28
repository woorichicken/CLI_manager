import { Info } from 'lucide-react'
import { DEFAULT_NEW_SESSION_VIEW, type UserSettings } from '../../../shared/types'
import { DEFAULT_QUICK_REPLIES } from '../../../shared/conversation'
import { MAC_MENTION_TRIGGERS, macMentionTrigger, DEFAULT_MAC_MENTION_TRIGGER, type MacMentionSetting } from '../../../shared/macMention'
import { QuickReplyEditor } from './QuickReplyEditor'
import { DictationLogSettings } from './DictationLogSettings'
import { DictationLanguageSetting, type DescribeSetting } from './DictationLanguageSetting'
import { Select, Switch, SwitchControl } from './ui'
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

    const about: DescribeSetting = (title, line, more) => (
        <>
            <p className="flex items-center gap-1.5 text-ds-label font-medium text-ds-ink">
                {title}
                <span role="img" aria-label={more} title={more} className="text-ds-ink-2" data-setting-more>
                    <Info size={12} aria-hidden />
                </span>
            </p>
            <p className="text-ds-control text-ds-ink-2 mt-1" data-setting-line>{line}</p>
        </>
    )

    return (
        <div data-testid="chat-view-settings">
            <h3 className="text-ds-label font-semibold text-ds-ink mb-1">Chat view</h3>
            <p className="text-ds-control text-ds-ink-2 mb-3">The Terminal / Chat switch in a Claude Code or Codex session&apos;s header.</p>
            <div className="space-y-3">
                <div className="p-4 bg-black/20 border border-ds-line rounded-lg flex items-center justify-between gap-3" data-testid="chat-setting-new-session-view">
                    <div>
                        {about('Open new sessions in', 'Choose the first view for agent sessions.', "A template’s «Open in» takes priority. On another Mac, Chat waits for the agent’s conversation. Your own view choice is remembered.")}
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
                                className={`px-3 py-1 text-ds-control ${newSessionView === value ? 'bg-ds-primary text-white' : 'text-ds-ink hover:bg-white/10'}`}
                            >
                                {value === 'chat' ? 'Chat' : 'Terminal'}
                            </button>
                        ))}
                    </div>
                </div>
                <div className="p-4 bg-black/20 border border-ds-line rounded-lg">
                    <Switch
                        label="Enter sends"
                        description="Off: Enter starts a new line and ⌘Enter sends."
                        more="On: Enter sends, Shift+Enter starts a new line."
                        checked={enterSends}
                        role="button"
                        aria-pressed={enterSends}
                        aria-label="Enter sends"
                        data-testid="chat-setting-enter-sends"
                        onClick={() => update({ enterSends: !enterSends })}
                    />
                </div>
                <div className="p-4 bg-black/20 border border-ds-line rounded-lg">
                    <Switch
                        label="Collapse work"
                        description="Tool calls stay folded until you open them."
                        more="Even while the agent works. A question still opens its block. Off: the running block opens."
                        checked={foldWork}
                        role="button"
                        aria-pressed={foldWork}
                        aria-label="Collapse work"
                        data-testid="chat-setting-fold-work"
                        onClick={() => update({ foldWork: !foldWork })}
                    />
                </div>
                <div className="p-4 bg-black/20 border border-ds-line rounded-lg">
                    <Switch
                        label="Show progress reports"
                        description="What the agent says between steps stands in the chat."
                        more="Between the folded work — Codex reports its progress this way. Off: it stays inside the work, under the line you open. A phone follows this."
                        checked={progressReports}
                        role="button"
                        aria-pressed={progressReports}
                        aria-label="Show progress reports"
                        data-testid="chat-setting-progress-reports"
                        onClick={() => setSettings((prev) => ({ ...prev, showProgressReports: !progressReports }))}
                    />
                </div>
                <div className="p-4 bg-black/20 border border-ds-line rounded-lg flex items-center justify-between gap-3" data-testid="chat-setting-mac-mention">
                    <div>
                        {about('Send to a Mac', `«${macSymbol}Mini fix the build» starts a session on that Mac.`, `Open a message with ${macSymbol} and a host's name; it does not go to this chat. The folder, agent and account are the host's in Remote hosts. A plugin that uses the same symbol shares the menu.`)}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                        <Select
                            aria-label="Symbol for a Mac"
                            value={macSymbol}
                            disabled={!macOn}
                            onChange={(event) => updateMac({ trigger: event.target.value })}
                            className="!w-auto font-mono disabled:opacity-40"
                            data-testid="chat-setting-mac-symbol"
                        >
                            {MAC_MENTION_TRIGGERS.map((symbol) => <option key={symbol} value={symbol} className="bg-ds-page">{symbol}</option>)}
                        </Select>
                        <SwitchControl
                            checked={macOn}
                            role="button"
                            aria-pressed={macOn}
                            aria-label="Send to a Mac"
                            data-testid="chat-setting-mac-on"
                            onClick={() => updateMac({ enabled: !macOn })}
                        />
                    </div>
                </div>
                <div className="p-4 bg-black/20 border border-ds-line rounded-lg">
                    <Switch
                        label={PREVIEW_SETTINGS.has('showDocumentsInChat') ? <PreviewMark>Show documents in the chat</PreviewMark> : 'Show documents in the chat'}
                        description="An HTML document an answer names is drawn under it."
                        more="By its full path, folded: unfold it to scroll and click in it, or open it large. It runs without network access. A session on another Mac copies the file from there first. The phone keeps the link."
                        checked={documentsInChat}
                        role="button"
                        aria-pressed={documentsInChat}
                        aria-label="Show documents in the chat"
                        data-testid="chat-setting-documents"
                        onClick={() => setSettings((prev) => ({ ...prev, showDocumentsInChat: !documentsInChat }))}
                    />
                </div>
                <div className="p-4 bg-black/20 border border-ds-line rounded-lg flex items-center justify-between gap-3" data-testid="chat-setting-other-sessions">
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
                                className={`px-3 py-1 text-ds-control ${otherSessions === value ? 'bg-ds-primary text-white' : 'text-ds-ink hover:bg-white/10'}`}
                            >
                                {value === 'dim' ? 'Dim' : 'Hide'}
                            </button>
                        ))}
                    </div>
                </div>
                <div className="p-4 bg-black/20 border border-ds-line rounded-lg">
                    <Switch
                        label="Keep my last message on top"
                        description="Stays over the chat once scrolled away. Click to go back."
                        more="A phone follows this until you set it on the phone."
                        checked={pinLast}
                        role="button"
                        aria-pressed={pinLast}
                        aria-label="Keep my last message on top"
                        data-testid="chat-setting-pin-last"
                        onClick={() => update({ pinLastMessage: !pinLast })}
                    />
                </div>
                <div className="p-4 bg-black/20 border border-ds-line rounded-lg">
                    <Switch
                        label="Open files in the app"
                        description="Off: a file opens in the Mac's default app for it."
                        more="On: a file path in the chat opens in the app's preview."
                        checked={openInApp}
                        role="button"
                        aria-pressed={openInApp}
                        aria-label="Open files in the app"
                        data-testid="chat-setting-open-in-app"
                        onClick={() => update({ openFilesInApp: !openInApp })}
                    />
                </div>
                <div className="p-4 bg-black/20 border border-ds-line rounded-lg space-y-3">
                    <Switch
                        label="Quick replies"
                        description="One tap sends a phrase from the empty message box."
                        more="Each sends at once; while the agent works, it waits for the turn to end."
                        checked={showQuick}
                        role="button"
                        aria-pressed={showQuick}
                        aria-label="Quick replies"
                        data-testid="chat-setting-quick-replies"
                        onClick={() => update({ showQuickReplies: !showQuick })}
                    />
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
                />
                <DictationLanguageSetting locale={chat.dictationLocale ?? ''} update={update} about={about} />
            </div>
        </div>
    )
}
