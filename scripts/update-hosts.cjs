#!/usr/bin/env node
/**
 * Updates CLI Manager on the other Macs this Mac is connected to.
 *
 * Decision 2026-12-19: when a release ships, every host in Settings › Remote hosts that is turned on
 * and runs CLI Manager ("Open new sessions in CLI Manager", runsCliManager) is updated by us, from
 * here, instead of waiting for someone to click Install on that Mac. This Mac is not a target — the
 * person updates it from the app.
 *
 * Per host (one ssh per step, a POSIX sh script on stdin, `key=value` lines after a sentinel):
 *   1. probe   — installed version, keepSessionsAcrossRestarts, the running terminal daemon's
 *                protocol, the app's main process. Plus the session count over the Control API.
 *   2. stage   — download the release DMG on the host, attach it read-only, require
 *                `spctl -a -vv` to say "source=Notarized Developer ID" and Info.plist to carry the
 *                version, copy the app out with ditto.
 *   3. swap    — move the installed app into ~/.climanager/app-updates/<version>-<stamp>/old
 *                (the copy to go back to) and the new app into place.
 *   4. restart — kill -9 the app's main process only, then `open -a`. Not Quit: Quit (menu or
 *                tray) ends the daemon's terminals too. A SIGKILLed app leaves the daemon and its
 *                shells running and the next app adopts them (test T409). `launchctl asuser` is
 *                "Operation not permitted" over ssh, so the app is opened with `open -a`.
 *   5. verify  — after 20 s: version on disk, a new main process, the same daemon pid, the host
 *                Check says the CLI Manager bridge is ready, and the session count did not drop.
 *   6. tidy    — only after every check of step 5 passed and the session count was read both before and
 *                after: remove the folders of past updates in ~/.climanager/app-updates (270 MB each).
 *                Two kinds stay: this update's folder, and any folder a running program has a file open
 *                in. The terminal daemon outlives updates, so it usually runs from an old folder while
 *                `ps` still prints /Applications — that is why lsof is asked, not the path names. Only
 *                real folders named <x.y.z>-<stamp>, older than this update and holding nothing but an
 *                update's own files are candidates, and only when the app that update replaced is in
 *                old/, was moved there over an hour ago (the time of old/ itself) and no DMG or app still
 *                waits to go in. Otherwise another Mac may be in the middle of it and could still put the
 *                old app back, and it stays.
 *                A look cannot be trusted when lsof fails, when it does not list the folder this step
 *                itself holds open, or when a daemon is alive and lsof does not show the file it runs
 *                (by inode: lsof keeps printing the old path of a deleted file). If that is so at the
 *                first look, nothing is removed. The look is taken again for each folder; if it is so
 *                then, that folder stays and the ones already removed stay removed. A daemon seen
 *                running somewhere else holds nothing back. Whatever this step does, the update stays
 *                a success.
 *                Not seen: a file another user of that Mac has open, and one opened in the moment
 *                between a folder's last look and its removal.
 *
 * Sessions survive only when the host keeps them in the daemon and the new app speaks the daemon's
 * protocol. So the script stops — and asks a person — when keepSessionsAcrossRestarts is off, when
 * PTY_DAEMON_PROTOCOL differs between the installed version's tag and the target tag, or when the
 * running daemon speaks another protocol. Anything it cannot read counts as "stop", not "fine".
 * The script has no switch to go on anyway (decision 2026-12-19): ending sessions is a person's call.
 *
 * Usage:
 *   node scripts/update-hosts.cjs --check                     # what it would do; writes nothing on any host
 *   node scripts/update-hosts.cjs --version 1.54.0
 *   node scripts/update-hosts.cjs --version 1.54.0 --host "Mac mini june"
 *
 * The host list comes from this Mac's Control API (~/.climanager/control-api.json), so the app must
 * be running with the API on.
 */

const { spawnSync } = require('child_process')
const { existsSync, readFileSync } = require('fs')
const { homedir } = require('os')
const { join } = require('path')

const ROOT = join(__dirname, '..')
const PRODUCT_NAME = 'CLI Manager'
const { RELEASE_REPO, readRelease } = require('./github-release.cjs')
const PROTOCOL_FILE = 'src/main/ptyDaemon/protocol.ts'
const SENTINEL = '__CLIMANAGER_UPDATE_HOSTS__'
const NOTARIZED = 'source=Notarized Developer ID'
const RESTART_SETTLE_MS = 20_000
const SSH_TIMEOUT_MS = 60_000
const STAGE_TIMEOUT_MS = 15 * 60_000
const TIDY_TIMEOUT_MS = 5 * 60_000
const TIDY_MIN_AGE_MINUTES = 60
const VERSION_RE = /^\d+\.\d+\.\d+$/

/** Refusals where going on would end the host's sessions — the row says to ask a person. */
const SESSION_LOSS = new Set(['keep_off', 'protocol_changed', 'protocol_unknown', 'daemon_protocol', 'no_daemon'])

const REASONS = {
    current: 'already on this version',
    running_old: 'the new version is on disk but the running app is not it (or its API did not answer) — an earlier run stopped half way; check the host by hand',
    this_mac: 'this is the Mac running the script — update it from the app',
    unreachable: 'ssh failed',
    app_missing: `no ${PRODUCT_NAME}.app in /Applications or ~/Applications`,
    arch_unknown: 'host architecture is not arm64 or x86_64',
    version_unknown: 'could not read the installed version',
    app_not_running: 'the app is not running on the host — nothing to restart safely',
    app_ambiguous: 'more than one app main process — will not guess which to kill',
    keep_off: 'Keep Sessions Across Restarts is off — a restart ends every session',
    protocol_unknown: 'could not read PTY_DAEMON_PROTOCOL for one of the versions',
    protocol_changed: 'PTY_DAEMON_PROTOCOL changed between the versions — the new app cannot adopt the running sessions',
    daemon_protocol: 'the running terminal daemon speaks another protocol than the new app',
    no_daemon: 'sessions are open but no terminal daemon runs — they live in the app and a restart ends them',
    download: 'download failed',
    attach: 'hdiutil attach failed',
    not_notarized: `spctl did not report "${NOTARIZED}"`,
    version_mismatch: 'the DMG carries another version',
    copy: 'ditto failed',
    move_old: 'could not move the installed app aside — nothing changed',
    move_new: 'could not move the new app into place — the old app was put back',
    pid_changed: 'the app main process changed before the kill — the old app was put back, nothing killed',
    open: 'open -a failed — the old app was put back and opened',
    verify: 'the restarted host did not pass the checks'
}

const TIDY_ERRORS = {
    folder: 'the app-updates folder is missing or is a link',
    rollback: "this update's own copy to go back to is not there",
    ps: 'ps failed, so a running terminal daemon could be missed',
    lsof: 'lsof failed or its list cannot be trusted, so a folder in use could be missed',
    daemon: 'a terminal daemon is running and lsof does not show the app file it runs'
}

const TIDY_KEPT = {
    current: 'the copy to go back to',
    open: 'open in pid',
    newer: 'not older than this update',
    staged: 'not the folder of a finished update, so one may still be under way',
    recent: 'not known to be over an hour old, so its update may still put that app back',
    extra: 'holds something an update does not put there',
    unsure: 'could not tell whether it is in use',
    other: 'not an update folder',
    failed: 'could not be removed completely'
}

// --- pure helpers (unit-tested) -----------------------------------------------------------------

function shellQuote(value) {
    return `'${String(value).replace(/'/g, `'\\''`)}'`
}

/** An ssh destination we are willing to put on a command line: no option, no shell characters. */
function isSafeDestination(destination) {
    return typeof destination === 'string' && /^(ssh:\/\/)?[A-Za-z0-9_.@:\[\]-]+$/.test(destination) && !destination.startsWith('-')
}

const TIDY_CUT = 'the step was cut off, so what it removed is not known — look in ~/.climanager/app-updates there'
const TIDY_NO_COUNT = 'not touched: the session count could not be read before and after the update'
const TIDY_FOLDER_RE = /^\d+\.\d+\.\d+-\d{8}T\d{6}$/

const REPEATED_KEYS = new Set(['ps', 'removed', 'kept'])

/** `key=value` lines after the sentinel; the repeated keys collect into arrays. */
function parseReport(stdout) {
    const text = String(stdout ?? '')
    const at = text.lastIndexOf(SENTINEL)
    const values = {}
    if (at < 0) return null
    for (const raw of text.slice(at + SENTINEL.length).split('\n')) {
        const line = raw.replace(/\r$/, '')
        const eq = line.indexOf('=')
        if (eq <= 0) continue
        const key = line.slice(0, eq)
        const value = line.slice(eq + 1)
        if (REPEATED_KEYS.has(key)) (values[key] ??= []).push(value)
        else values[key] = value
    }
    return values
}

function protocolFromSource(source) {
    const match = /export const PTY_DAEMON_PROTOCOL\s*=\s*(\d+)/.exec(String(source ?? ''))
    return match ? Number(match[1]) : null
}

/**
 * The app's main process: argv is exactly the app's executable. The terminal daemon, the bridge and
 * plugin servers run the same executable (ELECTRON_RUN_AS_NODE) with a script path after it, and the
 * helpers live under Contents/Frameworks — none of them may be killed.
 */
function mainPids(psLines, appPath) {
    const executable = `${appPath}/Contents/MacOS/${PRODUCT_NAME}`
    const pids = []
    for (const line of psLines ?? []) {
        const match = /^\s*(\d+)\s(.*)$/.exec(line)
        if (match && match[2].trimEnd() === executable) pids.push(Number(match[1]))
    }
    return pids
}

/** Turned on, runs CLI Manager, one row per machine (two entries can share a destination). */
function pickTargets(hosts, hostRef) {
    const wanted = (hosts ?? []).filter((host) => host.enabled && host.runsCliManager)
    const byDestination = new Map()
    for (const host of wanted) {
        const destination = host.destination ?? host.target
        if (!byDestination.has(destination)) byDestination.set(destination, { name: host.name, destination, names: [host.name] })
        else byDestination.get(destination).names.push(host.name)
    }
    const targets = [...byDestination.values()]
    if (!hostRef) return targets
    const ref = hostRef.toLowerCase()
    return targets.filter((t) => t.destination.toLowerCase() === ref || t.names.some((name) => name.toLowerCase() === ref))
}

/**
 * What to do with one host, from its probe. Returns { action: 'update' | 'skip' | 'stop', reason }.
 * `protocols` = { from, to } read from the release tags; null when unreadable.
 */
function decide(probe, { version, protocols, localUuid, sessions, running }) {
    if (!probe) return { action: 'stop', reason: 'unreachable' }
    if (localUuid && probe.uuid && probe.uuid === localUuid) return { action: 'skip', reason: 'this_mac' }
    if (!probe.app || probe.app === '-') return { action: 'stop', reason: 'app_missing' }
    if (!VERSION_RE.test(probe.version ?? '')) return { action: 'stop', reason: 'version_unknown' }
    if (probe.version === version) return running === version ? { action: 'skip', reason: 'current' } : { action: 'stop', reason: 'running_old' }
    if (probe.arch !== 'arm64' && probe.arch !== 'x86_64') return { action: 'stop', reason: 'arch_unknown' }
    const pids = mainPids(probe.ps, probe.app)
    if (pids.length === 0) return { action: 'stop', reason: 'app_not_running' }
    if (pids.length > 1) return { action: 'stop', reason: 'app_ambiguous' }
    const mainPid = pids[0]
    const checks = [
        [probe.keep !== 'true', 'keep_off'],
        [protocols?.from == null || protocols?.to == null, 'protocol_unknown'],
        [protocols?.from !== protocols?.to, 'protocol_changed'],
        [probe.daemonAlive === '1' && Number(probe.daemonProtocol) !== protocols?.to, 'daemon_protocol'],
        [probe.daemonAlive !== '1' && sessions !== 0, 'no_daemon']
    ]
    for (const [failed, reason] of checks) if (failed) return { action: 'stop', reason }
    return { action: 'update', reason: null, mainPid }
}

function dmgUrl(version, arch) {
    const suffix = arch === 'x86_64' ? 'x64' : 'arm64'
    return `https://github.com/${RELEASE_REPO}/releases/download/v${version}/cli-manager-${version}-${suffix}.dmg`
}

// --- the scripts each ssh runs ------------------------------------------------------------------

const APP_LINES = [
    `A=${shellQuote(`/Applications/${PRODUCT_NAME}.app`)}`,
    `[ -d "$A" ] || A="$HOME/Applications/"${shellQuote(`${PRODUCT_NAME}.app`)}`,
    `[ -d "$A" ] || A=-`
]

function probeScript() {
    return [
        '# step: probe',
        ...APP_LINES,
        `U="$HOME/Library/Application Support/"${shellQuote(PRODUCT_NAME)}`,
        `echo ${SENTINEL}`,
        'echo "app=$A"',
        'echo "arch=$(uname -m)"',
        `echo "uuid=$(ioreg -rd1 -c IOPlatformExpertDevice 2>/dev/null | awk -F'"' '/IOPlatformUUID/{print $4}')"`,
        'if [ "$A" != - ]; then v=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$A/Contents/Info.plist" 2>/dev/null) || v=; echo "version=$v"; fi',
        'keep=$(plutil -extract settings.keepSessionsAcrossRestarts raw -o - "$U/config.json" 2>/dev/null) || keep=',
        'echo "keep=$keep"',
        'I="$U/pty-daemon/daemon.identity"',
        'P=$(plutil -extract pid raw -o - "$I" 2>/dev/null) || P=',
        'echo "daemonPid=$P"',
        'protocol=$(plutil -extract protocol raw -o - "$I" 2>/dev/null) || protocol=',
        'echo "daemonProtocol=$protocol"',
        'if [ -n "$P" ] && kill -0 "$P" 2>/dev/null; then echo daemonAlive=1; else echo daemonAlive=0; fi',
        `ps -axww -o pid=,args= | grep -F "/Contents/MacOS/${PRODUCT_NAME}" | grep -v grep | sed 's/^/ps=/'`
    ].join('\n') + '\n'
}

function stageScript({ version, url, dir }) {
    return [
        '# step: stage',
        `V=${shellQuote(version)}`,
        `URL=${shellQuote(url)}`,
        `D="$HOME/.climanager/app-updates/"${shellQuote(dir)}`,
        `APP=${shellQuote(`${PRODUCT_NAME}.app`)}`,
        'done_() { hdiutil detach "$D/mnt" -quiet 2>/dev/null; rm -f "$D/app.dmg"; }',
        `fail() { done_; rm -rf "$D/new"; rmdir "$D/mnt" "$D" 2>/dev/null; echo ${SENTINEL}; echo "error=$1"; [ -n "\${2:-}" ] && echo "detail=$2"; exit 0; }`,
        'mkdir -p "$D" || fail download',
        'curl -fsSL --retry 2 -o "$D/app.dmg" "$URL" || fail download',
        'mkdir -p "$D/mnt" && hdiutil attach -nobrowse -readonly -noautoopen -mountpoint "$D/mnt" "$D/app.dmg" >/dev/null 2>&1 || fail attach',
        'S=$(spctl -a -vv "$D/mnt/$APP" 2>&1 | tr "\\n" " ")',
        `case "$S" in *${shellQuote(NOTARIZED)}*) ;; *) fail not_notarized "$S" ;; esac`,
        'NV=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$D/mnt/$APP/Contents/Info.plist" 2>/dev/null)',
        '[ "$NV" = "$V" ] || fail version_mismatch "$NV"',
        'mkdir -p "$D/new" && ditto "$D/mnt/$APP" "$D/new/$APP" || fail copy',
        'done_',
        'rmdir "$D/mnt" 2>/dev/null',
        `echo ${SENTINEL}`,
        'echo "spctl=$S"',
        'echo "staged=$D/new/$APP"',
        'echo "dir=$D"'
    ].join('\n') + '\n'
}

/**
 * Swap and restart in one connection, so a dropped ssh cannot leave the app moved but not restarted
 * by us. Every failure before the kill puts the old app back; a failed `open` puts it back and opens it.
 */
function restartScript({ app, dir, mainPid }) {
    return [
        '# step: restart',
        `A=${shellQuote(app)}`,
        `D="$HOME/.climanager/app-updates/"${shellQuote(dir)}`,
        `APP=${shellQuote(`${PRODUCT_NAME}.app`)}`,
        `PID=${Number(mainPid)}`,
        `BIN="$A/Contents/MacOS/"${shellQuote(PRODUCT_NAME)}`,
        `out() { echo ${SENTINEL}; for kv in "$@"; do echo "$kv"; done; exit 0; }`,
        'putBack() { [ -d "$A" ] && mv "$A" "$D/rejected-$APP"; mv "$D/old/$APP" "$A"; }',
        '[ -d "$D/new/$APP" ] || out error=move_new',
        'mkdir -p "$D/old" && mv "$A" "$D/old/$APP" || out error=move_old',
        'mv "$D/new/$APP" "$A" || { mv "$D/old/$APP" "$A"; out error=move_new; }',
        'NOW=$(ps -p "$PID" -o args= 2>/dev/null | sed "s/[[:space:]]*$//")',
        '[ "$NOW" = "$BIN" ] || { putBack; out error=pid_changed; }',
        'kill -9 "$PID" || { putBack; out error=pid_changed; }',
        'n=0; while kill -0 "$PID" 2>/dev/null && [ $n -lt 20 ]; do sleep 0.5; n=$((n+1)); done',
        'open -a "$A" || { putBack; open -a "$A"; out error=open "killed=$PID"; }',
        'out "killed=$PID" "rollback=$D/old/$APP"'
    ].join('\n') + '\n'
}

/** One process per line: what lsof says about the folder, the daemons' own executables, and lsof's exit status. */
const LSOF_READER = [
    '/^p/ { pid = substr($0, 2); next }',
    '/^f/ { fd = substr($0, 2); ino = ""; next }',
    '/^i/ { ino = substr($0, 2); next }',
    '/^status / { print; next }',
    '/^n/ {',
    '  name = substr($0, 2)',
    '  sub("^/System/Volumes/Data/", "/", name)',
    '  if (pid == ENVIRON["SELF"] && fd == "9" && name == root) print "control"',
    '  if (fd == "txt" && index(ENVIRON["DAEMONS"], " " pid " ") && substr(name, length(name) - length(bin) + 1) == bin) print "exe " pid " " ino " " name',
    '  if (index(name, root "/") == 1) { split(substr(name, length(root) + 2), part, "/"); if (!(part[1] in seen)) { seen[part[1]] = 1; print "open " part[1] " " pid } }',
    '}'
].join('\n')

/** Own process seen → the list is whole enough to believe; then every daemon in it, by its line or its identity file. */
const DAEMON_READER = [
    '$1 == ENVIRON["SELF"] { self = 1 }',
    '$1 == ENVIRON["P"] || (index($0, ENVIRON["BIN"] " ") && index($0, "/ptyDaemon.js")) { list = list " " $1 }',
    'END { if (self) print "daemons" list " " }'
].join('\n')

/**
 * Step 6. Every tool's answer has a mark that shows it came whole — this step's own pid in `ps`, its own
 * descriptor 9 on the folder in lsof, a word from awk — and without the mark the folder stays. It works
 * from inside the folder with relative names, so a path swapped for a link half way leads nowhere else.
 * lsof sees the processes of the ssh user, the one the app and its daemon run as; a daemon of another
 * user is in `ps` but not in lsof, and so stops the step too.
 */
function tidyScript({ dir }) {
    return [
        '# step: tidy',
        `DIR=${shellQuote(dir)}`,
        `APP=${shellQuote(`${PRODUCT_NAME}.app`)}`,
        `BIN=${shellQuote(`/Contents/MacOS/${PRODUCT_NAME}`)}`,
        'R="$HOME/.climanager/app-updates"',
        `I="$HOME/Library/Application Support/"${shellQuote(PRODUCT_NAME)}"/pty-daemon/daemon.identity"`,
        'say() { printf "%s\\n" "$1"; }',
        'fail() { say "error=$1"; say end=1; exit 0; }',
        'keep() { say "kept=$1 $2"; }',
        'folder() { [ -d "$1" ] && [ ! -L "$1" ]; }',
        `say ${SENTINEL}`,
        'folder "$R" && cd "$R" && folder "$R" && [ "$R" -ef . ] && R=$(pwd -P) && exec 9<. || fail folder',
        'case "$R" in */app-updates) ;; *) fail folder ;; esac',
        'folder "./$DIR" && folder "./$DIR/old" && folder "./$DIR/old/$APP" || fail rollback',
        '',
        '# Q: what is open now, believed only when lsof ended well and lists our own descriptor',
        'look() {',
        // the UTF-8 locale keeps lsof from escaping the letters of a home such as /Users/정
        `  Q=$({ LC_ALL=en_US.UTF-8 /usr/sbin/lsof -nP -w -u "$(id -u)" -F pfin 2>/dev/null; echo "status $?"; } | SELF=$$ DAEMONS="$DAEMONS" ROOT="$R" BIN="$BIN" LC_ALL=C awk 'BEGIN { root = ENVIRON["ROOT"]; bin = ENVIRON["BIN"] }`,
        `${LSOF_READER}') && has "status 0" && has control`,
        '}',
        'has() { say "$Q" | grep -Fqx -- "$1"; }',
        'runs() { say "$Q" | grep "^exe $1 " | { while read -r _ _ ino exe; do [ "$(/usr/bin/stat -f %i "$exe" 2>/dev/null)" = "$ino" ] && exit 0; done; exit 1; }; }',
        `gone() { now=$(ps -axww -o pid=,args=) && word=$(say "$now" | SELF=$$ P="$1" awk '$1 == ENVIRON["SELF"] { self = 1 } $1 == ENVIRON["P"] { alive = 1 } END { if (self && !alive) print "gone" }') && [ "$word" = gone ]; }`,
        '',
        'P=',
        'if [ -e "$I" ]; then P=$(plutil -extract pid raw -o - "$I" 2>/dev/null) || fail daemon; case "$P" in ""|*[!0-9]*) fail daemon ;; esac; fi',
        'L=$(ps -axww -o pid=,args=) || fail ps',
        `DAEMONS=$(say "$L" | SELF=$$ P="$P" BIN="$BIN" awk '${DAEMON_READER}') || fail ps`,
        'case "$DAEMONS" in "daemons "*) DAEMONS=${DAEMONS#daemons} ;; *) fail ps ;; esac',
        'daemons() { for d in $DAEMONS; do runs "$d" || gone "$d" || return 1; done; }',
        'look || fail lsof',
        'daemons || fail daemon',
        '',
        'update() { case "$1" in *[!0-9T.-]*) return 1 ;; esac; say "$1" | grep -Eq "^[0-9]+\\.[0-9]+\\.[0-9]+-[0-9]{8}T[0-9]{6}$"; }',
        'empty() { if [ -e "$1" ] || [ -L "$1" ]; then folder "$1" && inside=$(ls -A "$1") && [ -z "$inside" ]; fi; }',
        'ours() { extra=$(cd "./$1" && find . -mindepth 1 -maxdepth 2 ! \\( -type f -name .DS_Store \\) ! \\( -type d \\( -path ./old -o -path ./new -o -path ./mnt -o -path "./old/$APP" \\) \\)) && [ -z "$extra" ]; }',
        `holder() { say "$Q" | awk -v n="$1" '$1 == "open" && $2 == n { pid = $3 } END { print (pid == "" ? "free" : "open " pid) }'; }`,
        'for f in ./*; do',
        '  n=${f#./}',
        '  if ! folder "$f" || ! update "$n"; then keep "$(printf %s "$n" | LC_ALL=C tr -c "A-Za-z0-9.-" "?")" other; continue; fi',
        '  [ "$n" != "$DIR" ] || { keep "$n" current; continue; }',
        '  [ "${n##*-}" \\< "${DIR##*-}" ] || { keep "$n" newer; continue; }',
        '  folder "$f/old" && folder "$f/old/$APP" && [ ! -e "$f/app.dmg" ] && empty "$f/new" && empty "$f/mnt" || { keep "$n" staged; continue; }',
        '  ours "$n" || { keep "$n" extra; continue; }',
        `  aged=$(find "$f/old" -maxdepth 0 -mmin +${TIDY_MIN_AGE_MINUTES}) && [ "$aged" = "$f/old" ] || { keep "$n" recent; continue; }`,
        '  look && daemons && who=$(holder "$n") || { keep "$n" unsure; continue; }',
        '  case "$who" in free) ;; "open "*) keep "$n" "$who"; continue ;; *) keep "$n" unsure; continue ;; esac',
        '  rm -rf "$f" 2>/dev/null',
        '  if [ -e "$f" ] || [ -L "$f" ]; then keep "$n" failed; else say "removed=$n"; fi',
        'done',
        'say end=1'
    ].join('\n') + '\n'
}

// --- side effects (injectable for tests) --------------------------------------------------------

function sshRun(destination, script, timeoutMs, env = process.env) {
    const ssh = env.UPDATE_HOSTS_SSH || 'ssh'
    // a Mac of the group that has no entry of the person's own is known only to the app's ssh config (decision 0035)
    const group = destination.startsWith('climanager-') ? ['-F', join(env.CLIMANAGER_HOME || join(homedir(), '.climanager'), 'group', 'config')] : []
    const args = [...group, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', destination, '/bin/sh -s']
    const result = spawnSync(ssh, args, { input: script, encoding: 'utf-8', env, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 })
    return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', error: result.error }
}

function protocolAt(version) {
    const tag = `v${version}`
    const show = () => spawnSync('git', ['show', `${tag}:${PROTOCOL_FILE}`], { cwd: ROOT, encoding: 'utf-8' })
    let result = show()
    if (result.status !== 0) {
        spawnSync('git', ['fetch', '-q', 'origin', `refs/tags/${tag}:refs/tags/${tag}`], { cwd: ROOT, encoding: 'utf-8' })
        result = show()
    }
    return result.status === 0 ? protocolFromSource(result.stdout) : null
}

function discovery(env = process.env) {
    const home = env.CLIMANAGER_HOME || join(homedir(), '.climanager')
    const file = join(home, 'control-api.json')
    if (!existsSync(file)) throw new Error(`no ${file} — start CLI Manager with the AI Control API on`)
    return JSON.parse(readFileSync(file, 'utf-8'))
}

async function controlApi(method, path, { timeoutMs = 30_000 } = {}) {
    const { url, token } = discovery()
    const response = await fetch(url + path, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'X-Client-Name': 'update-hosts' },
        signal: AbortSignal.timeout(timeoutMs)
    })
    const body = await response.json().catch(() => null)
    if (!response.ok) throw new Error(`${method} ${path} → ${response.status} ${body?.error ?? ''}`.trim())
    return body
}

function localUuid() {
    const result = spawnSync('/bin/sh', ['-c', `ioreg -rd1 -c IOPlatformExpertDevice | awk -F'"' '/IOPlatformUUID/{print $4}'`], { encoding: 'utf-8' })
    return result.status === 0 ? result.stdout.trim() || null : null
}

function releaseNotice(release) {
    return release.optional ? `Optional release v${release.version} — using the requested version.` : ''
}

async function availableRelease(version) {
    const release = readRelease(version)
    if (!release) throw new Error(`could not confirm the published release v${version} on GitHub`)
    try {
        const response = await fetch(dmgUrl(version, 'arm64'), { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(20_000) })
        return response.ok ? release : null
    } catch {
        return null
    }
}

const DEFAULT_DEPS = {
    ssh: sshRun,
    api: controlApi,
    protocolAt,
    localUuid,
    releaseExists: availableRelease,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => new Date(),
    log: (line) => process.stdout.write(`${line}\n`)
}

// --- the run ------------------------------------------------------------------------------------

async function sessionCount(deps, hostName) {
    try {
        const sessions = await deps.api('GET', `/v1/hosts/${encodeURIComponent(hostName)}/api/v1/sessions?scope=all`)
        return Array.isArray(sessions) ? sessions.length : Array.isArray(sessions?.sessions) ? sessions.sessions.length : null
    } catch {
        return null
    }
}

/** The version the host's running app reports (its own Control API, forwarded) — not the bundle on disk. */
async function runningVersion(deps, hostName) {
    try {
        const health = await deps.api('GET', `/v1/hosts/${encodeURIComponent(hostName)}/api/v1/health`)
        return typeof health?.version === 'string' ? health.version : null
    } catch {
        return null
    }
}

async function probe(deps, destination) {
    const result = deps.ssh(destination, probeScript(), SSH_TIMEOUT_MS)
    return result.status === 0 ? parseReport(result.stdout) : null
}

/** The tidy step's answer in words, or null when it is not whole and so proves nothing. */
function tidyWords(stdout, dir) {
    const report = parseReport(stdout)
    const lines = String(stdout).split('\n')
    if (!report || lines.findIndex((line) => line.startsWith('end=')) !== lines.length - 2 || !stdout.endsWith('\nend=1\n')) return null
    const removed = report.removed ?? []
    if (report.error) return TIDY_ERRORS[report.error] && !removed.length ? `nothing removed: ${TIDY_ERRORS[report.error]}` : null
    const kept = (report.kept ?? []).map((line) => /^(\S+) ([a-z]+)(?: (\d+))?$/.exec(line))
    const whole =
        removed.every((name) => TIDY_FOLDER_RE.test(name) && name !== dir) &&
        kept.every((k) => k && TIDY_KEPT[k[2]] && (k[2] === 'open') === Boolean(k[3]) && (k[2] === 'other' || TIDY_FOLDER_RE.test(k[1]))) &&
        kept.some((k) => k[1] === dir && k[2] === 'current')
    const folders = [...removed, ...kept.map((k) => k?.[1])].filter((name) => TIDY_FOLDER_RE.test(name))
    if (!whole || new Set(folders).size !== folders.length) return null
    const stayed = kept.map(([, name, why, pid]) => `${name} (${TIDY_KEPT[why]}${pid ? ` ${pid}` : ''})`)
    return `${removed.length ? `removed ${removed.length} (${removed.join(', ')})` : 'none to remove'} · kept ${stayed.join(', ')}`
}

/** Never throws: the update is already done. */
function tidyHost(deps, destination, dir) {
    try {
        const result = deps.ssh(destination, tidyScript({ dir }), TIDY_TIMEOUT_MS)
        return (result.status === 0 && tidyWords(result.stdout, dir)) || TIDY_CUT
    } catch {
        return TIDY_CUT
    }
}

async function updateHost(deps, target, plan, opts) {
    const { version } = opts
    const row = plan.row
    const stamp = deps.now().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '')
    const dir = `${version}-${stamp}`

    const staged = parseReport(deps.ssh(target.destination, stageScript({ version, url: dmgUrl(version, plan.probe.arch), dir }), STAGE_TIMEOUT_MS).stdout)
    if (!staged || staged.error || !String(staged.spctl ?? '').includes(NOTARIZED)) {
        row.result = `stopped: ${REASONS[staged?.error] ?? 'stage failed'}${staged?.detail ? ` (${staged.detail.trim()})` : ''}`
        return false
    }

    const restarted = parseReport(deps.ssh(target.destination, restartScript({ app: plan.probe.app, dir, mainPid: plan.decision.mainPid }), SSH_TIMEOUT_MS).stdout)
    if (!restarted || restarted.error) {
        row.result = `stopped: ${REASONS[restarted?.error] ?? 'restart step lost — check the host by hand'}`
        return false
    }
    row.rollback = restarted.rollback

    await deps.sleep(RESTART_SETTLE_MS)
    const after = await probe(deps, target.destination)
    const check = await deps.api('POST', `/v1/hosts/${encodeURIComponent(target.name)}/check`, { timeoutMs: 40_000 }).catch(() => null)
    row.sessionsAfter = await sessionCount(deps, target.name)
    const running = await runningVersion(deps, target.name)

    const problems = []
    if (after?.version !== version) problems.push(`version on disk ${after?.version ?? '?'}`)
    const newPids = mainPids(after?.ps, plan.probe.app)
    if (newPids.length !== 1 || newPids[0] === plan.decision.mainPid) problems.push('app not running again')
    if (plan.probe.daemonAlive === '1' && (after?.daemonAlive !== '1' || after?.daemonPid !== plan.probe.daemonPid)) problems.push('terminal daemon restarted')
    if (running !== version) problems.push(`running app reports ${running ?? '?'}`)
    if (check?.check?.cliManager !== version) problems.push(`Check reports ${check?.check?.cliManager ?? '?'}`)
    if (check?.check?.cliManagerSessions !== 'ok') problems.push('bridge not ready')
    if (row.sessionsBefore != null && (row.sessionsAfter == null || row.sessionsAfter < row.sessionsBefore)) problems.push('sessions dropped')
    row.result = problems.length ? `check by hand: ${problems.join(' · ')}` : 'updated'
    if (problems.length > 0) return false
    row.tidy = row.sessionsBefore == null || row.sessionsAfter == null ? TIDY_NO_COUNT : tidyHost(deps, target.destination, dir)
    return true
}

function parseArgs(argv) {
    const opts = { check: false, version: null, host: null }
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--check') opts.check = true
        else if (arg === '--version') opts.version = argv[++i]
        else if (arg === '--host') opts.host = argv[++i]
        else throw new Error(`unknown argument ${arg}`)
    }
    if (!opts.version) opts.version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8')).version
    if (!VERSION_RE.test(opts.version ?? '')) throw new Error(`--version must be X.Y.Z, got ${opts.version}`)
    return opts
}

function table(rows) {
    const head = ['host', 'from', 'to', 'sessions', 'result', 'rollback']
    const lines = rows.map((r) => [
        `${r.host} (${r.destination})`,
        r.from ?? '?',
        r.to,
        `${r.sessionsBefore ?? '?'}${r.sessionsAfter !== undefined ? ` → ${r.sessionsAfter ?? '?'}` : ''}`,
        r.result,
        r.rollback ?? ''
    ])
    const widths = head.map((h, i) => Math.max(h.length, ...lines.map((l) => l[i].length)))
    return [head, ...lines].map((cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd()).join('\n')
}

async function main(argv = process.argv.slice(2), deps = DEFAULT_DEPS) {
    const opts = parseArgs(argv)
    const { log } = deps

    const release = await deps.releaseExists(opts.version)
    if (!release) {
        log(`No arm64 DMG for v${opts.version} on github.com/${RELEASE_REPO} — publish the release first.`)
        return 1
    }

    const notice = releaseNotice(release)
    if (notice) log(notice)

    const hosts = (await deps.api('GET', '/v1/hosts'))?.hosts ?? []
    const targets = pickTargets(hosts, opts.host)
    if (targets.length === 0) {
        log(opts.host ? `No turned-on CLI Manager host matches "${opts.host}".` : 'No turned-on host runs CLI Manager — nothing to update.')
        return opts.host ? 1 : 0
    }

    const uuid = deps.localUuid()
    const protocols = { to: deps.protocolAt(opts.version) }
    const rows = []
    let failed = false

    for (const target of targets) {
        const row = { host: target.name, destination: target.destination, to: opts.version }
        rows.push(row)
        if (!isSafeDestination(target.destination)) {
            row.result = 'stopped: unsafe ssh destination'
            failed = true
            continue
        }
        const found = await probe(deps, target.destination)
        row.from = found?.version || null
        row.sessionsBefore = await sessionCount(deps, target.name)
        const running = found?.version === opts.version ? await runningVersion(deps, target.name) : null
        const from = found?.version && VERSION_RE.test(found.version) ? deps.protocolAt(found.version) : null
        const decision = decide(found, { version: opts.version, protocols: { from, to: protocols.to }, localUuid: uuid, sessions: row.sessionsBefore, running })

        if (decision.action === 'skip') {
            row.result = `skipped: ${REASONS[decision.reason]}`
            continue
        }
        if (decision.action === 'stop') {
            row.result = `stopped: ${REASONS[decision.reason]}${SESSION_LOSS.has(decision.reason) ? ' — ask a person' : ''}`
            failed = true
            continue
        }
        if (opts.check) {
            row.result = `would update — kill pid ${decision.mainPid}, open again`
            continue
        }
        log(`${target.name}: updating ${row.from} → ${opts.version}`)
        const ok = await updateHost(deps, target, { row, probe: found, decision }, opts)
        if (!ok) failed = true
    }

    log('')
    log(table(rows))
    for (const row of rows) if (row.tidy) log(`${row.host}: past update folders — ${row.tidy}`)
    log(opts.check ? '\n--check: nothing was changed on any host.' : `\n${failed ? 'NOT ALL HOSTS UPDATED' : 'DONE'} — v${opts.version}.`)
    return failed ? 1 : 0
}

if (require.main === module) {
    main().then(
        (code) => process.exit(code),
        (error) => {
            process.stderr.write(`update-hosts: ${error.message}\n`)
            process.exit(2)
        }
    )
}

module.exports = {
    SENTINEL,
    NOTARIZED,
    REASONS,
    shellQuote,
    isSafeDestination,
    parseReport,
    protocolFromSource,
    mainPids,
    pickTargets,
    decide,
    dmgUrl,
    releaseNotice,
    probeScript,
    stageScript,
    restartScript,
    tidyScript,
    sshRun,
    main
}
