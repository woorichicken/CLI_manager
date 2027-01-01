// From ovis (https://github.com/devswha/ovis, 3e51902) — MIT, Copyright (c) 2026 devswha. Modified.
// Source: src/components/Markdown.tsx — Inline, List, CodeBlock, Blocks and Markdown, cut down to what the chat
// draws here. Not ported: KaTeX math and Mermaid/SVG figures (shown as their source / a code block), markdown
// images (shown as their link), skill chips, the web panel, i18n. Plain clicks open in the system browser
// through the app's link handling (target=_blank → shell.openExternal in main). File paths open through the
// chat's actions (ChatActionsContext → the app's file preview), as ovis FilePathLink does.
import { memo, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, Copy } from 'lucide-react'
import { useChatActions } from '../chatContext'
import { chatOpenMode, codeIsFilePath, codeIsSessionLink, FILE_LINK_COUNT, FILE_LINK_LIMIT, splitFilePaths, splitSessionLinks } from '../chatLib'
import { parseSessionLink } from '../../../utils/sessionLink'
import { BROWSER_LINK_HINT_WIDTH, browserLinkHint, isBrowserLinkPress, isMac, movedSincePress } from '../../../utils/platform'
import { webAddressOf } from '../../../utils/terminalLinks'
import type { ChatOpenMode } from '../../../../../shared/conversation'
import { foldCode, parseMarkdown, type InlineNode, type ListBlock, type MarkdownBlock } from './parseMarkdown'
import { languageForFence } from './highlight'
import { HighlightedCode } from './HighlightedCode'

/** Words were just selected by a drag: the click that ends it opens nothing (d05e93fc). */
export function endsADrag(): boolean {
    const selection = window.getSelection()
    return selection !== null && !selection.isCollapsed && selection.toString().trim().length > 0
}

/**
 * Something the chat opens (a file, a session), drawn as the words it replaced. A span with the
 * button role, not a <button>: a drag that starts on a button selects nothing — the person could not
 * copy a line with a path in it (d05e93fc). Enter and Space open it as a button would.
 */
export function ChatLink({ className = 'chat-file-link', title, testId, onOpen, children }: { className?: string; title: string; testId: string; onOpen: (mode: ChatOpenMode) => void; children: ReactNode }) {
    return (
        <span
            role="button"
            tabIndex={0}
            className={className}
            title={title}
            data-testid={testId}
            onClick={(event) => {
                if (!endsADrag()) onOpen(chatOpenMode(event, isMac))
            }}
            onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return
                event.preventDefault()
                onOpen(chatOpenMode(event, isMac))
            }}
        >
            {children}
        </span>
    )
}

/** A file path the chat can open: reads as the text or code it replaced. */
export function FilePathLink({ path, code, open, title }: { path: string; code: boolean; open: (path: string, mode: ChatOpenMode) => void; title?: string }) {
    return (
        <ChatLink className={`chat-file-link${code ? ' is-code' : ''}`} title={title ?? `Open ${path}`} testId="chat-file-link" onOpen={(mode) => open(path, mode)}>
            {code ? <code>{path}</code> : path}
        </ChatLink>
    )
}

/** A session link: reads as the link it replaced and shows that session (b2020233). */
export function SessionLinkButton({ uri, code, open }: { uri: string; code: boolean; open: (uri: string) => void }) {
    return (
        <ChatLink className={`chat-file-link${code ? ' is-code' : ''}`} title="Show this session" testId="chat-session-link" onOpen={() => open(uri)}>
            {code ? <code>{uri}</code> : uri}
        </ChatLink>
    )
}

/** A web link: a drag over it selects its words instead of dragging the address away (d05e93fc). */
function WebLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
    const actions = useChatActions()
    const openInApp = actions?.transport.openLinkInApp
    const address = openInApp ? webAddressOf(href) : null
    const press = useRef<{ x: number; y: number } | null>(null)
    const positionHint = (link: HTMLAnchorElement): void => {
        const column = link.closest('.chat-scroll')?.getBoundingClientRect()
        const left = link.getBoundingClientRect().left
        const right = Math.min(window.innerWidth, column?.right ?? window.innerWidth)
        const offset = Math.max((column?.left ?? 0) - left, Math.min(0, right - left - BROWSER_LINK_HINT_WIDTH))
        link.style.setProperty('--browser-link-hint-offset', `${offset}px`)
    }
    return (
        <a
            className={className}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            draggable={false}
            data-browser-link-hint={address ? browserLinkHint : undefined}
            aria-description={address ? browserLinkHint : undefined}
            onMouseEnter={address ? (event) => positionHint(event.currentTarget) : undefined}
            onFocus={address ? (event) => positionHint(event.currentTarget) : undefined}
            onMouseDown={(event) => {
                press.current = address && isBrowserLinkPress(event) ? { x: event.clientX, y: event.clientY } : null
            }}
            onClick={(event) => {
                if (actions && openInApp && address && isBrowserLinkPress(event)) {
                    event.preventDefault()
                    const byKeyboard = event.detail === 0
                    if (byKeyboard || (event.detail === 1 && !endsADrag() && !movedSincePress(press.current, event))) openInApp(actions.sessionId, address)
                } else if (endsADrag()) event.preventDefault()
            }}
        >
            {children}
        </a>
    )
}

interface LinkedTextProps {
    text: string
    picture?: (path: string, index: number) => ReactNode
}

/** `text` with the file paths and session links in it as links (`saved to docs/demo.mp4`). Plain where nothing can open one. */
export function LinkedText({ text, picture }: LinkedTextProps) {
    const actions = useChatActions()
    const openSession = actions?.openSessionLink
    if (openSession && text.includes('climanager://')) {
        const parts = splitSessionLinks(text)
        if (parts.some((part) => typeof part !== 'string')) {
            return (
                <>
                    {parts.map((part, index) =>
                        typeof part === 'string' ? <FilePathText key={index} text={part} picture={picture} afterSession={index > 0} /> : <SessionLinkButton key={index} uri={part.sessionLink} code={false} open={openSession} />
                    )}
                </>
            )
        }
    }
    return <FilePathText text={text} picture={picture} />
}

function FilePathText({ text, picture, afterSession }: LinkedTextProps & { afterSession?: boolean }) {
    const actions = useChatActions()
    if (!actions?.canOpenPaths || text.length > FILE_LINK_LIMIT) return <>{text}</>
    const parts = splitFilePaths(text)
    if (parts.length === 1 && typeof parts[0] === 'string') return <>{text}</>
    if (parts.filter((part) => typeof part !== 'string').length > FILE_LINK_COUNT) return <>{text}</>
    const nodes: ReactNode[] = []
    parts.forEach((part, index) => {
        if (typeof part === 'string') {
            nodes.push(<span key={index}>{part}</span>)
            return
        }
        const link = <FilePathLink key={index} path={part.path} code={false} open={actions.openPath} title={actions.openTitle(part.path)} />
        const previous = parts[index - 1]
        const marked = typeof previous === 'string' && previous.endsWith('@')
        // Keep an upload's @ beside its wrapping link, outside the click target.
        if (marked) nodes[index - 1] = <span key={index - 1}>{previous.slice(0, -1)}</span>
        const fallback = marked ? <span key={index} className="chat-upload-link">@{link}</span> : link
        const upload = marked && (/\s@$/.test(previous) || (!afterSession && index === 1 && previous === '@'))
        nodes.push(upload ? picture?.(part.path, index) ?? fallback : fallback)
    })
    return <>{nodes}</>
}

/** `interactive` is false inside a link label: nothing clickable nests in another. */
function Inline({ nodes, interactive = true }: { nodes: InlineNode[]; interactive?: boolean }) {
    const actions = useChatActions()
    return (
        <>
            {nodes.map((node, index) => {
                const key = `${node.type}-${index}`
                switch (node.type) {
                    case 'text':
                        return interactive && actions ? <LinkedText key={key} text={node.value} /> : <span key={key}>{node.value}</span>
                    case 'code':
                        if (interactive && actions?.openSessionLink && codeIsSessionLink(node.value)) {
                            return <SessionLinkButton key={key} uri={node.value.trim()} code open={actions.openSessionLink} />
                        }
                        if (interactive && actions?.canOpenPaths && codeIsFilePath(node.value)) {
                            return <FilePathLink key={key} path={node.value} code open={actions.openPath} title={actions.openTitle(node.value)} />
                        }
                        // agents often put an address in backticks: it stays code to the eye, and opens
                        if (interactive && /^https?:\/\/\S+$/i.test(node.value)) {
                            return (
                                <WebLink key={key} className="chat-md-code-link" href={node.value}>
                                    <code>{node.value}</code>
                                </WebLink>
                            )
                        }
                        return <code key={key}>{node.value}</code>
                    case 'math':
                        return <span key={key}>{node.dollar ? `$${node.value}$` : `\\(${node.value}\\)`}</span>
                    case 'image':
                        return <Inline key={key} nodes={node.fallback} interactive={interactive} />
                    case 'strong':
                        return (
                            <strong key={key}>
                                <Inline nodes={node.children} interactive={interactive} />
                            </strong>
                        )
                    case 'em':
                        return (
                            <em key={key}>
                                <Inline nodes={node.children} interactive={interactive} />
                            </em>
                        )
                    case 'del':
                        return (
                            <del key={key}>
                                <Inline nodes={node.children} interactive={interactive} />
                            </del>
                        )
                    case 'link':
                        // [that session](climanager://session/…): shown by the app, not handed to the OS
                        if (interactive && actions?.openSessionLink && parseSessionLink(node.href)) {
                            const open = actions.openSessionLink
                            return (
                                <ChatLink key={key} title="Show this session" testId="chat-session-link" onOpen={() => open(node.href)}>
                                    <Inline nodes={node.children} interactive={false} />
                                </ChatLink>
                            )
                        }
                        return interactive ? (
                            <WebLink key={key} href={node.href}>
                                <Inline nodes={node.children} interactive={false} />
                            </WebLink>
                        ) : (
                            <Inline key={key} nodes={node.children} interactive={false} />
                        )
                    // a link to a local file: the path shows after its words, as Codex's terminal does
                    case 'file':
                        if (interactive && actions?.canOpenPaths) {
                            return (
                                <ChatLink key={key} title={actions.openTitle(node.path)} testId="chat-file-link" onOpen={(mode) => actions.openPath(node.path, mode)}>
                                    <Inline nodes={node.children} interactive={false} />
                                </ChatLink>
                            )
                        }
                        return (
                            <span key={key}>
                                <Inline nodes={node.children} interactive={false} /> (<code>{node.path}</code>)
                            </span>
                        )
                }
            })}
        </>
    )
}

function List({ block }: { block: ListBlock }) {
    const Tag = block.ordered ? 'ol' : 'ul'
    return (
        <Tag className="chat-md-list" start={block.ordered ? block.start : undefined}>
            {block.items.map((item, index) => (
                <li key={index} className={item.checked === undefined ? undefined : 'chat-md-task'}>
                    {item.checked !== undefined && (
                        <span className="chat-md-task-box" role="checkbox" aria-checked={item.checked} aria-disabled="true">
                            {item.checked && <Check size={10} aria-hidden="true" />}
                        </span>
                    )}
                    <Inline nodes={item.content} />
                    {item.blocks !== undefined && <Blocks blocks={item.blocks} />}
                </li>
            ))}
        </Tag>
    )
}

const COPIED_MS = 1500

function CodeBlock({ language, value }: { language: string; value: string }) {
    const grammar = languageForFence(language)
    const [copied, setCopied] = useState(false)
    const [expanded, setExpanded] = useState(false)
    // no inner scroll: a long block folds, with a visible "Show all" row
    const fold = useMemo(() => foldCode(value), [value])
    const copy = async (): Promise<void> => {
        try {
            await navigator.clipboard.writeText(value)
            setCopied(true)
            window.setTimeout(() => setCopied(false), COPIED_MS)
        } catch {
            setCopied(false)
        }
    }
    return (
        <div className="chat-md-code" data-chat-code={language || 'text'}>
            <div className="chat-md-code-header">
                <span>{language || 'text'}</span>
                <button type="button" className="chat-md-code-copy" onClick={() => void copy()} aria-label={copied ? 'Code copied' : 'Copy code'} title={copied ? 'Copied' : 'Copy code'}>
                    {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                </button>
            </div>
            <HighlightedCode code={fold !== null && !expanded ? fold.head : value} language={grammar} />
            {fold !== null && (
                <button type="button" className="chat-md-code-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                    {expanded ? 'Show less' : `Show all ${fold.lines} lines`}
                </button>
            )}
        </div>
    )
}

function Blocks({ blocks }: { blocks: MarkdownBlock[] }) {
    return (
        <>
            {blocks.map((block, index): ReactNode => {
                const key = `${block.type}-${index}`
                switch (block.type) {
                    case 'heading':
                        // agent headings are h3 whatever the agent wrote: the app's own headings stay above them
                        return (
                            <h3 key={key} className={`chat-md-h${block.level}`}>
                                <Inline nodes={block.content} />
                            </h3>
                        )
                    case 'paragraph':
                        return (
                            <p key={key}>
                                {block.lines.map((line, lineIndex) => (
                                    <span key={lineIndex}>
                                        <Inline nodes={line} />
                                        {lineIndex < block.lines.length - 1 && <br />}
                                    </span>
                                ))}
                            </p>
                        )
                    case 'list':
                        return <List key={key} block={block} />
                    case 'blockquote':
                        return (
                            <blockquote key={key}>
                                <Blocks blocks={block.blocks} />
                            </blockquote>
                        )
                    case 'code':
                        return <CodeBlock key={key} language={block.language} value={block.value} />
                    case 'math':
                        return <CodeBlock key={key} language="math" value={block.value} />
                    case 'hr':
                        return <hr key={key} />
                    case 'table':
                        return (
                            <div className="chat-md-table-wrap" key={key}>
                                <table>
                                    <thead>
                                        <tr>
                                            {block.header.map((cell, cellIndex) => (
                                                <th key={cellIndex}>
                                                    <Inline nodes={cell} />
                                                </th>
                                            ))}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {block.rows.map((row, rowIndex) => (
                                            <tr key={rowIndex}>
                                                {row.map((cell, cellIndex) => (
                                                    <td key={cellIndex}>
                                                        <Inline nodes={cell} />
                                                    </td>
                                                ))}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )
                }
            })}
        </>
    )
}

/** Markdown rendered. Its props are primitives, so `memo` skips a parent's re-render. */
export const Markdown = memo(function Markdown({ children, className }: { children: string; className?: string }) {
    const blocks = useMemo(() => parseMarkdown(children, 0, false), [children])
    return (
        <div className={className === undefined ? 'chat-md' : `chat-md ${className}`}>
            <Blocks blocks={blocks} />
        </div>
    )
})
