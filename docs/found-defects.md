---
description: When touching an area that misbehaves, or when triaging a report against known-wrong behavior
authority: Defects observed in this repository and deliberately not fixed yet
status: active
owner: maintainer
last-reviewed: 2026-12-28
---

# Found Defects

Things that are **wrong now** and were consciously not fixed in the change that found them.
Postponed *improvements* go to [`backlog.md`](backlog.md) instead — the split matters because these
two are read at different moments.

Remove an entry in the same change that resolves it, and move its lasting part somewhere that
prevents recurrence (a test, a rule, a decision record) before deleting.

| Mark | Meaning |
|---|---|
| 🐛 | Behaves incorrectly now |
| 🧩 | A shared contract cannot express what a caller needs, so the caller worked around it |
| ❓ | Correct behavior was never decided |

---

### 🐛 부모 없이 등록한 작업 트리 행을 지우면 형제 작업 트리와 그 세션도 화면에서 사라진다
- 2026-12-28 재검수에서 Control API로 부모 없이 등록한 작업 트리 행에서 Reload Worktrees를 누르자 같은 저장소의 다른 작업 트리들이 그 행 아래에 들어왔다. 그 행을 지운 뒤 원래 저장소에서 다시 Reload Worktrees를 눌러도 형제 작업 트리와 세션이 화면에 돌아오지 않았다.
- `src/main/index.ts`의 `syncWorktreeWorkspaces`는 새로 들이는 행의 `parentWorkspaceId`에 조회를 시작한 행의 ID를 쓴다. 원래 저장소가 이미 등록돼 있으면 그 저장소를 부모로 삼는 방안을 검토한다.

### ❓ 새 세션 창에서 한글 조합 중 Enter가 제출로 이어진다
- 2026-12-27 T1801에서 Electron의 `Input.imeSetComposition`으로 한글을 넣고 `isComposing`이 참인 Enter를 확인했다. `NewSessionDialog.tsx`의 Name과 Folder on host는 세션 만들기를 호출한다. Project는 선택하거나 제출하지 않는다.
- 공용 부품 적용 전후 동작을 유지했다. 실제 입력기에서 한글 확정 키를 누를 때도 제출되는지 확인한 뒤 제출 조건을 정한다.

### ❓ 맥 터미널에 직접 붙여넣을 때 평문이 없으면 빈 표식이 나갈 수 있다

xterm 6.0.0의 `Clipboard.ts`는 붙여넣기 이벤트에 평문이 없어도 터미널이 요청한 붙여넣기 표식을 만든다. `TerminalView.tsx`는 이를 그대로 보낸다. T1864에서 막은 Chat·제어 API와 달리 사람이 직접 붙여넣는 동작에는 앱이 Enter를 덧붙이지 않는다. 그림 붙여넣기 등 CLI 고유 동작을 유지할지 정하기 전까지 이 경로는 그대로 둔다. 소스만 확인했고 시스템 클립보드는 사용하지 않았다.

### 🐛 일부 OpenCode 화면 명령은 실행 뒤에도 Chat에 확인하지 못했다고 표시된다

T1867에서 OpenCode 2.5.1의 `/q`와 `/quit`는 종료하고, `/und`는 첫 글을 되돌렸다. 한 턴짜리 대화에서 `/find`는 `/btw` 후보를 남겼다. 네 경우 모두 Chat은 실행을 확인하지 못했다고 알린다. Enter는 한 번만 보낸다. 화면이 바뀌었거나 닫힌 경우 추가 Enter가 다른 동작을 할 수 있어 터미널에서 결과를 확인한다.

### 🐛 OpenCode가 여러 줄을 접어 붙여넣으면 맨 끝에 공백이 남는다

OpenCode 2.5.1에서 T1830의 세 줄을 직접 치면 28자, 한 번에 붙여넣으면 29자다(제보 84). 줄마다 따로 보내는 방법은 입력칸이 스크롤될 때 일부 줄을 잃었다(T1857). 작은 창에서도 전체 글이 들어가도록 한 번에 붙여넣고, 골드셋 08번의 원문 일치 검사는 통과로 세지 않는다.

### ❓ Codex가 빈 입력칸에 별을 그리는 동안 세션이 일하는 중으로 보일 수 있다

2026-12-28 T1880을 준비하며 코드로만 봤다. Codex 0.178.0은 켠 뒤 15초쯤 빈 입력칸에 별을 움직인다. 화면이 계속 바뀌어 `ControlApiService`의 `lastScreenChangeAt`이 조용해지지 않으므로 공지와 대기 글이 그만큼 늦게 들어갈 수 있다. 실제로 얼마나 늦는지 잰 뒤에 정한다.

<a id="html-resize-drag"></a>
### 🐛 맥 HTML 미리보기에서 본문 위로 끌면 폭이 그대로일 때가 있다
- Date: 2026-12-27
- Where: `src/renderer/src/components/FilePreviewResize.tsx`의 `startDrag`와 `HtmlDocView.tsx`의 iframe.
- What: 1200×800 창의 HTML 미리보기에서 오른쪽 테두리를 눌러 `data-dragging`이 켜진 뒤 x=650까지 다섯 걸음으로 당겼다. y=400(본문)에서는 폭이 1136px 그대로였고 y=69(머리)에서는 420px가 됐다.
- Surfaced by: T1791 준비 중 격리한 Electron에서 Playwright 마우스로 확인했다. 2d4168b45와 확대 단추를 넣은 판이 같았다. 실제 마우스는 확인 전이다.
- Fix direction: 포인터가 다른 프로세스의 프레임 위로 갈 때 어느 쪽이 move와 up을 받는지 확인한다.

### 🐛 훅 연동 — 1.62.0 이 가져간 긴 글의 말이 진짜 알림이 될 수 있다
- Date: 2026-12-25
- Where: `src/main/HookInstaller.ts` `uninstall` · `installCodexNotify` 의 Codex 칸.
- What: 1.62.0 은 `config.toml` 의 긴 글 속 `notify = …` 를 앱의 줄로 바꾸고 그 글의 말을 기억한다. 사람이 앱의 줄을 손댄 두 꼴에서 그 말이 말없이 진짜 `notify` 가 된다. 1.62.0 끼리는 안 생긴다. 알고 받아들였다.
  - 끌 때: 앱이 시작할 때 앱의 줄이 `notify` 와 긴 글 **두 곳에** 있었고, 앱이 열린 채 글의 말을 되돌려 적으면서 앱의 다른 줄은 주석이나 `[표]` 안에만 남긴 뒤, 다시 시작하지 않고 끔. 시작을 한 번 더 거치면 안 생긴다. 앱의 줄이 글에만 있던 파일은 시작할 때 고쳐지므로 여기 안 닿는다. 다만 그 시작이 실패했으면(`~/.climanager` 에 못 씀, `config.toml` 을 못 읽음) 닿는다.
  - 시작할 때: 1.62.0 으로 켠 채 **글 속의 앱의 줄만** 다른 명령으로 바꾸거나, `notify` 예시가 더 있는 글에서 그 줄을 지우거나 주석으로 만든 뒤 이 판을 시작함. 끄면 글의 옛 말이 `notify` 로 남는다.
- Surfaced by: Codex 알림 고침의 리뷰, 임시 HOME 에서 두 꼴 모두 재현.
- Fix direction: [`backlog.md`](backlog.md) 「기억해 둔 알림이 긴 글의 말인지, 끌 때에도 …」 는 앞의 꼴만 푼다. 뒤의 꼴은 기억이 누구의 말인지 따로 적어 두어야 풀린다(같은 문서 「1.62.0 이 이미 잃은 것과 …」 의 새 칸).

### 🐛 훅 연동 — 다른 도구가 앱의 Codex 줄을 감싸면 앱을 다시 켤 때까지 그 도구가 한 턴에 두 번 돈다 (공개 이슈 #270)
- Date: 2026-12-30
- Where: `src/main/hookScripts.ts` `CODEX_NOTIFY_SCRIPT` 의 넘겨주기, `src/main/HookInstaller.ts` `installCodexNotify`.
- What: `notify = ["<도구>", "turn-ended"]` 를 앱이 감싼 뒤 그 도구가 `["<도구>", "turn-ended", "--previous-notify", "[\"/bin/sh\", \"<앱의 스크립트>\"]"]` 로 다시 쓰면, 턴마다 도구 → 앱의 스크립트 → 기억한 `["<도구>", "turn-ended"]` 로 도구가 두 번 돈다. 앱을 다시 켜면 한 번이 된다(T8 「a program that puts itself on top …」).
- 연동을 꺼도 그 도구가 앱의 스크립트를 계속 부르면 두 번 돈다. 끌 때 스크립트를 비우는 고침을 두 번 만들었다가 접었다(2026-12-30, T2062): 앞부분이 같은 명령이라도 다른 프로필로 가는 알림일 수 있고, 도구가 앞 명령을 제 파일에 적어 두면 앱이 알 수 없어서, 사람의 알림이 말없이 끊기는 순서가 매번 새로 나왔다. 두 번 도는 것이 끊기는 것보다 낫다.
- 같은 검토에서 나온 것(전부터 있음): 도구가 앞 명령을 `/` 를 바꾸지 않은 보통 JSON 으로 제 줄에 적으면, 끌 때 그 도구의 줄을 앱의 줄로 읽고 지운다(`HookInstaller.ts` `isOurNotify`).
- 안 고친 까닭: 두 번째는 스크립트가 다시 불리기 **전에** 돈다. 턴 표식(#752)은 스크립트가 같은 턴에 두 번 불릴 때만 보인다. 감싼 도구는 Codex 가 준 말만 넘겨서, 스크립트는 Codex 가 바로 불렀는지 그 도구가 불렀는지 가를 수 없다. 표식만으로는 안 된다.
- Fix direction(안 돌려 봄): 스크립트가 넘기기 전에 `config.toml` 의 `notify` 가 기억한 명령으로 시작하고 앱의 스크립트를 담았는지 읽고 그러면 넘기지 않는다, 또는 앱이 `config.toml` 이 바뀔 때 Codex 칸을 다시 건다. 어느 쪽이든 아래 항목과 같이 본다.

### 🐛 훅 연동 — 다른 도구가 앱의 Codex 줄을 감싼 뒤 앱을 다시 켜면 그 전의 사람 알림을 잃는다
- Date: 2026-12-30
- Where: `src/main/HookInstaller.ts` `installCodexNotify` 의 `state.codexNotifyOriginal = previous`.
- What: 사람의 `notify = ["<내 알림>"]` 를 앱이 감싼 뒤 다른 도구가 `["<도구>", "--previous-notify", "[\"/bin/sh\", \"<앱의 스크립트>\"]"]` 로 바꾸면 그동안은 도구 · 내 알림이 둘 다 돈다. 앱을 다시 켜면 앱이 감싼 줄을 새 원래 명령으로 기억하고 내 알림은 기억에서 사라져, 그 뒤로 도구만 돌고 끄면 감싼 줄이 남는다. 임시 HOME 에서 재현(2026-12-30).
- Fix direction: 감싼 줄이 앱의 스크립트를 담았으면 기억을 바꾸지 않고 앞의 기억을 지킨다. 그러면 위 항목의 「다시 켜면 한 번」 이 그 꼴에서 달라지니 같이 정한다.

### 🐛 분할 — 문서·플러그인 칸의 × 를 누르면 활성이 쓰던 칸이 아닌 칸으로 간다
- Date: 2026-12-25
- Where: `src/renderer/src/components/HtmlDoc/DocSplitPane.tsx` · `Plugins/PluginSplitPane.tsx` 의 `onMouseDown={onActivate}`.
- What: 누르는 순간 그 칸이 활성이 되고 나서 빠진다. [A 쓰는 중 · B · 문서]에서 문서를 닫으면 B 가 활성이라 다음 ⌘W 가 B 를 끝낸다. 세션 칸의 × 는 쓰던 칸을 지킨다(T1504).
- Surfaced by: 분할의 활성 칸 고침(T1504)의 리뷰, 칸을 빼는 함수로 확인.
- Fix direction: × 에서 누름이 칸까지 가지 않게 한다.

### 🐛 분할 — Chat 답 안에 펼친 HTML 문서를 눌러도 그 칸이 활성이 안 된다
- Date: 2026-12-25
- Where: `src/renderer/src/components/ChatView/InlineDocuments.tsx` 의 `HtmlDocView`(기본 꺼짐인 「Show documents in the chat」).
- What: iframe 안의 누름은 앱에 안 올라온다. 문서 칸은 `onFrameFocus` 로 받는데 여기는 넘기지 않는다.
- Surfaced by: 같은 리뷰, 코드로 확인.
- Fix direction: `onFrameFocus` 로 그 칸을 활성으로 한다.

### ❓ 끝낸 세션 되돌리기 — 다른 맥에서 이미 끝난 세션이 여기 목록에 10초쯤 다시 보일 수 있다
- Date: 2026-12-25
- Where: `src/main/EndedSessions.ts` `timeUp`(실패한 Undo 를 시간이 되면 저절로 되돌림) · `src/main/HostSessions.ts`·`src/main/ForeignSessions.ts`(10초마다 살펴봄).
- What: 여기서 끝낸 다른 맥의 세션(그 맥 자기 세션, 또는 그 맥이 여기서 연 세션)을 Undo 했는데 설정을 못 써 실패하고, 그사이 그 맥에서 그 세션을 끝낸 때만이다. 설정을 다시 쓸 수 있게 되면 줄이 저절로 돌아왔다가, 다음 살펴보기(10초마다, 그 맥이나 데몬이 답할 때)에 다시 빠진다. 잃는 것은 없다. 두 클래스를 이어 불러 확인했고 앱으로는 안 봤다.
- Why not fixed: 세션 종류마다 갈래를 두기보다 Undo 의 규칙을 어디서나 같게 둔다(결정 0036).
- Surfaced by: 결정 0036 의 저절로 되돌리기를 넣으며 끝내는 길을 하나씩 대 본 것.

### 🐛 4줄 이상인 `/스킬` 메시지는 진짜 Claude Code 가 명령으로 읽지 않는다 — Send to agent 는 늘 그렇다
- Date: 2026-12-24
- Where: `src/renderer/src/utils/sendToAgent.ts` `sendToAgentText`(말 + 빈 줄 + 세션 정보 2~3줄) · Chat 에 사람이 직접 쓴 4줄 이상의 `/스킬 …`.
- What: Claude Code 는 3줄 또는 800자가 넘는 붙여넣기를 `<pasted_content>` 로 감싸 보통 글로 읽는다(2.1.353 기록: 3줄까지 23건은 명령, 5줄·15줄은 아님). Send to agent 로 `/progress-report` 를 보내면 5줄이라 그렇게 된다. 글은 간다. 2.1.358 에 4줄짜리를 하나 보내 보니 감싼 글로 기록됐고, 그때는 모델이 글을 읽고 스킬을 스스로 불렀다 — 늘 그런다는 보장은 없다. Send to agent 자체는 코드로만 봤다. 모의 Claude 도 이제 같은 규칙이다.
- Surfaced by: 답장하기(b7e9d057)의 PR 리뷰.
- Fix direction: 스킬이면 `withSkillQuotes` 처럼 정보를 그 아래 한 줄로. Chat 은 3줄이 넘으면 입력칸에서 스킬 색을 빼거나 알려 준다.

### 🐛 폰 Chat — `@`·`/` 목록의 맨 아랫줄이 뒤의 대화 글과 겹쳐 보인다
- Date: 2026-12-24
- Where: `src/renderer/src/phone/phone.css` 의 `.chat-complete` mask.
- What: 목록 끝을 흐리게 하는 mask 가 배경까지 투명하게 만들어, 마지막 줄 뒤로 대화가 비친다(344 폭 캡처에서 봄).
- Surfaced by: 답장하기(b7e9d057) 목업을 찍다가.
- Fix direction: 줄만 흐리게 하고 목록 배경은 불투명하게 둔다.

### 🐛 봇을 새 대화로 깨운 Autocron·에이전트·웹훅의 첫 줄이 Chat 에서 사람 말로 보인다
- Date: 2026-12-25
- Where: `src/main/ConversationService.ts` `turnsAsShown` — 보낸 이 표시(`markApiTurns`)를 단 뒤에 봇 안내(`stripBotPreamble`)를 뗀다.
- What: 새 대화의 첫 줄에는 안내가 앞에 붙어 있어, 보낼 때 남긴 글의 해시와 안 맞는다. 표시가 없으니 흐려지지 않고 「Mine」에도 남는다. 둘째 줄부터는 맞다. 표시만 틀리고 입력·권한은 그대로다.
- Surfaced by: Wake 표시 고침(T1402)의 리뷰, 리뷰어가 재현.
- Fix direction: 안내를 뗀 글로 맞춘다. 스레드 첫 말의 안내(`stripThreadBrief`)도 같은 순서라 함께 본다.

### 🐛 업데이트 — 다 받은 뒤 Squirrel 이 거절하면 작은 창은 「Update Ready」 그대로다
- Date: 2026-12-24
- Where: `src/main/index.ts` `download-update`(실패를 `downloadFailed` 로 알림) · `App.tsx` 의 `onUpdateStatus`(`ready` 는 안 바꿈) · electron-updater `MacUpdater.js` `updateDownloaded`·`quitAndInstall`.
- What: electron-updater 는 `update-downloaded` 를 먼저 내고 그 뒤에 Squirrel.Mac 에 파일을 넘긴다. Squirrel 이 거절하면(서명·디스크) 받기는 실패로 끝나지만 창은 Install 을 권한다. 누르면 `quitAndInstall` 이 오지 않을 Squirrel 의 `update-downloaded` 를 기다려 「Installing update…」에 멈출 수 있다 — 터미널은 그 전에 끝난다(데몬 것은 남음). 코드로만 봤고 재현하지 않았다.
- Surfaced by: 받기가 끊기면 창이 멈추던 고침(#525, T1007).
- Fix direction: Squirrel 까지 받은 뒤에만 「Update Ready」로 — `download-update` 가 성공으로 끝난 때를 쓴다.

### 🐛 업데이트 설치가 실패하면 「Installing update…」 덮개가 안 걷히고 터미널이 돌아오지 않는다
- Date: 2026-12-27
- Where: `src/main/index.ts` `install-update`·`autoUpdater.on('error')` · `src/renderer/src/App.tsx` 의 덮개.
- What: Install 은 터미널을 먼저 놓고(스위치 끔이면 끝내고) 설치기를 부른다. 그 뒤 설치기가 오류를 내면 앱은 남지만 세션은 연결이 끊긴 채이고 덮개도 남는다. ⌘Q 는 묻지 않고 꺼진다. 앱을 다시 켜면 데몬의 세션은 이어진다. 설치기가 창을 닫은 뒤 오류를 내는 순서를 시험 앱에서 봤다(1.64.0 의 코드도 같음).
- Surfaced by: 「세션은 남기고 종료」(T1587) 검수.
- Fix direction: 오류를 받는 한 자리에서 세션을 다시 이어받고 덮개를 걷는다. 받는 중에 온 오류도 같은 자리로.

### 🐛 막 연 세션을 두고 앱이 꺼지면 시작 명령이 끝내 안 들어간다
- Date: 2026-12-27
- Where: `src/main/TerminalManager.ts` `openPty`·`openRemotePty`(살아 있으면 이어받음) · `TerminalView.tsx`(이어받은 세션에는 시작 명령을 안 침).
- What: 데몬에 새 셸이 뜬 뒤 약 0.5초 안에 앱이 꺼지면 셸은 살아 있고, 다음 실행이 빈 셸을 이어받아 시작 명령을 건너뛴다. 사람에게 알리는 말도 없다. 강제 종료와 다른 맥의 데몬에서 생긴다. ⌘Q 「세션은 남기고 종료」와 세션을 남기는 업데이트 설치는 이 맥 세션의 시작 명령이 들어가기를 최대 15초 기다린다. 업데이트 설치는 15초가 지나면 그대로 이어져, 그때까지 안 들어갔으면 여기서도 생긴다. 잃는 글은 없다.
- Surfaced by: 「세션은 남기고 종료」(T1587) 검수.
- Fix direction: 시작 명령을 창이 아니라 데몬이 셸을 띄울 때 함께 넘긴다. 빈 셸로 보인다고 새로 열지 않는다 — 다른 맥이 그 셸에 쓰던 글이 사라졌다(0023 검수).

### 🐛 Claude Code 를 멈춘 바로 뒤에 들어간 글이 첫 글자를 잃을 때가 있다
- Date: 2027-01-02
- Where: `src/main/ControlApiService.ts` `CHANGED_BY_A_PASTE`·`encodeText` · `ConversationService.placeDraftInTerminal`.
- What: Stop 이나 Esc 바로 뒤의 한 줄은 붙여넣기로 넣어 온전하다. `/` `!` `#` 로 시작하거나 편집 키 · 그림 확장자가 든 글과 Chat 에서 터미널로 옮기는 한 줄 초안(200자까지)은 전처럼 쳐서, 첫 글자를 잃을 수 있다.
- Surfaced by: T2274 검수.
- Fix direction: 그런 글은 Esc 뒤 잠깐 기다렸다 친다(2.1.358 로 재면 0.1초부터 온전했다).

### 🐛 체크리스트 — 주인이 아닌 맥의 패널에서 답하면, 답이 전해지지 못해도 「Answered」만 보인다
- Date: 2026-12-25
- Where: `src/renderer/src/components/Checklists/ChecklistItemRow.tsx` — 전해졌는지 말하는 줄(`AnswerDelivery`)을 이 맥의 체크리스트에만 그린다(`here`).
- What: 주인 맥에서는 「Not delivered: …」 와 「Send again」 이 보인다. 다른 맥에서 답한 사람은 못 전한 것을 모른다. 답은 주인 맥에 남아 있다.
- Surfaced by: 넘겨받은 질문이 누구에게서 왔는지 고치던 것(T888)의 리뷰.
- Fix direction: 다른 맥의 체크리스트에도 결과를 보인다. 「Send again」 은 주인 맥에 부탁한다.

### 🐛 Electron — 보이지 않는 창에서 자동완성 목록(`<datalist>`)이 뜨면 앱이 죽는다
- Date: 2026-12-23
- Where: Electron 자체(본체 프로세스 SIGSEGV). 제품에서 남은 자리는 Autocron 폼의 Agent 칸(`AutocronPanel.tsx` `autocron-agents`) 하나.
- What: 숨은 창에서 칸을 목록 항목과 맞는 글로 채우면 바로 죽는다 — 앱 없이 만든 재현에서 6번 중 6번, 목록 없는 칸은 3번 중 0번. 보이는 창에서도 그런지는 확인하지 못했다(사람이 쓰는 동안의 제보는 없다). 헤드리스 시험이 `claude` 처럼 목록에 있는 값을 Agent 칸에 넣으면 앱이 죽는다.
- Surfaced by: T887 이 다른 맥 폴더 칸(처음엔 datalist)을 채우자 앱이 죽음 → 그 칸은 `<select>` 로 바꿈.
- Fix direction: Agent 칸도 `<select>` + 글 칸으로. Electron 을 올릴 때 다시 잰다.

### 🐛 메인 머리 — 폭 390 에서 사이드바를 닫으면 인박스 종이 잘려 안 보인다
- Date: 2026-12-23
- Where: `src/renderer/src/App.tsx` 메인 머리 왼쪽 묶음(`overflow-hidden`, `CLOSED_HEADER_MIN_WIDTH` 은 버튼 하나 몫만).
- What: 오른쪽 버튼이 많으면 왼쪽 묶음이 버튼 하나 폭까지 줄어 Open Sidebar 만 남고 종은 잘린다. 보이는지만 보는 시험(`toBeVisible`)은 통과한다.
- Surfaced by: 479b53c7 전후 캡처(T905 390) — 고치기 전에도 같다.

### 🐛 사이드바 Threads — 긴 인용이 두 줄에서 안 잘린다
- Date: 2026-12-22
- Where: `src/renderer/src/components/Sidebar/SidebarThreads.tsx` `sidebar-thread-quote` 의 `block … line-clamp-2`.
- What: `block` 이 `line-clamp-2` 의 `display: -webkit-box` 를 덮어 자르기가 꺼진다. 인용은 240자까지라 좁은 사이드바에서 여러 줄이 된다.
- Surfaced by: 별표 목록(2f128ff1)의 같은 조합을 화면 캡처로 봄 — 거기서는 `block` 을 뺐고 T851 이 두 줄인지 잰다.
- Fix direction: `block` 을 빼고 T145 에 줄 수를 더한다.

### 🐛 터미널 — 기본(X10) 인코딩 마우스 보고가 프로그램에 안 간다
- Date: 2026-12-21
- Where: `src/renderer/src/components/TerminalView.tsx` 는 `term.onData` 만 pty 로 보낸다. xterm 6 은 SGR(?1006h) 없이 마우스를 켠 프로그램의 보고를 `triggerBinaryEvent` → `onBinary` 로 낸다(`CoreMouseService.triggerMouseEvent`).
- What: ?1000h/?1003h 만 켜고 인코딩을 안 정한 프로그램(옛 ncurses 앱 등)은 클릭·휠이 아무것도 안 받는다. codex-scroll-1221 은 이 길에 빠진 원인(스냅숏이 ?1006h 를 빠뜨림)을 고쳤고, 처음부터 X10 을 쓰는 프로그램은 그대로다.
- Surfaced by: codex-scroll-1221 T762 — 옛 빌드에서 다시 붙은 뷰의 휠·움직임 보고가 0건.
- Fix direction: `onBinary` 를 pty 로 보내되 바이트 그대로 — `writeTerminal` 은 문자열을 UTF-8 로 써서 128 이상 좌표가 두 바이트가 된다. IPC·데몬·원격 브리지·폰 입력이 바이트를 실어야 한다.

### 🐛 Browser 탭 CDP — Playwright `connectOverCDP` 가 `Browser.setDownloadBehavior` 거절에서 연결 자체가 실패한다
- Date: 2026-12-18
- Where: `src/main/browser/cdp/cdpProxy.ts` `REFUSED_CDP_METHODS`(12-17 보안 리뷰) ↔ [`decisions/0026`](decisions/0026-browser-tab-in-its-own-partition.md) 「— or Playwright `connectOverCDP`」.
- What: Playwright 의 `connectOverCDP(<endpoint>)` 는 기본 맥락을 세우며 `Browser.setDownloadBehavior` 를 보내고, proxy 가 그것을 거절해 `Protocol error (Browser.setDownloadBehavior): … not available on an in-app Browser tab.` 로 끝난다(12-18 맥북에서 앱 + 탭 하나로 재현). Playwright 를 쓰는 agent-browser 0.8.4 에 `--cdp <endpoint>` 를 줘도 같은 이유로 「Failed to connect via CDP」. 자체 CDP 클라이언트인 agent-browser 0.45.1(`AGENT_BROWSER_CDP`)은 붙는다(T487). 거절을 풀지(적용 없이 성공으로 답하기 등) 결정 문구를 고칠지는 정하지 않았다 — T487:280 이 거절을 지킨다.
- Surfaced by: release-153-blockers(T487 agent-browser 케이스).

### ❓ 터미널 데몬 — SIGTERM 은 다른 맥의 pty 까지 끝낸다
- Date: 2026-12-18
- Where: `src/main/ptyDaemon/ptyDaemonEntry.ts` SIGTERM 처리(로그 「SIGTERM: ending every terminal」).
- What: macmini-company 데몬이 12-16T08:56Z 에 SIGTERM 으로 끝나며 맥북이 띄운 497c586e 의 첫 셸(pid 88616)도 끝냈다. 같은 날 07:04Z 의 앱 종료는 `shutdown keepForeign` 이라 다른 맥 것을 남겼다. 누가 SIGTERM 을 보냈는지(업데이트·재시작)와 다른 맥 pty 를 남겨야 하는지 정하지 않았다.
- Surfaced by: remote-exited-1218 조사(맥미니 daemon.log 125행).

### 🐛 터미널 — spawn 마다 /dev/ptmx 하나가 닫히지 않는다(node-pty 1.0.0)
- Date: 2026-12-18
- Where: `node_modules/node-pty/src/unix/pty.cc` `pty_posix_spawn` — 처음 연 `low_fds[0]` 이 fd ≥ 2 면 `count = 0` 으로 빠지고, 끝의 정리 `for (; count > 0; count--)` 가 아무것도 안 닫는다. 데몬(`ptyDaemonEntry.ts`)과 앱(`TerminalManager`) 모두 같은 node-pty 를 쓴다.
- What: 맥북 실사용 1.52.0 데몬(10일 가동)이 `/dev/ptmx` 374개를 쥐었고 살아 있는 셸은 67개. macOS 한도는 `kern.tty.ptmx_max` 511 이라 오래 켜 두면 새 세션이 `posix_spawnp failed.` 로 막힌다(release-153-blockers T421·T481 의 맥북 실패도 이것과 겹침). 1.2.0-beta 판 node-pty 는 `i <= count` 로 닫는다. 고침은 fix/pty-daemon-fd-leak-1218(T620).
- Surfaced by: release-153-blockers.

### 🐛 설정 API — 열린 Settings 창의 Save 와 같은 순간에 온 PATCH 는 되돌려질 수 있다
- Date: 2026-12-16
- Where: `src/renderer/src/components/Settings.tsx` `handleSave` → IPC `save-settings`(설정을 통째로 씀). PATCH 쪽은 `src/main/index.ts` `commitSettings`.
- What: 창은 `settings-changed` 로 바뀐 키를 합치지만(T489), 창이 저장할 객체를 만든 뒤 main 이 그것을 쓰기 전 몇 ms 안에 PATCH 가 커밋되면 그 키는 창의 옛 값으로 덮인다. 고치려면 창도 키 단위로 저장해야 한다(지금은 통째로).
- 같은 종류: 템플릿 저장을 기다리는 동안 Settings 를 닫고 다른 길로 설정을 바꾸거나 다시 열어 값을 고치고 있으면, 늦게 끝난 앞 저장(`Settings.tsx` `handleSave` → `App.tsx` `handleSaveSettings`)이 통째로 덮는다. 다시 연 창은 Save 전의 값까지 저장하고 닫힌다(2026-12-30 리뷰에서 화면 부품으로 재현, 전부터).
- Surfaced by: PR #373 Codex 리뷰 1(경쟁을 ref 로 좁혔고 이 구간만 남음) — 사람 결정 대기.

### ❓ 설정 API — Keep Sessions Across Restarts 를 켜도 단일 인스턴스 잠금 실패는 200 이다
- Date: 2026-12-16
- Where: `src/main/index.ts` `commitSettings` → `claimSingleInstance`.
- What: 같은 userData 로 앱이 이미 둘 떠 있어 잠금을 못 얻어도 PATCH 는 200 이다. Settings › Save 도 같다(그대로 맞췄다). 실패를 답에 실을지는 안 정했다.
- Surfaced by: PR #373 자체 검토.

### 🐛 터미널 데몬 — 「Waiting for the terminal host」 띠가 세션 오른쪽 위 메모 버튼을 덮는다
- Date: 2026-12-07
- Where: `src/renderer/src/components/HostWaitingNotice.tsx`(`absolute inset-x-0 top-0 z-10 m-3` — 터미널 칸 위쪽 전체 폭).
- What: 1280·900·640 모두 띠가 세션 오른쪽 위 메모 버튼 자리를 덮는다. 데몬이 멈췄을 때(살아 있지만 답 없음)만 뜬다 — 스위치 켬 + 멈춘 데몬.
- Surfaced by: QA screens-1207 `2-host-waiting-after-{1280,900,640}.png`(`~/Downloads/_verify/climanager/pty-daemon-qa/screens-1207/`).
- Fix direction: 띠 오른쪽을 메모 버튼 폭만큼 비우거나(`right` 여백) 띠를 메모 버튼 아래로 내린다.

### 🐛 터미널 데몬 — keep-tail 이 동기 출력(DEC 2026) 프레임 중간을 자를 수 있다
- Date: 2026-12-07
- Where: `src/main/ptyDaemon/ptyDaemonEntry.ts` `trimToTail` — 서로게이트 짝은 맞추지만(T398 8) `ESC[?2026h … ESC[?2026l` 경계는 안 본다.
- What: 잘린 꼬리가 프레임 끝(`?2026l`)만 가지면 그 뒤 출력이 동기 프레임 안으로 들어간 채 그려질 수 있다. 60초 멈춘 앱에서만.
- Surfaced by: pty-daemon-followup4-1207 #8(Orca `daemon-stream-data-split.ts`).
- Fix direction: 자를 자리를 마지막 `?2026l` 뒤(또는 열린 프레임 앞)로 옮긴다.

### ❓ 터미널 데몬 — 스위치 끔인 앱 둘이 데몬 세션을 같이 이어받으면 크기·Cmd+K 가 다른 쪽에 안 간다
- Date: 2026-12-06 (2026-12-08 좁힘 — 스위치 켬이면 같은 userData 에 앱 하나, T406)
- Where: `src/main/index.ts` `claimSingleInstance()` 는 스위치 켬일 때만 잠근다. 데몬은 `resize`·`clear` 를 다른 클라이언트에 알리지 않는다.
- What: 스위치를 끈 뒤에도 데몬이 세션을 쥐고 있을 때(QA-05 되돌리기 중) 같은 userData 로 앱이 둘 뜨면 둘 다 같은 셸을 이어 받는다. 한쪽 창 크기 변경은 다른 쪽 화면을 옛 크기로 접는다. 크로스 리뷰 R7.
- Surfaced by: pty-daemon-review-result-1206 R7 · T416.
- Fix direction: 사람이 정할 것 — 데몬이 세션을 쥐고 있으면 스위치와 무관하게 잠그기, 또는 데몬이 크기 변경을 모든 클라이언트에 방송.

### ❓ Claude 2.1.337 fullscreen 렌더러 — 터미널에 스크롤백이 남지 않는다
- Date: 2026-12-06
- Where: Claude Code 2.1.337 이 체험으로 스스로 켜는 `tui: fullscreen`(대체 화면 `ESC[?1049h`, Claude 가 스크롤을 직접 가짐). 이 맥 `~/.claude.json` `fullscreenUpsellSeenCount` 3.
- What: 데몬이든 앱이든 대체 화면에는 스크롤백이 없어, 앱을 다시 띄우면 마지막 화면만 보인다(T415: 대화 기록 200줄 · 화면 41행). 데몬 결함은 아니고 `tui: default` 면 200줄이 모두 남는다. 앱의 히스토리 복원(0008)·Chat 아닌 터미널 스크롤이 이 모드에서 뜻이 없다.
- Surfaced by: pty-daemon-develop-1206 3단계(T415 `T415_TAP` 녹화에 1049h).
- Fix direction: 사람이 정할 것 — 그대로 둘지, 세션 시작 명령에 `--settings '{"tui":"default"}'` 를 권할지.

### 🐛 What's new 카드 — Show me 가 연 페이지가 늦게 키보드를 가져가면 ←/→ 가 카드에 안 간다
- Date: 2026-12-07
- Where: `src/renderer/src/components/WhatsNew/WhatsNewCard.tsx` `REFOCUS_DELAY_MS`(60) + 두 프레임 뒤 Got it 에 포커스.
- What: 페이지가 앞에 올 때 `usePageTabFocus` 가 페이지에 포커스를 준다. 카드는 그 뒤 시간을 두고 되찾는데, 그보다 늦게(찾기 칸·Loop 탭처럼) 포커스를 잡는 페이지면 카드가 키보드를 잃는다 — ←/→·Esc 는 카드를 한 번 눌러야 다시 먹는다. ‹ › 버튼·Got it 은 그대로.
- Surfaced by: onboarding-1206 r2 독립 리뷰(지금 표의 Board·Map 은 T385 로 통과).
- Fix direction: 페이지 쪽 `usePageTabFocus` 가 「위에 떠 있는 카드가 키보드를 원함」을 알면 페이지 포커스를 건너뛰게 하거나, 카드의 넘김을 포커스와 떼어 페이지 Esc 와 겹치지 않는 키로.

### 🐛 Settings › Agents Agent Skill — 설치 중 Settings 를 닫았다 열면 Install 이 보이고, 누르면 「already running」
- Date: 2026-12-07
- Where: `src/renderer/src/hooks/useSkillInstall.ts` (설치 중인지는 훅 상태뿐 — main `SkillInstaller` 는 한 번에 하나).
- What: 설치(최대 180초) 중 Settings 를 닫으면 훅이 언마운트되어 다시 열 때 진행 표시가 없다. Install 을 누르면 main 이 `busy` 로 거절하고 「An install is already running.」 — 끝나면 창 포커스·다시 열기에 Installed 로 바뀐다.
- Surfaced by: onboarding-1206 r2 독립 리뷰.
- Fix direction: `onboarding-ai-status` 가 main 의 진행 중 설치(에이전트)를 함께 돌려주고 훅이 그걸로 「Installing…」을 그린다.

### 🐛 Settings › Plugins 「Open in a tab」 — 아무것도 안 바꿨는데 「Save or Cancel your other changes」 로 Settings 가 남는다
- Date: 2026-12-03
- Where: `src/renderer/src/components/Settings.tsx` 「Open in a tab」 처리(loaded ↔ 현재 settings·templates·loop JSON 비교).
- What: 시험 앱(`launchAppWithWorkspaces`, settings 를 시드하지 않음)에서 Settings › Plugins 를 열고 0.8초 이상 뒤 「Open in a tab」 → 탭은 열리지만 안내 문구와 함께 Settings 가 남는다. Browse 를 열기 전·후 둘 다(스크래치 2회). T272 는 settings 를 시드하고 열자마자 눌러 통과한다 — 원인이 시드인지, 연 뒤 시간이 지나 settings 가 바뀌는 타이밍인지는 가르지 못했다. 후자면 실사용자에게도 난다.
- Surfaced by: QA 12-03 fix-plugins(T281 작성 중). T281 은 Cancel 로 우회한다.
- Fix direction: 연 직후와 0.8초 뒤의 `JSON.stringify(settings)` 차이를 찍어 어느 필드가 바뀌는지 본다. 열 때 채워지는 기본값이면 loaded 를 그 뒤에 잡는다.

### ❓ 플러그인 분할 칸 — 전역이 켜진 채 같은 플러그인 패널을 두 번 열면 칸이 2개
- Date: 2026-12-03
- Where: `src/renderer/src/hooks/useDocPanes.ts` `placeBeside`(플러그인이어도 늘 새 칸).
- What: 탭은 플러그인당 하나인데 분할 칸은 같은 플러그인을 여러 칸에 연다. 의도인지 정해진 적 없다. 6e3257ff 의 「칸 2개」는 꺼진 칸이 남아서였고 그건 고쳤다(T282).
- Surfaced by: QA 12-03 fix-plugins.
- Fix direction: 하나로 둘 거면 `placeBeside` 가 같은 플러그인 칸이 있으면 그 칸을 활성으로만 만든다.

### 🐛 폰 메모 쓰기 — 가린 글과 똑같은 글자의 쪽이 있으면 쪽을 지울 때 비밀 쪽이 대신 빠질 수 있다
- Date: 2026-12-02
- Where: `src/main/phone/phoneMemo.ts` `restorePhoneMemo` 의 쪽 맞춤(같은 자리 → 남은 것 중 첫 일치).
- What: Mac 메모에 글자 그대로 `k=[REDACTED]` 인 쪽 P0 와, `k=sk-…` 가 가려져 같은 모양이 된 쪽 P1 이 있을 때 폰에서 P0 를 지우면 제출본이 P0 의 모양과 먼저 맞아 P0 가 남고 P1(비밀 원문)이 빠진다. 서버는 가린 모양이 같은 두 쪽을 가를 수 없다. 마스크 글자를 그대로 적은 쪽이 있어야 하는 좁은 경우.
- Surfaced by: PR #248 독립 검토(코드 추적, 실행 안 함).
- Fix direction: GET 이 쪽마다 짧은 id(쪽 원문의 keyed hash)를 싣고 POST 가 그 id 로 쪽을 가리키게 한다 — 모양 대신 id 로 맞춘다. T255 에 이 경우를 단언한다.

### 🐛 폰 메모 쓰기 — Mac 메모에 타자 중(0.5초 안)이면 폰의 저장이 「Saved」 뒤 사라진다
- Date: 2026-12-02
- Where: `src/renderer/src/components/SessionMemo.tsx` 의 폰 쓰기 반영(`saveTimerRef` 가 있으면 건너뜀) · 결정 0009 고침 「the Mac wins」.
- What: Mac 패드는 revision 없이 저장해서, Mac 에서 치고 있는 동안 온 폰 쓰기는 Mac 저장이 덮는다(의도). ~~다만 폰은 이미 「Saved」를 보여 사람이 유실을 모른다.~~ 2026-12-03 r2: 열린 폰 패널이 2초마다 다시 읽어, 덮인 것을 알아보면 폰 글을 화면에 둔 채 「The Mac saved over your last change」 띠(Keep mine 으로 되살림)를 띄운다(T256 r2 에서 실측 — Mac 저장이 폰 글 없이 config.json 에 남는 것까지 확인). 남은 것: 패널을 닫은 뒤 덮이면 폰은 모르고, Mac 쪽에는 알림이 없다. 또 폰이 저장한 글을 나중에 Mac 에서 일부러 지우거나 고쳐도(패널을 연 채, 다음 Mac 변경이 그것일 때) 같은 띠가 뜬다 — 덮어쓰기와 가를 길이 폰에 없다(Load Mac's 로 풂). 응답을 잃은 저장 뒤 폰에서 더 친 경우도 띠가 뜬다(Keep mine 으로 풂). r2 독립 검토.
- Surfaced by: PR #248 독립 검토 1·2차.
- Fix direction: Mac 패드가 저장할 때 마지막으로 본 revision 을 같이 보내고(IPC `update-session-memo` 확장), 어긋나면 Mac 쪽에도 충돌 띠를 띄운다 — Mac 저장 방식을 바꾸므로 사람 결정 뒤.

### 🐛 폰 메모 쓰기 — 폰에서 친 `~/x` 줄이 다른 줄의 가린 모양과 같으면 전체 경로로 저장된다
- Date: 2026-12-02
- Where: `src/main/phone/phoneMemo.ts` `restorePhoneMemo` 의 `lineOriginal` 전체 폴백.
- What: 앞 쪽을 지워 자리가 밀린 쪽의 경로 줄을 되살리려고 다른 쪽의 원문도 찾는데, 그 탓에 폰에서 새로 친 `see ~/x.md` 가 다른 쪽의 `see /Users/<계정>/x.md` 와 모양이 같으면 전체 경로로 바뀐다. 0009 의 「고친 줄은 `~` 그대로」와 어긋난다. 폰으로 새는 것은 없다(저장되는 쪽이 Mac 원문).
- Surfaced by: PR #248 독립 검토(코드 추적).
- Fix direction: 위 쪽 id 가 생기면 쪽 안에서만 찾고 전체 폴백을 지운다.

### 🐛 폰 메모 쓰기 — 메모 글에 `[REDACTED]` 를 적으면 그 줄을 지울 때까지 폰 저장이 모두 거절된다
- Date: 2026-12-02
- Where: `src/main/phone/phoneMemo.ts` `restorePhoneMemo` 끝의 마스크 검사 → 409 `hidden_text`.
- What: 폰에서 새 줄에 `[REDACTED]` 글자를 치면 「Mac 이 숨긴 줄을 바꿨다」로 읽혀 거절되고, Retry 도 같은 거절이다. 다른 쪽 편집도 함께 막힌다.
- Surfaced by: PR #248 독립 검토.
- Fix direction: 쪽 id 가 생기면 「그 쪽 원문에 마스크로 바뀐 비밀이 있었나」로 판정해, 비밀 없던 쪽의 `[REDACTED]` 글자는 글로 저장한다.

### 🐛 Control API state — 답 전에 Esc 로 멈춘 Claude 세션이 15초 넘게 `busy` 로 남는다
- Date: 2026-11-28
- Where: Control API 세션 `state`(`ControlApiService` 의 busy/idle 판정 — 화면·출력 시각).
- What: 실제 Claude Code 2.1.332 에서 답 전에 Esc 하면 화면은 쉬는 입력 상자 + 돌아온 프롬프트인데 `state` 가 15초 넘게 `busy` 다(팀장 실측, fb-1128 f49af50a 확인 중). `wait` 가 그만큼 늦게 끝난다.
- Surfaced by: fb-1128 chat 갈래 실측(팀장 세션). 이번 범위(Chat 말풍선 접기) 밖이라 안 고쳤다.
- Fix direction: 돌아온 글이 든 입력 상자를 「쉼」으로 읽는지, busy 를 정하는 신호(최근 출력·스피너 줄)가 무엇인지 먼저 잰다.

### 🐛 탭 이름 칸 — 칸 안에서 마우스로 끌어도 글자가 선택되지 않는다
- Date: 2026-11-20
- Where: `src/renderer/src/components/SessionTabs/SessionTabBar.tsx` `TabNameInput`(탭 우클릭 Rename… · 탭 더블클릭, 13968765).
- What: mousedown 은 input 에 닿고 막히지 않는데(defaultPrevented false · dragstart·selectstart 없음), 끄는 동안 선택이 늘지 않고 커서만 마우스를 따라간다(`0-13 → 8-8 → 13-13`). 같은 앱의 Related 거르기 칸·사이드바 이름 칸은 같은 Playwright 끌기로 선택된다. 탭의 `select-none`·`draggable`·줄의 `overflow-x` 를 바꿔도 같았다.
- Surfaced by: fb-1120b T155 작성 중(시험은 이 단언을 빼고 0.8초 포커스 유지만 본다). 칸은 열릴 때 글 전체가 선택돼 바로 덮어쓸 수는 있다.
- Fix direction: 원인부터 — 탭 줄 위 다른 요소의 mousemove 처리·창 끌기 영역(app-region) 계산을 의심. 이름 칸 공용화(사이드바·Threads 줄 칸과 같은 부품)는 사람 컨펌 뒤.

### 🐛 앱 안 HTML 미리보기 — 닫으면 페이지에 남긴 코멘트가 사라진다
- Date: 2026-11-17
- Where: `src/main/docPreview.ts` `DOC_PREVIEW_BRIDGE` — `localStorage`·`sessionStorage` 를 페이지 메모리(`makeStore`)로 바꾼다.
- What: before-after 리뷰처럼 코멘트를 브라우저 저장소에 쓰는 페이지를 앱 미리보기로 열고 ×(또는 예전엔 Esc)로 닫으면, 다시 열 때 빈 상태다. 제보 b6a75106 의 Esc 쪽은 #157 에서 막았지만(문서 안 Esc 는 문서 몫) × 로 닫으면 같다.
- Surfaced by: fb-1117 작업 세션 B 보고(`_batches/fb-1117/reports/B.md` 발견 1).
- Fix direction: 토큰 폴더·문서 경로별로 main 이 앱 실행 동안 저장소 내용을 들고 있다가 다시 열 때 돌려준다(디스크에는 안 씀 — 결정 0013 의 「저장하지 않음」과 맞춤).

### 🐛 재시작(resume)하면 Shift+Tab 으로 바꾼 권한 모드가 풀린다
- Date: 2026-11-17
- Where: 앱 재시작 resume 이 저장된 `cliCommand` 를 그대로 친다(`--permission-mode default …` 로 연 세션이면 default 로 돌아감).
- What: 사람이 세션 안에서 auto·bypass 로 바꿔 두어도 앱을 재시작하면 시작 명령의 모드로 다시 뜬다. Control API 로 `--permission-mode default` 를 넣어 연 세션(총괄·팀장 배치)이 모두 해당. Fork 쪽은 #158 에서 부모 화면 모드를 붙이도록 고쳤다(제보 d2b9bf31).
- Surfaced by: fb-1117 작업 세션 A 실측(`_batches/fb-1117/reports/A.md` 발견 1).
- Fix direction: fork 에 쓴 `withPermissionMode`(화면 모드 → `--permission-mode <값>`)를 재시작 직전에도 적용하거나, 모드가 바뀔 때 저장 명령을 갱신.

### 🐛 Chat 스레드 칸 — 1280 에서 세션 메모 토글(빈 네모)이 칸 머리의 ✕ 옆에 겹친다
- Date: 2026-11-16
- Where: `components/SessionMemo.tsx:325` 의 메모 토글(`absolute top-2 right-14`, 세션 칸 오른쪽 위 고정)과 `ChatView/ThreadPanel.tsx` 머리의 닫기 ✕(칸의 오른쪽 위).
- What: Chat 이 스레드 칸을 열면 칸의 머리가 세션 칸의 오른쪽 위를 차지해, 메모 토글이 칸 머리 위(✕ 바로 왼쪽)에 빈 네모로 얹힌다. v1.34 스레드 칸부터 있던 배치로, Threads 목록 작업(impl-1116)이 만든 것은 아니다.
- Surfaced by: T145 캡처 `~/Downloads/_batches/impl-backlog-1116/shots/threads/t145-3-thread-open-1280-after.png`(오른쪽 위).
- Fix direction: 칸이 열려 있으면 토글을 칸 왼쪽(Chat 쪽)으로 옮기거나, 칸 머리에 자리를 비워 둔다.

### 🐛 Chat 스레드 칸 — 좁은 창(390)에 사이드바를 편 채 열면 칸 글이 한 글자씩 세로로 꺾인다
- Date: 2026-11-16
- Where: `ChatView/chat.css` 의 `@container chat-layout (max-width: 759px)` — Chat 폭이 760px 아래면 칸이 Chat 전체를 덮는다(의도). 390 창에 사이드바(256px)를 펴면 Chat 영역이 약 110px 이라, 덮은 칸 안의 머리·질문 카드가 그 폭으로 접힌다.
- What: 칸 이름이 `R` 한 글자, 「Waiting for you」·「Open as session」이 겹치고, 질문 카드 「Do you want to proceed?」가 한 글자씩 세로로 늘어선다. 칸 자체는 창 안에 있다(T117 은 사이드바를 접고 재서 통과).
- Surfaced by: T145 캡처 `~/Downloads/_batches/impl-backlog-1116/shots/threads/t145-4-threads-390-after.png`(오른쪽 칸).
- Fix direction: 칸에 최소 폭을 두고 그보다 좁으면 사이드바를 덮거나, 그 폭에서는 칸 대신 세션으로 연다(Open as session).

### 🐛 Chat 전환 — 질문 화면에서도 「터미널에 쓰던 글이 있다(여러 줄)」 알림이 뜬다
- Date: 2026-11-10
- Where: Terminal → Chat 전환의 초안 옮기기(`ConversationService.takeTerminalDraft` → `HandoffNoticeToast`). 화면의 입력 상자를 읽어 판단한다.
- What: 실제 Claude 2.1.322 AskUserQuestion(미리보기 칸이 있는 2문항) 화면 사본을 띄운 세션에서 Chat 으로 바꾸면 「There is text you were writing in the terminal (more than one line) — it stays there.」가 뜬다. 쓰던 글은 없다 — 질문 대화상자의 두 규칙선 사이(「Chat about this」 등)를 입력 상자로 읽은 것으로 보인다. 옮기는 글은 없어 해는 없고 알림만 틀리다.
- Surfaced by: fb-1110 T120 캡처(`tests/terminal/t120-ask-preview-card.spec.ts`, 고치기 전·후 둘 다).

### 🐛 `tests/terminal/t1-data-loss.spec.ts` — 부하가 높으면 「끝났다」를 입력한 명령 줄에서 읽고 일찍 센다
- Date: 2026-11-10
- Where: `waitForBufferText(…, 'SEQ-DONE-…')`(`tests/terminal/helpers.ts`)는 마지막 80줄에 그 글이 있으면 끝으로 본다. 입력한 명령 `seq 1 300000; echo SEQ-DONE-…` 자체에도 그 글이 있다.
- What: v1.31.0 빌드 전체 실행(부하 평균 21~32)에서 실패. 단독으로 다시 돌린 6터미널 시험도 부하 29~45 에서 두 번 다 `sess-t1-1 should reach 300000`(받은 값 161139 · 140599). 단독 1터미널은 30815 로 한 번 실패한 뒤 다음엔 통과. 6.8~10초 만에 끝나 `seq` 가 다 찍히기 전에 셌다. v1.30.0 이후 터미널 출력 경로 코드는 바뀌지 않았다.
- Surfaced by: `node scripts/release.cjs --version 1.31.0 --build`. 그 릴리즈는 `--skip-tests` 로 나갔다(T22·T26·T35 는 단독 재실행에서 통과).
- Impact: 시험의 헛실패로 보인다. 제품의 출력 유실과 구분이 안 돼, 머신이 바쁠 때 전체 스위트가 빨갛게 된다.
- Workaround: 부하가 낮을 때 그 스펙만 다시 돌린다.
- Fix direction: 끝 표지를 명령 줄에 안 나오는 글로 만든다(예: `echo SEQ-DONE-$((1+1))` → 화면엔 `SEQ-DONE-2`). 그 뒤 부하 속에서 다시 재서 진짜 유실인지 가른다.

### 🐛 `tests/terminal/t78-phone-quality.spec.ts` — 전체 스위트에서 가끔 재연결 뒤 「typed while away」가 Mac 터미널에 안 닿는다
- Date: 2026-11-10
- Where: T78 재연결 단계(298–303줄) — 폰 서버를 껐다 켠 뒤 입력칸 글을 보내고 `waitForBufferText(…, 'typed while away', 15_000)` 로 기다린다.
- What: v1.30.0 릴리즈 빌드의 두 번째 전체 실행에서 1450 통과 · 이 1건 실패. 같은 코드로 첫 전체 실행은 통과했고, 따로 3번 돌려 3번 다 통과했다.
- Surfaced by: `node scripts/release.cjs --version 1.30.0 --build` 의 전체 시험. 그 릴리즈는 `--build --skip-tests` 로 나갔다(타입 검사는 돌았다).
- Impact: 제품 결함인지 시험 시간 문제인지 아직 모른다. 원인은 재 보지 않았다. 전체 스위트가 부하 속에서 다시 빨갛게 될 수 있다.
- Workaround: 그 스펙만 다시 돌린다(`pnpm test:term t78`).
- Fix direction: 실패할 때 폰 소켓이 다시 붙었는지(「Reconnecting…」이 사라졌는지)와 보내기 응답을 함께 남기게 해서, 다음 실패에서 원인을 가른다.

### 🐛 저장된 명령이 에이전트 이름이 아니면 재시작 때 맨 `claude`·`codex` 로 친다
- Date: 2026-11-08
- Where: `src/shared/agentCommand.ts` `decideAgentCommand` 의 `fallback` 이 `inputCommand: agent` 를 준다. 저장값은 `storedCommand` 로 남는다. 재시작 입력은 `src/main/index.ts` · `src/renderer/src/utils/resumeCommand.ts`.
- What: `node /x/mock.cjs` 로 저장된 세션을 재시작하자 `claude --resume <id>` 가 입력됐다. `origin/main` 은 저장값을 그대로 쳤다. `ccr code`·`npx …` 처럼 감싼 명령도 같은 길을 탈 것이다(코드 근거, 그 명령들로 재지는 않았다).
- Surfaced by: 합친 판 실기기 시험(`feat/phone-1107`). `tests/terminal/helpers.ts` 가 모의를 `claude` 이름으로 감싸서 스위트에는 안 잡힌다.
- Impact: 감싼 명령을 쓰는 사람은 재시작에서 그 명령을 잃고 맨 CLI 가 뜬다.
- Workaround: 터미널에서 감싼 명령으로 직접 resume 한다.
- Fix direction: D4 N2 의 계약(모르는 명령을 다시 치지 않음)과 맞물려 사람이 정한다. 맨 CLI 로 칠지, 저장값을 칠지, 치지 않고 안내할지.

### 🐛 모드 칩 — shift+tab 으로 기본 모드로 돌려도 다음 프롬프트까지 옛 칩이 남는다
- Date: 2026-11-07
- Where: `src/main/ConversationService.ts:241` · `src/main/screenLines.ts` `screenAgentMode`. 화면의 모드 줄을 먼저 보고, 없으면(`null`) 기록의 `permissionMode` 로 돌아간다. 기본 모드는 화면에 모드 줄이 없어 `null` 이다.
- What: `bypass` 에서 shift+tab 으로 기본 모드로 돌리면 화면에는 모드 줄이 없는데 칩은 마지막 프롬프트의 `bypass` 를 계속 보인다. 코드를 읽어 찾았다. 실제 Claude 에서 재현하지는 않았다.
- Surfaced by: fb-1106 기획 세션의 diff 리뷰(v1.27.0 머지 전).
- Impact: 다음 프롬프트를 보낼 때까지 칩의 모드가 실제와 다르다. 권한 동작 자체는 바뀌지 않고 표시만 틀리다.
- Workaround: 프롬프트를 하나 보내면 맞아진다.
- Fix direction: 입력 상자가 보이는데 모드 줄이 없으면 「기본 모드」로 읽는다(화면을 못 읽은 경우와 구분). `screenAgentMode` 가 두 경우를 나눠 돌려주게 한다.

### 🐛 폰 ⚙ 메뉴 — 열린 채 다른 세션 알림이 오면 띠가 메뉴 첫 줄을 덮는다
- Date: 2026-11-07
- Where: `src/renderer/src/phone/phone.css` `.phone-droplet`(알림 띠) · `.phone-menu`.
- What: 폰 ⚙ 메뉴가 열려 있을 때 다른 세션 알림 띠가 뜨면 메뉴 첫 줄(`Return sends the message`)을 가린다. 캡처 `t96-phone-settings-390-after.png`(리뷰 폴더 `~/Downloads/_batches/fb-1106/review/CLImanger/`).
- Surfaced by: fb-1106 기획 세션의 화면 리뷰. v1.27.0 변경 때문인지는 확인하지 않았다.
- Impact: 알림 띠가 사라질 때까지 메뉴 첫 줄을 못 누른다.
- Workaround: 띠가 사라지기를 기다리거나, ⚙ 의 「알림 표시」를 끈다.
- Fix direction: 메뉴가 열려 있는 동안 띠를 미루거나 메뉴 아래로 내린다. 다른 시트(서랍·설정)와 같은 규칙으로 정한다.

### 🐛 Chat 보내기 버튼 — 글을 써도 파란 배경이 안 나온다
- Date: 2026-11-06
- Where: `src/renderer/src/components/ChatView/chat.css` `.chat-composer-send { background: #2563eb }`. Tailwind 리셋의 `[type="button"] { background-color: transparent }` 이 클래스 하나와 무게가 같고 더 뒤에 와서 이긴다.
- What: 입력칸에 글이 있을 때 보내기 버튼의 계산된 배경이 `rgba(0, 0, 0, 0)` 이다(앱에서 `getComputedStyle` 로 쟀다). 의도한 파랑이 한 번도 안 나온 것으로 보인다. 클래스 하나로 배경을 주는 다른 `<button type="button">`(`.chat-busy-draft-button` 등)도 같은 조건이다 — 그쪽은 재지 않았다.
- Surfaced by: fb-1106 「내 마지막 말」 띠의 배경이 투명하게 나와 원인을 찾다가. 그 띠는 `button.chat-pinned-last` 로 고쳤다.
- Impact: 보낼 수 있는 상태인지 색으로 안 갈린다. 동작은 정상이다.
- Workaround: 없음. 화살표 색으로 구분된다.
- Fix direction: 지금 화면에 익숙해졌을 수 있어 바로 바꾸지 않았다. 파랑을 원하면 선택자 무게만 올린다(`button.chat-composer-send`). 같은 조건의 버튼을 함께 재서 고친다.

---

### 🐛 메인 헤더 — 창 폭 390 · 사이드바 닫힘에서 「Related」 글자가 ‹ › 버튼과 겹친다
- Date: 2026-10-30
- Where: `App.tsx` 메인 헤더 — 왼쪽 묶음(사이드바 열기 · `SessionHistoryButtons` ‹ › · 브레드크럼)과 오른쪽 묶음(`ParentSessionButton` ·
  `RelatedSessionsButton` · 검색 …). 오른쪽 묶음은 `shrink-0` 이라 줄지 않는다.
- What: 390 폭에서 오른쪽 버튼 줄이 왼쪽 칸까지 밀고 들어와, 「Related」 글자 위에 ‹ › 가 겹쳐 「Rela‹ted ›」로 보였다.
- Surfaced by: 세션 작업 리스트 1차(브랜치 `feat/session-tasks-1030`, 방향이 바뀌어 머지 안 함) T71 의 390 캡처 — 그 변경은 헤더를 건드리지 않았다. 체크리스트 2차가 헤더에 칩을 넣으면 더 빠듯해진다.
- Impact: 좁은 창에서만. 버튼은 눌리지만 무엇을 누르는지 읽기 어렵다.
- Workaround: 창을 넓힌다.
- Fix direction: 좁을 때 Related 는 아이콘만(이미 분할 칸 헤더의 `compact`), 또는 왼쪽 묶음에 `overflow-hidden`.
- 2026-12-02: Related 버튼이 헤더에서 빠졌다(결정 0017 — 사람 ④ 리뷰). 「Rela‹ted ›」 겹침 자체는 더 안 생기지만 오른쪽 묶음 `shrink-0` 은 그대로라 아래 재발(체크리스트 칩 · 인박스 종)은 남는다.
- 재발(2026-11-05 fb-1105, v1.24.0 = `origin/main`): 같은 390·사이드바 닫힘에서 이번엔 **체크리스트 칩의 「0/1」 위에 인박스 종**이 겹쳐
  「0/1🔔」로 보였다. 고치기 전 코드와 고친 코드 캡처가 같아 그 회차 변경(헤더 칩이 프로젝트를 따라감)과는 무관하다.
  캡처 `~/Downloads/_batches/fb-1105/review/solhun-web-page/before-follow/header-follow-other-390.png`. 칩이 들어오며 위 「더 빠듯해진다」가 실제가 됐다 —
  고칠 때 Related 와 칩·종을 한 번에 본다.

---

### 🐛 `Settings.tsx` — 라이트 테마가 없다(Light 옵션은 막아 둠)
- Date: 2026-10-09 · 2026-12-05 고침(fb-1205b c684259e — 옵션을 막음, 라이트 테마는 백로그)
- Where: `src/renderer/src/components/Settings.tsx` 의 Theme 선택(`settings.theme`) ↔
  `src/renderer/src/assets/index.css` 의 `:root.light` / `.light …` 규칙(57곳, 한 번도 붙은 적 없음)
- What: `light` 클래스를 `<html>` 에 붙이는 코드가 renderer 어디에도 없다. 예전엔 Light 를 골라 저장해도 아무 일도 안 해
  「고장 난 설정」이었다. 12-05 부터 Light 는 꺼진 채 「Light (not ready yet)」로 보이고, 저장값이 `light` 여도 Dark 로 보인다
  (저장값은 그대로 둔다). 라이트 테마 자체는 아직 없다 — [`backlog.md`](backlog.md) 「라이트 테마」.
- Surfaced by: 사이드바 검색·복사 알림의 라이트 테마 캡처를 찍다가. QA 제보 c684259e(qa-1205-b4).
- Impact: 사용자 — 라이트 화면을 쓸 수 없다(고를 수 없다는 것은 화면에 적혀 있다).
- Workaround: 없음(다크만 쓴다).
- Fix direction: 연결하기 전에 라이트 규칙이 지금 화면을 감당하는지부터 본다 — 새 컴포넌트들이 쓰는 `text-gray-200`·
  `bg-white/5` 등은 `.light` 오버라이드가 없다. 연결하면 옵션을 다시 켠다(T338 이 「꺼짐」을 본다 — 같이 고친다).

---

### 🐛 `App.tsx` — Control API 로 세션을 닫으면 그 탭이 보이던 화면이 빈 화면이 된다
- Date: 2026-10-03 · 2026-12-05 분할 쪽 고침(fb-1205b 58428d34, T337 — 닫힌 세션의 칸이 빠지고 마지막 칸이면 단일 보기)
- Where: `src/renderer/src/App.tsx` 의 `onSessionEvent` `case 'closed'` —
  `setActiveSession(prev => (prev?.id === event.sessionId ? null : prev))`
- What: 사이드바 삭제·Cmd+W 는 이제 위(없으면 아래) 탭으로 넘어가지만(T26), API 가 닫은 세션은
  여전히 `null` 로 떨어진다(단일 보기). 분할 화면의 빈 칸은 12-05 에 고쳤다 — 남은 것은 단일 보기의 이웃 이동뿐.
- Surfaced by: 탭 이동·삭제 일관성 수정(T26) 중 같은 상태를 바꾸는 다른 경로를 훑다가.
- Impact: 사용자 — AI 가 사용자가 보고 있던 세션을 닫으면 화면이 비고, 다음 Cmd+] 는 첫 탭으로 간다.
- Workaround: 사이드바에서 탭을 다시 클릭.
- Fix direction: 이 리스너는 `[]` 의존성이라 최신 `sortedWorkspaces` 를 못 본다. ref 로 최신 순서를
  들고 `neighborSession()`(`utils/sessionNavigation.ts`)을 쓴다. 분할 칸은 목록에서 사라진 세션을 보는 effect
  (`splitPanesGone`)가 이미 정리한다 — 같은 자리에서 이웃을 고르면 된다. AI 가 닫은 세션 대신 다른 세션을 띄우는 게
  맞는지는 사람이 정할 일이다(사이드바 Delete 와 같게 할지).

---

### 🐛 `tests/terminal/` — 두 테스트가 gitignore된 fixture에 의존해 새 클론에서 실패한다
- Date: 2026-08-16
- Where: `t2-scroll-bounce.spec.ts:267`, `t3-history-preservation.spec.ts:106` — 둘 다
  `scripts/mock-cli/recordings/claude.jsonl`을 참조. 그 경로는 `.gitignore:13`으로 제외돼 있고
  `git ls-files scripts/mock-cli/recordings`는 0건이다.
- What: 저장소를 새로 클론하면 녹화 파일이 없다. `replay.cjs`가 없는 파일을 재생하려다 아무것도
  출력하지 않고, 테스트는 `REPLAY-COMPLETE`를 기다리다 **96초 타임아웃**으로 실패한다. 실패
  메시지는 "timeout waiting for REPLAY-COMPLETE"뿐이라 원인이 fixture 부재라는 단서가 없다.
  조용히 통과하지는 않는다(그건 확인함) — 하지만 원인 파악에 드는 시간이 문제다.
- Surfaced by: 저장소 ops 부트스트랩 중 `scripts/AGENTS.md`를 쓰면서 "recordings는 커밋되어
  있다"고 적었다가 실측(`git ls-files`)에서 아님을 확인. 이어서 파일을 잠시 옮기고 t3를 돌려
  실제 실패 양상을 확인했다.
- Impact: 개발 — 새 기여자와 CI가 33개 중 2개를 돌릴 수 없다. 그 2개는 실제 CLI 바이트 스트림
  회귀(스크롤 튐·히스토리 유실)를 잡는 유일한 테스트라 커버리지 손실이 크다.
- Workaround: `scripts/mock-cli/record-claude.cjs`로 직접 녹화 (실 API 토큰 소모).
- Decision: 미정 — 선택지가 셋이고 성격이 다르다. (a) 녹화본을 커밋 (저장소 크기·라이선스 판단
  필요), (b) fixture 없으면 `test.skip`으로 건너뛰기 (커버리지 구멍이 조용해짐 — 위험), (c) 작은
  합성 fixture를 만들어 커밋 (실제 CLI 바이트가 아니라 회귀 검출력이 떨어짐). 저장소 소유자
  결정이 필요해 구조 정리 커밋에 섞지 않았다.


---

### 🐛 Settings 뒤에 가려지는 라이선스 창
- 2026-12-27 기준 커밋 `e806b777e`에서 Settings의 licenses를 누르면 `ThirdPartyNotices.tsx`가 본문에 여는 창(z-index 120)이 Settings(z-index 300) 뒤에 남는다. 창 중앙에서 `document.elementFromPoint`로 확인했다. 창을 닫는 Esc는 동작한다.
