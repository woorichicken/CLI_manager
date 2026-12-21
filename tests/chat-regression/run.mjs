import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const terminal = join(root, 'tests/terminal')
const manifest = join(root, 'docs/verification/chat-regression.json')
const routes = ['core', 'mac', 'phone', 'api', 'autocron', 'notice', 'manual']
const required = ['send', 'queue', 'stop', 'question', 'retry', 'recover', 'notice', 'composer', 'live-check']
const agents = ['claude', 'codex']

function check(ok, message) {
    if (!ok) throw new Error(message)
}

export function catalog(data = JSON.parse(readFileSync(manifest, 'utf8'))) {
    check(data.schema === 1, 'Unknown chat regression schema')
    const files = readdirSync(terminal)
    const specs = new Map()
    for (const layer of ['offline', 'app', 'live']) {
        check(data.layers[layer]?.length, 'Empty layer: ' + layer)
        for (const id of data.layers[layer]) {
            check(Number.isSafeInteger(id) && !specs.has(id), 'Invalid or duplicate test: ' + id)
            const matches = files.filter(file => file.startsWith('t' + id + '-') && file.endsWith('.spec.ts'))
            check(matches.length === 1, 'Expected exactly one file for T' + id)
            const file = matches[0]
            check((id === 521) === (layer === 'live'), 'Keep T521 isolated')
            check(layer !== 'offline' || file.endsWith('-unit.spec.ts'), 'Not a unit file: ' + file)
            specs.set(id, { file, layer })
        }
    }
    const seen = new Set()
    const used = new Set()
    for (const row of data.scenarios) {
        check(row.id && !seen.has(row.id) && row.expect?.trim(), 'Invalid scenario: ' + row.id)
        seen.add(row.id)
        check(Object.keys(row.routes).length, 'No routes: ' + row.id)
        for (const [route, ids] of Object.entries(row.routes)) {
            check(routes.includes(route) && ids.length, 'Invalid route: ' + route)
            for (const id of ids) {
                const spec = specs.get(id)
                check(spec && (route === 'manual') === (spec.layer === 'live'), 'Invalid route for T' + id)
                used.add(id)
            }
        }
    }
    for (const entry of required) check(seen.has(entry), 'Missing scenario: ' + entry)
    const send = data.scenarios.find(row => row.id === 'send')
    for (const route of routes.slice(0, -1)) check(send.routes[route], 'Missing send path: ' + route)
    for (const id of specs.keys()) check(used.has(id), 'Unmapped test: T' + id)
    for (const sample of data.samples) {
        const {agent, version, file, spec, directory = 'prompts'} = sample
        check(agents.includes(agent) && /^\d+\.\d+(?:\.\d+)?$/.test(version), 'Invalid sample version')
        check(basename(file) === file && /\.(txt|ans)$/.test(file) && /^[a-z0-9-]+$/.test(directory), 'Invalid sample: ' + file)
        check(specs.has(spec) && specs.get(spec).layer !== 'live', 'Missing replay: T' + spec)
        const path = join(terminal, 'fixtures', directory, file)
        check(statSync(path).size > 0, 'Empty sample: ' + file)
        const source = readFileSync(join(terminal, specs.get(spec).file), 'utf8')
        if (directory === 'prompts') {
            check(file.startsWith(agent + '-' + version + '-'), 'Wrong version: ' + file)
        } else {
            const banner = readFileSync(path, 'utf8').split('\n').slice(0, 5).join(' ')
            check(directory.startsWith(agent + '-') && banner.includes('(v' + version + ')'), 'Wrong banner: ' + file)
        }
        check(source.includes(directory) && source.includes(file), 'Missing sample reference: ' + file)
    }
    for (const name of agents) check(data.samples.some(s => s.agent === name), 'Missing samples for ' + name)
    return { ...data, specs }
}

export function select(data, layer, scenario) {
    check(['offline', 'app', 'all'].includes(layer), 'Choose offline, app or all')
    const row = scenario && data.scenarios.find(item => item.id === scenario)
    if (scenario) check(row, 'Unknown scenario: ' + scenario)
    const ids = row ? new Set(Object.values(row.routes).flat()) : null
    const selected = [...data.specs].filter(([id, spec]) =>
        spec.layer !== 'live' && (layer === 'all' || layer === spec.layer) && (!ids || ids.has(id)))
    check(selected.length, 'No automated tests for this selection')
    return selected.map(([, spec]) => spec.file)
}

export function result(report, files) {
    const stats = report.stats
    const seen = new Set()
    const failures = []
    function visit(suite) {
        for (const spec of suite.specs) {
            if (spec.tests.length) seen.add(basename(spec.file))
            if (!spec.ok || spec.tests.some(t => t.status !== 'expected')) failures.push(spec.file + ':' + spec.line)
        }
        for (const child of suite.suites ?? []) visit(child)
    }
    for (const suite of report.suites) visit(suite)
    const missing = files.filter(file => !seen.has(file))
    const ok = !missing.length && !failures.length && seen.size === files.length && !report.errors.length && stats.expected > 0 &&
        !stats.skipped && !stats.unexpected && !stats.flaky
    return {ok, missing, failures, stats}
}

function run(data, layer, scenario) {
    const files = select(data, layer, scenario)
    if (layer !== 'offline') check(existsSync(join(root, 'out/main/index.js')), 'Run pnpm build first')
    const cli = createRequire(import.meta.url).resolve('@playwright/test/cli')
    const filters = files.map(name => '/tests/terminal/' + name.replaceAll('.', '\\.') + '$')
    const env = {...process.env, REAL_CHAT: '0', PLAYWRIGHT_JSON_OUTPUT_FILE: '', PLAYWRIGHT_JSON_OUTPUT_NAME: ''}
    delete env.CLIMANAGER_TEST_APP_ROOT
    const child = spawnSync(process.execPath, [cli, 'test', ...filters, '--workers=1', '--retries=0', '--reporter=json'], {
        cwd: root, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit']
    })
    if (child.error) throw child.error
    check(child.stdout.trim().startsWith('{'), 'Missing Playwright report, status ' + child.status)
    const report = JSON.parse(child.stdout)
    const summary = result(report, files)
    console.log(JSON.stringify({layer, scenario, files:files.length, ...summary, exit:child.status}))
    if (child.status !== 0 || !summary.ok) {
        for (const error of report.errors) console.error(error.message)
        throw new Error('Incomplete or failed chat regression run')
    }
}

export function installed(read = name => spawnSync(name, ['--version'], {encoding:'utf8', timeout:10000})) {
    return Object.fromEntries(agents.map(name => {
        const probe = read(name)
        const version = probe.status === 0 && probe.stdout.match(/\b\d+\.\d+\.\d+\b/)?.[0]
        check(version, 'Could not read ' + name + ' --version')
        return [name, version]
    }))
}

export function onChange(previous, current, replay) {
    if (agents.every(name => previous?.[name] === current[name])) return previous
    replay()
    return current
}

export function coverage(data, versions) {
    return agents.map(agent => ({
        agent, version: versions[agent],
        exactSamples: data.samples.filter(s => s.agent === agent && s.version === versions[agent])
            .map(s => (s.directory ?? 'prompts') + '/' + s.file),
        live: 'not run'
    }))
}

async function main([mode = 'plan', scenario, ...extra]) {
    const data = catalog()
    check(!extra.length && (!scenario || ['offline', 'app', 'all'].includes(mode)), 'Unexpected arguments')
    if (mode === 'plan') {
        for (const row of data.scenarios) console.log(row.id, JSON.stringify(row.routes), row.expect)
        console.log(JSON.stringify(data.layers))
        return
    }
    if (mode === 'versions') return console.log(JSON.stringify(coverage(data, installed())))
    if (mode !== 'watch') return run(data, mode, scenario)
    let last
    do {
        const versions = installed()
        last = onChange(last, versions, () => {
            const updated = catalog()
            console.log(JSON.stringify(coverage(updated, versions)))
            run(updated, 'offline')
        })
        await delay(300_000)
    } while (true)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main(process.argv.slice(2)).catch(error => {
        console.error(error.message)
        process.exitCode = 1
    })
}
