---
description: When changing or proving the AI Control API (REST /v1 · MCP /mcp) — what "it works" means and which command proves it
authority: Proof map for the Control API feature (sub-features, drive steps, proof, gaps)
status: active
owner: maintainer
last-reviewed: 2026-12-28
---

# control-api

다른 AI(총괄·팀장·작업 세션)가 로컬 HTTP(`127.0.0.1` · 토큰)로 이 앱의 세션을 열고, 셸·에이전트에 입력하고, 화면을 읽고, 닫는다.
계약은 [`docs/architecture/control-api.md`](../architecture/control-api.md), 결정은 [`0005`](../decisions/0005-ai-control-api-local-http.md)·[`0006`](../decisions/0006-control-api-reaches-every-session.md)·[`0007`](../decisions/0007-api-cleans-up-only-its-own-registrations.md).

## 사실

- 증명 등급: **P1** — 손 등급(도구 0건 · miss `m26120414593`). PTY 입력 · token·Origin·X-Caller-Session · 90일 `ControlApiService.ts` 71 · `ControlApiServer.ts` 28 커밋
- 서버: `src/main/ControlApiServer.ts`(HTTP·토큰·Host/Origin) · `src/main/ControlApiService.ts`(세션 조작) · `src/main/controlApiMcp.ts`(MCP)
- 쓰는 것: 세션 PTY 입력 · `config.json` 의 `workspaces[].sessions[]`(`aiControl` 표시) · 발견 파일 `$CLIMANAGER_HOME/control-api.json`(0600, 토큰)
- 클라이언트: `climanager-session` 스킬의 `clim`(`~/.claude/skills/climanager-session/scripts/clim.mjs`) — 이 저장소 밖

## 하위 기능

- `open` — `POST /v1/sessions` 폴더·명령·템플릿으로 세션을 연다. 첫 프롬프트는 「명령이 자식으로 떴고 2초 조용」일 때만(불변식 4)
- `input` — `POST /v1/sessions/:id/input` 글 + Enter. 화면에 질문이 떠 있으면 409(불변식 3). 같은 세션의 동시 입력은 순서대로 하나씩(T288). 터미널 데몬이 셸을 데려간 `hostLost` 세션은 Enter 하나만 받아 새 셸을 띄우고, 그 전에 들어온 글은 어느 셸에도 안 친다(T1552 유닛 · 앱). 에이전트가 있던 세션은 에이전트가 앞에 보일 때까지 글을 거절하고, 봇 세션은 셸을 안 띄운다(T1555)
- `read` · `wait` — 미러 화면(사용자가 보는 것)을 읽고, 쉴 때까지 기다린다
- `close` · `release` — 세션 종료·삭제 / AI 표시 떼기(걸린 `wait` 는 409 로 끊김)
- `workspaces` — 자기가 등록한 워크스페이스만 해제(사용자 것은 403 · 불변식 7)
- `gate` — 토큰 없음·틀림 401 · 남의 Host 403 `forbidden_host` · 남의 Origin 403 `forbidden_origin` · 기본 꺼짐(불변식 1)

## 사용자 경로

- 사람: Settings › Agents › 「Enable AI Control API」 스위치 → 발견 파일이 생긴다
- AI: `clim open <폴더> --command … ` → `clim send` → `clim wait` · `clim read` → `clim close`
- 사이드바에서는 AI 가 만진 세션 줄에 로봇 아이콘(표시일 뿐 권한이 아니다 — 0006)

## 몰아보는 법

하네스 `verify-climanager` 의 「띄우기」로 **격리한 앱**을 띄운 뒤(실사용 앱이 아니다 — `clim` 앞에 매번 `CLIMANAGER_HOME=<격리 폴더>`):

1. `clim doctor` — 발견 파일의 pid 가 내가 띄운 PID 인가
2. `clim open <격리 폴더>/ws --command zsh --name verify-shell --no-policy --no-group` → 세션 id
3. `clim send <id> 'echo VERIFY-$((6*7))' --no-envelope` → `clim read <id>` 에 `VERIFY-42`(셸이 계산했으니 입력이 PTY 에 닿았다)
4. `config.json` 을 다시 읽는다 — 그 세션이 저장돼 있고 `aiControl.client = clim`
5. 거절 셋 — 토큰 없음 401 · 틀린 토큰 401 · 맞는 토큰 + `Origin: https://evil.example` 의 input 403, 그리고 화면에 그 글이 **없다**
6. `clim close <id>` → `config.json` 에서 세션이 빠짐

## 증명

- **자동(ship-bar `e2e-changed`)**: `pnpm build` 뒤
  `heavy-run -- pnpm exec playwright test tests/terminal/t15-control-api.spec.ts --workers=1`
  — 워크스페이스 등록·해제를 만졌으면 `t21-control-api-workspaces.spec.ts` 도(루트 `AGENTS.md` 「AI Control API Invariants」)
- 화면: 사이드바에 AI 표시 세션 · 그 터미널에 `VERIFY-42`
- **저장: 다시 읽은 `config.json`** — 열면 세션 + `aiControl`, 닫으면 없음
- 거절: 401 · 401 · 403 과 화면에 거절된 글 0회

## 지금 있는 것과 빈칸 (2026-12-05 대조)

| 하위 기능 | 지금 | 빈칸 |
| --- | --- | --- |
| open · input · read · wait · close · release | E2E `t15-control-api`(2026-12-05 이 워크트리에서 1 passed · 25.7s) · `t19`(Enter 재시도·Codex 신뢰 질문) · `t22`(연 세션) · `t288`(동시 입력 순서) · `t290`(관계 API) | **CI 에 없다**(ci.yml 9종에 t15 없음) — 로컬 증명뿐 |
| workspaces | E2E `t21-control-api-workspaces` · `t60`(세션 폴더) | 이번 회차엔 안 돌림 |
| gate | `t15`(토큰·Host·Origin) · `t141`(깨진 `%` 경로 400) | — |
| plugins (`GET /v1/plugins` · `GET /v1/plugins/:id/log` · MCP `list_plugins` · `plugin_log`) | 유닛 `t371-plugin-log-api-unit`(401/404/400/503 · `maskSecrets` 가림 · 200줄 상한 · 초당 20줄 상한 · MCP) · 앱 E2E `t371-plugin-log-api`(실제 `climanager-plugin://` iframe `console.error` + `throw` → `[panel]` 두 줄 · 토큰 주소 미노출) + 기존 `t218-plugins-unit` · `t219-plugins` | — |
| plugin feedback (`GET /v1/plugins/:id/feedback` · `POST …/:fid/working` · `POST …/:fid/done` · MCP `plugin_feedback_list` · `plugin_feedback_working` · `plugin_feedback_done`) | 유닛 `t372-plugin-feedback-unit`(0600·0700 저장 · 401/404/400/409/503 · 상태 전이 · `maskSecrets` · 경로 조각 id 거절 · MCP · 다리 지목) · 앱 E2E `t373-plugin-feedback`(탭 머리 버튼 → 실제 마우스로 패널 요소 지목 → 한 줄 → 파일·`GET …/feedback` → 목록 Edit·working·done 메모·Delete → `feedback.open()`) | 2026-12-06 이 워크트리에서 둘 다 통과 · 폰 없음(0009) |
| settings (`GET`/`PATCH /v1/settings` · MCP `get_settings` · `update_settings`) | 유닛 `t488-settings-api-unit`(키 표 = `UserSettings` 키 · 통째 검사 · 403 `setting_locked` · 400 `bad_setting` · 실제 HTTP PATCH·POST · MCP) · 앱 E2E `t489-settings-api`(Keep Sessions → 새 pty 가 데몬 자식 · 열린 Settings 가 따라오고 그 Save 가 값을 지킴 · 상태 막대 Ignore Port 뒤에도 PATCH 값) | 2026-12-16 이 워크트리에서 둘 다 통과 · 옛 코드 404 · 렌더러 따라오기를 뺀 빌드에서 T489 둘 다 실패 |
| Chat 종류별 표시와 문구 규칙 (`/v1/chat-visibility` · `/v1/hide-rules` · `PATCH /v1/settings` · MCP 8개) | `t1899-chat-visibility-api-unit` — 이전 설정 왕복 모사, 부분 변경과 일괄 거부, 반복 추가, 판 충돌, 순서, 켬·끔, 삭제, 미리보기, 가짜 ssh 위임 | 2026-12-28 변경 전 4건 실패, 변경 후 4건 통과. 구판 앱과 실제 맥 간 연결은 별도 확인 대상 |
| quick replies · keyboard shortcuts (`/v1/quick-replies[/:reply]` · `/v1/keyboard-shortcuts[/:action]` · `PATCH /v1/settings` `chat`·`keyboard` · MCP 7개) | 유닛 `t990-shortcuts-api-unit`(하나씩 더하기·고치기·옮기기·지우기 · 같은 목록을 읽은 두 곳이 둘 다 남음 · 거절 409·404·400 과 안 쓰임 · `ChatPreferences` 원문에서 뽑은 나머지 칸 모두 403 · 단축키 겹침·맞바꾸기 · 열린 창 합치기 · HTTP·MCP · 가짜 ssh 로 다른 맥에 통째 복사) · 앱 E2E `t991-shortcuts-api`(열린 Settings 의 저장 전 줄·녹화한 키가 남고 Chat·폰이 새로고침 없이 따라옴 · Save 뒤에도 그대로 · 새 키가 바로 먹음) | 2026-12-23 이 워크트리에서 둘 다 통과 · 옛 코드에서 T990·T991 모두 실패(404) · 창 합치기만 뺀 빌드에서 저장 전 줄 단언 실패 · 폰 따라오기만 뺀 빌드에서 폰 단언만 실패 |
| 질문 읽음 표시(`POST …/items/:item/read` · `ask.readAt` · `/v1/bots` `needsYouRead` · MCP `checklist_mark_read`) | 유닛 `t2246-question-read-unit`(표시만 바뀜 · 다시 물으면 안 읽음 · 거절 여섯 · 물은 세션은 제 질문을 읽음으로 못 함(T2257) · 「Reopen question」 뒤에는 안 읽음(T2258) · 다른 맥과 구판 · 폰 경로) · `t2247-question-read-exchange-unit`(맥 사이) · 앱 `t2250-question-read-app` | 2027-01-01 통과 · 전의 코드엔 경로가 없어 실패 |
| checklist items as work (`POST …/items/:item` 의 `assignee`·`status`·`doneMeans`·`wait`·`ask` · `POST …/answer` · `GET /v1/checklist-items` · MCP `checklist_set_item`·`checklist_ask`·`checklist_answer`·`checklist_items`) | 유닛 `t616-bot-items-unit`(봇 이름 · 한도 거절 · 옛 저장값 · 체크 ↔ done ↔ planned · needs_you 는 ask 필수 · answer → working · canceled 가 `isComplete` · 가로 목록 · 서비스 오류 코드 · MCP) · 앱 E2E `t561-bot-items`(REST·MCP 로 담당·질문 → 헤더 칩 앰버 점 → 패널 빠른 답 클릭 → `config.json` answer·working → `?status=needs_you` 0건 → Assign… 봇) | 2026-12-17 이 워크트리에서 둘 다 통과 · 옛 코드(989024c4)에서 T561 실패(항목 객체 400) · 폰 없음(폰엔 체크리스트가 없다) |
| [Bot webhooks](../decisions/0031-bot-webhooks.md) | `t770-bot-webhooks-unit` (저장·인증 실패와 전달 한도 분리·오래된 파일 교체·방향 제어 문자 이스케이프·화면 동기화 중 봇 종료·봇 폴더 변경) · `t771-bot-webhooks` (격리 Settings, REST·MCP, curl 서명 3종, 가짜 봇 기록과 셸 거부) | 외부 터널은 시험하지 않는다 |
| bots (`GET`/`POST /v1/bots` · `POST /v1/bots/:name/wake` · `POST /v1/sessions/:id/bot` · Autocron `mode: bot` · 답 → 담당 깨우기 · MCP `bot_list`·`bot_create`·`bot_wake`·`set_session_bot`) | 유닛 `t617-bots-unit`(봇 폴더·이름 규칙·SOUL 없는 폴더 제외 · 프리앰블 · 깨우기 세 갈래 + resume · 봇 하나에 세션 하나 · Autocron bot · 답 → 깨우기·`answer.wake` · MCP) · 앱 E2E `t618-bot-wake` · `t610-bot-resume-command`(다시 열기 — bot.json 옵션 유지 · 폴더 note 없음)(모의가 받은 첫 말 = 프리앰블 + 프롬프트 · 같은 세션 입력 · 질문 중 failed · 닫고 깨우면 `--resume <id>` · 답은 `pending` 으로 바로 · 답이 봇 세션에 · 셸이 끝난 세션은 닫고 resume · 입력칸 글이 있으면 409 `input_busy`) · `t572-bot-menu-form`(Bot ▸ · Autocron 폼 · Settings 「Bots folder」) · 리뷰 고침 유닛 `t570` review 1–8(링크·command 셸 문법·입력칸·답 id·봇 줄·session.json 비밀·`none`·`botsFolder`) | 2026-12-17 이 워크트리에서 셋 다 통과 · 옛 빌드(ce22f0da)에서 T618 실패(`/v1/bots` 404) · 폰 없음 |
| bot memory tidy-up (`GET /v1/bots/:name/memory` · `POST …/memory/tidy` `?dry=1` · `POST …/memory/undo` · MCP `bot_memory_tidy`·`bot_memory_undo` · Autocron `task: "tidy"`) | 유닛 `t600-bot-memory-tidy-unit`(검사 표 — 주인 줄 지킴 · `## 주인` 칸 규칙·이전(`date`·`owner`, 칸 없는 파일은 옛 규칙 — 12-21) · 원문 밖 줄 · 두 번 · 빠뜨림 · 새 줄 7개 · 날짜 없는 새 줄 · 5분의 1 · 60줄 넘으면 60까지 · 비밀값 · 재추가 14일 안/밖 · 유사도 0.8 경계 · CRLF) · `t601-bot-memory-apply-unit` · `t611-bot-tidy-secret-echo-unit`(비밀값 거절이 키를 돌려주지 않음)(dry 는 안 씀 · 적용 → history·archive·log 0600·applied/ · undo 바이트 같음·두 번째 409 · 있던 archive 그대로 복원 · 적용 뒤 MEMORY.md 바뀌면 409 `memory_changed` 이고 안 씀 · 거절 기록 · 재추가는 로그로, undo 한 것은 풀림 · 링크 넷 거절 · 집 밖을 가리키는 로그 무시 · Autocron tidy 저장 규칙 · 10번 연속 실패면 꺼짐·다시 켜면 이유 지움 · MCP) · 앱 E2E `t602-bot-memory-tidy`(Autocron 폼 Task 「Tidy memory」 → 프롬프트 칸 숨음 → Save & run now → tidy-mock 이 프리앰블 + 정리 요청을 받고 초안 → 앱이 적용 → MEMORY.md·archive·history·log·applied → Bots 카드 「Memory: 12 lines · tidied just now」 → Undo → 원본과 바이트 같음 → API dry·적용·`person_line` 거절이 카드에 → 손 고침 뒤 undo 409) · 리뷰 고침(Codex 10건, 12-17) 유닛 — 앱이 초안을 기다려 적용하고 실행에 결과(tidied·refused·no draft), 거절·초안 없음도 10번 연속 실패에 셈, 다시 켜면 셈이 처음부터, API 꺼져도 돎 · 검사와 쓰기 사이 MEMORY.md 변경 409 · 잠금 409 `tidy_busy`·죽은 잠금 인수 · applied/·history/ 링크는 쓰기 전에 거절 · 모든 초안 줄 비밀값·merge 여분 키 거절·applied 는 검사한 초안 · undo 는 archive 의 자기 구간만(뒤 줄·앞 같은 블록 남김, 안이 바뀌면 409) · merge 로 빠진 줄도 재추가 가드 · merge 는 2줄 이상 · 사람 바이트(끝 빈 줄·끝 줄바꿈 없음)·섞인 줄끝 거절 · 2차 리뷰 고침(Codex, 12-17) 유닛 — 잠금은 `link` 로 게시·pid 재사용·같은 낡은 잠금을 둘이 넘겨받는 경쟁에서 새 주인 잠금이 남음 · 초안은 rename 으로 가져와 그 파일만(검사 중 새 초안 남음·`draft_changed`·`cancelled`) · undo 가 log 쓰기에서 실패하면 MEMORY.md·archive 둘 다 복구 · 작업 삭제·멈춤·변경 뒤 초안 적용 안 함 · 깨우기 전 초안·반쪽 JSON 안 받음 · 새 문장 수 = add + merge.into · 홀로 있는 CR · merge.from 비밀값 · 생략 칸 정규화 · E2E 둘째: Control API 끈 앱에서 Loop 탭 정리 작업이 적용까지 · 문서↔코드 리뷰 유닛 — 요청 draft 256,000 바이트 · undo 끼우기 archive 고침 409 · history 이름 사전 검사 · 마지막 리뷰 유닛 — MEMORY.md 옮긴 직후 archive 고침 409 · applied/<id>.json 파일·링크 · 경로 든 id 거절(그 검사를 지운 코드에서 각각 실패) | 2026-12-17 이 워크트리에서 셋 다 통과 · 고치기 전 코드에서 새·바뀐 유닛 14건 실패 · 2차: 고치기 전 코드에서 16건 실패(그중 2건은 옛 `state(name, since)` 모양에 맞춘 호출로 잼) · 문서↔코드: 고치기 전 코드에서 3건 실패 · 옛 코드에서는 모듈·경로(`/v1/bots/:name/memory` 404)·폼 칸이 없어 실패(추론 — 옛 빌드로 돌리지 않음) · 폰 없음 |
| another Mac's API (`ANY /v1/hosts/:host/api/…` · MCP `host_api`, 0005 2026-12-17) | 유닛 `t590-remote-api-forward-unit`(경로·호스트 풀이 — 꺼짐·목록 밖·나쁜 목적지·되넘김·`/mcp`·넘겨받은 호출(403 `forwarded_call`, REST·MCP)은 ssh 0번 · 읽는 중 끊긴 호출은 그 맥에 0건·읽기 ssh 끝남 · SIGTERM 무시하는 ssh·도우미도 유예 뒤 SIGKILL · `-W` ssh 를 못 띄우면(EACCES·없음) 502 이고 프로세스 생존 · 목록이 바뀌면 forward 없이 토큰 지움·`clear()` 뒤 끝난 읽기는 안 기억 · `X-Client-Name` 꼬리 `@<맥>` 보존 · `-W` 로 간 요청의 Host·토큰·Origin 없음·`X-Client-Name` · 토큰이 ssh argv·로그·console 에 없음 · 401 다시 읽기·옮긴 포트 · 꺼짐 409 · 시간 504 · 크기 502 · hop-by-hop · ssh 마지막 줄 · 꺼진 항목의 토큰 잊기 · MCP) · 앱 E2E `t591-remote-api-forward`(앱 둘 — 가짜 ssh 가 「맥미니」 앱 포트로: health · 세션 목록 · Autocron 하나가 맥미니 config.json 에 · 맥미니의 404 그대로 · 꺼짐 409 · 목록 밖 404 · `/mcp` 400 · 토큰 없음 401 · 맥미니가 넘겨받은 호출을 다시 넘기지 않음(REST·MCP 403) · 항목 껐다 켜면 다음 호출이 토큰을 다시 읽음 · MCP · 두 앱 LISTEN 앞뒤 같음 · 맥미니 토큰이 이 맥 쪽 파일·ssh 로그·main 출력에 없음 · 맥미니 API 꺼짐 409) | 2026-12-17 이 워크트리에서 통과 · 옛 빌드 404 `no_route` 로 실패 · Codex 보안 리뷰 6건 고침(새 T590 7건이 고치기 전 코드에서 실패) · 최종: 원격 3xx 는 502 `remote_redirect`·`Location`/`Set-Cookie` 안 돌아옴, 따라가는 `fetch` 가 이 맥 API 를 안 부름(T591) · 2회차: 첫 읽기 중 항목 껐다 켬·토큰을 찍은 뒤 끊긴 읽기가 토큰을 남기던 경쟁 둘(고치기 전 코드에서 `fakehost` 가 남아 실패) · `%2F`·`\\`·대소문자·`/v1/../mcp` 경로 거절표 · abort·시간 초과·크기 초과·spawn 실패 뒤 `-W` 프로세스 PID 가 사라짐 · 팀장이 맥미니→spark 진짜 ssh 에서 ControlMaster 위 `-W` 가 mux 로 붙음을 확인 · **전체 길(진짜 두 앱)은 안 돌림**(`REAL_REMOTE_HOST=<별칭>` opt-in 시험은 써 두기만) — `-W` 가 진짜 ControlMaster 위에서 도는지 미확인 |
| 손 증명 | 2026-12-05 하네스로 open→input→config→거절→close(증거 19개) | — |
| 주석 정리(no-comments, 2026-12-06) | 맥미니에서 typecheck·build 0 · `t15`·`t21`·`t213` 8 passed(31.4s) · 이름 바꾼 곳 `t19`·`t22`·`t128`·`t288` 8 passed(1.1m) — 지우기 커밋은 파서 토큰 동일(`same-tokens` SAME) | 주석이 말하던 제약 중 시험이 없는 것: Origin 없는 요청 (나머지 셋 — 시험 모드 `CLIMANAGER_HOME` 거부 · `/v1/crons` 의 `X-Client-Name: app` 위장 · 기존 발견 파일 chmod — 은 유닛 `t374-control-api-constraints-unit`, 각각 그 줄을 깬 빌드에서 실패) |

## 실제 QA

배포된 dev 서버가 없는 데스크톱 앱이다. 실제 QA 는 ship-bar 의 배포 뒤 관문 `post-update-smoke` 로 잇는다 —
릴리즈 뒤 자동 업데이트로 받은 판에서 실사용 앱의 Control API 로 세션 하나를 열고 `clim send`·`clim read`·`clim close` 를 한 번 돈다.

## 함정

- `clim` 은 기본으로 `~/.climanager/control-api.json`(실사용 앱)을 본다. 격리 앱을 몰 때는 **명령마다** `CLIMANAGER_HOME=<격리 폴더>` 를 앞에 붙이고 `export` 하지 않는다
- 앱 터미널 안에서 `clim send` 를 부르면 「[세션 A → 세션 B] · 」 봉투 머리가 붙는다 — 셸 세션에는 `zsh: bad pattern` 이 된다. 셸을 몰 때는 `--no-envelope` + `env -u CLIMANAGER_SESSION_ID`
- 시험 모드(`CLIMANGER_TEST_USERDATA`)에서는 `CLIMANAGER_HOME` 격리가 없으면 서버가 시작을 거부한다(불변식 6) — 실사용 토큰 보호
- 입력 확인(`ControlApiService.confirmSubmitted` — 「Enter 가 먹혔나, 아니면 다시 누름」)은 Chat 보내기·`/v1/sessions/:id/input`·폰·Autocron·세션 공지가 함께 쓴다. 한 에이전트만의 화면 동작은 그 에이전트 분기에서 고친다(OpenCode 는 `confirmOpencodeSubmitted`). 2026-12-17 OpenCode 결함(e901c83a)을 공용 판정에서 고쳐 모든 에이전트의 기준이 느슨해졌고, 「고치기 전 실패」 시험은 OpenCode 만 봐서 못 잡았다 — 독립 diff 리뷰가 잡았다(T546). 고칠 때는 다른 에이전트의 Enter 유실 시험(T19·T305·T546)도 같이 돌린다
- 세션 응답(`describe`)이 `deps.terminals`·`deps.mirror` 의 새 메서드를 부르면, 그 메서드가 없는 가짜로 `ControlApiService` 를 만든 유닛이 `is not a function` 으로 깨진다(2026-12-16 `hostLost` — T213). 가짜는 `grep -ln 'new ControlApiService' tests/terminal` 로 찾아 같은 PR 에서 고친다
