#!/usr/bin/env node
// Fake ssh for T680 (scripts/update-hosts.cjs). Reads the step script on stdin, logs
// { argv, step, script } as one JSON line to $FAKE_SSH_LOG, and answers from $FAKE_SSH_SCENARIO:
//   { "<destination>": { "<step>": [ { "stdout": "...", "status": 0 }, ... ] } }
// Each call of a step takes the next answer; the last answer repeats.
const fs = require('fs')

const argv = process.argv.slice(2)
const destination = argv[argv.indexOf('--') + 1]
const script = fs.readFileSync(0, 'utf-8')
const step = (/^# step: (\w+)/m.exec(script) || [])[1] || '?'
fs.appendFileSync(process.env.FAKE_SSH_LOG, JSON.stringify({ argv, destination, step, script }) + '\n')

const scenario = JSON.parse(fs.readFileSync(process.env.FAKE_SSH_SCENARIO, 'utf-8'))
const answers = scenario[destination]?.[step] ?? [{ stdout: '', status: 255 }]
const countFile = `${process.env.FAKE_SSH_LOG}.${destination}.${step}`
const used = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, 'utf-8')) : 0
fs.writeFileSync(countFile, String(used + 1))
const answer = answers[Math.min(used, answers.length - 1)]
process.stdout.write(answer.stdout ?? '')
process.exit(answer.status ?? 0)
