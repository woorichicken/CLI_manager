---
description: When deciding how much verification a change needs, or before claiming a feature "works" — which features are P1 and what proves each one
authority: Feature risk grades (P1–P3) and the per-feature proof maps under docs/verification/
status: active
owner: maintainer
last-reviewed: 2026-12-05
---

# 검증 지도

이 저장소에서 기능마다 무엇으로 「된다」를 증명하는지 적는다. 앱을 띄우고 몰아 보는 법은 하네스
[`.claude/skills/verify-climanager/SKILL.md`](../../.claude/skills/verify-climanager/SKILL.md) 가 맡는다 — 지도는 하네스 명령을 쓰고, 하네스는 기능을 모른다.
배포 관문과의 연결: [`docs/ship-bar.md`](../ship-bar.md) 의 `e2e-changed` 는 바뀐 기능에 지도가 있으면 그 지도의 「증명」 칸 명령이다.

## 등급은 손으로 매겼다

`verify-system` 의 `vsys.mjs scan` 은 이 저장소에서 **기능 0개**를 낸다(2026-12-05, `origin/main` b35a7a0 — E2E 309 개 전부 「기능에 못 붙임」).
도구가 Next 라우트·폰 `screens/`·`actions/` 로 기능을 묶기 때문이다. Electron 앱인 여기는 기능이 `src/main/*.ts`(IPC·저장·Control API·`phone/`)와
`src/renderer/src/components/<영역>/` 로 나뉘고, 시험은 루트 `AGENTS.md` 「Terminal Pipeline Testing」 표로 기능에 붙는다.
틀림은 `miss` 로 남겼다(`m26120414593` — `node ~/.claude/skills/verify-system/scripts/vsys.mjs misses`). 도구가 고쳐질 때까지 아래 표가 원본이다.

신호는 스킬과 같다(쓰기 · 권한 · 90일 5커밋). 단 이 앱에서 「쓰기」는 아래 넷으로 읽는다 — 정렬·펼침·탭 같은 앱 자신의 화면 상태(`config.json`)는 쓰기로 세지 않는다.

| 이 앱의 「쓰기」 | 왜 |
| --- | --- |
| 사용자 셸·에이전트에 입력이 들어간다(PTY) | 화면은 성공인데 명령이 안 들어갔거나 엉뚱한 곳(질문 메뉴)에 들어간다 |
| 사용자가 가진 파일을 고친다(`~/.claude/settings.json`·`~/.codex/config.toml` 등) | 되돌리기 어렵고 다른 프로그램이 깨진다 |
| 기기 밖으로 나가거나 밖에서 들어온다(폰·제보·원격 ssh·플러그인) | 접근 판정이 틀리면 남이 셸을 만진다 |
| 재시작 뒤에 살아남아야 하는 기록(스크롤백·세션 저장) | 「보였다」와 「남았다」는 다르다 |

권한 단어는 `docs/ship-bar.md` 설정의 `permissionSignal` 이다. 90일 커밋 수는 `git log --since=90.days --format=%h -- <경로> | wc -l`(2026-12-05 기준).

## 등급표

| 기능 | 등급 | 근거(쓰기 · 권한 · 90일 커밋) | 지도 |
| --- | --- | --- | --- |
| Control API — 세션 열기·입력·읽기·닫기 | P1 | PTY 입력 · token·Origin·X-Caller-Session · `ControlApiService` 71 + `ControlApiServer` 28 | [control-api](control-api.md) |
| 새 세션의 첫 말(시작 명령과 함께) | P1 | PTY 입력 · 두 번 시킬 위험 · 0600 파일 | [first-prompt](first-prompt.md) |
| Chat 보내기·질문 답 | P1 | PTY 입력 · awaitingInput · `ConversationService` 67 · `ChatView/` 136 | [chat-send](chat-send.md) · [회귀 검증](chat-regression.md) |
| 폰 접근·짝짓기 | P1 | 기기 밖 · token·tailscale·pairing·0600 · `phone/` 106 | [phone-access](phone-access.md) |
| 에이전트 훅 설치 | P1 | 사용자 설정 파일 · settings.json·config.toml · 0 (조용하지만 쓰기+권한) | [agent-hooks](agent-hooks.md) |
| 터미널 히스토리(미러·스크롤백 저장·복원) | P1 | 재시작 뒤 기록 · `TerminalMirror` 31 · `TerminalManager` 16 | 아직 없음 — `docs/backlog.md` 「검증 지도 2회차」 |
| 원격 세션(ssh·tmux)·원격 호스트 | P1 | 기기 밖 · 호스트 검사(`-oProxyCommand` 거절) · `RemoteSessions` 12 | 아직 없음 |
| 플러그인 설치·실행 | P1 | 기기 밖(git clone)·옆 프로세스 · sandbox·CSP · `plugins/` 8 | 아직 없음 |
| Autocron(예약 실행) | P1 | PTY 입력 · `CronService` 7 + `CronStore` 6 | 아직 없음 |
| 사이드바·세션 정리(폴더·관계·탭·핀) | P2 | 화면 상태만 · `Sidebar/` 115 | — |
| Board · Map | P2 | 읽기만 · `Board/` 17 · `Map/` 21 | — |
| 체크리스트 · 인박스 | P2 | `config.json` 기록(API 가 씀) · 1 · 3 | — |
| 받아쓰기·받아쓰기 기록 · 제보 위젯 | P2 | 로컬 파일 0600 · 제보는 밖으로(가림 `maskSecrets`) · 1~3 | — |
| Git 패널·Diff 리뷰 | P2 | 사용자 저장소에 git 명령 · 0 | — |
| 포트 모니터 · 사용량 표시 | P3 | 읽기만 · 0 | — |

P3 는 유닛·스모크로 충분하다 — E2E 를 더 쓰지 않는다. P2 는 하네스로 한 번 몰아 보기 + 회귀 하나.

## 이 저장소가 이미 정한 것(저장소 규칙이 이긴다)

- 변경 등급 T0~T3 와 관문은 `docs/ship-bar.md`. 기능 등급과 변경 등급 중 **높은 쪽**을 따른다.
- 불변식 시험(렌더링·훅·Control API·폰)은 루트 `AGENTS.md` 의 「Invariants」 절이 정한 스펙을 그대로 돌린다(ship-bar `invariant-specs`).
- **CI**는 `.github/workflows/ci.yml`의 터미널 14종(loop-counter·t1·t4·t5·t6·t7·t8·t9·t31·t75·t79·t623·t1410·t1440)과 `pnpm test:perf`를 돌린다. 폰은 접근·짝 끊기 유닛(t75·t79)까지이고 화면(t76)은 아니다. 지도의 증명 스펙 대부분(t15·t74·t76…)은 CI 에 없다 —
  「CI 초록」이 그 기능을 증명하지 않는다. 증명 칸 명령을 로컬에서 돌린다.
- **새 시험이 고침을 잡는지(옛 코드에서 실패) 보이는 일은 커밋한 뒤에 한다.** 옛 코드는 `git worktree add <tmp> origin/main` 을 빌드해 `CLIMANAGER_TEST_APP_ROOT=<tmp>`(helpers 가 그 폴더의 `out/` 를 띄움)로, 고침 하나만 빼 보는 돌연변이는 커밋 뒤 고쳐 빌드·실행하고 `git checkout HEAD -- <파일>` 로 되돌린다.
  커밋 전에 `git checkout -- <파일>` 로 돌연변이를 지우면 그 파일의 안 커밋한 고침도 같이 지워진다(2026-12-16 settings-api — Settings.tsx 고침 둘을 다시 적용).
  새 API 필드를 단언하는 시험은 옛 빌드에서 그 필드가 없어서 먼저 실패해, 고친 동작이 옛 빌드에서 틀렸는지는 안 보인다. 필드 단언을 뺀 임시 사본(`sed`, 끝나면 지움)으로 한 번 더 돌려 동작 실패를 본다(2026-12-16 #381 — 옛 빌드의 `409 exited`).
- **「보인다」·「없다」를 단언하는 함정 — 둘 다 옛 코드에서도 통과한다.** `toBeVisible` 은 다른 요소에 깔려도 통과한다: 폰 Chat 은 z-45 라
  그 아래 그린 것이 화면에 없는데도 초록이었다(T96 메모, 2026-12-17 T497 끊김 띠 — 두 번째). 화면에서 보이는지는 그 상자 가운데의
  `document.elementFromPoint` 가 그 요소 안인지로 잰다. 저절로 사라지는 알림(Chat 초안 알림 6초)의 「없음」을 재시도하는 `toHaveCount(0)` 로
  재면 사라질 때까지 기다려 통과한다 — 바로, 몇 번 나눠 읽는다(T497).
- **로컬 빨간불이 옛 빌드에서도 빨갛다고 「원래 실패」로 넘기지 않는다** — 이번 변경 탓이 아닐 뿐 결함이 아니라는 뜻은 아니다. CI 에 없는
  시험은 아무도 안 본다. 2026-12-17 T92 「Refreshing…」은 실제 결함이었다(새로고침 중 `/me` 가 먼저 와 effect 가 정리되며 끄는 코드가 건너뛰어짐) —
  origin/main 에서 3회 실패, 원인을 읽고 고치자 통과.
- 알려진 빨간불·CI 제외: `t2`·`t3`(녹화 fixture 가 gitignore — `docs/found-defects.md`).
- **릴리즈 사전 점검은 맥미니(Node 25 · 더 느림)에서 돈다** — 맥북 초록이 거기서도 초록이라는 뜻이 아니다(v1.52.0 에서 T490·T491 이 맥북 7/7 통과, 맥미니 실패).
  - Node 25 는 `--localstorage-file` 없이도 전역 `localStorage` 가 있고 `getItem` 이 없다. 유닛 시험의 대역은 「있나」가 아니라 `getItem` 이 함수인지로 판정한다 — `tests/terminal/fixtures/memory-local-storage.ts` 를 먼저 import 한다.
  - 한 세션의 보기(Terminal/Chat)를 헤더 `view-toggle` 로 판정할 때는 그 세션 줄을 먼저 눌러 앞에 둔다 — 토글은 앞에 있는 세션 것이다. 저장된 보기(`session-view-modes`)는 한 번 읽지 말고 기다려 읽는다(열린 직후엔 Chat 힌트가 아직 안 붙었다). 새 앱 스펙은 PR 전에 `--repeat-each=2` 로 한 번 돌린다.
