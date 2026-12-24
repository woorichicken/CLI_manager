/** `text` cut to at most `max` UTF-16 units, one fewer when the cut would leave half an emoji (shown as «�»). */
export function cutText(text: string, max: number): string {
    return text.length <= max ? text : text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '')
}
