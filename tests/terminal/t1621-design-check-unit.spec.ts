import { expect, test } from '@playwright/test'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const prefix = 'src/renderer/src/'
const root = path.resolve(__dirname, '../..')
const { measure, counts } = require('../../scripts/design-check.cjs')

function designFixture(cwd: string) {
    fs.mkdirSync(path.join(cwd, 'scripts'), { recursive: true })
    for (const file of ['prepublish-check.cjs', 'design-check.cjs', 'release.cjs', 'app-chips.cjs']) {
        fs.copyFileSync(path.join(root, 'scripts', file), path.join(cwd, 'scripts', file))
    }
    fs.mkdirSync(path.join(cwd, prefix), { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd })
    return (...args: string[]) => spawnSync(process.execPath, args, {
        cwd, encoding: 'utf8', env: { ...process.env, NODE_PATH: path.join(root, 'node_modules') }
    })
}

test('T1621 the publish gate rejects a new switch even if one disappeared from another file', async ({}, info) => {
    const cwd = info.outputPath('fixture')
    const run = designFixture(cwd)
    fs.writeFileSync(path.join(cwd, 'scripts/design-baseline.json'), JSON.stringify({
        'Old.tsx': { switch: 1 }, 'New.tsx': { button: 1 }
    }))
    const screen = path.join(cwd, prefix, 'New.tsx')
    fs.writeFileSync(screen, 'export const example = (\n    <button role="switch" aria-checked={true} />\n)')
    execFileSync('git', ['add', 'src'], { cwd })
    const check = (...args: string[]) => run('scripts/prepublish-check.cjs', ...args)
    const release = () => run('-e', `
        const r = require('./scripts/release.cjs')
        r.checkRepoHygiene()
        process.exitCode = r.hasFailed() ? 1 : 0
    `)
    const bad = check()
    expect(bad.status, bad.stderr).toBe(1)
    expect(bad.stdout).toContain('FAIL  [design] switch 0 → 1. Use Switch')
    expect(bad.stdout).toContain(prefix + 'New.tsx:2')
    expect(bad.stdout).toContain('Lower switch in scripts/design-baseline.json from 1 to 0')
    expect(bad.stdout).toContain('Lower button in scripts/design-baseline.json from 1 to 0')
    await info.attach('planted switch', { body: bad.stdout, contentType: 'text/plain' })

    const typo = check('--exclude=desgin')
    expect(typo.status).toBe(1)
    expect(typo.stderr).toContain('Unknown check(s): desgin')
    const allowed = release()
    expect(allowed.status, allowed.stderr).toBe(0)
    expect(allowed.stdout).toContain('PASS  prepublish-check')
    fs.appendFileSync(screen, `\nconst API_KEY = "${'x'.repeat(32)}"\n`)
    const blocked = release()
    expect(blocked.status, blocked.stderr).toBe(1)
    expect(blocked.stdout).toContain('FAIL  prepublish-check failed')
    expect(check('--exclude=design').stdout).toContain('FAIL  [secrets]')

    fs.writeFileSync(screen, 'export const example = <Switch checked />')
    const baseline = path.join(cwd, 'scripts/design-baseline.json')
    fs.writeFileSync(baseline, JSON.stringify({ 'New.tsx': { button: 1 } }))
    const stale = check('--only=design')
    expect(stale.status, stale.stdout).toBe(1)
    expect(stale.stdout).toContain('FAIL  [design] Lower button in scripts/design-baseline.json from 1 to 0')
    expect(stale.stdout).toContain(prefix + 'New.tsx')
    fs.writeFileSync(baseline, '{}')
    const good = check('--only=design')
    expect(good.status, good.stderr).toBe(0)
    expect(good.stdout).toContain('PASS — 0 failure(s), 0 warning(s)')
})

const buttonLines = (source: string) => measure([prefix + 'ScopeProbe.tsx'], () => source)['ScopeProbe.tsx']?.button ?? []

test('T1621 a shorthand class property uses its value binding and respects shadowing', () => {
    const source = [
        "const action = 'border text-xs'",
        'const style = { action }',
        'const Example = () => <button className={style.action}>Edit</button>',
        'function Parameter(action: string) { const style = { action }; return <button className={style.action} /> }',
        'function Dynamic() { const action = getStyle(); const style = { action }; return <button className={style.action} /> }',
        'const unknown = { missing }',
        'const Other = () => <button className={unknown.missing} />'
    ]
    expect(buttonLines(source.join('\n'))).toEqual([3])
})

test('T1621 unreadable tracked files warn once each but a deleted file still fails with a stale count', async ({}, info) => {
    const cwd = info.outputPath('fixture')
    const run = designFixture(cwd)
    const check = () => run('scripts/prepublish-check.cjs', '--only=design')
    const baseline = { 'Large.tsx': { button: 1, font: 1 }, 'Missing.tsx': { button: 1 }, 'Binary.css': { background: 1 } }
    fs.writeFileSync(path.join(cwd, 'scripts/design-baseline.json'), JSON.stringify(baseline))
    fs.writeFileSync(path.join(cwd, prefix, 'Large.tsx'), ' '.repeat(2 * 1024 * 1024 + 1))
    fs.writeFileSync(path.join(cwd, prefix, 'Missing.tsx'), '<button className="border text-xs" />')
    fs.writeFileSync(path.join(cwd, prefix, 'Binary.css'), Buffer.from([0, 1]))
    execFileSync('git', ['add', 'src', 'scripts/design-baseline.json'], { cwd })
    fs.unlinkSync(path.join(cwd, prefix, 'Missing.tsx'))
    const skipped = check()
    expect(skipped.status, skipped.stdout + skipped.stderr).toBe(0)
    const warnings = skipped.stdout.split('\n').filter(line => line.includes('WARN  [design]'))
    expect(warnings).toHaveLength(3)
    for (const file of Object.keys(baseline)) expect(warnings.filter(line => line.includes(prefix + file))).toHaveLength(1)

    execFileSync('git', ['add', '-u', prefix + 'Missing.tsx'], { cwd })
    const deleted = check()
    expect(deleted.status, deleted.stdout).toBe(1)
    expect(deleted.stdout).toContain('FAIL  [design] Lower button in scripts/design-baseline.json from 1 to 0')
    expect(deleted.stdout).toContain(prefix + 'Missing.tsx')
    expect(deleted.stdout).toContain('1 failure(s), 2 warning(s)')

    execFileSync('git', ['rm', '-r', '--cached', 'src'], { cwd })
    const empty = check()
    expect(empty.status, empty.stdout).toBe(1)
    expect(empty.stdout).toContain('4 failure(s), 0 warning(s)')
})

test('T1621 a sibling component can neither hide a button nor turn a plain one into a violation', () => {
    const existing = "function Existing() { const action = 'border text-xs'; return <button className={action}>Edit</button> }"
    const added = "function Added() { const action = 'text-sm'; return <button className={action}>Edit</button> }"
    expect.soft(buttonLines(existing + '\n' + added)).toEqual([1])
    expect.soft(buttonLines(added + '\n' + existing)).toEqual([2])
})

test('T1621 blocks, nested components and arrow functions use the nearest binding, including non-literals and parameters', () => {
    const source = [
        "const action = 'border text-xs'",
        'const FileButton = () => <button className={action} />',
        'function Outer() {',
        "    const action = 'text-sm'",
        '    const Inner = () => <button className={action} />',
        '    if (enabled) {',
        "        const action = 'border h-7'",
        '        return <button className={`inline ${action}`} />',
        '    }',
        '    return <button className={action} />',
        '}',
        'function Dynamic() { const action = getStyle(); return <button className={action} /> }',
        'function Parameter(action: string) { return <button className={action} /> }',
        'const Arrow = (action: string) => <button className={action} />',
        'const Nested = ({ action }) => () => <button className={action} />'
    ]
    expect(buttonLines(source.join('\n'))).toEqual([2, 8])
})

test('T1621 counts raw controls and literal sizes and backgrounds in TSX and CSS, outside content and shared parts', () => {
    const view = `
        const action = 'rounded border border-white/10 text-xs px-2'
        const screen = <>
            <button className={action}>Edit</button>
            <button className={action} aria-label="Copy folder" />
            <button className="w-11 h-6 rounded-full"><span className="translate-x-6" /></button>
            <button role="radio" aria-checked className="rounded-full w-4 h-4" />
            <input placeholder="Find jobs" />
            <input placeholder="Name" />
            <div className="text-[11px] bg-[#121216]" style={{ background: 'rgb(0 0 0)', fontSize: 14 }} />
            <Button className="text-ds-control bg-ds-fill">Copy</Button>
            <FindField label="Find" /><CopyButton label="name" /><Switch checked />
        </>
    `
    const files = ['Screen.tsx', 'phone/View.tsx', 'components/ui/Button.tsx', 'design/InterfaceGallery.tsx',
        'components/TerminalView.tsx', 'components/FullscreenTerminalView.tsx', 'components/HtmlDoc/View.tsx',
        'components/ChatView/markdown/Markdown.tsx', 'components/FilePreview.tsx', 'screen.css']
    const css = `
        .xterm-viewport { background: #000 }
        .chat-md h2 { font-size: 1.2em }
        .title { background-color: #333; font-size: 13px }
        .label { background: var(--ds-page); font-size: var(--ds-label) }
    `
    const result = measure(files.map(file => prefix + file), (file: string) => file.endsWith('.css') ? css : view)
    expect(counts(result)).toEqual({
        'Screen.tsx': { button: 1, copy: 1, switch: 1, find: 1, font: 2, background: 2 },
        'screen.css': { font: 1, background: 1 }
    })
})
