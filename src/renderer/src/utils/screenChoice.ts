let choices = 0

/** The person chose what to show: a session (sidebar row, tab, link, ⌘[ ], a new one started or its dialog opened), a split pane, a page tab, another bot on the bot screen or Settings. */
export function noteScreenChoice(): void {
    choices++
}

/** How many choices so far — an open that ends after the count moved shows nothing. */
export function screenChoiceCount(): number {
    return choices
}
