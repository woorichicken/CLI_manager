import { mentionFile, typedFilePath } from '../../../../shared/textHooks'

/** The `@…` the caret stands at the end of: where it begins, where it ends, and what is typed after the `@`. */
export interface FileMention {
    from: number
    to: number
    typed: string
}

/** `@~/no`, or `@"~/two wo`: a path with a space in it stands in quotes, open until its file is picked. */
export function fileMentionAt(text: string, caret: number): FileMention | null {
    const match = /(?:^|\s)@(?:"([^"\n]*)|([^\s"@]*))$/.exec(text.slice(0, caret))
    if (!match) return null
    const quoted = match[1] !== undefined
    const typed = quoted ? match[1] : match[2]
    return { from: caret - typed.length - (quoted ? 2 : 1), to: quoted && text[caret] === '"' ? caret + 1 : caret, typed }
}

/** Of the last answer, what still fits: an answer for another `@` offers nothing here. */
export function offeredFiles(answer: { from: number; paths: readonly string[] }, mention: FileMention): string[] {
    if (answer.from !== mention.from) return []
    const start = typedFilePath(mention.typed).normalize('NFC').toLowerCase()
    return answer.paths.filter((path) => path.normalize('NFC').toLowerCase().startsWith(start))
}

/** The text with a file or a folder in place of `from`–`to`. A file is only read as one after a space, so one is put there. */
export function withFileMention(text: string, from: number, to: number, path: string): { text: string; caret: number } {
    const before = from > 0 && !/\s/.test(text[from - 1]) ? ' ' : ''
    const folder = /\s/.test(path) ? `@"${path}` : `@${path}`
    const words = `${before}${path.endsWith('/') ? folder : `${mentionFile(path)} `}`
    return { text: `${text.slice(0, from)}${words}${text.slice(to)}`, caret: from + words.length }
}
