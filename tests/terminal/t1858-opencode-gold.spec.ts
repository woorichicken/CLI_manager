import { test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { live, until, type Gold } from './opencode-gold/live'

test.skip(!process.env.GOLD_OUT, 'Opt in with the OpenCode gold runner')

const builtins = ['init', 'review', 'compact', 'models', 'new']
function prepare(g: Gold) {
    for (const word of builtins) {
        for (const suffix of ['worktree', 'project', 'help', 'settings', 'guide']) {
            const name = word + '-' + suffix
            const dir = join(g.env.HOME, '.claude/skills', name)
            mkdirSync(dir, { recursive: true })
            writeFileSync(join(dir, 'SKILL.md'), '---\nname: ' + name + '\ndescription: Gold test skill\n---\nSay hello.\n')
        }
    }
    for (const [root, name] of [[g.env.HOME + '/.config/opencode', 'goldglobal'], [g.project + '/.opencode', 'goldreview']]) {
        const dir = join(root, 'command')
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, name + '.md'), '---\ndescription: Gold command\n---\nReview $ARGUMENTS\n')
    }
    writeFileSync(join(g.project, 'notes.txt'), 'hello')
}
async function pick(g: Gold, query: string) {
    await g.composer.fill(query)
    const menu = g.chat.getByTestId('chat-complete-row').first()
    if (!await until(() => menu.isVisible(), 1000)) return ''
    await g.composer.press('Enter')
    await delay(150)
    return g.composer.inputValue()
}

async function clear(g: Gold) {
    await g.composer.fill('')
    await g.key('\x15')
    await until(async () => (await g.output()).session.state === 'idle', 1600)
}

test('T1858 OpenCode final mentions and commands', () => live('completion', async g => {
    for (const [name, text] of [['file', 'please read @notes.txt'], ['skill', 'use @gold-probe'], ['pick', '@gold-probe']]) {
        const start = g.rows().length
        const selected = name !== 'pick' || await pick(g, '/gold-p') === text + ' '
        if (name === 'pick') {
            if (selected) await g.composer.press('Enter')
        } else await g.send(text)
        await until(() => g.rows().length > start)
        await g.capture(name)
        const users = g.rows().slice(start).filter(r => r.type === 'user')
        g.score(name, name === 'pick' ? '/gold-p → Enter → Enter' : text,
            'Submit the final @word once with a terminating space',
            selected && users.length === 1 && users[0].text === text + ' ',
            'selected=' + selected + ', rows=' + users.length + ', exact=' + (users[0]?.text === text + ' '))
        await clear(g)
    }
    await g.key('/goldreview ')
    await g.key('\r')
    const native = await until(() => g.rows().some(r => r.type === 'user' && r.text === 'Review'))
    await g.capture('native')
    if (!native) throw new Error('Missing native command expansion')
    await clear(g)
    for (const name of ['goldreview', 'goldrev', 'goldglobal']) {
        const start = g.rows().length
        const text = '/' + name
        const selected = await pick(g, text)
        // Exercise the sender independently of the menu, including an unexpanded prefix.
        await g.composer.fill('')
        await g.clim('send', text)
        await until(() => g.rows().length > start, 1400)
        await g.capture(name)
        const users = g.rows().slice(start).filter(r => r.type === 'user')
        const choice = name === 'goldrev' ? '/goldreview ' : text + ' '
        g.score(name, text, 'Offer the command in Chat and expand the bare command once via clim as in Terminal',
            selected === choice && users.length === 1 && users[0].text === 'Review',
            'choice=' + selected.trim() + ', rows=' + users.length + ', expanded=' + (users[0]?.text === 'Review'))
        await clear(g)
    }
}, prepare))

test('T1858 OpenCode builtins in a home with many skills', () => live('builtins', async g => {
    for (const name of builtins) {
        const text = '/' + name
        const start = g.rows().length
        const selected = await pick(g, text)
        const matches = selected === text + ' '
        if (matches) await g.composer.press('Enter')
        const changed = () => g.rows().slice(start)
        const executed = matches && await until(async () => {
            if (name === 'models') return (await g.screen()).includes('Search models')
            if (name === 'new') return (await g.screen()).includes('Ask anything')
            if (name === 'compact') return changed().some(row => row.type === 'compaction')
            return changed().some(row => row.type === 'user' && row.text?.includes(name === 'init' ? 'AGENTS.md' : 'You are a code reviewer'))
        })
        await g.capture(name)
        g.score(name, text + ' → Enter → Enter', 'Select the exact / command ahead of related skills, then run it in OpenCode',
            executed && !changed().some(row => row.type === 'user' && row.text?.trim() === text),
            'choice=' + selected.trim() + ', executed=' + executed)
        if (name === 'models' && executed) {
            await g.key('\x1b')
            if (!await g.chat.isVisible()) await g.page.getByTestId('view-toggle-chat').click()
        }
        if (name !== 'new') await clear(g)
    }
}, prepare))
