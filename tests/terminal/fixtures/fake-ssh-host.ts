import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { shQuote } from '../../../src/shared/remoteSession'

/**
 * A fake ssh host for remote-session tests (decision 0018): HOME, a bin folder with a fake `ssh` that
 * runs the remote command here the way sshd would (`$SHELL -c "<args joined>"`), a fake login shell,
 * and a fake `tmux` (unless left out) that records its arguments and runs the session's command.
 * Everything both fakes do is appended to `log`.
 *
 * `-W host:port` (stdio forwarding) connects stdin and stdout to that port on this machine, and ssh's own words when
 * nothing listens there. `apiForward` also logs every ssh's whole argv (`ssh-argv …`) and runs the host's side
 * without this machine's CLIMANAGER_HOME — a real ssh does not pass it on. `keptConnection`: ssh's words then are those
 * of a forwarding asked of a connection that is kept open (ControlMaster), as the app's are.
 */
export interface Sandbox {
    root: string
    home: string
    bin: string
    log: string
}

/** A fake host: HOME, a bin folder with a fake ssh (and tmux unless left out), and a log both write to. */
export function sandbox(options: { tmux?: boolean; sshFailures?: number; apiForward?: boolean; keptConnection?: boolean } = {}): Sandbox {
    const root = mkdtempSync(join(tmpdir(), 't236-'))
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
        ...(options.apiForward ? ['printf "ssh-argv %s\\n" "$*" >> "$log"'] : []),
        // `-O exit` asks a kept connection to close (RemoteTranscripts.dropConnections): nothing here to close
        'tty=""; fwd=""; while [ $# -gt 0 ]; do case "$1" in -t) tty=1; shift ;; -o) shift 2 ;; -W) fwd=$2; shift 2 ;; -O) exit 0 ;; *) break ;; esac; done',
        'host=$1; shift',
        // a real ssh still connecting ends with 130 on SIGINT (143 on SIGTERM, decision 0018 — the launcher reconnects
        // on 130 and 255 only; main sends SIGINT). Without a trap, /bin/sh (bash) drops a SIGINT
        // that lands while a foreground child (the hold loop's `sleep`) exits normally — the held ssh never ended and
        // T236's stale-connection test failed 2 in 6 (2026-12-03)
        "trap 'exit 130' INT TERM",
        'printf "ssh %s\\n" "$host" >> "$log"',
        // a terminal's ssh (the launcher's, with -t) — the Chat's sync ssh has none
        '[ -n "$tty" ] && printf "ssh-t %s\\n" "$host" >> "$log"',
        // a held host does not answer yet (a reconnect waits on it); a listed one never gets through
        `while [ -f ${shQuote(join(root, 'ssh-hold'))} ]; do sleep 0.2; done`,
        `grep -qx "$host" ${shQuote(join(root, 'fail-hosts'))} 2>/dev/null && exit 255`,
        '[ "$n" -le "$failures" ] && exit 255',
        `[ -n "$fwd" ] && { printf "ssh-W %s %s\\n" "$host" "$fwd" >> "$log"; exec ${shQuote(process.execPath)} ${shQuote(join(bin, 'forward.cjs'))} "\${fwd%:*}" "\${fwd##*:}"; }`,
        // a real ssh does not pass this on, and GitHub's Ubuntu sets it
        'unset XDG_CONFIG_HOME',
        ...(options.apiForward ? ['unset CLIMANAGER_HOME'] : []),
        // not exec'd: a connection "drops" when the drop file exists and the remote side dies — 255, as ssh says.
        // The remote side runs as a child we wait for, so SIGINT/SIGTERM end this at once with 255, as they end a
        // connected ssh (its interactive shell here ignores SIGINT; `wait` is interrupted, a foreground child is not).
        // Its stdin is the terminal, kept on fd 3 — a background child's would otherwise be /dev/null.
        'exec 3<&0',
        `PATH=${shQuote(bin)}:/usr/bin:/bin HOME=${shQuote(home)} SHELL=${shQuote(join(bin, 'fakeshell'))} /bin/sh -c "$*" <&3 &`,
        'child=$!',
        "trap 'kill -KILL $child 2>/dev/null; exit 255' INT TERM",
        'wait $child',
        'code=$?',
        `[ -f ${shQuote(join(root, 'ssh-drop'))} ] && { rm -f ${shQuote(join(root, 'ssh-drop'))}; exit 255; }`,
        'exit $code',
        ''
    ].join('\n'))
    chmodSync(join(bin, 'ssh'), 0o755)
    // ssh -W: the channel opens on the host's side; a refused port is ssh's «open failed» and exit 255
    writeFileSync(join(bin, 'forward.cjs'), [
        "const net = require('net')",
        // every forwarding process's pid, so a test can see each one gone
        `require('fs').appendFileSync(${JSON.stringify(join(root, 'forward-pids'))}, process.pid + '\\n')`,
        'const [host, port] = process.argv.slice(2)',
        'const socket = net.connect(Number(port), host)',
        "socket.on('connect', () => {",
        // Host metadata also travels over -W. Count bot list requests separately without logging headers or bodies.
        "  process.stdin.once('data', chunk => {",
        `    if (chunk.toString('ascii', 0, 'GET /v1/bots '.length) === 'GET /v1/bots ') require('fs').appendFileSync(${JSON.stringify(log)}, 'api GET /v1/bots\\n')`,
        "  })",
        "  process.stdin.pipe(socket); socket.pipe(process.stdout)",
        "})",
        ...(options.keptConnection ? ["socket.on('error', () => { process.stderr.write('Stdio forwarding request failed: Session open refused by peer\\n'); process.exit(255) })"] : []),
        "socket.on('error', (e) => { process.stderr.write(`channel 0: open failed: connect failed: ${e.code === 'ECONNREFUSED' ? 'Connection refused' : e.message}\\nstdio forwarding failed\\n`); process.exit(255) })",
        "socket.on('end', () => process.stdout.end(() => process.exit(0)))",
        "process.stdin.on('end', () => socket.end())",
        ''
    ].join('\n'))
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
        // Records every argument on its own line, then acts like tmux for what the app uses: new-session
        // runs its command (or a shell) in this process — its pid is the pane's, kept under
        // $HOME/.fake-tmux/<socket>/<name> — and list-panes · has-session · ls · attach-session ·
        // kill-session read those files. `=name` (exact match) is read as `name`.
        writeFileSync(join(bin, 'tmux'), [
            '#!/bin/sh',
            `log=${shQuote(log)}`,
            'for a in "$@"; do printf "tmux-arg %s\\n" "$a" >> "$log"; done',
            'socket=default; cmd=""; name=""',
            'alive() { f="$HOME/.fake-tmux/$socket/$1"; [ -f "$f" ] && kill -0 "$(cat "$f")" 2>/dev/null; }',
            'target() { t=$1; echo "${t#=}"; }',
            'while [ $# -gt 0 ]; do',
            '  case "$1" in',
            // the host Check (decision 0021) asks for the version
            '    -V) echo "tmux 3.8-fake"; exit 0 ;;',
            '    -L) socket=$2; shift 2; continue ;;',
            '    -f) shift 2; continue ;;',
            '    new-session)',
            '      shift',
            '      while [ $# -gt 0 ]; do case "$1" in -A|-d) shift ;; -s) name=$2; shift 2 ;; *) break ;; esac; done',
            '      [ $# -gt 0 ] && [ "$1" != ";" ] && cmd=$1',
            '      mkdir -p "$HOME/.fake-tmux/$socket"; echo $$ > "$HOME/.fake-tmux/$socket/$name"',
            '      [ -n "$cmd" ] && exec /bin/sh -c "$cmd"',
            '      exec "$SHELL" -l ;;',
            '    kill-session) n=$(target "$3"); printf "killed %s\\n" "$n" >> "$log"; f="$HOME/.fake-tmux/$socket/$n"; [ -f "$f" ] && kill "$(cat "$f")" 2>/dev/null; rm -f -- "${f:?}"; exit 0 ;;',
            '    has-session) alive "$(target "$3")"; exit $? ;;',
            '    list-panes) n=$(target "$3"); alive "$n" || exit 1; cat "$HOME/.fake-tmux/$socket/$n"; exit 0 ;;',
            '    ls|list-sessions)',
            '      found=1',
            '      for f in "$HOME/.fake-tmux/$socket"/*; do [ -f "$f" ] || continue; n=$(basename "$f"); alive "$n" || continue; printf "%s\\t0\\t1\\n" "$n"; found=0; done',
            '      exit $found ;;',
            '    attach-session) n=$(target "$3"); alive "$n" || exit 1; printf "ATTACHED %s on %s\\r\\n" "$n" "$socket"; exec "$SHELL" -l ;;',
            '    *) shift ;;',
            '  esac',
            'done',
            'exit 0',
            ''
        ].join('\n'))
        chmodSync(join(bin, 'tmux'), 0o755)
    }
    return { root, home, bin, log }
}

