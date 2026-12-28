import { spawnSync } from 'child_process'
import { join } from 'path'
import { shQuote } from '../shared/remoteSession'
import { TEXT_HOOK_MAX_CHARACTERS, TEXT_HOOK_SESSION_CHARACTERS } from '../shared/textHooks'
import { HOOK_MARKER } from './hookScripts'
import { PROTECTED_IN_HOME } from './phone/phoneFileAccess'

export const TEXT_HOOK_FILE_BYTES = 40_000
const TEXT_HOOK_NAMES_SAID = 3
const MAC_F_GETPATH = 50
const PERL = '/usr/bin/perl'
const PERL_CHECK_MS = 1000

export function perlProblem(executable = PERL): string | undefined {
    const check = spawnSync(executable, ['-c', '-'], {
        input: printHooks, timeout: PERL_CHECK_MS, env: {}, stdio: ['pipe', 'ignore', 'ignore']
    })
    if (check.status !== 0) return `Text hooks cannot run. Check ${PERL} and its required modules, then restart CLI Manager.`
}

export function textHookScript(folder: string, home: string, ownFolders: string[]): string {
    const blocked = new Set([...PROTECTED_IN_HOME.map((name) => join(home, name)), ...ownFolders])
    return `#!/bin/sh
# ${HOOK_MARKER}: text hooks (Settings > Hooks) -> the conversation
folder=${shQuote(folder)}
case "\${CLAUDE_CODE_ENTRYPOINT:-cli}" in cli) ;; *) exit 0 ;; esac
case "\${CLIMANAGER_SESSION_ID:-}" in ''|*[!A-Za-z0-9-]*) exit 0 ;; esac
case "\${1:-}" in start|compact) ;; *) exit 0 ;; esac
[ -f "$folder/sessions/$CLIMANAGER_SESSION_ID.$1" ] || exit 0
/usr/bin/env -i ${PERL} - "$folder" "$CLIMANAGER_SESSION_ID" "$1" ${[home, ...blocked].map(shQuote).join(' ')} 2>/dev/null <<'CLIMANAGER'
${printHooks}
CLIMANAGER
exit 0
`
}

const printHooks = String.raw`
use strict;
use feature 'unicode_strings';
use Cwd qw(realpath);
use Encode qw(decode);
use Fcntl qw(O_RDONLY O_NOFOLLOW O_NONBLOCK O_NOCTTY);
use Unicode::Normalize qw(NFC);

my ($folder, $session, $when, $home, @blocked) = @ARGV;
my $root = realpath($home);
my @places;

sub normal { lc NFC(decode('UTF-8', $_[0])) }
sub folded { lc uc normal($_[0]) }
sub within { index("$_[0]/", "$_[1]/") == 0 }
sub units {
    my ($bytes) = @_;
    my $text = decode('utf8', $bytes, sub { '' });
    $text =~ s/[\x{D800}-\x{DFFF}]|[^\x{0}-\x{7FFFFFFF}]//g;
    $text =~ s/[^\x{0}-\x{10FFFF}]//g if $^O ne 'darwin';
    return length($text) + ($text =~ tr/\x{10000}-\x{10FFFF}//);
}

sub protected_path {
    my ($path) = @_;
    unless (@places) {
        for my $name (@blocked) {
            push @places, folded($name);
            my $dest = realpath($name);
            push @places, folded($dest) if defined $dest && !within($root, $dest);
        }
    }
    my $key = folded($path);
    return 1 if grep { within($key, $_) } @places;
    for (normal($path), $key) {
        return 1 if m{/(?:\.secrets?|\.env)(?:/|\z)};
        return 1 if m{/(?:\.env\.(?!(?:example|sample|template)\z)[^/]+|id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\.[^/]*)?|service-account[^/]*\.json|\.git/config)\z};
        return 1 if /\.(?:pem|key|p12|pfx|keystore|jks)\z/;
    }
    return 0;
}

sub allowed {
    my ($path, $shared) = @_;
    return 0 if !defined $path || $path !~ m{^/} || $path =~ /[\x00-\x1f\x7f]/ || protected_path($path);
    return !$shared || (defined $root && within(normal($path), normal($root)));
}

sub file_text {
    my ($file, $shared) = @_;
    return if protected_path($file);
    my $real = realpath($file);
    return unless allowed($real, $shared) && -f $real;
    sysopen(my $fh, $real, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_NOCTTY) or return;
    return unless -f $fh;
    my @opened = stat($fh);
    my @asked = stat($file);
    return unless @asked && $asked[0] == $opened[0] && $asked[1] == $opened[1];
    if ($^O eq 'darwin') {
        my $disk = "\0" x 1024;
        return unless defined fcntl($fh, ${MAC_F_GETPATH}, $disk);
        $disk =~ s/\0.*//s;
        return unless allowed($disk, $shared);
    }
    return ('', 1) if $opened[7] > ${TEXT_HOOK_FILE_BYTES};
    my $size = read($fh, my $bytes, ${TEXT_HOOK_FILE_BYTES + 1});
    return unless defined $size && $size == $opened[7] && realpath($file) eq $real;
    return if $bytes =~ /\0/;
    if ($shared) {
        my $check = $bytes;
        return if !utf8::decode($check) || $check =~ /[^\x{0}-\x{D7FF}\x{E000}-\x{10FFFF}]/;
    }
    return ($bytes, 0);
}

sub words_of {
    my ($dir) = @_;
    opendir(my $parts, $dir) or return;
    my $words = '';
    my $shared = 0;
    for my $part (sort readdir($parts)) {
        next unless $part =~ /^\d+\.(?:txt|path|shared-path)\z/;
        open(my $input, '<', "$dir/$part") or return;
        my $value = do { local $/; <$input> };
        if ($part =~ /\.txt\z/) {
            $words .= $value;
        } else {
            chomp $value;
            $shared = $part =~ /\.shared-path\z/;
            my ($text, $large) = file_text($value, $shared);
            return ($words, 1) if $large;
            $words .= $text // "($value could not be read)";
        }
    }
    $words =~ s/\n+\z// unless $shared;
    return ($words, 0, $shared);
}

open(my $list, '<', "$folder/sessions/$session.$when") or exit 0;
my $room = ${TEXT_HOOK_SESSION_CHARACTERS};
my @left;
while (my $hook = <$list>) {
    chomp $hook;
    next unless $hook =~ /^[a-z0-9-]+\z/;
    my ($words, $large, $shared) = words_of("$folder/words/$hook");
    next unless defined $words;
    my ($heading, $body) = split /\n/, $words, 2;
    next unless defined $body;
    my $length = units($words) + 2;
    if ($large || ($shared && units($body) > ${TEXT_HOOK_MAX_CHARACTERS}) || $length > $room) {
        push @left, $1 if $heading =~ /(«.*»)/;
        next;
    }
    $room -= $length;
    print "$words\n\n";
    if (open(my $log, '>>', "$folder/added.log")) {
        print $log time(), " $when $session $hook\n";
    }
}
if (@left) {
    my $more = @left - ${TEXT_HOOK_NAMES_SAID};
    print '[CLI Manager] No room for these hooks, so they were left out: ', join(', ', splice @left, 0, ${TEXT_HOOK_NAMES_SAID});
    print " and $more more" if $more > 0;
    print "\n";
}
`
