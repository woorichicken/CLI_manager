// Runs one part of the unit specs on CI: node scripts/ci-units.cjs <part> <parts> [--list]
// Every *-unit.spec.ts is included unless tests/ci-units.json names it under `skip`,
// so a new unit spec runs without being added anywhere. A spec it could not run stops every part.
const { execFileSync, spawnSync } = require('child_process')
const path = require('path')
const { skip, seconds } = require('../tests/ci-units.json')

const SECONDS_IF_UNKNOWN = 1
const SUFFIX = '-unit.spec.ts'
const TEST_DIR = 'tests/terminal/' // testDir in playwright.config.ts
const stop = message => {
    console.error(message)
    process.exit(2)
}

const [part, parts] = process.argv.slice(2, 4).map(Number)
if (!Number.isInteger(part) || !Number.isInteger(parts) || part < 1 || part > parts) {
    stop('usage: node scripts/ci-units.cjs <part> <parts> [--list]')
}

const nameOf = file => path.basename(file).slice(0, -SUFFIX.length)
const files = execFileSync('git', ['ls-files', '-z', `*${SUFFIX}`], { encoding: 'utf8' }).split('\0').filter(Boolean)
const outside = files.filter(file => !file.startsWith(TEST_DIR))
if (outside.length) stop(`Playwright only collects ${TEST_DIR}: ${outside.join(', ')}`)
const names = new Set(files.map(nameOf))
const repeated = files.filter((file, i) => files.findIndex(other => nameOf(other) === nameOf(file)) !== i)
if (repeated.length) stop(`Another unit spec already has this file name: ${repeated.join(', ')}`)
const skipped = Object.values(skip).flat()
const gone = [...skipped, ...Object.keys(seconds)].filter(name => !names.has(name))
if (gone.length) stop(`tests/ci-units.json names specs that do not exist: ${gone.join(', ')}`)

const cost = file => seconds[nameOf(file)] ?? SECONDS_IF_UNKNOWN
const shares = Array.from({ length: parts }, () => ({ total: 0, files: [] }))
for (const file of files.filter(f => !skipped.includes(nameOf(f))).sort((a, b) => cost(b) - cost(a) || a.localeCompare(b))) {
    const lightest = shares.reduce((least, share) => share.total < least.total ? share : least)
    lightest.total += cost(file)
    lightest.files.push(file)
}

const mine = shares[part - 1]
console.log(`Part ${part} of ${parts}: ${mine.files.length} files, about ${mine.total}s of tests. ${skipped.length} files are skipped on Ubuntu.`)
if (process.argv.includes('--list')) {
    console.log(mine.files.join('\n'))
    process.exit(0)
}
// Without a filter Playwright runs every spec, and it reads each filter as a regular expression.
if (!mine.files.length) stop(`Part ${part} has no specs. Use fewer parts.`)
const filters = mine.files.map(file => `/${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
const run = spawnSync(process.execPath, [require.resolve('@playwright/test/cli'), 'test', '--workers=2', ...filters], { stdio: 'inherit' })
process.exit(run.status ?? 1)
