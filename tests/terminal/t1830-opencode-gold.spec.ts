import { setTimeout as delay } from 'node:timers/promises'
import { question, reply, sample, skill } from './opencode-gold/provider'
import { test } from '@playwright/test'
import { live, until } from './opencode-gold/live'
import { remoteTexts } from './opencode-gold/remote'

test.skip(!process.env.GOLD_OUT, 'Opt in with the OpenCode gold runner')

test('T1830 OpenCode Chat', () => live('chat', async g => {
    await until(async () => (await g.output()).session.state === 'idle')
    const first = await g.capture('first')
    g.score('start', 'opencode --standalone + first-message', 'Bind the named conversation to the terminal', g.saved().cliToolName === 'opencode' && g.session().directory === g.project, g.saved().cliToolName)
    g.score('text', 'first-message', 'Both turns in Chat match SQLite', g.count('first-message') === 1 && await g.chat.locator('[data-role="user"]').first().innerText().then(s => s.includes('first-message')), 'SQLite and Chat')
    g.score('idle', 'after first answer', 'No pending question or working indicator', first.state === 'idle' && !first.waiting && !await g.working.isVisible(), first.state)
    const multiline = ['line one', 'line two', 'line three'].join('\n')
    for (const [name, text] of Object.entries({ short: 'hello', korean: '한글 입력 확인', long: 'long ' + 'abcdef '.repeat(600) + 'end', answer: 'long-answer' })) {
        await g.send(text)
        const visible = await g.visibleAnswer(text)
        const count = g.count(text)
        g.score(name, text, 'Exactly one identical user row and complete SQLite answer in Chat', count === 1 && visible, 'rows=' + count + ', full answer=' + visible)
        await g.capture(name)
    }
    const previousUsers = g.rows().filter(row => row.type === 'user').length
    await g.send(multiline)
    await until(() => g.rows().some(r => r.text?.startsWith('line one') === true))
    await until(async () => (await g.output()).session.state === 'idle')
    await g.capture('multiline')
    const submitted = g.rows().filter(r => r.type === 'user' && r.text?.startsWith('line one'))
    const start = g.rows().filter(row => row.type === 'user').length
    for (const key of ['line one', '\n', 'line two', '\n', 'line three']) await g.key(key)
    await g.capture('native-lines')
    await g.key('\r')
    if (!await until(() => g.rows().filter(r => r.type === 'user').length > start && g.session().idle_outcome === 'succeeded')) throw new Error('Native submission did not complete')
    await delay(500)
    await g.capture('native-lines-sent')
    const original = g.rows().filter(r => r.type === 'user').at(-1)?.text
    if (original !== multiline) throw new Error('Missing native multiline reference')
    const actual = submitted[0]?.text
    g.score('multiline', multiline, 'Matches a native three-line submission exactly once', submitted.length === 1 && actual === original && start === previousUsers + 1,
        'rows=' + submitted.length + ', native length=' + original.length + ', Chat length=' + actual?.length +
        (actual === original + ' ' && submitted.length === 1 && start === previousUsers + 1 ? ', one trailing space' : ''))
    const remote = await remoteTexts(g.database, g.project, g.id, String(g.session().title))
    const texts = g.rows().flatMap(r => r.type === 'user' ? [r.text] : r.parts.map(p => p.text)).filter(Boolean)
    g.score('remote', 'fake SSH, live database', 'Same text in order through remote Chat reader', JSON.stringify(remote) === JSON.stringify(texts), remote.length + '/' + texts.length)
    await g.send('working')
    const work = await until(() => g.working.isVisible())
    const busy = await g.capture('working')
    g.score('working', 'working', 'Working while the provider holds the response', work && busy.text.includes('esc interrupt'), busy.state)
    await g.send('queued')
    const queued = await until(() => g.chat.getByTestId('chat-queued').isVisible(), 1500)
    const early = g.count('queued')
    const done = await g.visibleAnswer('queued', 8500)
    g.score('queue', 'queued during working', 'Queued until completion then delivered once', queued && !early && done && g.count('queued') === 1 && await g.visibleAnswer('working'), 'queue=' + queued + ', early=' + early + ', done=' + done)
    g.score('done', 'queued reply', 'Successful idle record and no working indicator', done && await until(async () => !await g.working.isVisible() && g.session().idle_outcome === 'succeeded'), String(g.session().idle_outcome))
}))

test('T1831 OpenCode prompts and stop', () => live('tools', async g => {
    for (const name of ['question', 'permission']) {
        const ask = name === 'question'
        await g.send(name)
        const shown = await until(async () => (await g.screen()).includes(ask ? question : 'Permission required'))
        await delay(500)
        const snap = await g.capture(name)
        const card = g.chat.getByTestId('chat-prompt-card')
        const option = card.getByTestId('chat-prompt-option').filter({ hasText: ask ? /Blue/ : /allow once/i }).first()
        const found = await until(() => option.isVisible(), 1200)
        g.score(name, name, 'Recognize an active input request', shown && snap.waiting, 'waiting=' + snap.waiting)
        if (found) await option.click()
        else if (shown && snap.text.includes(ask ? '1. Blue' : 'Allow once')) await g.key('\r')
        const received = await g.visibleAnswer(name)
        const tool = g.rows().flatMap(r => r.parts).find(p => p.name === (ask ? 'question' : 'shell'))
        const recorded = !!tool?.state?.content?.some(p => p.text?.includes(ask ? 'Blue' : sample))
        g.score(name + '-answer', ask ? 'Blue' : 'Allow once', 'Chat choice recorded by OpenCode', found && received && recorded, 'option=' + found + ', result=' + recorded)
        await g.capture(name + '-answered')
        await until(async () => !await card.isVisible() && (await g.output()).session.state === 'idle' && !await g.working.isVisible())
        if (!ask) {
            const block = g.chat.getByTestId('chat-work-block').last()
            const toggle = block.locator('.chat-work-head')
            if (await toggle.isVisible() && !await block.getByTestId('chat-tool').first().isVisible()) await toggle.click()
            const row = block.getByTestId('chat-tool').first()
            g.score('tool', 'printf ' + sample, 'Chat shows the recorded shell command', recorded && await row.isVisible() && (await row.innerText()).includes(sample), 'visible=' + await row.isVisible())
        }
    }
    await until(async () => (await g.output()).session.state === 'idle')
    const restored = (screen: string) => /┃\s+stop\s*\n\s*┃\s*\n\s*┃\s+Build/.test(screen)
    const running = () => until(async () => g.count('stop') === 1 && (await g.screen()).includes('esc interrupt'))
    await g.key('stop')
    await g.key('\r')
    if (!await running()) throw new Error('No native turn to interrupt')
    await g.key('\x1b')
    await g.capture('first-escape')
    await g.key('\x1b')
    if (!await until(async () => restored(await g.screen()))) throw new Error('No native draft after two escapes')
    await g.capture('native-stop')
    const reference = { count: g.count('stop'), outcome: g.session().idle_outcome }
    await g.key('\x15')
    await until(async () => !await g.working.isVisible() && (await g.output()).session.state === 'idle')
    await g.send('stop')
    const active = await running()
    await g.capture('before-stop')
    const stop = g.chat.getByTestId('chat-stop')
    const clicked = active && await until(() => stop.isVisible())
    if (clicked) await stop.click()
    const matched = await until(async () => !(await g.screen()).includes('esc interrupt') &&
        g.count('stop') === reference.count && g.session().idle_outcome === reference.outcome)
    const quiet = await until(async () => !await g.working.isVisible() && (await g.output()).session.state === 'idle')
    const snap = await g.capture('stopped')
    g.score('stop', 'Stop during delayed answer', 'Matches two native escapes in SQLite and terminal', clicked && matched, 'clicked=' + clicked + ', rows=' + g.count('stop') + ', previous outcome=' + reference.outcome)
    const draft = restored(snap.text) || await g.composer.inputValue() === 'stop'
    g.score('stopped', 'after Stop', 'Idle, no failure, draft restored', clicked && quiet && draft && !await g.chat.getByTestId('chat-api-error').isVisible(), snap.state + ', draft=' + draft)
}))

test('T1832 OpenCode retry and error', () => live('retry', async g => {
    await g.send('retry')
    // Capture the matching frame itself. A second read can race the 429 countdown.
    const banner = /Retrying in [^·]+·\s+attempt (\d+)\s+·\s+(Gold rate limit)/i
    let frame = ''
    await until(async () => {
        frame = (await g.capture('retry')).text
        return banner.test(frame)
    }, 8000)
    const retry = banner.exec(frame)
    const indicator = g.chat.getByTestId('chat-retrying')
    const shown = !!retry && await until(async () => await indicator.isVisible() &&
        (await indicator.allTextContents()).some(text => text.includes('Retrying ' + retry[1] + ' — ' + retry[2])), 2000)
    g.score('retry', 'retry / 429', 'Chat identifies retry while waiting', shown, 'native attempt=' + retry?.[1] + ', matching indicator=' + shown)
    const resumed = await g.visibleAnswer('retry', 8000)
    g.score('recover', '429 then success', 'One user row and successful answer after retry', resumed && g.count('retry') === 1, 'reply=' + resumed)
    await until(async () => (await g.output()).session.state === 'idle')
    await g.send('error')
    const failed = await until(() => g.session().idle_outcome === 'failed')
    await until(async () => !await g.working.isVisible() && (await g.output()).session.state === 'idle')
    const error = await g.capture('error')
    const alerted = await g.chat.getByText('Turn failed', { exact: false }).first().isVisible()
    g.score('error', 'error / 400', 'One submission, failure shown and work ends', error.state === 'idle' && failed && g.count('error') === 1 && alerted && !await g.working.isVisible(), 'failure=' + alerted + ', rows=' + g.count('error') + ', state=' + error.state)
}))

test('T1833 OpenCode skills and models', () => live('menu', async g => {
    await g.key('unsent-draft')
    await g.capture('draft')
    await g.send('do-not-submit')
    const warning = await until(() => g.chat.getByTestId('chat-composer-note').isVisible(), 2500)
    const protectedDraft = await g.capture('protected')
    g.score('draft', 'unsent-draft + Chat do-not-submit', 'Warn without submitting or replacing the draft', warning && protectedDraft.text.includes('unsent-draft') && !protectedDraft.text.includes('do-not-submit') && g.rows().filter(r => r.type === 'user').length === 1, 'warning=' + warning)
    await g.composer.fill('')
    await g.key('\x15')
    await g.page.getByTestId('view-toggle-terminal').click()
    await g.key('@gold', 450)
    const at = await g.capture('at')
    await g.key('\r', 400)
    const picked = await g.capture('at-picked')
    g.score('at', '@gold + Enter', 'Terminal suggests skill and inserts @name', at.text.includes('@' + skill) && picked.text.includes('@' + skill) && !picked.text.includes('Gold test skill'), 'inserted=' + picked.text.includes('@' + skill))
    await g.key('\x15')
    await g.key('/skills')
    await g.key('\r', 400)
    const list = await g.capture('skills')
    await g.key(skill, 350)
    await g.key('\r', 400)
    const chosen = await g.capture('skill-picked')
    g.score('skills', '/skills + Enter + gold-probe + Enter', 'Terminal lists and inserts the selected skill', list.text.includes('Gold test skill') && chosen.text.includes('@' + skill), 'inserted=' + chosen.text.includes('@' + skill))
    await g.key('\x15')
    await g.key('/' + skill, 400)
    const invalid = await g.capture('invalid')
    g.score('invalid', '/' + skill, 'Terminal reports no matching command', invalid.text.includes('No matching commands'), 'no match=' + invalid.text.includes('No matching commands'))
    await g.key('\x15')
    await g.key('/models')
    await g.key('\r', 400)
    await g.key('beta')
    await g.key('\r', 400)
    if ((await g.screen()).includes('Select variant')) await g.key('\r')
    const model = await g.capture('model')
    await g.page.getByTestId('view-toggle-chat').click()
    await g.send('model-check')
    const visible = await g.visibleAnswer('model-check')
    const saved = g.rows().filter(r => r.model).at(-1)?.model
    const chip = g.chat.getByTestId('chat-model-chip')
    const reflects = await until(async () => (await chip.innerText()).toLowerCase().includes('beta'), 2000)
    g.score('model', '/models → Beta → model-check', 'Next assistant row and Chat model label both change to Beta', visible && model.text.includes('Beta Gold') && saved === 'beta' && reflects, 'record=' + saved + ', chip=' + await chip.innerText())
    const users = g.rows().filter(row => row.type === 'user').length
    await g.composer.fill('/')
    const row = g.chat.getByTestId('chat-complete-row').filter({ hasText: skill }).first()
    const offered = await until(() => row.isVisible(), 1800)
    if (offered) await row.click()
    if (offered) await delay(350)
    const inserted = (await g.composer.inputValue()).trim() === '@' + skill
    g.score('slash', 'Chat / → ' + skill, 'Offer native skill and insert @name without submitting', offered && inserted && g.rows().filter(row => row.type === 'user').length === users, 'listed=' + offered + ', inserted=' + inserted)
}))

test('T1834 OpenCode control and restart', () => live('control', async g => {
    const text = 'clim-message'
    const sending = g.clim('send', text)
    const accepted = await until(() => g.count(text) > 0)
    await until(async () => (await g.screen()).includes('esc interrupt'), 1500)
    const before = await g.capture('before-wait')
    const waited = await g.clim('wait', '--timeout', '7')
    const after = await g.capture('after-wait')
    const end = g.rows().at(-1)
    const send = await sending
    g.score('send', 'clim send ' + text, 'Success with exactly one matching user row', send.ok && accepted && g.count(text) === 1, 'ok=' + send.ok + ', rows=' + g.count(text))
    g.score('wait', 'clim wait', 'Starts busy and returns after the recorded answer', before.state === 'busy' && before.text.includes('esc interrupt') && waited.ok && end?.outcome === 'succeeded' && after.text.includes(reply(text)), before.state + ' → ' + after.state + ', ok=' + waited.ok)
    const read = await g.clim('read')
    g.score('read', 'clim read', 'Screen includes prompt and OpenCode reply', read.ok && read.stdout.includes(text) && read.stdout.includes(reply(text)) && after.text.includes(reply(text)), 'reply=' + read.stdout.includes(reply(text)))
    const turns = await g.clim('turns')
    const texts = g.rows().flatMap(r => r.type === 'user' ? [r.text!] : r.parts.map(p => p.text!))
    g.score('turns', 'clim turns', 'Both pairs of messages match SQLite in order', turns.ok && texts.length === 4 && texts.every((t, i) => turns.stdout.includes(t) && (!i || turns.stdout.indexOf(t) > turns.stdout.indexOf(texts[i - 1]))), 'matches=' + texts.filter(t => turns.stdout.includes(t)).length)
    const previous = g.saved().cliSessionId
    await g.restart()
    const restored = await g.capture('restored')
    await g.send('after-restart')
    const continued = await g.visibleAnswer('after-restart')
    g.score('restart', 'relaunch + after-restart', 'Old history and new reply in the same saved conversation', previous === g.id && g.saved().cliSessionId === previous && restored.text.includes(reply(text)) && continued && g.count('after-restart') === 1, 'continued=' + continued)
}))
