import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { catalog, select, result, installed, onChange, coverage } from './run.mjs'

const manifest = () => JSON.parse(readFileSync(new URL('../../docs/verification/chat-regression.json', import.meta.url)))

test('a shared send check reaches every consumer but never selects live tests', () => {
    const data = catalog()
    const files = select(data, 'all', 'send')
    for (const id of [19, 74, 93, 130, 305, 508, 522, 545, 546]) assert.ok(files.includes(data.specs.get(id).file))
    assert.equal(new Set(files).size, files.length)
    assert.ok(select(data, 'all').every(file => !file.startsWith('t521-')))
    assert.throws(() => select(data, 'all', 'live-check'))
    assert.throws(() => select(data, 'app', 'typo'))
    assert.throws(() => select(data, 'live'))
})

test('reject misplaced, orphaned or missing tests and stale screen references', () => {
    for (const change of [
        data => data.layers.offline.push(521),
        data => data.layers.app.push(999999),
        data => data.layers.offline.push(494),
        data => delete data.scenarios[0].routes.api,
        data => data.scenarios[0].routes.api.push(521),
        data => data.samples[0].spec = 88,
        data => data.samples[0].file = '../sample',
        data => data.samples[0].version = '9.9.9'
    ]) {
        const data = manifest()
        change(data)
        assert.throws(() => catalog(data))
    }
})

test('report must contain all files, including nested suites, with no skipped or unstable results', () => {
    const file = 'test.spec.ts'
    const spec = {file, line:8, ok:true, tests:[{status:'expected'}]}
    const report = {errors:[], stats:{expected:1}, suites:[{specs:[], suites:[{specs:[spec]}]}]}
    assert.equal(result(report, [file]).ok, true)
    assert.equal(result(report, [file, 'missing.spec.ts']).ok, false)
    for (const key of ['skipped', 'flaky', 'unexpected']) {
        assert.equal(result({...report, stats:{expected:1, [key]:1}}, [file]).ok, false)
    }
    spec.tests[0].status = 'skipped'
    assert.deepEqual(result(report, [file]).failures, ['test.spec.ts:8'])
    assert.equal(result(report, [file]).ok, false)
})

test('only exact manifest versions have samples and none prove the live CLI', () => {
    const [claude, codex] = coverage(catalog(), {claude:'2.1.351', codex:'0.166.1'})
    assert.ok(claude.exactSamples.length > 0)
    assert.deepEqual(codex.exactSamples, [])
    assert.equal(claude.live, 'not run')
})

test('watch reacts to either version once, never advances on failed probes or failed replay', () => {
    const both = installed(name => ({status:0, stdout:name === 'claude' ? '2.1.351 (Claude Code)' : 'codex-cli 0.178.0'}))
    assert.deepEqual(both, {claude:'2.1.351', codex:'0.178.0'})
    assert.throws(() => installed(() => ({status:1})))
    assert.throws(() => installed(() => ({status:0, stdout:'unknown'})))
    let calls = 0
    const run = () => calls++
    let last = onChange(undefined, both, run)
    last = onChange(last, {...both}, run)
    assert.equal(calls, 1)
    const upgrade = {...both, codex:'0.179.0'}
    assert.throws(() => onChange(last, upgrade, () => { throw new Error('broken') }))
    last = onChange(last, upgrade, run)
    last = onChange(last, {...upgrade, claude:'2.1.352'}, run)
    assert.equal(calls, 3)
})
