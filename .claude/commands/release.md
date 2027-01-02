---
description: 릴리즈 — 빌드·공증·GitHub 게시·R2·웹사이트·changelog
---

# Release

전부 스크립트로 돈다. 손으로 하지 말 것 — 스크립트가 들고 있는 전제조건과 검증을
빠뜨리기 쉽고, 빠뜨리면 비싸다. 절차와 근거는 `.claude/rules/deploy-workflow.md`.

다음 필수 판의 GitHub 글과 웹사이트 변경 내역은 `release.cjs`가 도구 검사 때 찍는
`Previous required tag for release notes`의 **앞 필수 태그**부터 살핀다.
그 사이 선택 판에 먼저 담겼고 이번에도 들어 있는 변경을 포함한다.
태그를 못 읽었으면 GitHub에서 앞 필수 판을 확인한다.

## 제보 — 스크립트가 안 챙긴다

```bash
S=~/.claude/skills/feedback-cycle/scripts
P=3fa1c5e0-971e-45df-a514-675b18af0085

# 빌드 전: 마지막 회차 뒤 들어온 제보를 「이번에 넣음 / 다음 회차」로 가른다
node $S/feedback-table.mjs --project $P

# post-release 뒤: 고친 내용이 들어간 커밋으로 닫는다. 먼저 --dry-run
node $S/close-feedback.mjs --repo ~/Downloads/CLImanger --sha <커밋> --ids <id8,…> --project $P \
  --by <승인한 사람> --note "<확인한 내용 한 줄>"
```

v1.26.1 에서 둘 다 빠졌다. 3회차 뒤 제보 4건을 안 본 채 빌드했고, 고친 제보 17건은 「릴리즈 끝」 보고 약 9시간 뒤에 닫았다.

## 릴리즈 뒤 할 일 — `docs/release-todos.md`

머지됐지만 릴리즈 전이라 밖(스킬·`clim`·본부 문서)에 아직 가르치면 안 되는 일이 거기 쌓인다. 옛 앱은 모르는 필드·쿼리를
**조용히 무시**해서(예: `?role=work` → 전체 목록) 먼저 고치면 틀린 결과가 난다. 릴리즈 노트를 쓸 때 읽어 이번 판에 든 줄을 고르고,
새 판을 설치한 뒤 각 줄의 「Waits for」 확인을 돌려 통과한 줄만 하고 지운다(커밋 메시지에 한 일).

## 순서

아래는 필수 판이다. 선택 판도 번호는 X.Y.Z로 짓고 **게시하는 명령에** `--optional`을 붙인다.
`--build`에만 붙이면 게시할 때 필수 판으로 나간다. 선택 판은 `post-release.cjs`가 R2·사이트·changelog를
건너뛴다. `update-hosts.cjs`는 선택 판도 지정한 번호대로 넣는다.
선택 판을 내기 전에 03:05 새벽 릴리즈가 다음 필수 판에 그 내용을 실어도 되는지 확인한다.
급한 수정과 게시 검증은 [운영 문서](../../docs/operations/AGENTS.md#optional-releases)를 따른다.

```bash
# 준비 상태 확인 (아무것도 안 바꿈) — 테스트는 아래 --build 가 한 번 돌린다.
# --skip-tests 없이 돌리면 전체 스위트(약 8분)를 --check·--build 에서 두 번 돈다(2026-10-21 v1.14.2)
node scripts/release.cjs --check --skip-tests

# 빌드 — 약 10분. 세션 타임아웃에 안 죽게 분리 실행
nohup sh -c 'node scripts/release.cjs --version X.Y.Z --build > /tmp/build.log 2>&1; \
  echo "EXIT=$?" >> /tmp/build.log; touch /tmp/build.done' >/dev/null 2>&1 &
disown

# 끝나면 EXIT= 줄로 결과 확인 (배경 작업 알림의 종료코드는 래퍼 것이다)
grep EXIT= /tmp/build.log

# 게시 — 몇 초
node scripts/release.cjs --version X.Y.Z --publish --notes /tmp/release-notes.md

# 배포 — R2 · 웹사이트 링크 · changelog. 이것도 분리 실행한다:
# DMG 두 개(약 230MB)를 한 번에 PUT 해서 느린 회선에선 수십 분 걸리고 끊기면 write EPIPE 로 실패한다(실패해도 사이트는 안 건드려 다시 돌리면 된다).
# 그동안 사람이 앱 업데이트를 설치하면(재시작) 앱 터미널의 자식 프로세스가 같이 죽는다 — 2026-10-21 v1.15.0 에서 한 번 EPIPE, 한 번 재시작으로 끊겼다
DATABASE_URL=... nohup sh -c 'node scripts/post-release.cjs --version X.Y.Z --notes /tmp/changelog.json > /tmp/post.log 2>&1; \
  echo "EXIT=$?" >> /tmp/post.log' >/dev/null 2>&1 &
disown

# 연결된 맥 업데이트(2026-12-19 사람 결정) — Remote hosts 에 켜져 있고 「그 맥 CLI Manager」인 맥들을 우리가 올린다.
# 이 맥은 대상 아님(사람이 앱에서). 먼저 --check 로 무엇을 할지 보고, 「ask a person」 줄이 있으면 멈추고 묻는다.
node scripts/update-hosts.cjs --version X.Y.Z --check
node scripts/update-hosts.cjs --version X.Y.Z
```

## 원격(맥미니)에서 돌릴 때

맥미니(ssh `macmini-company` · `macmini-june`)에서도 같은 두 스크립트로 릴리즈한다. 한 번에 한 기계만 — 게시가 그 기계의 `main` 에 커밋·태그를 push 하므로
다른 기계에서 동시에 돌면 둘째가 `local main is behind origin` 으로 멈춘다.

ssh 로 들어가면 `~/.zshrc` 를 안 읽고 로그인 키체인이 잠겨 있다(0024 실측). 그래서 비밀값은 파일·셸 설정에 두지 않고, 명령마다 1Password `Agents` 볼트에서
서비스 계정(`op-agent`, 기기마다 토큰 하나)으로 읽어 그 프로세스 환경에만 넣는다 — 래퍼 `~/.local/bin/clim-release-env`(아래가 원본):

| 1Password `Agents` 항목 | 들어 있는 것 |
| --- | --- |
| `CLI Manager release` | `CSC_KEY_PASSWORD` · `APPLE_TEAM_ID` · `R2_*` 넷 · `VITE_DP_FEEDBACK_URL`·`_KEY` · `DATABASE_URL`(changelog) |
| `CLI Manager release - DeveloperID.p12` (문서) | 서명 인증서 — 래퍼가 0600 임시 파일로 꺼내 `CSC_LINK` 로 준다. 만료 2027-02-01 |
| `CLI Manager - Apple 공증 앱 전용 암호` | `APPLE_ID`(username) · `APPLE_APP_SPECIFIC_PASSWORD`(password) |

래퍼는 p12 를 임시 키체인에도 넣는다(`release.cjs` 가 `security find-identity` 로 Developer ID 를 찾는다 — june 로그인 키체인엔 없다).
끝나면 키체인 검색 목록을 되돌리고 임시 폴더를 지운다. `PYTHON_PATH=/usr/bin/python3`(회사 맥미니 Homebrew python 3.14.7)와 keg-only `libpq` 의 `psql` 도 맞춘다.
회사 맥미니는 CLT 16(Swift 6.1)이 기본 SDK 26.2 를 못 읽어 받아쓰기 헬퍼(`build-dictation.cjs`) 빌드가 실패한다 — 래퍼가 읽을 수 있는 SDK(15.5)를 `SDKROOT` 로 고른다.

```bash
ssh macmini-company
cd ~/Downloads/CLImanger && git pull --ff-only origin main
clim-release-env --selftest                                          # ssh 세션에서 실제 서명(타임스탬프 포함)까지
clim-release-env node scripts/release.cjs --check --skip-tests       # Preflight passed 여야 빌드한다

nohup sh -c 'clim-release-env node scripts/release.cjs --version X.Y.Z --build > /tmp/build.log 2>&1; \
  echo "EXIT=$?" >> /tmp/build.log' >/dev/null 2>&1 &
clim-release-env node scripts/release.cjs --version X.Y.Z --publish --notes /tmp/release-notes.md
nohup sh -c 'clim-release-env node scripts/post-release.cjs --version X.Y.Z --notes /tmp/changelog.json > /tmp/post.log 2>&1; \
  echo "EXIT=$?" >> /tmp/post.log' >/dev/null 2>&1 &
```

- 공증 앱 암호는 Apple ID 암호를 바꾸면 전부 폐기된다. 새로 발급하면 위 항목 하나만 고친다 — 맥미니는 다음 실행부터 새 값을 읽는다.
- `post-release.cjs` 는 `~/Downloads/solhun-web-page` 체크아웃과 gitignore 된 `.claude/skills/upload-to-r2/scripts/upload-to-r2.js`(값 없음, env 로 읽음)가 그 기계에 있어야 한다. 두 맥미니 모두 있다(2026-12-18).
- 새 기계에 깔 때는 아래를 `~/.local/bin/clim-release-env`(755)로 둔다. `op-agent` 설정은 `device-onboard` 스킬.
- 실측 안 된 것: ssh 세션에서 `--build` 의 전체 시험(Electron 창)과 실제 공증 제출 — 첫 원격 빌드 때 확인한다.
- 맥북은 지금처럼 `~/.zshrc` 값으로 돈다 — 래퍼는 맥북 키체인용 `op-agent` 로도 돌지만 맥북에서 바꾼 적은 없다.

<details><summary><code>clim-release-env</code> 원본</summary>

```sh
#!/bin/sh
# clim-release-env — run a CLI Manager release command with its secrets read from 1Password.
#
#   clim-release-env node scripts/release.cjs --check --skip-tests
#   clim-release-env --selftest          # sign a throwaway binary with the release identity
#
# Why: over ssh the login keychain is locked and ~/.zshrc is not read, so the
# Mac mini has neither the env the release scripts need nor a usable identity.
# Every value comes from the Agents vault through op-agent (service account,
# token per command) and lives only in this process's environment:
#   - CSC_LINK points at a 0600 copy of the .p12 in a private temp directory.
#   - A temp keychain holds the same identity for the duration of the command,
#     because release.cjs asks `security find-identity` for a Developer ID and
#     electron-builder imports CSC_LINK into its own keychain anyway.
#   - The user keychain search list is restored and the temp dir removed on exit.
# Nothing is printed except names, lengths and pass/fail lines.
set -eu
umask 077

OP=${OP_AGENT:-$HOME/.local/bin/op-agent}
RELEASE_ITEM=jbcrjrtxgbt3mulycne62csley   # Agents / "CLI Manager release"
APPLE_ITEM=vkz2jkax2azw33ejjh47scfmmq     # Agents / "CLI Manager - Apple 공증 앱 전용 암호"
P12_DOC=elrpwdvfgnnk754mdsx73bz7ou        # Agents / "CLI Manager release - DeveloperID.p12"

[ $# -gt 0 ] || { echo 'usage: clim-release-env <command…> | --selftest' >&2; exit 2; }
[ -x "$OP" ] || { echo "clim-release-env: $OP not found (device-onboard sets it up)" >&2; exit 1; }

T=$(mktemp -d "${TMPDIR:-/tmp}/clim-release.XXXXXX")
KC="$T/release.keychain-db"
OLD_LIST="$T/keychains.txt"
security list-keychains -d user | sed -e 's/^[[:space:]]*"//' -e 's/"[[:space:]]*$//' > "$OLD_LIST"

cleanup() {
    status=$?
    trap - EXIT INT TERM HUP
    if [ -s "$OLD_LIST" ]; then
        IFS='
'
        # Split on newlines only: one keychain path per line.
        # shellcheck disable=SC2046
        security list-keychains -d user -s $(cat "$OLD_LIST") 2>/dev/null || true
        unset IFS
    fi
    [ -e "$KC" ] && security delete-keychain "$KC" 2>/dev/null || true
    rm -rf "${T:?}"
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

read_secret() { "$OP" read "op://Agents/$1/$2"; }

for name in CSC_KEY_PASSWORD APPLE_TEAM_ID R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET_NAME \
    VITE_DP_FEEDBACK_URL VITE_DP_FEEDBACK_KEY DATABASE_URL; do
    value=$(read_secret "$RELEASE_ITEM" "$name") || { echo "clim-release-env: cannot read $name" >&2; exit 1; }
    [ -n "$value" ] || { echo "clim-release-env: $name is empty" >&2; exit 1; }
    export "$name=$value"
done
APPLE_ID=$(read_secret "$APPLE_ITEM" username) || exit 1
APPLE_APP_SPECIFIC_PASSWORD=$(read_secret "$APPLE_ITEM" password) || exit 1
export APPLE_ID APPLE_APP_SPECIFIC_PASSWORD
unset value

"$OP" document get "$P12_DOC" --out-file "$T/DeveloperID.p12" >/dev/null || { echo 'clim-release-env: cannot read the .p12' >&2; exit 1; }
chmod 600 "$T/DeveloperID.p12"
export CSC_LINK="$T/DeveloperID.p12"

KC_PASS=$(openssl rand -hex 24)
security create-keychain -p "$KC_PASS" "$KC"
security set-keychain-settings -lut 21600 "$KC"
security unlock-keychain -p "$KC_PASS" "$KC"
security import "$CSC_LINK" -k "$KC" -P "$CSC_KEY_PASSWORD" -T /usr/bin/codesign -T /usr/bin/security >/dev/null
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$KC_PASS" "$KC" >/dev/null
IFS='
'
# shellcheck disable=SC2046
security list-keychains -d user -s "$KC" $(cat "$OLD_LIST")
unset IFS KC_PASS
IDENTITY=$(security find-identity -v -p codesigning "$KC" | awk '/Developer ID Application/ { print $2; exit }')
[ -n "$IDENTITY" ] || { echo 'clim-release-env: the .p12 holds no valid Developer ID Application identity' >&2; exit 1; }

# Homebrew python can fail to import plistlib (docs/operations/AGENTS.md); the DMG step needs it.
if [ -z "${PYTHON_PATH:-}" ] && /usr/bin/python3 -c 'import plistlib' 2>/dev/null; then
    export PYTHON_PATH=/usr/bin/python3
fi

# post-release.cjs calls psql from PATH; Homebrew's libpq is keg-only.
if ! command -v psql >/dev/null 2>&1 && [ -x /opt/homebrew/opt/libpq/bin/psql ]; then
    PATH="/opt/homebrew/opt/libpq/bin:$PATH"
    export PATH
fi

# The dictation helper is Swift. A Swift 6.1 compiler (CLT 16.x) cannot load the macOS 26 SDK a
# newer CLT made the default (macmini-company 2026-12-18), so pick the newest SDK it can read.
if [ -z "${SDKROOT:-}" ]; then
    printf 'print(1)\n' > "$T/sdk-probe.swift"
    if ! xcrun swiftc -typecheck "$T/sdk-probe.swift" >/dev/null 2>&1; then
        # shellcheck disable=SC2012 # SDK folder names are plain
        for sdk in $(ls -d /Library/Developer/CommandLineTools/SDKs/MacOSX[0-9]*.*.sdk 2>/dev/null | sort -r -V); do
            if SDKROOT="$sdk" xcrun swiftc -typecheck "$T/sdk-probe.swift" >/dev/null 2>&1; then
                SDKROOT=$sdk
                export SDKROOT
                echo "clim-release-env: default SDK unusable by swiftc — SDKROOT=$sdk"
                break
            fi
        done
    fi
fi

if [ "$1" = --selftest ]; then
    cp /bin/echo "$T/probe"
    codesign --force --options runtime --timestamp --keychain "$KC" -s "$IDENTITY" "$T/probe"
    codesign --verify --strict "$T/probe"
    codesign -dvv "$T/probe" 2>&1 | grep -E '^(Authority=Developer ID Application|TeamIdentifier|Timestamp)'
    echo 'selftest: signed with the release identity over this session'
    exit 0
fi

set +e
"$@"
status=$?
set -e
exit "$status"
```

</details>

## 사용자에게 물을 것

- 버전 번호 (기본 patch, 기능 추가면 minor)
- 릴리즈 노트 내용 — GitHub용 Markdown과 changelog용 JSON 두 가지

## 에이전트 셸의 샌드박스 밖에서 돌린다

Claude Code 의 Bash 샌드박스 안에서는 `node_modules/.bin/electron-builder` 가 시작하자마자 `Killed: 9`(137)로 죽는다 — 같은 파일을 이름만 바꾸거나
`sh` 로 부르면 살고, 샌드박스 밖에서는 정상이다. 빌드 로그에는 `sh: line 1: … Killed: 9  electron-builder --mac` 한 줄만 남아 메모리 부족처럼 보인다
(2026-11-13 v1.33.0: 그렇게 읽고 두 번 다시 돌렸다). `--build`·`--publish`·`post-release.cjs` 는 샌드박스를 끈 호출(`dangerouslyDisableSandbox`)로 띄운다.
같은 날 샌드박스 안 전체 시험에서 T106·T107·T81 10건이 실패했고 따로 돌리니 52/52 통과했다 — 시험도 샌드박스 밖에서 돌려야 판정이 깨끗하다.

## 실패하면

스크립트가 알아서 멈추고 되돌린다. 게시된 것이 없다는 뜻이므로 원인만 고쳐 다시 돌리면 된다.
빌드 실패 시 산출물은 `release-failed-<timestamp>/`에 남으니 확인 후 지운다.
