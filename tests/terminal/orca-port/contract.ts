// Orca tests ported for group `contract` — what one protocol number promises (protocol.ts).
// Source: github.com/stablyai/orca @04039cd (MIT, Copyright (c) 2026 Lovecast Inc.) —
//   src/main/daemon/protocol/daemon-protocol-bump.test.ts (1 of 5 applies: «a relay capability ships only with a
//   daemon protocol bump»; the other four are about Orca's relay, tool front and build compatibility file — n/a)
// Orca freezes, per protocol version, the capabilities a daemon of that version serves, so a capability cannot ship
// without a bump. Ours freezes the message set of each protocol number: decision 0023 «bump PTY_DAEMON_PROTOCOL
// whenever a message changes shape or meaning». The table is read from protocol.ts's own source (the types do not
// exist at run time), so adding a message kind or a field without a new row here fails.
import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { PTY_DAEMON_PROTOCOL, socketFileName } from '../../../src/main/ptyDaemon/protocol'
import { REPO_ROOT } from '../helpers'

type Shape = Record<string, string[]>

/**
 * What each protocol number ships: message kind → field names (`?` = optional), plus the two records a reply nests.
 * Protocol 1 is the set of this branch, including `attach.title` (cross review R4, added before protocol 1 shipped).
 * A new row goes with a new PTY_DAEMON_PROTOCOL; an old row is never edited.
 */
const FROZEN: Record<number, { client: Shape; daemon: Shape; attach: string[]; terminalInfo: string[] }> = {
    1: {
        client: {
            hello: ['protocol', 'token'],
            spawn: ['args', 'cols', 'cwd', 'env', 'file', 'history?', 'id', 'rid', 'rows'],
            attach: ['id', 'rid'],
            attached: ['id'],
            input: ['data', 'id'],
            resize: ['cols', 'id', 'rows'],
            clear: ['id'],
            kill: ['id'],
            list: ['rid'],
            shutdown: []
        },
        daemon: {
            hello: ['error?', 'generation', 'ok', 'pid', 'protocol'],
            reply: ['attach?', 'error?', 'ok', 'pid?', 'rid', 'terminals?'],
            output: ['data', 'id'],
            exit: ['exitCode', 'id', 'signal?'],
            saved: ['id', 'rows']
        },
        attach: ['cols', 'exited', 'pid', 'rows', 'snapshot', 'title?'],
        terminalInfo: ['cols', 'exited', 'id', 'pid', 'rows']
    },
    // 2026-12-07, Orca design: every spawn an incarnation `gen` (Orca incarnationId), fenced input/resize/clear/kill,
    // and `gap` for keep-tail.
    2: {
        client: {
            hello: ['protocol', 'token'],
            spawn: ['args', 'cols', 'cwd', 'env', 'file', 'gen?', 'history?', 'id', 'rid', 'rows'],
            attach: ['id', 'rid'],
            attached: ['id'],
            input: ['data', 'gen?', 'id'],
            resize: ['cols', 'gen?', 'id', 'rows'],
            clear: ['gen?', 'id'],
            kill: ['gen?', 'id'],
            list: ['rid'],
            shutdown: []
        },
        daemon: {
            hello: ['error?', 'generation', 'ok', 'pid', 'protocol'],
            reply: ['attach?', 'error?', 'ok', 'pid?', 'rid', 'terminals?'],
            output: ['data', 'gen', 'id'],
            exit: ['exitCode', 'gen?', 'id', 'signal?'],
            saved: ['gen', 'id', 'rows'],
            gap: ['dropped', 'gen', 'id']
        },
        attach: ['cols', 'exited', 'gen', 'pid', 'rows', 'snapshot', 'title?'],
        terminalInfo: ['cols', 'exited', 'gen', 'id', 'pid', 'rows']
    },
    3: {
        client: {
            // `peer?` (decision 0024): the bridge marks a client on another Mac; an older daemon ignores it.
            hello: ['peer?', 'protocol', 'token'],
            // `meta?` and shutdown's `keepForeign?` added without a bump (decision 0024): announced in the hello's
            // `features`, so a client asks for them only from a daemon that has them; an older daemon ignores them.
            spawn: ['args', 'cols', 'cwd', 'env', 'file', 'gen?', 'history?', 'id', 'meta?', 'rid', 'rows'],
            attach: ['id', 'rid'],
            attached: ['gen?', 'id'],
            input: ['data', 'gen?', 'id'],
            resize: ['cols', 'gen?', 'id', 'rows'],
            clear: ['gen?', 'id'],
            kill: ['gen?', 'id'],
            list: ['rid'],
            shutdown: ['keepForeign?', 'rid'],
            // feature `foreign` (decision 0024): let go of one pty, leave it running
            detach: ['gen?', 'id'],
            // feature `handoff` (decision 0023, stage 2): sent only to a daemon that has it
            'handoff-check': ['appVersion', 'entry', 'execPath', 'rid'],
            handoff: ['rid']
        },
        daemon: {
            // `appVersion?` (stage 2): whose code it runs; a client that does not know it ignores it.
            // `features?` (decision 0024): what this daemon can do beyond protocol 3; only on an accepted hello.
            hello: ['appVersion?', 'error?', 'features?', 'generation', 'ok', 'pid', 'protocol'],
            reply: ['attach?', 'error?', 'ok', 'pid?', 'rid', 'terminals?'],
            output: ['data', 'gen', 'id'],
            exit: ['exitCode', 'gen?', 'id', 'signal?'],
            saved: ['gen', 'id', 'rows'],
            gap: ['dropped', 'gen', 'id'],
            // Added without a bump (followup8 #6, like #9's optional exitedAt): a client of protocol 3 that does not know
            // it ignores it, and one that does never needs it from an older daemon. A bump would strand every running
            // daemon and its shells (QA-01).
            size: ['cols', 'gen', 'id', 'rows']
        },
        // `remote?` added without a bump (QA-07): an optional field an older client ignores.
        // `damage?` the same way, announced as feature `copy-damage`: a client that does not know it does not read it.
        attach: ['cols', 'damage?', 'exited', 'gen', 'pid', 'remote?', 'rows', 'snapshot', 'title?'],
        // `meta?` (decision 0024): where a pty came from; absent for the host's own ptys and from older daemons.
        terminalInfo: ['cols', 'exited', 'gen', 'id', 'hostOwn?', 'meta?', 'pid', 'rows']
    }
}

function stripComments(text: string): string {
    return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

/** The `{ … }` blocks at the top level of `text`. */
function topLevelBlocks(text: string): string[] {
    const blocks: string[] = []
    let depth = 0
    let from = -1
    for (let i = 0; i < text.length; i++) {
        if (text[i] === '{') {
            if (depth === 0) from = i
            depth++
        } else if (text[i] === '}') {
            depth--
            if (depth === 0) blocks.push(text.slice(from + 1, i))
        }
    }
    return blocks
}

/** Field names at the top level of one block, `name?` when optional. Nested `{ … }` types are skipped. */
function fieldsOf(block: string): Map<string, boolean> {
    let flat = block
    while (/\{[^{}]*\}/.test(flat)) flat = flat.replace(/\{[^{}]*\}/g, 'X')
    const fields = new Map<string, boolean>()
    for (const m of flat.matchAll(/(\w+)(\?)?\s*:/g)) fields.set(m[1], Boolean(m[2]))
    return fields
}

function section(source: string, head: string): string {
    const start = source.indexOf(head)
    if (start < 0) throw new Error(`${head} not found in protocol.ts`)
    const rest = source.slice(start + head.length)
    const end = rest.search(/\nexport /)
    return stripComments(end < 0 ? rest : rest.slice(0, end))
}

/** A union of `{ t: 'kind'; … }` members → kind → fields. A kind with several members: required only if in all. */
function unionShape(source: string, typeName: string): Shape {
    const byKind = new Map<string, Array<Map<string, boolean>>>()
    for (const text of topLevelBlocks(section(source, `export type ${typeName} =`))) {
        // The kind is the literal of `t`, read from the member text itself.
        const kind = /\bt\s*:\s*'([\w-]+)'/.exec(text)?.[1]
        if (!kind) throw new Error(`a ${typeName} member without a literal t: ${text}`)
        const list = byKind.get(kind) ?? []
        list.push(fieldsOf(text))
        byKind.set(kind, list)
    }
    const shape: Shape = {}
    for (const [kind, list] of byKind) {
        const names = new Set(list.flatMap((f) => [...f.keys()]))
        names.delete('t')
        shape[kind] = [...names]
            .map((name) => (list.every((f) => f.has(name) && !f.get(name)) ? name : `${name}?`))
            .sort()
    }
    return shape
}

function interfaceShape(source: string, name: string): string[] {
    const [body] = topLevelBlocks(section(source, `export interface ${name}`))
    return [...fieldsOf(body)].map(([field, optional]) => (optional ? `${field}?` : field)).sort()
}

test.describe('orca protocol/daemon-protocol-bump.test.ts', () => {
    test('a relay capability ships only with a daemon protocol bump', () => {
        const source = fs.readFileSync(path.join(REPO_ROOT, 'src/main/ptyDaemon/protocol.ts'), 'utf8')
        const row = FROZEN[PTY_DAEMON_PROTOCOL]
        expect(row, `no frozen row for protocol ${PTY_DAEMON_PROTOCOL}: add one with the new message set`).toBeTruthy()
        const sorted = (shape: Shape): Shape =>
            Object.fromEntries(Object.keys(shape).sort().map((k): [string, string[]] => [k, [...shape[k]].sort()]))
        expect(sorted(unionShape(source, 'ClientMessage')), 'client → daemon messages of this protocol').toEqual(sorted(row.client))
        expect(sorted(unionShape(source, 'DaemonMessage')), 'daemon → client messages of this protocol').toEqual(sorted(row.daemon))
        expect(interfaceShape(source, 'PtyDaemonAttach'), 'the attach answer').toEqual([...row.attach].sort())
        expect(interfaceShape(source, 'PtyDaemonTerminalInfo'), 'a listed terminal').toEqual([...row.terminalInfo].sort())
        // The endpoint carries the number, so daemons of two protocols never share it.
        expect(socketFileName()).toBe(`v${PTY_DAEMON_PROTOCOL}.sock`)
    })
})
