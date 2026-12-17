---
description: When Claude Code or Codex changes version, a chat report needs a permanent regression case, or shared input logic changes
authority: Chat regression architecture, scenario coverage and evidence boundaries
status: active
owner: maintainer
last-reviewed: 2026-12-18
---

# Claude Code·Codex 채팅 회귀 검증

버전이 바뀌었을 때 가장 먼저 확인할 것은 **한 번 입력한 글이 의도한 세션에 한 번만 들어갔는가**다.
화면에서 입력칸이 사라졌다는 사실만으로 성공을 판단할 수 없다. 대화 기록, 실제 키 입력, 대기열과 공지 저장 기록을 함께 본다.
기능 계약은 [Chat 전송](chat-send.md)과 [Control API](control-api.md)에, 시험 선택은 [검증 목록](chat-regression.json)에 둔다.

## 구조

~~~mermaid
flowchart TD
  A[CLI 버전 변경] --> B[이전 버전 화면 재생]
  F[새 제보] --> R[기존 코드에서 재현]
  R --> B
  B --> P[화면 판독과 전송 판정]
  C[공용 코드 변경] --> P
  P --> M[격리한 Electron과 모의 CLI]
  M --> U[Mac과 폰]
  M --> H[Control API와 예약 실행과 공지]
  U --> E[키 입력과 대화 기록과 저장 상태 대조]
  H --> E
  E --> G[기준과 후보의 같은 시험 비교]
  A --> L[별도 승인한 실 CLI 확인]
  L --> S[민감 정보를 제거한 새 화면 샘플]
  S --> B
~~~

| 층 | 입력과 관찰 지점 | 통과해도 남는 범위 |
| --- | --- | --- |
| offline | 저장한 화면·ANSI와 합성 이벤트를 `TerminalMirror`, `promptScreen`, `screenLines`와 서비스에 넣는다. 입력 중인 글, 대화상자, 한 번의 Enter를 검사한다. | 새로 설치된 CLI가 실제로 그리는 화면 |
| app | 빌드한 앱과 모의 CLI를 격리된 사용자 데이터로 띄운다. T522가 Claude·Codex 각각 Mac·폰을 지난다. 나머지 스펙이 API·예약·공지와 경합을 보완한다. | 실계정 인증·모델 응답·실제 기기 차이 |
| live | T521이 로그인된 CLI를 구동한다. 실행 버전, 시작 화면, 차단 사유와 실제 대화 기록을 분리한다. | 개별 실행에서 지나지 않은 모든 경로 |

세 층의 결과는 따로 기록한다. T522의 개별 항목이 `n/a`이면 그 항목은 통과 수에 넣지 않는다.
예를 들어 T522의 Claude 오류 턴은 T495로 확인한다. 폰 검사는 터치와 화면 크기를 모의한 브라우저다.

## 공용 판정과 소비 경로

[ControlApiService](../../src/main/ControlApiService.ts)의 `typeForChat`과 `typeIntoLoopNow`는
`confirmSubmitted`를 공유한다. [ConversationService](../../src/main/ConversationService.ts)의
`answerPrompt`는 미러의 `onParsed` 이벤트를 쓰며 `deliverNotice`는 전송을 확인하지 못한 공지를
`left`로 남긴다. [NoticeDelivery](../../src/main/NoticeDelivery.ts)는 완료 기록을 읽고 재입력을 막는다.

| 바꾼 동작 | 확인할 경로 | 실패를 가르는 증거 |
| --- | --- | --- |
| 전송·재시도 | Mac·폰 T74/93/305/522, API T19, 예약 T130, 공지 T508/544–547 | Enter 유실 시 같은 글이 남아 있을 때만 다시 누른다. 빈 화면에서는 추가 Enter가 없다. 공지 처리 주기가 다시 와도 같은 본문이 입력되지 않는다. |
| 대기·중단 | T156/202/516/517/522 | 기존 초안은 보존된다. 대기 안내와 실제 대기열을 따로 본다. Stop 후 돌아온 글을 재전송하지 않는다. |
| 질문·답 | T108/503/531/534/536–538/540 | 같은 질문이 다시 떠도 응답할 수 있다. 보기의 강조가 바뀌면 과거 답을 보내지 않는다. |
| 실패·복구 | T17/495/506/507/512–514/518/535 | 재시도와 종료를 구분한다. 시작 중에는 보류하고 복구해도 이전 입력을 반복하지 않는다. |
| 빠른 선택 | T532 | 누른 시점에 강조한 대상과 실제 삽입한 대상이 같다. |

각 행의 합집합을 실행한다. 모든 CLI·경로 조합을 검증했다는 의미는 없다.
예를 들어 예약 실행의 단순 프롬프트 예외를 Chat이나 공지에 확대하지 않는다.
전송 판정 변경 시 T531의 같은 질문 재등장은 아래 명령으로 반복한다.

## 실행

레포 루트에서 의존성을 설치한 뒤 아래처럼 목록에서 시험을 고른다.
`offline`은 앱 빌드가 필요 없다. `app`은 먼저 `pnpm exec electron-builder install-app-deps`와
`pnpm build`를 실행한다. 양쪽 모두 실제 모델을 호출하지 않는다.

~~~sh
layer=offline   # 또는 app
pattern=$(node -e '
  const {layers} = require("./docs/verification/chat-regression.json")
  const name = process.argv[1]
  if (!["offline","app"].includes(name) || !layers[name]?.length || layers[name].includes(521)) process.exit(2)
  console.log("/t(" + layers[name].join("|") + ")-")
' "$layer") && REAL_CHAT=0 pnpm exec playwright test "$pattern" --workers=1 --retries=0 --reporter=list
~~~

~~~sh
pnpm exec playwright test tests/terminal/t531-phone-row-answers-fresh.spec.ts \
  -g 'same question asked again' --repeat-each=5 --workers=1
~~~

### CLI 버전이 바뀔 때

1. `claude --version`과 `codex --version`을 각각 읽는다. 버전을 읽을 수 없으면 미확인으로 남긴다. 설치나 업데이트를 대신하지 않는다.
2. 버전 변경을 감지한 실행기는 offline을 먼저 돌린다. 새 버전에 해당하는 샘플이 없어도 기존 시험을 유지한다. 이전 버전 재생 결과와 새 버전 관찰 결과를 구분한다.
3. 표시·입력 방식이 달라지거나 공용 판정을 수정했으면 app을 돌린다. 빌드와 시험은 같은 커밋이어야 한다.
4. 실 CLI 확인이 필요하면 비용과 계정 사용을 승인받은 뒤에만 `REAL_CHAT=1`과 `REAL_CHAT_AGENTS`로 T521을 별도 실행한다. 자동 실행 목록에는 포함하지 않는다. 인증·권한·한도 때문에 건너뛴 경우 미검증이다.

### 새 피드백을 영구 시험으로 바꿀 때

1. 에이전트·버전·화면 폭·입력 순서·관찰할 결과를 기록한다. 원본 캡처와 실행 로그는 레포 밖에 둔다.
2. [prompts](../../tests/terminal/fixtures/prompts)에 `<agent>-<version>-<case>.txt` 또는 `.ans`를 추가한다. 실제 대화·경로·키를 합성 값으로 바꾸고 줄바꿈, 칸 너비, ANSI 강조는 보존한다. 기존 버전 샘플을 덮어쓰지 않는다. 기존 전용 폴더의 화면은 복제하지 않고 `directory`로 연결한다. 예를 들어 `codex-178/idle.txt` 첫 화면의 버전은 0.178.0이다.
3. 새 단위 시험에서 해당 파일을 읽고 판정과 부작용을 단언한다. 시간 순서가 원인이면 이벤트 순서를 재현하고 화면 동작은 앱 시험으로 보완한다.
4. 검증 목록의 `samples`에 대표 파일과 읽는 시험 번호를 연결한다. `layers`에 시험 번호를 한 번만 등록하고 `scenarios`에 해당 제보의 짧은 ID, 기대 결과, 호출 경로별 시험 번호를 적는다. 하나의 시험이 여러 경로에 등장할 수 있다. 시험 번호는 유일한 파일을 가리켜야 한다.
5. 새 시험을 구·신 코드에서 실행해 실패에서 통과로 바뀌는지 확인한다. 시험용 프로그램을 고친 경우는 제품 수정과 별도로 분류한다.

## 병합 전 판정

기준과 최종 후보 각각의 SHA, Node·pnpm·OS, 실제 TMPDIR과 심볼릭 링크, Git 추적 여부,
빌드·실행 명령, 종료 코드, 누락·건너뜀·재시도 수를 남긴다. Git 파일 추적 시험은 실제 체크아웃에서만 판단한다.
로그를 합치지 않고 프로젝트·파일·시험 이름으로 비교한다. 시험 추가로 목록이 달라졌다면 공통 집합과 신규 시험을 분리한다.

| 기준 | 후보 | 처리 |
| --- | --- | --- |
| 성공 | 실패 | 새 회귀 후보. 같은 조건으로 3회 반복해 재현율을 남기고 원인을 확인한다. |
| 실패 | 실패 | 같은 원인인지 대조한다. 환경 차이와 기존 결함을 분리한다. |
| 실패 | 성공 | 제품 수정인지 시험 도구 수정인지 전후 차이를 확인한다. |
| 성공 | 성공 | 실제 실행한 경로만 통과다. |

중단·시험 누락·빌드 불일치는 미증명이다. 통합 뒤에는 이전 실패와 충돌 해소부, 다른 소비 경로를 최종 SHA에서 다시 실행한다.
최종 병합 판단은 [ship-bar](../ship-bar.md)를 따른다.
