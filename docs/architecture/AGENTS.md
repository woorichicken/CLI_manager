---
description: When changing IPC, storage, or a subsystem and you need the current contract
authority: Feature inventory, data flow, session lifecycle, storage schema, and the IPC channel list
status: active
owner: maintainer
last-reviewed: 2026-12-28
---

# Architecture Reference

Detail that is needed when working **inside** a subsystem, split out of the root
[`AGENTS.md`](../../AGENTS.md) so that file stays loadable every session. Invariants and safety
rules stay in the root; this file is the inventory.


## Bot webhooks

Settings › Bots → preload `getBotWebhooks` / `changeBotWebhooks` → IPC `bot-webhooks-get` / `bot-webhooks-change` → `BotWebhooks` in main. The `bot-webhooks-changed` event signals a fresh read without sending secrets. The listener uses its own private directory under userData. See the [decision](../decisions/0031-bot-webhooks.md) and [REST and MCP contract](control-api.md#bot-webhooks).

## Key Features

#### 1. Workspace Management
- 폴더를 워크스페이스로 추가하고 여러 터미널 세션 관리
- 각 워크스페이스는 독립적인 세션 목록 보유
- Turning off Show Home Workspace keeps Home until its last session closes, including the initial Main shell. While Home has sessions, Settings keeps the custom path editable and startup still checks it. Undo restores the session in the same workspace. T1782 · T1952
- 워크스페이스별 Git 브랜치 정보 표시
- 사이드바 헤더: 프로젝트 검색(이름·경로·사이드바 폴더명·워크트리 브랜치, Enter = 첫 결과의 첫 세션 열기, Esc = 닫기),
  전체 접기/복원(폴더 + 세션 목록. 세션은 종료하지 않는다)
- 우클릭 복사: 세션 — Copy Name / Copy Path(세션 시작 디렉토리) / Copy Session ID(Control API 가 쓰는 id),
  워크스페이스 — Copy Name / Copy Path, 워크트리 — Copy Branch / Copy Path

#### 2. Playground
- 임시 작업용 디렉토리 자동 생성 (Downloads 폴더에 timestamp 기반)
- 빠른 실험 및 테스트용 격리된 환경 제공

#### 3. Git Worktree Support (NEW)
- **Worktree를 별도 Workspace로 관리**
  - 부모 workspace 아래 트리 구조로 표시
  - 각 worktree workspace는 여러 터미널 세션 보유 가능
  - 독립적인 작업 환경 제공
- **자동 생성**: 브랜치명 입력 시 자동으로 worktree 생성 및 workspace 추가
- **자동 삭제**: 줄을 등록할 때의 작업 트리로 확인되면 `git worktree remove` 실행

#### 4. GitHub Integration (NEW)
- **Push to GitHub**: Worktree 브랜치를 GitHub로 직접 푸시
- **Create PR**: Pull Request 생성 (제목, 설명 입력 가능)
- **gh CLI 연동**: GitHub CLI를 통한 인증 및 작업 수행
- **Workflow Status**: GitHub Actions 워크플로우 상태 확인

#### 5. Port Monitoring
- 로컬 개발 서버 포트를 실시간 감지 및 표시 (macOS only)
- 포트 필터링 기능 (최소/최대 포트 설정)

#### 6. Session Persistence
- 모든 터미널 세션을 DOM에 유지하여 탭 전환 시에도 상태 보존
- `display: none` 방식으로 비활성 세션 숨김
- **히스토리는 main 프로세스에 있다** — 렌더러가 죽거나(자동 새로고침) 창을 다시 열어도 미러(`TerminalMirror`, 2000줄)에서
  다시 그리고, `ScrollbackStore` 가 30초마다 디스크에 저장해 강제종료 뒤에도 "Restored from previous session" 줄과 함께
  되살린다 ([`docs/decisions/0008`](../decisions/0008-terminal-history-lives-in-main.md)). 회귀는 `t29-scrollback-survival.spec.ts`

#### 7. Custom Terminal Templates
- 자주 사용하는 명령어를 템플릿으로 저장
- 아이콘, 이름, 설명, 명령어 커스터마이징
- 새 터미널 생성 시 템플릿 선택 가능

#### 8. Official Agent Integration (NEW)
- **공식 훅 기반 상태 감지** — 화면 추측(heuristic) 대신 CLI가 알려주는 이벤트를 사용
  - Claude Code: `SessionStart` / `UserPromptSubmit` / `Stop` / `PermissionRequest` / `Notification` / `SessionEnd`
  - Codex: `agent-turn-complete` (유일한 이벤트 — 턴 **시작**은 입력 가로채기로 보완)
- **Permission Inbox 신호**: 승인 대기 세션은 사이드바에서 앰버 펄스 + OS 알림
- **기존 heuristic은 fallback으로 유지** — 훅 미설치 세션은 이전과 동일하게 동작
- **화면으로 읽는 상태 점(hook 없이, 1.23.0)** — Settings › Sidebar 「Show Session Status」(기본 켬 — 2026-12-22 사람 결정 4e0e385f, 저장된 끔은 그대로 · `sessionStatusShown`). main 의 `SessionScreenStatusPoller` 가 1초마다 미러 화면을 읽어 작업 중(파란 점)·질문 대기(노란 점, 툴팁에 질문 줄)를 정한다. 켜져 있으면 위 두 방식의 사이드바 배지를 대신한다(hook 의 running·awaitingInput 은 판정에 그대로 들어간다). 작업 중도 질문도 아닌 Claude 세션은 대화 기록의 마지막 턴이 API 오류(`isApiErrorMessage` — 연결 끊김 `connection_failed` 등, 2.1.330 실측)로 끝났으면 빨간 점(`error`, 툴팁에 그 오류 글)이고 다음 턴(뒤에 `user` 기록)이 오면 꺼진다(fb-1123 3239a243, `transcript/apiError.ts` — 화면이 아니라 기록: 대화 글이 그 문장을 인용해도 오류로 안 읽게. 파일이 안 바뀌었으면 stat 하나). 인박스·자동 재시도·폰 점은 없다(폰 푸시의 「턴 끝남」은 그대로)

#### 9. Usage / Rate Limit Tracking (NEW)
- 제공자가 **직접 보고한 값** (추정 아님, `/usage`·`/status`와 일치)
  - Claude Code: statusLine payload의 `rate_limits.five_hour` / `.seven_day`
  - Codex: `~/.codex/sessions/**/rollout-*.jsonl`의 `rate_limits` — **주간 윈도우 기준**
- 임계값 알림(Settings › Agents)과 Control API `/v1/usage`는 계속 이 두 값을 쓴다.
- StatusBar를 누르거나 폰에서 Usage를 열면 main의 `UsageListReader`가 같은 목록을 준다. [사용량 플러그인](plugins.md#usage)이 없으면 막대는 앱 값만, 목록은 agent-swap에서 읽고 빠진 서비스는 앱 값으로 채운다. Claude 계정에 상태만 있으면 그 아래에 앱 수치를 붙인다.

#### 10. Diff Review (NEW)
- 헤더 Source Control 옆 버튼 → 중앙 모달
- worktree는 `baseBranch ← 현재 브랜치` 전체 비교 (merge-base 기준이라 **미커밋 변경도 포함**)
- untracked 파일도 표시 (에이전트가 만든 새 파일이 `git diff`에선 안 보이기 때문)
- 라인 선택(shift-click 범위) → 코멘트 → 대상 세션 터미널로 프롬프트 전송

#### 11. Session Memo
- 각 터미널 세션마다 독립적인 메모장 제공
- 터미널 우상단 아이콘 클릭으로 빠르게 열기/닫기
- 500ms 디바운스 자동 저장 (electron-store에 세션 데이터와 함께 저장)
- 메모가 있으면 아이콘이 노란색으로 변경되어 내용 존재를 표시
- Escape 키로 즉시 닫기
- 세션을 닫아도 메모는 남는다(2026-12-23 사람 결정, 그 전엔 함께 지워졌다) — `ClosedMemos` 가 닫는 모든 길(`onSessionForgotten`)에서 글 있는 쪽을 config.json `closedMemos` 로 옮긴다(최근 500개, 넘치면 오래된 것부터). 사람이 지울 때까지 남고, 다른 맥 세션이 같은 id 로 다시 보이면 메모도 돌아간다. 닫기 직전 0.5초 안에 친 글은 `update-session-memo` 가 늦게 와도 받는다
- 다른 맥에서 도는 세션(`remote.via: 'daemon'`)의 메모는 **그 맥의 것**이다(결정 0029, 2026-12-23) — `HostMemos` 가 10초 목록으로 받고 고치면 바로 보낸다. 안 닿으면 여기 두었다가 닿을 때 보내고, 양쪽이 고쳤으면 둘 다 남긴다. 세션의 `hostMemo` 가 그 상태이고 `HostMemoNote` 가 「Not on … yet」·「Can't reach …」·「too old」 한 줄을 그린다. `update-session-memo` 의 다섯째 인자 `seen` 은 창이 고치기 전에 보던 쪽들
- **Memos 탭**(`app:memos`, ⌘6 · View ▾ › Memos → · 메모 창의 네모 넷 버튼 · 접힌 사이드바 줄): 글 있는 모든 세션(스레드·숨긴 세션도)의 메모를 사이드바 순서로 카드 한 장씩 — 누르면 그 세션, 연필은 카드 안 편집, 휴지통은 두 번 눌러 지우기(열린 세션은 보이는 쪽만 — 한 쪽이면 메모, 닫힌 세션은 모든 쪽 · 다른 맥 세션은 아래 0029 길로 그 맥에서도), 복사는 보이는 쪽, ⌘F 는 모든 쪽·세션·폴더 이름. 맨 아래 「Closed sessions」. `components/Memos/` · 순수 함수 `utils/memoCards.ts`
  - 메모 창과 Memos 탭은 `utils/memoWrites.ts` 로 서로의 저장을 바로 듣는다(App 의 세션 사본은 메모 저장을 따라가지 않는다). 저장 전 타자가 있으면 그쪽이 이긴다
  - 종이 색은 Settings › General 「Memo paper」(`settings.memoPaper` yellow·dark, 없으면 yellow) — 두 화면이 `memoPaper.css` 의 같은 변수를 쓴다
- **페이지**(1.20, 제보 533a22ba): 머리 줄 「새 페이지」(맨 끝에 빈 쪽) · ‹ ›(양 끝에서 돌아 감) · `n / N` · 쪽 지우기(글이 있는 쪽은 두 번 눌러야). 쪽이 하나면 넘김·지우기 버튼은 숨는다. 복사는 **보고 있는 쪽**만
  - 중요 쪽(dd6bdb32): 메모 창 머리와 카드의 별이 **보고 있는 쪽**에 붙고, Memos 탭 「Important」 가 별 단 쪽만 남긴다(카드의 쪽 넘기기·찾기도 그 쪽들 사이). 저장은 세션의 `memoStars { pages, at }` — 별을 단 쪽 번호와 그때의 쪽 글, 닫은 메모는 `starred`(쪽 번호). 메모 칸은 그대로이고 이 맥에만 있다(다른 맥·폰·Control API 로 안 나감). 쪽을 쓰는 길은 모두 `putMemoPages` 라 거기서 별이 따라간다: 창의 저장은 쪽마다 어디서 왔는지(`from`)를 함께 보내고, 폰·다른 맥·옛 판이 쓴 것은 글로 찾는다(`shared/memoStars.ts` `findPage` — 하나로 정해지지 않으면 뗀다). 메모를 쓰는 새 길도 `putMemoPages` 로
  - 정렬(1f68aca3, 2027-01-02): 머리줄 Sort — Sidebar order · Recently edited · Name · Recently viewed(`recentSessions` 20개). 말할 것이 없는 메모는 뒤에 사이드바 순서로 남고, 닫힌 메모도 제 묶음 안에서 같은 규칙이다(본 순일 때는 보관 목록의 순서 — 닫은 세션은 최근 본 목록에서 빠진다). 고친 때는 세션의 `memoEditedAt`(ms), 닫은 메모의 `editedAt` — 글이 바뀔 때만 적고 별은 안 바꾼다. 이 판 전에 쓴 메모는 비어 있다. 다른 맥의 메모는 그 맥이 말한 때를 쓰고(0029), 글만 바뀌고 때를 안 말하면 비운다
  - 저장: 1쪽은 그대로 `memo`, 2쪽부터 `memoPages`. 1.19 이전 앱은 `memo` 만 읽고 쓰므로 그 판으로 열어도 1쪽은 그대로 보이고, 옛 판이 1쪽을 고쳐도 `memoPages` 는 남는다(옛 main 은 세션 객체의 모르는 칸을 지우지 않는다). `update-session-memo` 는 네 번째 인자(2쪽부터)를 보낼 때만 `memoPages` 를 바꾼다
  - 예전 한 장 메모의 `-----` 구분선은 자동으로 쪼개지 않는다 — 1쪽에 그대로
  - Related 줄의 메모 미리보기는 모든 쪽에서 첫 줄. Control API 는 `memo`(1쪽)와 `memoPages`(전체, 1쪽부터)를 싣는다

#### 12. AI Control API (NEW)
- 다른 AI(Claude Code 등)가 폴더를 골라 세션을 열고, 템플릿 실행·프롬프트 입력·완료 대기·화면 읽기를 한다
- 사용자는 그 세션을 앱에서 그대로 보고 끼어들 수 있다 — AI 세션은 사이드바 녹색 + 헤더 "AI connected"
- REST(`/v1`) + MCP(`/mcp`), 로컬 전용·토큰 필수·기본 꺼짐. 계약: [`control-api.md`](control-api.md)

#### 14. 관련 세션 (Related sessions)
- ⌘⇧L(화면의 세션 — 분할이면 활성 칸)·사이드바 View ▾ 「Map →」 + Around ▾ 에서 그 세션과 관련된 세션을 **Map 탭의 「Around 이 세션」 · List** 로 본다(2026-12-02 ④ 부터 — 그 전엔 모달, [`../decisions/0017`](../decisions/0017-related-moves-into-the-map-tab.md)). 아래 「모달」은 그 List(`RelatedList.tsx`)를 가리킨다. 메인 헤더에는 Related 아이콘이 있다(`RelatedSessionsButton.tsx` — 12-02 사람 ④ 리뷰로 뺐다가 12-04 사람 요청으로 아이콘 하나로 복원, ⌘⇧L 과 같은 `toggleMapAround`, Settings › Sidebar › Header buttons 「Related」 스위치 기본 켬). 분할 칸·그리드 창에는 없다. 헤더에서 보던 관계 수도 없다
- 자동 등록: 에이전트가 `X-Caller-Session` 을 붙여 세션을 **열 때**(`opened`)와 fork(부모 → 새 세션 `opened`)뿐이다. **입력·대화 연결·fork 를 부른 쪽·읽기·대기·포커스는 관계를 만들지 않는다**([`../decisions/0020`](../decisions/0020-reaching-a-session-is-not-a-relation.md) — 그 전엔 첫 입력이 `connected` 를 남겨 입력만 한 총괄이 팀장의 Tree 부모가 됐다. 읽기는 fb-1117 에서 먼저 뺐다). 모두 AI 표시(`aiControl`)만 붙는다. 이미 연 적 없는 세션을 맡으면 에이전트가 **관계 API**(`POST /v1/sessions/:id/relations` `{ child }` · `DELETE …/relations/:other` · MCP `add_session_relation`·`remove_session_relation`)로 말한다 — 손 끌기와 같은 `manual`(부모 먼저), 고리 409, 사람이 뺀 짝 409 `removed_by_user`, API 의 DELETE 는 API 가 만든 짝(API 열기 `opened`·옛 `connected`·`source: 'api'`)만 표지 없이 지운다 — 손으로 넣은 짝 409 `added_by_user`·답 스레드 409 `reply_thread`(0007 원칙)(`SessionRelations.addFromApi`·`deleteFromApi`). 0020 전에 생긴 `connected`·읽기 짝은 그대로 둔다(× 로 뺀다). 터미널 출력(링크 글자)으로는 등록하지 않는다
- Fork 관계는 선택 필드 `anchor: { turnTs: string | null, turnIndex?: number }`로 부모 답 위치를 저장한다. 옛 관계는 anchor 없이 그대로 읽는다. 손으로 빼면 dismissed 표지만 남기고 anchor도 지우며, 어느 쪽이 닫혀도 관계와 함께 사라진다.
- 손으로 추가·빼기. 뺀 쌍은 표시(`dismissed`)를 남겨 관계 API 가 다시 넣지 못하게 하고(409 `removed_by_user`), 손으로 다시 넣으면 풀린다
- 모달은 **관계만** 보인다(1.20 에서 Recent·All 탭을 뺐다 — 제보 c17aa9c4 · 모든 세션 목록은 사이드바 All sessions 에 있다). 탭 자리에는 Sort 만 남고, 관계가 하나도 없으면 그 줄도 없다. 「Recently viewed」 정렬은 그대로 `getRecentSessions` 를 읽는다. 관계 나무는 `sessionTreeFor`(`relatedSessions.ts`)가 `from` 을 부모로 삼아(`opened`·`connected` 둘 다) 위(나를 연 쪽, 여러 겹 · 뿌리가 맨 위)·옆(같은 부모가 연 형제)·아래(내가 연 것, 손자까지 들여쓰기)를 한 나무로 그린다. 방향 없는 `manual` 은 나무 밖 「Added by hand」. 고리는 한 번 놓은 세션을 건너뛰어 끊고(아래 → 위 → 옆 순으로 놓음), 깊이는 `MAX_TREE_DEPTH = 6`. 중간 세션이 닫히면 그 아래는 그 위로 이어진다(fb-1212 39d95d19 — 아래 「닫히면」). 구역 속성 `data-related-tree="up|side|down|manual"` 에 옛 묶음 이름 `data-related-group="toHere|side|fromHere|manual"` 을 함께 둔다 — T35 가 그걸로 본다. 줄 끝 「#」는 세션 ID 복사
- 모달(묶음 이름은 위와 같음): 「Opened from this session」 / 「Opened this session」 / 「Added by hand」 · 상태(Working/Waiting for you/Idle — main 의 화면 사본 기준) · 마지막 줄(길면 **앞을** 잘라 끝 — 보통 지금 폴더 — 이 보인다) · 메모 · role 이 `talk` 이면 「Talk」 배지(role 이 없을 때만 옛 `대화:` 이름 — T289). 누르면 사이드바 클릭과 같게 이동. 「Open side by side」는 **지금 세션을 첫 칸**에 두고 고른 세션(최대 3)을 뒤에 — 세션 링크와 같은 경로
- 다른 맥 세션을 여기서만 닫으면 인계(`handTo`)를 제외하고 `setAside`가 관계를 14일간 최대 500개까지 보관한다. 같은 ID로 다시 보일 때 `bringBack`이 되살린다. 사이드바의 **removed here**와 [복원 API](control-api.md)는 데몬이 실행 중이라고 답한 세션만 보여 준다. 끊긴 맥의 마지막 목록까지 포함해 식별자를 아는 두 맥에서 같은 전체 ID가 보이면 복원을 거절한다. POST의 `mac`은 선택 사항이다. 복원 뒤 종료 처리는 평소와 같이 다음 목록 조회에 맡긴다. Undo 대기 중에는 Undo를 쓴다.
- 세션 링크는 현재 목록에서 먼저 찾는다. 현재 목록에서 찾은 세션은 바로 열고, 나머지 ID는 진행 중인 조회에 합류하거나 새로 조회한다. 후보가 여럿이면 짧은 ID로 열지 않는다. 이미 일부를 열었거나 조회 중 입력이나 화면 선택이 바뀌면 사이드바에만 되돌린다.
- 그 밖에 세션이 닫히면(사이드바 Delete·⌘W·탭 End Session·Board/Map 메뉴·End All·API close·폰 End·워크스페이스 삭제 — 모두 `ControlApiService.closeSession`/`forgetSession` → `SessionRelations.forget`) 그 세션의 관계는 저장소에서 지워지고, **나무에서 그 아래 있던 세션은 그 위로 이어진다**(1 → 2 → 3 에서 2 를 닫으면 1 → 3 — fb-1212 39d95d19, [`0020`](../decisions/0020-reaching-a-session-is-not-a-relation.md) 고침 2026-12-12). 나무는 사이드바 Tree 규칙(`splitTreeRelations` — 손 부모가 연 세션을 이김·뺀 짝 제외·지금 있는 세션만), 잇기는 Map 숨기기(`bridgedRelations`)처럼 모든 나무 부모 × 모든 나무 자식. 새 짝은 원래 자식 짝을 옮긴 것(kind·at·source 그대로, anchor 버림 — 답 스레드였던 세션은 보통 세션이 된다). 둘 사이에 기록이 있으면(뺀 짝·반대 방향 포함) 그대로 둔다 — 고리·중복이 안 생긴다. `DELETE …?handTo=` 로 넘긴 닫기는 잇지 않는다(넘겨받은 세션이 자리를 대신한다). 시작 때 없는 세션을 가리키는 관계를 정리한다
- 코드: `src/main/SessionRelations.ts`(저장) · `ControlApiService`(자동 등록·관계 API `addRelation`·`removeRelation`·`peekSessions`) · `src/renderer/src/utils/relatedSessions.ts`(묶음·나무 계산) · `components/RelatedSessions/`(`RelationTree.tsx` = 관계 탭)
- **끌어서 넣기**(1.20, 제보 269168e4): 사이드바 세션 줄을 다른 세션 줄 위에 놓으면 둘을 Related 에 넣는다 — 창의 손으로 추가와 같은 `add-session-relation` 이라 × 로 뺀 쌍도 사람이 끌어 넣으면 되살아난다(관계 API 는 못 살린다). 폴더 보기·All sessions·검색 결과의 줄이 모두 같다(`SessionItem`). 놓을 줄에 초록 테두리 + 「Relate」, 놓은 뒤 사이드바 아래 「Related: A ↔ B」/「Already related: …」. 자기 줄 위에서는 아무것도 안 뜬다. 끄는 id 는 `Sidebar/sessionDrop.tsx` 컨텍스트로 준다 — dragover 는 끌기 데이터를 못 읽는다. Control API 경로는 그대로(928ba6b5)

#### 14-1. 세션 폴더 (All sessions 보기)
- 1.20(제보 078ee766): 세션은 워크스페이스 소속을 그대로 두고 **세션 폴더 하나**에 더 들어갈 수 있다. 세션 폴더는 All sessions 보기에만 보인다 — 폴더(접기·개수) 먼저, 그 안은 목록과 같은 순서(고정 → 최근 본 순), 그 아래 「No folder」와 나머지
- 만들기: All 보기 「…」 → New Session Folder(`sidebar-new-session-folder`). 같은 메뉴의 Collapse/Expand All(`sidebar-collapse-session-folders`)은 세션 폴더가 있을 때만. 폴더 보기의 「…」(워크스페이스 폴더)와 같은 자리 — 메뉴가 보기를 따른다(afbc3546)
- 「No folder」 줄도 접힌다(cbc0ee48 — ▸/▾·개수). 저장 폴더가 아니라서 펼침은 localStorage `sidebar-no-folder-expanded`(기계마다), 머리 줄 접기/펼치기 버튼(`sidebar-collapse-session-folders`)이 세션 폴더와 함께 접고 편다. 접혀 있어도 끌어 놓으면 폴더에서 뺀다
- 넣기·빼기: 세션 줄을 폴더 줄에 끌어 놓기 / 「No folder」 줄에 놓기. 세션 줄 위에 놓으면 폴더가 아니라 관계(위 14). 이름 바꾸기·지우기는 폴더 줄 우클릭(워크스페이스 폴더와 같은 `FolderContextMenu`). 지워도 세션은 그대로 — 「No folder」로
- 없는 폴더를 가리키는 `sessionFolderId` 는 폴더 없음으로 읽는다(옛 판·다른 창에서 지운 경우). 1.19 이전 앱은 두 칸 모두 모른다 — 세션은 예전처럼 평평하게
- 코드: `src/main/SessionFolders.ts`(저장 · T57) · `hooks/useSessionFolders.ts`(렌더러 상태 — 바로 바꾸고 뒤에서 저장) · `Sidebar/SidebarAllSessions.tsx`(목록·폴더 줄·놓기)

#### 15. Chat view (Terminal / Chat)
- 세션 헤더의 「Terminal / Chat」(단일 화면 오른쪽 줄 맨 앞, 분할 칸 헤더 아이콘) — Claude Code·Codex 세션(`cliToolName` 이 claude·codex)에만.
  세션마다 기억한다(localStorage `session-view-modes`, `chat`·`terminal`). 다른 맥 세션은 보기 기록이 없을 때만 대화 ID 또는 사본으로 처음 보기를 정한다(0018). 터미널은 밑에 그대로 살아 있다 — Chat 은 그 위에 덮는 층이라
  PTY 크기·리페인트가 없다(렌더링 불변식 2 그대로)
- **읽기**: 에이전트의 대화 기록 파일 — Claude `<CLAUDE_CONFIG_DIR|~/.claude>/projects/<cwd 슬러그>/<cliSessionId>.jsonl`(없으면 projects 전체에서 찾음),
  Codex `<CODEX_HOME|~/.codex>/sessions/YYYY/MM/DD/rollout-…-<id>[_<segment>].jsonl`. `TranscriptReader` 가 늘어난 바이트만 읽고(첫 읽기는 끝 16MB —
  241MB 기록 42ms 실측), 해석은 ovis 에서 옮긴 `src/main/transcript/`(Claude·Codex 파서, MIT — `THIRD_PARTY_NOTICES.md`)
  Claude 는 현재 가지에 남은 같은 `uuid`의 첫 기록으로 Chat 턴을 한 번만 그린다. 다시 적힌 줄은 이어지는 줄의 부모가 될 수 있으며, 그 자체로 되감기나 새 답을 만들지 않는다(T1578).
  글이 같은 별개의 UUID 는 각각 읽는다.
- **화면 쪽**: 「일하는 중」(`esc to interrupt`)과 질문 메뉴는 기록이 아니라 살아 있는 화면(미러)에서 `promptScreen.readPrompt` 로 읽는다 —
  보기·강조된 보기·설명·「Type something.」. 카드 답은 화살표 + Enter(직접 입력은 그 줄로 가서 글 + Enter). **보내기 직전 화면을 다시 읽어
  같은 메뉴(질문·보기·강조 위치·맥락 = `signature`)가 아니면 보내지 않는다**(`prompt_changed`). Codex 는 승인·질문과 사용량 한도 메뉴
  (`readCodexLimitMenu` — 제목·물음·보기 셋·꼬리 `enter select · esc back` 이 아는 그대로일 때만, 「Cancel」은 Esc)에 카드로 답하고, `/model`·추론·업데이트 메뉴는 Terminal 에서 답한다. 「일하는 중」은 **대화 상자 자기 줄(위 경계부터 아래)에서만** 본다 — 상자 위 대화 글이 `(esc to interrupt)` 를 말하거나 스피너처럼
  읽혀도 맨 아래 그려진 대화 상자가 이긴다(fb-1123 f7bff999, 전엔 카드 없이 「working」). 미리 보기가 붙은 질문은 강조된 보기의 미리 보기 상자 줄을
  카드 아래에 그대로 보이고(`PromptMenu.preview`, 폰은 줄마다 가림), 질문 탭은 「k of m answered」(지금 탭은 색으로만 그려져 글에 없다)
- **보내기**: Control API 의 입력 경로(`ControlApiService.typeForChat` = `typeAndSubmit`, AI 표시 없음) — 질문 대기면 거부, 터미널 입력줄(입력 상자)에
  글이 있으면 거부(사람·AI·Chat 글이 섞이지 않게), 일하는 중이면 main 의 대기열에 두고 턴이 끝나 1.5초 조용하면 보낸다.
  Enter 뒤 입력 상자에 글 앞머리 **또는 새 `[Pasted text #n …]` 자리표시**가 남아 있으면 아직 안 간 것 — Enter 를 다시 누르고, 끝내 안 가면
  `not_submitted`(fb-1123 019248e1: 긴 글은 자리표시로 접혀 「보냄」으로 읽혔다). 거절된 글은 Chat 입력칸으로 돌아온다(그사이 쓴 글이 있으면
  그 앞에 빈 줄 하나 두고). 대기열 글이 차례가 왔는데 안 가면(입력 상자에 남음·에이전트/대화 바뀜·셸 끝남·오류) 버리지 않고
  `ConversationSnapshot.unsent` 「Not sent」 줄로 이유와 함께 남는다 — Retry(= 막힘 검사를 다 거치는 보내기, 거절되면 줄 유지)·Edit·Copy·✕,
  스스로 다시 치지 않는다. 접근을 잃은 기기의 글은 그대로 버린다
- **셸이 바뀌면**(같은 세션 id 에 다른 PTY — `TerminalManager.attachedPty`): Chat 의 쓰기는 줄(`inLane`)에 설 때의 PTY 에만 간다. 아직 안 친 글은 대기열에 남아 새 셸에
  에이전트 입력칸이 보일 때 보낸 순서대로 가고(이 맥의 세션은 앞 프로그램이 달라져 「Not sent」가 된다), 치기 시작한 글과 화면을 보고 한 조작(질문 답·Stop·초안 옮기기)은 새 셸로 가지 않는다(T805).
- `ConversationService` 는 Chat 이 열린 세션(또는 대기열이 있는 세션)만 0.7초마다 본다 — 기록 stat + 출력이 있었을 때만 화면 읽기. 세션마다 따로 돌아
  한 세션의 기다림이 다른 세션을 안 붙잡고, 한 세션의 확인은 한 번에 하나다(T1519). 바뀌면
  `conversation-changed` 로 알리고 화면이 다시 가져간다
- **폰과의 약속**: `ChatView/` 는 `window.api` 를 부르지 않는다 — `ChatTransport`(`src/shared/conversation.ts`: 가져오기 · 구독 · 보내기 · 대기 취소 ·
  카드 답)를 props 로 받는다. Electron 은 `utils/electronChatTransport.ts`(IPC), 폰 페이지는 같은 묶음을 HTTP·WebSocket 으로 채워 같은 부품을 쓴다.
  데이터(`ConversationSnapshot`)는 main 에서 한 번만 만든다
- **2회차(ovis 대비 빠진 것 — 배치 폴더 `gap.md` 107줄 전수)**:
  - 파일: ＋ · 붙여넣기 · 끌어 놓기 → 메시지에 `@path`(공백이면 `@"…"`). 같은 Mac 이라 제 경로를 그대로, 경로 없는 붙여넣기만 `os.tmpdir()/climanager-chat/<날짜>/<시각>-<난수>.<확장자>`.
    답·도구 줄의 경로(ovis `filePaths` 이식 — `:12`·`#L12`, 상대 경로는 세션 폴더 기준) → 앱 미리보기, PDF·영상 등은 `shell.openPath`.
    그림(프롬프트·도구 결과)은 `TranscriptReader.image(ref)` 가 기록에서 그 줄을 다시 읽어 data: URL — 끝에서 거꾸로 찾는다(`findRecord`). 잘린 출력도 같은 길(`toolOutput`)
  - 작업 상태: Stop = Esc 를 **화면이 일하는 중일 때만** 보낸다(쉬는 중 Esc 는 메뉴·입력칸에 떨어진다). 대기열은 id 를 가진 줄 — 하나씩 Send now(바로 친다,
    읽는 때는 에이전트가 정함)·버리기. 치는 중(`sending`)에 온 보내기도 대기열 뒤로(두 보내기가 동시에 치지 않게). 빈 입력칸의 보내기 키(Enter · Enter 가 줄바꿈이면 ⌘Enter ·
    폰은 Return 으로 보내기일 때만)는 가장 오래된 대기 글을 Send now 로 — IME 조합 중·보낸 직후·조합 끝난 직후 0.4초·질문 카드 위에서는 아님(`chatLib.sendsQueuedNow`, fb-1123 00c4df83).
    Codex 가 돌리지 못한 턴(사용량 한도 등 `task_complete.error`·옛 `error` 이벤트)은 그 프롬프트 뒤 「Turn failed」 알림(빨강, source `error`)으로 보인다(fb-1123 8a3a326f)
  - 모델: `transcript/metadata.ts`(ovis conversation-metadata 이식) — Claude 답의 `message.model`·`effort`·usage, /model 답(「Set model to `Sonnet 5`」),
    Codex `turn_context`·`token_count`(창 크기 → %)·`thread_settings_applied`(Codex `/model` 이 턴 없이 바로 쓰는 새 모델·추론 — fb-1123 0adc1255). 바꾸기는 에이전트의 `/model` 뿐: Claude 는 그 선택을 새 세션 기본값(settings.json)으로도 저장하므로
    칩은 반드시 확인을 거친다. 거절되면(질문·입력줄에 글) 칩이 닫히지 않고 「Not sent」 이유와 Open Terminal 을 보인다 — Codex 0.17x 메뉴 꼬리 `enter select · esc back` 도 화면 맨 아래 줄일 때만 질문으로 읽는다(제목 줄을 질문 글로)(fb-1123 0adc1255). 인자 없는 `/model`·`/config` 처럼 터미널만 그리는 명령(`chatCommands.ts` 의 `terminal`)은 보낸 뒤 터미널 + 「Back to Chat」 띠
  - 화면 읽기: `refreshScreen` 하나 — 미러를 flush 한 뒤 읽고 그 출력 시각까지만 「읽음」. (flush 없이 읽던 1회차는 그리기 전 화면을 읽어 답한 뒤에도
    카드가 남거나, 새 질문 카드가 안 뜰 수 있었다)
  - 단축키: `toggleChatView` ⌘⇧M · `focusChatInput` ⌘⇧I · `scrollPaneUp/Down` ⌘⇧PgUp/PgDn(그룹 「Chat View」). 입력칸 안에서도 먹도록 입력 칸 건너뛰기
    앞에서 맞춘다. 저장된 키와 겹치는 새 기본값은 `effectiveShortcuts` 가 비운다
- 아직 안 하는 것: 수식·Mermaid, 하위 에이전트 상세·BG, 가상 목록, Claude 회색 제안(Tab), 취소된 보내기 되돌리기, 답 댓글, 터미널 선택 인용,
  Codex 의 `/model`·추론·업데이트 메뉴 카드 — 이유와 크기는 `gap.md` 「다음 판」
- 회귀: `t73-chat-view-unit.spec.ts`(해석·리더·메뉴 판정, Electron 없이) · `t74-chat-view.spec.ts`(앱 — `scripts/mock-cli/chat-mock.cjs` 가 화면과
  기록 파일을 함께 만든다)
- **받아쓰기**(마이크, macOS · 사람 결정 11-08 Orca형 — 받아 적기만, 보내기는 사람): `src/main/Dictation.ts` 가 Swift 헬퍼
  (`native/dictation/main.swift` + `Transcript.swift`, `scripts/build-dictation.cjs`)를 자식으로 돌려 줄마다 JSON 을 창에 전한다. 렌더러 `ChatView/useDictation.ts`
  (자리 `dictationText.ts`). 결과 글은 **한 번의 받아쓰기 전체**다 — 말이 잠깐 멈추면 인식기의 결과가 새 말만 담고 다시 시작해서, 헬퍼(`Transcript.swift`)와
  main(`src/shared/dictationTranscript.ts`, 옛 헬퍼 대비 · 이미 누적된 글엔 아무것도 안 함)이 앞 글을 이어 붙인다(11-09 제보 「공백이 있으면 내용이 사라진다」). 두 규칙은
  `tests/terminal/fixtures/dictation-transcript-cases.json` 하나로 T106 이 둘 다 본다(헬퍼는 `climanager-dictation accumulate`)
  인식 작업의 최종 결과나 무음 오류는 앞 문장을 확정한 뒤 새 기기 내 작업으로 이어진다. 캡처와 선택적 WAV 기록은 한 번의 받아쓰기로 이어지며,
  인식 작업 시작은 최소 2초 간격이다(T1575). 멈춤 또는 5분 상한에서는 마이크를 끄고 마지막 글을 초안으로 남긴다.
  다시 열린 인식 작업의 `kAFAssistantErrorDomain` 1100은 2초 뒤 다시 시도하고, 인식 결과가 오지 않은 채 5회 이어지면 실패로 끝낸다. 첫 작업의 1100은 실패다.
  재시도 또는 종료를 일으킨 인식 오류는 main의 앱 로그에 도메인·오류 번호·재인식 횟수를 남긴다([0039](../decisions/0039-app-log-says-what-happened-not-what-was-said.md), T1575).
- **받아쓰기 기록**(Settings › Chat 「Keep dictation log」, 기본 꺼짐 — [`../decisions/0012-dictation-log-stays-on-this-mac.md`](../decisions/0012-dictation-log-stays-on-this-mac.md)):
  `src/main/DictationLog.ts` 가 `userData/dictation-log/YYYY-MM-DD.jsonl`(시작한 날, 0600, 폴더 0700)에 받아쓰기 한 번에 한 줄을 쓴다 —
  `{ v, id, startedAt, durationMs, locale, agent, partialCount, finalText, sentText, outcome, error?, audioFile }`.
  `outcome`: `sent`(Chat 이 보낸 입력칸 전체 = `sentText`, 첨부 경로는 빼고) · `edited-away`(보내지 않고 칸을 비움) · `cancelled`(Esc) · `discarded`(다른 세션·창 닫힘·
  앱 종료·30분 안에 소식 없음) · `empty`(아무것도 못 들음) · `failed`(+`error`). 듣기 전에 끝난 것(권한 거부)은 쓰지 않는다. 글은 `maskSecrets.ts` 로 가린 뒤 쓴다.
  「Also keep audio」(기본 꺼짐, 기록을 켜야 켤 수 있음)면 헬퍼에 `--audio-out <폴더>/audio/<id>.wav` 를 넘긴다(AVAudioFile, 들어온 형식 그대로 16bit PCM).
  보관: 글 30일 · 소리 7일, 시작 때 + 하루 한 번 `prune`(꺼져 있어도 남은 것은 지운다, 폴더는 만들지 않는다). 기록을 쓰기 직전에 설정을 다시 읽어 그새 끄면 아무것도 안 남긴다.
  렌더러는 보낸 결과만 알린다(`useDictation` 의 `takeForSend`·`sent`·`restore`·`boxEmptied` — 세션마다 모듈 맵, 초안처럼 보기를 넘어 산다). 제보·폰·Control API 어디에도 안 실린다.
  회귀: `t106-dictation-unit`(누적) · `t114-dictation-log-unit` · `t115-dictation-log`(앱 — 가짜 헬퍼 `pause` 모드)
- **Control API 가 친 말**(fb-1128 efa3932b): 대화 기록에는 사람이 친 말과 다른 세션이 `send_input`·`clim send` 로 넣은 말의 구분이 없다.
  `src/main/ApiInputLog.ts` 가 API 가 치고 Enter 하는 곳(`sendInput` 의 text+submit · `openSession` 의 prompt — Autocron 포함 · AI 의 `fork_session` 첫 말)에서
  **글의 해시**(공백 접기·NFC·끝 역슬래시 하나 처리 뒤 SHA-256 앞 32자)·시각·보낸 세션 id/이름·client만 `userData/api-inputs.json`(v1, 0600)에 둔다. 끝 역슬래시를 유지한 글(`literalHash`), `pasted_content`·`pasted-content` 태그를 이스케이프한 글(`claudeHash`), 탭이 있는 한 줄에서 탭을 지우고 정규화한 뒤 태그를 이스케이프한 글(`claudeNoTabsHash`)은 달라질 때만 해시를 더한다. 두 Claude 변형은 Claude 세션에서만 대조한다. 끝 역슬래시 하나를 뗀 글은 Claude 세션에서만 대조하고, 다른 에이전트는 보낸 그대로(`literalHash`)만 대조한다. 글은 남기지 않는다. 세션당 200개, 세션이 닫히면 지우고 시작 때 없는 세션을 뺀다.
  `ConversationService.getConversation` 이 전체 턴에 맞춰(보낸 순서대로, 같은 글로 그 뒤 6시간 안에 기록된 첫 사람 턴 — 일하는 중 보낸 말은 늦게 기록된다) 맞은 턴에 `via: { kind: 'api', from?, client? }` 를 붙인다.
  Settings › Chat(2026-12-28, 5a5280ef)에서 공지·완료 알림·예약·나머지 API 입력을 발신 표식으로 나누고 훅·하위 에이전트 결과는 각 부분의 종류로 나눈다.
  `shared/chatVisibility.ts`가 `chat.messageVisibility`와 `chat.hideRules`를 읽는다. 기존 API 입력 네 종류는 `chat.otherSessionMessages`(기본 dim), 나머지 둘은 show로 시작한다.
  `ChatView/messageRows.ts`는 입력과 다음 입력 직전까지의 답에 같은 설정을 적용한다. 켠 규칙 중 일치하는 문구가 가장 긴 것, 길이가 같으면 앞선 것이 우선한다.
  연속으로 숨긴 자리는 Show로 펼친다. 질문·승인 카드와 작업 상태는 그대로 보인다. 폰은 `/me`와 `chatSettingsRev`로 따른다. 「Mine」에서는 늘 숨긴다(레일·고정 마지막 말에서도 뺀다). Chat 보내기·폰·인박스 Reply(`typeForChat`)는 사람 몫이라 기록하지 않는다.
  다른 맥에서 도는 세션은 그 맥의 기록을 `HostApiInputs.ts` 가 그 Chat 을 읽을 때 물어 와 합친다([`0029`](../decisions/0029-host-session-metadata.md), T860·T861).
  새 턴의 스냅샷은 첫 조회를 최대 2초 기다린다(T1577). 그 안에 받은 보낸 이 표지는 첫 화면의 숨김 판정에 쓰인다.
  「Mine」은 압축·알림·작업 결과만 든 턴도 뺀다.
  못 맞춘 턴은 사람 것으로 둔다. 회귀: `t203-fb1128-api-messages`

- **Reply in thread**(11-14 1단계, 기존 fork 기반): 에이전트 답 머리의 갈래 아이콘(복사 옆, 툴팁 「Reply in thread (Shift+click for options)」)을 일반 클릭하면 모달 없이 Whole·첫 말 없음으로 뒤에서 연다. Shift+클릭은 기존 `ForkDialog.tsx`(Excerpt·Quote·첫 말)를 연다. 폰 터치는 기존 모달을 유지한다.
  넘길 것 = **Whole**(기본 — Claude `<저장된 시작 명령> --resume <id> --fork-session`, Codex `<…> fork <id>`, 이 답 **뒤** 대화도 같이 복사된다) 또는
  **Excerpt**(새 에이전트를 그냥 열고, 첫 말 = 이 답까지 최근 6턴의 사람 말 + 최종 답 글 — 턴당 4,000자·합 12,000자, `maskSecrets` 로 가림, AI 요약 아님).
  첫 말은 **시작 명령에 넣지 않는다** — 에이전트가 뜬 뒤 Control API 의 첫 프롬프트 길(`waitForStartup` → 질문 확인 → `typeAndSubmit`, 붙여넣기)로 친다.
  셸 따옴표가 필요 없고, 셸 줄 편집기가 뜨기 전 긴 줄이 터미널 줄 상한(macOS MAX_CANON 1024)에 걸리지 않는다. 시작 명령은 `agentCommand.ts` 규칙대로
  사람의 alias·옵션·준비 줄을 지키고 옛 resume 대상은 뺀다(`chatFork.forkBaseCommand`).
  main: `ConversationService.fork` 가 그 답을 기록에서 다시 읽어 **같은 자리·같은 시각의 에이전트 턴**인지 확인(`turn_changed`) → `ControlApiService.openFork` 가
  부모의 워크스페이스·세션 폴더에 새 세션(`<이름> · thread` — fb-1128 전은 `· fork`, `cliToolName`·`cliCommand` 는 미리, `cliSessionId` 는 없음)을 만들고 `focus: false` 로 알린 뒤
  Related 「Opened」(부모 → 새 세션)에 검증한 답의 `anchor: { turnTs, turnIndex }`를 남긴다. REST·MCP·CLI가 턴을 생략하면 서버가 고른 마지막 답을 저장한다. **사람의 동작이라 AI 표시·오케스트레이터 표시가 없다.** 새 대화 id 는 Claude 는 `ClaudeSessionSync`(레지스트리),
  Codex `fork` 는 터미널의 시작 감지가 안 잡아서(`isInteractiveCodex` 에서 fork 는 비대화형) main 이 직접 `startCodexCapture` 를 건다. `cliSessionId` 를
  미리 넣지 않는 이유: TerminalView 는 `resumeCommand` 가 있으면 `initialCommand` 대신 그걸 친다 — 아직 없는 대화를 resume 하게 된다.
  누른 뒤 모달은 바로 닫히고 포커스는 원래 자리로(아이콘의 mousedown 이 포커스를 안 뺏는다), 아래 알림 한 줄이 결과(첫 말 들어감·안 들어간 이유·Show)를 보인다. 첫 말이 한 글자도 쓰이지 않았거나(`messageUnsent`) 스레드가 거절되거나 폰이 답을 못 받으면(`not_known` — 열렸을 수 있다고 말한다), 쓴 글은 그것을 쓴 창의 메모리에만 남아 `HandoffNoticeToast` 가 복사 단추와 함께 사람이 닫을 때까지 보인다(다른 세션으로 가도, 다른 알림이 덮었다 사라져도). 초안 저장소에는 놓지 않는다 — 다른 창이 쓰던 글을 덮는다(T2236).
  폰: `POST /api/phone/chat/:id/fork`(drive 만, 철회 확인 뒤 첫 말 직전에 다시). 대화 파일이 없는 세션은 Whole 을 끄고 이유를 보인다(main 도 거절).
  AI: Control API `POST /v1/sessions/:id/fork` · MCP `fork_session` · `clim fork`(climanager-session 스킬) — 같은 `ConversationService.fork`, 답을 안 주면 마지막 답,
  새 세션에 AI 표시. MCP 안내문(`controlApiMcp.ts` INSTRUCTIONS)이 「사람이 세션을 나눠 달라고 명시적으로 말하면 fork_session」을 기본 규칙으로 싣는다 ([`control-api.md`](control-api.md) 「Forking a conversation」).
  저장된 스레드의 인용과 칩은 기존 답 번호·시각을 먼저 쓴다. Claude 대화를 전부 읽었을 때 번호가 밀렸으면 그 시각의 답이 하나뿐이고 기존 번호보다 앞에 있을 때 그 답을 쓴다(T1578).
  답 아래 스레드 칩(`ThreadChip.tsx`): 개수·가장 최근 자식 출력 시각(없으면 관계 생성 시각)·working/waiting/idle. 목록 줄 이름 앞과 칩 아이콘 옆에는 폰 목록과 같은 상태 점(working 파랑, waiting 주황·옅은 빛, idle 빈 원)이 있고 칩은 waiting을 우선한다. Mac에서 하나를 누르거나 목록에서 선택하면 부모 Chat 오른쪽에 `ThreadPanel`이 열린다. `chatThreads.ts`가 main에서 outward opened + anchor 관계만 계산하며 상태는 `TerminalMirror.screenStatus`를 재사용한다. 열린 Chat의 부모만 1초마다 확인한다(사이드바 상태 설정과 독립). 관계 변경 콜백이 anchor 있는 부모 집합을 갱신하며, 구독한 부모에 anchor 자식이 없으면 그 틱은 저장소를 읽지 않는다. 필요하면 틱당 관계·세션을 각 한 번만 읽어 모든 부모가 같이 쓴다. 알림 비교는 활동 시각을 30초 단위로 내리고 자식 ID 순으로 고정하므로 출력 순서만 바뀌어도 알림을 쏘지 않는다. 상태·이름·개수 변경은 그대로 바로 알리고, IPC 응답의 시각은 정확한 값을 유지한다. `ChatView/threadGroups.ts`는 threads 변경 때만 턴 키(시각·전역 index)별 배열을 계산·재사용하고, 없는 턴에는 안정적인 undefined를 넘겨 `ChatTurn` memo를 유지한다. 관계 변경은 즉시 알리고, 닫힘/렌더러 종료·새로고침/구독 해제 때 정리한다. `ChatTransport.getThreads`·`subscribeThreads`는 선택 메서드: 폰은 구현하지 않아 칩이 없다.
  카드가 열린 동안 메모(fb-1204 7d23416f): 스레드는 세션이라 카드 제목 줄에 그 스레드 자기 메모가, 부모 메모는 카드 왼쪽 Chat(`.chat-main` 위 오른쪽)에 그려진다. 메모 패드는 세션마다 App 의 하나뿐이고 자리만 바뀐다 — ChatView·ThreadPanel 이 `components/memoHosts.ts` 에 자리를 등록하고 `SessionMemo` 가 그 자리에 portal 로 그린다(패드가 둘이면 main 이 store 에만 쓰는 저장끼리 서로 덮어쓴다). 카드 안에 키보드가 있으면 ⌘J·메모 키는 스레드 메모로(`focusedThreadMemoSessionId` — 스레드가 다른 칸에 세션으로 떠 있어 카드에 메모가 없으면 카드의 Chat 세션 메모로). 메모를 닫으면 키보드는 그 자리의 Chat 입력칸으로, 자리가 바뀌어 새로 그려진 입력칸은 포커스·캐럿·스크롤을 이어받는다. 메모 `/` 목록은 `components/MemoCommandMenu.tsx`. Board·Map 세션 칸은 자리를 등록하지 않는다. 760px 아래(카드가 Chat 을 덮음)는 부모 메모를 그리지 않는다.
  **2단계 오른쪽 칸**: 부모 세션·헤더·사이드바 선택을 유지하고 자식 id로 `ChatView`를 한 번 더 그린다. 머리의 이름·상태 점/글·Open as session(기존 `showSessions` 이동)·✕, 시각·전역 index로 확인한 부모 답의 첫 읽을 수 있는 문단 인용(표·코드 블록은 건너뛰고 Markdown을 평문으로, 최대 3줄·240자·넘으면 …, 코드뿐이면 (code)) 뒤에 자식 대화/입력칸(Reply in thread…)이 온다. `ChatThread.forkedAt`은 저장 관계의 `at`이며, native fork가 부모 기록을 원 timestamp/uuid로 복사하므로 `threadTurns.turnsAfterFork`가 `ts >= forkedAt` 턴만 보여 준다(시각 없음·오류는 숨김, `end_ts`로 복사분을 살리지 않음). 빈 결과는 No replies yet — write below. 자식 답이 200턴을 넘으면 Show earlier replies로 이전 쪽을 더 읽고, 복사된 부모 턴에 도달하면 이전 쪽 안내를 숨긴다. Codex 복사 모양도 fake rollout 파서 시험으로 검증한다.
  자식도 같은 Chat 보내기·질문·대기열·Stop 경로를 쓰며 `embedded`/`forkedAt`/`placeholder` 선택 props만 추가한다. 자식은 명령 버스와 초기 입력칸 자동 포커스를 등록하지 않아 전역 Chat 단축키는 부모만 받는다. 칸 안 Esc는 먼저 안쪽 입력칸의 자동완성·선택 취소·Stop이 처리하며, 처리하지 않은 Esc만 버블 단계에서 칸을 닫는다. 자식의 터미널 보기 요청은 그 자식을 전체 세션으로 열어 처리한다. 칸 선택은 부모 세션별 모듈 메모리로 유지하며, 관계/자식이 없어지면 닫는다. 폭은 Chat 영역 40%(340–520px), Chat 영역 760px 미만은 영역 전체를 덮는 칸이다(분할 보기도 각 Chat 영역 기준). 폰에는 칩·칸이 없고 기존 Fork 모달을 유지한다.
  입력칸 전용 명령 `/split` 은 백로그. 회귀: `t116-chat-fork-unit` · `t117-chat-fork`(chat-mock `--show-args`·`--fresh-transcript`)

#### 16. Phone connection (Settings › Phone)
- 근거: [`../decisions/0009-phone-connection-second-server.md`](../decisions/0009-phone-connection-second-server.md). 기본 꺼짐 — 켜면 main 안
  두 번째 서버(`src/main/phone/PhoneServer.ts`)가 `127.0.0.1:47830`(`settings.phone.port`, 시험은 0)에만 듣는다. Control API 와 포트·경로·토큰이 다르다
- **길**: 사람이 `tailscale serve --bg --https=443 http://127.0.0.1:<port>` 를 돌린다(설정이 명령과 되돌리는 `tailscale serve --https=443 off` 를 보여
  준다 — 앱은 돌리지 않는다). 폰 주소는 `https://<MagicDNS>/`(QR). Funnel 머리말이 있으면 거절
- **누가**(`phoneAccess.ts`, 순수 함수 — T75 표): `Tailscale-User-Login` = 이 Mac 의 로그인(`tailscale status --json`, 5분 캐시, 읽기만) 이고
  `X-Forwarded-For` 가 tailnet 주소면 주인(치기). 그 밖은 짝지은 기기 쿠키(`climanager_phone`, HttpOnly·SameSite=Strict)만 —
  `PhoneDevices`: 6자리 · 10분 · 5회 틀리면 폐기 · 「can type / view only」 · 해시만 `userData/phone/devices.json`(0600). Host 는 loopback·`*.ts.net`·
  tailnet 주소만(421), 바꾸는 요청·소켓은 Origin 이 같은 곳만(403)
- **경로**(`shared/phone.ts` `PHONE_API`): `GET /api/phone/me` · `POST /api/phone/pair` · `GET /api/phone/dock`(Artifact Dock 목록, 아래 **Dock**) · `GET /api/phone/sessions`(세션 한 줄 목록 + 세션 폴더 이름 +
  상태 점·질문 줄) · `/api/phone/chat/<id>/<conversation|send|answer|interrupt|cancel-queued|discard-queued|send-queued-now|attach|image|tool-output|commands>` · 플러그인 메뉴 `GET …/chat/<id>/plugin-mentions?q=&trigger=` · `GET /api/phone/plugin-triggers`(읽기만, 0016 2026-12-23 고침)
  · WS `/api/phone/chat/<id>/events`(revision) · WS `/api/phone/terminal?session=<id>` · `POST /api/phone/push/<subscribe|unsubscribe|test>`
  · `GET /api/phone/file?session=<id>&path=<절대 경로>`(무엇을 어떻게 그릴지) · `GET /api/phone/file/raw?…[&download=1]`(바이트)
  · `POST /api/phone/rename/<id>`(사이드바 이름, 0a4bdfff) · `POST /api/phone/end/<id>`(세션 끝내기 — `ControlApiService.closeSession`, Mac 사이드바 아래 「Ended from phone (<기기>): <세션>」, f683eafe r2) · `POST /api/phone/pin/<id>` `{ pinned }`(Pin to Top/Unpin — 토글 아닌 설정, `ControlApiService.setSessionPinned`) · `POST /api/phone/folder/<id>` `{ folderId | null }`(세션 폴더로 옮기기·빼기 — main 이 id 로만 확인 후 Control API `moveSessionToFolder`, 없는 폴더 404 `unknown_folder`; 둘 다 drive 만, 결정 0009 고침 2026-12-03). · 봇(결정 0009 고침 2026-12-18): 세션 목록 응답의 `bots`(Mac 사이드바 Bots 구역의 봇·그 봇 세션·상태·needs_you 수) · `GET /api/phone/bots/<name>/questions`(그 봇의 needs_you 질문, 가림, watch 도) · `POST /api/phone/bots/<name>/open`(`BotService.open` — 그 봇 집의 그 봇 세션만, 세션 id 답) · `POST /api/phone/checklist-items/read`(질문 읽음 표시, 조작 기기만) · `POST /api/phone/checklist-items/answer` `{ checklistId, itemId, askId?, text }`(체크리스트 패널 답 + 담당 봇에 알림, 봇 일감만 — 아니면 404 `not_a_bot_question`; 열기·답 drive 만).
  · 알림함(결정 0009 고침 2026-12-24, `phoneInbox.ts` · `PhoneInboxPanel.tsx`): `GET /api/phone/inbox`(모든 맥의 요청 + 봇에게 안 전해진 답, 가림, 링크는 가릴 것 없는 http/https 만·Mac 자기 주소 빼고·보기 전용엔 로그인될 수 있는 것도 뺌) · `POST …/inbox/read` `{ requests: [{ id, seenAt, clear? }] }`(화면에 보인 것만) · `POST …/inbox/send-again` `{ checklistId, itemId, answerId? }`(글은 Mac 에 있는 것, 한 번만 — 아니면 409; 둘 다 drive 만). 세션 목록 응답의 `needs` = 목록 머리 종의 숫자, 봇 질문 응답의 `sent` = 전해진 줄 모르는 답.
  만들기·크기 바꾸기 경로는 없다 · drive 만 이름 바꾸기·끝내기(결정 0009 2026-11-23 개정). 치는 경로는 `drive` 만, 그리고 세션 사건 기록에 `phone-input`(무엇을 했는지만, 글은 안 남김)
- **Autocron**(`phoneJobs.ts` · `PhoneJobsPanel.tsx`·`PhoneJobDetail.tsx`, 결정 0009 고침 2026-12-24): `GET /api/phone/jobs`(이 맥 + 다른 맥 사본, 가림, 폴더 없음) · `GET /api/phone/jobs/<mac|here>/<job>`(프롬프트·최근 실행 50개·`rev`, 그 맥이 안 주면 사본 + `copyOnly` 이유) · `POST …/<run|pause|resume>` `{ rev, press }`(drive 만, 바뀌었으면 409 `changed`, 답을 잃으면 504 `unknown`, 같은 `press` 는 한 번만, 없으면 404 `unknown_job`·`unknown_mac`). 만들기·고치기·지우기 경로는 없다
- **별표**(`phoneStars.ts` · `PhoneStarredPanel.tsx`, 결정 0032 고침 2026-12-26): `GET /api/phone/stars`(최근 200개 · `older` · 안 준 수 `macOnly`) · `GET /api/phone/stars/<id>`(보관한 글, 못 주는 별과 없는 별은 같은 404 `unknown_star`). drive·watch 같게 읽기만 — 다른 메서드는 403 `read_only`
- **Dock**(`phoneDock.ts` · `PhoneDockPanel.tsx`): 목록 원본은 Chrome 확장이다. main 이 `dock.sock` 에 고정 바이트 `{"cmd":"list","v":1}\n` 만 보내 받은 행을 **받은 순서 그대로** 넘기고, 폰도 정렬 코드가 없다(확장의 `src/lib/dockList.js` 를 사이드패널과 `list` 가 같이 쓴다). 폰 입력은 소켓에 안 간다, `open` 은 절대 안 보낸다(새로고침·`at` 변경으로 순서가 바뀐다). `status`: `live` · `chrome_off`(ENOENT·ECONNREFUSED) · `outdated`(2.5초 무응답·`ok:false`·프로토콜 다름, 30초 다시 안 묻음 — 0.6.x 호스트는 8초 뒤에야 답한다) · `error`(깨진 응답·2MB 초과). 마지막 목록은 메모리에만 두고 시각(`asOf`)과 함께 보인다. 동시 요청은 한 번, 1초 재사용. 폰 `key` 는 확장 키의 해시다 — 확장 키에 절대 경로가 들어 있어 그대로 내보내지 않는다. 파일 경로는 `docFor(key)` 로 main 안에서만 푼다(`.html/.htm/.xhtml`, 지워진 문서 거절). 설치 판정은 호스트 등록 파일 5곳·소켓, 시험은 `ARTIFACT_DOCK_SOCKET` 없으면 실제 소켓을 안 열고 404. 보기 전용 기기도 읽는다. 패널은 `?panel=dock` + `history` 항목 하나, 아래 세션은 마운트된 채라 닫으면 스크롤·입력 글이 그대로다. 세션 이름은 확장 기록의 `sessionId`(`artifact-open` 이 `CLIMANAGER_SESSION_ID` 를 싣는다)로 그때그때 찾는다
- **Chat**: 같은 프로세스에서 `ConversationService` 를 부른다(IPC 핸들러와 같은 함수). 질문 카드 글(화면에서 읽은 것)은 `maskSecretLines` 를 거친다.
  변경 알림은 `ConversationService.onChange` → `phoneConversationListeners`
- **Terminal**: `TerminalManager.attachRemote` — 있는 pty 에만 붙고(만들지 않음) 불변식 6 순서(flush → hold → 스냅샷 → 그 뒤 출력)를 따르되 서버가
  바로 확인하고 순서를 스스로 지킨다(폰 네트워크가 Mac 출력을 붙잡지 않게). 소켓은 `input` 만 받는다 — 크기 메시지는 `resize_not_allowed`.
  Mac 창이 크기를 바꾸면 `size` 로 알려 폰이 같은 칸 수로 다시 그린다. 폰은 Mac 칸 수로 그리고 폭에 맞춰 줄여 보인다(확대·가로 밀기)
- **알림**(`PhonePush.ts`, `web-push`): 폰 서버가 켜져 있는 동안 자기 `SessionScreenStatusPoller` 를 돌려 에이전트 세션의 질문 대기·5초 넘게 일한 턴의
  끝을 웹 푸시로. 이 맥 세션의 새 인박스 요청도(`InboxStore` `onNew` → `inboxAsks`, 세션마다 첫 것은 바로·1분 안의 나머지는 끝에 「N more requests」 하나, 반복은 아님, 그 1분엔 턴 끝을 안 알리고 질문은 알림). Mac 앞에서 앱을 쓰는 중(보이는·포커스된 창 + 2분 안 입력)이면 안 보냄, 세션당 1분에 한 번, 시험 알림은 늘. VAPID 키·구독은
  `userData/phone/{vapid,push}.json`(0600), 404/410 이면 구독을 지운다. 누르면 `/?session=<id>&view=chat`
- **폰 페이지**: 렌더러 두 번째 Vite 입구 `src/renderer/phone.html` → `src/renderer/src/phone/`(목록·서랍(768px 아래)·「Chat | Terminal」·키 바·입력줄·
  짝짓기·알림). Chat 은 데스크톱 `ChatView` 에 `phoneChatTransport`(fetch + WS)를 준다. 서버는 `out/renderer/.vite/manifest.json` 으로 phone.html 이
  싣는 청크만 낸다(데스크톱 입구·피드백 위젯 청크는 404). 매니페스트·서비스 워커·아이콘은 `src/renderer/public/phone/`
- **문서 보기·코멘트**(결정 [`0011`](../decisions/0011-phone-documents-in-a-sandboxed-frame.md)): Chat 의 `.html` 링크(줄 번호 없음) → `PhoneDocPanel`(`SessionScreen` 이 고른다, `report.html:42` 는 코드 보기) → `POST /api/phone/doc/open`
  (`phoneDoc.ts`, 판정은 `openGrantedFile`, 상한 64MiB, `drive` 만) → 토큰 주소 `GET /doc/<token>/<path>` 를 `sandbox="allow-scripts allow-forms allow-modals"` 칸(`PhoneDocFrame`)에서 연다. `/api/` 밖이다 — Chromium 은 칸의 사진 요청에 쿠키를 안 싣는다.
  문서 앞에 `phoneDocBridge.ts` 를 끼워 `localStorage`·클립보드·`execCommand('copy')`·`a.download` 를 부모로 보내는 메시지로 바꾼다(키트 수정 없음, 옛 보고서도 동작). 받은 글은 `DocSendSheet` 에 전부 보이고 **Send 를 눌러야** 기존 `chat/<id>/send` 로 간다
  (칸 `inert` · 열린 동안 새 메시지 무시 · 600ms 비활성). 코멘트 저장은 폰 `localStorage`(`phone-doc-store:<폴더 해시>:<문서>`, 문서당 256KB · 50문서)이고 주소 조각 `#seed=` 로 되돌린다(링크로 온 페이지는 저장값을 실어 다시 부른다). 순수 함수는 `docMessages.ts`. Dock 행도 같은 패널로 연다(`PhoneApp.tsx`, 입력 가능 기기만): 폰은 `POST doc/open {dock:key}` · `file?dock=key` 로 **키만** 보내고 main 이 `docFor` 로 경로를 푼 뒤 그 파일 하나만 4단계로 허락한다(`dockFileSource`, 나머지 단계는 그대로). 코멘트 받는 세션은 행의 세션(에이전트일 때), 없으면 시트에서 고른다. 지워진 행·링크 행은 안 열린다. 세션 없는 문서의 Mac 파일 링크는 열 대화가 없어 안내만 뜬다.
- 끄기: 설정 스위치 · 사이드바 「Phone on · n connected」의 ✕ · 앱 종료 → 서버 닫힘 + 모든 소켓 끊김. 기기 끊기는 그 기기 소켓·알림까지
- **세션 목록 순서 = Mac 사이드바 「All sessions」(List) 위→아래**(2회차). 따로 정렬하지 않는다 — main(`phoneSetup.listSessions`)이 사이드바의
  함수를 그대로 부른다: 사이드바가 세션을 그리는 순서(`sessionsInSidebarOrder` — 렌더러가 `sidebar-session-order` 로 알려 준 id 순서, 작업 공간
  끌어 옮기기는 렌더러에만 있으므로) → 고정 먼저·최근 본 순(`orderForAllSessions` + `RecentSessions`) → 세션 폴더 먼저(`groupBySessionFolder`,
  `SidebarAllSessions` 도 같은 함수). 폰(`sessionListLines.ts`)은 받은 순서를 그대로 그리고 Mac 처럼 폴더 머리글·고정 아래 줄만 끼운다. 렌더러 보고가
  오기 전에는 불러오는 순서(`workspacesInLoadOrder` — `get-workspaces` 와 같은 함수)
- **터미널 확대**: −/+/핀치로 고른 배율은 그 폰의 `localStorage`(`phone-terminal-zoom`)에 남는다(기기마다 따로). 없으면 폭 맞춤(기본). 좁은 화면에서
  고른 배율이 돌린 화면의 폭 맞춤보다 작으면 폭 맞춤으로 보인다. 확대 중엔 Mac 커서가 움직이면 보이게 스크롤한다(따라가기)
- **화면 폭으로 감싸기**(3회차, ovis mirror fold — `terminalFold.ts`·`PhoneTerminalFold.tsx`): 도구줄 ⤶ 를 켜면 xterm 격자는 그대로(입력·버퍼) 두고 안 보이게,
  화면 줄을 13px 글로 폰 폭에 감싸 다시 그린다. Mac 이 감싼 줄(`isWrapped`)은 합치고, 괘선만 있는 줄은 한 줄로 자르고, 틀의 오른쪽 끝(공백 뒤 `│`)은 버린다.
  끝을 따라가고, 위·아래 끝을 넘어 밀면 Mac 기록을 넘긴다. 선택은 `localStorage`(`phone-terminal-wrap`) — **기본은 꺼짐(폭 맞춤)**. PTY 크기는 안 바뀐다
- **앱 안 알림**(3회차, ovis droplet — `droplets.ts`·`DropletPill.tsx`): 폰 페이지가 열려 있는 동안 3초 목록 읽기에서 다른 세션이 새로 `waiting` 이 되거나
  (에이전트가) 1분 넘게 일하고 `idle` 이 되면 머리줄 아래 알약(z 70 — Chat z 45·서랍 60 위). 누르면 그 세션 Chat. ☰ 에 다른 세션 대기 수 배지.
  웹 푸시는 페이지가 앞에 있으면 안 뜨므로 그 빈자리를 메운다. Mac 에 새 메시지 없음
- **터치 화면**(3회차): `(pointer: coarse)` 면 `ChatView touch` — 열 때 입력칸 포커스 안 줌(키보드), Return = 줄바꿈·보내기는 버튼(ovis Composer). 데스크톱 그대로.
  키 바: Esc Tab ⇧Tab(CSI Z — Claude Code 모드 바꾸기) Ctrl ↑↓←→ ^C ⏎ 열 키가 폭을 똑같이 나눔, 화살표는 길게 누르면 400ms 뒤 50ms 마다 반복(ovis keyRepeat)
- **재연결**(3회차): 터미널·Chat 소켓 모두 250ms → 5s 로 늘리는 간격(10s 버틴 연결 뒤 처음부터), 화면·네트워크로 돌아오면(`visibilitychange`·`online`·`pageshow`) 바로
- **다른 맥의 파일**(0010·0011, 2026-12-27) `POST /api/phone/remote-file`은 세션의 SSH 대상에서 대화가 이름 댄 파일 하나만 가져온다(`RemoteFiles.fetchPhone`, 호스트 Python 3, 64 MiB). `phoneRemoteFiles.ts`는 기기와 세션에 묶인 임시 주소로 원문(`/api/phone/remote-file/raw`)과 격리 문서(`/doc/r-<token>/<name>`)를 제공한다. 원문은 요청 기기, 격리 문서는 열 때의 권한을 매번 확인한다. 대화에 나온 파일인지도 매번 검사하되 격리 문서 GET만 같은 주소에서 3초간 결과를 공유한다. 짝지은 기기는 기기 ID, Tailscale 주인은 로그인으로 묶는다. SSH는 전체 2개·주체당 1개, 미리보기와 내려받기는 각각 전체 4개·주체당 2개이며 10초간 전송이 멈추면 끊는다. 철회·종료·끄기 때 진행 중인 전송과 메모리 사본을 없앤다.
- **파일**([`../decisions/0010-phone-reads-only-what-the-chat-names.md`](../decisions/0010-phone-reads-only-what-the-chat-names.md), `phoneFiles.ts`·`phoneFileAccess.ts`): 입력 가능 기기만. 그 세션 Chat 에
  링크로 보이는 경로(`ChatView/chatMentions.ts` `mentionedPaths` — 화면과 같은 함수, 요청마다 계산)만 부탁할 수 있고, Mac 이 8단계로 판정한다: 역할 → `Sec-Fetch-Site` → 경로 모양(`..` 사라짐) →
  허락 출처 → `realpath`(libuv native) → 홈·임시·세션 폴더 → 금지 목록(요청·진짜 경로 둘 다, 소문자·NFC) → `O_NONBLOCK` 열기 + 일반 파일. 전부 비동기. 다른 경로(문서·Dock)는 `openGrantedFile(source, access)` 를 그대로 쓰고 4단계의 `grants` 만 준다.
  응답 `PhoneFileInfo`: `image`(10,000,000B 까지) · `text`·`html`(500,000B 까지, `maskSecretLines` `joinLines: false` — 줄 번호 그대로) · `download`(시스템 종류·앞 8KB 에 NUL·상한 초과). 받기 500MiB, 넘으면 413.
  raw: `CSP: sandbox` · `CORP: same-origin` · `no-store`, 사진만 `inline`, HTML 은 `application/octet-stream` + `attachment`. 철회하면 진행 중 받기도 끊는다. 사건 기록 `phone-file`(종류·크기만, 경로 없음).
  패널 `PhoneFilePanel.tsx`: `SessionScreen` 이 대화를 언마운트하지 않고 위에 얹는다(z 65 — 서랍 60 위, 알약 70 아래). 열 때 `pushState(같은 주소)`, 뒤로 가기로 닫힘, 왼쪽 끝 스와이프를 막는다
- 회귀: `t75-phone-unit.spec.ts`(접근 표·짝짓기·알림 규칙·키 바·카드 가리기·목록 순서·droplet·길게 누르기·재연결 간격·감싸기 줄) · `t76-phone.spec.ts`(앱 + 폰 창 — 가짜 Tailscale 상태 파일
  `CLIMANAGER_PHONE_TAILSCALE_STATUS`, 알림은 `CLIMANAGER_PHONE_PUSH_LOG`, 둘 다 시험 userData 일 때만 읽는다) · `t77-phone-text-size.spec.ts`
  (글씨 크기 세 모드 측정·확대 기억·Mac PTY 크기 그대로) · `t78-phone-quality.spec.ts`(터치 폰 — CDP 터치 에뮬레이션·`Input.dispatchTouchEvent`:
  앱 안 알림·Return 줄바꿈·키 반복·⇧Tab·감싸기, Mac PTY 크기·`resized` 그대로) · `t97-phone-file-unit.spec.ts`(파일 판정·경로) · `t98-phone-file-panel.spec.ts`(패널)

#### 13. CLI 세션 재개 (resume)
- 에이전트를 띄울 때 `--session-id`를 주입해 두고, 다음 실행에서 `--resume`로 **대화를 이어붙인다**
- **별칭도 인식한다** — 사용자가 `cldy`로 띄워도 `claude`로 판정한다. 시작 시 `zsh -ic alias`를
  한 번 읽어 매핑을 만든다(`CLISessionTracker.setAliases`). 실측 2026-09-25: 이게 없어서 템플릿으로
  연 세션은 id가 아예 안 붙었고, 재시작하면 **조용히 새 대화로 시작**했다
- **재개는 원본 명령으로** — `cldy --resume <id>`. `claude --resume`로 재조립하면 별칭이 들고 있던
  플래그(bypass 모드·모델 선택)가 사라진다
- `glm-on && cldy`처럼 앞에 준비 명령이 붙어도 마지막 명령으로 판정한다
- **사람이 친 줄은 셸이 읽을 때만 바꿔 친다**(2026-12-25). 무엇이 읽는지는 `shellPrompt.ts` `readerOf` 하나로 정한다 — 앱이 넣는 글을 셸에 안 넣는 판정(control-api.md)도, 다른 맥에 묻는 것도 이것이다. `claude`·`codex` 로 시작하는 줄의 Enter 만
  `shellPrompt.ts` `terminalReader` 에 묻는다: 앞의 프로그램이 스크립트도 `-c` 도 없는 셸이고(`-o extendedglob`·`--rcfile F` 처럼 값을 받는 옵션은 알아봄) 터미널이 줄 편집 모드(`-icanon` + `isig`, nu 처럼 `isig` 를 끄는 셸은 제 묶음에 혼자일 때)일 때만 셸이다(zsh·bash·sh·fish 4.10·nu 0.118 실측, xonsh·elvish 는 못 잼). 준비 중인 셸은 `icanon`, 에이전트의 raw 모드는 `-isig` 라 셸과 같은 묶음에 있어도 갈린다.
  모르면 친 그대로 보낸다 — 줄 편집기가 없는 셸(dash), 다른 맥의 터미널, 앞 줄이 들어간 지 250ms 안(셸이 아직 안 읽음), 앱이 다 보지 못한 줄(`LineGap` — 붙여넣기·Tab·화살표·⌃R·ASCII 밖 글자, T1517. 그 뒤가 에이전트뿐이어도 다시 치지 않는다). ⌃L 은 줄을 안 바꾸므로 다 본 줄이다. 줄이 어디서 시작했는지는 출력으로 안다(`noteOutput`): 줄 가운데에 프롬프트가 새로 그려지거나(`?2004h`) 프로그램이 닫혔다는 신호(`?1l`·`?1049l`)가 오면, 그 전에 친 글자는 누가 읽었는지 알 수 없어 못 본 것으로 친다(oh-my-zsh 는 Enter 마다 그 신호를 낸다). 데몬에서 이어받은 터미널은 Enter·⌃C 를 누를 때까지 못 본 줄이다(`noteTakenOver` — 새 프롬프트로는 안 풀린다). 친 그대로 나간 줄의 Claude 는 `ClaudeSessionSync` 가 찾는다.
  **찾은 Claude 의 명령**(`CLISessionTracker.commandOfFoundClaude`): 그 프로세스가 **실제로 받은 낱말**(`ps`)과 같은 줄만 적는다 — 친 줄, 없으면 세션에 저장돼 있던 명령(첫 말이 더 있어도 됨), 둘 다 아니면 `claude`. 견줄 때 별칭은 끝까지 풀고, 대화를 고르는 낱말(`--resume`·`-r`·`-c`·`--session-id`)은 뗀다. 같은 프로세스 안에서 대화만 바뀌면(`/resume`) 저장된 명령 그대로. 사람의 실행 스크립트로 떠 `ps` 에 다른 프로그램으로 보이면(`node …/launch.cjs`), 저장된 명령의 낱말이 그 안에 있고, 그 뒤에 다른 옵션이 없고, 그 앞(저장된 명령에 견줄 낱말이 없으면 받은 낱말 전체)에 권한을 정하는 옵션이 없을 때만 저장된 명령을 지킨다. 견줄 낱말이 있으면 그 앞에는 스크립트와 스크립트 자신의 옵션만 있어야 한다. 아니면 `claude`(T30·T167·T618).
  적은 줄은 config.json 에 남고 재시작 때 다시 쳐진다. 셸이 읽은 것이 확실하고 손으로 다 친 줄만 앞 명령까지 통째로 적고(그 뒤에 다른 줄이 들어갔으면 아님), 나머지는 **마지막 명령만** 아는 옵션까지 적는다(`claudeCommandAlone` — 앞 명령과 첫 말은 뺌, 저장돼 있던 줄과 똑같으면 그대로 둠, 값이 설정·규칙·사람의 글인 옵션과 모르는 옵션이 있으면 안 적음, `--add-dir` 은 경로 꼴인 값까지만, 다 적을 수 없는 줄이면 안 적음).
  Codex 는 레지스트리가 없어 나중에 찾을 수 없으므로, 앞이 셸이면(프롬프트든 바쁘든) 시작을 알린다 — 다 보지 못한 줄은 `codex` 부터만, 줄 가운데를 못 따라간 줄(⌃W·⌥⌫·Tab)은 `codex` 만. 다른 프로그램이 앞일 때 친 `codex …` 는 그 뒤에 **같은 낱말로 뜬** Codex 가 그 터미널의 앞에 보일 때만 알린다(줄 가운데를 못 따라간 줄은 견줄 낱말이 없어, Enter 뒤에 뜬 대화형 Codex 면 `codex` 만 알린다 — `codex exec`·`login` 은 아니다. `awaitCodexTypedAhead`: 0.25초부터 10초 간격까지, 15분, `codex` 부터만).
  **한계**: ① 앞이 로컬 tmux·screen 이면 그 안에 무엇이 도는지 알 수 없고 나중에 찾을 길도 없어, 앱이 다 본 줄은 셸 줄로 본다. 거기서 다 보지 못한 줄로 연 Claude 는 이어지지 않는다 — Enter 나 ⌃C 를 한 번 누른 뒤에 치면 이어진다. ② 셸이 네 겹 이상(`script` 안의 셸에서 다시 연 셸 등)이거나 다른 멀티플렉서 안이면 `ClaudeSessionSync` 가 못 찾아 Chat 과 이어 열기가 없다. ③ `$X`·`*` 처럼 셸이 바꾼 글은 견줄 수 없어, 미리 친 Codex 는 못 알아보고 Claude 는 `claude` 로 적는다. Node 로 도는 Claude 는 `ps` 에 `claude` 만 남겨 마찬가지다. ④ 다 보지 못한 줄은 앞 명령을 안 적으므로, 그 대화는 다음 재시작에 앞 명령 없이 열린다. ⑤ 맥의 bash 3.2 는 프롬프트마다 신호를 내지 않아, 줄이 어디서 시작했는지 출력으로 알 수 없다.
  묻는 동안 친 것은 `TerminalManager.heldInput` 이 순서대로 쥐었다 쓴다(`writeToTerminal` 도). 1.5초 안에 답이 없으면 모르는 것으로 보고 친 그대로 보낸다. 회귀는 `t1484-typed-agent-line-unit.spec.ts`(진짜 zsh·bash·screen 포함)
- 시작 시 `validateCliSessionIds()`가 Claude 대화 파일이 없는 id를 지운다 — 그래서 대화 기록 저장이
  꺼진 세션은 재개되지 않는다. 회귀는 `t17-session-resume.spec.ts`
- **Codex 자동 찾기**: `CodexSessionLocator` 공유 10초 타이머. 파일이 없어도 PID를 찾을 때까지 틱마다 비동기 ps를 재확인하고 확인 전에는 저장하지 않는다(최대 15분). 확인한 PID·시작 시각은 고정하고 생존은 kill(pid, 0). 머리 시각 날짜 ±1일 파일을 캐시하고 새 후보에만 비동기 lsof(-nP), 실패(null)는 자동 연결을 미루고 재시도한다.
  같은 실경로·source cli/vscode/없음·시작 −2초~+30초·미연결 id가 후보. 파일 보유 프로세스 우선, 없으면 머리 이전 가장 늦은 시작. 같은 폴더 시작이 10초 이내로 모호했던 파일은 영구 자동 제외하며 필요한 종료 시작 시각도 판정에 남긴다. 같은 터미널 대체 때 옛 시작 시각을 빼고 오래된 무관 항목은 정리한다. 명시적 UUID resume(붙여넣기 포함)는 후보일 뿐이고, 실제 전경 argv의 UUID·파일·폴더·다른 세션의 연결 여부를 확인한 뒤 저장한다. node 실행기·네이티브 codex 이름은 같은 판정기를 쓰며 불일치는 시한까지 재시도한다.
- **수동 연결**: 사이드바 세션 우클릭 「Connect to agent conversation…」. `AgentConversations`가 목록과 연결을 IPC·REST·MCP에 공통 제공한다. Claude가 앞이면 종료 안내, Codex 앞의 Claude 줄은 force와 무관하게 거절, 파일 보유 Codex는 그 대화만, 미보유 Codex의 같은 도구 대화는 Started here 또는 경고 뒤 Connect anyway. 전경 조회 실패는 unknown으로 거절. 다른 프로그램에서는 저장만.
  수동 Connect & resume은 저장하고 명령을 Enter 없이 입력한 뒤 터미널을 선택·포커스하며 「Press Enter in the terminal to resume.」를 알린다. 첫 응답은 typed:true/resumed:false이고 실행은 사람 또는 화면을 확인한 API 호출자가 Enter로 한다. 미러 flush 뒤 질문을 거절하고, 입력 추적의 text/uncertain으로 작성 중인 글을 판정한다. 화면은 알려진 이어짐 프롬프트(dquote> 등)에만 쓰며 일반 프롬프트 기호는 추측하지 않는다. OSC/DCS·포커스·DSR 응답은 입력에서 걸러낸다. 글이 있거나 편집 상태가 불확실하면 409와 Enter 또는 Ctrl+C 안내를 보여준다. 글을 지우는 경로는 없다. 입력 직전 셸을 다시 확인한다. `typed:true`는 Enter 없는 명령 입력이며 이번 요청이 실행했다는 뜻이 아니다. 실제 실행은 이후 전경/출력·대화 추적으로 확인한다. 입력 판정이 빗나가 글이 붙더라도 수동 Connect가 Enter를 보내지는 않는다. API 입력은 AI 표시·호출자 관계를 기록한다.
  기본 명령은 저장값 → 호환 initialCommand → 전경 argv → 도구 이름 순으로 고르고, 별칭은 풀어 판정하되 안전하면 별칭을 유지한다. 공용 `shared/agentCommand.ts` 판정은 storedCommand와 inputCommand를 구분한다. 확실한 프롬프트/옛 UUID는 입력에서 제거하고(프롬프트 앞뒤의 아는 옵션은 지키고, Codex 의 그림 `-i` 는 뒤의 낱말을 모두 값으로 받으므로 프롬프트와 함께 뺀다), 모르는 옵션이나 불완전한 값은 저장 원문을 유지하면서 입력만 도구 이름과 `SAFE` 옵션(권한을 줄이거나 권한과 무관한 것)으로 바꾼다(값만 잘라 플래그를 남기지 않음). 못 읽는 것이 프롬프트 뒤에 있으면 앞의 폴더·환경·별칭·옵션은 남기고 권한을 주는 옵션(`WIDENS`)은 뺀다 — 별칭이 그런 옵션을 가지면 풀어서 그것만 뺀다. 이때는 저장도 입력할 명령으로 한다. 전경 argv 는 따옴표가 없어 프롬프트 앞까지만 읽고, 프롬프트는 저장하지 않는다. `$` 준비 구간은 원문을 유지하고 마지막 구간만 판정한다. 시작 때 cliCommand를 고쳐 쓰지 않는다. 첫 창은 별칭 읽기를 기다리지 않고, 별칭이 필요한 재시작은 입력 직전 `get-session-resume-command` IPC에서 별칭 준비를 기다린 뒤 읽기 전용으로 판정한다. 세션 재시작은 기존처럼 Enter를 포함한다. 직전 main의 getPendingInput에 글/불확실성이 있으면 입력하지 않고 「Your text is still on the line — resume was not typed」를 알린다. 복원 준비부터 입력 시도 완료 전까지 Connect는 input_busy다. 재시작 전용 입력은 이미 알려진 id를 새 수동 resume으로 다시 저장하지 않도록 CLI 재연결 관찰을 우회한다(새 PTY에서만, 재부착 때 입력 없음). Claude id를 처음 동기화할 때 저장 명령이 없으면 판정 가능한 initialCommand의 준비 구간도 보존한다. Claude projects 루트 자체를 읽지 못하면 id는 보존하고 Codex 검사는 계속한다. 루트 안의 일반 파일(.DS_Store 등)은 검사에서 제외한다.
- **Codex 안에서 바뀐 대화**: 이은 뒤에는 `CodexSessionLocator.follow` 가 30초마다 ps 1번 + lsof 1번(세션 수와 무관)으로, 앞에 있는 codex 프로세스가 **직접 쥔** 대화 파일 중 그 프로세스가 뜬 뒤 사람이나 모델이 마지막으로 말한 것으로 저장값을 옮긴다(`/new`·`/resume`·`/fork`). 시각은 파일 mtime 이 아니라 끝 256KB 안의 마지막 `response_item`(developer 제외) 기록의 시각이고, 쥔 것 중 하나라도 읽히지 않으면 옮기지 않는다. 그래서 열어만 본 대화와 첫 말 전의 새 대화로는 옮기지 않는다. 마지막으로 말한 것이 다른 폴더·다른 세션의 대화면 그대로 두고, 하위 에이전트 파일은 첫 줄의 source 로 뺀다. 사람이 연결한 것(`cliSessionPinnedAt`)은 그 codex 가 도는 동안 연결 뒤에 시작한 대화로만 바뀐다. 저장 직전에 ID·연결 시각·셸 PID 가 조회를 시작할 때와 같은지 다시 본다.
- **한계**: 옵션 없는 `codex` 는 공용 app-server 가 파일을 쥐어 안에서 바꾼 대화를 따라가지 못한다. 앱에는 이미 이어진 세션의 연결 메뉴가 없어 `clim connect`(REST)로 잇는다. 시작→머리 표본은 5개뿐이므로 10초 밖 겹침의 시간 기반 오연결 위험은 `[codex-session] delta` 로그로 관찰한다. 실제 Codex 16분 무입력 시험은 메타데이터 파일이 312초에 먼저 생겼으므로 첫 파일 자체의 15분 초과 지연은 시계 fixture로만 검증했다. Mac과 인증 Control API 전용이며 폰에 새 경로는 없다.
- **id 는 Claude 가 실제로 쓰는 대화를 따라간다** — Claude 안에서 `/resume` 하면 새 id 로 옮겨 가고 주입한 id 에는 대화 파일이
  생기지 않는다(2.1.296 실측). 그대로 두면 재시작 때 id 가 지워져 템플릿이 새 대화로 시작한다. `ClaudeSessionSync` 가 10초마다
  `<CLAUDE_CONFIG_DIR|~/.claude>/sessions/<pid>.json` 을 읽어, 셸에 가장 가까운 Claude 프로세스의 `sessionId` 로 저장값을 맞춘다
  (Claude 가 띄운 Claude 는 더 깊어서 무시). 훅 설치와 무관하다. 회귀는 `t30-claude-session-sync.spec.ts`

## Data Flow

```
User Action (Renderer)
  → IPC Call (Preload)
    → IPC Handler (Main)
      → electron-store (Persistent Storage) / simple-git / gh CLI
        → Response to Renderer
          → UI Update
```

## Terminal Session Lifecycle

1. 사용자가 세션 추가 요청
2. Main process에서 UUID 생성 및 세션 정보 저장
3. Renderer에서 TerminalView 컴포넌트 생성
4. TerminalView가 mount 시 `terminal-create` IPC 호출
5. TerminalManager가 node-pty 프로세스 생성 — 이미 살아 있으면 건너뛴다. 새로 띄울 때 디스크 히스토리가 있으면 미러에 먼저 깔고
   구분선까지 스크롤백으로 올려 빈 화면에서 시작한다(Claude 리페인트가 화면 줄을 지우므로)
6. 응답 `{ existed, snapshot, snapshotSize, attachToken }` — 그 사이 출력은 보류된다. 뷰는 `snapshotSize` 로 xterm 을 맞춘 뒤 쓴다. TerminalView 가 snapshot 을 쓰고 리스너를 단 뒤
   `terminal-attached(id, token)` 를 보내면 보류분이 나간다. `existed` 면 시작·resume 명령을 입력하지 않는다
7. pty 데이터를 `terminal-output-{id}` 채널로 브로드캐스트(4ms 배칭)
8. 해당 TerminalView가 xterm.js에 데이터 렌더링

## Storage Schema (electron-store)

```typescript
{
  workspaces: [
    {
      id: string,
      name: string,
      path: string,
      sessions: [
        {
          id: string,
          name: string,
          cwd: string,
          type: 'regular' | 'worktree',
          createdAt?: number,         // When this Mac created the session record
          terminalStarted?: boolean, // True after its first pty, even after exit
          memo?: string,              // Session memo text — page 1
          memoPages?: string[],       // Memo pages 2..n (older builds ignore it)
          memoStars?: { pages, at },  // Memo pages marked important, on this Mac only
          memoEditedAt?: number,      // When the memo's words last changed; unset = not known
          isPinned?: boolean,         // Kept at the top of the sidebar's All sessions list (unpinned = no field)
          putAway?: string,           // Hidden by a person with what was under it: the id it was hidden with (6781dcc3); not Autocron's `hidden`
          cliSessionId?: string,      // Claude: --session-id we injected · Codex: id found in its rollout (CodexSessionLocator)
          cliToolName?: string,       // 'claude' (resume: <cmd> --resume <id>) · 'codex' (resume: <cmd> resume <id>)
          cliCommand?: string,        // What started it (`cldy`) — resume repeats this, not `claude`
          sessionFolderId?: string,   // All sessions view folder it also sits in (SessionFolders); a missing folder = none
          templateId?: string,        // Template it was opened from — sidebar row shows that template's logo (after 1.33.0; sessions opened before have none)
          openInChat?: boolean,       // A new session that starts on Chat (shared/agentCommand newSessionOpensInChat: the template's openIn, else settings.newSessionView — Chat when unset; only a local Claude Code/Codex command) — App switches it to Chat once (hooks/useSessionViewMode applyOpenInChat), main deletes the flag (clear-open-in-chat), and watchOpenInChatStart puts it back on the terminal if only the shell is in front at 10 s and 20 s (session-shell-in-front)
          aiControl?: { client: string, since: number }  // Mark: an AI works in this session (Control API)
        }
      ],
      createdAt: number,
      isPlayground?: boolean,
      parentWorkspaceId?: string,  // Worktree인 경우 부모 workspace ID
      worktreeFileId?: string | null,
      branchName?: string          // Worktree의 브랜치명
    }
  ],
  playgroundPath: string,
  customTemplates: TerminalTemplate[],  // each may carry logo?: 32×32 PNG data URL (picked PNG/SVG shrunk in the renderer, utils/templateLogo.ts) and openIn?: 'terminal' | 'chat' (how new sessions first show; unset = settings.newSessionView, Chat when that is unset too)
  gettingStarted?: { startedAt, dismissed, done: { folder?, agent?, chat? } },  // first-run checklist (shared/gettingStarted.ts) — own key, not inside settings
  settings: UserSettings,           // settings.controlApi = { enabled, port }
  controlApiToken?: string,         // Kept outside settings so a stale save-settings cannot rotate it
  remoteHosts?: [{ id, name, target, defaultCwd?, enabled, claudeAccount?: { mode: 'aswap' } | { mode: 'fixed', name }, createdAt, updatedAt? }],  // Settings › Remote hosts (RemoteHostStore, decision 0021) — own key and IPC, not inside settings; a session keeps its own remote.host
  sessionFolders?: [                // All sessions view folders (SessionFolders) — membership is on the session
    { id: string, name: string, isExpanded?: boolean, createdAt: number }
  ],
  sessionRelations?: [              // Related sessions — one record per pair, either direction
    { from: string, to: string, kind: 'opened' | 'connected' | 'manual', at: number, dismissed?: boolean,
      anchor?: { turnTs: string | null, turnIndex?: number } } // Optional fork reply; older relations have none
  ],
  inbox?: [                         // Inbox — requests sessions sent for the user's hands (InboxStore), newest first
    { id: string, sessionId: string, kind: 'login' | 'review' | 'question' | 'other', text: string, url?: string,
      at: number, createdAt: number, readAt?: number, client: string }
  ],                                // ≤200 · read ones dropped after 7 days (startup) · a closed session takes its own
  checklists?: [                    // Header checklists — belong to no session (ChecklistStore), header order
    { id: string, title: string, starred?: boolean, tags?: string[], workspaceId?: string, due?: 'YYYY-MM-DD',
      items: [{ id: string, text: string, doneAt?: number, due?: 'YYYY-MM-DD' | 'YYYY-MM-DD HH:MM', createdAt: number }],
      createdAt: number, updatedAt: number, client: string, createdBy?: string }
  ]                                 // ≤100 checklists × ≤100 items, refused beyond · removed only by hand · a removed workspace drops only workspaceId
}
```

폰 연결(`settings.phone = { enabled, port }`)의 비밀은 config.json 이 아니라 `userData/phone/` 에 둔다 — `devices.json`(기기 토큰 해시) ·
`vapid.json`(웹 푸시 키) · `push.json`(구독), 모두 0600.

디스크에 따로 두는 것: `userData/scrollback/<sessionId>.ans` — 터미널 히스토리 스냅샷(이스케이프 시퀀스, 최대 2000줄).
사이드바 세션이 지워지면 같이 지우고, 시작 때 고아 파일을 정리한다.

## IPC Communication

#### Workspace Management
- `get-workspaces(restoring?)` — 시작할 때는 `true` 로 저장된 목록부터 불러 세션을 이어받는다. 지정 홈의 행과 세션도 첫 목록에 있다. 경로를 확인하는 동안 응답에만 `pendingHomePath`를 붙인다. 탭과 분할 칸은 유지하고 그 홈에서 새 터미널을 띄우는 일만 미룬다. 지정 폴더가 없으면 기본 홈으로 연다. T1782
- `sync-worktree-workspaces(onlyFolder?, mode?)` — Startup and retries (`saved`) check only parents with saved worktrees. Reload Worktrees (`reload`) passes the selected repository’s path as `onlyFolder`, using the parent repository for a worktree row. It adds unlisted worktrees on branches without opening shells. If the list changes during the scan, the app asks the user to run Reload Worktrees again. T1953–T1955. 응답이 온 부모부터 저장한다. 응답 없는 부모는 저장된 자식을 유지하고 Reload에 실패를 돌려준다. 사라진 부모는 건너뛴다. Git 목록과 등록 경로가 다르면 비동기로 실제 경로를 비교한다. `worktreeEdits.ts` 가 부모별 추가·삭제 시작과 끝, 저장된 줄 변경을 세어 겹친 조회는 버리고 다시 묻는다. T1783
- `worktrees-changed` (main → 창, `{ added, removed, updated }`) — 해당 부모에서 실제로 가져온 줄, 빠진 id, 바뀐 브랜치만 보낸다.
- `workspace-read-delay` (main → 창, `{ folder, retry, treesDone }`) — `workspaceReads.ts` 는 폴더별 한 건씩 확인한다. 4초 뒤 처음 한 번만 알리고 늦은 답도 쓴다. 60초에도 응답이 없는 Git은 종료하고, 앞선 확인이 끝난 뒤 1분을 쉬고 다시 묻는다. `treesDone` 이면 그 부모의 늦은 답을 이미 처리했다. T1780 · T1781
- `add-workspace`: 폴더 선택 다이얼로그로 워크스페이스 추가
- `add-worktree-workspace`: Worktree workspace 생성 (NEW)
- `remove-workspace` — 줄을 지울 때 그 줄의 로컬 터미널도 종료한다. 숨은 예약 세션도 포함한다. T1939 · T1940
  - 작업 트리를 만들거나 처음 가져올 때 `.git` 파일의 inode와 생성 시각을 `worktreeFileId`에 저장한다. 읽지 못하면 `null`이다. 동기화는 아래 조건으로 확인한 구버전 줄에만 식별자를 채운다. 이미 저장한 값은 `null`도 바꾸지 않는다.
  - 실제 경로, Git 목록, 식별자를 대조한다. 브랜치가 있으면 저장된 브랜치와 줄 이름도 일치해야 한다. 식별자 필드가 없는 구버전 줄은 브랜치가 맞고 `.git` 변경 시각이 등록보다 앞서야 한다. 확인하지 못하거나 다른 줄도 쓰는 폴더는 줄만 지우고 `{ notice }`로 알린다.
  - 다른 줄의 경로는 총 4초까지 확인한다. 모두 확인한 뒤에만 강제 삭제를 허용한다. 위 조건을 만족한 구버전 줄이거나 식별자와 브랜치가 일치하고 Git이 사용 가능하다고 한 트리여야 한다. Git이 삭제를 거절하면 줄·브랜치·세션을 유지하고 `{ error }`를 돌려준다. Git은 폴더를 다 못 지워 실패해도 워크트리 등록은 지운다. Git이 그 폴더와 까닭 하나만 말하면 `{ error }`가 등록은 지워졌고 폴더를 다 지우지 못했다고 하며 경로를 알린다. 등록 폴더까지 못 지워 두 번 말하거나, 말이 번역되어 읽지 못하면 전과 같은 말이다. T2125
- `add-session`: 터미널 세션 추가
- `remove-session`: 터미널 세션 삭제
- `end-session-with-undo(workspaceId, sessionId)` → `true` 면 15초 기다림(0036), `false` 면 렌더러가 평소대로 끝냄 · `undo-session-end(sessionId)` · `get-ended-sessions` · `ended-sessions-changed`·`session-restored`(main → renderer). 저장 키 `endedSessions`
- `toggle-folder-expanded`: 사이드바 폴더 하나 펼침/접힘 전환(저장됨)
- `set-folders-expanded`: 여러 폴더의 펼침 상태를 한 번에 저장 — 전체 접기/복원용
- `update-session-memo`: 세션 메모 저장(닫힌 세션이면 `closedMemos` 의 그 메모)
- `star-memo-page(sessionId, pages, index, on)` → `{ pages, at }`(지금 별) 또는 null(그런 메모 없음) · `memo-starred` (main → 모든 창): 별이 있거나 있던 메모가 바뀔 때
- `closed-memos-list` → `ClosedMemo[]`(최근에 닫은 순서) · `closed-memos-remove(sessionId)` · `closed-memos-changed` (main → 모든 창): 바뀔 때마다 전체 목록
- `toggle-pin-session`: 세션 고정(All sessions 맨 위) 켜기/끄기 — 새 값을 돌려준다
- `get-session-folders` · `create-session-folder` · `rename-session-folder` · `remove-session-folder`(세션은 그대로) · `set-session-folders-expanded` · `move-session-to-session-folder`(`null` = 폴더에서 뺌) · `reorder-session-folders`(머리 줄 끌기 — 부른 순서, 창이 몰랐던 폴더는 뒤에 남음, fb-1204 d1e412b7): All sessions 세션 폴더(`SessionFolders`). 창이 바꾼 것은 방송하지 않고 렌더러가 제 사본을 고친다. Control API 가 바꾼 목록은 `session-folders`(main → renderer, 새 목록)로 알린다(`useSessionFolders` 가 구독)

#### Settings
- `get-settings` · `save-settings`(통째 저장 — main `commitSettings` 가 적용, 바로 적용되는 넷(`LIVE_SETTINGS` — phone·controlApi·agentHooks·usageAlerts)은 main 값 유지) · `settings-changed`(main → 창, Control API `PATCH /v1/settings` 뒤에만 — `{ changed, settings, previous }`. 메인 창·열린 Settings 가 바뀐 키만 받는다: 둘 다 설정을 통째로 다시 저장하므로 안 받으면 옛 값을 되돌린다. 창이 저장한 것은 방송하지 않는다)

#### Git Operations
- `git-list-branches`: 브랜치 목록 조회 (브랜치 메뉴)
- `git-current-branches`: 여러 폴더의 지금 브랜치 이름 — 워크트리를 숨기면 브랜치와 봇 경로는 파일부터 읽는다. 표시하면 Git이 응답한 폴더는 앱을 끄거나 읽기가 4초를 넘길 때까지 파일을 바로 읽는다. 부모가 돌려준 워크트리 목록도 응답으로 친다(locked · prunable 제외). 저장소 안이라는 답은 1분 안에 한 번만 다음 워크트리 목록 조회에 쓴다. 파일로 알 수 없을 때만 Git에 브랜치를 묻는다. 시간 안에 답이 없으면 해당 자리에 `undefined` 를 보내 직전에 표시한 이름을 유지한다.
- `git-ask-current-branch`: 폴더 하나의 지금 브랜치를 git 에 새로 묻기 (Pull from main)
- `git-checkout`: 브랜치 전환
- `git-status`: Git 상태 조회
- `git-commit`, `git-push`, `git-pull`: Git 기본 작업

#### GitHub Operations (NEW)
- `gh-check-auth`: GitHub 인증 상태 확인
- `gh-push-branch`: 브랜치 푸시
- `gh-create-pr-from-worktree`: Worktree에서 PR 생성
- `gh-list-prs`: PR 목록 조회
- `gh-workflow-status`: GitHub Actions 상태 조회

#### System Monitor
- `get-system-info` → `SystemInfo`: CPU·RAM·디스크(데이터 볼륨)·배터리·가동 시간·세션 수. 헤더 버튼이 여는 앱 탭 `app:monitor`(`SystemMonitorPage.tsx`, fb-1203 b5891d5d — 팝오버였다)가 앞에 올 때·Refresh 때만 읽는다 — 뒤에 있는 동안 본문을 내려 0번. CPU 는 `os.cpus()` 를 0.5초 간격으로 두 번 읽어 전체·코어별(`perCore`)로 계산한다(`cpuUsageBetween`) — 예전 `top -l 1` 은 한 번 찍은 짧은 표본이라 놀고 있는 Mac 에서도 실행마다 35~67% 로 흔들렸다(fb-1129 2eef9f1a). 코어 수 글은 Apple Silicon 이면 `sysctl hw.perflevel0/1.logicalcpu` 로 「10 cores (4 P + 6 E)」(`coreSummary`). 앱을 막 띄운 직후 첫 읽기는 pty 복원 부하로 정말 100% 일 수 있다(같은 순간 밖에서 잰 값과 일치 확인)
- 자원 기록([`../decisions/0038-a-history-of-who-used-this-mac.md`](../decisions/0038-a-history-of-who-used-this-mac.md)): `resources-macs` → 이 맥 이름과 다른 맥들 · `resources-now(macId)` · `resources-history(macId, { range } | { from, to, points })` · `resources-at(macId, { time, limit })` — `macId` null 은 이 맥(main 이 바로 답), 아니면 그 맥의 `/v1/resources…`. 답은 `{ ok, value } | { ok: false, message }`(`src/shared/resources.ts`). 위 네 칸은 기록이 돌면 모두 기록의 한 번 읽기(15초)에서 오고, 없으면 모두 `get-system-info`(탭이 앞에 올 때 한 번)에서 온다 — 섞지 않는다(`nowWords.ts` `tilesNow`). 코어 이름 글·배터리·가동 시간은 늘 `get-system-info`
- `resources-app-version(macId)` → 그 맥에서 도는 CLI Manager 의 판 또는 null. 이 맥은 `app.getVersion()`, 다른 맥은 `GET /v1/health` 의 `version`(옛 판도 답한다). 탭이 앞에 있는 동안 다른 맥을 읽는 1분마다 함께 묻는다. 맥 이름 옆에 보이고, 방금 판을 답한 맥 가운데 가장 새 판보다 낮으면 「older」 를 붙인다(`src/shared/appVersion.ts` `newerVersion`). 자원을 못 답하는 옛 판도 판은 답하므로 견준다. 판을 답하지 않은 맥은 이번 실행에서 마지막으로 들은 판만 흐리게 보이고 견주지 않는다
- `get-status-report` → `StatusCommandResult`: 모니터 탭의 「Queues」 칸(이 맥을 볼 때만, 자원 기록 아래). 탭이 뒤로 가면 본문을 내리므로 진행 중이던 동작 확인 단계(Cancel 확인 등)와 펼친 줄은 사라진다 — 뒤에서 읽기 0번을 지키는 대가(#261 리뷰). main 이 저장된 `settings.statusCommand` 를 로그인 셸로 돌리고(20초 상한, 렌더러는 명령을 넘기지 않는다) 출력의 `StatusReport` v1 JSON 을 읽는다(`main/statusCommand.ts`). 0 이 아닌 종료도 JSON 이 있으면 리포트로 친다(`queues status --json` 은 막힌 줄이 있으면 3). 모르는 상태는 `error`, 개수는 앱이 다시 센다. 비어 있으면 `{ configured: false }` 로 칸이 없다. 앱은 줄 이름을 모른다 — 모양만 안다. 열 때·Refresh 때만 돈다(같은 순간 두 번 열면 한 실행을 같이 쓴다). 줄마다 `actions`(빈 칸 = 읽기만), 행마다 지금 내건 동작 — 패널은 배지만 단다(`Read only`/`Manage · …`). 동작 실행은 Control API `POST /v1/queues/…` 뿐이고 `statusActionCommand` 가 있어야 한다(결정 0014, `createStatusService` 를 IPC 와 API 가 같이 쓴다)

#### Window
- `window-header-compact(compact)` (renderer → main, 받기만): 메인 창 머리 줄이 분할 보기의 h-6 인지. macOS 에서 main 이 신호등을 그 줄 가운데로 옮긴다(`setWindowButtonPosition` — 보통 {15, 21}, 분할 {15, 13}). 메인 창이 보낸 것만 받는다(Grid 창도 App 을 그린다). 렌더러는 신호등 자리 `TRAFFIC_LIGHTS_CLEAR_X`(84)를 사이드바 머리 줄 왼쪽, 사이드바를 닫으면 메인 머리 왼쪽에 비워 둔다(91fce7bf r2)

#### Feedback Widget
- `feedback-relay`: 피드백 위젯의 요청을 main 이 `Origin: https://desktop.climanager.solhun.com` 으로 보낸다. `https://*.supabase.co/functions/v1/dp-agentation-ingest/…` 의 GET·POST 만 허용하고, 실패는 던지지 않고 `{ error }` 로 돌려준다(렌더러 쪽이 던져서 위젯 큐가 재시도하게 한다)
- `shell-peek(sessionId)` → `ShellPeek { lines: StyledLine[] }`(`shared/terminalStyle.ts`): Board·Map 세션 칸의 셸 화면 — 미러의 마지막 200 논리 줄을 색 묶음으로, 제보와 같은 가림(논리 줄 통째로, 바뀐 줄은 색 없이). pty 에 붙지 않는다. 모르는 id·문자열 아님 → `lines: []`
- `feedback-terminal-context(sessionId | null)` → `FeedbackTerminalContext`: 창 사건(`appEvents`)과 그 터미널의 상태·사건·최근 200줄(비밀값 가림). 모르는 id·문자열이 아닌 값이면 `terminal: null`. 제보를 보낼 때 위젯이 부르고, 2초 안에 답이 없으면 그 정보 없이 보낸다

#### Agent Integration (NEW)
- `get-hook-state`: 디스크 실측 기반 설치 상태 조회 (의도가 아니라 **실제 상태**)
- `set-hook-integration`: 훅 설치/제거 (끄면 원래 커맨드로 복구)
- `get-agent-status-snapshot` / `agent-status-update`: 터미널 상태 조회·브로드캐스트
- `agent-status-observed`: 렌더러가 관측한 상태 보고 (우선순위 판정은 main이 담당)
- `get-session-screen-statuses` / `session-screen-status` (main → renderer): 화면으로 읽은 사이드바 상태 점. 메시지는 `{ enabled, reset, changes }` — 켜고 끌 때 `reset`, 그 사이엔 바뀐 세션만. 끄면 아무것도 안 온다
- `get-usage-snapshot` / `usage-update` / `usage-threshold`: 사용량 조회·브로드캐스트·임계값 알림
- `get-usage-list` → `UsageList`(목록) · `get-usage-bar` / `usage-bar-update` → `UsageList`(막대)
- `set-usage-alerts`: 알림 임계값 저장

#### Diff Review (NEW)
- `git-diff-summary`: 변경 파일 목록 (untracked 포함)
- `git-file-diff`: 단일 파일 unified diff
- 리뷰 코멘트는 Chat 과 같은 `chat-send` 로 보낸다 — 에이전트에게 한 메시지로 가고, 일하는 중이면 대기열, 거절되면 글과 고른 줄이 창에 남고 까닭이 보인다(T1518)

#### AI Control API (NEW)
- `get-control-api-state` / `set-control-api`: 서버 실제 상태 조회 · 켜기/끄기/포트 적용 (즉시 반영)
- `regenerate-control-api-token`: 토큰 재발급 (기존 클라이언트 연결 끊김)
- `control-api-release-session`: AI 표시 떼기 — 세션은 유지. 사이드바 "Disconnect AI" 메뉴가 2026-11-28 빠져 지금은 부르는 창이 없다(API `release` 와 같은 일)
- `control-api-session` (main → renderer): API가 세션을 열기/닫기/갱신/포커스했음을 알림

#### Related Sessions
- `get-session-relations` → 보이는 관계(`dismissed` 제외) · `session-relations` (main → renderer): 바뀔 때마다 전체 목록
- `add-session-relation(from, to)` / `remove-session-relation(a, b)`: 손으로 추가·빼기(빼기는 `dismissed` 표시)
- `get-recent-sessions` → 최근 본 세션 id(최신이 앞, 최대 20 — `RECENT_SESSIONS_MAX`) · `push-recent-session(id)`: 렌더러가 보는 세션(분할이면 포커스된 칸)이 바뀔 때 보고. 저장 키 `recentSessions`(config.json). 닫힘·시작 때 정리, 없는 세션은 탭이 숨김
- `get-session-tabs` → `{ ids, activeId, previewIds }`(메인 칸 맨 위 탭 줄, 왼쪽부터 · `previewIds` = 그중 임시 탭, 없으면 모두 고정) · `set-session-tabs(state)`: 렌더러가 순서를 갖고 통째로 저장. 저장 키 `sessionTabs`(config.json, `SessionTabs.ts` · 규칙은 `shared/sessionTabs.ts`). 세션이 닫히면 그 탭을 지우고(보던 탭이면 `activeId` 도, 남는 탭의 임시 표시는 그대로 — `withTabIds`), 시작 때 없는 세션을 정리. 메인 창만 읽고 쓴다(그리드 창은 같은 App 을 그리지만 건드리지 않음)
- 이름 바꾸기 키는 현재 세션 탭의 기존 편집기를 연다. 분할이면 활성 칸을 쓴다. 키보드가 사이드바 행에 있거나 세션 탭이 없는 경우는 사이드바의 기존 편집기를 쓴다. 숨은 행은 편집하는 동안만 사이드바에 띄운다(T1583).
- `sidebar-session-order(ids)`(renderer → main, `send`): 사이드바가 세션을 그리는 순서(`sessionsInSidebarOrder`)의 id. 순서가 바뀔 때만, 주 창만 보낸다. main 은 메모리에만 두고 폰 세션 목록의 첫 단계로 쓴다
- `peek-sessions(ids)` → `SessionPeek[]`: 상태·질문 대기·마지막 줄. 읽기만 한다 — API 읽기와 달리 AI 표시를 붙이지 않는다

#### Inbox
- `get-inbox` → `InboxRequest[]`(최신이 앞, 읽은 것 포함) · `inbox` (main → renderer): 바뀔 때마다 전체 목록. main 은 같은 때 Dock 배지(안 읽은 수)를 고친다
- 세션 공지(결정 0025): `get-notices` → `NoticeView[]`(세션마다 상태 포함) · `notices` (main → renderer, 값 없음): 공지나 세션 상태가 바뀌었다는 신호만 — 받으면 `get-notices` 를 다시 읽는다 · `create-notice`·`update-notice`·`release-notice`·`remove-notice` → `{ ok } | { ok: false, message }` (Control API 와 같은 검사, `ControlApiService` 를 그대로 부름)
- `mark-inbox-read(id)` · `mark-inbox-all-read`: 요청 띠의 「Mark as read」 · 「Mark all read」. 세션을 열거나 보는 것으로는 읽지 않는다(1.22.0, 제보 b165acc4 — 그 전에는 `mark-inbox-sessions-read` 로 보이는 세션을 읽었다)
- 코드: `src/main/InboxStore.ts`(저장·검사) · `ControlApiService.notifyInbox`(API) · `hooks/useInbox.ts` · `components/Inbox/`(종·목록·행 점). 계약은 [`control-api.md`](control-api.md) 「Inbox」

#### Starred messages
- `stars-list` → `StarredMessage[]`(최근에 단 순서 — 보관한 글은 빼고 앞부분 `preview` 만) · `stars-changed` (main → 모든 창): 바뀔 때마다 전체 목록
- `stars-star(sessionId, { conversationId, turnIndex, turnTs, role })` · `stars-unstar(id)` · `stars-restore(id)`(이번 실행에서 뺀 것) → `{ ok } | { ok: false, message }`. main 이 그 턴을 다시 읽어 맞을 때만 단다. 같은 말에 다시 달면 그대로 `ok`
- `stars-move(id, sessionId | null, goesOn, turn?)` → `{ ok, canUndo, first } | { ok: false, message }`: `turn` 이 없으면 마지막 답으로. 같은 별(id·순서·메모)이 저장 한 번으로 옮겨 가고, 거절이면 그대로 · `goesOn` 은 줄에 떠 있는 옮기기를 잇는다는 뜻이고 `first` 는 그 처음 자리 · `stars-undo-move(id)`: `first` 로
- `stars-text(id)` → 보관한 글 · `stars-reach(id)` → `closed`·`no-record`·`no-folder`·`remote` · `stars-reopen(id)` → `{ ok, sessionId }`(이미 열린 세션이면 그 id)
- 저장: `userData/starred-messages.json` `{ version: 1, stars }`(0600) — config.json 이 아니다. 근거 [`../decisions/0032`](../decisions/0032-starred-messages-keep-their-words.md)

#### Checklists
- `get-checklists` → `Checklist[]`(Open과 Done 각각 별표 먼저, 그 안에서 Open은 마감 순, Done은 최근 완료 순) · `checklists` (main → renderer): 바뀔 때마다 전체 목록
- `create-checklist(title, workspaceId?)` → 새 id 또는 `null` · `update-checklist(id, { title?, starred?: boolean, tags?: string[], due?: string|null, workspaceId?: string|null })` · `remove-checklist(id)` · `add-checklist-item(id, text)` · `update-checklist-item(id, itemId, { text?, done? })` · `remove-checklist-item(id, itemId)` → `boolean`. 검사는 API 와 같은 `checkChecklistInput`·`checkItemTexts`
- 항목의 담당과 마감은 `set-checklist-item-work(id, itemId, { assignee?, status?, due?: string|null, dueSeen?: string|null })` — API 와 같은 검사. `dueSeen` 은 칸을 연 때의 마감이고, 그새 다른 마감이 됐으면 저장하지 않고 `changed: true`
- 헤더가 보여 줄 체크리스트(마지막에 본 것)는 렌더러 localStorage `checklists-last-viewed` — 세션을 바꿔도 그대로 · 마감순으로 보는 목록들은 `checklists-by-due`
- 코드: `src/main/ChecklistStore.ts` · `ControlApiService.*Checklist*` · `hooks/useChecklists.ts` · `components/Checklists/`(칩·탭의 목록과 상세·항목 줄·마감 편집) · `utils/dueDate.ts`(마감 표시). 계약은 [`control-api.md`](control-api.md) 「Checklists」

#### Chat view
- `writeRestoredTerminal(sessionId, data)` — 새 PTY의 재시작 입력 직전에 남은 글을 확인하고, 성공/거절 뒤 복원 대기를 해제한다. CLI 재연결 관찰을 우회한다. 일반 입력·Control API·폰 경로에는 적용하지 않는다
- `session-restore-blocked` (main→renderer, `{sessionId,message}`) — 사람 글 때문에 재시작 명령을 입력하지 않았다는 알림
- `startup-repository(sessionId)` returns the canonical worktree and main checkout paths for a local Claude session. Home as the working directory or either root, an unknown location, and remote sessions return null. Only the restore watcher asks. A repository prompt must display one of these paths. Folder-only prompts keep their session-only answer at home.
- `get-session-resume-command(sessionId)` → 별칭 준비 뒤 저장된 명령을 읽기 전용으로 판정한 재시작 입력 문자열. 저장값 수정 없음. TerminalView가 새 PTY의 실제 입력 직전에만 요청하며 재부착 때는 입력하지 않는다
- `agent-conversations-list(sessionId)` → `AgentConversationList` · `agent-conversation-connect(sessionId, {agent,id,resume?,force?})` → 연결 결과 또는 `{error:{code,message,...}}`. 대화 파일 경로와 프로세스 argv는 응답에 싣지 않는다. 상세 계약은 [`control-api.md`](control-api.md) 「Agent conversations」
- `conversation-get(sessionId, limit?)` → `ConversationSnapshot`(마지막 `limit` 턴 · working · prompt · queued · revision) · `conversation-subscribe` /
  `conversation-unsubscribe(sessionId)`(창이 닫히면 그 창 구독은 풀린다) · `conversation-changed` (main → renderer, `{ sessionId, revision }`)
- `chat-send(sessionId, text)` → `ChatSendResult`(`sent` · `queued` · `rejected` + 이유) · `chat-cancel-queued(sessionId)` ·
  `prompt-answer(sessionId, { signature, optionIndex | customText })` → `PromptAnswerResult`(`answered` · `rejected: prompt_changed …`)
- Fork: `chat-fork(sessionId, ChatForkRequest{ turnIndex, turnTs, scope: 'whole'|'excerpt', message, quote })` → `ChatForkResult`(`forked` + 새 세션 id·이름·`messageSent`·`note` · `rejected: no_conversation|turn_changed|unknown_session|too_large|revoked|failed`). 별칭을 먼저 읽는다
- Threads: `chat-threads(sessionId)` → `ChatThread[]`(`childId, name, turnTs, turnIndex?, forkedAt, status, lastActivityAt`) · `chat-threads-subscribe` / `chat-threads-unsubscribe(sessionId)` · `chat-threads-changed`(main → renderer, `{ sessionId }`, 관계·상태·활동 시각·이름 변경). 창별 구독 수를 세고 렌더러 종료 때 해제한다.
- 사이드바 세션 목록·⌘[ ] 에는 답 스레드가 없다(1b965ad1): 렌더러가 같은 판정(`opened` + anchor + 안 뺌, `utils/relatedSessions.ts` `threadSessionIds`)으로 줄에서 뺀다. 검색 결과·Threads 목록·화면에 띄운 스레드는 남는다. `reorder-sessions` 는 이름이 빠진 세션을 끝에 둔다(지우지 않음). 폰 목록도 같다: `/api/phone/sessions` 의 `PhoneSession.thread`(나무·세션 폴더 머리글은 스레드 없이 계산), 폰은 List·Tree·개수에서 빼고 검색에서 찾는다
- Threads list (사이드바 All sessions › 💬): `chat-threads-all(quotes)` → `ChatThreadEntry[]`(`ChatThread` + `parentId, parentName, workspaceName, quote`, 마지막 활동 순 — `quotes: false` 는 닫힌 목록의 배지용, 대화 파일을 안 읽는다) · `chat-threads-all-subscribe` / `chat-threads-all-unsubscribe` · `chat-threads-all-changed`(main → renderer). All sessions 보기에 있는 창이 구독하고(목록이 닫혀 있어도 — 배지), 구독한 창이 있을 때만 같은 1초 틱이 모든 anchor 부모로 넓어진다(`pollChatThreadChanges` 의 `all`). 인용은 anchor 가 바뀌지 않으므로 main 이 부모·턴별로 기억한다(최대 500).
- 2회차: `chat-discard-queued(sessionId, id)` · `chat-send-queued-now(sessionId, id)` → `ChatSendResult` · `chat-interrupt(sessionId)` → `InterruptResult` ·
  `chat-image(sessionId, ref)` → data: URL | null · `chat-tool-output(sessionId, ref)` → string | null · `chat-commands(sessionId)` → `ChatCommand[]` ·
  `chat-save-attachment(name, bytes)` → `AttachResult`(32MB) · `chat-open-path(path)` → `shell.openPath`. `@` 파일 찾기는 기존 `search-files` 를 쓴다
- 설정(`settings.chat`, Settings › Chat): `messageVisibility`·`hideRules`([종류와 규칙](control-api.md#chat-message-visibility-and-text-rules)) · `enterSends` · `showQuickReplies`·`quickReplies`·`quickReplyColors`(문구 → 정해진 색 7개 중 하나, 목록 옆에 따로 — `quickReplies` 는 그대로 문자열 목록이라 옛 앱·폰이 그대로 읽는다, `/me` 도 같이 보낸다, 모르는 색 값은 무색 칩) · `pinLastMessage`(기본 끔 — 내 마지막 말이 화면 밖으로 나가면 위에 고정) · `openFilesInApp`(기본 켬, 끄면 `chat-open-path`). 입력칸의 명령 글자는 textarea 를 투명하게 두고 그 아래 같은 글을 그려 칠한다(`commandPieces`). 모드 칩(`ConversationMeta.mode`)은 화면의 입력 상자 아래 줄 → 없으면 마지막 프롬프트의 `permissionMode`(Codex: `turn_context` 의 collaboration·sandbox) 순이고, 기본 모드는 칩이 없다
- 폰(☰ ⚙, 브라우저 저장 `phone-chat-settings`): Return 으로 보내기 · 빠른 답(Mac 에 직접 넣은 문구가 있으면 기본 켬 — `/me` 의 `quickRepliesSet`, 폰에서 끈 것은 유지) · 내 마지막 말(Mac 설정을 따르다 폰에서 고르면 그대로 — `/me` 의 `pinLastMessage`) · 다른 세션 알림(띠와 ☰ 숫자, 끄면 상태 점만) · 쉬는 봇 보이기(기본 끔, 보기 전용 폰에도 있음) · 떠 있는 폰도 Mac 쪽 변경을 따라온다: 3초마다 읽는 세션 목록의 `chatSettingsRev` 가 `/me` 것과 다르면 `/me` 를 다시 읽는다(2026-12-23)
- 받아쓰기: `dictation-status` · `dictation-start(context: { agent })` · `dictation-stop(id)` · `dictation-cancel(id, 'cancelled'|'discarded')` · 이벤트 `dictation-event`.
  기록: `dictation-report(id, { type: 'sent', text } | { type: 'edited-away' })`(기록이 꺼져 있으면 main 이 버린다) · `dictation-log-open-folder` → `'opened'|'missing'|오류` ·
  `dictation-log-delete-all`. 설정 `settings.chat.dictationLog` · `dictationLogAudio`(둘 다 기본 끔)
- 코드: `src/main/ConversationService.ts` · `chatFork.ts` · `TranscriptReader.ts` · `promptScreen.ts` · `transcript/` · `chatCommands.ts` · `chatAttachments.ts` · 렌더러 `components/ChatView/` · `SessionChatSlot.tsx` ·
  `SessionViewToggle.tsx` · `ChatFilePreview.tsx` · `ChatViewSettings.tsx` · `hooks/useSessionViewMode.ts`(peek 포함) · `utils/electronChatTransport.ts`

#### Phone connection
- `phone-get-state` → `PhoneState`(실제 상태: running·port·Tailscale 로그인·MagicDNS·serve 명령·기기·짝짓기 코드·연결 수·알림 기기 수) ·
  `phone-set-enabled(boolean)`(즉시 적용, `settings.phone` 은 main 이 쥔다 — `save-settings` 가 옛 값으로 덮지 않는다) · `phone-start-pairing('drive'|'watch')` ·
  `phone-cancel-pairing` · `phone-revoke-device(id)` · `phone-revoke-all` → `PhoneState` · `phone-test-push` → `PhoneTestPushResult` ·
  `phone-state-changed` (main → renderer, 0.1초 묶음)
- 코드: `src/main/phone/`(`phoneSetup.ts` 배선·IPC) · 렌더러 `components/PhoneSettings.tsx` · `PhoneBadge.tsx` · `hooks/usePhoneState.ts`

#### Plugins (decision 0016, [`plugins.md`](plugins.md))
- `plugins-overview` → `PluginsOverview`(전역 스위치 + 설치 순서대로 상태·이유·로그 끝 200줄) · `plugins-changed`(main → renderer, 상태가 바뀔 때)
- `plugins-set-global(boolean)` · `plugins-set-enabled(id, boolean)` · `plugins-restart(id)` · `plugins-remove(id)`(폴더 플러그인은 폴더를 안 지움) → `PluginActionResult`
- 설치: `plugins-choose-folder` → 경로 | null · `plugins-preview-folder(path)` · `plugins-preview-github(spec)` · `plugins-check-update(id)` → `PluginPreviewResult`(`ok` + 토큰·경고·파일·diff | `up_to_date` | `refused`) · `plugins-preview-other-macs(id)` · `plugins-install-macs(token)` · `plugins-approve(token, choices?)` · `plugins-install-progress`(승인한 창에 맥별 진행 상황과 결과) · `plugins-install-check(token, id)` · `plugins-cancel(token)`. 승인 전에는 아무것도 저장하지 않는다
- `plugins-mentions(query, sessionId)` → `PluginMentionGroup[]`(설치 순서, 플러그인마다 1.5초) · `plugins-open-panel(id)` → 칸 주소(토큰) · `plugins-call(id, method, params)` → `PluginCallResult` — 칸을 만든 창이 id 를 정한다(칸의 메시지는 id 를 못 고른다)
- 패널 피드백(0016 고침 2026-12-06): `plugins-feedback-list(id)` → `PluginFeedbackList`(이름·켜짐·최신 순) | null · `plugins-feedback-save(id, {text, target, capture})` · `plugins-feedback-edit(id, fid, text)` · `plugins-feedback-reopen(id, fid)` · `plugins-feedback-delete(id, fid)` → `PluginFeedbackResult` · `plugins-feedback-capture(rect)` → 부른 창의 그 사각형 PNG data URL | null. 로그·판·시각은 main 이 붙이고, 칸(프레임)은 이 IPC 에 못 닿는다
- 저장: `plugins: { enabled, list: PluginRecord[] }`(electron-store). 스킴 `climanager-plugin://plugin/<token>/<file>` 은 `docPreviewProtocol.ts` 의 같은 `registerSchemesAsPrivileged` 에서 등록, 창 CSP `frame-src` 에 더함

#### Communication Patterns
- **Invoke/Handle**: 비동기 요청-응답 패턴 (워크스페이스 CRUD, Git 작업)
- **Send/On**: 단방향 이벤트 스트림 (터미널 입력, 포트 업데이트)
- 터미널 데이터는 모든 BrowserWindow에 브로드캐스트되므로 Renderer에서 ID로 필터링 필요
