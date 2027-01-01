import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, BookOpen, ChevronDown, ChevronRight, CornerDownRight, FileText, Image as ImageIcon, Layers, OctagonX, Terminal as TerminalIcon } from 'lucide-react'
import { ATTACHMENT_IMAGE_REF, type ConversationPart, type TaskResult } from '../../../../shared/conversation'
import { textHookNamesIn } from '../../../../shared/textHooks'
import { splitReply } from '../../../../shared/replyTo'
import { ChatLink, LinkedText, Markdown } from './markdown/Markdown'
import { AttachmentThumb, ChatImageStrip } from './ChatImages'
import { chatOpenMode, foldUserMessage, INTERRUPTED_TEXT, isUploadedPicture, splitAppAttachments, type AppAttachmentMention } from './chatLib'
import { CommentQuote, ReplyQuote } from './ReplyCard'
import { useChatActions, type ChatActions, type GalleryImage } from './chatContext'
import { isMac } from '../../utils/platform'

/** What the person's seat holds: their words, a `!` command, a notice, a subagent's result. */
export const UserParts = memo(function UserParts({ parts, last = false }: { parts: ConversationPart[]; /** the conversation's last turn: a failure there is announced */ last?: boolean }) {
    const skills = parts.filter((part): part is Extract<ConversationPart, { kind: 'skill' }> => part.kind === 'skill')
    const images = parts.flatMap((part) => (part.kind === 'image' ? [{ ref: part.ref, media_type: part.media_type }] : []))
    return (
        <>
            {images.length > 0 && <ChatImageStrip images={images} label="Pictures in this message" />}
            {parts.map((part, index) => {
                switch (part.kind) {
                    case 'text':
                        // Claude Code writes this where the person stopped a turn: a marker, not a message
                        if (INTERRUPTED_TEXT.test(part.text.trim())) {
                            return (
                                <div key={index} className="chat-stopped" data-testid="chat-stopped">
                                    <OctagonX size={12} aria-hidden="true" /> Stopped
                                </div>
                            )
                        }
                        return <UserText key={index} text={part.text} />
                    case 'shell':
                        return (
                            <div key={index} className="chat-shell" data-testid="chat-shell">
                                <div className="chat-shell-command">
                                    <TerminalIcon size={12} aria-hidden="true" /> {part.command}
                                </div>
                                {part.stdout && <pre className="chat-tool-pre">{part.stdout}</pre>}
                                {part.stderr && (
                                    <pre className="chat-tool-pre is-error" data-testid="chat-shell-stderr">
                                        {part.stderr}
                                    </pre>
                                )}
                            </div>
                        )
                    case 'notice':
                        // a turn the agent could not run (Codex usage limit, fb-1123 8a3a326f): red, as the terminal prints it
                        return (
                            <div
                                key={index}
                                className={`chat-notice${part.source === ERROR_SOURCE ? ' is-error' : ''}`}
                                data-testid="chat-notice"
                                data-source={part.source}
                                // announced once, where it just happened; earlier failures are notes (not re-read on every render)
                                role={part.source === ERROR_SOURCE ? (last ? 'alert' : 'note') : undefined}
                            >
                                <span className="chat-notice-source">
                                    {part.source === ERROR_SOURCE && <AlertTriangle size={11} aria-hidden="true" />} {noticeSource(part.source)}
                                </span>
                                <Markdown>{part.text}</Markdown>
                            </div>
                        )
                    case 'compact':
                        return <FoldedNote key={index} kind="compact" title="Conversation compacted — earlier turns are summed up here" text={part.text} />
                    case 'hook':
                        return <FoldedNote key={index} kind="hook" title={`Added by hook: ${textHookNamesIn(part.text).join(', ') || 'CLI Manager'}`} text={part.text} />
                    case 'task_result':
                        return <TaskResultCard key={index} tasks={part.tasks} />
                    default:
                        return null
                }
            })}
            {skills.length > 0 && (
                <div className="chat-user-skills">
                    {skills.map((part, index) => (
                        <span key={index} className="chat-chip">
                            <BookOpen size={11} aria-hidden="true" /> {part.skill.name}
                        </span>
                    ))}
                </div>
            )}
        </>
    )
})

/** The person's words; a long message folds to its first lines and «… +N lines», as Claude Code's (bcbbbec5). */
function UserText({ text: message }: { text: string }) {
    const { reply, comment, words: text } = useMemo(() => splitReply(message), [message])
    const fold = foldUserMessage(text)
    const [open, setOpen] = useState(false)
    const shown = fold && !open ? fold.head : text
    const actions = useChatActions()
    const parts = splitAppAttachments(shown)
    const picture = actions?.remoteAttachmentUrl
        ? (path: string, index: number) => {
            if (!isUploadedPicture(path)) return null
            const key = `${index}:${actions.sessionId}:${actions.remoteHost}:${path}`
            return <PicturePreview key={key} actions={actions} path={path} />
        }
        : undefined
    // the pictures in this message, stepped through together in the lightbox
    const gallery = parts.flatMap((part) => (typeof part !== 'string' && part.image && DRAWN_TYPES[part.extension] ? [{ ref: `${ATTACHMENT_IMAGE_REF}${part.path}`, media_type: DRAWN_TYPES[part.extension] }] : []))
    return (
        <div className="chat-user-bubble" data-testid="chat-user-text">
            {reply && <ReplyQuote reply={reply} />}
            {comment && <CommentQuote comment={comment} />}
            <div data-chat-message-words>
                {parts.map((part, index) =>
                    typeof part === 'string' ? <LinkedText key={index} text={part} picture={picture} /> : <Attachment key={index} attachment={part} gallery={gallery} />
                )}
            </div>
            {fold && (
                <button type="button" className="chat-user-fold" data-testid="chat-user-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
                    {open ? 'Show less' : fold.hiddenLines > 0 ? `… +${fold.hiddenLines} lines` : 'Show full message'}
                </button>
            )}
        </div>
    )
}

function PicturePreview({ actions, path }: { actions: ChatActions; path: string }) {
    const { remoteAttachmentUrl: read, openTitle, openPath } = actions
    const target = useRef<HTMLSpanElement>(null)
    const [url, setUrl] = useState<string | null>()
    useEffect(() => {
        const element = target.current
        if (!element || !read) return
        let pending: AbortController | undefined
        const observer = new IntersectionObserver(async entries => {
            if (!entries.at(-1)?.isIntersecting) {
                pending?.abort()
                pending = undefined
                return
            }
            if (pending || element.querySelector('img')) return
            const controller = new AbortController()
            pending = controller
            const image = await read(path, controller.signal)
            if (!controller.signal.aborted) {
                pending = undefined
                setUrl(image)
            }
        })
        observer.observe(element)
        return () => {
            observer.disconnect()
            pending?.abort()
        }
    }, [read, path])
    // Keep the same focusable link when a failed read changes the picture back to words.
    const failed = url === null
    return (
        <span ref={target} data-picture-fallback={failed || undefined} className={failed ? 'chat-upload-link' : undefined}>
            {failed ? '@' : <span className="chat-picture-words" aria-hidden="true">@{path}</span>}
            <ChatLink className={failed ? 'chat-file-link' : 'chat-image-thumb chat-remote-picture'}
                testId={failed ? 'chat-file-link' : 'chat-attachment-image'} title={openTitle(path)} onOpen={mode => openPath(path, mode)}>
                {failed ? path : url ? <img src={url} alt="Attached image" draggable={false} onError={() => setUrl(null)} />
                    : <span className="chat-image-loading" aria-label="Loading image" />}
            </ChatLink>
        </span>
    )
}

/** Attached pictures the bubble draws (what Chromium shows; main reads the same kinds — chatAttachments.ts) */
const DRAWN_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' }

/**
 * A picture the person attached shows itself (1c521ddd) where the chat can show files: a view-only phone keeps
 * the chip, as it opens no files (0010). Any other file, or a picture that cannot be read, is the chip.
 */
function Attachment({ attachment, gallery }: { attachment: AppAttachmentMention; gallery: GalleryImage[] }) {
    const actions = useChatActions()
    const chip = <AttachmentChip attachment={attachment} />
    const index = gallery.findIndex((image) => image.ref === `${ATTACHMENT_IMAGE_REF}${attachment.path}`)
    if (!actions?.canOpenPaths || actions.remoteHost || index < 0) return chip
    return <AttachmentThumb image={gallery[index]} onOpen={() => actions.openGallery(gallery, index)} fallback={chip} />
}

/**
 * A file the person attached (G7): a chip with what it is, not the app's temporary path. It opens the
 * file where the chat can show files; elsewhere (a view-only phone) it only says what it was.
 */
function AttachmentChip({ attachment }: { attachment: AppAttachmentMention }) {
    const actions = useChatActions()
    const Icon = attachment.image ? ImageIcon : FileText
    const label = attachment.image ? 'Attached image' : 'Attached file'
    const content = (
        <>
            <Icon size={12} aria-hidden="true" />
            <span>{label}</span>
            {attachment.extension && <span className="chat-attachment-chip-ext">{attachment.extension}</span>}
        </>
    )
    if (actions?.canOpenPaths) {
        return (
            <button type="button" className="chat-attachment-chip" data-testid="chat-attachment-chip" title={actions.openTitle(attachment.path)} onClick={(event) => actions.openPath(attachment.path, chatOpenMode(event, isMac))}>
                {content}
            </button>
        )
    }
    return (
        <span className="chat-attachment-chip" data-testid="chat-attachment-chip" title={attachment.path}>
            {content}
        </span>
    )
}

/** codexTranscript CODEX_ERROR_SOURCE: a turn that ended on an error instead of an answer */
const ERROR_SOURCE = 'error'

function noticeSource(source: string | undefined): string {
    if (!source) return 'Notice'
    if (source === ERROR_SOURCE) return 'Turn failed'
    if (source === 'local-command') return 'Command output'
    if (source === 'informational') return 'Claude Code'
    if (source.startsWith('peer:')) return source.length > 5 ? `From ${source.slice(5)}` : 'From another session'
    return source
}

function FoldedNote({ kind, title, text }: { kind: 'compact' | 'hook'; title: string; text: string }) {
    const Icon = kind === 'compact' ? Layers : CornerDownRight
    const [open, setOpen] = useState(false)
    return (
        <div className="chat-compact" data-testid={`chat-${kind}`}>
            <button type="button" className="chat-tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
                <Icon size={12} aria-hidden="true" />
                <span>{title}</span>
                {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
            {open && <Markdown className="chat-md-small">{text}</Markdown>}
        </div>
    )
}

export function TaskResultCard({ tasks }: { tasks: TaskResult[] }) {
    return (
        <div className="chat-task-results">
            {tasks.map((task) => (
                <TaskResultRow key={task.id} task={task} />
            ))}
        </div>
    )
}

function TaskResultRow({ task }: { task: TaskResult }) {
    const [open, setOpen] = useState(false)
    const tone = task.status === 'completed' ? 'text-emerald-300' : task.status === 'failed' ? 'text-red-300' : 'text-gray-400'
    return (
        <div className="chat-task" data-testid="chat-task-result">
            <button type="button" className="chat-tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
                {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <span className="chat-tool-name">{task.title}</span>
                <span className={`text-[11px] ${tone}`}>{task.status}</span>
            </button>
            {open && task.result && <Markdown className="chat-md-small">{task.result}</Markdown>}
        </div>
    )
}
