---
name: verify-climanager
description: CLI Manager(Electron 데스크톱 앱 · 폰 페이지)를 실사용 앱과 격리해 띄우고, AI Control API(clim)·CDP 로 사용자처럼 몰아 보고, 증거(화면 + 다시 읽은 config.json)를 저장소 밖에 남긴다. 「앱에서 된다」를 확인해야 할 때, 버그를 재현할 때, docs/verification 의 기능을 증명할 때, verify-system 의 plan 이 「하네스로 몰아 보기」를 요구할 때 쓴다.
---

# verify-climanager — CLI Manager 를 띄우고 몰아 보는 법

기능마다 무엇을 보면 통과인지는 `docs/verification/*.md` 가 정한다. 이 파일은 **어떻게 띄우고 누르고 증거를 남기나**만 적는다.
자동 회귀는 이미 있다 — `tests/terminal/` 의 Playwright Electron 시험(루트 `AGENTS.md` 「Terminal Pipeline Testing」). 그 경로를 지나는 스펙이 있으면 손으로 몰기 전에 그걸 돌린다.

**가장 큰 위험은 실사용 앱을 모는 것이다.** 이 Mac 에서는 지금 사람과 다른 세션들이 CLI Manager 를 쓰고 있고, `clim` 은 기본으로 그 앱(`~/.climanager/control-api.json`)을 본다.
하네스는 항상 **격리한 두 번째 인스턴스**를 띄운다 — 저장소(`CLIMANGER_TEST_USERDATA`)·발견 파일(`CLIMANAGER_HOME`)·창(`CLIMANGER_TEST_HEADLESS=1`) 셋 다.

## 띄우기

워크트리에서 한다(주 체크아웃에서 빌드·실행하지 않는다). 새 워크트리는 설치 뒤 네이티브 모듈을 Electron 판으로 다시 빌드한다 — 안 하면 `node-pty` 가 Node ABI 로 남아 터미널이 안 뜬다.

```bash
pnpm install --frozen-lockfile && pnpm exec electron-builder install-app-deps   # 처음 한 번
pnpm build                                                                       # out/ 을 띄운다 — 코드를 바꿨으면 다시

R=$(mktemp -d /tmp/verify-climanager-XXXXXX); mkdir -p $R/userData $R/home $R/ws    # 실행마다 새 폴더 — 고정 경로를 지우면 다른 세션의 살아 있는 앱을 지운다
P=9333; while lsof -nP -iTCP:$P -sTCP:LISTEN -t >/dev/null; do P=$((P+1)); done; echo $P > $R/cdp.port   # 비어 있는 CDP 포트
cat > $R/userData/config.json <<EOF
{"workspaces":[{"id":"ws-verify","name":"verify-ws","path":"$R/ws","sessions":[],"createdAt":1700000000000}],
 "playgroundPath":"$R/ws","customTemplates":[],
 "settings":{"theme":"dark","fontSize":14,"defaultShell":"zsh","hasCompletedOnboarding":true,"showHomeWorkspace":false,"controlApi":{"enabled":true,"port":0}}}
EOF
CLIMANGER_TEST_USERDATA=$R/userData CLIMANAGER_HOME=$R/home CLIMANGER_TEST_HEADLESS=1 \
  nohup ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron out/main/index.js --remote-debugging-port=$P > $R/app.log 2>&1 &
echo $! > $R/app.pid; disown
```

- 준비됨: `$R/home/control-api.json` 이 생기고 `$R/app.log` 에 `[control-api] listening on http://127.0.0.1:<포트>` (몇 초)
- `controlApi.port: 0` 이라 포트는 매번 다르다 — 실사용 앱(47821)과 안 겹친다. CDP 포트는 위 줄이 9333 부터 비어 있는 것을 고른다(`$R/cdp.port`)
- 창은 숨김이다 — 사람 화면에 안 뜨고 포커스를 뺏지 않는다. 눈으로 볼 때만 `CLIMANGER_TEST_HEADLESS=0`(사람에게 말하고)
- 두 개를 나란히 띄울 수 있다 — `R` 는 실행마다 새로, CDP 포트는 비어 있는 것으로. `R` 를 다른 셸에서 쓰려면 경로를 적어 둔다(`echo $R`). 다만 같은 실제 `~/.claude` 를 **읽는다**(대화 기록 검사 — 쓰지는 않는다, 훅 설치는 시험 모드에서 거부된다)
- 이 방식으로 띄운 앱은 앱 판이 아니라 **Electron 판**(`out/main/index.js` 를 직접 실행 — 예 v39.8.10)을 말한다. `clim doctor` 와 Settings 아래 판 표시가 그렇다 — 결함이 아니다(qa-1217)
- 에이전트를 진짜로 띄우지 않으려면 T491 처럼 가짜 `claude`·`codex` 를 PATH 맨 앞에 둔다: 앱을 `HOME=$R/fakehome CLAUDE_CONFIG_DIR=… CODEX_HOME=…` 로 띄우고 `$R/fakehome/.zshrc` 에 `export PATH="$R/bin:$PATH"`, `$R/bin/claude` 는 `scripts/mock-cli/chat-mock.cjs` 를 부르는 node 스크립트(`--session-id` 로 기록 파일 이름). 가짜 codex 가 기록을 `$CODEX_HOME/sessions` 밖에 쓰면 대화가 안 묶여 Chat 에 답이 안 뜬다 — 시험 도구 탓이다(qa-1217)

## 점검

몰기 전에, 그리고 무언가 이상할 때마다 먼저 돌린다. 읽기만 한다.

```bash
C=~/.claude/skills/climanager-session/scripts/clim.mjs
CLIMANAGER_HOME=$R/home node $C doctor                       # 「발견파일 $R/home/control-api.json (앱 pid N)」
cat $R/app.pid                                               # 위 N 과 같아야 한다 — 다르면 남의 앱을 보고 있다
lsof -a -p $(cat $R/app.pid) -d cwd -Fn | tail -1            # n<내 워크트리 경로> — 다른 워크트리의 out/ 이면 멈춘다
```

- `clim` 앞의 `CLIMANAGER_HOME=$R/home` 은 **명령마다** 붙인다. `export` 하지 않는다 — 같은 셸의 다음 `clim`(팀장 보고 등)이 격리 앱으로 간다
- `doctor` 가 `~/.climanager/control-api.json` 을 말하면 격리가 빠진 것이다 — 아무것도 보내지 말고 멈춘다

## 몰기

- **이미 있는 스펙이 그 경로를 지나가면 그걸 돌린다** — `pnpm build` 뒤 `heavy-run -- pnpm exec playwright test tests/terminal/<스펙> --workers=1`.
  어느 스펙인지는 그 기능 지도의 「증명」 칸, 지도가 없으면 루트 `AGENTS.md` 의 시험 표. 스펙은 저마다 임시 저장소로 앱을 띄우고 닫는다 — 위 「띄우기」가 필요 없다
- 앱 동작(세션·입력·화면)은 Control API 로 — `clim`(climanager-session 스킬). 앱 터미널 안에서 부르면 봉투 머리가 붙으니 셸 세션에는 `env -u CLIMANAGER_SESSION_ID … --no-envelope`:
  ```bash
  CLIMANAGER_HOME=$R/home node $C open $R/ws --command zsh --name verify-shell --no-policy --no-group      # → 세션 id
  env -u CLIMANAGER_SESSION_ID CLIMANAGER_HOME=$R/home node $C send <id> 'echo VERIFY-$((6*7))' --no-envelope
  env -u CLIMANAGER_SESSION_ID CLIMANAGER_HOME=$R/home node $C read <id> --lines 10                     # VERIFY-42 가 보이면 입력이 PTY 에 닿았다
  env -u CLIMANAGER_SESSION_ID CLIMANAGER_HOME=$R/home node $C close <id>
  ```
- 화면 누르기·캡처는 CDP 로 숨긴 창에 붙는다 — `AGENT_BROWSER_SESSION=<이름>` 환경변수로 세션을 준다(`$AB` 처럼 변수로 펼치지 않는다):
  ```bash
  export AGENT_BROWSER_SESSION=verify-climanager
  agent-browser --cdp $(cat $R/cdp.port) snapshot                         # 역할·이름으로 고른다 — 좌표·탭 순서 금지
  agent-browser --cdp $(cat $R/cdp.port) find text verify-shell click     # 사이드바 세션 줄
  agent-browser --cdp $(cat $R/cdp.port) screenshot <증거 위치>/after.png
  ```
- 메뉴를 여는 버튼(폴더 줄 + 등)은 `agent-browser … click @ref` 로 누른다 — `eval` 의 `.click()` 은 좌표가 (0,0) 이라 메뉴가 창 왼쪽 위에 뜨고, 뒤에 다른 키를 누를 때 다시 보이기도 한다(실제 마우스로는 재현 안 됨 — 결함으로 올리지 않는다). `screenshot` 경로는 절대 경로로 준다(상대 경로는 데몬 폴더 기준이라 「No such file」)(qa-1217)
- 거절은 `curl` 로 본다 — 토큰은 `$R/home/control-api.json`(값을 출력·보고서에 옮기지 않는다):
  토큰 없음·틀린 토큰 401 · 맞는 토큰 + `Origin: https://evil.example` 의 input 403
- 폰 화면은 T76 처럼 앱 안 390×844 창(CDP 터치)으로 — 손으로는 `phone-qa` 스킬. 합성 클릭·스와이프는 터치 증거가 아니다
- 단계마다 그 뒤에 보이는 결과를 적는다

## 증거

- 위치: **저장소 밖** `~/Downloads/_verify/climanager/<기능>/<YYMMDDHHMMSS>/` — `tests/terminal/results/` 도 커밋하지 않는 폴더지만 증거는 거기 두지 않는다(시험이 덮어쓴다)
- 명령과 출력: 단계마다 `NN-<무엇>.txt` 에 `$ 명령` 한 줄 + 출력 + `exit=$?`
- 화면: `agent-browser --cdp $(cat $R/cdp.port) screenshot` · `snapshot > NN-app.aria.txt`
- **부수효과를 다시 읽는다** — 이 앱의 「DB」는 `$R/userData/config.json`(세션·`aiControl`·체크리스트·인박스…). 화면이나 API 응답의 「ok」만으로는 부족하다.
  `python3 -c "import json;d=json.load(open('$R/userData/config.json'));print([s['id'] for w in d['workspaces'] for s in w['sessions']])"`
  셸 입력은 셸이 계산해야 나오는 값(`$((6*7))` → 42)으로 본다 — 친 글이 화면에 메아리친 것과 실행된 것을 가른다
- **정리 전에** `config.json`·`app.log` 를 증거 폴더로 복사한다 — `$R` 는 `/tmp` 라 언제 지워질지 모른다
- 무엇을 했는지 `<위치>/steps.md` 에 표로

## 정리

```bash
kill $(cat $R/app.pid); sleep 5; ps -p $(cat $R/app.pid) >/dev/null && kill -9 $(cat $R/app.pid); sleep 1; ps -p $(cat $R/app.pid) >/dev/null && echo "still alive" || echo gone   # 내가 띄운 PID 만
AGENT_BROWSER_SESSION=verify-climanager agent-browser close
lsof -nP -iTCP:$(cat $R/cdp.port) -sTCP:LISTEN -t           # 비어 있어야 한다
```

- SIGTERM 만으로는 안 꺼진다(터미널 데몬 스위치가 꺼진 기본값 — macOS 에서 창만 닫히고 앱이 남아 API 가 계속 답한다, main 판도 같음 · bots-talk-1217 B-2). 그래서 5초 뒤 같은 PID 에 `-9`
- `pkill Electron`·`pkill -f electron` 금지 — 사람이 쓰는 CLI Manager 와 다른 세션의 시험 앱까지 죽는다
- 앱을 끈 뒤 `rm -rf "${R:?}"` 로 이번 실행 폴더만 지운다(증거를 복사한 뒤)
- 앱이 정상 종료하면 `$R/home/control-api.json` 이 지워진다. 남아 있으면 앱이 죽은 것이다(다음 `doctor` 가 낡은 pid 를 말한다)
- **증거 폴더는 지우지 않는다** — 정리 뒤 `ls <위치>` 가 비어 있으면 정리가 틀린 것이다

## 증명 기록

| 날짜 | 기능 | 무엇을 몰았나 | 증거 |
| --- | --- | --- | --- |
| 2026-12-05 | `control-api` | 격리 앱 → clim open → send `echo VERIFY-$((6*7))` → 화면 `VERIFY-42` → config.json 세션 + `aiControl` → 거절 401·401·403(화면에 글 0) → close → config.json 세션 0 · 같은 날 `t15` 1 passed | `~/Downloads/_verify/climanager/control-api/261205000139/` |

## 도우미

- `vsys.mjs`(전역 스킬 `verify-system`): `prove-check .claude/skills/verify-climanager --evidence <위치>`.
  `scan`·`plan` 은 이 저장소에서 기능을 0개로 센다(Electron — miss `m26120414593`) — 등급은 `docs/verification/README.md` 의 손 등급표를 쓴다
- 배포 기준: `docs/ship-bar.md` — `e2e-changed` 관문이 지도의 「증명」 칸 명령이다
- 앱 조작 클라이언트: `climanager-session` 스킬의 `clim`(이 저장소 밖)
