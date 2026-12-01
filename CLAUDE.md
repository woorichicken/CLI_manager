# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Which document to read when

<!-- docs-index:start -->
| 언제 읽나 | 문서 |
| --- | --- |
| 새 기능 개발용 브랜치 생성 및 작업 시작 | [`.claude/commands/new-feature.md`](.claude/commands/new-feature.md) |
| 릴리즈 — 빌드·공증·GitHub 게시·R2·웹사이트·changelog | [`.claude/commands/release.md`](.claude/commands/release.md) |
| Upload CLI Manager release DMG files to Cloudflare R2. Use when the user asks to upload a release to R2, publish DMG files, or refresh the website download links. Normally invoked through scripts/post-release.cjs rather than directly. | [`.claude/skills/upload-to-r2/SKILL.md`](.claude/skills/upload-to-r2/SKILL.md) |
| When changing IPC, storage, or a subsystem and you need the current contract | [`docs/architecture/CLAUDE.md`](docs/architecture/CLAUDE.md) |
| When writing a plugin for CLI Manager, or changing the plugin contract (manifest fields, the server's JSON lines, the panel bridge, install and update) | [`docs/architecture/plugins.md`](docs/architecture/plugins.md) |
| When calling, extending, or debugging the AI Control API (REST under /v1, MCP at /mcp) that lets an AI open and drive sessions | [`docs/architecture/control-api.md`](docs/architecture/control-api.md) |
| When picking up deferred work, or when parking something found mid-task | [`docs/backlog.md`](docs/backlog.md) |
| When writing, moving, or retiring a document in this repository | [`docs/CLAUDE.md`](docs/CLAUDE.md) |
| When changing how agent hook events reach the app, or when tempted to replace the spool with a local server | [`docs/decisions/0001-hook-delivery-via-file-spool.md`](docs/decisions/0001-hook-delivery-via-file-spool.md) |
| When editing a config file the user owns, or when a shared entry point already has a value | [`docs/decisions/0002-wrap-not-replace-user-config.md`](docs/decisions/0002-wrap-not-replace-user-config.md) |
| When tempted to delete the screen-hash status detection now that official hooks exist | [`docs/decisions/0003-keep-heuristic-as-fallback.md`](docs/decisions/0003-keep-heuristic-as-fallback.md) |
| When changing how or how often the app checks for updates | [`docs/decisions/0004-periodic-update-check.md`](docs/decisions/0004-periodic-update-check.md) |
| When changing how an external AI drives sessions (Control API), or when a local listening port looks like it contradicts decision 0001 | [`docs/decisions/0005-ai-control-api-local-http.md`](docs/decisions/0005-ai-control-api-local-http.md) |
| When changing which sessions the Control API may touch, what the AI mark means, or when the mirror is attached | [`docs/decisions/0006-control-api-reaches-every-session.md`](docs/decisions/0006-control-api-reaches-every-session.md) |
| When changing how the Control API registers, files or unregisters workspaces, or when tempted to let it remove one the user added | [`docs/decisions/0007-api-cleans-up-only-its-own-registrations.md`](docs/decisions/0007-api-cleans-up-only-its-own-registrations.md) |
| When changing where terminal history is kept, how a terminal view attaches to a pty, or when tempted to switch the screen mirror off while the Control API is off | [`docs/decisions/0008-terminal-history-lives-in-main.md`](docs/decisions/0008-terminal-history-lives-in-main.md) |
| When changing how a phone reaches the app (Settings › Phone), who it lets in, or whether a phone may resize a terminal | [`docs/decisions/0009-phone-connection-second-server.md`](docs/decisions/0009-phone-connection-second-server.md) |
| When changing which files a phone may read, the protected list, what a view-only device may open, or how the phone's file panel opens and closes | [`docs/decisions/0010-phone-reads-only-what-the-chat-names.md`](docs/decisions/0010-phone-reads-only-what-the-chat-names.md) |
| When changing how a phone opens an HTML report, what the frame's code can reach, the `/doc/` route, or how a document's comments reach a session | [`docs/decisions/0011-phone-documents-in-a-sandboxed-frame.md`](docs/decisions/0011-phone-documents-in-a-sandboxed-frame.md) |
| When changing what the dictation log keeps, where, for how long, or when tempted to send it anywhere (a report, a phone, the Control API, a server) | [`docs/decisions/0012-dictation-log-stays-on-this-mac.md`](docs/decisions/0012-dictation-log-stays-on-this-mac.md) |
| When changing how the Mac app draws an HTML report (the preview window or a split pane), the `climanager-doc:` scheme, the window's `frame-src`, or what a document's page may reach | [`docs/decisions/0013-mac-documents-on-a-custom-scheme.md`](docs/decisions/0013-mac-documents-on-a-custom-scheme.md) |
| When changing what `/v1/queues` may run, the Status panel's action command, or how a queue row is marked read only or manageable | [`docs/decisions/0014-queue-actions-only-what-the-report-offers.md`](docs/decisions/0014-queue-actions-only-what-the-report-offers.md) |
| When adding, installing, running or drawing a plugin (Settings › Plugins), changing what a plugin's server process or panel may reach, the `climanager-plugin:` scheme, or how a plugin is shared and updated | [`docs/decisions/0016-plugins-run-trusted-beside-the-app.md`](docs/decisions/0016-plugins-run-trusted-beside-the-app.md) |
| When a merged change needs work outside this repository that must wait for the release (a skill, a script, another tool), or when finishing a release | [`docs/release-todos.md`](docs/release-todos.md) |
| When adding a session field that classifies sessions, when an agent tells sessions apart by their name, or when changing how a session's role or tags are set, shown or filtered | [`docs/decisions/0015-session-role-and-tags.md`](docs/decisions/0015-session-role-and-tags.md) |
| When a design choice looks arbitrary and you are about to change it | [`docs/decisions/CLAUDE.md`](docs/decisions/CLAUDE.md) |
| When touching an area that misbehaves, or when triaging a report against known-wrong behavior | [`docs/found-defects.md`](docs/found-defects.md) |
| When adding or debugging an integration with an external AI CLI (hooks, status line, usage data) | [`docs/integrations/CLAUDE.md`](docs/integrations/CLAUDE.md) |
| When a document contradicts the code and you need to know whether it was ever true | [`docs/legacy/CLAUDE.md`](docs/legacy/CLAUDE.md) |
| Before building, publishing, or distributing a release — anything with an effect outside this machine | [`docs/operations/CLAUDE.md`](docs/operations/CLAUDE.md) |
| Before merging or releasing a change — which gates its tier needs, and what a session may merge without a person | [`docs/ship-bar.md`](docs/ship-bar.md) |
| Before running, adding, or removing a script in scripts/ | [`scripts/CLAUDE.md`](scripts/CLAUDE.md) |
<!-- docs-index:end -->

작업 중 발견했지만 이번 범위가 아닌 항목은 [`docs/backlog.md`](docs/backlog.md) `## Open`에 추가한다.
작업 중 발견했지만 지금 고치지 않는 **결함**은 [`docs/found-defects.md`](docs/found-defects.md)에 적는다.

## Repository Operations Standard

- Standard: `curate-repository-ops@da56dfe`
- Last audited: `2026-08-18`
- Local deviations:
  - `docs/design/` 없음 — 디자인 토큰 체계가 아직 없어 가이드를 쓰면 그 문서가 곧 거짓이 된다.
    [`docs/backlog.md`](docs/backlog.md)에 트리거와 함께 등록했다.
  - `docs/migrations/` 없음 — electron-store 기반이라 스키마 마이그레이션 절차가 존재하지 않는다.
  - `.claude/skills/*/SKILL.md`의 `description`은 라우팅 문구 규칙(독자 상황)을 따르지 않는다.
    그 필드는 Claude Code의 **스킬 활성화 트리거**라 계약이 다르고, 인덱스 가독성 때문에 고치면
    스킬이 덜 뜬다. 인덱스에는 그대로 실린다.
  - 루트가 250줄 신호를 넘는다(현재 313줄). 남은 내용은 회귀 방지 불변식(터미널 렌더링 / 에이전트
    훅), 코드 스타일, 문제 해결 절차라 **매 세션 로드되어야 의미가 있다.** 참조성 내용(기능 목록,
    IPC 채널, 저장 스키마)은 `docs/architecture/CLAUDE.md`로 이미 분리했다.

## Project Overview

CLImanger는 Electron 기반 터미널 관리 애플리케이션입니다. 여러 워크스페이스와 터미널 세션을 관리하고, **Git worktree를 별도 워크스페이스로 관리**하며, **GitHub 연동 기능**과 로컬 포트 모니터링 기능을 제공합니다.

## Tech Stack

- **Framework**: Electron + React
- **Build Tool**: electron-vite
- **UI**: TailwindCSS + framer-motion
- **Terminal**: xterm.js + node-pty
- **Storage**: electron-store
- **Git**: simple-git
- **GitHub**: gh CLI
- **Package Manager**: pnpm

## Development Commands

```bash
# 개발 서버 시작 (HMR 지원)
pnpm dev

# 프로덕션 빌드
pnpm build

# 빌드된 앱 미리보기
pnpm preview
# 또는
pnpm start

# 타입 체크
pnpm typecheck

# 터미널 파이프라인 테스트 (Playwright + Electron, 빌드 후 실행)
pnpm build && pnpm test:term
# 수정 전후 비교용 라벨 부여: METRICS_LABEL=<label> pnpm test:term
```

## Architecture

### Process Structure (Electron Multi-Process)

1. **Main Process** (`src/main/`)
   - `index.ts`: 앱 초기화, IPC 핸들러, 워크스페이스/세션 관리
   - `TerminalManager.ts`: node-pty를 사용한 터미널 프로세스 생성/관리
   - `PortManager.ts`: macOS `lsof` 명령어로 localhost 포트 모니터링 (5초마다)
   - `HookInstaller.ts`: 공식 CLI 훅 설치/제거 (`~/.claude/settings.json`, `~/.codex/config.toml` 래핑)
   - `hookScripts.ts`: 훅 브리지 sh 스크립트 템플릿 + delegate 치환
   - `AgentHookBridge.ts`: 훅 스풀 디렉토리 감시 → 정규화된 `AgentEvent` 방출
   - `AgentStatusResolver.ts`: 이벤트/OSC/heuristic 우선순위 판정 → 터미널 상태 확정
   - `UsageTracker.ts`: Claude(statusLine) · Codex(rollout jsonl) rate limit 추적 + 임계값 알림
   - `diffParser.ts`: `git diff` plumbing 출력 파서 (numstat/name-status/unified)
   - `ApiInputLog.ts`: Control API 가 친 말의 해시·시각·보낸 세션(`userData/api-inputs.json`, 글 없음) — Chat 이 그 사람 턴에 `via` 를 붙여 「From …」 표지 + 그 말과 답 턴(`chatLib.apiReplyTurns`)을 흐리게, Settings › Chat 「Messages from other sessions」 Hide 면 둘 다 숨김(폰은 `/me` `otherSessionMessages`) · 「Mine」에서 숨김(fb-1128 efa3932b, [`docs/architecture/CLAUDE.md`](docs/architecture/CLAUDE.md))
   - `ControlApiServer.ts` / `ControlApiService.ts` / `controlApiMcp.ts`: AI Control API — 로컬 HTTP(REST+MCP)로 AI가 세션을 열고 조작 ([`docs/architecture/control-api.md`](docs/architecture/control-api.md))
   - `CodexSessionLocator.ts`: 공유 10초 감시 · PID 확인 전에는 틱마다 비동기 ps 재확인(최대 15분), 확인 뒤에는 생존만 검사. 새 후보/실패 재시도에만 lsof. PID 생존·실경로·시각·파일 보유로 판정, 모호했던 파일은 자동 제외. UUID resume은 전경 argv·파일·폴더·중복을 확인한 뒤 저장
   - `src/shared/agentCommand.ts`: 저장 원문과 실제 입력 명령을 구분하는 순수 판정. 알려진 옵션 값·준비 구간을 보존하고 불명확하면 원문은 유지·입력만 도구 이름으로. 수동 연결·자동 감지·재시작 직전이 같이 사용
   - `agentConversations.ts`: Mac 세션 메뉴와 Control API/MCP의 대화 목록·연결 공용 판정. 읽기 상한·비밀값 가림·폴더/중복/앞 프로그램 검사, Connect & resume은 저장 후 명령만 입력(Enter 없음), 질문·남은 글은 409. 실행은 사람이 터미널에서 Enter. 재시작은 Enter 유지하되 직전 글 확인·대기 상태로 중복 연결 방지
   - `TerminalMirror.ts`: 모든 터미널 출력을 headless xterm으로 재생 — Control API 가 "사용자가 보는 화면"을 읽고, 새 창·재시작 때 히스토리를 다시 그리는 원본 ([`docs/decisions/0008`](docs/decisions/0008-terminal-history-lives-in-main.md))
   - `ScrollbackStore.ts`: 미러 스냅샷을 30초마다(출력이 있던 세션만) `userData/scrollback/<id>.ans` 에 저장 — 강제종료 뒤 복원용
   - `SessionRelations.ts`: 세션 헤더 「관련 세션」 저장(`sessionRelations`) — API 가 열거나 처음 입력한(입력·대화 연결·fork) 세션, 손으로 추가한 세션 — 읽기·대기·포커스만으로는 관계가 생기지 않는다(fb-1117: 화면만 본 팀장이 Tree 부모가 됐다). 한 쌍에 한 줄, fork에는 답 위치 `anchor: { turnTs, turnIndex? }`를 함께 저장(옛 관계는 없음). 손으로 빼면 anchor를 지우고, 어느 쪽이든 닫히면 관계도 지운다 ([`docs/architecture/CLAUDE.md`](docs/architecture/CLAUDE.md) 14)
   - `SessionTabs.ts`: 메인 칸 탭 줄 저장(`sessionTabs` — `{ ids, activeId, previewIds }`). 새 탭은 기본으로 **임시 탭**(기울임, Settings › Sidebar 「Open Sessions as Preview Tabs」 기본 켬): 화면에 있는 동안만 있고 다음에 띄운 세션이 그 자리를 이어받는다(분할은 칸마다) — Keep Open(우클릭)·끌기·이름 바꾸기만 고정한다 — **그 세션에 입력(터미널 키·한글·Chat 보내기)해도 고정하지 않는다**(11-26 사용자 결정: 키 하나는 고른 것이 아니다, `sessionInputSignal` 삭제). 고정 탭은 우클릭 **Unpin**(임시 탭 설정 켬 + 화면에 보이는 탭만, `previewSessionTab`)로 다시 임시로 돌린다. `previewIds` 가 없는 옛 저장값은 모두 고정(talk-session-tabs-1125). 규칙(새 탭은 보던 탭 오른쪽 · 닫으면 오른쪽 아니면 왼쪽 · ⌘⇧. ⌘⇧, 돌아 감 · 끌기)은 `src/shared/sessionTabs.ts` 순수 함수. 탭 메뉴 단축키(fb-1201 r2, 묶음 「Tabs」 — ⌘⇧. ⌘⇧, 도 이리로): ⌘⇧P 고정 토글(임시면 Keep Open · 고정이면 Unpin, 메뉴와 같은 조건) · ⌘⇧W 탭만 닫기(⌘W 는 세션 종료) · Close Others / to the Right / All 은 기본 키 없음 — 보이는 탭(분할이면 활성 칸)에, 누르고 있는 반복은 무시, 플러그인 탭이 앞이면 ⌘⇧W 만 그 탭을 닫음(App `handleTabShortcut` — 시험 없음, 포커스가 프레임 안이면 안 됨: `docs/found-defects.md`). 이름 칸·Settings 열림에서도 ⌘⇧W 는 메뉴로 안 감(T26). 메뉴 항목 오른쪽에 그 키 탭을 닫아도 세션은 그대로, ⌘W 는 세션 종료 + 옆 탭으로. 렌더러 `hooks/useSessionTabs.ts`(화면에 뜬 세션·분할 칸마다 탭, 메인 창만) · `components/SessionTabs/SessionTabBar.tsx`(헤더 아래 h-9·분할이면 h-6 — 헤더는 사이드바 머리와 같은 줄 그대로. 탭은 이름 폭(80~200px)을 지키고 넘치면 가로 스크롤 — fb-1120b 8cc1128f, 더블클릭·우클릭 Rename… 은 탭 위에서 이름 바꾸기 13968765) · `SessionTabMenu.tsx`(우클릭: Rename… · Close Tab · Close Other Tabs · Close Tabs to the Right · Close All Tabs · Open Side by Side · End Session — 닫기 규칙 `tabsToClose`). Settings › Sidebar 「Show Session Tabs」(기본 켬)
   - `SessionFolders.ts`: All sessions 보기의 세션 폴더 저장(`sessionFolders`) — 소속은 세션의 `sessionFolderId`(세션 하나에 폴더 하나), 폴더를 지워도 세션은 그대로 ([`docs/architecture/CLAUDE.md`](docs/architecture/CLAUDE.md) 14-1)
   - `InboxStore.ts`: 앱 인박스 저장(`inbox`) — 세션이 Control API 로 보낸 「사람 손 필요」 요청(login·review·question·other · 한 줄 · 링크). 같은 안 읽은 요청은 하나로, 최대 200 · 읽은 것 7일 · 세션이 닫히면 지움. 바뀔 때마다 렌더러에 알리고 Dock 배지를 고친다 ([`docs/architecture/control-api.md`](docs/architecture/control-api.md) 「Inbox」)
   - `ChecklistStore.ts`: 헤더 체크리스트 저장(`checklists`) — 제목·프로젝트(워크스페이스)·마감 `YYYY-MM-DD` 하나·항목(한 줄·체크). **세션에 묶이지 않는다**: 총괄·팀장이 Control API(`/v1/checklists` · MCP `checklist_*`)로 만들고, 일은 `send_input` 으로 직접 시키고, 끝낸 세션이 `checklist_check`. 같은 열린 제목은 하나로(빠진 항목만 더함), 최대 100개 × 항목 100(넘치면 거부), 다 끝나도 손으로 지울 때까지 남음, 워크스페이스가 지워지면 프로젝트 연결만 풀림 ([`docs/architecture/control-api.md`](docs/architecture/control-api.md) 「Checklists」)
   - `SessionScreenStatus.ts`: 사이드바 상태 점(Settings › Sidebar 「Show Session Status」, 기본 끔) — 쉬는 Claude 세션의 마지막 턴이 API 오류(연결 끊김 등)면 빨간 점(`transcript/apiError.ts`, 기록에서 읽음, 다음 턴이면 꺼짐 — fb-1123 3239a243) · 1초마다 미러 화면에서 작업 중(`esc to interrupt`)·질문 대기(`AWAITING_INPUT_PATTERNS`, Related·API 와 같은 목록 — 단 작업 중이면 질문으로 안 보고, 입력 상자가 있으면 그 아래만 본다: `TerminalMirror.screenStatus`)를 읽어 **바뀐 세션만** `session-screen-status` 로 보낸다. 출력이 없던 화면은 다시 읽지 않는다. 끄면 타이머·IPC 가 없다. 셸 로그(출력만 있음)는 점이 안 켜진다 — Related 의 「Working」(최근 출력도 셈)과 다른 점
   - `screenLines.ts`: 화면 줄에서 읽을 것 고르기(입력 상자 규칙선, 「마지막 줄」, 일하는 중 `isBusyRow` — 「esc to interrupt」 또는 Claude Code 2.1.318 의 맨 스피너 줄, 미러·Chat·질문 판정이 같이 쓴다) — pty 없이 테스트하려고 `TerminalMirror` 밖에 둔다
   - `TranscriptReader.ts` · `ConversationService.ts` · `promptScreen.ts` · `transcript/`: Chat view — 에이전트 대화 기록 파일을 늘어난 만큼만 읽어 턴으로(해석은 ovis 에서 옮김, MIT), 화면에서 질문 메뉴를 읽어 카드로, 보내기는 Control API 입력 경로(AI 표시 없음). 보내기 직전 같은 메뉴인지 다시 읽는다. 화면은 **미러를 flush 한 뒤에만** 읽고 그 출력 시각까지를 「읽음」으로 둔다(flush 없이 읽으면 그리기 전 화면을 읽고 카드가 남는다 — 2회차에 잡음). 2회차: 모델·추론·문맥(`transcript/metadata.ts`, ovis 이식), 그림·잘린 출력 다시 읽기(`findRecord` — 끝에서 4MB 씩 거꾸로), Stop(일하는 중 화면일 때만 Esc), 대기열 하나씩 Send now·버리기, `/` 명령 목록(`chatCommands.ts`, ovis 명령 표 이식 — 터미널 전용 표시), 붙여넣은 그림 저장(`chatAttachments.ts`, 임시 폴더 ASCII 이름), 백그라운드 셸·에이전트 목록(`transcript/backgroundTasks.ts` · 렌더러 `ChatView/BackgroundTasksChip.tsx`, ovis 이식 MIT — 기록의 `backgroundTaskId`·`<task-notification>`·TaskStop·`subagents/agent-*.meta.json`, 쉬는 중엔 화면 입력 상자 아래 수로 lost 판정) ([`docs/architecture/CLAUDE.md`](docs/architecture/CLAUDE.md) 15)
   - `chatFork.ts`: Chat 「Reply in thread」의 순수 부분 — 새 이름(`· thread`, fb-1128 8d1fe130 — 그 전은 `· fork`. 스레드 칸 머리·Threads 목록은 그 꼬리를 떼고 보인다 `threadTurns.threadDisplayName`), 시작 명령(Whole: Claude `--resume <id> --fork-session` · Codex `fork <id>`, `agentCommand.ts` 규칙으로 사람 명령 유지), 첫 말(Excerpt 발췌·상한·가림 / Quote). 세션은 `ControlApiService.openFork` 가 연다(AI 표시 없음, Related 「Opened」 + 검증한 답 anchor). 일반 클릭은 Whole 즉시 실행, Shift+클릭은 ForkDialog. `ThreadChip` 상태 점(질문 대기 우선)·목록 선택은 Mac의 오른쪽 `ThreadPanel`을 열며, `ChatThread.forkedAt` 이후 자식 턴만 같은 `ChatView`로 그린다(부모 선택·단축키 유지). 답 아래 칩은 `chatThreads.ts` + `chat-threads` IPC(선택 ChatTransport), 기존 미러 상태·자식 출력 시각으로 표시. `ChatView/threadGroups.ts`는 턴 키별 배열 참조를 유지해 스레드 없는 답의 memo를 지킨다 ([`docs/architecture/CLAUDE.md`](docs/architecture/CLAUDE.md) 15)
   - `ClaudeSessionSync.ts`: Claude 의 실행 중 세션 레지스트리(`~/.claude/sessions/<pid>.json`)를 읽어 저장된 대화 id 를 실제 대화로 맞춤 — Claude 안에서 `/resume` 하면 id 가 바뀐다
   - `AgySessionSync.ts` · `transcript/agyTranscript.ts`: Antigravity CLI(`agy`) — 터미널의 agy 프로세스가 쥔 `<data dir>/presence/<id>.lock`(lsof)으로 대화 id 를 찾고(presence 폴더가 바뀔 때·30초마다만 ps·lsof, 폴더에 남은 옛 lock 은 증거가 아님), `brain/<id>/.system_generated/logs/transcript_full.jsonl` 을 Chat 턴으로 읽는다(ovis server/agy.ts 이식, MIT — step_index 가 뒤로 가면 그 뒤를 버림, GENERIC 은 다음 도구 호출의 결과). 재시작은 `agy … --conversation <id>`. Chat 은 읽기·보내기·Stop·모델 칩(읽기만)까지 — fork·질문 카드·`/` 명령은 없음(`ChatAgent` 는 읽는 에이전트, `ConversationAgent` 는 모는 에이전트라 타입으로 막힘). 화면: 작업 중 = 점자 스피너 + 맨 아래 `esc to cancel`, 질문·권한·신뢰 대화상자 = `↑/↓ Navigate · …` 힌트(`screenLines.screenShowsBusy`, TerminalMirror — herdr manifests/antigravity.toml 참고). data dir 는 `ANTIGRAVITY_APP_DATA_DIR` 또는 `~/.gemini/antigravity-cli`
   - `OpencodeSessionSync.ts` · `transcript/opencodeTranscript.ts` · `transcript/opencodeStore.ts`: OpenCode 1.18.15·2.4.3. 대화는 SQLite(`OPENCODE_DB` 또는 `<XDG_DATA_HOME|~/.local/share>/opencode/opencode.db`)를 Electron 내장 `node:sqlite`로 읽기 전용 조회한다. 1.x는 `session`·`message`·`part`, 2.x는 `session_v2`·`session_message`(`seq` 순서)와 분리된 `session_part`(`ordinal` 순서). 이관된 같은 ID는 2.x를 읽고, 1.x에만 남은 ID도 읽는다. 행 수·수정 시각 서명이 바뀔 때 다시 읽으며 1만 행·64MB가 넘으면 터미널을 쓴다. `synthetic`·시스템 메시지는 채팅에 표시하지 않고 compaction은 「compacted」로 표시한다. v2 일반 TUI는 공유 서비스의 기본 저장소를, `--standalone`은 직접 띄운 `serve --stdio` 자식의 저장소를 찾는다. 폴더 및 제목 `OC | <세션 제목>`으로 하나만 고르고(동명이면 프로세스 시작 뒤 사용 여부 확인), 제목이 아직 없으면 명령줄 `--session`을 본다. 다시 열 때 `--session <id>`와 기존 옵션을 유지한다. Chat은 읽기·보내기·모델 칩(읽기 전용)·Stop을 지원한다. Esc 첫 번은 `esc again to interrupt`, 두 번째는 중단이다. 2.x는 답 전 중단이면 입력을 돌려주기도 한다. 질문은 `↑↓ select  enter submit  esc dismiss`로 감지하며 터미널에서 답한다. v2 입력 안내 문구의 `…`와 화면 색은 `TerminalMirror.opencodeInput`에서 처리한다.
   - `dockOpen.ts`: Chat 이 짚은 웹 문서(`.html`)의 미리보기 「Browser」(T147 부터 클릭은 앱 안 미리보기)를 누르면 Artifact Dock 소켓에 `open`(activate · 세션 id — `artifact-open` 과 같은 줄)으로 연다. `shell.openPath` 로 Chrome 새 탭을 띄우면 Dock 이 같은 문서의 중복으로 보고 그 탭을 닫아 「열렸다 닫힘」이 됐다(fc98b340). Dock 이 없거나 거절·무응답(9초 — `artifact-open` 과 같음)이면 `shell.openPath`. 폰의 Dock 읽기(`phone/phoneDock.ts`)는 그대로 읽기만
   - `docPreview.ts` · `docPreviewProtocol.ts`: 앱 안 HTML 보기([`docs/decisions/0013`](docs/decisions/0013-mac-documents-on-a-custom-scheme.md)) — 커스텀 스킴 `climanager-doc://doc/<토큰>/<파일>`(`protocol.handle`, 준비 전 `registerSchemesAsPrivileged` 한 번)을 sandbox iframe 이 연다. 폰(0011)과 같은 규칙: CSP `sandbox` 헤더·`connect-src 'none'`·출처는 그 토큰 폴더만, 옆 파일은 폰과 같은 종류(점 파일·`.json` 없음, 홈·Downloads·임시 폴더 바로 아래면 문서만), 64MB 스트리밍. 앞에 넣는 작은 스크립트(`DOC_PREVIEW_BRIDGE`)는 저장소 대체·문서 안 누름 알림·폴더 밖 링크 막기뿐 — Esc 는 문서 몫이라 올려 보내지 않는다(b6a75106, 닫기는 × 나 문서 밖 Esc). 렌더러 CSP 는 `frame-src climanager-doc:` 만 더했고, main `will-frame-navigate` 가 문서 칸이 스킴 밖으로 가는 것을 막는다. 순수 부분(`docPreview.ts`)은 Electron 없이 T146
   - `plugins/`: 플러그인([`docs/decisions/0016`](docs/decisions/0016-plugins-run-trusted-beside-the-app.md) · 계약 [`docs/architecture/plugins.md`](docs/architecture/plugins.md)) — Settings › Plugins 전역 스위치(기본 끔, 끄면 프로세스 0). `pluginManifest.ts`(`climanager-plugin.json` 검사 — 폴더 밖 경로·CSP 에 못 넣는 origin 거절, 앱 판 범위) · `PluginServer.ts`(서버는 main 이 아닌 옆 프로세스 — 앱 실행 파일을 `ELECTRON_RUN_AS_NODE` 로, stdin/stdout 한 줄 JSON, 로그 200줄, `RestartBudget` 1분 3번 → 넘으면 끄고 이유·로그) · `pluginInstall.ts`(폴더는 그 자리 · `owner/repo@ref` 는 사람의 `git` 으로 clone → 커밋 고정 → `.git` 없이 `userData/plugins/<id>/<commit>`, 승인 전엔 아무것도 안 남김, 업데이트는 diff, npm install·빌드 없음, 시험은 `CLIMANAGER_TEST_PLUGIN_GIT_BASE`(테스트 모드만)) · `pluginPanel.ts`(`climanager-plugin://plugin/<token>/…` — 0013 같은 sandbox 칸, `connect-src` = 선언한 origin, 앞에 다리 `window.climanager.call`) · `PluginManager.ts`(설치 목록·`@` 묶음 1.5초 · 칸 호출은 창이 정한 그 플러그인만) · `pluginsSetup.ts`(IPC). 렌더러 `components/Plugins/`(Settings 칸·설치 확인 창·분할 칸 `PluginSplitPane`(문서 칸의 `doc:` 자리 재사용, `DocPane.plugin`)·헤더 🧩 버튼 — 분할 보기에도 남음 · 플러그인마다 자기 헤더 버튼 `PluginHeaderButtons`(제목 첫 글자, 누르면 탭, Settings › Sidebar › Header buttons 아래 「Plugins」 줄로 켜고 끔 — `hiddenHeaderButtons` 의 `plugin:<id>`, `shared/types.ts` `pluginHeaderButtonShown`, 기본 켬), 메뉴는 body portal(분할 칸 아래에 깔리지 않게)·탭 `PluginTabPage`(`hooks/usePluginTabs.ts` — 메인 탭 줄 세션 탭 뒤 `SessionTabs/PageTab.tsx`, 세션 영역을 덮고 터미널은 크기 그대로(z-60, Chat 위), 플러그인당 하나, 저장 안 함, ⌘W 는 탭만(프레임 안의 ⌘W 는 렌더러가 못 보고 macOS 가 Window 메뉴로 넘긴다 — main `before-input-event` 가 키를 보고(`focusedFrame` 이 플러그인) 탭(분할 칸이면 그 칸) 닫기를 보내고, macOS 가 같은 키를 넘기는 Window 메뉴 Close 는 `role: 'close'` 가 아닌 자기 항목 `window-close` 라 창을 안 닫는다(같은 키 1초 안엔 다시 안 보냄 · 포커스 창이 없다고 불려도 메인 창 플러그인 프레임이면 탭, 아니면 `performClose:`). 팀장 실제 키 확인 11-30: role close 는 preventDefault 를 무시하고 창을 닫았고, 메뉴 click 만으로는 탭이 안 닫혔다 — 로그 `[plugin-frame-close] key|menu`·`[window-close] menu click`), ⌘K 는 탭이 앞이면 아무것도 안 지움, 세션이 화면에 오면(어느 길이든) 뒤로, 앞일 때 가려진 세션으로 가는 포커스는 탭 화면으로, 플러그인·전역이 꺼지면 닫힘 — 따로 창은 11-30 사람 결정으로 뺐다. 탭·분할 칸 머리에 Reload(그 페이지만)와 Restart(서버를 껐다 켜고 페이지 다시 — 폴더 플러그인이 고친 코드를 읽음, `restartPlugin` IPC, fb-1201 1b25118b))·GitHub 칸 아래 미리보기 `GithubSpecPreview`(IPC `plugins-parse-github` — 설치와 같은 파서)) · `ChatView/pluginChoices.ts`(`@` 순서: Sessions → 플러그인 묶음(설치 순) → Files). 폰은 아직 없음(백로그)
   - `FeedbackRelay.ts`: 피드백 위젯의 HTTP 요청을 main 에서 대신 보낸다 — 배포 렌더러는 `file://` 라 `Origin: null` 이 되고 라쏘런이 403 으로 거부한다. 수집 함수 경로만 허용
   - `GettingStarted.ts` · `src/shared/gettingStarted.ts`: 첫 사용 「Getting started」 카드(fb-1120b 튜토리얼 결정 3) — 네 칸(폴더 추가 · Claude/Codex 실행 · 첫 메시지 · **AI 연결**)을 **실제 결과로만** 체크: 사람이 넣은 폴더(Home·Playground·워크트리·API 등록 제외) · `TerminalManager.foregroundAgentKinds`(ps 한 번 약 0.15초, 전경이 claude/codex — 어느 세션에 claude/codex 가 묶이기 전에는 안 읽음) · `ConversationService.hasConversation`(대화 기록에 사람 말, 화면 flush 없음). 한 번 본 칸은 래치. 4번째 칸 「Connect an AI agent」(onboarding-1127)는 **Control API 서버가 실제로 떠 있음**(`controlApiServer.state().running`) **그리고** `~/.claude|.agents|.codex/skills/climanager-session/SKILL.md` 중 하나가 있을 때(심링크 허용, `skillInstallPaths`)만 체크 — 칸 안 버튼은 설명이 아니라 그 자리에서 한다: 「Turn on AI Control API」(Settings › Agents 와 같은 `set-control-api` IPC·같은 저장 키, 눌렀을 때만 · 켜기 전 한 줄로 무엇이 열리는지 · App 의 settings 사본도 갱신 — 안 하면 다음 저장이 도로 끈다) · 「Copy install command」(`SKILL_INSTALL_COMMAND`) · 「API docs」(`openExternal`). 두 조건의 실시간 값(`state.ai`)은 저장하지 않고 check 결과에만 얹는다. **`withAiStep` 없는 옛 저장값은 세 칸 그대로** — 끝냈거나 닫은 기존 사용자에게 카드가 다시 뜨지 않고, Settings › General 「Show Again」이 4칸으로 올린다. 강제 아님 상태는 `settings` 가 아니라 **전용 저장 키 `gettingStarted`**(환영 화면·설정 창이 settings 를 통째로 다시 써서). 환영 화면 Continue(첫 실행·Settings › General 「Show Again」)에만 생기므로 기존 사용자에겐 안 뜬다. 카드가 떠 있을 때만 렌더러가 3초마다 `getting-started-check`, 닫거나 끝나면 0. 「+」 메뉴의 Claude Code·Codex·Antigravity(`agy`)·OpenCode(`opencode`) 줄은 저장 템플릿이 아닌 **고정 줄**(`BUILTIN_AGENT_TEMPLATES` — Settings › Templates·⌘T 번호와 무관, 같은 프로그램의 내 템플릿이 있으면 그 줄은 숨김. 로고는 `Sidebar/AgentLogo.tsx` — Antigravity·OpenCode 는 simple-icons 에 없어 lobe-icons(MIT) 단색, OpenCode 는 가운데가 빈 틀이라 even-odd. Getting started 의 「에이전트」 칸은 여전히 Claude·Codex 만 센다). 설치 여부(`agent-cli-status`, 로그인 셸 → 없으면 대화형 셸 한 번 더, 1분 캐시)는 힌트일 뿐 — 없으면 흐리게 「Not installed」지만 눌린다, 판정 실패는 unknown(보통). 시험은 `CLIMANAGER_AGENT_CLI_FAKE`(테스트 모드에서만) 렌더러 `components/GettingStarted/GettingStartedCard.tsx`(빈 메인 칸 full · 세션이 열리면 사이드바 footerSlot compact) · `hooks/useGettingStarted.ts` · `components/Sidebar/AgentTemplateRows.tsx` · `hooks/useAgentCliStatus.ts`
   - `TerminalEventLog.ts`: 터미널마다 최근 사건(시작·복원·다시 붙음·붙기 시간 초과·Cmd+K·PTY 크기 변경 `80x30→111x43`(창 끌기처럼 몰린 것은 한 줄)·프로그램의 스크롤백 삭제 CSI 3 J·종료 코드·닫힘)과 창 사건(렌더러 크래시·새로고침)을 메모리에만 둔다 — 제보가 「무엇이 먼저 있었나」를 싣는 원본
   - `phone/`: 폰 연결(Settings › Phone, 기본 꺼짐) — `PhoneServer.ts`(127.0.0.1 두 번째 서버, Control API 와 분리, 정해진 경로만) · `phoneAccess.ts`(접근 판정 순수 함수: Tailscale serve 주인 로그인 + tailnet XFF, 아니면 짝지은 기기, Funnel 거절) · `PhoneDevices.ts`(6자리 · 10분 · 5회, 해시만 0600) · `PhonePush.ts`(웹 푸시 — 질문 대기·턴 끝(API 오류로 끝난 턴 포함), Mac 앞이면 안 보냄, 세션당 1분) · `phoneApi.ts`(Chat 은 `ConversationService` 를 같은 프로세스에서) · `phoneSockets.ts`(터미널: 스냅샷 → 이어 붙이기, **크기 메시지 거절**) · `tailscaleStatus.ts`(`tailscale status --json` 읽기만) · `phoneDoc.ts`·`phoneDocBridge.ts`(보고서를 분리 칸에서 — 토큰 경로 `/doc/`, 키트의 복사를 부모로 넘기는 스크립트, [`docs/decisions/0011`](docs/decisions/0011-phone-documents-in-a-sandboxed-frame.md)) · `phoneChatSettings.ts`·`PhoneSettingsMenu.tsx`(렌더러 phone/ — 이 폰에만: Return 으로 보내기 · 빠른 답(목록은 /me 의 `quickReplies` = Mac 설정, Mac 에 넣은 문구가 있으면 기본 켬) · 내 마지막 말 고정 · 다른 세션 알림 끄기) · `phoneConnections.ts`(지금 연결된 폰 — 소켓 또는 1분 안 요청, 이름·경로 Tailscale/USB·브라우저·연결 시각 → 설정 «Connected now», 순수) · `phoneFiles.ts`·`phoneFileAccess.ts`(폰이 대화 속 파일을 읽는 길 — 8단계 판정 `openGrantedFile`, 금지 목록은 순수 함수, [`docs/decisions/0010`](docs/decisions/0010-phone-reads-only-what-the-chat-names.md)) · 이름 바꾸기(0a4bdfff — 헤더 제목 누름 → `PhoneRenameBar.tsx`, `POST /api/phone/rename/<id>` 는 drive 만·Control API `renameSession` 그대로라 사이드바가 바로 따라옴. 끝내기는 아래 줄 ⋯ 의 End session) · 메모(84188aa0 — `phoneApi` `GET /api/phone/memo/<id>`·`PhoneMemoPanel.tsx`: 세션 헤더 📝 → 그 세션 메모 쪽을 읽기만, 줄마다 maskSecrets, 메모가 있는 세션만 목록에 `memoPages`) · `phoneUsage.ts`(사용량 보기 3b4efdfc — 앱 자체 `UsageTracker` 값 + agent-swap 이 있으면 로그인 셸로 `aswap list --json`, 폰이 볼 때만·60초 캐시·한 번에 하나·10초 제한, 이메일은 앞 2글자만, 렌더러 `PhoneUsagePanel.tsx`) · `phoneDock.ts`(Artifact Dock `list` 소켓 읽기 — 받은 순서 그대로, 네 상태, 마지막 목록은 메모리만, `docFor`) · 목록 줄 아이콘(59886f9c — `GET /api/phone/sessions` 의 `icon`(master·logo·ai, Mac 줄 `roleIcon` 순서)·`templateId`, 로고는 템플릿당 한 벌 `templateLogos` — `templateLogos.ts` 가 base64 PNG data URL·20,000자 이하만 싣는다, 서랍 머리는 `/phone/icon-180.png`) · 목록 List · Tree·⋯(7c4165af · f683eafe — Tree 는 main 이 사이드바와 같은 `sessionForestFor` 로 만든 `tree: { rows: {id, depth}[], unlinked }` 를 그대로 그림, Mac 「Show Session Tree」 끔이면 안 보냄, 선택은 폰 localStorage `phone-session-layout` · 줄 ⋯ `SessionRowMenu.tsx` = Rename·Copy Session ID(전체 id, 폰 클립보드로만 — phone-parity-1128)·Memo·End session(f683eafe r2 — `PhoneEndSheet.tsx` 확인 시트·작업 중/질문 대기면 한 줄 경고, Mac 사이드바 아래 「Ended from phone」, `POST /api/phone/end/<id>` → `ControlApiService.closeSession`, 결정 0009 고침), drive 기기만) · 폰 짝 2회차(phone-parity-1128, T210 — 폰 목록 빨간 점 `error`(폰 상태 검사기도 main 의 `lastTurnApiError` 를 받는다 — 사이드바 「Show Session Status」와 무관, 오류 글은 `maskLine`) · Mac Settings › Chat 「Collapse work」 끔이 `/me` `foldWork: false` 로 · 폰 Chat 이 터미널 전용 명령(`/config`)을 보내면 Terminal 위에 Mac 과 같은 「Back to Chat」 띠(`SessionScreen.tsx` `peek`)) · agy·OpenCode Chat(phone-parity-1128, T212 — `src/shared/conversation.ts` 의 `chatAgentOf` 로 Claude·Codex·agy·OpenCode 를 한곳에서 판정하고 `PhoneSession.agent`/`PhoneDocTarget.agent` 를 `ChatAgent` 로 넓혀 폰에서도 Chat 읽기·보내기·Stop·읽기만 모델 칩(fork·질문 카드·`/` 명령 없음)) · `phoneSetup.ts`(배선·IPC) ([`docs/decisions/0009`](docs/decisions/0009-phone-connection-second-server.md))
   - `Dictation.ts`: Chat 받아쓰기(마이크, macOS) — Swift 헬퍼 `native/dictation`(기기 안 인식만, `scripts/build-dictation.cjs`)를 자식으로 돌려 줄마다 JSON 을 창에 전한다. 한 번에 하나·시작한 창 것·창이 닫히거나 새로 고치면 끔. 권한은 앱 Info.plist(`electron-builder.yml` `extendInfo`)의 설명으로 묻는다 — 없으면 macOS 가 헬퍼를 SIGABRT 로 죽인다(`permission_setup`, 터미널에서 띄운 dev 빌드). 렌더러는 `ChatView/useDictation.ts`(받아 적기만, 보내기는 사람) · ⌘⇧D `toggleDictation`. 글은 받아쓰기 한 번 전체 — 말이 멈추면 인식기 결과가 새 말만 담고 다시 시작해서 헬퍼 `Transcript.swift` 와 main `shared/dictationTranscript.ts` 가 앞 글을 이어 붙인다(같은 규칙, T106 이 한 시험 표로 둘 다 본다)
   - `DictationLog.ts`: 받아쓰기 기록(Settings › Chat view 「Keep dictation log」, 기본 끔 — [`docs/decisions/0012`](docs/decisions/0012-dictation-log-stays-on-this-mac.md)) — `userData/dictation-log/YYYY-MM-DD.jsonl` 에 한 번에 한 줄(받아 적힌 글 `finalText` ↔ 보낸 입력칸 `sentText`·결과·에이전트·언어), 「Also keep audio」면 `audio/<id>.wav`(헬퍼 `--audio-out`). 폴더 0700·파일 0600, `maskSecrets` 로 가린 뒤 씀, 글 30일·소리 7일(시작 + 하루 한 번). 제보·폰·Control API 에 안 실림
   - `feedbackMode.ts`: 렌더러가 알린 「피드백 위젯 켜짐」을 main 이 기억 — 폰 서버가 `/api/phone/me` 로 넘긴다(`phone/phoneFeedback.ts` 가 릴레이·터미널 맥락 경로)
   - `feedbackTerminalContext.ts` / `maskSecrets.ts`: 제보에 실을 터미널 상태와 최근 200줄을 만든다. 줄은 비밀값·홈 폴더·계정 이름을 가린 뒤 나간다. 오른쪽 끝에서 끊긴 키도 가린다 — zsh 는 긴 입력 줄을 스스로 끊어 wrap 표시가 없다

2. **Renderer Process** (`src/renderer/`)
   - `App.tsx`: 메인 애플리케이션 컴포넌트, 상태 관리
   - `components/Sidebar/`: **리팩토링된 모듈형 사이드바 컴포넌트**
     - `index.tsx`: 메인 Sidebar 컴포넌트 (200줄 이하)
     - `WorkspaceItem.tsx`: 워크스페이스 항목 컴포넌트
     - `WorktreeItem.tsx`: Worktree 워크스페이스 항목 컴포넌트
     - `SessionItem.tsx`: 터미널 세션 항목 컴포넌트
     - `ContextMenus.tsx`: 컨텍스트 메뉴 컴포넌트들
     - `Modals.tsx`: 모달 컴포넌트들
     - `SidebarTitle.tsx`: 머리 줄 왼쪽 — macOS 신호등 자리(`TRAFFIC_LIGHTS_CLEAR_X` = 84, `utils/platform.ts`)와 보기 제목. 제목이 잘릴 폭이면 macOS 에서 숨긴다(91fce7bf r2 — 사람이 패널 위 띠 대신 고름, 기본 폭 256 에선 숨음). 신호등은 main 이 머리 줄 가운데(y 21, 분할 h-6 이면 13 — `window-header-compact`)에 둔다. 사이드바를 닫으면 메인 머리 왼쪽이 같은 자리를 비운다(`App.tsx` `MAIN_HEADER_LIGHTS_SPACER`)
     - `SidebarSearch.tsx`: 프로젝트 검색 입력 + 매칭(`findMatchingProjects`). 세션은 이름, 그다음 id 앞부분·붙여 넣은 세션 링크(`findMatchingSessions` — fb-1128 a74575ea). 검색 중엔 드래그 목록 대신 평평한 결과 목록을 쓴다 — 재정렬 핸들러는 받은 목록 순서를 그대로 저장해서, 걸러진 목록을 주면 행이 빠진다
     - `utils/sidebarSearchRequest.ts`: ⌘⇧S(`searchSessions`, fb-1129 5dec4dad) — 사이드바 검색을 열고 커서를 넣는다. 사이드바가 닫혀 있으면 App 이 열고 요청은 사이드바가 마운트될 때 `takeSidebarSearchRequest()` 로 받는다(사이드바는 닫히면 마운트되지 않아 이벤트만으로는 놓친다). 세션 우클릭 메뉴(사이드바 줄·탭)의 항목 오른쪽에 그 항목의 단축키를 보인다(`useShortcutKeys` — 사람이 바꾼 키 그대로, 없으면 안 보임)
     - `SidebarMoreMenu.tsx`: 머리 줄 「…」 메뉴 — 전체 접기(`sidebar-collapse-all`)·새 폴더(`sidebar-new-folder`). 인박스 종이 들어가며 버튼 수를 예전과 같게 두려고 접었다(기본 폭 256 에서 제목이 안 잘리게). 메뉴는 보기를 따른다 — All sessions 보기에서는 같은 자리에 세션 폴더용 항목(New Session Folder `sidebar-new-session-folder` · Add Workspace…)이 뜬다(제보 afbc3546 · 078ee766, `folderKind`). 세션 폴더 전체 접기/펼치기는 메뉴가 아니라 All sessions 머리 줄 버튼(`sidebar-collapse-session-folders`, 세션 폴더가 있을 때만 — 폴더 보기의 `+` 자리라 버튼 수가 같다, 제보 09aa3d01). 머리 줄 `+`(Add Workspace, `sidebar-add-workspace`)는 폴더 보기에만 있고 All sessions 에서는 이 메뉴의 「Add Workspace…」(`sidebar-more-add-workspace`)로 간다(제보 d9783659). 머리 줄의 보기 전환 버튼은 view-filter-1127 에서 빠졌다 — 보기는 도구 줄 `View ▾`(`AllSessionsToolbar`)에서 고르고, 그 자리는 비워 둔다(사람 11-27). 두 보기 모두 버튼 수가 같아(폴더 보기 `+` ↔ All sessions 접기/펼치기) 닫기 버튼이 제자리다
     - `CopyNotice.tsx`: 메뉴의 Copy 항목이 쓰는 클립보드 복사 + "Copied …" 알림
     - `SessionSelectionBar.tsx`: All sessions 에서 여러 세션 고르기(0d1e3d34) — `useSessionSelection`(고른 순서 · 닫힌 세션은 빠짐 · 보기를 떠나면 비움)과 목록 아래 막대 「N selected · Side by side · Copy IDs · ✕」. 체크 칸은 줄 아이콘 자리(마우스를 올리면, 하나라도 골랐으면 모든 줄) — 줄을 누르면 지금처럼 그 세션으로 간다. Copy IDs = 전체 id 한 줄에 하나(고른 순서), Side by side = 2~4개(`MAX_LINKED_SESSIONS`) `showSessions`. 검색 결과에는 없다
     - `SidebarAllSessions.tsx`: All sessions 보기 — 세션 폴더 줄(접기·개수·우클릭 이름 바꾸기/지우기) 밑에 그 폴더 세션, 그 아래 「No folder」 줄과 나머지. 세션 줄을 폴더 줄·「No folder」 줄에 끌어 놓으면 넣고 뺀다. 「No folder」 줄도 폴더 줄처럼 접힌다(▸/▾·`(n)` — cbc0ee48, 펼침은 localStorage `sidebar-no-folder-expanded`, 머리 접기/펼치기 버튼이 같이 셈), 접혀도 놓는 자리
     - `sessionDrop.tsx`: 세션 줄 끌기 컨텍스트 — 끌고 있는 id(dragover 는 끌기 데이터를 못 읽는다)와 「다른 세션 줄 위에 놓음 = Related 에 넣기」(제보 269168e4), 놓은 뒤 사이드바 아래 알림
     - `AllSessionsToolbar.tsx` · `SidebarViewMenu.tsx`: 두 보기 공통 목록 위 도구 줄(view-filter-1127) — 왼쪽 `View ▾` 드롭다운(`sidebar-view-menu`, `data-view` = folders·list·tree, 열면 `sidebar-view-menu-list` · 줄 `data-view-option`, 지금 보기에 ✓·포커스, ↑↓ Home End · Enter · Esc 는 칩으로 포커스 · 바깥 누름 · 칩 다시 누름으로 닫힘 — 닫힘 판정은 `useCloseOnOutside` 가 아닌 자기 메뉴·칩만 「안」으로 본다(그 훅은 표시 붙은 다른 메뉴 버튼도 안으로 봐서 거르기 메뉴와 겹쳤다, codex 리뷰). Settings › Sidebar 「Show Session Tree」 끔이면 Tree 줄 없음) — 머리 줄 보기 전환 버튼과 List · Tree 버튼을 합쳤다. 저장 키는 그대로(Folders = `sidebar-view-mode` folders, List·Tree = `all` + `sidebar-all-sessions-layout`). All sessions 에서는 그 옆에 💬 Threads · 역할/태그 거르기, 오른쪽 「＋ New session」(`all-sessions-new-session`, c63a93c0 — 폴더 보기에도). 도구 줄은 스크롤 목록 **위**(밖)에 하나만 있어 긴 목록을 내려도 남고, 보기를 바꿔도 같은 요소라 포커스가 남는다. 목록의 「Esc 로 고른 세션 풀기」를 도구 줄에도 단다(`clearSelectionOnEscape`). 검색 중에는 도구 줄도 숨는다(검색 결과는 보기와 무관). 보기 전환용 단축키가 없어 툴팁은 `useShortcutHint` 가 아닌 일반 title. 누르면 사이드바가 목록 **밖에서** `components/NewSessionDialog.tsx`(Related 창과 같은 작은 창 — 프로젝트·템플릿·이름, `overlay="window"`)를 띄운다 — 목록 안이면 포인터 추적이 창을 「목록 위」로 보고 새 세션의 최근 순서를 붙잡는다. 프로젝트 목록은 사이드바에 보이는 것(`sidebarWorkspaceOrder`), 기본값은 보던 세션의 프로젝트. 만든 세션은 관계를 만들지 않는다(연 세션이 없다). 시작에 실패하면(App `handleAddSession` 이 undefined) 창이 남고 「Could not start the session」 — Related 창도 같은 창이라 같이 뜬다
     - `SidebarSessionList.tsx`: 세션을 작업 영역 이름(흐리게)과 함께 평평하게 그리는 목록 — 도구 줄 `View ▾` 의 List(localStorage `sidebar-view-mode` = all)와 검색의 「Sessions」 묶음이 같이 쓴다. 행은 트리와 같은 `SessionItem`. 순서는 최근 본 순(`getRecentSessions`) 뒤에 안 본 세션을 사이드바 순서로(`utils/sessionNavigation.ts` 의 `orderByRecent`). All sessions(List·Tree·세션 폴더·검색) 세션 줄 우클릭 「Go to Folder」는 Folders 보기로 바꾸고 그 세션의 워크스페이스 폴더·워크스페이스(워크트리면 부모까지)를 펼쳐 줄을 화면에 두고 잠깐 `data-revealed` 로 표시한다(fb-1128 14d866d3, Sidebar `goToFolder`). 세션 메뉴에 「Disconnect AI」는 없고(11-28), 「Connect to agent conversation…」은 저장된 대화(`cliSessionId`)가 없는 세션에만
     - 답 스레드(anchor 있는 `opened` 관계의 자식 — `utils/relatedSessions.ts` `threadSessionIds`)는 사이드바 세션 목록(폴더 보기·All sessions List·Tree·세션 폴더·개수)과 ⌘[ ] 순서에서 빠진다(1b965ad1, `withoutThreadSessions`) — 보이는 곳은 답 아래 칩·스레드 칸·Threads 목록·사이드바 검색. 화면에 띄운 스레드(활성 세션·분할 칸)는 보는 동안 줄이 남는다. 보이는 줄만 끌어 순서를 바꾸면 숨은 세션은 끝에 남는다(main `reorder-sessions` 는 이름이 빠진 세션을 지우지 않고 끝에 둔다). 폰 세션 목록도 따른다 — `GET /api/phone/sessions` 는 스레드를 `thread: true` 로 표시해 보내고(나무·세션 폴더 머리글은 스레드 없이), 폰 List·Tree·개수는 빼고 폰 검색은 찾는다(`phone/sessionListLines.ts`)
     - `SidebarThreads.tsx` · `useThreadsView.ts` · `hooks/useAllChatThreads.ts`: All sessions 도구 줄 `View ▾` 옆 💬 아이콘(`all-sessions-threads`, 보기 탭이 아닌 따로 된 켜고 끄기, localStorage `sidebar-threads-open`) — 켜면 목록이 앱 전체 스레드(anchor 있는 fork 만)로 바뀐다: 상태 점 · 이름 · 상대 시각 / `in <부모> · <작업 영역>` / 갈라진 답 인용(`threadTurns.replyQuote`, 줄에서는 2줄) / Waiting for you · Working, 마지막 활동 순(고정). 줄을 누르면 그 스레드를 세션으로(Chat, fb-1120b 8a858cc3), 줄의 작은 분할 아이콘(`sidebar-thread-open-beside`)은 부모 세션 Chat + 그 스레드 칸, 오른쪽 위 ×(`sidebar-thread-close`, 마우스·포커스 때만)는 사이드바 Delete 와 같은 길로 그 스레드 세션을 끝낸다(385ccba4), 줄 우클릭은 세션 메뉴(`ChatView/threadSelection.ts` 가 칸 선택을 들고 있다), 사이드바는 Threads 에 남는다. 켜져 있는 동안 `View ▾` 는 흐리게(`data-dimmed`), 거기서 List · Tree 를 고르면 꺼지고 그 배치로. 배지 = waiting 수. main 은 `chat-threads-all`, 1초 감시는 All sessions 보기에 있는 동안 모든 부모로 넓힌다(배지 실시간 — 목록이 닫혀 있으면 인용 없이 읽는다, `threadListReads`). Folders 보기·사이드바 접힘이면 감시 0. 안 읽음 표시는 1차에 없음
     - `SidebarSessionTree.tsx`: All sessions 의 Tree 배치(`View ▾` 의 Tree, localStorage `sidebar-all-sessions-layout`) — 세션을 연 세션 밑에 들여 쓰고(`data-tree-depth`) 파일 나무처럼 ├ │ └ 안내선으로 잇는다(`treeGuidesFor` — 보이는 줄의 깊이만으로 계산, 접은 가지는 선이 안 내려감, a35f1aa1) 작업 폴더 경로를 앞에서 잘라 보인다(`workspaceLabelFromEnd`). 줄은 **이름이 먼저** — 경로가 먼저 줄고 모자라면 숨으며(접힌 둘째 줄), 그래도 긴 이름은 가운데를 접어 끝 12자를 남긴다(배치 세션 이름은 끝이 다르다). 마우스를 올리면 전체 이름 + 경로 나무는 `sessionForestFor`(`utils/relatedSessions.ts`) — 뿌리마다 Related 창의 `sessionTreeFor` 를 불러 규칙(고리·깊이 상한·뺀 짝·손으로 넣은 짝 제외)이 같다. 나무에 안 드는 세션은 「Not in a tree」. Settings › Sidebar 「Show Session Tree」(`showSessionTree`, 기본 켬)를 끄면 `View ▾` 에 Tree 줄이 없고 List(저장된 Tree 는 남아 다시 켜면 돌아옴) · 손으로 넣은 짝(끌기·Related Add)은 놓은 쪽이 부모이고 최근 손 짝이 연 세션을 이긴다(`splitTreeRelations`) · 순서는 최근 본 순이 아니라 고정(뿌리 사이드바 순·자식 관계 순, 제보 d44191ed) · 자식 있는 줄은 └ 자리 ▸/▾ 로 접고 localStorage `sidebar-session-tree-collapsed` 에 남긴다(dca55fd6) · List·세션 폴더 안은 고정 세션 아래 구분선(`session-list-pinned-divider`, f44ebd21)
   - `components/Feedback/`: feedback-kit 위젯 — `FeedbackGate`(비밀번호 관문·마운트), `FeedbackWidget`(배선, 통과한 뒤에만 lazy import), `FeedbackModeSetting`(Settings > Feedback 토글), `terminalContext`(제보가 어느 터미널 얘기인지 정하고 main 의 터미널 정보를 싣는다). 판정·상수는 `utils/feedbackGate.ts`
   - `components/SessionBreadcrumb.tsx` · `utils/sessionBreadcrumb.ts`: 세션 헤더 `폴더 > 프로젝트 > 세션` 경로(단일 헤더·분할 칸·Grid 창이 같이 쓴다). 폴더가 없거나 Playground 면 그 칸을 뺀다, 워크트리는 부모 폴더를 따른다, 좁으면 폴더·프로젝트부터 줄인다
   - `ChatView/draftStore.ts` · `draftHandoff.ts` · `HandoffNoticeToast.tsx` · `utils/sessionViewSwitch.ts`: Terminal ↔ Chat 전환(헤더 버튼·⌘⇧M·폰 탭)이 쓰던 글을 옮김(Chat Stop 뒤 Claude 가 되돌린 프롬프트도 같은 규칙으로 Chat 칸에 — 682ea4de. 옮겨 온 그 턴은 Chat 에서 아예 숨는다 — f49af50a r2: 마지막 턴은 `chatLib.returnedPromptTurns` 표시로, 다음 사람 턴이 오면 기록 규칙 `stoppedPromptTurns`(답 없이 다음 프롬프트가 온 사람 턴)로 — 다시 보내도·폰·리마운트 뒤에도 숨음. 감긴 줄·붙여넣기 자리표시로 돌아온 글도 보낸 글과 맞으면 `takeTerminalDraft(…, returned)` 가 줄마다 지우고 통째로 옮긴다) — Chat → 입력창(Enter 없음, 글 있으면 덮지 않음), 한 줄 초안 → Chat 칸, 여러 줄·Codex 는 토스트 안내만(main `ConversationService.placeDraftInTerminal`·`takeTerminalDraft`, 4b9cb0c2)
   - `components/HtmlDoc/` · `hooks/useDocPanes.ts` · `utils/docPanes.ts`: 앱 안 HTML 보기 렌더러 — `HtmlDocView`(그리기 = sandbox iframe · Source = 글 미리보기 500KB), 미리보기 창(`FilePreview` 의 `.html`: Preview/Source · Side by side · Browser · 「Sandboxed · no network」, `:줄` 이면 Source), `DocSplitPane`(분할 화면의 문서 칸 — 경로 머리 + Preview/Source · 브라우저 · 닫기). 문서 칸은 분할 목록(`splitLayout.sessionIds`)에 `doc:<n>` id 로 들어간다 — 세션을 id 로 찾는 곳은 못 찾고 넘어가며, 그리드 창·최근 본 목록·Related 는 `sessionPaneIds`/`viewedSessionId` 로 거른다. 4칸이면 Side by side 꺼짐(툴팁에 이유), 저장하지 않음, 마지막 문서 칸을 닫으면 옆에 두었던 세션으로 ⌘+ / ⌘- / ⌘0(5c6ddf8f): 포커스가 문서(그 iframe·미리보기 창·분할 칸 — `data-doc-zoom-scope`)에 있으면 App 의 `terminal-zoom` 처리가 `zoomFocusedDocument` 로 그 문서만 확대(iframe 요소를 1/z 크기로 배치하고 `transform: scale(z)` — 다리·CSP 그대로, 배율은 문서 경로마다 메모리에만, 단계 `utils/docZoom.ts`), 터미널 글꼴은 그대로
   - `components/ChatView/` · `SessionChatSlot.tsx` · `SessionViewToggle.tsx`: 세션 헤더 「Terminal / Chat」(메인 헤더는 아이콘만 — d5efaf86, 이름·단축키는 툴팁, 넓은 분할 칸은 글자 유지)과 Chat view(말풍선·마크다운·코드 색칠·작업 접기·질문 카드·입력칸). `ChatView/` 는 `window.api` 를 부르지 않고 `ChatTransport` 를 props 로 받는다(폰이 같은 부품을 쓴다) — Electron 쪽은 `utils/electronChatTransport.ts`. 2회차(ovis 대비 빠진 것, `gap.md`): 첨부 ＋·붙여넣기·끌어 놓기(제 경로를 `@path`, 미리보기는 data: — 앱 CSP 가 blob: 을 막는다) · 파일 경로 → `ChatFilePreview.tsx`(그림·글·웹 문서는 앱 미리보기, 그 밖은 Mac 기본 앱. 닫으면 포커스가 Chat 으로) · 그림 라이트박스 · 바뀐 줄 · Stop/Esc · 경과 시간 · 흐린 보낸 말풍선 · 대기 하나씩 · 계획 칩 · 모델 칩(바꾸기는 /model, 기본값도 바뀐다는 확인) · 문맥 칩 · `/`·`@` 자동완성 · 터미널 전용 명령 → 「Back to Chat」 띠 · 카드 번호 입력 · 빠른 답·Enter 설정(`ChatViewSettings.tsx`, Settings › Chat) · 레일 · 앞 턴 더 보기 · 스크롤 자리 기억. 단축키 ⌘⇧M Terminal/Chat · ⌘⇧I 입력칸 · ⌘⇧PgUp/PgDn 한 쪽(터미널이면 `requestTerminalPage` 로 스크롤백) · ⌘F 이 Chat 안 찾기(`findInChat` — `ChatView/ChatFind.tsx`, 그려진 턴만, 글은 안 바꾸고 CSS Custom Highlight 로 칠함, 미로드 턴은 「shown turns」 표지 · fb-1201 69b80649) — App 이 `sendChatCommand` 로 그 세션 Chat 에 전한다. 고정 키 ⌘↓ 맨 아래 · ⌘↑ 맨 위(터미널의 ⌘↑ ⌘↓ 와 같은 키 — Chat 의 `onKeyDownCapture`, 입력칸에 캐럿 뒤(앞) 글이 있으면 입력칸 몫, fb-1201 ffe11819). Mine 에서 내 말풍선을 누르면 Mine 을 끄고 그 턴으로 스크롤·잠깐 강조(선택·버튼·링크 누름은 아님, fb-1201 23e5f21f). 사이드바 Threads 줄의 인용·분할 아이콘은 부모 Chat 을 그 스레드의 답으로 스크롤·강조한다(`threadSelection.requestThreadReveal` — 창 밖이면 그 답까지 더 읽음, fb-1201 9f8c6615). 순수 함수는 `ChatView/chatLib.ts`
   - `phone/` + `../phone.html`: 폰 페이지(렌더러 두 번째 Vite 입구, 폰 서버가 낸다 — Electron 안에서 뜨지 않음). 세션 목록(작업 공간·세션 폴더 묶음·상태 점, 만들기 없음 · 끝내기는 줄 ⋯ 의 확인 시트로 — f683eafe r2) · 「Chat | Terminal」 · 데스크톱 `ChatView` 에 `phoneChatTransport`(fetch + WS) · `PhoneTerminal`(Mac 칸 수 그대로 축소, 키 바 `keyBar.ts`·iOS 키보드 `viewport.ts` — ovis, MIT) · 짝짓기 · 알림 · `PhoneDockPanel.tsx`(☰ → Dock, 대화 위 패널, 받은 순서 그대로 · `phone-dock.css`) · `PhoneFilePanel.tsx`(대화 속 경로·도구 ↗·첨부 칩 → 대화 위 패널: 사진·글·`.md`·받기 — 입력 가능 기기만, 뒤로 가기로 닫힘, 줄 수는 `phone-file.css`). 링크 목록은 `ChatView/chatMentions.ts`(화면과 같은 함수, main 이 판정에 씀). `components/PhoneSettings.tsx`(설정 Phone) · `PhoneBadge.tsx`(사이드바 아래 「Phone on · n connected」 + 끄기) · 문서 보기 `PhoneDocPanel.tsx`·`PhoneDocFrame.tsx`·`DocSendSheet.tsx`(코멘트는 시트에서 Send 를 눌러야 세션으로)·`docMessages.ts`(칸의 말·보낼 글·저장, 순수)
   - `components/TerminalView.tsx`: xterm.js 터미널 인스턴스
   - `components/StatusBar.tsx`: 포트 모니터링 정보 표시
   - `components/GitPanel.tsx`: Git 상태 관리 패널
   - `components/DiffModal/`: Diff 리뷰 모달 (라인 인용 → 에이전트 터미널 전송)
   - `components/UsageIndicator.tsx`: StatusBar 사용량 표시
   - `components/AgentIntegrationSettings.tsx`: Settings > Agents 패널
   - `components/Settings.tsx`: 설정 화면 — 왼쪽 목록은 묶음 넷(App: General·Keyboard·Sidebar / Sessions: Terminal·Chat·Templates·Agents / Connections: Phone·Git (Local)·GitHub·Port Monitoring·Loop / Editor), 제보 e3ac1981. 사이드바·헤더에 무엇을 보일지(글자 크기·세션 수·Home Workspace·Playground·탭·나무·Source Control·상태 점·Show Worktrees)는 Sidebar, Chat 설정은 Chat, 터미널 링크 둘(File Links·App Links)은 Terminal, 옛 Hooks 칸(Session Monitoring)은 Agents 맨 아래. Notifications 칸(Coming Soon 뿐)은 뺐다. 저장 키는 그대로 — 칸만 옮겼다 왼쪽 목록 위 검색칸(74c893e6, ⌘F — `SettingsCategoryList.tsx`): 낱말 모두·낱말 앞부분 일치로 칸을 거르고 맞은 설정 1~2개를 흐리게, Enter·누름이 그 칸을 열어 그 설정으로 스크롤·잠깐 강조. 찾을 설정은 `settingsIndex.ts` 표 한 곳(칸 id·그려지는 제목·낱말 — T208 이 제목이 실제로 그려지는지 본다). 단축키는 `SHORTCUT_LABELS` 에서 줄마다 항목이 저절로 생기고(이름·설명·묶음으로 찾음, fb-1201 16b8be39) 결과 끝 「Shortcuts」 묶음에 따로 나온다 — 줄마다 지금 키(Settings 가 들고 있는 값, 저장 전에 녹음한 키도) 또는 「Not set」, 누르면 Keyboard 칸의 그 줄로(r2 `searchShortcuts`). 한 칸에 맞은 설정이 2개를 넘으면 「+N more」를 눌러 전부 펼친다. Sidebar 의 「Header buttons」(d5efaf86, `HeaderButtonsSetting.tsx`) — 헤더 오른쪽 버튼마다 스위치(`hiddenHeaderButtons`, Source Control 은 옛 `showSourceControl`, Settings 는 끌 수 없음, 단축키는 숨겨도 동작 — `headerButtonShown` 은 `shared/types.ts`)
   - `hooks/`: **커스텀 훅**
     - `useWorkspaceBranches.ts`: 워크스페이스별 브랜치 정보 관리
     - `useTemplates.ts`: 커스텀 터미널 템플릿 관리
     - `useSidebarCollapseAll.ts`: 사이드바 전체 접기 — 접기 직전 펼침 상태를 기억했다가 다음 누름에 그대로 복원
     - `useSessionScreenStatus.ts`: 사이드바 상태 점의 모듈 저장소(`useSyncExternalStore`) — 줄마다 자기 항목만 고르므로 점 하나가 바뀌면 그 줄만 다시 그린다(App 상태에 두면 App 과 모든 줄이 다시 그려진다). 설정이 켜져 있으면 옛 배지(Settings › Agents › Session Monitoring 의 화면 추측·hook)를 대신한다
     - `useSessionFolders.ts`: All sessions 세션 폴더 목록과 동작(만들기·이름·지우기·펼침·세션 넣고 빼기) — 화면을 먼저 바꾸고 뒤에서 저장
   - `utils/reviewPrompt.ts`: diff 라인 선택 → 에이전트 프롬프트 조립
   - `utils/shortcutHints.ts`: 단축키 표시(`formatBinding` — Settings 와 같은 순서 ⌘⌥N, 다른 OS 는 Ctrl+Alt+N)와 툴팁 문구 `useShortcutHint()`(`hint('New page', 'memoNewPage')` → 「New page (⌘⌥N)」 + 둘째 줄에 `SHORTCUT_LABELS` 설명 「Add a page to the memo …」 — 제보 78a79526, 라벨이 이미 문장이면 세 번째 인자 `false` 로 한 줄). App 이 Settings › Keyboard 바인딩을 모듈 저장소에 넣어 바꾼 키가 툴팁에도 나온다(제보 386b0c76). 기본값과 저장된 키를 합치는 건 `effectiveShortcuts`(`shared/types.ts`) — **새 판에 더한 기본 키가 사람이 이미 다른 동작에 지정한 키와 같으면 그 기본값을 비운다**(`code: ''`, Settings 에 「Not set」 — 2회차 ⌘⇧M 이 T62 의 메모 키를 빼앗던 것). `KeyboardSettings`·메인 헤더·메모·사이드바·Related 버튼이 쓴다 — **단축키가 있는 버튼을 새로 만들면 title 을 이 함수로** 쓴다(시험 선택자는 `title^=` 앞부분 일치)
   - `utils/platform.ts`: 앱 단축키 수식키 판정 — macOS 는 Cmd 만, 그 외는 Ctrl. macOS 의 Ctrl 은 터미널 몫이라 단축키로 받지 않는다 (`useKeyboardShortcuts`·`KeyboardSettings` 가 사용)
   - `components/RelatedSessions/` · `utils/relatedSessions.ts`: 세션 헤더 「Related」 버튼과 모달 — 세 묶음(연 세션·이 세션을 연 세션·손으로 추가), 상태·마지막 줄·메모, 「대화:」 세션 배지. 탭 자리에 거르개 `RelationFilter.tsx`(All · Above · Beside · Below, 칸마다 개수 · ←/→·Home/End · localStorage `climanager.related.filter`, 33f92744) — 고른 묶음만 `RelationTree` 가 그리고 비면 안내 문구(`data-related-filter-empty`). 「Also related」는 All 에서만. 가려진 체크는 남지만 개수·상한·나란히·Copy for agent 는 보이는 줄만(`entriesForFilter`). 거르개 줄 오른쪽 「Filter by name」(`data-related-name-filter`, 낱말 모두 · 세션·작업 영역 이름 · Esc 는 글부터 지우고 다음 Esc 가 창을 닫음 · 저장 안 함, 4c2d2e9c — `treeMatchingName`). 헤더 버튼 개수는 거르개와 무관 이동·나란히 열기는 세션 링크와 같은 `showSessions`(App.tsx)
   - `components/Inbox/` · `hooks/useInbox.ts`: 인박스 — 사이드바 머리 줄 맨 앞 종(안 읽은 수, 사이드바를 접으면 메인 헤더에), 목록 팝오버(누르면 그 세션 — `showSessions`, 링크는 `terminalLinks.ts` 판정 — 둘 다 읽음으로 바꾸지 않는다), 세션 행 주황 점(`InboxDot`). 읽음은 줄의 ✓(`inbox-mark-read`)·「Mark all read」·API `POST /v1/inbox/:id/read` 뿐 — 세션을 열거나 봐도 안 읽은 채(제보 b165acc4). 두 줄을 넘는 요청은 줄에 마우스를 올리거나 포커스하면 전부 보인다(8bf5e3f9). 줄의 ↩ Reply(`InboxReply.tsx`, 5f9002d5)는 그 자리 아래 답장 칸 — Chat 보내기(`sendChatMessage`)와 같은 길이라 질문·입력줄 글이면 거절 문구를 칸 아래에, 일하는 중이면 대기열, AI 표시 없음, 읽음으로 안 바꿈. 에이전트 없는 세션·닫힌 세션은 버튼이 꺼지고 이유를 툴팁에
   - `components/Checklists/` · `hooks/useChecklists.ts` · `utils/dueDate.ts`: 헤더 체크리스트 — 메인 헤더 오른쪽 버튼 줄 맨 앞 칩(마지막에 본 체크리스트 — 다른 프로젝트의 세션으로 옮기면 그 프로젝트의 첫 체크리스트로 바뀌고, 그 프로젝트에 없으면 그대로(9ddedfe3). 작은 버튼 — 아이콘 · 끝낸 수/전체 · 마감 톤 점, 제목·마감 글은 툴팁(6ab4bf73), 분할 보기에도 남음)과 인박스처럼 portal 로 뜨는 패널(‹ ›·← → 넘김, 제목 더블클릭 이름 바꾸기, 프로젝트 선택, 마감(고른 날짜는 0.6초 뒤 저장), 진행 막대, 항목 체크·이름·×, Add an item…, + New checklist(지금 세션의 프로젝트로), Delete 두 번, 「by <만든 세션>」을 누르면 그 세션으로 — 41323382). ⌘⇧J(`toggleChecklists`). 마지막에 본 것은 localStorage `checklists-last-viewed`
   - `components/SessionNavButtons.tsx` · `hooks/useSessionHistory.ts`: 세션 헤더의 ‹ ›(보여 준 세션을 브라우저처럼 뒤로/앞으로 — 메모리에만, 닫힌 세션은 건너뜀)와 상위 세션 바로가기(이 세션을 연 세션이 하나일 때만)
   - `utils/terminalLinks.ts` · `components/TerminalLinkSchemesSetting.tsx`: 터미널 링크를 OS 로 넘겨도 되는지 판정 — 기본 허용(http·https·file·에디터) + 사용자가 Settings > Terminal 「App Links in Terminal」에 넣은 앱 스킴(`obsidian` 등, 기본 비어 있음). 그 스킴은 일반 텍스트(`obsidian://…`, 한글 그대로)도 링크로 잡는다. `javascript`·`data`·`climanager` 같은 예약 스킴은 넣을 수 없다
   - `utils/terminalPathSelection.ts`: 터미널 선택 → 경로 후보(소프트 줄바꿈 + Claude Code 식 들여쓴 이어짐 줄 잇기 — 윗줄이 cols−6 이상 칠해졌거나 아랫줄 첫 낱말이 안 들어가고, 아랫줄이 불릿·기호로 시작하지 않을 때. 공백 없는 선택은 앞뒤로 넓히고 `Bash(B=/…;` 같은 덩어리에서 경로 모양만 꺼낸다)·복사용 이은 경로. Finder/에디터 열기(우클릭·⌘⇧O/E)는 후보를 디스크에 있는 것까지 차례로, ⌘C 는 이은 결과가 공백 없는 한 덩어리일 때만 바꾼다(제보 09eff960 · 06db516a · 85703148). xterm 자체 copy 처리기가 textarea 에서 덮어써 copy 처리는 `stopPropagation` 이 필요하다
   - `utils/sessionLink.ts`: 세션 링크 `climanager://session/<id 또는 앞 8자>[,…]` — 터미널에서 누르면 그 세션으로(여럿이면 분할 화면, 최대 4). 화면 전환만 한다(터미널 출력은 믿을 수 없는 글). 에이전트는 터미널에 **앞 8자**로 찍는다 — Claude Code 는 화면보다 긴 낱말을 들여쓰기로 끊어 링크를 깨뜨린다
   - `constants/`: **상수 및 유틸리티**
     - `icons.tsx`: 템플릿 아이콘 매핑
     - `styles.ts`: 공통 스타일 상수

3. **Preload** (`src/preload/`)
   - `index.ts`: Main ↔ Renderer IPC 브릿지 (contextBridge)
   - `index.d.ts`: TypeScript 타입 정의

4. **Shared** (`src/shared/`)
   - `types.ts`: Main/Renderer 공통 TypeScript 타입 정의
   - `terminalResize.ts`: `resizeKeepingBottom` — 높이만 바뀌는 resize 를 「화면 아래 기준」으로(줄 때 위 줄이 스크롤백으로, 늘 때 스크롤백에서 되돌림). 렌더러 xterm(`TerminalView`)과 main 미러(`TerminalMirror`)가 **같이** import 한다 — 두 사본이 다르게 줄이면 복원 히스토리가 사용자가 본 것과 달라진다(아래 렌더링 불변식 7)
   - `sessionLabels.ts`: 세션 역할(`role` — lead·work·talk·watch 고정 목록)·태그(`tags` — 자유 글) 읽기·정규화·거르기 순수 함수([`docs/decisions/0015`](docs/decisions/0015-session-role-and-tags.md)). main IPC `set-session-labels`·Control API(`POST /v1/sessions/:id/labels`·`GET /v1/sessions?role=&tag=`·MCP `set_session_labels`)·렌더러(사이드바 줄 아이콘 자리 `SessionRoleIcon` · 우클릭 `Role ▸`·`Edit Tags…` `SessionLabelMenuItems` · 탭 메뉴 `Role & Tags…` · 편집 창 `SessionLabelsDialog`(App 에 한 번) · All sessions 거르기 버튼 `SessionLabelFilter`, 역할·태그가 하나라도 있을 때만)가 같이 쓴다. 이름은 작업 요약 그대로

### 상세 레퍼런스

기능 목록, 데이터 흐름, 세션 라이프사이클, 저장 스키마, IPC 채널 전체 목록은
[`docs/architecture/CLAUDE.md`](docs/architecture/CLAUDE.md)에 있다. 서브시스템을 만질 때 읽는다.

### Code Organization & Best Practices

#### 컴포넌트 분리 원칙

1. **단일 책임 원칙**: 각 컴포넌트는 하나의 명확한 역할만 수행
   - `SessionItem`: 터미널 세션 렌더링 및 상호작용
   - `WorkspaceItem`: 워크스페이스와 자식 요소 관리
   - `WorktreeItem`: Worktree 전용 렌더링 로직

2. **로직 분리**: 커스텀 훅으로 비즈니스 로직 추출
   - `useWorkspaceBranches`: 브랜치 정보 로딩 및 상태 관리
   - `useTemplates`: 템플릿 로딩 및 설정 변경 감지

3. **재사용성**: 공통 로직은 유틸리티로 분리
   - `getTemplateIcon`: 아이콘 이름 → React 컴포넌트 매핑
   - `NOTIFICATION_COLORS`: 알림 상태별 색상 상수

#### 리팩토링 결과

- **Sidebar.tsx**: 820줄 → 200줄 이하 (75% 감소)
- **컴포넌트 수**: 1개 → 7개 모듈로 분리
- **재사용성**: 중복 코드 제거, 유지보수성 향상
- **타입 안전성**: TypeScript 타입 정의 개선

## Important Notes

### macOS-Specific Features

- **Port Monitoring**: `lsof` 명령어는 macOS/Linux 전용이므로 Windows에서는 동작하지 않습니다
- **Vibrancy Effect**: macOS 전용 투명 유리 효과 UI 사용
- **Default Shell**: macOS는 `zsh`, Windows는 `powershell.exe` 사용

### External Command Execution (PATH Issue)

Finder/Spotlight에서 앱 실행 시 터미널 PATH를 상속받지 못하는 문제가 있습니다.
`code`, `gh`, `git` 등 외부 명령어 실행 시 반드시 **로그인 쉘**을 통해 실행해야 합니다.

```typescript
// ❌ 잘못된 방법 - Finder에서 실행 시 PATH 못 찾음
exec('code .')

// ✅ 올바른 방법 - 로그인 쉘로 ~/.zshrc 로드 후 실행
exec('/bin/zsh -l -c "code ."')
```

`execWithShell()` 헬퍼 함수가 이를 자동으로 처리합니다 (`src/main/index.ts`).

### Terminal Management

- 모든 터미널 세션은 React 컴포넌트가 unmount되어도 node-pty 프로세스는 유지됩니다
- 세션 전환 시 `display: none`으로 숨기기만 하여 터미널 상태 보존
- 터미널 크기 조정은 FitAddon을 사용하여 자동으로 처리

### Git Worktree

- **Workspace 구조**: Worktree는 별도의 workspace로 생성되며 `parentWorkspaceId`로 부모 workspace와 연결
- **디렉토리 구조**: `{workspace-path}/../{workspace-name}-worktrees/{branch-name}` 형식
- **자동 정리**: Worktree workspace 삭제 시 `git worktree remove --force` 실행
- **다중 세션**: 각 worktree workspace는 여러 터미널 세션을 가질 수 있음
- **브랜치 제한**: 브랜치가 이미 존재하면 worktree 생성 실패

### Feedback Widget

- **피드백 위젯 — 부착 타입 `dev+url`**: `pnpm dev`(localhost)에선 항상, 배포 앱은 Settings > Feedback 에서 비밀번호를 넣은 Mac 에서만 뜬다. 판정 `src/renderer/src/utils/feedbackGate.ts`. 수집처: 라쏘런 프로젝트 `3fa1c5e0-971e-45df-a514-675b18af0085`(CLI Manager 사이트), 소스 `climanager-app`(허용 호스트 `desktop.climanager.solhun.com` — 실제 사이트가 아니라 main 릴레이가 붙이는 Origin). URL·KEY 는 빌드 변수 `VITE_DP_FEEDBACK_URL`/`VITE_DP_FEEDBACK_KEY`(`.env.local`, 커밋 금지)
- 전송은 렌더러가 아니라 main(`FeedbackRelay.ts`)이 한다. 제보의 `url` 도 `https://desktop.climanager.solhun.com/` 로 바꿔 싣는다 — 실제 주소는 `file://…/app.asar/…` 라 서버가 400 으로 거부하고 설치 경로까지 샌다
- **모든 제보에 터미널 정보가 기본으로 실린다**(체크박스 없음 — 2026-10-18 사용자 결정). 대상 터미널은 지목한 요소가 든 터미널(또는 사이드바 세션 행) → 마지막으로 포커스된 보이는 터미널 → 하나뿐인 보이는 터미널 순이고, 여럿 보이는데 고른 게 없으면 싣지 않는다(추측하지 않는다). 숨긴 터미널은 `visibility: hidden` 이라 크기로는 못 가른다
  - 사건은 제보의 `logs` 로 가서 라쏘런 「앱 로그」에 뜬다(`[terminal] scrollback-erased` 등). 상태·최근 줄은 `context.extra.terminal` → 서버 `meta.extra.extra.terminal`(「기타」 카드에 JSON 으로 보인다)
  - 최근 줄은 비밀값을 가리지만 **스크린샷은 가리지 않는다** — 화면에 보이는 그대로 간다
- **폰 화면(phone.html)에도 같은 위젯이 뜬다** — 조건은 Mac 과 같다(그 Mac 이 피드백 모드 켜짐 · 개발 빌드는 항상). 폰은 스스로 판정하지 않는다(`adb reverse` 면 폰 주소도 localhost): 렌더러가 켜짐을 `feedback-mode` IPC 로 알리고(`src/main/feedbackMode.ts`) `/api/phone/me` 의 `feedback` 플래그(drive 기기에만)로 판정, 꺼져 있으면 위젯 청크를 안 받는다. 보내기는 `POST /api/phone/feedback/relay` → 기존 `relayFeedbackRequest`(15MB 상한, watch 403, 꺼짐 403), 보던 세션의 터미널 줄은 `GET /api/phone/feedback/terminal`(`src/main/phone/phoneFeedback.ts`). 키트의 떠 있는 버튼은 CSS 로 숨기고(오른쪽 아래 = Chat 보내기·키 바) ☰ 서랍 머리 「Feedback」 버튼이 서랍을 닫고 **요소 지목**을 시작한다(키트 기본 — 탭이 click 으로 가서 지목된다, 갤럭시 실측 11-05). 지목 중에는 ☰ 탭도 지목이라 「화면 전체」·「지목 끄기」는 오른쪽 아래 독 메뉴에 있다. 키트 리포트 모달은 100vh(키보드에 안 줄어드는 큰 뷰포트)라 보내기가 키보드 뒤로 숨어서 `phone.css` 가 보이는 높이(`--phone-visible-height`, `viewport.ts`)로 줄이고 버튼 줄을 아래 고정한다. 제보 `url` 은 `…/phone?screen=list|session`, `extra` 는 `surface: 'phone'`·appVersion·`phoneDevice`(짝지은 이름 — Tailscale 로그인 이메일은 안 실음)·`phoneSessionId`·`phoneView`·`terminal`(source `viewing`)
- 비밀번호·릴리즈 빌드·검증 절차는 [`docs/operations/CLAUDE.md`](docs/operations/CLAUDE.md) 「Feedback widget」

### GitHub Integration

- **gh CLI 필요**: GitHub 기능 사용을 위해 gh CLI 설치 및 인증 필요
- **Push**: `git push origin <branch> --set-upstream` 실행
- **PR 생성**: `gh pr create` 명령어 사용, 자동으로 브랜치 푸시
- **인증**: `gh auth status`로 인증 상태 확인, `gh auth login --web`으로 로그인

### Build Configuration

- `electron-vite`는 Main/Preload/Renderer를 별도로 번들링. 설정 파일은 **`electron.vite.config.ts`**(점) — 옆의 `electron-vite.config.ts`(하이픈)는 이름이 달라 한 번도 읽히지 않았다(없는 `@vitejs/plugin-react` 를 부른다). 렌더러 입구는 둘(`index.html` · `phone.html`)이고 `manifest: true` — 폰 서버가 manifest 로 폰이 싣는 청크만 낸다
- main 이 쓰는 npm 패키지를 `dependencies` 에 넣으면 번들에서 빠지고(외부화) 배포 앱에는 없다(`electron-builder.yml` 이 node_modules 를 allowlist 로만 싣는다). 번들에 넣을 것(`ws`·`web-push`)은 `devDependencies` 에 둔다 — 렌더러의 react 와 같은 규칙
- **번들한 패키지의 선택 의존성은 Vite 가 빈 객체로 바꾼다** — `try { require('bufferutil') }` 가 실패하지 않아 대체 코드로 안 간다. `ws` 는 32바이트 이상 클라이언트 프레임에서 없는 `unmask` 를 불러 main 이 멈췄다(T76) → `electron.vite.config.ts` main `define` 으로 ws 자신의 끄기 스위치(`WS_NO_BUFFER_UTIL`)를 박았다. 새 패키지를 번들하면 `out/main/index.js` 에서 `__viteOptionalPeerDep_` 를 찾아본다
- Renderer는 Vite + React HMR 지원
- Main/Preload는 CommonJS 모듈 시스템 사용 (`type: "commonjs"`)

### Terminal Rendering Invariants (회귀 주의)

CLI TUI(Claude Code, Codex)의 화면 갱신 패턴 때문에 도입된 동작들. 변경 시 반드시 `pnpm test:term`으로 검증할 것.

1. **`scrollOnEraseInDisplay: true`** (TerminalView.tsx, xterm 6.0+)
   - CLI가 전체 클리어(CSI 2J)할 때 viewport 내용을 지우는 대신 scrollback으로 보존
   - 이 옵션이 없으면 클리어마다 화면에 보이던 대화 내용이 영구 파괴됨
2. **숨김 터미널 resize 보류 — xterm 도 PTY 크기에 묶어 둔다** (applyTerminalDimensions)
   - `visible`이 아닌 터미널은 PTY resize를 보내지 않고, **xterm resize 도 하지 않는다**(Grid 창의 `disablePtyResize` 만 예외)
   - PTY resize = SIGWINCH = CLI 전체 리페인트 → 터미널 N개면 창 드래그 1번에 N개 세션의 scrollback이 리페인트 잔여물로 오염됨
   - 숨긴 xterm 만 크기를 바꾸면 프로그램은 옛 크기로 그리는데 화면은 새 크기로 접어 쓴다 — 그 잔해가 보인 뒤에도 스크롤백에 남고, main 의 미러(PTY 크기)와 달라진다(제보 325d9a7d 에서 화면 ↔ 미러가 달랐다)
   - visible 전환 시 visibility effect가 `lastPtySizeRef`를 비워 최신 크기를 xterm·PTY 에 정확히 1회 적용
   - **숨긴 채 만들어지는 터미널도 상자에 맞춘 크기로 PTY 를 띄운다.** 숨김은 `visibility: hidden` 이라 상자 크기가 이미 있다. 예전엔 80×30 으로 띄워 복원된·API 가 연 Claude 가 대화 전체를 80칸으로 그렸고, 처음 볼 때의 resize 에 Claude Code 는 **화면에 보이는 줄만** 새 폭으로 다시 그려서 80칸 사본이 그 위 스크롤백에 남고 경계에서 줄이 빠지거나 겹쳤다(제보 f77530f2 · 325d9a7d — 좁은 사본의 가장 긴 줄이 정확히 80). 회귀는 `t41-hidden-terminal-size.spec.ts`
3. **출력 IPC 배칭** (TerminalManager.enqueueOutput)
   - pty 청크를 4ms 윈도우로 병합 후 renderer로 전송 (TUI 1프레임 = 1메시지)
4. **터미널 데이터 리스너는 effect cleanup에서 해제** (dataCleanup)
   - 과거에 Promise 콜백 반환값으로 잘못 등록되어 리스너 누수 있었음
5. **워크스페이스별 터미널 목록에는 안정적인 key가 있어야 한다** (App.tsx)
   - 목록이 `workspaces.map(...)` → `sessions.map(...)` 중첩 배열이라, 바깥에 key가 없으면 React가
     **index로** 짝을 맞춘다. 워크트리 sync·워크스페이스 삭제로 배열이 줄면 그 뒤 전부가 언마운트
     → 재마운트된다. PTY는 살아남지만(`TerminalManager`가 기존 id를 건너뜀) xterm 버퍼가 통째로
     날아가 "터미널이 리셋됐다"로 보인다. 회귀는 `t12-workspace-list-remount.spec.ts`가 잡는다
     (지금은 6번 덕에 히스토리를 다시 그리지만, 재마운트는 여전히 터미널마다 스냅샷 왕복이다)
6. **뷰는 붙을 때 히스토리를 받고, 확인한 뒤에야 실시간 출력을 받는다** (TerminalManager.attachView)
   - `terminal-create` → `{ existed, snapshot, snapshotSize, attachToken }`. main 은 그 터미널 출력을 보류하고, 미러를 write 콜백 안에서
     직렬화한다(보류 직전까지의 출력만 정확히 담김). 뷰가 스냅샷을 쓰고 리스너를 단 뒤 `terminal-attached` 를 보내면 보류분을 보낸다.
     터미널당 한 번에 하나만 붙고, 확인이 안 오면 3초 뒤 푼다. 순서를 바꾸면 출력이 빠지거나 두 번 찍힌다
   - `existed: true` 인 뷰는 시작·resume 명령을 **절대 다시 입력하지 않는다**. 렌더러가 죽거나 창을 다시 열면 PTY 는 살아 있는데,
     2026-10-12 에 다시 열린 창이 살아 있는 Claude 4개에 `cldy --resume <id>` 를 입력해 다음 프롬프트와 함께 전송됐다
   - 렌더러가 죽으면(`render-process-gone`) 1분 3회까지 자동 새로고침한다. 회귀는 `t29-scrollback-survival.spec.ts`
   - 복원한 히스토리는 새 프로그램이 뜨기 **전에 스크롤백으로 올린다**(구분선까지). Claude 는 다시 그릴 때 화면의 모든 줄을
     지운다 — 실제 `claude --resume` 에서 화면에 남아 있던 복원 줄과 구분선이 첫 리페인트에 지워졌다. 미러도 렌더러처럼
     `scrollOnEraseInDisplay: true` 여야 이 이동과 CLI 의 전체 클리어가 두 쪽에서 같게 처리된다. 스냅샷은 찍힌 크기와 함께
     가고 뷰는 그 크기로 맞춘 뒤 쓴다 — 줄 수가 다르면 스크롤백 줄이 화면으로 내려와 같은 식으로 지워진다

7. **높이 변경은 화면 아래 기준 — 렌더러·미러가 같은 함수로** (`src/shared/terminalResize.ts`)
   - Claude Code 는 SIGWINCH 에 화면 맨 위(`CSI H`)로 가서 화면 줄 전부를 자기 출력의 끝(`rows-1` 줄, 마지막 줄은 비움)으로 다시 쓴다. 스크롤백은 안 건드린다.
     xterm.js 기본 resize 는 커서가 맨 아래가 아니면 아래 줄을 버리고(줄 때)·빈 줄을 붙여서(늘 때) 다시 그린 화면이 엉뚱한 줄에 덮인다 — 답 첫 줄 사라짐·배너 중복(T86 녹화 재생)
   - 커서 아래에 내용(입력 상자·footer)이 있을 때만, 마지막 내용 줄(빈 줄 하나는 남김)을 커서로 보고 resize 한다(xterm 내부 `_core.buffer.y` — 이스케이프로 옮기면 아직 안 읽은 출력 뒤로 줄을 선다). 늘 때는 화면이 찼을 때(맨 아래 빈 줄 2 이하)만 스크롤백에서 되돌린다 — 짧은 프로그램 위의 복원 구분선을 끌어내려 지우지 않게
   - 폭 변경·대체 화면·스크롤 영역·커서 아래가 빈 셸은 xterm 그대로. 폭 변경의 옛 폭 사본은 Claude 몫이라 고치지 않는다(T86 e1 = 옛 동작과 같음)
   - 창 크기 변경 한 번 = PTY resize 한 번(`TerminalResizeManager` — rows 만 바뀌면 즉시, 폭이 바뀌면 100ms 뒤 rows·cols 함께). 회귀는 T86(유닛)·T87(앱)

### Agent Hook Invariants (회귀 주의)

사용자가 소유한 설정 파일을 편집하는 유일한 코드이므로, 변경 시 반드시 `t8-hook-install.spec.ts`를 돌릴 것.

1. **HTTP가 아니라 파일 스풀** (`~/.climanager/events/`)
   - HTTP 훅은 앱이 꺼져 있으면 **매 턴마다** 연결 타임아웃만큼 CLI를 붙잡는다. 파일 쓰기는 앱 상태와 무관하게 즉시 성공. (Orca도 같은 이유로 파일 방식)
2. **훅 스크립트는 POSIX sh + 항상 `exit 0`**
   - node 의존 금지(Finder 실행 시 PATH 문제), JSON 파싱 금지(앱이 담당). 브리지가 깨져도 에이전트는 멈추면 안 된다.
3. **기존 설정은 삭제가 아니라 래핑(chain)**
   - statusLine·notify에 이미 값이 있으면 캡처해서 우리 스크립트가 대신 호출. 재설치 시 **자기 자신을 chain하지 않도록** 마커로 판별 (무한 재귀 방지).
4. **스풀 파일은 mtime 순으로 처리**
   - mktemp 이름은 랜덤이라 순서가 없다. `turn-start`↔`turn-end`가 뒤집히면 상태가 반대로 판정됨.
5. **heuristic은 제거하지 않는다**
   - `AgentStatusResolver`가 우선순위(hook > osc > heuristic)로 조정. 훅 미설치 세션은 기존 동작 유지.
6. **Codex 윈도우는 `window_minutes`로 판별**
   - `primary`/`secondary` 슬롯 위치는 플랜마다 다르다(주간이 primary인 계정 실측). 이름으로 가정 금지.

### AI Control API Invariants (회귀 주의)

AI가 셸에 명령을 입력할 수 있는 유일한 경로. 변경 시 반드시 `t15-control-api.spec.ts`를 돌릴 것
(워크스페이스 등록·해제를 만지면 `t21-control-api-workspaces.spec.ts`도).
근거는 [`docs/decisions/0005-ai-control-api-local-http.md`](docs/decisions/0005-ai-control-api-local-http.md).

1. **기본 꺼짐 + 127.0.0.1 + 토큰 + Host/Origin 검사** — 하나라도 빼면 웹페이지·다른 머신이 셸을 조작할 수 있다
2. **API가 켜져 있으면 모든 세션에 닿는다. `aiControl`은 권한이 아니라 표시다** — 처음 읽기·입력·대기·포커스 때 붙고, API `release` 가 표시를 떼고 걸려 있던 `wait`를 409로 끊는다(사이드바 "Disconnect AI" 메뉴는 2026-11-28 뺐다 — 끝내는 수단은 API 끄기, T197). 접근을 끝내는 수단은 API를 끄는 것. 미러는 API 와 상관없이 **모든 터미널에 pty 생성 시점부터** 붙는다 — 첫 접근 때 붙이면 빈 화면이 되고, 리페인트로 채우면 렌더링 불변식 2번을 깬다. API 를 꺼도 미러를 떼지 않는다: 히스토리 원본이다 ([`docs/decisions/0006`](docs/decisions/0006-control-api-reaches-every-session.md), [`0008`](docs/decisions/0008-terminal-history-lives-in-main.md))
3. **화면에 질문이 떠 있으면 텍스트 입력 거부(409)** — Enter가 강조된 선택지를 고른다. 실측: Claude Code 폴더 신뢰 대화상자에서 "No, exit"가 선택돼 종료됐다
4. **첫 프롬프트는 "명령이 자식 프로세스로 떴고, 그 뒤 2초 조용"일 때만** — 무음만 보면 느린 셸 프로필에서 프롬프트가 셸로 선입력된다
5. **`@xterm/headless`는 파일 경로로 import해 번들에 넣는다** — `electron-builder.yml`은 node_modules를 allowlist로만 싣기 때문에 런타임 require는 배포 앱을 시작 시 죽인다
6. **테스트는 `CLIMANAGER_HOME`을 반드시 격리** — 없으면 서버가 시작을 거부한다(실사용 토큰 파일 보호)
7. **API는 자기가 등록한 워크스페이스만 해제한다** — `Workspace.aiRegistration`이 없으면 사용자 것(구버전 store 포함)이라 `403`. 폴더 지정·`ephemeral`은 새로 등록할 때만 적용하고 기존 워크스페이스는 옮기지 않는다. 디스크의 파일은 절대 지우지 않는다 ([`docs/decisions/0007`](docs/decisions/0007-api-cleans-up-only-its-own-registrations.md))

### CI

`.github/workflows/ci.yml`이 모든 push/PR에서 typecheck → build → 시크릿 스캔 → 위생 검사 →
테스트를 돌린다. macOS 러너를 쓴다(node-pty 네이티브 빌드 + 실제 Electron 구동이 필요).
설치 뒤 `electron-builder install-app-deps` 단계를 빼지 않는다 — 없으면 node-pty 가 Node ABI(127)로 남아
main 이 로드 중 죽고 앱 구동 시험마다 `electron.launch` 가 180초를 기다려 job 이 25분에 취소된다(08-16 부터 11-11 PR #117 까지 한 번도 끝까지 못 갔다).

`t2`·`t3`는 gitignore된 녹화 fixture에 의존해 CI에서 제외돼 있다 —
[`docs/found-defects.md`](docs/found-defects.md) 참고. 스위트가 green인 척하지 않으려고
명시적으로 뺐다.

릴리즈는 로컬 스크립트로만 한다 — 태그로 도는 게시 워크플로는 서명 시크릿이 없어 공증본을
덮어쓸 수 있어 v1.9.0 이후 삭제했다
([`.claude/rules/deploy-workflow.md`](.claude/rules/deploy-workflow.md)).

### 성능: 무엇이 실제로 비싼가 (2026-08-17 실측)

"터미널 상태 검사가 무거울 것"이라는 직관은 틀렸다. 실측값:

| 작업 | 비용 | 비고 |
|---|---|---|
| heuristic 폴링 (`pollStatus`) | 4.5µs/회 · 터미널 24개에서 **CPU 0.02%** | 꺼도 체감 없음 |
| 출력 처리 (`processWithStatus`) | 5.7µs/청크 · 60청크/초에서 **CPU 0.03%** | |
| **포트 모니터** | 5초마다 `lsof` 1회(50ms) **+ 리스닝 포트마다 1회**(30ms) | 포트 11개면 **CPU 약 7%** |
| 화면 미러 — **항상 모든 터미널** (히스토리 원본, 0008) | 5~7µs/청크 · 23~28MB/s · 실제 Claude 세션(평균 0.5KB/s)에서 **CPU 0.002%**, 피크(4KB/s) 0.015% | 2000줄 가득일 때 힙 0.86MB + 줄 버퍼 — **RSS 80열 약 2.5MB · 200열 약 8MB**(2026-10-13 재측정. 예전 0.86MB 는 힙만 센 값) |
| 히스토리 디스크 저장 (`ScrollbackStore`) | 가득 찬 200열 미러 직렬화 **약 14ms · 370KB**, 쓰기 0.4ms | 출력이 있던 세션만 30초마다 → 바쁜 세션당 CPU 약 0.05%, 쓰기 약 44MB/h |
| 재시작 때 히스토리 복원 | 세션 40개 × 2000줄: 터미널 등록 **+0.6초**, 메인 RSS **+221MB**(세션당 약 5.5MB, 80열) | 미러가 2000줄을 채웠을 때의 정상 비용을 앞당긴 것. 줄이려면 `MIRROR_SCROLLBACK` |
| 대화 id 동기화 (`ClaudeSessionSync`) | 10초마다 레지스트리 목록+stat 약 1ms. `ps` 37ms 는 **새 Claude 프로세스가 보일 때만** | |
| `wait` 폴링 | 30~60µs/회 · 200ms 간격 → 대기 중인 세션당 **0.03%** | 대기 요청이 떠 있는 동안만 |
| 사이드바 상태 점 — 새 방식(`SessionScreenStatusPoller`, 켰을 때만) | 미러 46개 1회 판정 **중앙 0.17~0.24ms · 최대 0.53ms**(1초마다) · 턴이 오갈 때 IPC 56/분 · 줄 렌더 96/분 · App 렌더 **0** | 끄면 타이머·broadcast 0. 2026-10-29 T68(세션 41 · 부하 churn) |
| 빨간 점 — 마지막 턴 API 오류(`ApiErrorTails`, 켰을 때만 · 쉬는 Claude 세션만) | 바뀌지 않은 기록은 stat 하나(+ `locate` 의 존재 확인) · 세션 40개 1틱 **중앙 0.12ms · p95 0.28ms**(stat 만, 2026-11-23) · 바뀐 파일은 끝 256KB 읽기 0.22ms · 세션 목록은 메모리(워크스페이스 저장 때만 다시 읽음 — `store.get` 은 0.9~1.8ms) · 기록 못 찾은 세션은 30초마다만 다시 찾음 | 오류가 있을 때만 `ps` 로 셸이 앞인지 본다(세션마다 3초에 한 번, 비동기) |
| 사이드바 상태 배지 — Settings › Agents › Session Monitoring 화면 추측(렌더러) | 같은 부하에서 IPC 98/분 × 2방향 · App 렌더 **166/분** · 사이드바 줄 렌더 **7,636/분** · 쉬는 Claude 30개 전부 앰버 「Ready」 | 상태가 바뀔 때마다 App 상태(`sessionStatuses`)를 갈아 앱 전체가 다시 그려진다. CPU 차이는 이 부하에서 작다(렌더러 1.26% vs 0.95%) |

포트 모니터가 터미널 검사보다 **수백 배** 비싸다. 그래서 끄는 스위치는 그쪽에 있고
(Settings > Port Monitoring), pid→cwd 캐시로 반복 호출을 없앴다.

재측정: `node --expose-gc scripts/bench-control-api.mjs [녹화본]` (Control API 세 항목).
합성 출력은 실제보다 싸게 나온다 — 녹화본(`scripts/mock-cli/recordings/*.jsonl`)을 주고 잰다.
한 번만 재면 머신 부하에 10배까지 흔들린다(실측) — 스크립트가 5회 중앙값·최솟값을 낸다.

성능 작업을 하기 전에 반드시 다시 재라 — `pollStatus`는 `currentTool !== 'cc'`면 즉시
반환하므로, Claude Code로 인식되지 않는 입력으로 벤치마크하면 **90배 낮은 가짜 수치**가 나온다.

### Terminal Pipeline Testing

터미널 출력/스크롤/리사이즈 회귀를 잡는 Playwright Electron 테스트.

- **위치**: `tests/terminal/` — 261건 (2026-10-24 `--list`)
  - **새 시험 번호는 `origin/main` 에서 고른다** — `git fetch origin main && git ls-tree --name-only origin/main tests/terminal/ | sed 's#.*/##' | grep -oE '^t[0-9]+' | sort -V | uniq | tail -1` 다음 번호(머지 직전에 한 번 더). 브랜치 안에서 고르면 그동안 main 에 들어간 번호와 겹친다(2026-11-25 agy 시험 T166~T169 가 main 과 겹쳐 T176~T179 로 다시 매김)
  - T1 데이터유실 · T2 스크롤튕김 6종 · T3 히스토리보존 · T4 리사이즈폭풍 · T5 그리드창 · T6 Loop
  - T7 에이전트 통합(앱 구동) · T8 훅 설치 안전성 · T9 모듈 단위 · T10 공개 전 게이트
  - T11 UI 왕복 — 설정 토글을 실제로 클릭해 훅을 켜고 끈다. 모듈 테스트가 다 green인 채로
    남아 있던 Codex notify 삭제 버그를 잡은 유일한 테스트라, 느려도(14초) 유지한다
  - T12 워크스페이스 목록 리마운트 — 목록이 줄어도 뒤쪽 터미널이 다시 마운트되지 않아야 한다.
    판정은 DOM 노드 동일성으로 한다(스크롤백만 보면 타이밍에 속는다)
  - T13 워크트리 숨김 — 설정 토글이 저장값이 아니라 **사이드바**를 바꾸는지
  - T14 터미널 링크 — OSC 8 링크가 `shell.openExternal`까지 도달하는지, 파일경로는 수식키 없이
    클릭했을 때 에디터를 띄우지 **않는지**. 둘 다 끝단(main의 shell / 가짜 에디터 스크립트)에서 본다
  - T15 AI Control API — 모의 에이전트(`agent-mock.cjs`)를 API로 열고·입력·대기·읽기·회수·닫기까지,
    사용자가 연 세션 읽기·입력·이름 변경·닫기, `release` 가 `wait`를 끊는지(세션 메뉴엔 Disconnect AI 없음)와 그 뒤 재접속,
    그리고 토큰/Host/Origin 거부. 판정은 프로그램이 찍은 `ANSWER[n]`·사이드바 DOM·config.json
  - T19 Control API 입력·발견 파일 — 다른 인스턴스 종료가 발견 파일을 지우지 않는지, Codex 폴더
    신뢰 질문, 부하로 먹힌 Enter 재시도, Esc 직후 텍스트, 흐린 추천 문구 분리. 각 결함을
    `agent-mock.cjs` 옵션(`--box`·`--drop-enters`·`--codex-trust`)으로 재현한다
  - T20 잠자기 — 앱 프로세스 트리를 SIGSTOP 으로 8초 얼렸다 깨운다. 걸려 있던 `wait` 가 잠든 시간 때문에
    시간 초과로 돌아오지 않는지, AI 표시가 사이드바·config.json 에 그대로인지
  - T21 Control API 워크스페이스 정리 — 새 등록이 사이드바 폴더(설정 기본값·id·이름·최상위)에 들어가는지
    DOM 으로, AI 등록만 해제(사용자 것 403·세션 있으면 409), ephemeral 이 마지막 세션과 함께(UI 로 닫아도)
    사라지는지, 시작 시 남은 빈 ephemeral 정리, 폴더 설정 변경이 서버를 재시작하지 않는지
  - T22 마스터 세션 — 터미널 안에서 `CLIMANAGER_SESSION_ID` 가 보이는지, 그 값을 `X-Caller-Session` 으로
    붙여 세션을 열면 연 쪽이 장미색·왕관(`data-session-role="master"`)이 되고 열린 쪽에 `openedBy` 가
    남는지(REST·MCP), 헤더 없음·엉터리 id 는 무변화인지, 셸이 끝나면 표시가 풀리는지
  - T23 로딩 화면 — 세션 복원이 끝나면 "Restoring sessions…" 화면이 사라지는지, main 이 업데이트 설치를
    알리면 "Installing update…" 화면이 뜨는지. 세션 167개 재시작은 사이드바까지 5~9초 걸린다(2026-10-01 실측)
  - T24 복원 시 시작 질문 — 복원된(`--resume`) Claude 세션이 신뢰 질문("❯ No, exit")에서 Yes 를 고르고,
    복원된 Codex 세션이 `codex … resume <id>` 로 뜨며 업데이트 제안("› 1. Update now")을 Skip 하는지,
    새로 시작한 세션은 사람에게 남겨 두는지. 모의 대화상자(`agent-mock.cjs --claude-trust`)는 실제 화면을
    본떴지만 **키를 바로 받는다** — 실제 Claude 는 질문을 그린 직후의 키를 무시했다. 그래서 감시자는 화면이
    1.5초 조용해진 뒤 키를 하나씩 보낸다. 이 차이는 실제 Claude 복원으로만 확인된다(2026-10-01)
  - T25 Codex 대화 찾기 — Codex 는 `--session-id` 를 받지 않아, 시작 뒤 `$CODEX_HOME/sessions` 의 rollout
    첫 줄(`session_meta`: id·cwd·시작 시각)과 전경 프로세스로 대화를 찾는다. 같은 폴더 시작이 10초 이내면 비우며, 한 번 모호했던 파일은 한쪽이 끝나도 자동 연결하지 않는다. 다른 폴더·−2초/+30초 창 밖·이미 저장된 id 제외, ps/lsof 파서·실패 재시도·붙여넣은 UUID 후보·돌연변이 5종 검출도 확인
  - T26 탭 이동·닫기·삭제 — Cmd+[ ] 와 Cmd+W, 사이드바 삭제가 모두 **사이드바 순서**를 따르고(드래그 뒤 포함),
    삭제된 세션으로 가지 않는지, 활성 탭 삭제 시 이웃 탭이 보이는지, 분할 화면에서 Cmd+` 가 커서를 옮기고
    Cmd+W 가 활성 칸을 닫는지, Cmd+Shift+[ ] 가 고정·폴더 순서로 워크스페이스를 도는지, 이름 변경 입력·Cmd+T 직후의
    Cmd+W 가 `preventDefault` 되는지(안 되면 앱 메뉴 Close Window 가 받아 **메인 창이 닫힌다** — 네이티브 메뉴는 헤드리스로 못 눌러서 이 플래그로 대신 본다). 판정은 보이는 터미널
    (`visibility`)과 `.xterm.focus`. `activeWorkspace` 상태는 선택 시점 스냅샷이라 탭 순서 계산에 쓰지 않는다.
    macOS 에서 Ctrl+W/R/K/B/P/T/[/]/J 가 단축키가 아니라 PTY 로 가는지도 본다 — 셸을 `stty -icanon` + `cat -v`
    로 두고 `^W^R…` 가 찍히는지로 판정한다(예전엔 `mod` 가 Ctrl 도 받아 Ctrl+W 가 탭을 닫았다)
  - T27 git 동작 — Git 패널이 쓰는 simple-git 핸들러 전부(상태·스테이징·커밋·로그·push/pull·브랜치·머지/중단·
    리셋·워크트리 추가/동기화)를 실제 저장소 + 로컬 bare 원격으로 돌리고, 결과를 `git` 명령으로 다시 확인한다.
    simple-git 메이저 업그레이드 때 돌린다(v4 는 import·옵션 파싱·git 에 넘기는 환경변수가 바뀌었다)
  - T18 폴더 정렬 — 사이드바 폴더를 드래그 핸들로 옮기면 순서가 config.json 까지 저장되고,
    드래그가 펼침 클릭으로 오인되지 않는지
  - T28 사이드바 전체 접기·검색·복사 — 전체 접기가 폴더(config.json)와 세션 목록(DOM)을 모두 접고 세션은 죽이지
    않는지, 다음 누름이 접기 전 상태를 그대로 복원하는지(닫혀 있던 폴더는 닫힌 채), 프로젝트 검색이 이름·폴더명·경로로
    찾고 Enter 가 첫 결과의 세션을 여는지, Copy Name/Path/Session ID 가 실제 시스템 클립보드에 들어가는지(main 의
    `clipboard` 로 읽고, 테스트 전 내용을 되돌려 놓는다)
  - T29 히스토리 생존 — 렌더러 크래시(자동 새로고침)·창 재오픈·강제종료(SIGKILL 후 재실행) 각각에서 마커 300줄이 그대로인지,
    살아 있는 PTY 에 resume 명령을 다시 입력하지 않는지(`resume-count` 파일), 재시작 때 "Restored from previous session" 줄이
    복원본과 새 출력 사이에 오는지, Cmd+K 가 히스토리도 지우는지, 세션 삭제가 히스토리 파일을 지우는지. 크래시 뒤 Playwright 는
    그 페이지를 계속 죽은 것으로 취급해서 새로고침된 렌더러는 main 의 `executeJavaScript` 로 확인한다
  - T30 대화 id 동기화 — 셸의 자식 `sleep` 을 Claude 대역으로 두고 레지스트리 파일을 써서, 저장된 id 가 셸에 가장 가까운
    Claude 의 대화로 바뀌는지(한 단계 깊은 프로세스는 짐), 시작 명령(`cldy` 같은 alias)은 유지되는지, 앱 터미널 밖 프로세스는 무시하는지
  - T31 피드백 관문 — 배포와 같은 `file://` 렌더러에서 기본 잠김(버튼·위젯 청크 요청 0), 틀린 비밀번호, 기억된 해제 → 위젯 마운트 → Turn Off,
    진짜 비밀번호(`~/.config/climanager-app-feedback-password` 있을 때만), 릴레이가 수집 함수 밖 URL·메서드를 거부하는지. 청크는 Playwright
    request 이벤트로 본다 — `file://` 에선 Resource Timing 이 아무것도 기록하지 않아 「안 불렀다」가 늘 참이 된다. `FEEDBACK_LIVE=1` 이면 실제 UI 로 라쏘런에 1건 보낸다
  - T32 제보의 터미널 정보 — 실제 pty 에서 Cmd+K → `printf '\033[3J'` → 가짜 키 출력(한 벌은 `$COLUMNS-5` 칸 뒤라 줄 경계에 걸린다) 후 main IPC 답이 키 앞뒤 조각·계정 이름·홈 경로 없이 오고 사건이
    순서대로인지, `exit 3` 의 종료 코드, 보이는 세션의 창 크기 변경이 `resized <전>→<후>` 로 남는지(유닛: 같은 크기 다시 보냄은 무시 · 몰린 크기 변경은 처음→끝 한 줄), 렌더러 크래시 → `renderer-gone`·`reattached`, 그리고 실제 위젯에서 터미널을 지목해 보낸 **페이로드**(main 의 `fetch` 를 바꿔 밖으로 안 나간다)가
    `source: picked`·사건 로그를 싣는지. 지목은 `page.mouse` 로 한다 — 지목 오버레이가 덮여 locator 클릭은 거부된다. 지목 메모의 완료 표시는 「보냈습니다」가 아니라
    `status` 「주석 1: …」의 「완료」다. 가짜 키는 실행 중에 조각을 이어 만든다 — 시크릿 스캔이 테스트 파일도 본다. `FEEDBACK_LIVE=1` 이면 라쏘런에 1건 보낸다
  - T34 관련 세션 유닛 — Electron 없이. 저장(가짜 store 위 재시작 복원, fork anchor 선택 필드·옛 저장값·뺌/닫힘 제거)·첫 접촉만 기록·손으로 뺀 쌍이 API 로 되살아나지 않음·닫힘 제거·시작 정리,
    렌더러 묶음 계산·개수, 「마지막 줄」(입력 상자 위, 그림 문자만인 줄 건너뜀)
  - T35 관련 세션 — 마스터가 `X-Caller-Session` 으로 연 세션·처음 입력한 세션이 헤더 개수·모달 묶음에 오는지(헤더 없는 호출은 아님), 상태(질문 대기/작업 중)·
    마지막 줄(줄바꿈된 긴 프롬프트도 통째로)·메모·「Talk」 배지, 손으로 추가→이동→지금 세션을 첫 칸으로 셋 나란히(넷째 체크 막힘)→빼기(다음 API 호출이 되살리지 않음), API 로 닫기·재시작 뒤 복원·
    사이드바 삭제가 바로 목록과 config.json 에서 지우는지. `RELATED_SESSIONS_SHOTS=<폴더>` 면 캡처를 거기 남긴다
  - T36 밤 제보 묶음(2026-10-22) — 사이드바 헤더와 메인 헤더의 아래 경계가 같은 줄인지(박스 비교), 설정 「Show Playground」를 끄면 사이드바 Playground 구역이 사라지는지(T13 과 같은 UI 왕복),
    Cmd+Shift+L(`toggleRelated`)이 활성 탭의 Related 대화상자를 열고 닫는지. 창 끌기 영역(`app-region`)은 Playwright 가 못 봐서 CSS 만 바꿨고 테스트가 없다 — 실제 앱에서 제보 위젯으로 헤더 줄을 눌러 본다
  - T37 헤더 브레드크럼 — 경로 계산(폴더 없음·삭제된 폴더·Playground·워크트리) 단위 시험 + 실제 헤더 DOM(`data-crumb`), 긴 이름의 분할 칸에서 세션 이름이 안 잘리는지
  - T38 스트리밍 중 리사이즈 — 출력이 흐르는 동안 창 크기가 바뀌어도 멈춘 뒤 줄 수가 상자에 맞는지(1.15.0 의 하단 잘림 회귀, 옛 TerminalView 에서 43줄 ↔ 56줄로 실패)
  - T39 세션 나무 유닛 — Electron 없이. `sessionTreeFor`: 같은 부모가 연 형제가 옆에 오는지, 고리(A→B→C→A)에서 세션이 한 번씩만 나오고 끝나는지, 지운 쌍·손으로 넣은 쌍이 나무에서 빠지는지, · 손 짝 부모·부모 둘(최근 손 짝 승)·Also related·고리 판정(`wouldMakeLoop`)·되돌려 끌기(`handParentsInTheWay`)·숲 순서 고정(fb-1028) · 안내선 `treeGuidesFor`(├/└·지나가는 │·접은 가지·뿌리만)
    부모가 둘일 때 위 둘·옆 중복 없음, 중간 세션이 닫히면 그 아래가 끊기는지, 깊이 번호와 상한(`MAX_TREE_DEPTH`)
  - T40 세션 나무 화면 — 시드한 `sessionRelations`(총괄→팀장 셋→작업→보조)로 Related 창의 위·옆·아래 줄이 DOM(`data-related-tree`)에 맞게 오는지, 옆 줄을 눌러 그 세션으로 가는지, 마지막 줄(프롬프트·경로)이 길면 앞이 잘려 끝이 보이는지,
    390 폭에서 가장 깊고 이름이 긴 줄이 모달 안에 들어오는지. `RELATED_SESSIONS_SHOTS=<폴더>` 면 `tree-1280.png`·`tree-390.png` 를 남긴다. 관계는 `helpers.ts` 의 `config` 옵션으로 config.json 에 직접 심는다
  - T39 나무 순서(49825c14) — `sessionTreeFor` 의 order: Recently viewed(본 순 → 안 본 것은 최신순)·Oldest·Name 이 같은 층 순서만 바꾸고 자식은 부모 밑(깊이 2)에 남는지
  - T39 최근 본(P2) — `RecentSessions`(가짜 store): 20개 상한(`RECENT_SESSIONS_MAX`)·같은 id 는 맨 앞 하나·재시작(새 인스턴스) 뒤 순서 유지·`prune`·맨 앞 id 를 다시 넣으면 쓰지 않음·`forget`
  - T40 최근 본·관계만(c17aa9c4) — 세션 셋을 차례로 본 뒤 사이드바 All sessions 가 역순이고 config.json `recentSessions` 에 남는지, 앱 재시작 뒤 같은 순서인지, 삭제한 세션이 빠지는지. Related 창에 탭 줄·Recent·All 목록이 없고(옛 코드에서 실패) Sort 만 남는지, 관계 줄 # 가 시스템 클립보드에 세션 id 를 넣는지(시험 뒤 원래 값 복원)
  - T41 숨김 터미널 크기 — 숨긴 세션 B 의 전경 프로그램이 자기 tty 크기를 시작 때와 SIGWINCH 마다 파일에 적는다. B 의 PTY 가 보이는 터미널과 같은 크기로 시작하는지, 처음 볼 때 SIGWINCH 가 0번인지, 숨긴 동안 B 의 xterm 크기 = PTY 크기인지, 앱 시작 뒤 **첫** 창 크기 변경이 보이는 터미널에 반영되는지(ResizeObserver 의 첫 콜백이 초기화 전에 와서 버려지고 그다음 실제 변경이 「기준값」으로 삼켜졌다). 옛 TerminalView 에서 80×30 ↔ 103×43 · 80×24 ↔ 80×30 · 43줄 그대로로 3건 실패. 판정 프로그램은 `trap … WINCH` 셸 루프가 아니라 node 다 — SIGWINCH 는 전경 프로세스 그룹(`sleep`)으로 가서 셸 트랩은 resize 를 놓친다(헛통과)
  - T54 줌은 보이는 터미널만(f800638c) — Cmd+- 세 번(main 의 `before-input-event` 를 거치게 `webContents.sendInputEvent` 로 — Playwright `page.keyboard` 는 그 처리기에 안 닿는다)에 숨긴 세션 4개가 글꼴을 안 바꾸고(`__termDebug.fontSize`) SIGWINCH 0, 보일 때 새 글꼴로 PTY resize 정확히 1번인지. 옛 TerminalView 에서 「숨긴 세션 글꼴 14 → 11」로 실패한다. 글꼴을 바꾸면 xterm 이 셀을 다시 재고 모든 줄을 다시 그린다 — `visibility: hidden` 이어도 줄지 않아 세션 39개에서 한 번 누를 때 렌더러 긴 작업 1,084ms 였다
  - T42 PTY 크기 검사 유닛 — Electron 없이. `terminal-create`·`terminal-resize` 가 렌더러 값을 그대로 node-pty 에 넘기지 않게 하는 `clampPtySize`(TerminalManager.ts): 정수로 내림 · 하한 2×1 · 상한 1000×500 · 숫자가 아니면 80×30. TerminalManager 는 불러올 때 Electron ABI 의 node-pty 를 require 하므로 시험은 그 require 만 빈 객체로 바꿔 불러온다
  - T45 사이드바 All sessions — 토글이 닫힌 폴더·워크트리까지 모든 세션을 평평하게 보이는지(DOM), 줄 라벨이 작업 영역 이름인지, 클릭·우클릭이 트리와 같은지, 최근 본 순서, 재시작 뒤에도 유지되는지, 포인터가 올라간 채 검색이 목록을 대신했다 돌아오면 최신 순서로 다시 읽는지, 우클릭 「Pin to Top」이 그 세션을 맨 위에 두고 config.json 에 `isPinned` 로 남는지(Unpin 이면 빠짐), 목록에서 보던 세션을 닫으면 같은 작업 영역 이웃이 아니라 그 전에 본 세션(다른 작업 영역이어도)으로 가는지, 「…」 메뉴가 보기를 따르는지 — All 보기에서는 New Session Folder 와 Add Workspace…(누르면 main 의 폴더 선택 창까지 — `dialog.showOpenDialog` 를 바꿔 센다)만이고 머리 줄 `+` 는 없음(워크스페이스 폴더 항목·세션 폴더 없을 때의 Collapse All 없음), 폴더 보기로 돌아오면 Collapse All·New Folder(`View ▾` x 좌표가 두 보기에서 같은지). 워크트리 시드는 평범한 폴더 경로여야 한다(저장소 루트면 시작 때 워크트리 스캔이 지운다)
  - T69 All sessions 여러 개 고르기(0d1e3d34) — List: 체크 칸은 마우스를 올려야 보이고, 셋 체크 → 「3 selected」·보던 세션 그대로·모든 줄에 칸, Copy IDs → 시스템 클립보드가 고른 순서 id 셋(줄바꿈), 줄 이름을 누르면 그 세션으로 가고 선택은 남음, Side by side → 셋이 분할 화면, 다섯이면 Side by side 꺼짐·Copy IDs 는 다섯, 체크 해제·Esc 로 비움 · Tree 에서도 같은 칸·막대·복사·✕. 클립보드는 시험 뒤 되돌린다. 옛 코드엔 체크 칸이 없어 실패
  - T70 체크리스트 유닛 — Electron 없이. `checkChecklistInput`·`checkItemTexts`(한 줄 접기·200자·실제 날짜만·null 은 마감 지움)·헤더 순서(열린 것 마감 순 → 날짜 없는 것 만든 순 → 다 끝난 것 최근 순, 빈 것은 열림)·같은 열린 제목 재사용(빠진 항목만, 새 마감·프로젝트로 바꿈, 다 끝난 뒤엔 새로)·항목(끝에 추가·중복 건너뜀·체크해도 자리 그대로·첫 체크 시각 유지·이름·지우기·변화 없으면 안 씀)·id/제목 참조와 같은 제목 둘이면 ambiguous·워크스페이스 제거/시작 정리(연결만 풀림)·상한(거부, 잘라내지 않음)·마감 표시(`describeDue` — 기대값은 `toLocaleDateString` 으로 계산)
  - T71 헤더 체크리스트 — 총괄 세션이 REST 로 만들기(201 · 반복 200 · 400·404, 세션에 AI 표시 안 붙음), 헤더 칩(끝낸 수·마감 톤), MCP 로 더 급한 둘째를 만들어도 칩이 보던 것을 지키는지, ⌘⇧J → 패널(추가 칸 포커스·`2 / 2`·항목·만든 세션·프로젝트), 패널 체크(자리 그대로)·다른 세션 MCP `checklist_check`(번호)·없는 번호/제목은 isError, 항목 추가·이름·지우기, 제목 이름 바꾸기 → 칩, 마감 바꾸기/지우기(Enter 없이 저장), 프로젝트 선택, ‹ › 와 ← 넘김, Esc 가 닫고 터미널로 포커스, 「by 세션」 클릭 → 패널 닫힘·그 세션 화면, 칩 제목은 툴팁·마감은 8px 이하 점(6ab4bf73), 바깥 클릭으로 닫힘, 메모가 열려 있어도 패널이 위, 분할 보기에서도 칩, 세션을 닫아도 체크리스트 그대로(`createdByName` null), 패널에서 새로 만들기(지금 프로젝트·client app), 두 번 눌러 삭제, 390 폭(칩은 수만·패널 창 안) · API 가 등록한 워크스페이스가 지워지면 연결만 풀림, 재시작 뒤 config.json `checklists` 와 마지막에 본 체크리스트 · 프로젝트 따라가기(다른 프로젝트 세션 → 그 체크리스트, 같은 프로젝트 안에서 고른 것 유지, 체크리스트 없는 프로젝트는 그대로, 390). `CHECKLIST_SHOTS=<폴더>` 면 1280·분할·390 캡처. 옛 코드에는 `checklist-chip` 이 없어 실패
  - T72 폴더 복사·단축키 툴팁(fb-1031) — 88d69c82: All sessions 세션 폴더 우클릭 「Copy Session IDs」가 시스템 클립보드에 그 폴더 줄 순서의 id(줄바꿈)·알림 「Copied 3 session IDs」, 「Copy Name」은 폴더 이름, 빈 폴더는 꺼짐 · 386b0c76: Settings·Close Sidebar·Related·메모 토글·새 쪽·복사 버튼 title 에 단축키, Settings 에서 바꾼 새 쪽 키(⌘⇧M)가 기본 ⌘⌥N 대신 나온다. `T72_SHOTS=<dir>` 로 폴더 메뉴 캡처와 `titles.json`(검사 전에 써서 옛 코드의 before 도 같은 실행에서). 옛 코드엔 복사 항목·단축키 문구가 없어 실패
  - T46 사이드바 세션 검색 — 세션 이름으로 찾고(닫힌 폴더 안도), 「Sessions」 묶음이 프로젝트 묶음 뒤에 오고, Enter 가 프로젝트가 있으면 기존 동작·없으면 첫 세션을 여는지, 세션 id 앞 8자(fb-1128 a74575ea)로 그 세션 하나가 나오고 Enter 가 열며 붙여 넣은 세션 링크도 찾는지
  - T47 세션 순서 유닛 — Electron 없이. `sessionsInSidebarOrder`·`orderByRecent`·`orderForAllSessions`(고정 먼저 · 사이드바 순)·`mostRecentOtherSession`·`findMatchingSessions`(a74575ea: id 앞부분 4자 이상·전체 id·대문자·`climanager://session/<8자>` 붙여넣기 — 이름 일치 뒤, 3자·id 가운데·공백 든 글은 아님, hex 같은 이름은 이름으로 — `utils/sessionLink.ts` `sessionIdQuery`)
  - T50 Related 창·헤더(day-1023) — 입력 상자가 있는 「Claude」 화면(셸 스크립트가 그린 가짜)이 Related 줄에 `※ recap` 을 통째로(「(disable recaps in /config)」 없이) 보이고 recap 이 없으면 줄이 없는지, Related 창 Sort(Newest first·Oldest first·Name·Recently viewed — 화면 시험은 Newest·Name·Oldest, Recently viewed 는 T39 유닛)가 같은 층 순서만 바꾸고 다시 열어도 기억되는지,
    헤더 상위 세션 바로가기(부모가 하나일 때만)·‹ › 뒤로/앞으로(다른 길로 옮기면 앞으로가 사라짐), Related 「New session」으로 다른 프로젝트·템플릿·이름을 골라 만들면 그 세션이 보이고 「Added by hand」에 들어가는지, 390 폭에서 폼이 창 안에 드는지. `RELATED_SESSIONS_SHOTS=<폴더>` 면 캡처를 남긴다
  - T51 앱 링크 스킴 — 스킴 정규화·예약어 거부·허용 판정 유닛, 실제 WebLinksAddon 으로 일반 텍스트 감지(한글 경로·`obsidian:///절대경로`·줄바꿈·닮은꼴 무시), 그리고 실제 앱에서 Settings > Terminal 로 `obsidian` 을 넣고 빼며 일반 텍스트·OSC 8 링크가 `shell.openExternal` 에 닿는지/막히는지(main 에서 가로챔)
  - T52 인박스 — API 로 보낸 요청이 종 숫자·행 점·Dock 배지(`app.dock.getBadge()`)에 오는지, 팝오버 항목·링크를 누르거나 사이드바로 그 세션에 들어가도(창 포커스 왕복 포함) 안 읽은 채로 남고 줄의 ✓ 만 그 요청 하나를 읽는지(팝오버·보던 세션 그대로), 긴 요청이 두 줄로 잘렸다가 마우스를 올리면 전부 보이는지(`scrollHeight <= clientHeight`), 같은 요청 두 번 → 1개, `javascript:` 링크·세션 없음(400)·없는 세션(404), 링크 누르면 `shell.openExternal`(main 에서 가로챔)·허용 밖 스킴은 안 열림, Mark all read, `POST /v1/inbox/:id/read`, MCP `inbox_notify`·`inbox_list`, 사이드바를 접으면 헤더 종, 세션을 닫으면(API·사이드바) 지워짐, 재시작 뒤 안 읽은 것 남음, 기본 폭에서 머리 줄 제목(Workspaces·All sessions)이 안 잘리는지(`scrollWidth <= clientWidth`)와 「…」 메뉴의 새 폴더가 config.json 까지 가는지. `INBOX_SHOTS=<폴더>` 면 1280·390 캡처를 남긴다(첫 두 장은 인박스 호출 전이라 옛 코드에서도 찍힌다)
  - T53 인박스 저장 유닛 — Electron 없이. `checkInboxInput`(종류 기본값·한 줄 접기·200자 자르기·예약 스킴·2000자), 같은 안 읽은 요청 하나로·읽은 뒤엔 새로, 200 상한(읽은 것부터), 시작 정리(없는 세션·7일 지난 읽은 것), `forget`
  - T33 세션 링크 — Electron 없이 도는 순수 유닛. 감지는 터미널이 싣는 것과 같은 WebLinksAddon 을 headless xterm 버퍼에 붙여 본다(자동 줄바꿈은 한 링크, Claude Code 식 들여쓴 줄바꿈은 앞부분만). 해석: 짧은 id·전체 id·닫힌 세션·겹치는 짧은 id·4개 상한
  - T48 메모 링크·페이지 유닛 — Electron 없이. `splitMemoLinks`(http(s)만 링크, 문장부호·짝 없는 닫는 괄호 제외, 글자 보존)·`shortenUrl`(호스트 + …/마지막 조각, 40자) · `memoPagesOf`(1쪽 = `memo`, `-----` 은 쪼개지 않음)·`turnMemoPage`(양 끝에서 돌아 감)·`deleteMemoPage`(지운 자리의 다음 쪽, 마지막 한 쪽은 비움)
  - T56 메모 페이지(533a22ba) — 예전 한 장 메모(`--------` 줄 포함)가 1쪽 그대로 열리고 넘김 버튼이 없는지, 새 페이지 → `2 / 2`·빈 textarea·포커스, ‹ › 가 양 끝에서 돌아 가는지, 복사가 보고 있는 쪽만, 1쪽을 고치면 config.json `memo` 만 바뀌고 `memoPages` 는 그대로인지, 글 있는 쪽은 두 번 눌러야 지워지는지(빈 쪽은 한 번), 저장된 `memoPages` 가 쪽으로 열리는지, 2쪽 없이 1쪽만 보내는 저장(1.19 이전 앱)이 `memoPages` 를 지우지 않는지. 옛 코드에서는 「새 페이지」 버튼이 없어 실패한다
  - T49 메모 링크 — 포커스 밖 메모가 읽기 보기로 바뀌어 링크가 짧게(툴팁에 전체 URL) 보이고, 누르면 `shell.openExternal`(main 에서 가로챔)에 전체 URL 이 가는지, 링크 아닌 곳을 누르면 textarea 로 돌아가는지, 저장된 메모(config.json)는 입력한 글 그대로인지, 빈 메모는 textarea 그대로인지, 끌어 선택한 뒤의 클릭·링크 위 Enter 가 편집으로 바꾸지 않는지, 머리 줄 복사 버튼이 메모 전체(줄바꿈·전체 URL)를 시스템 클립보드에 넣고 편집·읽기 보기를 그대로 두는지(빈 메모는 비활성)
  - T57 세션 폴더 유닛 — Electron 없이. `SessionFolders`(가짜 store): 빈 이름 거부·앞뒤 공백 정리·펼친 채 저장·목록이 아닌 저장값은 빈 목록, 세션 하나에 폴더 하나(옮기면 바뀜 · `null` 은 뺌 · 없는 폴더/세션은 안 씀), 폴더를 지우면 그 소속만 지우고 세션·다른 폴더는 그대로, 펼침 한 번에 쓰기
  - T58 세션 폴더 화면(078ee766 · 09aa3d01) — All 보기 「…」 → New Session Folder → 폴더 줄·`(0)`·「Drag sessions here」·config.json, 세션 줄을 **실제 마우스로** 폴더 줄에 끌면 줄이 `data-drop-state=over` 로 밝아지고 놓으면 들어가는지(개수 `(1)` · `sessionFolderId` · 워크스페이스 이름표·폴더 보기의 줄은 그대로), 「No folder」에 놓으면 빠지는지, 폴더 줄 눌러 접기·머리 줄 전체 접기/펼치기 버튼(`sidebar-collapse-session-folders`, 「…」 메뉴엔 없음, 기본 폭에서 제목 안 잘림·`View ▾` x 그대로, 09aa3d01), 우클릭 이름 바꾸기·지우기(세션은 남고 소속만 지워짐), 없는 폴더를 가리키는 세션은 폴더 없음으로. 옛 코드는 All 보기에 「…」가 없어 실패
  - T59 끌어서 관계(269168e4) — **실제 마우스로** 세션 줄을 다른 줄에 끌면 「Relate」 표시 → 놓으면 사이드바 알림 「Related: B ↔ A」 · config.json `sessionRelations` 에 `manual`, 그 세션 Related 창의 「Added by hand」에 보이는지, × 로 뺀 뒤 다시 끌면 되살아나는지(`dismissed` 풀림), 한 번 더 끌면 「Already related」·기록 하나, 자기 줄 위는 표시 없음·기록 없음, 폴더 보기에서 워크스페이스를 건너 끌어도 같은지. 옛 코드는 「Relate」 표시가 없어 실패
  - T60 Control API 세션 폴더 — REST·MCP 로 목록(저장 순서·ISO 시각)·만들기(같은 이름 → `created:false`, 201/200)·이름(409 `name_taken`)·넣기·빼기(AI 표시 안 붙음)·지우기(세션 남음, `releasedSessions`)·열 때 `sessionFolder`·같은 이름 둘이면 409 `ambiguous_folder`, 세션 응답 `sessionFolder`. 사이드바 All 보기의 폴더 줄·개수가 **새로 고침 없이** 바뀌는지(DOM)와 config.json. 옛 코드에서 실패
  - T61 Control API 관계·넘기기 — `GET /v1/sessions/:id/relations` 의 kind·방향·뺀 짝 숨김, `DELETE …?handTo=`(넘긴 수, 이미 아는 짝·뺀 짝 건너뜀, 없는 세션 404·같은 세션 400 에 아무것도 안 닫힘), MCP `hand_to`·`list_session_relations`, `memoPages`(늘 1쪽 이상). 유닛은 T34 `inherit`·T57 `resolve`/`createOrGet`/`sessionIdsIn`. 옛 코드에서 실패
  - T55 경로 열기 단축키(7d7abfff) — Cmd+Shift+O(`revealInFinder`)·Cmd+Shift+E(`openInEditor`)가 터미널에서 고른 경로(우클릭 메뉴와 같은 `file:line` 처리)를, 고른 게 없으면 세션 폴더를 여는지. 판정은 끝단 — main 의 `shell.showItemInFolder` 를 바꿔 기록하고, 에디터는 `$PWD` 와 인자를 적는 스크립트. 선택은 실제 더블클릭으로 하고 `__termDebug.selection` 으로 확인한다. 단축키는 App 이 맞추고, 선택은 그 세션의 TerminalView 가 창 이벤트(`requestOpenTerminalPath`)로 받아 읽는다
  - T62 메모 쪽 단축키(day-1027) — ⌥⌘N 새 쪽(닫힌 메모를 열고)·⌥⌘←/→ 넘김(메모에 타자 중에도, 돌아 감)·⌥⌘C 이 쪽 복사(main `clipboard` 로 확인 후 되돌림)·⌥⌘⌫ 지우기(글 있으면 두 번 — 버튼과 같은 `data-state=confirm`, 한 쪽뿐이면 아무 일 없음), config.json `memo`/`memoPages` 로 판정. Settings 에 넣은 바인딩(⌘⇧M)이 기본 키를 대신하는지. 옛 코드에서는 ⌥⌘N 에 메모가 안 열려 실패
  - T63 All sessions 나무(day-1027) — 시드 관계(총괄→팀장 둘·대화, 팀장→작업→보조)로 Tree 줄 순서·깊이(`data-tree-depth`), 손으로 넣은 짝·뺀 짝은 「Not in a tree」, 긴 작업 폴더 경로가 잘리되 마지막 글자가 칸 안(Range 좌표), 줄 누르면 그 세션 터미널이 보이는지, 앞이 같은 긴 이름 셋(깊이 1~3)이 기본 폭에서 끝 글자까지 보이고 이름이 잘리면 경로는 숨는지(옛 판에서 「이름이 잘렸는데 경로가 보임」으로 실패), Settings 「Show Session Tree」 끄면 나무·전환이 사라지고 List, 다시 켜면 고른 Tree 로. 나무 계산은 T39 「session forest」 유닛 5건(뿌리 순서·고리·부모 둘·깊이 상한 뒤 새 나무·본 순서)
  - T64 경로 선택(fb-1028) — 유닛: 실제 `@xterm/headless` 버퍼에 제보 3건의 실제 Claude Code 줄(110·118칸 — 산문은 cols 에서, 도구 출력·`Bash(` 줄은 cols−5 에서 끊긴다)을 써 넣고 가운데 낱말·앞부분·여러 줄 조각 선택의 첫 후보가 이은 전체 경로인지, 불릿 5종·표·짧은 줄은 잇지 않는지. E2E: `printf` 로 같은 모양을 찍고 실제 마우스 드래그 → ⌘⇧O 가 main `shell.showItemInFolder`(바꿔 기록)에 전체 경로를, 에디터 스크립트에 전체 경로를 넘기는지, 이은 경로 ⌘C 는 한 줄·일반 여러 줄 복사는 그대로(main `clipboard`, 시험 뒤 복원)
  - T65 사이드바 트리(fb-1028) — 실제 마우스로 끌어 넣은 세션이 놓은 줄 밑 자식(`data-tree-depth`)·Related 창 Above/Below/Also related(by hand 표지)인지, 연 세션보다 손 짝이 이기는지, 자기 자식 밑으로 끌면 거절 알림·저장 없음, 연 세션 위로 되돌려 끌면 막던 손 짝만 dismissed, 줄을 눌러도 Tree 순서가 그대로인지(옛 코드: 최근 본 순으로 흔들림), ▸/▾ 접기·+N·활성 세션 조상 표시·재시작 뒤 유지(localStorage `sidebar-session-tree-collapsed`), List·세션 폴더 안 고정 구분선(`session-list-pinned-divider`, Tree 에는 없음), 사이드바 우클릭 메뉴가 바깥 누름·Esc·터미널 클릭·다른 줄 우클릭에 닫히는지(세션·세션 폴더·워크스페이스·워크스페이스 폴더 — 540ceb60), 실제 배치 이름 깊이 3에서 칸 안. 안내선(a35f1aa1) — 줄마다 ├/└·지나가는 │·아래로 내려가는 선(`data-tree-connector`·`data-tree-through`·`data-tree-opens-down`)과 세로 조각이 **같은 x 에서 위 줄 조각에 닿는지**·팔이 이름 앞에서 끝나는지(좌표, 1280·390), 접으면 선이 안 내려가는지. `T65_SHOTS=<폴더>` 면 1280·390 캡처
  - T66 상태 점 유닛 — Electron 없이. 실제 `TerminalMirror`(가짜 TerminalManager)로 권한 질문 · **실제 Claude Code 2.1.312 AskUserQuestion 화면**(질문 줄은 「Esc to cancel」 꼬리가 아니라 「어떤 색이 좋아?」) · 실제 권한 질문 화면 · 보기 설명이 「?」로 끝나도 질문 줄 · 「?」로 안 끝나는 질문 · 작업 중/쉼 · **에이전트 출력에 대화상자 문구가 있어도(시험 픽스처) 작업 중이면 working, 입력 상자 위면 질문 아님**(총괄 10-29 관찰 — API 의 `showsAwaitingInput` 은 일부러 그대로 true), 그리고 폴러: 바뀐 것만 보냄 · 출력이 없으면 다시 안 읽음(읽기 횟수) · hook running/awaitingInput · 끝난·닫힌 세션 · start/stop 메시지
  - T67 상태 점 화면(d499aed0 · 1dbd271b) — 사람 설정(Settings › Agents › Session Monitoring 끔)으로 모의 에이전트 넷: 작업 중 = 파란 점 · 질문 = 노란 점 + 툴팁 「Waiting for you — Do you want to proceed?」 · 쉬는 에이전트·로그 찍는 셸·보고 있는 세션 = 점 없음, 자기 프롬프트에 「Esc to cancel」을 찍은 에이전트 = 일하는 동안 파랑·끝나면 점 없음, 답하면 점이 사라지고, Settings 에서 끄면 점이 없어지고 main 판정 횟수(`__sessionScreenStatusTicks`)가 멈추는지, 처음부터 끔(기본)이면 판정 0. 옛 코드에는 `data-session-status` 가 없어 실패
  - T68 상태 점 비용(opt-in `STATUS_PERF=1`, 약 9분) — 세션 41개(작업 4 · 질문 2 · 쉬는 Claude 30 · 셸 로그 4)에서 끔 / Settings › Agents › Session Monitoring 화면 추측 / 새 점 을 같은 부하로: main·렌더러 CPU(`app.getAppMetrics`), 상태 IPC/분(양방향), main 판정 ms, React commit·App·사이드바 줄 렌더/분(DevTools 훅 — 줄은 props 로 찾는다, 빌드가 이름을 줄인다). 부하 둘: steady(상태가 안 바뀜) · churn(5초마다 2.5초 턴 — 바뀔 때의 비용). 결과 `tests/terminal/results/<label>/t68-*.json`. `STATUS_PERF_ONLY=heuristic-churn,screen-churn` 로 골라 돌린다
  - T73 Chat view 유닛 — Electron 없이. 2회차: 모델·추론·문맥 읽기(Claude·Codex), 그림·잘린 출력 다시 읽기(조각 경계를 넘게 `findChunkBytes` 를 줄여), Stop·대기열 하나씩(가짜 미러), `/` 명령 목록(스킬·명령 파일·`user-invocable: false` 제외·터미널 전용·Codex `$`), 붙여넣은 그림 저장(NFD 한글 이름 → ASCII), 입력칸 순수 함수, `effectiveShortcuts`. 합성 대화 기록(`fixtures/transcripts`, `make-fixtures.py` — 실제 기록은 커밋 금지) 10종 + Codex 1종을 ovis 에서 옮긴 파서로: 입력한 프롬프트·마지막 답이 파일에서 코드로 뽑은 값과 같은지, 다시 보낸 글·압축·/clear·하위 에이전트·그림·거절·대기 입력·진행 중. `TranscriptReader`(슬러그·찾기·이어 읽기·찢어진 줄·줄어든 파일·첫 읽기 한도·Codex 조각). `promptScreen` 은 실제 Claude Code 2.1.312 화면 사본(`fixtures/prompts`)으로 보기·강조·맥락·키 순서·서명, 일하는 중/입력 상자 위 문구는 메뉴 아님, Codex·다중 선택은 터미널 전용
  - T74 Chat view — `chat-mock.cjs`(Claude/Codex 모양 화면 + 기록 파일 쓰기, 질문 화면은 2.1.312 배치)를 세션의 `cliCommand` 로 심어 앱 시작 resume 이 모의 에이전트를 띄운다. 전환(에이전트 세션만·세션마다 기억)·읽기(표·코드 색칠·접힌 작업)·보내기(터미널 `ANSWER[n]`·기록·Chat)·일하는 중 대기열·터미널 입력줄 글 있으면 거부·질문 카드(옛 서명은 `prompt_changed` 로 거부·보기·직접 입력)·Codex(읽기·보내기·카드는 「Answer in Terminal」)·390 폭. `CHAT_VIEW_SHOTS=<폴더>` 면 1280·390 캡처. 옛 코드에서는 `view-toggle` 이 없어 실패. **T74 r2**(2회차): 단축키(⌘⇧M·⌘⇧I·PgUp·⌘⇧PgUp)·툴팁, 앞 턴 더 보기·레일·접기·스크롤 자리 기억·그림(기록에서 다시 읽어 data: 비교)·라이트박스·전체 출력·diff·파일 미리보기(답 속·도구 줄 ↗)·답 복사, 빠른 답, Stop·Esc·경과 시간, Send now(모의가 `HELD:`)·버리기·고치기, 계획 칩, 모델 칩·바꾸기 확인(취소면 아무것도 안 침)·`/model sonnet` 뒤 칩·문맥 Compact·피커는 터미널 + Back to Chat, `/`·`@` 완성·`/config`·Keep Terminal, 첨부 3길(기록의 프롬프트로 확인 — 터미널은 긴 줄을 접는다)·미리보기 그려짐, 카드 번호 → 답 뒤 카드 사라짐, Enter 설정, 흐린 말풍선·5초 시계(`--user-delay-ms`), Codex 모델·문맥 %·피커, 390. `CHAT_VIEW_SHOTS` 면 기능마다 1280·390(`shotBoth` — 사이드바는 JS 클릭, 팝오버가 안 닫히게). 옛 코드(fcd61ad)에선 툴팁에 단축키가 없고 ⌘⇧M 이 아무 일도 안 해 실패
  - T75 폰 유닛 — Electron 없이. 접근 판정 표(주인·남·머리말 없음·XFF 없음/LAN/목록·Mac 주인 모름·짝지은 기기 치기/보기·꺼짐·Funnel·loopback 아님)·Host/Origin·`tailscale status` 주인(태그 노드는 없음)·짝짓기(6자리·해시만 0600·재시작·5회·10분·끊기)·알림(질문·끝난 턴·1분·Mac 사용 중·셸 없음·시험·기기 끊기)·키 바 순서/시퀀스/Ctrl+글자·카드 글 가리기(서명 유지)
  - T76 폰 — 앱 + 폰(앱 안 390×844 창, 따로 쿠키 — Playwright 브라우저는 CI 에 없다). 기본 꺼짐 → 설정 스위치(serve 명령·QR·배지) · HTTP 접근(머리말 없음/남 401 · Funnel 403 · Host 421 · 남의 Origin POST 403 · `/v1`·`/mcp` 없음 · 데스크톱 청크 404) · 폰에서 짝짓기(틀린 코드) · 목록 = Mac 사이드바 All sessions 순서(데스크톱 DOM 과 줄마다 비교 · 최근 본 세션이 올라가면 폰도 · 폴더 머리글 · 고정 아래 줄) · Chat 보내기(Mac 터미널 `ANSWER`·`phone-input`) · 카드 답 · Terminal(Mac 크기·축소·키 바·입력줄·^C) · 크기 메시지 2건 거절 · **폰이 붙었다 떠나도 Mac PTY 크기 같고 `resized` 0건** · 보기 전용 기기 403 · 알림(질문 1건 · 1분 안 두 번째 없음 · Mac 사용 중 없음 · 시험) · 알림 주소 → 그 세션 Chat · 기기 끊기 → 짝짓기 화면 · 배지 ✕ → 확인 모달(취소·Esc·바깥은 그대로, 3회차 A) → 끄기 → 소켓 끊김·접속 거부 · 비밀 파일 0600. `PHONE_SHOTS=<폴더>` 면 리뷰 캡처
  - T77 폰 글씨 크기 — 103칸을 채우는 Claude 모양 화면(`fixtures/phone-screen/claude-screen.cjs`, 한글 포함·크기 바뀌면 다시 그림)을 Mac 103×43 으로, 폰은 기기 배율 3(CDP 기기 지표)·주인 머리말(창의 모든 요청에 serve 머리말). 세 모드 (a) 세로 폭 맞춤 (b) 세로 100% + 가로 밀기 (c) 가로 폭 맞춤의 글자 px·칸 px·보이는 칸/줄 수를 재고, 확대 기억(다시 열어도 · 다른 기기는 기본) · 그동안 Mac PTY 크기 그대로(`resized` 0). `PHONE_SHOTS` 면 1170×2532 캡처·글자 조각·`t77-measure.json`(+ 가로에서 목록을 서랍에 넣은 목업 1장)
  - T78 폰 품질(3회차) — 터치 폰(CDP 터치·`pointer: coarse`): Chat 이 열려도 키보드 안 띄움 · Return 은 줄바꿈 · 보내기 버튼 · `/` 를 치면 내 스킬 목록(`chat-complete`) · 다른 세션 질문 → 앱 안 알약(droplet)·☰ 배지 · 키 바 길게 누르면 반복 · 「화면 폭으로 감싸기」 · 서버 껐다 켜기 → 「Reconnecting…」·입력칸 유지 · 그동안 Mac PTY 크기 그대로. `PHONE_SHOTS` 면 캡처
  - T79 폰 보안 유닛(11-05 교차 검수 F01·F02·F05–F08·F21–F23) — Electron 없이 실제 PhoneServer+ws: 철회한 기기의 열린 소켓 입력·본문을 다 받은 뒤 권한 재확인(401 revoked)·철회 저장 실패는 숨기지 않음·51번째 기기 퇴출도 철회 통지·SKILL.md 는 일반 파일만 앞 16KB(FIFO·/dev/zero)·push 10초 시간 제한·카드 서명은 SHA-256·Codex `$` 경로 5곳·`sw.js` 가 Git 에 있음(`.gitignore` `*.js` 예외)
  - T80 ovis 원본 시험 이식 — ovis(3e51902) 시험 38파일에서 우리가 옮긴 모듈 몫 383건 + agy 20건(`ovis-port/agy.ts` — agy.test·conversation.test agy 묶음·agy-store.test, 9 통과 · 11 fixme: SQLite 되감기 색인 없음·작업 상태는 화면에서·결과-호출 짝짓기(이 Mac 944 중 934 일대일)·ps 전체 경로·재시작용 마지막 id 유지)(`tests/terminal/ovis-port/*.ts`, fixture `tests/fixtures/ovis/` + `SOURCE.md`). 우리가 일부러 바꾼 동작은 `test.fixme`+근거, 아직 안 고친 차이는 `test.fail(true, 'ovis-port bug: …')`(고치면 「통과해서 실패」로 알려 준다). 성능 8건은 `OVIS_PERF=1` 일 때만
  - T81 폰·Chat 화면 고침(11-05 F13–F20·실기기 G1–G4·G7–G9) — 터치 폰 CDP 390×844·배율 3, 실제 앱+폰 서버 E2E 13건: 끊긴 동안 Send 막고 초안 유지 · 세션을 옮기면 Type·Ctrl·초안 안 따라감 · 암호 프롬프트는 password 칸 · 첫 /me 실패 뒤 재시도 · drop 한 번 · 대기열 Edit 는 철회 확인 뒤 · 카드 번호+보내기 = 보기 고름 · 새 세션 빈 상태 문구 · 한글 고정폭 글꼴(`CLIM Phone Mono`, 나눔고딕코딩 OFL 부분 글꼴 — 한글/라틴 2:1) · 첨부 말풍선은 칩 · 보기 전용 안내 · 2차 검수 N01(Edit 응답 전 세션 이동 → 그 세션 초안으로, 철회 응답을 붙잡는 `hold`)·N02(암호 프롬프트가 바뀌면 지움)
  - T82 Chat 기록·대기열 고침 유닛(11-05 F03·F04·F09–F12·F18 · ovis 대조 가1·다1) — 대기열을 에이전트·보낸 기기에 묶음(철회·폰 끔이면 그 기기 것 지움)·질문 카드 키를 세션마다 한 줄로·미제출을 sent 로 안 봄·Claude 되감기 가지·Codex history_base·파일 교체(inode)·하위 에이전트 XML 엔티티
  - T84 폰 피드백 유닛 — Electron 없이 실제 PhoneServer: `/me` 의 `feedback` 플래그(drive·켜짐일 때만, watch·꺼짐·배선 없음엔 없음)·폰 판정은 `/me` 로만(localhost 여도 꺼짐)·릴레이 인증 없음 401·watch 403·꺼짐 403 `feedback_off`·수집 함수 밖 URL/메서드 400·15MB 초과 413·남의 Origin 403·본문 받는 중 철회 401·정상은 그대로 릴레이(폰 쿠키는 안 넘어감)·터미널 맥락 경로(401·403·세션 없음은 null)·제보 url `…/phone?screen=`·extra(Tailscale 로그인 없음)·`FeedbackModeState`
  - T85 폰 피드백 — 앱 + 터치 폰(CDP 390×844·배율 3, 주인 머리말): 꺼진 Mac 이면 버튼·위젯 청크 없음, Mac 에서 켜면 ☰ → Feedback 이 서랍을 닫고 지목 독 → 터미널을 CDP 터치로 탭 → 주석 시트 → Enter 가 요소(`element`) 실린 제보, 독 메뉴 「화면 전체」 → 모달(캡처) → 높이 416(키보드)에서 보내기가 화면 안·눌림 → 보내기가 main 릴레이까지(main `fetch` 를 바꿔 밖으로 안 나감): url·extra·보던 세션 줄·스크린샷·로그인/쿠키/키 없음, Mac 에서 끄면 `/me`·릴레이 403·버튼 사라짐, 키트 떠 있는 버튼이 키 바·Send 를 안 가림. `PHONE_SHOTS` 면 제보 스크린샷 저장
  - T83 2차 교차 검수 남은 것 유닛(11-05 round2) — F02 철회가 서비스의 await(전경 읽기·lane·대기열·카드 키 사이) 중에 와도 안 침(`ChatSender.allowed` 를 키 직전에) · F03 대기 글은 쓴 대화(cliSessionId)에 묶임(/resume 이면 버림 · Send now 는 `conversation_changed`) · F04 카드 Enter 는 의도한 보기가 강조돼 있을 때만(raw ↓ 끼어들면 prompt_changed) · F21 푸시는 요청 전체 마감(fetch + AbortSignal.timeout — 헤더·본문을 조금씩 보내는 자체 서명 TLS 서버로)
  - T86 높이 resize 유닛(11-05 resize-anchor) — Electron 없이. 실제 `claude` 2.1.309 녹화(`fixtures/resize-recordings/`, 홈 이름을 같은 길이로 가림 — `make-fixtures.cjs`)를 headless xterm 에 재생: 대조군(plain `term.resize`)은 e6 36행 답 첫 줄 0·50행 배너/프롬프트 2·e4 표 끊김을 그대로 보이고, `resizeKeepingBottom` 은 높이마다 답·배너·프롬프트 1·표 이상 0, 폭만 바뀌는 e1 은 옛 동작과 같은 버퍼. 합성: 짧은 프로그램 위 복원 구분선이 늘린 뒤에도 남음, 마지막 줄을 비우는 Claude 식 화면(스트리밍 뒤 빈 줄 둘 포함)에서 줄이 안 빠지고 안 겹침, 커서가 제 줄에, 셸 프롬프트·대체 화면·스크롤 영역은 plain 과 같음, `TerminalMirror` 로 재생해도 같은 버퍼
  - T87 높이 resize 앱(11-05) — `fixtures/inline-tui.cjs`(Claude 처럼 SIGWINCH 에 화면 맨 위부터 `rows-1` 줄을 다시 쓰는 모의 TUI)를 띄우고 창 높이를 줄였다 늘림: 렌더러 버퍼와 미러(`feedbackTerminalContext` 의 줄) 모두 `tui line N` 이 한 번씩, 창 한 번에 rows·cols 가 같이 바뀌어도 PTY resize 1번(rows 만이면 즉시 1번). 옛 빌드(617467c)에서 줄 3개 사라짐·PTY resize 2번으로 실패
  - T88 입력 상자 읽기(11-05 phone-fixes A · edge-audit 1·2·3·14 · C-1) — Electron 없이. ovis `server/claude-input.ts`(MIT) 기준: `/rename` 한 세션의 이름 붙은 윗선(`──── 이름 ─`, `BOX_LABELED_RULE_RE` — 박스 읽기에만, 대화상자 윗경계는 실선 그대로) · 아래 선만 보이면 `clipped` → Claude 만 `input_busy` · IDE 알약 `[⧉ …]` 은 빈 상자 · 추천 첫 글자 반전 커서(뒤에 회색이면 추천, 아니면 친 글) · ━ 선과 8칸 이상 · NO_COLOR 팁 `Try "…"`(색 없는 화면에서 상자 한 줄 전체일 때만). 「지우고 보내기」: `input_busy` 거절에 한 줄 초안(`draft`, 배시 `!`·붙여넣기 자리표시·두 줄·clipped 는 없음), `clearDraft` 가 지금 상자 글과 같을 때만 Ctrl+K·Ctrl+U 후 전송, 다르면 아무것도 안 지움, 안 비면 거절. 옛 코드에서 실패 먼저 확인(각 묶음)
  - T89 연결된 폰 유닛(11-05 C-2) — Electron 없이. `PhoneConnections`: 요청 → 이름·경로·브라우저·연결 시각, 창 안 재요청은 처음 시각 유지, 1분 지나면 빠지고 다시 오면 새로, 열린 소켓은 창을 넘어 유지(`live`)·닫히면 창 다시, 오래된 순, `forget`(끊은 기기 즉시). `describeBrowser` UA 표(Chrome·Samsung Internet·Safari·CriOS·Firefox·Edge·Electron · Android/iPhone/iPad/Mac)
  - T90 폰 C-1·C-2(11-05) — 앱 + 폰. C-2: 설정 › Phone 이 열린 채 주인 폰(serve 머리말·Android Chrome UA)과 USB 폰(127.0.0.1, 코드로 짝지음)을 열면 «Connected now (2)» 줄 둘(`data-kind`·`data-route` tailscale/local·브라우저), 배지 2, 짝 끊으면 바로 1. C-1: chat-mock `--name`(이름 붙은 윗선) Claude 의 Mac 입력창에 글을 남기고 폰 Chat 보내기 → 「Text left…」에 그 글 → Clear and send… → 확인(이때까지 Mac 글 그대로) → 모의가 `ANSWER[1]: <폰 글>` 만 받음. `T90_SHOTS`·`T90_LABEL` 이면 검사 전에 캡처(옛 빌드: 폰 글이 Mac 초안 뒤에 붙어 「left at the machello…」로 나감)
  - T91 폰 2회차 유닛(11-05) — Electron 없이. `claudeSkillUsage`(chatCommands.ts): `~/.claude.json`(CLAUDE_CONFIG_DIR 면 그 안)의 `skillUsage.usageCount` 만, 0·문자·배열·깨진 JSON 은 빈 값, 목록이 Claude 명령에 `uses` 를 붙임 · `rankCommands`(chatLib.ts): 일치 먼저 → Claude 사용 수 + 이 Chat 에서 고른 수 → 내 것 먼저 → 이름. 옛 코드에서 6건 실패 · 0aab59f7: 인자 없이 보낸 스킬 메아리(Claude 2.1.318 은 `<command-args>` 를 아예 안 적는다)·빈 인자·인자 있음이 모두 사람 줄 「/이름 [인자]」(`claudeCommandEcho` 인자 선택) — 옛 정규식에서 실패
  - T92 폰 2회차(11-05 제보 9건) — 앱 + 터치 폰(CDP 390). 서랍 배경 불투명(rgb(15,15,20))·스크림 오른쪽 끝을 눌러 닫았다 열어도 목록 scrollTop 유지(스크림 가운데는 서랍 밑이라 세션이 열린다) · chat-mock `TABLE` 5칸 표가 넘쳐 가로 스크롤·칸 6.5em 이상·「lightsoft」 한 줄 · `/` 메뉴 첫 줄이 Claude skillUsage 41 의 스킬 · 입력칸 `/스킬` 이면 `data-command`·연파랑 · 폰 ⚙(Return 으로 보내기·빠른 답 = Mac 설정 목록, 새로 고침 뒤에도) · 5초 넘게 숨었다 보이면 「Refreshing…」·Chat 소켓 새로(짧게는 없음) · 폰에서 `/progress-report`(인자 없음·있음)를 보내면 폰·Mac Chat 둘 다 그 줄이 남음(chat-mock `/이름` = 2.1.318 스킬 메아리). `T92_SHOTS`·`T92_LABEL` 이면 검사 전에 캡처. 옛 코드에서 4건 실패
  - T93 Terminal ↔ Chat 이 쓰던 글을 옮김(11-05 4b9cb0c2) — 앱 + 터치 폰. chat-mock Claude 세션에서 Chat 칸의 글 → 헤더 Terminal 버튼 → 입력창에 그 글(Enter 없음, ANSWER 없음)·Chat 칸 비움, ⌘⇧M 로 돌아오면 한 줄 초안이 Chat 칸으로·입력창 비움(왕복 두 번) · 입력창에 다른 글이 있으면 덮지 않고 토스트(`draft-handoff-notice`) · 여러 줄 초안은 터미널에 남고 토스트 · Codex 는 아무것도 안 옮기고 토스트 · 폰 Chat | Terminal 탭으로 같은 왕복. 유닛은 T88 「the draft follows the view」 8건(붙여넣기 한 덩어리·질문 화면 거절·Codex unsupported). 옛 코드에서 3건 실패
  - T94 3회차 유닛(11-05 phone-fixes r3) — Electron 없이. 4359b4ee·cb052f3b: Claude Code 2.1.318 은 일하는 동안 「esc to interrupt」를 안 찍는다(실제 녹화 41.8초에 0회) — 스피너 줄 `✳ Galloping… (8s · ↓ 527 tokens)`·`✻ Deciphering… (running … hooks…)` 도 일하는 중(`screenLines.isBusyRow`), 끝난 줄 `✻ Cogitated for 11s` 는 아님 · 미러 `showsBusy`·`screenStatus`·Chat `working`·Stop(Esc)·질문 카드 판정 · c21d4b5a·574c78e4: 공백 뒤 `/` 도 스킬 메뉴(`inline` — 내장 명령 빼고, Codex 는 `$` 만), 경로(`src/a`·`~/x`)는 아님 · b2020233: `splitSessionLinks`·`codeIsSessionLink` · 1b92a570: 폰 `searchLines`(이름·워크스페이스·폴더, 낱말 모두, 대소문자 무시 · fb-1128 a74575ea: 세션 id 앞부분·세션 링크도 — 사이드바와 같은 `sessionIdQuery`). 옛 코드에서 5건 실패
  - T95 3회차 앱(11-05) — A: 사이드바 「Phone on」 ✕ → 확인 모달(취소에 포커스, Enter·Esc·바깥 = 취소, 「Turn off」 만 끔, 0대/1대 문구) · chat-mock `--spinner 318` 세션에서 Chat 「Claude is working…」·Stop · 「1번 /cl」 → 스킬 메뉴(`/clear` 없음)·고르면 `1번 /climanager-session ` · chat-mock `LINK <id>` 답의 세션 링크 둘(코드·글) → 누르면 그 세션 터미널 · 폰 목록 🔍 검색(한 건·없음·닫으면 전체·Return = 첫 결과) · 폰 Chat 의 세션 링크 탭 → 그 세션 화면. `T95_SHOTS`·`T95_LABEL` 이면 검사 전에 캡처. 옛 코드에서 5건 모두 실패
  - T96 fb-1106 작은 설정·제보 — 유닛: `commandPieces`(스킬만 파랗게, `/` 메뉴와 같은 규칙: 메시지 맨 앞만 내장 명령·중간은 스킬·모르는 이름은 글)·`foldUserMessage`·`screenAgentMode`(입력 상자 아래 줄만)·기록의 모드(`foldMetadata`)·`checklistForAgent`. 앱: 입력칸 파란 글씨(맨 앞·가운데·둘째 줄, 글자 뒤 그림 칸과 높이·스크롤 일치) · 긴 말풍선 「… +N lines」 · 모드 칩 · 내 마지막 말 위 고정 · Chat 설정 스위치 · 파일 경로를 끄면 `shell.openPath`(main 에서 가로챔) · Related Below 먼저 · 체크리스트 Copy for agent(시스템 클립보드, 시험 뒤 복원) · 터치 폰(CDP 390): Terminal 아래 붙음(확대하면 위 잘림 없음) · 다른 세션 알림 끄기(점은 남음)·빠른 답 기본 켬·작업 중에도·내 마지막 말·새로 고침 뒤 유지 · Tailscale 꺼짐(BackendState≠Running)이 사이드바 배지 「Phone on · Tailscale off」·Settings › Phone 경고로, 다시 켜면 둘 다 사라짐(켜져 있는 동안 1분마다 다시 읽음, Settings 열 때 바로) · `.html` 은 기본 브라우저로·`:줄` 이면 미리보기 + Browser 버튼(90043d9d — main `shell.openPath` 가로챔)·느린 Mac 안내(연결·첫 읽기 4초, Electron `webRequest.onBeforeRequest` 콜백을 6초 늦춰 재현) · 빠른 답은 한 번에 하나(b17fa869 — 보내기 응답을 4초 늦춰 칩을 연달아 누름: 옛 코드 5번 전송 → 1번, 누른 칩에 `data-sending`)·Chat | Terminal 같은 폭(21f4d88a, 옛 코드 21px 차이) · 세션 메모(84188aa0 — 메모 있는 세션만 📝, 3쪽 넘김·돌아 감·빈 쪽 문구·링크 짧게/전체 href·키 가림·채팅 위에 그려짐(`elementFromPoint` — 채팅 z-45 아래 깔려도 toBeVisible 은 통과했다)·없는 세션 404) · 이름 바꾸기(0a4bdfff — 취소는 그대로, 저장 → 폰 헤더·Mac 사이드바(새로 고침 없이)·저장소·목록, 바가 채팅 위, 빈 이름 400·없는 세션 404·서버 유닛: 보기 전용 기기 메모 200·이름 403, 깨진 `%` 404). `T96_SHOTS`·`T96_LABEL` 이면 검사 전에 캡처, `T96_BEFORE=1` 이면 캡처만(옛 코드의 before)
  - T103 대화 연결 유닛 — 합성 Claude/Codex 파일, source·sidecar 제외·첫 말 가림·30개/90일/2,000 머리 상한·실경로·오류 코드·명령 우선순위·위험한 argv 거절. T25는 공유 타이머·16분 지연·늦게 뜨는 프로세스 재확인·소유 파일 우선·모호함·시작 기록 정리·npm/네이티브 이름·OSC/DCS 분할 응답·명시적 resume 회귀
  - T104 대화 연결 앱 — 메뉴 → 저장 cliSessionId/cliToolName/cliCommand → Enter 없는 명령·터미널 포커스/안내 → 사람 Enter → Chat → 실제 앱 재시작 resume 1회(렌더러 reload는 0회). Claude·파일 보유 Codex·미보유 Codex·다른 프로그램, REST/MCP 오류. D104_SHOTS=1·D104_SHOTS_DIR이면 상태별 캡처
  - T97 폰 파일 유닛(0010) — Electron 없이 실제 fs·PhoneServer·짝지은 기기·가짜 HOME: 금지·허용 표 · 모든 거절 코드 · 링크(`report.png → ~/.ssh/id_rsa`·폴더 링크·밖으로)·`..`·`~/.SSH`·NFD 한글·FIFO·`/dev/zero`·권한 없음 · 경계값 500,000/10,000,000/500MiB(희소 파일) · NUL·종류 · 마스킹 뒤 줄 수 같음·개인 키 블록 · raw 머리말·HTML·SVG·한글 파일명 · `Sec-Fetch-Site`·쿠키 없음·Funnel·보기 전용 · 철회가 받기를 끊음 · 로그에 경로 없음 · `mentionedPaths`(모든 블록·도구·알림·요약·칩·한도·합성 Claude·Codex 기록)·전체 출력의 경로 · `openGrantedFile` 을 다른 경로가 쓰는 계약. 옛 코드에는 모듈이 없어 실패
  - T98 폰 파일 패널 앱(0010) — 앱 + 터치 폰(CDP 390×844·배율 3, 주인 머리말), 대화 기록을 심는다: 화면의 `chat-file-link`·`chat-tool-open`·`chat-attachment-chip` 전부 서버가 허락(**동등성**)·안 나온 경로·다른 세션은 `not_mentioned` · 사진 `naturalWidth` · `:42` 줄 표시·화면 안 · ← 와 뒤로 가기 · 닫으면 같은 DOM 노드·`scrollTop`·입력 글 · 주소에 경로 없음 · `.md` Rendered/Source · HTML 은 코드 · 받기 머리말 · 없는 파일·금지 화면 · 왼쪽 끝 스와이프가 서랍을 안 엶 · 세션 이동이 닫음 · Mac 꺼짐 → Retry · 보기 전용은 링크 없음·403 · Mac `resized` 그대로·기록에 경로 없음. `T98_SHOTS`·`T98_LABEL` 이면 검사 전에 캡처. 옛 코드에서 5건 모두 실패
  - T99 폰 Dock 유닛 — Electron 없이 실제 유닉스 소켓: 시간순이 아닌 응답도 받은 순서 그대로 · 절대 경로가 응답에 없음(키는 해시, 옛 설계대로면 `file:/Users/…` 가 나가 실패) · 보낸 바이트가 고정 요청뿐 · 네 상태(`chrome_off` 는 파일 없음·남은 소켓 파일, `outdated` 는 2.5초에 끊고 30초 재접속 0회, `error` 는 깨진 JSON·2MB 초과) · 마지막 목록과 시각 유지 · 동시 5요청 = 접속 1회 · 제목 300자·묶음 500행·이상한 행만 버림 · 링크는 https claude.ai/claude.site 만 · `docFor` 거절(지워짐·`.env`·`%2F..` 오르기·목록에 없는 키) · 실제 소켓 차단 · 관문(401·Funnel 403·421·보기 전용 200·POST 404)
  - T100 폰 Dock — 앱 + 터치 폰(CDP 390) + 가짜 `dock.sock`: ☰ → 패널 · 시간순 아닌 응답이 그 순서 그대로 · 묶음·고정·Deleted·세션 이름·닫힌 세션·링크 · 조작 버튼 없음 · ✕/뒤로 닫으면 같은 DOM 노드·`scrollTop`·입력 글 · 세션 이름 → 그 세션, 뒤로 → 패널 안 다시 열림 · 왼쪽 스와이프 꺼짐 · 폴링 중 스크롤 유지 · 상태 띠 · 닫으면 소켓 접속 멈춤 · Dock 없으면 줄 없음 · 넓은 화면(목록 옆·Dock 두 번 눌러도 ✕ 한 번) · 읽는 중 끊긴 기기의 401 에 페이지가 안 죽음 · Mac `resized` 0. `T100_SHOTS`·`T100_LABEL` 이면 검사 전에 캡처. 옛 코드는 `phone-dock-entry` 가 없어 실패. 확장 쪽 순서·읽기 전용은 artifact-dock `tests/dock-list.e2e.mjs`(실제 Chromium)
  - T101 폰 문서 유닛(결정 0011) — Electron 없이 실제 PhoneServer·fs: 토큰 주소·제목·`~` 폴더·대상 세션, 파일 경로와 같은 거절(`not_mentioned`·`protected`·`not_html`·`view_only`·Origin `null`), 64MiB 경계, GET 은 토큰을 안 냄, 정확한 CSP(`sandbox`·토큰 폴더·`connect-src 'none'`), `.env`·`.json`·숨김·`..`·링크 탈출·큰 파일 404, 공용 폴더 문서는 옆 파일 없음, Funnel·Host, 철회가 토큰과 흐르던 바이트를 끊음, 끄면 토큰 사라짐, 토큰 수명·개수, 브리지 위치(BOM·주석 속 `<head>`·head 없음)·문자셋·ASCII, 칸 메시지 표, 보낼 글(토큰 제거·50,000자), 보내기 응답 표, 폰 저장 상한·50문서
  - T105 Dock 행 → 문서(합침) — 유닛(실제 PhoneServer): 키만으로 열림·응답에 Mac 경로 없음·`rawUrl` 도 키·키 옆 `path` 무시·받는 세션·없는 키/링크 행 404·보기 전용은 행을 찾기 전에 403·금지/밖/심볼릭 링크/비HTML/다른 사이트는 그대로 거절·받기·세션 없는 행은 로그 없음. 앱: ☰ → Dock → 문서 → 코멘트 → Send 가 행의 세션 기록에 도착(요청 본문에 경로 없음) · ← 와 뒤로 가 Dock·대화로 · 세션 없는 행은 시트에서 고름·세션 안 연 목록에서도 · 지워진 행·링크 행 · 보기 전용 기기는 목록만. `T105_SHOTS`·`T105_LABEL` 이면 캡처
  - T102 폰 문서(결정 0011) — 앱 + 터치 폰. 칸 속성·origin `null`·옆 사진·← 한 번·뒤로·대화 그대로·`:줄` 은 코드 보기·`resized` 0 · 탐침 페이지: 칸의 fetch·no-cors POST·beacon·XHR·소켓·폼·이미지 핑·팝업이 **main `webRequest` 에 하나도 안 잡힘**(대조군은 잡힘)·`phone-input` 0·토큰 주소를 맨 위에 열어도 origin `null` · 실제 키트 4종(`tests/fixtures/phone-doc`, 각 스크립트 산출물): 코멘트 → 시트 → Send 전 무변화 → Send → 대화 기록, 글 바꿔치기 무시·600ms·`inert`·저장·재오픈 값·`confirm`·토큰이 글에 안 섞임·`<dialog>` 닫기 · 거절: `input_busy` 두 번 눌러 지우기·질문 → Open chat·대기열·에이전트 종료 → 세션 고르기 · 키보드(실기기에서 찾음 — 폰 페이지는 키보드만큼 줄어 칸이 `resize` 를 받는다): before-after 입력칸이 그대로·포커스 유지·막대에 안 가림·내려가면 막대 복귀, 폭이 바뀌는 `resize` 는 페이지에 감 · 링크 시트·옆 문서·못 불러온 수·글꼴·`<html lang>`. `T102_SHOTS`·`T102_LABEL` 이면 검사 전에 캡처. `T102_WEBKIT_CORE=<playwright-core>` 면 WebKit 도(자식 프로세스 `fixtures/t102-webkit.cjs`). 칸 안 탭은 `Input.synthesizeTapGesture` — 칸은 자기 프로세스라 `dispatchTouchEvent` 로는 click 이 안 생긴다(실측)
  - T106 받아쓰기 유닛 — 말이 멈춘 뒤에도 앞 글이 남는지(`fixtures/dictation-transcript-cases.json` 13건을 main 함수와 빌드된 헬퍼 `accumulate` 둘 다로, 가짜 헬퍼 `pause` 모드로 서비스까지 — 옛 코드에서 8건 실패) · 글자 놓는 자리(커서·선택·띄어쓰기, partial 은 앞 partial 을 바꿈)·헬퍼 줄/상태 읽기·`DictationService` + 가짜 헬퍼(`fixtures/fake-dictation.cjs`): 순서·stop → final·cancel 뒤 무음·하나만·다른 창은 못 멈춤·SIGABRT → `permission_setup`·맥 아님/헬퍼 없음 · 빌드된 진짜 헬퍼의 `status`(묻지 않음)·universal
  - T107 받아쓰기 앱 — 가짜 헬퍼(`CLIMANAGER_DICTATION_HELPER`, 패키지 앱에선 무시): 마이크 → 읽기 전용·커서 뒤에 글자 · Enter 가 멈추고 보내지 않음(`ANSWER` 없음) · 다음 Enter 가 보냄 · ⌘⇧D 시작/멈춤·Terminal 보기에선 무반응 · 듣는 중 세션 이동 → 그 실행 끝·다른 칸에 글자 안 감 · 마이크 꺼짐 안내 · 기기 안 인식 불가면 버튼 없음. `T107_SHOTS`·`T107_LABEL`
  - T110 Chat 빈 곳 3회차 유닛(chat-gap-r3-1109) — Electron 없이. 「Collapse work」(`workBlockStartsOpen`: 켜면 일하는 덩어리도 접힘·질문 대기만 열림, 끄면 ovis 규칙) · Codex `exec` 줄 요약(`execSummary`: `cmd:"…"` 첫 명령 +N · 도구 이름 · 첫 줄, 패치는 그대로 파일) · `turn_aborted` → 「Stopped」 표지 · Chat 보내기는 `TerminalMirror.asksQuestion`(입력 상자 위 출력의 「Yes, proceed」는 질문 아님 — API `showsAwaitingInput` 은 그대로 true) · 대화 파일 없는 Codex 는 `not-found` + 보내기 됨. 옛 코드에서 12건 실패
  - T111 Chat 빈 곳 3회차 앱 — 시드한 Claude/Codex 기록 + chat-mock: 고정 마지막 말 펼침(4줄)·이동(12줄) · 파일 링크에서 끌면 선택·미리보기 안 뜸 · `.md` 미리보기 Preview/Source · PLAN 일하는 중 덩어리 접힘·설정 끄면 열림 · 답 속 「Yes, proceed」 뒤 Chat 보내기 · 390 번호 안내 · Codex exec 줄 명령 · Esc 뒤 「Stopped」 · 터미널에서 친 `codex`(가짜) 첫 말 전 Chat 버튼과 첫 말 보내기. 옛 빌드에서 판정 10곳 실패(soft — 끝까지 돌아 before 캡처를 남김). `T111_SHOTS`·`T111_LABEL`
  - T112 Chat 빈 곳 4회차 유닛 — Electron 없이. Q-5 MCP 확인(elicitation, 필드 없음): 실제 2.1.319 화면 사본(`fixtures/prompts/claude-2.1.319-mcp-elicitation*.txt`, 시험용 MCP 서버로 뜸)·제보 58814f80 화면·좁은 폭 → Accept·Decline·Cancel 카드, 키는 실측(Accept=Enter · Decline=↓ Enter · Cancel=Esc, ↑/↓ 는 둘을 돈다) · Q-7 Codex request_user_input: 실제 0.166 사본(`codex-0.166-question-*.txt`, `--enable default_mode_request_user_input`) → 질문·「Question n of m」·보기·설명, 「None of the above」 = Tab → 글 → Enter(기록 `user_note:` 로 확인), 힌트의 「esc to interrupt」는 일하는 중 아님(`isBusyRow`) · 답한 뒤 카드가 남던 경쟁 둘(같은 ms 두 조각 — `outputCount` · 뷰가 먼저 읽은 메뉴를 폴링이 못 봄 — 읽을 때마다 `noteState`). 옛 코드에서 실패 확인
  - T113 Chat 빈 곳 4회차 앱 — chat-mock `MCPOK`·`ASKCX`(실측 화면을 본뜸): 카드에서 Decline·Cancel·Accept → 모의가 `CHOSE: decline|cancel|accept`, 카드가 사라짐 · Codex 질문 1(Blue) → 질문 2 직접 입력 → `CHOSE: ask color=Blue; size=None of the above (note: Medium please)`. 옛 빌드 판정 7곳 실패(soft). `T113_SHOTS`·`T113_LABEL`
  - T114 받아쓰기 기록 유닛 — Electron 없이 `DictationLog` 에 임시 폴더·고정 시계: 꺼짐이면 무엇을 해도 폴더 없음 · 한 줄 모양(sent·cancelled·discarded·edited-away·empty·failed, 보고가 끝보다 먼저 와도 한 번) · 다른 창 보고 무시 · 가림(키·비밀번호·홈 폴더) · 쓰기 직전 끄면 아무것도 안 남김(소리도) · 소리는 「Also keep audio」만·0600 · 보관(글 30일 경계·소리 7일·폴더 안 만듦) · Delete all · `DictationService` + 가짜 헬퍼(`pause`·`--audio-out` → RIFF/WAVE)
  - T115 받아쓰기 기록 앱 — Settings › Chat 「Keep dictation log」 켜고 Save(소리 스위치는 기록 전엔 꺼짐) → 가짜 헬퍼 `pause` 로 받아 적고 고쳐 보냄 → `userData/dictation-log/<날>.jsonl` 한 줄(final 전체 ↔ sent·agent·locale, 0700/0600) · Esc → cancelled · 칸 비움 → edited-away · 끔(기본) → 폴더 없음 · 소리 켬 → wav(0600) · Open log folder(main `shell.openPath` 가로챔) · Delete all 두 번 → 폴더 없음 → 「Nothing kept yet」. `T115_SHOTS`·`T115_LABEL`. 옛 코드에서는 스위치가 없어 실패
  - T116 Chat Fork 유닛 — Electron 없이. 시작 명령(`chatFork.forkCommand`): Claude `--resume <id> --fork-session` · Codex `fork <id>` · 저장된 alias(`cldy`)·옵션·준비 줄(`glm-on && cldy`) 유지 · 옛 resume·`--session-id` 대상 제거 · 읽을 수 없는 명령(`-p "…"`·`$(…)`)은 에이전트 이름만 · UUID 아닌 id 거절 · 이름 「· fork」 자르기. 첫 말(`forkFirstMessage`): Whole 은 말 그대로(따옴표·줄바꿈·`$(…)`) 또는 없음 · Quote 는 최종 답만(작업·도구 출력 없음) · Excerpt 는 이 답까지 최근 턴(이후 턴 없음)·6턴·턴당/합 상한·「(cut)」·비밀값 가림. `ConversationService.fork`: 실제 TranscriptReader 로 그 턴 확인(다른 시각·사람 턴·없는 자리 = `turn_changed`), 대화 없음·세션 없음 거절, `openFork` 에 넘기는 값(명시한 답·기본 마지막 답의 anchor), Codex 실제 rollout 으로 `fork <id>` + `watchCodex`. 옛 코드에서는 모듈이 없어 실패
  - T117 Chat threads 앱 — chat-mock(`--show-args`·`--fresh-transcript`): 일반 클릭 → 모달 없이 Whole(`ARGS: --resume <id> --fork-session`, 첫 말 없음), 부모 기록·초안·포커스 유지, 알림 Show · 답 anchor 저장·칩 「1 thread」 → 오른쪽 스레드 칸(부모 헤더·사이드바·Chat 유지, 평문 첫 문단 인용(표 기호 없음)·빈 상태), `--copy-transcript`로 실제처럼 부모 기록을 복사해도 칸에는 fork 시각 이후 턴만 · 자식 전송·ANSWER·부모 ⌘⇧I · 「2 threads」 목록/칩 상태 점, Open as session 이동·세션별 칸 기억·✕/유휴 Esc·자식 닫힘 제거, 작업 중 Esc는 자식 Stop·칸 유지·자동완성 Esc는 목록만 닫힘, 390 폭 겹침 칸 창 안 · Shift+클릭 → 기존 Excerpt 모달(취소·첫 말·390) · 폰 터치는 기존 모달 유지(칩 없음) · REST/MCP fork는 기본 마지막 답 anchor·칩, AI 표시·기존 거절 유지. `T117_SHOTS`·`T117_LABEL`. 새 anchor 시험은 origin/main에서 실패(T34/T116). `t127-chat-threads-unit`은 관계 방향·anchor 없음·닫힘·상태·활동 시각, 틱당 저장소 읽기 횟수(부모 여러 개는 각 한 번, anchor 자식 없으면 0회), 30초 활동 시각 알림 비교를 검증한다. `t127-chat-thread-props-unit`은 턴별 배열 참조 유지·스레드 없는 턴의 안정적인 prop·전역 index/옛 anchor 호환을 검증한다. `t127-thread-panel-unit`은 Claude·Codex 복사 기록의 fork 시각 필터(시각 없음/오류는 숨김), 긴 스레드의 이전 답 불러오기, 중복/빈 시각의 인용 대상, 상태 점 우선순위와 인용의 Markdown 제거·표/코드 처리·3줄/240자 제한을 검증한다.
  - T118 폰 Chat 읽기 측정(opt-in `PHONE_READ_PERF=1`, fb-1110) — 실제 앱 + 폰 화면(CDP 390·CPU 4배)에서 Mac 속도·Wi-Fi·LTE 중계 세 조건으로 대화 요청(서버+전송)·바이트(본문/전송)·렌더(페이지 안 rAF)·요청 수를 잰다. `PHONE_READ_TRANSCRIPT=<jsonl>`(실제 크기 익명 사본 — 글자만 바꾼 같은 모양), 결과 `tests/terminal/results/<PHONE_READ_LABEL>/t118-phone-read.json`
  - T119 폰 Chat 읽기 유닛(fb-1110) — 구독 전 GET 의 읽기를 버리지 않음(두 번째 읽기·헛 「changed」 없음, 그 사이 바뀐 것은 한 번 알림, 아무도 안 오면 `idleKeepMs` 뒤 놓음) · 8KB 넘는 JSON 은 gzip 을 받는 쪽에 gzip(작은 것·안 받는 쪽은 그대로). 옛 코드에서 4건 실패
  - T120 2.1.322 질문 카드(fb-1110 4f10a0fc) — 실제 2.1.322 AskUserQuestion 화면 사본(미리보기 칸·2문항·`│` 막대 여러 줄 질문, 중립 내용 `fixtures/prompts/claude-2.1.322-ask-preview-*`)을 `claude` 라는 이름의 실행 파일로 띄우고 Chat 카드의 질문 전체·보기(미리보기 글 없음)를 본다. 창 1800 폭 — 사본(115칸)보다 좁으면 줄이 접힌다. `T120_SHOTS`·`T120_LABEL`. 옛 파서에서 질문이 키 안내 줄이라 실패
  - T121 턴 끝·recap·백그라운드 유닛(fb-1110 a0ba98c4) — `system/turn_duration` 이 답에 `done`(끝난 시각·걸린 ms), `system/away_summary` 가 `recap` 으로 붙는지(사이 notice 는 건너뜀, 사람 프롬프트 뒤의 늦은 기록은 안 붙음, 숫자·글 없으면 뺌) · `screenBackground` 가 입력 상자 아래 줄의 `· 1 shell · ← 1 agent`(복수형·한쪽만)를 세고 상자 위 글·상자 없는 화면은 null
  - T122 턴 끝·recap·백그라운드 화면(fb-1110 a0ba98c4) — 기록(답 + turn_duration + away_summary)과 Claude 화면 사본(`claude` 실행 파일, T120 방식)으로 Chat 답 아래 「Took 29s · done …」(시각은 지역 설정 — 기대값도 창 안 `toLocaleTimeString`)·「※ recap …」, 입력칸 줄 칩 「1 shell · 1 agent」, 답 속 표는 표 그대로. `T122_SHOTS`·`T122_LABEL`. 옛 코드에서 실패
  - T123 폰 첫 쪽(fb-1110 3회차) — 질문·답 45쌍(90턴) 기록으로 폰(390) Chat 이 `?limit=20` 으로 최근 20턴만 그리고 「Showing the last 20 of 90 turns.」, 맨 위에서 「Show earlier」마다 20턴씩 위에 붙고 읽던 턴이 같은 줄(±2px — Safari 는 스크롤 앵커가 없어 손으로 지킨다), 끝까지 펴면 90턴이 한 번씩 순서대로·안내 없음, 같은 세션 Mac Chat 은 그대로 90턴(200 창). `T123_SHOTS`·`T123_LABEL`. 옛 코드에서 실패(20 기대 ↔ 90)
  - T124 백그라운드 목록 유닛(fb-1110 a0ba98c4 4회차) — Electron 없이. ovis 시험의 기록 모양 그대로(`refs/ovis` server/claude-subagents.test.ts, MIT): 하위 에이전트 짝 파일(`subagents/agent-<id>.meta.json`·`.jsonl`) → 실행 중·제목·종류, 알림은 세 가지 기록에 실려도 한 번·failed/killed, 셸 알림은 에이전트 것 아님, 알림 뒤 파일이 이어지면 다시 실행 중, 동기 호출은 tool_result 로 끝·`Async agent launched` 는 답 아님, TaskStop · 백그라운드 `Bash`(`backgroundTaskId`) → 설명 또는 명령, 알림·TaskStop 답·KillShell `shell_id` 로 끝, 시작보다 앞선 끝은 옛 명령 것, 자라는 파일 이어 읽기·바뀐 파일 다시 읽기, 첫 읽기 창(16MB) 밖은 못 찾음, 끝난 것 하루·10개 · `settleBackground`(쉬는 중이면 화면 수보다 많은 실행 중은 오래된 것부터 lost, 일하는 중엔 기록 그대로, 화면 수가 더 많으면 moreRunning)
  - T125 백그라운드 목록 앱(fb-1110 a0ba98c4 4회차) — 셸 둘(하나 끝남)·하위 에이전트 하나 기록 + Claude 화면 사본(`show-screen.cjs` 는 파일이 바뀌면 다시 그림)으로 Mac Chat 칩 「1 shell · 1 agent」 → 목록(실행 중 오래된 순, 종류·경과, 「1 recently ended」 접힘 → 펼침), 열린 채 셸 알림을 쓰면 3초 안에 끝난 쪽으로·칩 「1 agent」, Esc 로 닫고 다시 열면 접힌 채, 폰(390) Chat 에서 같은 목록·화면 안. `T125_SHOTS`·`T125_LABEL`. 옛 코드에서 실패(목록 패널 없음)
  - T126 폰 사용량(3b4efdfc) — 유닛: `aswap list --json` 읽기(별칭·이메일 가림·lastGoodUsage·오류/다른 schema/글자 → 없음·Codex epoch 초), 60초 캐시·한 번에 하나·실패도 캐시, 로그인 셸 실행기의 없는 명령·10초 제한(가짜 셸 스크립트), 앱 값 변환, 「in 2h 12m」. 앱: 가짜 agent-swap(`CLIMANAGER_AGENT_SWAP_FAKE` — 테스트 모드에서만, 셸 대역 스크립트, 계정은 합성) · ☰ → Usage → 계정 둘·막대 %·소진 예상·이메일 이름 안 나감·채팅 위(`elementFromPoint`)·390 안·↻ 를 눌러도 1분 안엔 aswap 1번·열기 전엔 0번. 테스트 모드는 가짜가 없으면 aswap 을 부르지 않는다(사용자 계정 보호). `T126_SHOTS`·`T126_LABEL`. 옛 코드엔 Usage 줄이 없어 실패
  - T127 자율 크론(Autocron) 유닛 — Electron 없이. 크론 식 읽기(필드·범위·단계·목록·별칭·일요일 7·「절대 안 맞음」 거부)·다음 실행(요일·둘 다 정한 날 규칙·월/년 넘김)·놓친 것 판정(제때 · 깨어나면 한 번 · 시간 한도 넘어 expired · skip · notify · 주말 세 번이 한 번으로)·입력 검사(모드별 필수·missed 범위·편집 병합·모드 바꾸면 다른 모드 칸 지움)·책갈피(켜거나 일정 바꾸면 지금부터)·기록 500개 상한·가짜 실행기로 새 세션·붙기·실패 기록. 기대 시각은 `new Date(y, m, d, h, min)` 로 만든다
  - T128 자율 크론 앱 — 실제 앱 + `agent-mock` 템플릿: 한 시간 전 시각이 지난 채 시작하면 「6시간 안 한 번」은 세션이 열려 프롬프트에 답하고 「30분 안」은 missed 기록만 · 루프 창 Autocron 탭에서 폼으로 만들기(틀린 일정 미리보기 경고)·지금 실행·실행 줄·세션 열기 · `/v1/crons` 목록·400·201·pause → 창에 Resume·404·삭제
  - T129 자율 크론 더 많은 경우 — Electron 없이. 다음 실행을 따로 짠 「1분씩 걷기」 검사기와 대조(시드 고정 무작위 일정 · 시간대 7곳 · 시계 바뀌는 밤 근처, 30분 서머타임·자정 변경·+5:45·+12:45 포함) · 바뀌는 밤 말로(02:30 건너뜀·01:30 두 번·없는 자정) · 크론 식 받는 것/거절하는 것 표 · 놓친 것 판정 경계(유예 딱 2분·한도 딱 60분 vs +1ms·책갈피가 미래) · 입력 한도·형식 · 작업 100개 상한·편집 · 겹친 tick·겹친 지금 실행·던진 오류·도는 중 삭제(주인 없는 실행 기록 안 남김) · 붙기 큐가 실패 뒤에도 이어짐 · 실제 HTTP `/v1/crons`(인증·bad_json·한글/슬래시/% 이름·pause 두 번·크론 없는 빌드 404)
  - T130 자율 크론 붙기 실제 루프 — 실제 셸·`agent-mock` 이 도는 루프 터미널: 셸만 있으면 거절 · 프롬프트에서 기다리면 글+Enter 가 들어가 한 번 답 · 질문이 떠 있으면 거절하고 「1. Yes」를 누르지 않음 · 답한 뒤 다시 들어감 · 에이전트가 끝나면 다시 거절. 보호 장치를 끈 빌드에서 실패(11-14 확인). 터미널 글은 `termText(page, id)` 전체로 읽는다 — 줄 수를 주면 48줄 화면의 빈 아래쪽만 온다
  - T132 자율 크론 리뷰 수정 유닛(11-14) — Electron 없이. 같은 이름 거절(대소문자·앞뒤 공백 무시, 만들기·이름 바꾸기, 옛 중복은 이름으로 안 잡힘) · API 가 만든 작업은 API 가 꺼지면 안 돎(창 작업은 돎, 이유 표시, 다시 켜도 밀린 것 안 함, 지금 실행도 막힘) · 붙기는 `typeIntoLoop` 결과(초안 있음·Enter 뒤에도 남음·터미널 없음)를 이유와 함께 실패로 · 창 로드 실패·시간 초과가 기다림을 끝내 다음 tick 이 돈다
  - T133 자율 크론 리뷰 수정 앱(11-14) — API 를 끈 채 시작하면 API 가 만든 작업은 안 돌고 Autocron 탭에 이유·만든 쪽이 보임(창 작업은 따라잡음) · `agent-mock --box --drop-enters 1` 루프에서 먹힌 Enter 를 다시 눌러 한 번 답 · 사람이 입력칸에 쓰다 둔 글이 있으면 아무것도 안 넣고 실패. 옛 코드에서 두 시험 다 실패, 초안 검사를 뺀 빌드에서 둘째 시험 실패(11-14 확인)
  - T134 템플릿 로고(8062e68c) — 템플릿 편집 창에서 SVG(크기 없는 viewBox 만)를 고르면 config.json 에 32×32 PNG data URL(원본 경로 없음·20KB 미만)로 저장, 그 템플릿으로 연 세션(워크스페이스 메뉴)에 `templateId` 가 남고 사이드바 줄 `img[data-template-logo]`(14px 칸, canvas 로 읽은 가운데가 빨강)·All sessions 에도, 먼저 있던 세션은 아이콘 그대로, 재시작 뒤 유지, Remove → 아이콘 복귀(templateId 는 남음) · 깨진 PNG·헤더가 30000×30000 인 PNG·3MB SVG 는 안내 문구로 거절하고 고른 로고 유지 · width/height="60000" SVG 는 5초 안에 보이는 32×32 로고(빨강 픽셀 — r2 이전 판은 반씩 줄이는 고리가 한계 넘는 캔버스를 만들어 빈 로고) · ⌘T 1 단축키·Related New session·Control API(`template` 이름)도 `templateId` 를 남기고 템플릿 없는 API 세션은 없음. 옛 코드에서 3건 모두 실패
  - T135 빠른 답 색(93bd4834) — 문자열만 저장된 옛 `quickReplies` 가 그대로 칩으로 뜨고, Settings › Chat 줄마다 색 점(`QuickReplyEditor` — Chat 칩과 같은 `.chat-quick-reply`)을 눌러 색 고르기(green·red) → Save → config.json `quickReplyColors` 가 문구 → 색, `quickReplies` 는 문자열 그대로 · Mac Chat 칩 `data-color`·computed color(어두운 테마 300 색)·대비 4.5 이상(칩 배경을 Chat 배경에 겹쳐 계산) · 폰(CDP 390·배율 3·주인 머리말) 칩도 같은 색, `/me` 의 `quickReplies` 는 문자열·`quickReplyColors` 따로 · 재시작 뒤 유지 · 목록에서 문구를 지우면 그 색도 빠지고 옮긴 문구는 색 유지·같은 문구 두 번은 한 번만 저장 · 보내는 중(disabled) 색 칩은 hover 해도 테두리 그대로(DevTools `CSS.forcePseudoState` 로 hover — 터치 페이지) · 색 줄은 radiogroup(`aria-checked`, ←/→ 로 고름·돌아 감, Tab 은 줄마다 고른 색 하나, 포커스 링). 옛 코드에서 색 칸이 없어 실패, r2 이전 판은 hover 검사에서 실패 · 한 목록 편집기(c44bf0af — 줄마다 손잡이(⋮⋮, 5b907de1 — ↑↓ 버튼 대신)·색 점·문구 칸·×, 맨 아래 「+ Add reply」, 옛 글 칸+「Colour」 둘째 목록을 대신): 색 점 팝오버(radiogroup, Enter 로 열면 고른 색에 포커스·←/→·Esc 는 팝오버만 닫고 점으로·Tab 은 닫고 문구 칸으로), 문구를 바꿔도 그 줄의 색 유지, 추가(새 칸 포커스)·손잡이를 실제 마우스로 끌어 옮기기와 손잡이 포커스 + ↑/↓·⌥↑/⌥↓(색이 줄을 따라감·포커스가 손잡이에 남음·양 끝은 그대로, 5b907de1 — framer-motion `Reorder`, 사이드바와 같은 방식)·지우기, 빈 줄·같은 문구(`data-duplicate`, Repeat)는 저장 안 함, 8줄에서 Add 꺼짐 → config.json 순서·색 · Mac 칩 순서·색 · 폰 `/me`·칩 색. 색 점은 Chat 의 어두운 칩 색을 고정해 쓴다 — Settings 창은 `light` 클래스에서도 어둡다(found-defects 「Theme」), `light` 를 손으로 붙여도 점 대비 4.5 이상·팝오버 = 창 배경. 리뷰(c44bf0af): Cancel 은 편집을 버림(config.json 그대로) · 손대지 않은 Save 는 `quickReplies` 를 안 씀 · 저장된 목록이 없고 기본 목록 그대로면 색만 골라도 `quickReplies` 는 안 씀(폰 `quickRepliesSet` 없음) · 같은 문구 아래 줄의 색 점은 꺼짐(title 이유). `T135_SHOTS`·`T135_LABEL` 이면 설정 카드 `<label>.png`·`<label>-popover.png`. 옛 코드엔 편집기가 없어 실패
  - T136 All sessions New session(c63a93c0) — All 보기 도구 줄 「New session」 → 작은 창(`data-new-session-dialog="all-sessions"`, 보던 세션의 프로젝트가 기본·이름 칸 포커스) → Esc 는 아무것도 안 만듦 → 다른 프로젝트·템플릿·이름으로 Create → config.json 에 그 세션·헤더 Related 버튼·템플릿 출력·All 목록 줄(보기 그대로), `sessionRelations` 에 그 세션 없음, 머리 줄 제목 안 잘림·`View ▾` x 그대로, 폴더 보기에도 같은 버튼·같은 창(view-filter-1127) · 390 폭에서 창의 칸·Create 가 화면 안 · r2(#140 리뷰): main `add-session` 이 `{ success: false }` 면 창이 남고 `data-new-session-error`·쓴 이름 그대로·세션 수 그대로. `T136_SHOTS`·`T136_LABEL` 이면 캡처. 옛 코드엔 버튼이 없어 실패
  - T137 Related 거르개(33f92744) — T40 과 같은 시드(총괄→팀장 셋, 팀장 A→작업→보조)로 팀장 A 창: 기본 All = 다섯 줄, Above = 총괄, Beside = 팀장 B·C, Below = 작업·보조(그 묶음 `data-related-tree` 하나만), 칸의 개수, 헤더 `data-related-count` 그대로, Esc 뒤 다시 열면 Below 기억, ←·Home·← 감싸기로 고름·포커스, 총괄 창 Above 는 빈 안내, 390 폭에서 거르개·Sort 가 창 안 · r2(#141 리뷰): 가려진 체크는 남되 개수·상한·Open side by side·Copy 는 보이는 줄만(「N hidden by filter」), 체크 없는 Copy 는 거르개가 보이는 줄만(All 은 전체), 빈 Beside 엔 this-session 표지 없음. `T137_SHOTS`·`T137_LABEL` 이면 캡처. 옛 코드엔 거르개가 없어 실패
  - T140 Chat 웹 문서 → Artifact Dock(fc98b340) — 유닛: 요청 줄(open·file URL·activate·세션 id, 이상한 id 는 뺌)·ok → opened · 거절·깨진 답·끊김·소켓 없음·무응답 → unavailable. 앱: 가짜 Dock 소켓(`ARTIFACT_DOCK_SOCKET`)이 미리보기 「Browser」를 누를 때마다(T147 부터 링크 클릭은 앱 안 미리보기) 요청을 받고 `shell.openPath`(main 에서 가로챔)는 0번, Dock 이 거절하면 `shell.openPath` 한 번. 옛 코드에서 둘 다 실패(소켓 요청 0)
  - T144 Threads 목록 유닛 — Electron 없이. `allChatThreads`: 여러 부모 합치기(부모 이름·작업 영역)·마지막 활동 순·같은 시각은 id 순, anchor 없는 fork·손 짝·총괄이 연 세션·뺀 짝 제외, 자식/부모가 닫히면 빠짐, 부모 이름 변경 반영 · 감시 범위: 목록 구독이 없으면 틱이 예전과 같은 부모만 읽고(구독 없으면 0번), 있으면 모든 anchor 부모를 한 번씩(구독 부모와 공유) · `threadListReads`: All sessions 는 목록이 닫혀 있어도 감시(인용 없이)·Folders/접힘은 0 · 상태·이름·작업 영역·닫힘은 다음 틱에 알림·30초 안 출력은 조용 · 세션 40·스레드 20 에서 열린 목록 1틱 중앙값을 찍는다(11-16 0.02ms, 화면 판정은 가짜 — 실제 미러 판정은 T68) · 인용(`ConversationService.replyQuote`, 실제 TranscriptReader): 패널과 같은 글·옮겨진 anchor 는 빈 글, 인용 읽기가 가져간 새 기록도 열린 부모 Chat 에 알림·구독 없는 부모는 유휴 대기 뒤 놓음(codex 검수 2건 — 수정 전 코드에서 실패)
  - T145 Threads 목록 앱 — chat-mock 부모 둘(작업 영역 둘)·anchor fork 셋(ASK → waiting · 긴 턴 → working · idle)과 anchor 없는 연 세션·손 짝을 config 에 심는다: Folders 보기에선 부모 이름을 바꿔도 목록 알림 0 · 닫힌 배지 1 → idle 자식 ASK 에 3초 안 2(실시간) · 켜면 List·Tree 흐림(`data-dimmed`) · 줄 셋(둘은 안 보임)·상태 점·상태 글·`in 부모 · 작업 영역`·인용(표 없음)·DOM 순서 = main 순서 · 열린 목록에서 부모 이름을 바꾸면 3초 안에 `in …` 이 따라옴 · 줄을 누르면 부모 Chat + `chat-thread-panel` 이 그 자식, Chat 본문 오른쪽 끝 ≤ 칸 왼쪽(겹치지 않음), 줄 선택 표시·순서 그대로, 다른 부모 줄로 바뀜 · 1280·390 에서 줄 안 넘침 · 자식을 닫으면 3초 안에 줄·칸이 빠짐 · 줄에 마우스를 올리면 × 「Close thread」(fb-1128 385ccba4 — 사이드바 Delete 와 같은 `onRemoveSession`·같은 확인: 마우스로 누른 뒤 포인터가 떠나면 숨음·Tab 으로 오면 보이고 Enter 도 같은 확인(r2 — `focus-visible` 만) · main `dialog.showMessageBox` 를 바꿔 Cancel 은 그대로·Terminate 는 줄·config.json 의 세션이 빠지고 부모는 남음) · 줄 우클릭 = 세션 메뉴 · 아이콘 다시 → List · 재시작 뒤 켜짐 유지 · 스레드 없으면 안내 문구. `T145_SHOTS`·`T145_LABEL`. 옛 코드엔 아이콘이 없어 실패
  - T141 백로그 작은 결함(fb-1114b) — Electron 없이. Control API 경로 조각의 깨진 `%`(`/v1/sessions/%E0%A4%A`)가 500 이 아니라 400 `bad_path`(토큰 검사는 그 앞) · 폰 페이지 `notranslate`(Chrome 번역 풍선) · `closeApp` 이 닫히지 않는 시험 앱을 시간 초과 뒤 SIGKILL(폴더도 지움)·스스로 닫히면 안 죽임. 옛 코드에서 3건 실패. T1 은 명령 줄에 없는 `SEQ-DONE-2-…`(셸이 계산)를 기다린다
  - T142 Chat 추천 유닛(ba2ae0cb) — Electron 없이. `chatSuggestion` 표(빈 상자·typed·clipped·일하는 중·질문·Codex·빈 글) · 실제 `TerminalMirror` 에 chat-mock `--suggest` 와 같은 바이트(첫 글자 반전 커서 + 나머지 흐림)를 그려 `snapshot.suggestion` 까지, typed·일하는 중·clipped·Codex 는 null · 추천이 바뀌거나 사라지면 revision 이 오름(같으면 그대로). 옛 코드에서 16건 실패
  - T143 Chat 추천 앱(ba2ae0cb) — chat-mock `--suggest`·`SUGGEST <글>`: Mac Chat 빈 입력칸에 흐린 추천 + 「Tab to use」·placeholder 비움, 글 치면 사라지고 지우면 돌아옴, 새 턴의 추천이 턴 끝 3초 안, Tab → 입력칸 = 추천(보내지 않음·포커스 유지) → Enter → 모의 `ANSWER[n]: <추천>`, 보낸 뒤 사라짐, 터미널에서 치면 사라지고 지우면 돌아옴, 추천 없을 때 Tab 은 채우지 않음 · 폰(CDP 390) 긴 추천 한 줄 말줄임·Use 가 Send 와 안 겹침·Use → 입력칸(키보드 안 띄움) → Send → `ANSWER[1]`. `T143_SHOTS`·`T143_LABEL`. 옛 코드에서 2건 실패
  - T146 앱 안 HTML 보기 유닛 — Electron 없이. 분할 목록에 문서 칸 넣기(한 세션에서 → [세션, 문서]·분할에 다음 자리·4칸이면 `full` + 이유)·빼기(세션 하나 남으면 단일 보기·문서만 남으면 그대로·다 빠지면 옆에 두었던 세션)·`doc:` 는 세션 아님 · 스킴 계약: 토큰 주소(대소문자 그대로라 경로에)·거절(없음·상대 경로·비HTML·링크가 가리키는 이름·폴더·UTF-16)·64MB 경계(희소 파일)·문서에 정확한 CSP(`sandbox`, `connect-src 'none'`, `'self'` 없음)와 다리 스크립트 위치(doctype·주석 뒤)·옆 파일(종류·폰트 CORS `null`·`.json`·`.env`·점 폴더·밖으로 가는 링크·`data.js → data.json`·`%2F..`·깨진 `%`·남의 토큰 404)·공용 폴더는 문서만·토큰 32개 · 폴더 안 다른 문서 링크(`docPreviewSibling`: 일반 상대 `.html` 만, `..`·점·절대·비HTML 거절). 옛 코드에는 모듈이 없어 실패
  - T147 앱 안 HTML 보기 앱 — chat-mock 답의 `report.html`(925KB)을 누르면 `shell.openPath` 0번, 큰 미리보기 창의 sandbox iframe 이 그린다(제목·스크립트가 저장소 써서 실행·옆 그림 1px·origin `null`·「Sandboxed · no network」), 문서 안 링크 `details.html` → 창의 경로가 따라감, 문서 안에서 Esc(다리)·창에서 Esc·닫기 뒤 포커스가 Chat, Source 전환, `small.html:3` 은 Source 의 3줄 강조, Browser 는 Dock 없으면 `shell.openPath`, 토큰 주소를 맨 위 창에 열어도 origin `null`·`window.api` 없음 · 탐침 페이지: fetch(세 가지)·beacon·XHR·소켓·팝업·폼·바깥 그림·script·css·프레임 이동이 main `webRequest` 와 실제 HTTP 서버 둘 다에 0건(대조군 창 요청은 둘 다 잡힘), `parent.api`·`parent.document`·`top.location` SecurityError · Side by side → 분할 2칸(세션 + 문서, 문서가 오른쪽), 포커스가 Chat 이고 바로 보내기 → `ANSWER[1]`, ⌘` 가 문서 칸으로 포커스를 옮김·문서 안 클릭이 그 칸을 활성으로(다리의 press 알림)·칸 안 링크 → 칸 경로·Browser 가 따라감, 칸의 Source·Preview, 문서 셋이면 4칸이라 Side by side 꺼짐(툴팁 「4 panes」), 칸을 다 닫으면 단일 보기 · C(11-17 요청): ⌘-클릭은 미리보기 없이 브라우저로(Dock, 없으면 `shell.openPath`)·⌥-클릭은 분할 칸으로(`:줄` 이면 Source 칸)·링크 툴팁에 두 키 안내, 모드 판정은 `chatOpenMode`·`chatOpenTitle`(chatLib 유닛 — Mac 은 ⌘, 그 밖은 Ctrl). `T147_SHOTS`·`T147_LABEL` 이면 검사 전에 캡처. 옛 코드에서 실패(미리보기 없이 브라우저로 감)
  - T148 Autocron 한 번 실행·Loop 창 대화(2026-11-16) — 새 작업 폼 「Save & run now」 → 실행 줄 `manual` 하나(2초 뒤에도 하나)·세션이 프롬프트에 답함·다음 실행 그대로, 편집 폼엔 버튼 없음 · `POST /v1/crons` `runNow: true` → `201 { cron, run }`, `runNow: 'yes'` → 400·저장 안 됨 · 시드한 작업의 실행 셋(chat-mock Claude·셸·닫힌 세션) → Details · Chat 의 Chat 이 최근 실행 세션(`autocron-chat`) · 거기서 보낸 글이 터미널 `ANSWER[1]`·Loop 창 답·대화 기록 · 셸은 「Chat isn't available」·닫힌 세션은 「This session was closed」 · 기본 Chat 은 아직 열린 세션의 최근 실행(가장 최근이 닫혔으면 건너뜀) · Loop 창 Chat 의 `/config` → 메인 창이 그 세션을 Terminal + 「Back to Chat」 띠로, 포커스는 그 터미널 입력칸(스레드 자식도 같은 길, `focus` 사건의 `terminal`). `T148_SHOTS` 면 Loop 창 캡처
  - T149 세션 탭 — 유닛(`t149-session-tabs-unit`): 새 탭은 보던 탭 오른쪽·열린 탭은 제자리, 닫으면 오른쪽→왼쪽→없음, ⌘> ⌘< 돌아 감·탭 밖이면 처음/끝, 끌기(제자리 놓으면 같은 배열), 저장값 모양 검사, main 저장·닫힌 세션 forget·시작 prune(안 바뀌면 안 씀). 앱(`t149-session-tabs`): 사이드바로 연 세션이 탭(순서·보던 탭 오른쪽), 헤더 아래 경계 = 사이드바 머리·탭 줄은 헤더 바로 아래, 탭 클릭·⌘⇧. ⌘⇧, (돌아 감), × 는 탭만 닫고 세션·config.json 그대로·옆 탭으로, 가운데 클릭, 끌어 순서 바꿈, ⌘W 는 사이드바 이웃(s-1)이 아니라 오른쪽 탭(s-3)으로·config.json `sessionTabs`, 재시작 뒤 같은 탭·보던 탭이 클릭 없이 보임, 분할 칸마다 탭(`data-visible`)·칸 탭을 닫으면 칸이 빠짐, 설정 끄면 줄 없음·끈 동안은 기록 안 함, 탭 12개는 1280·390 모두 이름이 안 잘리고(줄이지 않음) 넘치면 스크롤·보던 탭 보임(fb-1120b 8cc1128f), 우클릭 메뉴(Esc·바깥 누름으로 닫힘·오른쪽 닫기·Side by Side → 분할·Close Others 가 분할 칸도 뺌·End Session 은 config.json 에서도 지움·Close All). 임시 탭(기본 켬): 사이드바 셋·⌘] 세 번에도 기울임 탭 하나·Keep Open(고정 탭엔 항목 없음)·터미널에 입력해도(키·Esc·Enter) 임시 그대로·끌기로 고정·Unpin(고정 탭이 화면에 있을 때만 · 다른 세션을 띄우면 그 자리 교체 · 설정 끔이면 항목 없음)·고정 탭으로 가면 임시 탭 닫힘·재시작 뒤 임시 탭 그대로, 설정 끄면 임시 탭이 고정으로 — 예전 시험(쌓이는 탭)은 `previewSessionTabs: false` 로 돈다. 유닛은 같은 자리 교체·분할 칸·화면 빈 때 안 닫음·옛 저장값=전부 고정·main `forget`/`prune` 이 표시 유지. 탭 단축키(fb-1201 r2): 유닛 — 일곱 동작이 「Tabs」 묶음·⌘⇧P/⌘⇧W 기본·나머지 셋 비움·기본 키끼리 안 겹침·라벨 서로 다르고 어떤 설명과도 다름·⌘⇧W 를 이미 쓴 사람에겐 Close Tab 이 비켜 줌 / 앱 — 메뉴 항목 키(⌘⇧P·⌘⇧W·사람이 정한 ⌘⇧Y·없으면 표시 없음), ⌘⇧P 로 임시 → 고정 → Unpin → 고정, 누르고 있는 반복(`repeat`)은 무시, ⌘⇧W 가 보이는 탭만 닫고 세션·config.json 그대로·옆 탭으로, ⌘⇧Y(Close Others) 뒤 보던 탭만, 분할에선 ⌘⇧W 가 활성 칸의 탭·칸만 뺌(HEAD 089f6ec 에서 실패). `T149_SHOTS=<폴더>` 면 캡처. 옛 코드엔 `session-tab-bar` 가 없어 실패
  - T154 fb-1120b Chat·스레드 — Chat 입력칸에 커서가 있어도 앱 단축키(⌘])가 먹고 입력칸이 쓰는 키(⌘A)는 입력칸 몫(800cf922, `useKeyboardShortcuts` `editsText` · 입력칸 `data-app-shortcuts`), fork 알림 「Show」가 세션으로 가지 않고 스레드 칸을 연다(551ee952), 칸의 답 인용이 Chat 글자색 메시지(c04532a6), 칸 이름을 눌러 이름 바꾸기 — Esc 는 그대로·Enter 는 config.json·사이드바 검색까지(b808043e, App `renameSessionById`), 스레드 안·스레드가 열린 Chat 에는 「내 마지막 말」 고정 없음(66e5ad19). `T154_SHOTS`·`T154_LABEL`
  - T155 fb-1120b 탭·이름·Related — 탭 우클릭 Rename…(Esc 그대로 · Enter 는 탭·config.json·사이드바)·탭 더블클릭 이름 바꾸기와 그 칸 안 끌기가 글자 선택·탭 순서 그대로(13968765), 사이드바 ⌘R 이름 칸 안 끌기가 글자 선택(0444a98b — 이름 바꾸는 동안 줄 `draggable` 끔), Related 창 이름 거르기(낱말 순서·대소문자 무관 · 없으면 안내 · Esc 두 단계, 4c2d2e9c). 더블클릭의 첫 클릭이 세션을 열며 포커스를 가져가므로 이름 칸은 열린 뒤 0.6초 안의 blur 를 무시하고 포커스를 되찾는다(`RENAME_FOCUS_GRACE_MS`). T145 에 Threads 줄 더블클릭 이름 바꾸기(f8a6577f). `T155_SHOTS`·`T155_LABEL`
  - T156 Stop 뒤 프롬프트 되돌리기(fb-1120b 682ea4de) — Claude Code 는 답하기 전에 멈추면 보낸 말을 입력 상자에 되돌린다. Chat 의 Stop 뒤 0.4·1.2·2.7초에 한 줄 초안을 Chat 입력칸으로 옮기고(`draftHandoff.draftBackAfterStop` — 보기 전환과 같은 규칙, Chat 칸이 비었을 때만) 다음 보내기가 「already has text」로 막히지 않는지. chat-mock `--restore-on-esc`. 옛 코드에서 실패
  - T157 상태 패널(fb-1120b 줄 관리) — 유닛: `parseStatusReport` 가 v1 리포트를 읽고 개수를 다시 셈(명령의 counts 무시) · 모르는 상태는 `error` · 로그인 셸 머리글·경고 줄 속 `{` 건너뜀 · 다른 판·sources 없음·JSON 없음 거부 · 줄 40·항목 60·글자 300 상한, `runStatusCommand` 가 종료 3 + JSON 은 리포트 · JSON 없는 실패는 종료코드·stderr 끝 줄 · 시간 초과. 앱: Settings 의 `statusCommand` 로 System Monitor 를 열면 「Queues」 칸 — 막힘 줄은 펼쳐져서·볼 것 줄은 눌러야 열림·모르는 상태는 Lookup failed, 열 때·Refresh 때만 실행(그대로 두면 다시 안 돎), 380px·창 안, 실패 명령은 「Status command failed」, 설정 없으면 칸 없음·260px. `T157_SHOTS`. 옛 코드에서 실패(모듈 없음)
  - T158 줄 관리 API(fb-1123, 결정 0014) — 유닛: 줄이 내건 동작만·평이한 id 만 남김(행이 줄에 없는 동작을 내걸면 버림) · 내건 동작만 한 번 실행되고 이름은 인자로(`act.cjs` 기록으로 확인) · 안 내건 것(도는 행·읽기만 줄·없는 행·`;` 든 id)은 아무것도 안 돎 · 동작 명령 없으면 `actions_off` · 실패는 종료코드·끝 줄 · `$(…)`·`;` 이름이 셸 글로 안 풀림. 앱: `GET /v1/queues` 가 리포트+`actionsEnabled`, `POST /v1/queues/jobs/q1/cancel` 200 뒤 다음 리포트에서 사라짐, 읽기만 줄 409·없는 행 404·실패 502, GET 은 동작 안 함, 패널 배지 `Manage · Cancel`/`Read only`. 동작 명령 없으면 전부 읽기만. `T158_SHOTS`. 옛 코드에서 실패(`/v1/queues` 404·모듈 함수 없음)
  - T157 fb-1121 — Chat 내 말풍선에 마우스를 올리면 복사 버튼(`chat-copy-mine`, 시스템 클립보드에 보낸 글 그대로 — 시험 뒤 복원, 16f1402e) · 입력칸 상태 줄 「Mine」(`chat-only-mine`, 켜면 내 말만 · 다시 누르면 전부, 96d478ed) · Loop 창(`?mode=loop`)에도 피드백 위젯(같은 잠금 해제, 위젯을 켰는지 main 에 알리는 건 메인 창만 — `FeedbackGate reportsMode`, 제보 extra `window`, 4e4103ff). 옛 코드에서 2건 실패
  - T158 설정 묶음(e3ac1981) — Settings 왼쪽 목록이 묶음 넷(`data-settings-group` App·Sessions·Connections·Editor, 칸 순서까지)이고 Hooks·Notifications 칸이 없는지, General 에 사이드바 스위치가 없고 Sidebar 에 글자 크기·세션 수·Show Worktrees·Home Workspace 스위치 여섯이 있는지, Chat 칸 = `chat-view-settings`·Terminal 에는 없고 File Links 가 App Links 바로 앞, Editor 는 Default Editor 하나, Agents 맨 끝이 Session Monitoring, Git 에 Show Worktrees 없음, 옮긴 스위치(Show Session Count)가 config.json 의 같은 키(`showSessionCount`)에 저장되는지. `T158_SHOTS`·`T158_LABEL` 이면 칸마다 캡처. 옛 코드엔 묶음 제목이 없어 실패
  - T159 Getting started(fb-1120b 튜토리얼) — 유닛(`t159-getting-started-unit`): 고정 줄 순서·내 `claude …` 템플릿이 그 줄을 숨김(alias 는 못 알아봄)·프로젝트 폴더 판정·래치·다시 보기는 진행 유지·저장값 방어 읽기·main 판정(환영 전·닫힌 뒤엔 ps·읽기 0번, 대화가 있으면 agent 도 체크)·AI 칸(API 서버 + 스킬 폴더 둘 다여야 체크·`ai` 실시간 값은 저장 안 함·끝난/닫힌/옛 카드는 읽기 0번·`withAiStep` 없는 옛 카드는 세 칸 유지, 다시 보기가 4칸으로)·`skillInstallPaths`·설치 판정(로그인 셸에 있으면 한 번, 없으면 대화형으로 다시, 둘 다 없을 때만 missing, 실패는 unknown)·1분 캐시. 앱(`t159-getting-started`): 임시 HOME·PATH·CLAUDE_CONFIG_DIR 에 `claude` 대역(chat-mock 을 부르는 node 스크립트) — 환영 화면 뒤에만 카드 0/4(Control API 설정은 port 0 — 이미 떠 있는 앱의 47821 과 안 겹치게, `CLIMANAGER_HOME` 격리) → 카드의 Add folder…(main 폴더 창 대체) 1/4 → 폴더 「+」 메뉴 Claude Code·Codex(가짜 missing → 흐림·Not installed)·Plain Terminal 순 → Claude Code 줄 → 사이드바 아래 작은 카드 2/4·`templateId` `builtin-claude-code` → 터미널에 첫 말 → 카드가 3/4 로 남아 작은 카드에 AI 칸 버튼 셋 → Turn on(실제 서버 켜짐·「On」)만으로는 3/4 → 임시 HOME 에 스킬 폴더를 쓰면 카드 사라짐·`gettingStarted` 에 `withAiStep`·`done.ai`(`apiOn` 같은 실시간 값은 저장 안 됨). 기존 사용자(완료 상태·저장값 없음)는 카드 없음·빈 칸 Tip 그대로, 다시 보기 → 1/4, ✕ → `dismissed` 이후 안 뜸. **옛 모양 저장값(세 칸 done·`withAiStep` 없음)은 4.5초가 지나도 카드 없음**, 다시 보기 → 3/4·「Already done」 3개·all-done 안내 없음·AI 칸 경고 문구. 네 칸을 다 끝낸 뒤 다시 보기 → 4/4 카드에 「You've already done all four steps」·칸마다 「Already done」(`alreadyDone`)·✕ 까지 남음. AI 칸 버튼(풀 카드): API docs → main `shell.openExternal`(가로챔) 에 문서 주소, Copy install command → 시스템 클립보드(시험 뒤 복원)·「Copied」, 켜기 전엔 발견 파일 없음 → Turn on → 설정 `controlApi.enabled` + 발견 파일의 토큰으로 `/v1/health` 200, 스킬이 없으면 3/4 그대로, 심링크된 스킬 폴더가 있으면 완료. 집 설정으로 API 가 이미 켜져 있고 스킬도 설치된 사람이 「Show Again」 하면 4/4 all-done 카드(첫 확인이 래치한 칸도 `alreadyDone` 에 — `begin()`), Settings › Agents 스위치가 카드가 켠 값과 같고 거기서 다른 설정을 저장해도 API 가 켜진 채(Settings 창은 열 때마다 main 에서 읽어 이 경로는 App 사본과 무관 — App 사본이 낡아 문제인 곳은 포트 무시 같은 App 자체 저장뿐이라 시험이 없다). 옛 코드에서 앱 5건·유닛 10건 실패(2026-11-27). 카드가 떠 있으면 빈 칸 Tip 없음, 「+」 줄은 Claude·OpenAI·Antigravity 로고(`Sidebar/AgentLogo.tsx`, simple-icons CC0 · Antigravity 는 lobe-icons MIT 경로) · Antigravity·OpenCode 줄(가짜 installed)은 Codex 와 Plain Terminal 사이(OpenCode 로고 `fill-rule` evenodd) `T159_SHOTS`·`T159_LABEL`. 임시 HOME 의 .zshrc 가 대역 bin 을 PATH 맨 앞에 둔다(path_helper 가 /opt/homebrew/bin 을 앞으로 옮겨 진짜 claude 가 뜰 수 있다), 입력 전에 대역의 배너를 확인한다
  - T160 fb-1123 Chat — 유닛(`t160-fb1123-chat-unit`): Codex 사용량 한도로 실패한 턴(`task_complete.error` — 0.166 대화 rollout 실측 모양, 옛 `error` 이벤트)이 그 프롬프트 뒤 알림 하나(source `error`), 한 턴에 둘 다 있어도 하나, 답한 턴은 알림 없음 · `thread_settings_applied`(실제 codex 0.171 `/model` 이 턴 없이 쓴 모양, 몰아 쓴 셋은 마지막 값)가 모델·추론을 바꾸고 `reasoning_effort` 가 없으면 추론 유지·리더가 덧붙은 줄로 바꿈 · 실제 0.171 한도 메뉴(「Switch to gpt-6-luna?」 · `enter select · esc back`)·추론 피커는 질문(`asksQuestion`·`showsAwaitingInput`, 피커는 제목 줄이 질문 글), 쉬는 입력줄·답이 그 꼬리를 인용한 화면은 아님 · 첨부 중·실패한 파일이 있으면 빈 칸 아님(`isComposerEmpty`) · `sendsQueuedNow`(조합 중·누르고 있음·보낸 직후·조합 끝난 직후·글 있음·질문 카드는 아님)·`sendKeyName`. 앱(`t160-fb1123-chat`): 실패한 Codex 턴마다 「Turn failed」 알림이 그 프롬프트 바로 뒤, 덧붙인 `thread_settings_applied` 에 모델 칩이 새 모델·추론, chat-mock `LIMIT`(실제 0.171 한도 화면) 뒤 칩의 `/model` 은 안 쳐지고 칩에 「Not sent」·이유·Open Terminal(메뉴는 그대로), chat-mock Claude 가 일하는 중 대기 글 둘 → 「Enter sends the first now」, 보낸 직후 두 번째 Enter·IME 조합 Enter·조합 끝난 직후 Enter 는 아무것도 안 보냄, 나중 Enter 는 가장 오래된 글만 `HELD:`, 글이 있으면 그 글이 대기열로. `T160_SHOTS=<폴더>`·`T160_LABEL` 이면 `<폴더>/<제보 id8>/<label>.png`. 옛 코드에서 둘 다 실패
  - T161 fb-1123 사이드바 — 91fce7bf: 창 전체 오버레이(Settings)는 `no-drag`(`index.css` `.fixed.inset-0` — 헤더의 끌기 띠(8~48px) 위 클릭을 오버레이가 받게, 600px Settings 는 창 높이 ~700 아래에서 닫기 버튼이 그 띠에 든다)·바쁨 화면은 끌림 그대로(신호등 자리는 2회차부터 T163) · 78a79526: Settings·Close Sidebar·메모 버튼 title 이 「라벨 (키)」 + 둘째 줄 설명, Related 는 한 줄 · 5f9002d5: chat-mock Claude 세션이 보낸 인박스 요청에 팝오버 Reply → 실제 키 입력·Enter → 모의 `ANSWER[1]`·「Sent」·안 읽은 채·AI 표시 그대로, `ASK` 질문이 뜨면 거절 문구·글 남음, 셸 세션은 Reply 꺼짐(이유 툴팁), Esc 는 칸만 닫고 다음 Esc 가 팝오버. `T161_SHOTS`·`T161_LABEL`. 옛 코드에서 3건 모두 실패
  - T163 fb-1123 2회차 사이드바 — 91fce7bf r2(macOS): 패널 위 띠 없이 두 패널이 8px 부터(`[data-window-title-strip]` 없음), main `getWindowButtonPosition()` 의 신호등(60×13)이 사이드바 머리 줄 가운데(±2px)·머리 줄 첫 버튼이 신호등 오른쪽 + 6px, 기본 폭 256 에서 제목은 숨김(잘림 아님 — `sidebar-title` `visibility: hidden`)이고 도구 줄 `View ▾` 가 보기 이름(Folders · List)을 보인다(view-filter-1127 — 머리 줄 전환 버튼 툴팁 대신), 340 으로 끌어 넓히면 두 보기 모두 제목이 통째로·신호등 오른쪽, 사이드바를 닫으면 Open Sidebar 가 신호등 오른쪽(390 폭에서도 안 잘림)·메인 머리 가운데, 분할 보기(h-6)에서 신호등이 그 줄 가운데로(`window-header-compact` IPC → `setWindowButtonPosition`) · cbc0ee48: 「No folder」 줄이 접힘(▸/▾·`(n)`·`data-state`), 새로 고침 뒤 기억(localStorage `sidebar-no-folder-expanded`), 접힌 채 실제 마우스로 끌어 놓으면 폴더에서 빠짐, 머리 접기/펼치기 버튼이 「No folder」도 셈 · 6ab4bf73: 헤더 체크리스트 칩이 작은 버튼(글은 `1/3` 뿐·폭 80 이하·마감은 8px 이하 점 `checklist-chip-due`), 제목·마감은 툴팁, 누르면 패널·⌘⇧J · 1b965ad1: 답 스레드 둘(하나는 세션 폴더 안)이 폴더 보기·All List·Tree·폴더 개수·「No folder」 개수에 없고 anchor 없는 fork 는 있음, ⌘] 가 부모에서 스레드를 건너뜀, Threads 💬 에는 둘 다, 사이드바 검색으로 찾아 열면 보는 동안 목록에 줄이 남고 다른 세션으로 가면 빠짐, `reorder-sessions` 에 일부 id 만 주면 나머지는 끝에 남음(config.json). 폰: `/api/phone/sessions` 의 `thread` 표시·나무와 세션 폴더 머리글에서 빠짐, 폰 List·Tree 줄에 없고 검색은 찾음. `T163_SHOTS=<리뷰 폴더>`·`T163_LABEL` 이면 제보별 폴더에 `r2-<label>-*.png`(신호등은 캡처에 안 찍혀 그 자리에 원 셋을 그린 `-lights-overlay`). 옛 코드에서 5건 모두 실패(1b965ad1 은 그 고침 전 빌드에서)
  - T164 fb-1123 2회차 Chat — 유닛(`t164-fb1123-r2-chat-unit`): f7bff999 질문 탭 넷·미리 보기 화면 사본(`fixtures/prompts/claude-2.1.330-ask-four-tabs-preview-modelled.txt` — 제보 캡처를 본뜬 중립 글, 실제 캡처 아님)에서 질문 전체·보기 셋·탭 넷+Submit·**미리 보기 상자 줄**(`preview`), 상자 위 대화 글의 `(esc to interrupt)`·스피너처럼 보이는 줄이 카드를 지우지 않고 `working` 도 아님(옛 코드: null), 대화 상자 안·아래 스피너는 여전히 null, 보기 줄 옆 `Notes:` 는 글에 안 붙음 · 019248e1 대기열 글이 안 가면 `unsent` 줄(not_submitted·no_agent·exited·failed), Retry 는 막힘 검사를 거치는 보내기(거절이면 같은 id 로 남음), ✕·기기 끊김이 지움, 접근 잃은 기기 글은 버림, Retry 를 누른 폰이 끊겨도 줄은 주인에게 남음, 폰으로 가는 미리 보기는 줄마다 가림 · 3239a243 기록의 마지막 턴 API 오류(`lastTurnApiError` — 뒤에 snapshot·system 은 건너뜀, 다음 `user` 면 끝, 인용·하위 에이전트는 아님)·폴러 error 상태(작업 중·질문이 이김) · 45127b82 `answerForAgent`(세션 이름·`climanager://session/<id 8자>`·Turn n of m·답 시각 + 답). 앱(`t164-fb1123-r2-chat`, chat-mock `--paste-placeholder`·`--lose-enters N`·`FORM4`): 자리표시에서 Enter 하나 잃어도 다시 눌러 `ANSWER`, 끝내 안 가면 글이 입력칸으로(그사이 쓴 글 앞) + 「not submitted」, 대기열 글은 「Not sent」 줄 → 터미널 입력 비우고 Retry → `ANSWER[2]`, FORM4 카드(미리 보기·「k of 4 answered」)로 탭 넷 답하고 Submit → `CHOSE: submit4 …`, 연결 끊김 오류로 끝난 기록의 세션이 사이드바 빨간 점(툴팁 「Connection dropped (ECONNRESET)」, 같은 기록이어도 셸이 앞이면 점 없음) → 다음 턴을 보내면 꺼짐 · 「Not sent」 줄은 글이 상자에 있으면 Retry 없음, 터미널에서 Enter 하면 `left_input`(두 번 가지 않게), 답의 「Copy for agent」가 시스템 클립보드에 머리 두 줄 + 답(시험 뒤 복원). `T164_SHOTS`·`T164_LABEL`. 옛 빌드에서 두 시험 모두 실패
  - T152 폰 서랍 아이콘(fb-1117 df190888 · 59886f9c) — 유닛: `phoneTemplateLogo` 가 base64 PNG data URL·20,000자 이하만 통과(SVG·javascript:·따옴표 붙은 값·줄바꿈·상한 넘음은 빠짐). 앱: 터치 폰(CDP 390) 서랍 머리 앱 아이콘이 180px 로 디코드(노트북 없음), 줄 아이콘이 Mac 과 같은 순서 — 총괄 왕관(Control API `X-Caller-Session` 으로 연 세션)·템플릿 로고(빨강 픽셀·14px)·AI 로봇·없으면 Terminal(지운 템플릿 id 포함), 응답의 `templateLogos` 는 템플릿당 하나·줄에 data URL 없음. `T152_SHOTS`·`T152_LABEL`·`T152_BEFORE=1`. 옛 코드에서 실패
  - T153 폰 목록 Tree·⋯(fb-1117 7c4165af · f683eafe) — T63 시드로 폰 Tree 줄 순서·깊이(`data-tree-depth`)가 Mac 사이드바 Tree 와 같고 「Not in a tree」·들여쓰기·새로 고침 뒤 유지·줄 탭은 세션 열기, Mac 설정 끔 → 전환 없음·「Mac order」 · ⋯ 메뉴 Rename·Memo(메모 있을 때만)·End session(r2, 끝내기는 T165), 바깥 탭 닫힘, Memo 패널 1/2, Rename → Mac 사이드바·저장소, 보기 전용 기기는 ⋯ 없음. `T153_SHOTS`·`T153_LABEL`·`T153_BEFORE=1`. 옛 코드에서 2건 실패
  - T165 폰 세션 끝내기(f683eafe r2) — 유닛(실제 PhoneServer·짝지은 기기): `POST /api/phone/end/<id>` 보기 전용 403(아무것도 안 닫힘) · 쿠키 없음·철회된 기기 401 · 없는/깨진 id 404 · 남의 Origin 403 · drive 200 `{ status: 'ended' }` 에 닫기 한 번(기기 이름 넘김) · 본문 받는 중 철회 401(닫기 0번) · 시트 경고 문구(`endWarning`: 작업 중·질문 대기·없음). 앱(터치 390·배율 3·주인 머리말): 줄 ⋯ → 「Rename · End session」 → End session → 시트(세션 이름·안내 문구·Cancel 포커스·End 빨강·화면 안) → Cancel 은 config.json·사이드바 그대로 → 다시 End → config.json·`sessionRelations`·Mac 사이드바·폰 목록에서 빠짐·Mac 사이드바 아래 「Ended from phone (<기기>): <세션>」 → 이미 닫힌 세션 End(404)는 오류 없이 시트 닫고 줄 뺌 → 보던 세션을 끝내면 목록으로. `T165_SHOTS`·`T165_LABEL`. 옛 코드에서 실패(첫 2건)
  - T166 Autocron 백그라운드 세션 유닛 — Electron 없이. `new` 실행은 숨김(`hidden: true`)으로 열고(배경 deps 가 없으면 보통 세션), 시작 실패는 바로 보임 · tick 마다 `sweepBackground`: 작업 중·최근 출력이면 그대로, 마지막 출력 뒤 `CRON_IDLE_CLOSE_MS`(10분)면 닫고 실행 기록에 `closedAt`·`conversation`, 질문이면 인박스에 질문마다 한 번(닫지 않음), 이어 갈 대화가 없으면 닫지 않고 보임, 아직 시작 중인 실행의 세션은 고아로 안 봄, 작업이 지워져 주인 없는 숨은 세션은 보임 · 출력이 아직 없으면(since 0) 쉬는 것으로 안 봄 · Open session: 살아 있으면 포커스, 닫혔으면 resume 하고 실행이 새 세션을 가리킴(두 번 눌러도 하나) · `unlistedSessionIds`(스레드 + 숨김, 화면에 띄운 것은 남음)
  - T167 Autocron 백그라운드 세션 앱 — `claude` 라는 이름의 chat-mock(`--copy-transcript`, 격리 `CLAUDE_CONFIG_DIR`)을 `/v1/crons` `runNow` 로: config.json `hidden: true`·사이드바 All sessions 에 줄 없음·프롬프트는 답함 → Loop 창 Open session → 플래그 지워지고 줄이 보임 · 다른 세션이 없는 창에서도 숨김 유지 · 테스트 시간(`CLIMANAGER_TEST_CRON_TIMING=1000,15000`, `CLIMANGER_TEST_USERDATA` 일 때만)으로 쉬면 닫힘 → 실행에 대화 id → 버튼 「Resume」 → 새 세션이 `<그 명령> --resume <id>`(화면 `ARGS:`)·사이드바에 줄·실행이 새 세션을 가리킴
  - T176 agy 화면 유닛 — herdr manifest 규칙(바닥 두 줄만 잡힌 대화상자 4종 = 질문 대기)과 실제 agy 1.5.16 화면 사본(`fixtures/agy`, 2026-11-25 녹화 · 계정·폴더 가림)으로 작업 중(점자 스피너 + `esc to cancel`)은 busy·질문 아님(옛 코드: 「Esc to cancel」 패턴에 걸려 질문 대기 → Control API 가 입력 거절), 대기 화면 둘은 아무것도 아님, 질문(`Question 1/1: …`)·권한(`Run this command?`)·폴더 신뢰는 질문, 스피너만·꼬리만·Claude 의 「Esc to cancel」 힌트는 작업 아님, 슬래시 메뉴는 질문 아님. 옛 코드에서 3건 실패
  - T177 agy 대화 유닛 — 합성 ledger(1.5.16 키·종류 실측 모양): 프롬프트 감싼 꼴 벗김·도구 호출 + 다음 GENERIC 결과(시각 줄 뺌)·RUNNING 은 pending·답 못 받은 호출은 다음 호출·프롬프트에서 정리(다음 결과가 옛 호출에 붙지 않음)·`Path` 요약·thinking·SYSTEM_MESSAGE 숨김·step_index 되감기·긴 출력 ref(`agy-step:N`)·끝나지 않은 줄 미리보기·모델 칩(`gemini-3.8-flash-low` → 모델 + low) · TranscriptReader(찾기·이어 읽기·잘린 출력 다시 읽기·없는 폴더/나쁜 id) · AgySessionSync(가짜 ps·lsof: 터미널 밑 agy 의 lock 하나만·한 번만 알림·폴더가 그대로면 ps 안 함·30초 뒤 다시·새 lock = 새 대화·lock 없음/둘/폴더 밖/터미널 밖/하위 명령은 무시·data dir 없으면 0번·심링크된 data dir(lsof 는 실경로) · 명령 다듬기(`--conversation`·`-r`·`-c` 뺌, 따옴표면 `agy`, 저장 명령이 평범한 플래그일 때만 재시작에 씀)
  - T178 agy 앱 — `scripts/mock-cli/agy-mock.cjs`(agy 1.5.16 화면 + ledger + 쥔 presence lock)를 PATH 의 `agy` 로: 저장된 대화가 재시작에 `agy --model … --conversation <id>` 로 이어지고, Chat 에 ledger 턴·접힌 도구(`ls -la`)·「Antigravity」·읽기만 모델 칩(low)·fork 없음, Chat 에서 보내기 → 작업 중 → 답이 Chat 에, Stop → agy Esc 「Cancelled.」, agy 질문은 카드 없이 보내기가 「asking a question」으로 막힘, 맨 셸에서 손으로 친 `agy` 가 첫 프롬프트 뒤 config.json 에 `cliToolName: agy`·새 id·`cliCommand: agy`. `T178_SHOTS`·`T178_LABEL`. 옛 코드엔 agy Chat 토글이 없어 실패
  - T179 실제 agy(opt-in `REAL_AGY=1 REAL_AGY_CWD=<agy 가 이미 믿는 폴더>`, 모델 `REAL_AGY_MODEL` 기본 gemini-3.8-flash-low) — 이 Mac 의 로그인된 agy 로 프롬프트 넷: 첫 프롬프트 뒤 대화 찾기·Chat 읽기·Chat 에서 보내기·Stop·재시작 resume. HOME 은 진짜(로그인 필요), 앱 저장소만 임시. agy 버전이 바뀌면 돌린다
  - T190 세션 역할·태그 유닛(0015) — Electron 없이. 역할 읽기(id·라벨 대소문자·빈 값/none/null 은 지움·그 밖은 invalid) · 태그 정규화(한 줄·`#` 빼기·공백 접기·32자는 글자 단위 — 한글·이모지 안 쪼갬) · 목록(문자열 아님·빈 것·대소문자 중복 빼기, 8개) · 적용(빠진 키 유지·null/[] 지움·빈 칸은 필드째 삭제·변화 없으면 false) · 거르기(역할·태그 둘 다) · 쓰는 태그 순서 · 툴팁
  - T191 세션 역할·태그 앱(0015) — 저장된 역할·태그를 읽어 줄 아이콘·작업 영역 글 뒤 `· #태그`, 우클릭 Role ▸ Work → config.json·아이콘(AI 표시 없음), 다른 줄을 가리키면 하위 메뉴 닫힘, Edit Tags… Esc 는 저장 안 함·제안 태그·상자에 남은 글도 Save, 탭 메뉴 Role & Tags…, 거르기 버튼(역할·태그·둘 다·결과 없음·다시 누르면 닫힘·Clear), None → 필드 삭제, 역할·태그가 없으면 버튼 없음 · REST labels(정규화·빠진 키 유지·400 bad_role 에 저장 안 함·404)·`?role=`·`?tag=`·open 에 role/tags·틀린 role 이면 세션 안 생김·사이드바가 새로 고침 없이 따라옴 · MCP `set_session_labels`·`list_sessions role`. `T191_SHOTS=<폴더>` 면 메뉴·편집 창·목록·거르기 캡처. 옛 코드엔 메뉴 항목이 없어 실패
  - T192 사이드바 `View ▾`(view-filter-1127, 사람 11-27) — 머리 줄 `sidebar-view-toggle` 없음, 폴더 보기에도 도구 줄(View ▾ Folders · New session, 💬 없음) · 열면 세 줄·지금 보기 ✓·포커스, 칩 다시 누르면 닫힘 · ↓ Enter 로 List → All sessions·칩에 포커스·localStorage 가 옛 토글과 같은 키(`sidebar-view-mode` all · `sidebar-all-sessions-layout` list) · 1280·390 에서 도구 줄 안 넘침·New session 글자 통째(`scrollWidth <= clientWidth`)·메뉴가 창 안 · ↑ 가 위에서 돌아 감 · 바깥 누름은 고르지 않고 닫힘 · Tree 클릭 · 도구 줄이 스크롤 목록 위(밖) · 폴더 보기 New session → 같은 창 · 재시작 뒤 Tree · 옛 토글이 쓴 저장값(all + tree)이 Settings 「Show Session Tree」 끔이면 List 로 열리고 메뉴에 Tree 없음·저장값은 그대로 · codex 리뷰: View ▾ 와 역할/태그 거르기 메뉴가 겹치지 않음(어느 쪽을 열어도 다른 쪽 닫힘 — 고치기 전 빌드에서 실패) · 도구 줄 💬 에서 Esc 가 고른 세션을 풂 · List 를 다시 고르면 Threads 꺼짐. 기존 시험은 `helpers.ts` 의 `chooseSidebarView`(보기 지정)·`toggleSidebarView`(옛 토글처럼 Folders ↔ 저장된 배치)로 옮겼다. `T192_SHOTS`·`T192_LABEL` 이면 1280(왼쪽 560px)·390 캡처. 옛 코드엔 `sidebar-view-menu` 가 없어 실패
  - T197 세션 메뉴(fb-1128 2ea599ad) — AI 표시 세션의 우클릭 메뉴에 「Disconnect AI」 없음(표시·로봇 아이콘은 남음, 끄는 수단은 API 끄기 · API `release` 는 T15), 줄·헤더·분할 칸의 AI 표시 툴팁이 없는 메뉴를 가리키지 않음, 「Connect to agent conversation…」은 저장된 `cliSessionId` 가 있는 세션엔 없음 — 셸 세션·이름만 기억된 `cliToolName`(앞은 셸, 대화 없음 — T104 의 Codex 템플릿 세션)엔 그대로 있음. 시드는 `config.workspaces` 원본(aiControl·이름만 있는 cliToolName), 저장된 대화는 임시 `CLAUDE_CONFIG_DIR` 의 합성 기록(없으면 시작 때 `validateCliSessionIds` 가 지운다). `T197_SHOTS=<png>` 면 메뉴 캡처. 옛 코드에서 실패
  - T198 Go to Folder(fb-1128 14d866d3) — 닫힌 워크스페이스 폴더 안 세션을 List 에서 우클릭 → 「Go to Folder」 → 보기 folders(`View ▾`·localStorage `sidebar-view-mode`)·config.json 폴더 `isExpanded: true`·그 줄 `toBeInViewport`·잠깐 `data-revealed`, 보던 세션 그대로, 손으로 접은 워크스페이스도 다시 펼침, Tree 에도 항목, Folders 보기엔 항목 없음, 강조 중(1.6초 안)에 List 로 가면 강조가 버려져 나중에 Folders 로 와도 다시 스크롤·강조하지 않음(r2 — MutationObserver 로 셈). 창 높이 520 이라 줄이 스크롤돼야 보인다. `T198_SHOTS=<dir>`·`T198_LABEL` 이면 메뉴·이동 뒤 캡처. 옛 코드엔 항목이 없어 실패
  - T200 스레드 칸(fb-1128) — fork 를 누르면 알림에 fork 말 없이 thread · 새 세션 이름 `<이름> · thread` · 칸 머리는 꼬리 뗀 이름(툴팁·고치기는 전체 이름)(8d1fe130) · 1280 에서 Chat 본문과 칸 사이 틈 ≥ 8px, 크기 손잡이는 그 틈 안(bda9e39b) · 인용은 스레드 대화 `chat-scroll` 의 첫 항목 — 답 셋(TABLE) 뒤 끝까지 내리면 화면 밖, 칸 머리(이름·✕)는 남음(271a1e32) · 390 은 겹침 칸이 창 안. `T200_SHOTS`·`T200_LABEL`. 옛 코드에서 실패(알림 「Forked into «… · fork»」)
  - T201 스레드 안 스레드 없음(fb-1128 12bf830d) — 시드한 답 스레드(anchor 있는 `opened`)를 세션으로 열면 답 아래 `chat-fork`·`chat-thread-chip` 0개, 부모는 둘 다 있고 anchor 없는 `opened` 세션은 `chat-fork` 있음(판정 `threadSessionIds` — Autocron 숨김 세션은 아님, 폰은 세션 목록의 `thread` 표시). 옛 코드에서 실패(스레드에 Reply in thread 1개)
  - T202 Stop 뒤 되돌아온 프롬프트(fb-1128 f49af50a, r2 사람 11-29 「아예 숨겨야할듯」) — 유닛: `returnedPromptTurns`(마지막 사람 턴이 되돌린 글과 같고 답이 없을 때만, 뒤의 `[Request interrupted by user]` 표지도 함께 · 공백 무시 · 답 뒤 멈춤·옛 같은 글·다른 글은 아님) · `stoppedPromptTurns`(답 없이 다음 프롬프트가 온 사람 턴과 그 표지 · 답이 조금이라도 왔거나 마지막 턴·`/명령`·API 말·사이에 알림·압축이 있으면 아님). 앱: chat-mock `--restore-on-esc`(표지 있음)·`--quiet-stop`(표지 없음) 둘 다 Stop → 입력칸에 글·그 턴은 말풍선도 줄도 없음 → 그대로 다시 보내도 말풍선 하나(새 턴)·다음 말 뒤에도 하나 · `--wrap-box`(2.1.332 실측: 긴 글은 다음 줄 두 칸 들여 감기고 Ctrl+U 는 그 줄만 지움) 두 줄 넘는 글 → 입력칸에 통째로·터미널 상자가 비어 다음 보내기가 감. 옛 코드에서 실패(r1 의 접힌 줄 · 여러 줄은 입력칸에 안 옴)
  - T203 API 가 친 말(fb-1128 efa3932b) — 유닛: `markApiTurns`(보낸 뒤 처음 같은 글의 사람 턴 하나 · 앞선 같은 글·두 번째 사람 「ok」는 사람 것 · 일하는 중 늦게 기록돼도 6시간 안 · 공백 무시 · 시계 10초 · 같은 글 두 번은 두 턴 · 보낸 세션 이름은 지금 이름, 닫혔으면 보낼 때 이름) · `ApiInputLog`(파일에 글 없음·0600·재시작·세션당 200·forget·prune). 앱: chat-mock 에 터미널로 친 말 · `X-Caller-Session` 으로 `/v1/sessions/:id/input` · Chat 보내기 → API 말에만 「From <세션>」, 그 말과 답 턴만 흐림(`data-other-session`·opacity < 0.7, 사람 턴·답은 1), Mine 켜면 API 말·답 숨김·사람 말 둘 남음, Settings › Chat 「Messages from other sessions」 Hide → 그 말·답이 사라지고 config.json `chat.otherSessionMessages: 'hide'`, `api-inputs.json` 에 글 없음 · 유닛 `apiReplyTurns`(다음 사람 프롬프트 전까지 알림 포함). 폰 `/me` 전달은 T210. 옛 코드에서 실패(표지 없음)
  - T205 입력칸 `@` 세션 파랗게(a9ed0f1c) — 유닛: `composerPieces` 가 `<이름> (climanager://session/<8자>)` 를 한 조각으로(앱이 아는 세션이면 이름까지 — `mentionNameFor` 는 `sessionMentionText` 와 같은 이름, 모르면 링크만), 스킬 조각(T96 규칙)과 함께·이름 속 `/eli5` 는 세션 조각·이름 속 링크 모양은 겹치지 않고 한 조각, 조각을 이으면 원문, 괄호 없음·긴 낱말·짧은 ref 는 아님. 앱: chat-mock 세션에서 `@` 로 고르면 한 파란 조각(`data-kind="session"`, rgb(147,197,253))·입력칸 글자 투명·그림 칸이 입력칸과 같은 글꼴·폭·높이·스크롤, 둘째 줄·여러 줄로 감긴 글에서도, 앱이 모르는 링크는 링크만, 없으면 원래 색. `T205_SHOTS`·`T205_LABEL`. 옛 코드에서 실패(조각 없음)
  - T206 모델 칩 Effort(b50ec326) — chat-mock Claude(`/effort <level>` → 「Set effort level to … (saved as your default for new sessions)」 기록·`EFFORT:`): 칩의 `· high` 를 누르면 메뉴가 Effort 묶음(low·medium·high·xhigh·max, 지금 값 ✓·포커스)으로, 고르면 「Also changes the default」 확인(Claude Code 2.1.332 는 `/effort` 를 settings.json 에 저장 — 팀장 확인) → Cancel 은 아무것도 안 침 → OK 는 `ANSWER[2]: /effort xhigh`·칩 `· xhigh` · 일하는 중이면 `/model` 처럼 턴 끝까지 기다렸다 감, max 는 확인이 「This session only」(2.1.332 의 저장 판정 `Oet` 은 low~xhigh 만 — 바이너리 strings 로 확인) · 질문 중이면 「Not sent」 · Codex 는 Effort 묶음이 안내 글뿐이고 위 「Change model or effort…」 피커 줄 하나로 감(포커스도 그 줄). `T206_SHOTS`·`T206_LABEL`. 옛 코드에서 실패
  - T207 헤더 버튼(d5efaf86) — 유닛: `headerButtonShown`·`withHeaderButton`(옛 저장값은 전부 보임 · Source Control 은 `showSourceControl` · 두 번 숨겨도 하나 · 깨진 값은 전부 보임). 앱: 헤더 Terminal | Chat 이 글자 없이 아이콘만(aria-label·툴팁 「Terminal (⌘⇧M)」), Settings › Sidebar 「Header buttons」 스위치 10개(`HEADER_BUTTONS` — 0016 의 Plugin panels 포함, Settings 없음, 전부 켬) → Related·Checklists 끄고 Save → 헤더에서 사라짐·config.json `hiddenHeaderButtons` · ⌘⇧L 은 Related 창을, ⌘⇧J 는 체크리스트 패널을 여전히 엶(패널은 창 안) · 다시 켜면 돌아옴. `T207_SHOTS`·`T207_LABEL`. 옛 코드에서 실패(토글에 글자)
  - T208 설정 검색(74c893e6) — 유닛: `searchSettings`(낱말 모두·대소문자 무시·낱말 앞부분 — 「tree」 는 Show Session Tree 만, 「worktree」 는 Sidebar·Git). 앱: ⌘F → 검색칸(한글 입력기의 `key 'ㄹ'`·`code 'KeyF'` 도) · 「dictation」 → Chat 칸만·그 아래 「Keep dictation log」 → Enter → Chat 이 열리고 그 설정이 스크롤돼 보이고 강조(`data-settings-found`) · 「tree」 → Sidebar, 누르면 Show Session Tree · 없는 글 → 「No settings match」 · Esc → 비우고 묶음 넷 그대로 · `settingsIndex.ts` 의 모든 제목이 그 칸에 실제로 그려지는지 · 단축키(fb-1201 16b8be39 r2 — 유닛: 모든 `SHORTCUT_LABELS` 가 `searchShortcuts` 로 찾히고 `action` 을 싣음, 설명·묶음으로도, `searchSettings` 에는 안 나옴(「memo」·「finder」 → 설정 칸 0) / 앱: 「finder」 → 칸 버튼 없이 「Shortcuts」 묶음 첫 줄 Reveal in Finder `⌘⇧O` → Enter → Keyboard 칸 그 줄 강조, 「memo」 → 묶음 +N more → 바꾼 키 `⌘⇧U`·기본 `⌘J` → Copy Memo Page, 「tab」 → Sidebar 칸 뒤에 Shortcuts·Enter 는 설정 쪽, 「close other」 → `Not set` → Keyboard 에서 ⌘⇧Y 녹음(저장 전) → 검색 줄이 `⌘⇧Y`. HEAD 089f6ec 에서 실패). `T208_SHOTS`·`T208_LABEL`. 옛 코드에서 실패(검색칸 없음)
  - T209 HTML 문서 확대(5c6ddf8f) — 유닛: `nextDocZoom`(브라우저 단계·양 끝·⌘0). 앱: 미리보기 문서 안을 누르고 ⌘+ 두 번(main 을 거치게 `webContents.sendInputEvent`, T54 방식) → iframe `data-zoom=1.25`·「125%」·그린 폭 ÷ 배치 폭 1.25·문서 `innerWidth` 0.8배·창 밖으로 안 넘침·포커스 그대로 → ⌘0 → 1 → Side by side 칸 안 ⌘- → 0.9 → 터미널 글꼴 그대로(`__termDebug.fontSize`) → 문서 밖(터미널)이면 ⌘+ 가 다시 터미널 글꼴. Playwright 의 프레임 안 요소 박스는 부모 transform 을 안 세서 iframe 요소로 잰다. `sendInputEvent` 는 포커스와 상관없이 main 을 타므로 실제 키보드의 iframe 포커스 경로는 따로 확인. `T209_SHOTS`·`T209_LABEL`. 옛 코드에서 실패
  - T210 폰 짝 2회차(phone-parity-1128, 61f92f7c) — 유닛: 오래 걸린 턴이 API 오류로 끝나도 폰 안 알림은 「finished」(`dropletFor`, 푸시와 같음). 앱(터치 390·주인 머리말, 사이드바 상태 점 설정은 끔): T164 모양의 연결 끊김 기록을 단 chat-mock 세션이 폰 목록에서 `data-state=error`·빨간 점(rgb(239,68,68))·「Turn failed」·오류 글, `/api/phone/sessions` 에도 `error` · Mac `chat.foldWork: false` → `/me` `foldWork: false`(`chat.otherSessionMessages: 'hide'` → `otherSessionMessages: 'hide'` — fb-1128 efa3932b r2) · 줄 ⋯ 「Rename · Copy Session ID · End session」 → 시스템 클립보드에 그 세션 전체 id(시험 뒤 복원)·「Copied」 뒤 메뉴가 저절로 닫힘 · 폰 Chat 에서 `/config` → 모의 `PANEL: /config`·Terminal 로·`chat-peek-bar` 가 390 안 → Back to Chat → Chat·띠 없음 → 다시 보내고 Keep Terminal → 띠만 사라짐. `T210_SHOTS`·`T210_LABEL`. 옛 코드에서 실패
  - T211 폰 Chat #214 r2(fb-1128 f49af50a · efa3932b) — 앱 + 터치 폰(CDP 390·주인 머리말): 이벤트 팀장 세션이 `X-Caller-Session` 으로 보낸 말이 폰 Chat 에 「From <세션>」·그 말과 답 턴이 흐림(`data-other-session`·opacity < 0.7) · 폰에서 보내고 Stop(chat-mock `--restore-on-esc --quiet-stop`) → 폰 입력칸에 그 글·그 턴은 말풍선도 줄도 없음. `T211_SHOTS`·`T211_LABEL`
  - T212 폰 agy·OpenCode Chat(phone-parity-1128) — 유닛: `chatAgentOf` 네 에이전트·비에이전트 판정 · `endWarning`·`sendOutcome`·`dropletFor` 가 agy/OpenCode 를 처리. 앱 + 터치 폰(CDP 390·주인 머리말, `agy-mock` + `opencode-mock`): `/api/phone/sessions` `agent: 'agy'`·`'opencode'` · `/` 명령 빈 배열 · 각 줄이 Chat 탭(`phone-lens-chat`)으로 열리고 시드 턴·읽기만 모델 칩 표시·보내기 → 모의 `ANSWER[3]` 표시 · `chat-fork` 0개·`/fork` 거절 · agy `ASK` 는 질문 카드 없이 「asking a question」 거절. `origin/main` 에서 실패 확인
  - T215 fb-1129 유닛 — Electron 없이. `cpuUsageBetween`(두 `os.cpus()` 읽기 → 전체·코어별, 기대값은 「바쁨 = 1 − idle 몫」으로 따로 계산한 무작위 카운터 4벌 · 한 코어만 100% · 안 움직인 카운터 0% · 뒷걸음 음수 없음 · 코어 수가 달라지면 null) · `parsePerfLevels`/`describeCores`(「10 cores (4 P + 6 E)」, Intel·한 줄·합이 안 맞으면 그냥 코어 수) · 헤더 AI 표 `aiBadge` 만 처음 숨김(다른 버튼은 켬)·`showAiBadge` 가 자기 키 · `searchSessions` 가 ⌘⇧S 이고 다른 기본 키와 안 겹침·이미 그 키를 쓰는 사람은 기본값이 비켜 줌. 옛 코드에서 6건 실패
  - T216 fb-1129 스레드 칸 — 메모 버튼이 스레드 카드 윗 테두리를 가로지르지 않고(카드 안 제목 줄, 닫기 버튼과 안 겹침, 1280·900) 카드를 닫으면 8px 자리로 돌아오는지(`transition-all` 200ms 라 poll) · 에이전트가 없는 자식(셸)의 스레드 칸이 「Starting the session…」(`chat-thread-starting`)이고 `chat-thread-empty` 는 아직 없음. 옛 코드: 메모 y = 카드 y(109) · 「No replies yet」. `T216_SHOTS`·`T216_LABEL`
  - T217 fb-1129 화면 — 헤더 로봇이 기본 숨김이고 Settings › Sidebar › Header buttons 「AI mark」로 켜면 `config.json` `showAiBadge` 로 · 파일 미리보기 창 크기 조절(모서리·가장자리 손잡이 8개, 중앙 배치라 양쪽이 같이 움직임, 창 밖 한계·최소 420×240, 손을 backdrop 위에서 놓아도 안 닫힘, localStorage `file-preview-size`, 닫았다 열어도 유지, 가장자리 더블클릭으로 초기화) · System Monitor 코어 막대 수 = `os.cpus().length`·글 = 이 Mac 의 sysctl 로 만든 기대값 · 설정 검색칸 placeholder 에 ⌘F · 사이드바 검색 버튼 툴팁 ⌘⇧S·키로 열기·다시 누르면 입력칸 포커스·닫힌 사이드바에서도 열림 · 탭 메뉴·사이드바 세션 메뉴에 사람이 바꾼 키(⌘⇧U)가 보임. `T217_SHOTS`·`T217_LABEL`. 옛 코드에서 4건 모두 실패(앞부분 확인은 soft 로 끝까지 돌아 before 캡처를 남김)
  - T170 Chat `@` 세션 태그(89755e23) — 유닛(`t170-session-mentions-unit`): `sessionMentionsFor` 순서(Below 트리 순 → Beside → Above → Also related → 나머지 최근 본 순)·자기 자신·답 스레드 제외·낱말 모두 거름(세션·작업 영역 이름)·상한 8·`sessionMentionText`(줄바꿈·연속 공백은 공백 하나, 60자 넘으면 …). 앱(`t170-session-mentions`): chat-mock + 시드 관계로 `@` 메뉴의 「Sessions」 묶음이 파일 위·Below 둘 먼저·자기 자신 없음, `@글자`·작업 영역 이름 거름, Enter 가 입력칸에 `이름 (climanager://session/<8자>) ` 만 넣고 보내지 않음, 보낸 `ANSWER[n]` 에 링크 그대로·말풍선이 세션 링크. 세션 목록은 App 이 `utils/sessionMentions.ts` 모듈 저장소에 넣고 `ChatTransport.listSessionMentions`(선택 — 폰은 아직 없음)가 읽는다. `T170_SHOTS`·`T170_LABEL`
  - T171 템플릿별 새 세션 기본 보기(fbe10f54) — 유닛(`t171-open-in-chat-unit`): `applyOpenInChat` 이 표시된 세션을 한 번만 Chat 으로, 표시 없는 세션은 그대로, 사람이 Terminal 로 돌린 뒤 다시 불러도 유지, 없어진 세션은 기록에서 빠짐. 앱(`t171-template-open-in`): Settings › Templates 편집 창 「Open in」(기본 Terminal, Chat 만 `openIn: 'chat'` 로 저장) → 폴더 메뉴·⌘T 번호·Control API `template` 로 연 새 세션이 Chat(`TerminalSession.openInChat` 힌트 — 한 번 적용하면 main(`clear-open-in-chat`)이 저장된 세션에서 지움, 명령이 claude/codex(별칭 포함)가 아닌 템플릿은 처음부터 힌트 없음(`templateOpensInChat`), 막 뜬 에이전트는 「No conversation yet」), 다른 템플릿·먼저 있던 세션은 Terminal 그대로, 사람이 고른 Terminal 이 이기고 재시작(렌더러 저장소를 지운 채)해도 config.json 에 힌트가 없어 Chat 으로 안 돌아간다. `T171_SHOTS`·`T171_LABEL`
  - T173 폰 폴더 접기(fb-1125 b61af757) — 유닛: `listLines(data, folded)` 가 접힌 부분의 줄·고정 구분선을 숨기고 머리글+개수는 남김, 「No folder」 = `none`, 없는 폴더 id 는 무시, 검색은 접기 무관. 앱(터치 390·배율 3·주인 머리말): 머리글 탭(44px 이상) → `data-state=collapsed`·줄 사라짐·개수 `(n)` 유지(CSS `::after` — 머리글 글은 그대로), 새로 고침 뒤 유지(localStorage `phone-session-folders-collapsed`), 검색은 접힌 폴더 세션도 찾음, 다시 탭 → 펴짐. `T173_SHOTS`·`T173_LABEL`·`T173_BEFORE=1`. 옛 코드에서 실패
  - T174 인박스 정리(fb-1125 5b1198ba) — 유닛: `InboxStore.clearRead` 가 읽은 것만 지우고 안 읽은 것은 남김·한 번 쓰고 한 번 알림·읽은 게 없으면 안 씀. 앱: 시드한 인박스(안 읽은 2·읽은 4)의 팝오버가 안 읽은 것 먼저, 읽은 것은 「Read (n)」 접힘(`inbox-read-toggle`) → 펼침, 줄 ✓ 가 그 줄을 Read 로 옮김, 「Clear read」(`inbox-clear-read`) → config.json `inbox` 에 안 읽은 것만·종 숫자·Dock 배지 그대로, 안 읽은 게 0 이면 접힌 줄이 빈 상태 문구 위, 제보 핀의 CSS 선택자가 사이드바 종 svg 인지 DOM 으로 확인. T52 는 읽은 줄이 Read 안으로 간다는 것만 고침. `T174_SHOTS`·`T174_LABEL`·`T174_BEFORE=1`
  - T175 문서 닫을 때 확인(fb-1125 ec4c1682) — 유닛: 다리 스크립트를 가짜 페이지에 돌려 사람이 친 입력 뒤 `dirty`, `copy` 이벤트·`clipboard.writeText` 뒤 clean, 로딩 중 스크립트의 가짜 입력(`isTrusted` 아님)·storage 쓰기는 무반응, 버튼·체크박스는 제외, contenteditable 은 포함, ASCII·닫는 script 태그 없음. 앱: 미리보기 ×·창 Esc·문서 안 링크·Side by side 와 분할 칸 ×(`doc-pane-close`)가 안 복사한 글이 있으면 앱 안 확인(`html-doc-leave-confirm`, Keep open 기본 포커스·Esc=유지·Close anyway), 복사(execCommand·writeText) 뒤·안 건드린 페이지·로딩 중 채운 페이지는 바로 닫힘. Preview → Source 전환(창·분할 칸, 「Switch anyway」)과 사이드바 클릭이 활성 문서 칸을 대체할 때(`useDocPanes.guardLeave`)도 같은 확인. 폰(0011)·Source 보기는 대상 아님. `T175_SHOTS`
  - T193 OpenCode 화면 유닛 — 실제 opencode 1.18.15 화면 사본(`fixtures/opencode`, 2026-11-27 임시 데이터 폴더에서 녹화 · Big Pickle · 폴더 이름 바꿈, `.ansi` 는 색 포함): 작업 중·`esc again to interrupt`·재시도 줄은 busy·질문 아님, 대기·친 글·답·중단 화면은 아무것도 아님, 질문 패널은 질문 줄 「Which colour do you prefer?」·입력칸 없음, 권한(herdr 규칙, 녹화 안 됨)은 대기, 입력칸의 회색 안내 글은 친 글 아님(색 · 글 둘 다)·친 글은 친 글, `┃` 토스트는 입력칸 아님, 터미널 제목 보관
  - T194 OpenCode 대화·세션 유닛 — 실제 1.18.15 저장소 행(`opencode-1.18.15-session.json`)으로 세 턴·도구·질문 도구·Esc 중단(오류 아님)·모델, `synthetic` 글 빠짐·compaction 은 요약 한 번, 서명이 같으면 다시 안 읽고 제자리 고친 행은 다시 읽음, 리더(없는 저장소는 파일을 안 만듦·불완전한 2.x 스키마·없는 세션), 하위 세션은 후보 아님 · 명령 줄(대화형 판정·`--session`·재시작 명령에서 세션·첫 말·폴더 빼기·저장 명령 검사)·`ps etime`·`lsof -Ffn`(녹화 모양) · 동기화(가짜 ps·lsof·제목: 제목+폴더면 한 번 묶음, 홈 화면·제목 없음·다른 폴더는 안 묶음, `--session` 은 저장소에 있을 때만, 같은 제목 둘은 시작 뒤 쓴 쪽 아니면 안 묶음, 한 세션을 두 터미널에 안 묶음, 조용하면 ps·lsof 안 돎). ovis 원본 시험은 T80 `ovis-port/opencode.ts`(1.x 블록 6 · 저장 경로 · 제목 통과, 페이징·2.x·herdr·홈 화면은 근거 단 fixme)
  - T195 OpenCode 앱 — `scripts/mock-cli/opencode-mock.cjs`(1.18.15 화면 + 1.x SQLite 저장소 + `OC | …` 제목)를 PATH 의 `opencode` 로: 저장된 세션이 재시작에 `opencode -m … --session <id>`, Chat 에 턴·접힌 도구(`ls -la`)·「OpenCode」·읽기만 모델 칩·fork 없음, Chat 보내기(빈 입력칸 안내 글에 안 막힘) → 작업 중 → 답, Stop → Esc 두 번 → `interrupted`, 질문은 카드 없이 보내기가 「asking a question」으로 막힘, 맨 셸에서 친 `opencode` 는 홈 화면 동안 안 묶이고 첫 답 뒤 `cliToolName: opencode`·새 id·`cliCommand: opencode`. `T195_SHOTS`·`T195_LABEL`
  - T196 실제 OpenCode — `REAL_OPENCODE=1`로 실행. 기본 무료 모델 `opencode/big-pickle`(`REAL_OPENCODE_MODEL`로 변경). 별도 XDG 폴더에 로그인 파일만 0600으로 복사하고 2.x는 인라인 모델 설정과 `--standalone`으로 실행한다. 첫 답으로 세션 연결·Chat 보내기·Stop(v2는 `idle_outcome`)·재시작한 TUI와 Chat에서 같은 답 확인. 원본 저장소나 배경 서비스에 연결하지 않는다.
  - T220–T223 OpenCode 2.4.3 — T220 실제 화면 7종(홈·타이핑·답·질문·작업·Esc 한 번·중단)과 입력 안내 문구 회귀, T221 공유 서비스와 `serve --stdio` 자식의 저장소 선택 및 실행 옵션, T222 합성 v1·v2 행의 턴·도구·모델·캐시 갱신, T223 v2 모의 TUI의 앱 연결·보내기·중단·재시작. T212의 폰 Chat은 v2 모의 저장소로 읽기와 보내기를 확인한다.
  - T218 플러그인 유닛(0016) — Electron 없이. 매니페스트(폴더 밖·숨김 경로·종류 거절, origin 은 https 또는 이 Mac 의 http, 앱 판 범위)·GitHub 표기·서버 프로세스(한 줄 JSON 왕복·오류·시간 초과·stderr 로그·일부러 멈춤은 재시작 아님)·`RestartBudget`(가짜 시계, 1분 3번)·설치(폴더 그 자리·같은 id 거절 / 로컬 저장소 clone → 커밋 고정·`.git` 없음·취소·실패는 staging 비움·업데이트 diff·id 바뀐 커밋 거절)·매니저(전역 끔이면 아무것도 안 돎, `@` 묶음 설치 순·느린 플러그인 빠짐, 크래시 4번 → 꺼짐·이유·로그, 앱 판 부족·매니페스트 없음, 제거는 폴더 유지)·패널 스킴(CSP·다리 위치·숨김/링크/`..` 404·토큰 잊기)
  - T219 플러그인 앱(0016) — 기본 끔·설치 0 → 폴더 설치(main 폴더 창 대체 → 확인 창 경고·파일 → Cancel 은 아무것도 안 남김 → Install) → 전역 끔이면 서버 프로세스 0(`ps`) → 켜면 1 · GitHub(`CLIMANAGER_TEST_PLUGIN_GIT_BASE` 로컬 저장소: 고정 경고·network 경고 → `plugins/<id>/<commit>`·`.git` 없음·staging 비움 → 새 커밋 diff → Update → pin 이동·옛 사본 지움 → Up to date) · Chat `@re` 에서 Sessions → Todos → GH Todos → Files 순, 줄을 고르면 그 글만 입력칸(보내지 않음) · 헤더 🧩 → 분할 칸 → 칸이 다리로 3개 그림·`parent.api` 막힘·origin null·sandbox 속성, 분할에서도 버튼 남음, 칸 안에서 다른 플러그인 이름을 적은 메시지도 자기 플러그인만 · GitHub 칸 미리보기(빈 칸 없음·`github.com.evil.io` 거절 문구·`/tree/feature/panel` → ref·링크 → repo·default branch) · 분할 보기에서 🧩 메뉴가 칸 위(`elementFromPoint`) · 칸의 탭 버튼 → 칸이 빠지고 탭(`data-page-tab` active, 세션 탭 active 없음)·탭 화면이 세션 영역 가운데 맨 위(Chat 위)·같은 할 일·origin null·sandbox·새 창 없음, 탭 프레임이 `climanager-doc:`·https 로 못 나감(메인 창 가드 뺀 빌드에서 실패), Reload, 세션 탭을 누르면 탭 화면 숨고 터미널 상자 크기 그대로, 메뉴 줄은 같은 탭(탭 1개), ⌘W 는 탭만 닫고 세션 그대로, 프레임 포커스로 메뉴 Close 를 부르면 탭·분할 칸만 닫히고 창 그대로(`role: 'close'` 로 되돌린 빌드에서 실패), 탭이 앞일 때 ⌘K 가 가려진 세션 스크롤백을 안 지움(막기 뺀 빌드에서 실패), 탭 화면이 앞일 때 가려진 세션 입력칸에 포커스를 주면 탭 화면으로 돌아옴(가드 뺀 빌드에서 실패), 새 세션이 뜨면 탭 화면이 뒤로(숨김 뺀 빌드에서 실패), 플러그인 자기 헤더 버튼(gh-todos 는 없음) → 탭 · Settings 스위치 끄고 Save → 버튼 사라짐·`plugin:hello-todos` 저장·탭 그대로 → 다시 켬, 플러그인 끄면 탭 닫힘 · Restart(fb-1201 1b25118b — 폴더 플러그인 server.js 를 고치면 Reload 는 옛 글, Restart 는 새 글·새 PID, 분할 칸 Restart 도) · 크래시 4번 → Settings 「Stopped」·이유·로그·저장 enabled false · 끄면 프로세스 0·버튼 없음. `T219_SHOTS=<폴더>` 면 캡처
  - T224 fb-1201 Chat — 110쌍(220턴, 처음 200턴만 읽힘) 기록 + 3번째 답에 걸린 스레드: ⌘↑/⌘↓ 가 빈 입력칸에서 맨 위·맨 아래로, 캐럿 뒤 글이 있으면 입력칸 몫(스크롤 그대로·캐럿 끝으로), ↓ 버튼 툴팁 「(⌘↓)」 · ⌘F 찾기 막대(1 / 2 · Enter·⇧Enter · `CSS.highlights` 2칸 · 「shown turns」 · 없음 「No match」 · Esc 는 칠 지우고 입력칸으로), 막대를 연 채 위로 스크롤하고 터미널로 새 턴을 넣어도 화면이 결과로 끌려가지 않음 · Mine 에서 끌어 선택은 그대로, 말풍선 클릭은 Mine 끄고 그 말로(강조·바로 아래 답) · Threads 줄 인용 → 부모 Chat + 스레드 칸, 창 밖 답을 더 읽어 강조·화면 안, 칸이 열린 채 인용을 다시 누르면 바로 다시 그 답으로, 줄 자체는 스레드를 세션으로. `T224_SHOTS`·`T224_LABEL`. origin/main 에서 두 시험 실패, 5bacd71 에서 「끌려감」·「두 번째 누름」 실패 · r3(독립 리뷰): 유닛 — 찾기 막대 둘이 강조를 함께 칠하고 하나가 닫혀도 다른 쪽은 남음(`paintFindMatches`) / 앱 — 막대 안 ⌘↓ 는 Chat 몫(다음 일치로 안 감), 0건 뒤 나중에 온 일치로 끌려가지 않음, 사이드바 검색칸에서 ⌘F 는 막대를 안 띄움 (740a79d 에서 실패)
  - `loop-counter.spec.ts` — Electron 없이 도는 순수 유닛
- **실행**: `pnpm build && pnpm test:term` (빌드된 `out/`을 구동하므로 빌드 필수)
  - 범위·옵션 지정은 `pnpm exec playwright test tests/terminal/<spec>.spec.ts --workers=1`로 한다.
    `pnpm test:term -- ... --grep ...`의 `--` 뒤는 이 환경에서 파일 패턴으로 읽혀 범위가 넓어질 수 있다.
  - **새 클론·워크트리에서는 먼저 `pnpm exec electron-builder install-app-deps`**. `pnpm install`이
    깔아주는 node-pty는 Node ABI용이라 Electron이 못 읽는다(`Cannot find module
    '../build/Debug/pty.node'`로 모든 앱 구동 테스트가 죽는다). postinstall 스크립트는 이 경우를
    덮지 못하고 SKIP 로그만 남긴다 — [`docs/backlog.md`](docs/backlog.md) 참고.
- **Headless 기본**: 테스트 창은 화면에 표시되지 않음 (`CLIMANGER_TEST_HEADLESS=1` 자동 설정, hidden window + backgroundThrottling 해제). 눈으로 보면서 디버깅하려면 `CLIMANGER_TEST_HEADED=1 pnpm test:term`
- **언어**: `CLIMANGER_TEST_LANG=ko-KR` 이면 앱 창을 그 언어로 띄운다(Playwright `locale` — `LANG`·`--lang`·`-AppleLanguages` 로는 안 바뀐다, 11-11 실측). 시각·숫자 문구를 검사하는 시험은 기대값을 창 안 `toLocale*` 로 만들고 이 값으로 한 번 더 돌린다(T122 가 v1.32 사전 점검에서 「오전 12:29」로 실패)
- **격리**: `CLIMANGER_TEST_USERDATA`로 userData를 임시 디렉토리로 분리 — 실사용 설정을 건드리지 않음
  - 에이전트 통합은 추가로 `CLIMANAGER_HOME`(훅 스풀)·`CODEX_HOME`(사용량)·`HOME`(T8)까지 임시 디렉토리로 돌린다.
  - `hookIntegrationAllowed()`가 테스트 모드에선 설치 자체를 거부하므로 실제 `~/.claude`·`~/.codex`는 절대 수정되지 않는다.
  - **Electron의 `userData`는 `$HOME`을 따르지 않는다**(OS API로 해석). 반면 `os.homedir()`는
    따른다. 그래서 앱 저장소 격리는 `CLIMANGER_TEST_USERDATA`, 설정 파일 격리는 `$HOME`으로
    **각각** 해야 한다. 둘 다 필요한 UI 왕복 테스트(T11)는 `CLIMANAGER_ALLOW_HOOK_INSTALL=1`로
    설치 가드를 되돌린다 — 반드시 가짜 `$HOME`과 함께 쓸 것.
- **계측**: `CLIMANGER_TERM_DEBUG=1`일 때만 `window.__termDebug` 활성화 (`src/renderer/src/utils/terminalDebug.ts`)
- **Mock CLI**: `scripts/mock-cli/`
  - `claude-mock.cjs`: Claude Code 렌더링 패턴 모사 생성기 (fps/히스토리/풀클리어 파라미터)
  - `record-claude.cjs`: 실제 CLI 세션을 pty로 구동·녹화 (`ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron`으로 실행, `--resize-test`로 SIGWINCH 리페인트 캡처)
  - `replay.cjs`: 녹화본(JSONL)을 타이밍대로 재생 — 토큰 소모 없이 실제 바이트 스트림 재현
  - `analyze-recording.cjs`: 녹화본의 ANSI 시퀀스 통계
- **메트릭 비교**: `METRICS_LABEL=<label> pnpm test:term` → `tests/terminal/results/<label>/*.json`

## 문제 해결 접근 방식

- 문제가 보고되면 **바로 코드 수정하지 않는다**
- **ultrathink**를 사용해 깊이 분석한다:
  1. 현재 코드가 어떻게 동작하는지
  2. 왜 문제가 발생하는지 (근본 원인)
  3. 관련된 코드 흐름 전체 파악
  4. 어떤 부분이 영향받는지 (사이드 이펙트)
- 분석 완료 후 수정 방안을 제안하고 **컨펌을 받은 뒤** 코드 수정

## Development Guidelines

### Language Policy

- **Code & UI**: All code, variable names, comments, UI text, error messages, and logs MUST be written in **English**
- **Explanations**: When explaining code or providing guidance, use **Korean** for clarity
- **Documentation**: This CLAUDE.md uses Korean for descriptions, but actual code should remain in English

### 코드 작성 시 주의사항

1. **컴포넌트 크기**: 단일 컴포넌트는 300줄 이하로 유지
2. **커스텀 훅 활용**: 복잡한 로직은 커스텀 훅으로 분리
3. **타입 안전성**: 모든 props와 상태에 명시적 타입 지정
4. **재사용성**: 중복 코드는 유틸리티 함수나 공통 컴포넌트로 추출
5. **주석**: 복잡한 로직에는 JSDoc 주석 추가

### Developer Tools

**Settings > Developer 카테고리 (현재 비활성화)**
- Settings.tsx에서 주석 처리됨(`categoryGroups` 의 Editor 묶음 안)
- 필요시 주석 해제하여 활성화:
  ```typescript
  // Developer tools - uncomment to enable
  { id: 'developer', label: 'Developer', icon: <Bug size={16} /> },
  ```

### Git Workflow

1. Feature 브랜치 생성
2. 개발 완료 후 `pnpm build`로 빌드 테스트
3. `pnpm typecheck`로 타입 검증
4. Commit & Push
5. Pull Request 생성

### 디버깅

- **Main Process**: `console.log`는 터미널에 출력
- **Renderer Process**: Chrome DevTools 사용 (F12)
- **IPC 통신**: Main/Renderer 양쪽에서 로그 확인

## Future Improvements

- [ ] Windows/Linux 포트 모니터링 지원
- [ ] 터미널 세션 북마크 기능
- [ ] Worktree 자동 클린업 (병합된 브랜치 자동 삭제)
- [ ] GitHub PR 리뷰 기능
- [ ] 터미널 테마 커스터마이징
- [ ] 다중 창 지원
- [ ] 세션 그룹화 및 태그 기능
