import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { shQuote } from '../../../src/shared/remoteSession'

/**
 * A fake ssh host for remote-session tests (decision 0018): HOME, a bin folder with a fake `ssh` that
 * runs the remote command here the way sshd would (`$SHELL -c "<args joined>"`), a fake login shell,
 * and a fake `tmux` (unless left out) that records its arguments and runs the session's command.
 * Everything both fakes do is appended to `log`.
 */
export interface Sandbox {
    root: string
    home: string
    bin: string
    log: string
}

/** A fake host: HOME, a bin folder with a fake ssh (and tmux unless left out), and a log both write to. */
export function sandbox(options: { tmux?: boolean; sshFailures?: number } = {}): Sandbox {
    const root = mkdtempSync(join(tmpdir(), 't235-'))
    const home = join(root, 'home')
    const bin = join(root, 'bin')
    const log = join(root, 'log.txt')
    mkdirSync(home)
    mkdirSync(bin)
    writeFileSync(log, '')
    // sshd joins the arguments after the host with spaces and gives them to the user's shell with -c.
    writeFileSync(join(bin, 'ssh'), [
        '#!/bin/sh',
        `log=${shQuote(log)}`,
        `failures=${options.sshFailures ?? 0}`,
        `count_file=${shQuote(join(root, 'ssh-count'))}`,
        'n=$(cat "$count_file" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$count_file"',
        'while [ $# -gt 0 ]; do case "$1" in -t) shift ;; -o) shift 2 ;; *) break ;; esac; done',
        'host=$1; shift',
        'printf "ssh %s\\n" "$host" >> "$log"',
        '[ "$n" -le "$failures" ] && exit 255',
        `PATH=${shQuote(bin)}:/usr/bin:/bin HOME=${shQuote(home)} SHELL=${shQuote(join(bin, 'fakeshell'))} exec /bin/sh -c "$*"`,
        ''
    ].join('\n'))
    chmodSync(join(bin, 'ssh'), 0o755)
    // The host's login shell. A real `-l` would run /etc/profile, whose path_helper puts the system
    // folders before ours — and a real tmux on this Mac would win over the fake one.
    writeFileSync(join(bin, 'fakeshell'), [
        '#!/bin/sh',
        'if [ "$1" = "-lc" ]; then shift; exec /bin/sh -c "$1"; fi',
        'if [ "$1" = "-l" ]; then exec /bin/sh; fi',
        'exec /bin/sh "$@"',
        ''
    ].join('\n'))
    chmodSync(join(bin, 'fakeshell'), 0o755)
    if (options.tmux !== false) {
        // Records every argument on its own line, then runs what new-session was given (or a shell).
        writeFileSync(join(bin, 'tmux'), [
            '#!/bin/sh',
            `log=${shQuote(log)}`,
            'for a in "$@"; do printf "tmux-arg %s\\n" "$a" >> "$log"; done',
            'cmd=""',
            'while [ $# -gt 0 ]; do',
            '  if [ "$1" = "new-session" ]; then',
            '    shift',
            '    while [ $# -gt 0 ]; do case "$1" in -A) shift ;; -s) shift 2 ;; *) break ;; esac; done',
            '    [ $# -gt 0 ] && [ "$1" != ";" ] && cmd=$1',
            '    break',
            '  fi',
            '  if [ "$1" = "kill-session" ]; then printf "killed %s\\n" "$3" >> "$log"; exit 0; fi',
            '  shift',
            'done',
            '[ -n "$cmd" ] && exec /bin/sh -c "$cmd"',
            '# no command: tmux runs the default shell',
            'exec "$SHELL" -l',
            ''
        ].join('\n'))
        chmodSync(join(bin, 'tmux'), 0o755)
    }
    return { root, home, bin, log }
}

