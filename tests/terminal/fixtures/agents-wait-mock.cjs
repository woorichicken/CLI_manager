// Stands in for Claude Code: a short turn, then its waiting screen without a byte more, as it is out of focus in a low
// pane. `q` ends it without a word, the cursor still in the box; `f` draws the finished turn. With `held` the turn lasts
// until `w`.
const draw = (...above) => {
    const rule = '─'.repeat(process.stdout.columns)
    process.stdout.write(`\x1b[2J\x1b[H${[...above, '', rule, '❯ ', rule].join('\r\n')}\x1b[${above.length + 3};3H`)
}
const wait = () => draw('⏺ LAUNCHED', '', '✻ Waiting for 2 background agents to finish')
process.stdin.setRawMode(true)
process.stdin.on('data', (key) => {
    if (key.includes('q')) process.exit(0)
    if (key.includes('w')) wait()
    if (key.includes('f')) draw('⏺ ALL DONE')
})
draw('✽ Thinking… (3s · esc to interrupt)')
if (process.argv[2] !== 'held') setTimeout(wait, 4000)
