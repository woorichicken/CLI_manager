import { test } from '@playwright/test'
import { spawnSync } from 'child_process'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { shQuote } from '../../../src/shared/remoteSession'
import { sandbox } from './fake-ssh-host'

// pipe-pane and terminal job control need a real tmux. Keep its sockets inside the fake host.
export function sentProjectHost() {
    const tmux = spawnSync('/bin/sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).stdout.trim()
    test.skip(!tmux, 'Requires tmux')
    const box = sandbox({ tmux: false })
    const wrapper = join(box.bin, 'tmux')
    writeFileSync(wrapper, `#!/bin/sh
export TMUX_TMPDIR=${shQuote(box.root)} SHELL=/bin/bash
exec ${shQuote(tmux)} -u "$@"
`, { mode: 0o755 })
    return { ...box, stop: () => spawnSync(wrapper, ['-L', 'climanager', 'kill-server']) }
}
