---
description: When touching an area that misbehaves, or when triaging a report against known-wrong behavior
authority: Defects observed in this repository and deliberately not fixed yet
status: active
owner: maintainer
last-reviewed: 2026-08-18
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

### 🐛 터미널 데몬 — 「Waiting for the terminal host」 띠가 세션 오른쪽 위 메모 버튼을 덮는다
- Date: 2026-12-07
- Where: `src/renderer/src/components/HostWaitingNotice.tsx`(`absolute inset-x-0 top-0 z-10 m-3` — 터미널 칸 위쪽 전체 폭).
- What: 1280·900·640 모두 띠가 세션 오른쪽 위 메모 버튼 자리를 덮는다. 데몬이 멈췄을 때(살아 있지만 답 없음)만 뜬다 — 스위치 켬 + 멈춘 데몬.
- Surfaced by: QA screens-1207 `2-host-waiting-after-{1280,900,640}.png`(`~/Downloads/_verify/climanager/pty-daemon-qa/screens-1207/`).
- Fix direction: 띠 오른쪽을 메모 버튼 폭만큼 비우거나(`right` 여백) 띠를 메모 버튼 아래로 내린다.

### ❓ 터미널 데몬 — 살아 있지만 끝내 답하지 않는 데몬의 세션은 빈 화면으로 기다린다
- Date: 2026-12-07
- Where: `src/main/TerminalManager.ts` `adoptFromDaemon`(조용한 데몬이면 1초마다 다시 attach — 프로세스가 사는 동안 끝없이) · `readAdoptable`(시작 목록은 30초까지만)
- What: 데몬 프로세스가 멈추거나(SIGSTOP) 막혀 영영 답하지 않으면, 그 데몬이 쥔 세션의 터미널은 뷰가 뜨지 않은 채 기다린다. 그 전엔 두 번째 셸을 앱에 띄워 데몬 쪽(에이전트)을 버렸다 — 6차 리뷰가 그것을 결함으로 봤고 Orca 도 주인에게만 attach 한다. 빠져나가는 길은 데몬을 끝내는 것(Terminate All & Quit 은 답을 5초만 기다림)뿐이고 화면에 안내가 없다.
- Surfaced by: pty-daemon-followup6-1207 #3.
- Fix direction: 기다리는 동안 그 터미널에 「Waiting for the terminal host…」 한 줄, N초 넘으면 「Start a new shell instead」 버튼 — 무엇을 버릴지는 사람이 고른다(❓ 사람 결정).

### 🐛 터미널 데몬 — 이어받은 프로그램의 스냅샷에 줄 끝 대기 커서·스크롤 영역이 없다
- Date: 2026-12-07
- Where: `src/main/ptyDaemon/ptyDaemonEntry.ts` attach(`serializer.serialize`) · `src/main/TerminalMirror.ts` `snapshot` — 둘 다 기본 `@xterm/addon-serialize`. Settings › Terminal «Keep Sessions Across Restarts»(Preview, 기본 끔)일 때 이어받기마다. 데몬 없이도 렌더러 새로 고침·창 다시 열기에서 같은 스냅샷을 쓴다.
- What: 마지막 칸까지 찬 줄(wrap-pending)의 커서가 한 칸 왼쪽으로, 스크롤 영역(DECSTBM)·origin mode·저장 커서는 빠진다 — 이어받은 프로그램의 다음 상대 이동 출력이 한 칸·한 영역 어긋난다(헤더가 스크롤백으로 밀림). T398 3a · 3b `test.fail`, CATALOG §A 17건 중 4건만 통과.
- Surfaced by: pty-daemon-followup4-1207(DeepSeek 리뷰 #3).
- Fix direction: Orca 처럼 스냅샷 뒤에 복원 시퀀스(DECSTBM·DECOM·DECSC·절대 커서, wrap-pending 표시)를 붙이는 함수 하나를 데몬과 `TerminalMirror` 가 같이 쓴다 — 두 곳이 쓰는 모듈이라 **사람 컨펌 먼저**. SGR 22→1 순서·OSC 8 은 애드온 패치가 필요(별건).

### 🐛 터미널 데몬 — gap 뒤 이미 열린 터미널 뷰의 스크롤백에는 빈 구간이 남는다
- Date: 2026-12-07
- Where: `src/main/TerminalManager.ts` `onReattached`(main 미러만 데몬 스냅샷으로 다시 맞춤) · 렌더러 `TerminalView` 에 「스냅샷으로 다시 그리기」 IPC 가 없다.
- What: 앱이 60초 넘게 멈춰 keep-tail `gap` 이 나면 main 미러(Control API·폰·다음 attach 의 원본)는 데몬 사본으로 돌아오지만, 그때 열려 있던 xterm 뷰는 빠진 구간을 그대로 둔다(화면은 다음 출력으로 다시 그려짐). 창을 다시 열면 맞다. 연결이 잠깐 끊겼다 다시 붙을 때 그 사이 출력도 같다.
- Surfaced by: pty-daemon-followup4-1207 #2.
- Fix direction: main 이 출력을 보류하고 뷰에 `terminal-resync-<id>`(스냅샷·크기·attachToken)를 보내 뷰가 reset → 스냅샷 → `terminal-attached` (불변식 6 순서 그대로).

### 🐛 터미널 데몬 — keep-tail 이 동기 출력(DEC 2026) 프레임 중간을 자를 수 있다
- Date: 2026-12-07
- Where: `src/main/ptyDaemon/ptyDaemonEntry.ts` `trimToTail` — 서로게이트 짝은 맞추지만(T398 8) `ESC[?2026h … ESC[?2026l` 경계는 안 본다.
- What: 잘린 꼬리가 프레임 끝(`?2026l`)만 가지면 그 뒤 출력이 동기 프레임 안으로 들어간 채 그려질 수 있다. 60초 멈춘 앱에서만.
- Surfaced by: pty-daemon-followup4-1207 #8(Orca `daemon-stream-data-split.ts`).
- Fix direction: 자를 자리를 마지막 `?2026l` 뒤(또는 열린 프레임 앞)로 옮긴다.

### ❓ 터미널 데몬 — 앱 둘이 같은 pty 를 잡으면 크기·Cmd+K 가 다른 쪽에 안 간다
- Date: 2026-12-06
- Where: 데몬은 클라이언트 여럿을 받지만 `resize`·`clear` 를 다른 클라이언트에 알리지 않는다. 앱에는 단일 인스턴스 잠금(`requestSingleInstanceLock`)이 없다.
- What: 같은 userData 로 앱이 둘 뜨면 둘 다 같은 셸을 이어 받고 입력도 둘 다 간다(T416 two apps). 한쪽이 창 크기를 바꾸면 다른 쪽 화면은 옛 크기로 접힌다. 크로스 리뷰 R7.
- Surfaced by: pty-daemon-review-result-1206 R7 · T416.
- Fix direction: 사람이 정할 것 — 앱 단일 인스턴스 잠금 또는 데몬이 크기 변경을 모든 클라이언트에 방송.

### ❓ Claude 2.1.337 fullscreen 렌더러 — 터미널에 스크롤백이 남지 않는다
- Date: 2026-12-06
- Where: Claude Code 2.1.337 이 체험으로 스스로 켜는 `tui: fullscreen`(대체 화면 `ESC[?1049h`, Claude 가 스크롤을 직접 가짐). 이 맥 `~/.claude.json` `fullscreenUpsellSeenCount` 3.
- What: 데몬이든 앱이든 대체 화면에는 스크롤백이 없어, 앱을 다시 띄우면 마지막 화면만 보인다(T415: 대화 기록 200줄 · 화면 41행). 데몬 결함은 아니고 `tui: default` 면 200줄이 모두 남는다. 앱의 히스토리 복원(0008)·Chat 아닌 터미널 스크롤이 이 모드에서 뜻이 없다.
- Surfaced by: pty-daemon-develop-1206 3단계(T415 `T415_TAP` 녹화에 1049h).
- Fix direction: 사람이 정할 것 — 그대로 둘지, 세션 시작 명령에 `--settings '{"tui":"default"}'` 를 권할지.

### 🐛 Chat — Stop 이 숨긴 프롬프트만 남은 대화는 여전히 빈 칸
- Date: 2026-12-07
- Where: `src/renderer/src/components/ChatView/chatLib.ts` `turnsFilteredOut` — 거르기(Mine·Agents·Settings Hide)가 숨긴 턴만 센다.
- What: 읽힌 턴이 Stop 으로 답 전에 멈춘 프롬프트(`stoppedPromptTurns`·`returnedPromptTurns`)뿐이면 안내도 「No conversation yet」도 없이 빈 칸이다. 끌 거르기가 없어 이번 안내 대상이 아니다.
- Surfaced by: fb-1206 7eb79e75(T388 「only Stop hides it」 — null 을 고정).
- Fix direction: 그 경우 `NoTurnsYet` 을 그린다(멈춘 프롬프트는 입력칸에 돌아가 있으니 「아직 대화 없음」이 맞다).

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

### 🐛 Chat — 세션을 연 직후 0.15초 안에 끌어 고른 글이 지워진다
- Date: 2026-12-04
- Where: `src/renderer/src/components/ChatView/Composer.tsx` `FOCUS_DELAY_MS`(150) 뒤 입력칸 자동 포커스.
- What: Chat 을 연 뒤 0.15초 안에 답 글(인라인 code 포함)을 끌어 고르면, 늦게 오는 입력칸 포커스가 문서 선택을 지운다. 사람 손으로는 드물다 — 열자마자 끄는 경우만.
- Surfaced by: fb-1204 62653864(T292 작성 중 — 시험은 1초 기다린 뒤 끈다).
- Fix direction: 포커스 직전에 `window.getSelection()` 이 Chat 글 안에 펼쳐져 있으면(접힌 선택 아님) 포커스를 건너뛴다.

### 🐛 Chat — 복원된 에이전트가 뜨기 전에 보내면 거절되거나 글이 입력칸에 남는다
- Date: 2026-12-04
- Where: `ConversationService` 보내기(`agentInFront` → `TerminalManager.foregroundProgram`) · `ControlApiService.typeAndSubmit`.
- What: 앱 재시작 뒤 Chat 은 대화 기록 파일로 턴을 바로 보여 주지만, 터미널의 에이전트는 아직 뜨는 중일 수 있다. 그때 보내면 (1) 셸이 아직 앞이면 「The agent in this session is not running…」으로 거절되고, (2) 프로그램이 뜨는 중(tty 가 cooked)이면 글과 Enter 가 줄 단위로 넘어가 Enter 가 줄바꿈이 된다 — chat-mock 은 그 줄바꿈을 버려 글이 입력칸에 남았다(node-pty 로 재현). 실제 Claude·Codex 가 그 줄바꿈을 어떻게 받는지는 보지 않았다. 사람에게는 「한 번 더 보내면 됨」 수준이라 이번엔 시험(T160)만 기다리게 했다.
- Surfaced by: v1.45 릴리즈 전체 시험의 T160(부하 23–39). 같은 모양의 시험 경쟁이 T19 「4. text sent right after Escape arrives whole」에서도 부하 27 에서 한 번 났다 — 모의 에이전트가 뜨기 전에 Escape·글이 셸로 갔다(`zsh: command not found: fter`).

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

### 🐛 플러그인 탭 — 포커스가 플러그인 프레임 안이면 ⌘⇧W(Close Tab)가 아무 일도 안 한다
- Date: 2026-12-01
- Where: `src/main/index.ts` 의 플러그인 프레임 키 전달(`before-input-event`, ⌘W 만 — `!input.shift`) · App `handleTabShortcut`.
- What: 렌더러는 프레임 안의 키를 못 받는다. ⌘W 는 main 이 대신 받아 플러그인 탭을 닫지만 ⌘⇧W 는 넘기지 않는다. 포커스가 프레임 밖이면 `handleTabShortcut` 이 플러그인 탭을 닫는다(시험 없음).
- Surfaced by: fb-1201 r2 탭 단축키(79e0a2f) 검토. 이번 범위 밖이라 안 고쳤다.
- Fix direction: main 의 프레임 키 전달에 Close Tab 바인딩(사람이 바꾼 키 포함)을 더하고 T219 에 프레임 포커스 ⌘⇧W 를 단언한다.

### 🐛 Control API state — 답 전에 Esc 로 멈춘 Claude 세션이 15초 넘게 `busy` 로 남는다
- Date: 2026-11-28
- Where: Control API 세션 `state`(`ControlApiService` 의 busy/idle 판정 — 화면·출력 시각).
- What: 실제 Claude Code 2.1.332 에서 답 전에 Esc 하면 화면은 쉬는 입력 상자 + 돌아온 프롬프트인데 `state` 가 15초 넘게 `busy` 다(팀장 실측, fb-1128 f49af50a 확인 중). `wait` 가 그만큼 늦게 끝난다.
- Surfaced by: fb-1128 chat 갈래 실측(팀장 세션). 이번 범위(Chat 말풍선 접기) 밖이라 안 고쳤다.
- Fix direction: 돌아온 글이 든 입력 상자를 「쉼」으로 읽는지, busy 를 정하는 신호(최근 출력·스피너 줄)가 무엇인지 먼저 잰다.

### 🐛 Chat 「일하는 중」 — 대화 글 속 `(esc to interrupt)` 를 진행 중인 턴으로 읽는다(대화 상자가 없을 때)
- Date: 2026-11-23
- Where: `src/main/ConversationService.ts` `refreshScreen`(`entry.working = prompt === null && screen.some(isBusyRow)`) · `TerminalMirror.showsBusy`/`screenStatus`(사이드바 상태 점).
- What: 화면 어디든 `esc to interrupt` 나 스피너처럼 읽히는 줄(`* 정리 중… (2개 남음)`)이 있으면 쉬는 세션도 「working」이다 — Chat 은 「Claude is working…」을 띄우고 보낸 글은 대기열에서 안 빠진다. 대화 상자가 그려진 동안은 fb-1123 f7bff999 에서 막았다(`readPrompt` 가 상자 자기 줄만 본다). 상자에 답한 뒤 그 대화 글이 화면에 남아 있으면 다시 생긴다.
- Surfaced by: fb-1123 2회차 f7bff999(`t164-fb1123-r2-chat` FORM4 — 상자 위에 그 말을 둔다).
- Fix direction: 스피너 줄은 입력 상자 윗선 바로 위(몇 줄 안)에만 그려진다 — 입력 상자가 있으면 그 위 몇 줄만 보게. 사이드바 점·Stop·대기열이 같은 판정을 쓰므로 T66·T94·T67 과 함께.

### 🐛 탭 이름 칸 — 칸 안에서 마우스로 끌어도 글자가 선택되지 않는다
- Date: 2026-11-20
- Where: `src/renderer/src/components/SessionTabs/SessionTabBar.tsx` `TabNameInput`(탭 우클릭 Rename… · 탭 더블클릭, 13968765).
- What: mousedown 은 input 에 닿고 막히지 않는데(defaultPrevented false · dragstart·selectstart 없음), 끄는 동안 선택이 늘지 않고 커서만 마우스를 따라간다(`0-13 → 8-8 → 13-13`). 같은 앱의 Related 거르기 칸·사이드바 이름 칸은 같은 Playwright 끌기로 선택된다. 탭의 `select-none`·`draggable`·줄의 `overflow-x` 를 바꿔도 같았다.
- Surfaced by: fb-1120b T155 작성 중(시험은 이 단언을 빼고 0.8초 포커스 유지만 본다). 칸은 열릴 때 글 전체가 선택돼 바로 덮어쓸 수는 있다.
- Fix direction: 원인부터 — 탭 줄 위 다른 요소의 mousemove 처리·창 끌기 영역(app-region) 계산을 의심. 이름 칸 공용화(사이드바·Threads 줄 칸과 같은 부품)는 사람 컨펌 뒤.

### 🐛 화면 줄 읽기 — Codex(및 답 속) 표 구분선 `────  ────` 을 입력 상자 윗선으로 읽는다
- Date: 2026-11-17
- Where: `src/main/screenLines.ts` `BOX_LABELED_RULE`(`^─{2,}\s.*─$`, /rename 한 Claude 상자 윗선용) — `linesUnderInputBox`(사이드바 상태 점의 질문 판정 범위) · `screenBackground` · `screenSummary`(Related 마지막 줄) · `screenAgentMode` 가 같은 규칙을 쓴다.
- What: Codex 0.166 은 답의 표 행 사이에 `────────  ────────` 를 그리고, 이 줄이 「이름 붙은 상자 윗선」에 맞는다. Chat 보내기·Autocron 붙기는 #161 에서 Codex 를 상자 리더에서 빼 고쳤지만(제보 1d15e1c2), 나머지 화면 읽기는 Codex 화면의 표 구분선을 여전히 상자 선으로 본다.
- Surfaced by: fb-1117 2회차 작업 세션 D(`_batches/fb-1117/reports/D.md` 발견 1). 재현 fixture `tests/terminal/fixtures/prompts/codex-0.166-table-idle.ans`.
- Fix direction: 레이블 뒤 첫 글자가 `─` 가 아니게(`^─{2,}\s+[^─\s].*─$`) — 표 구분선은 빠지고 `──── 이름 ─` 줄은 남는다.

### 🐛 Codex 여러 줄 초안 — 첫 줄이 빈칸이면 입력줄이 빈 것으로 읽힌다
- Date: 2026-11-17
- Where: `src/main/TerminalMirror.ts` `codexInput()` — 맨 아래 밝은 `›` 줄 하나만 읽는다(#161).
- What: Shift+Enter 로 빈 줄에서 시작한 Codex 초안(첫 줄 공백, 둘째 줄부터 글)은 typed 가 `''` 라 Chat 보내기·Autocron 붙기가 통과해 초안과 섞일 수 있다.
- Surfaced by: #161 독립 diff 리뷰 · 작업 세션 D.
- Fix direction: `›` 줄부터 커서 행까지(빈 줄 전) 읽는다 — 실제 Codex 는 입력 중 커서가 입력줄에 있다(녹화 확인). chat-mock 은 커서가 hint 줄에 남아 같이 고친다.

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

### 🐛 Claude 로그인 메뉴가 떠 있어도 Chat 전송이 「Sent」로 끝난다
- Date: 2026-11-08
- Where: `AWAITING_INPUT_PATTERNS`(`src/main/TerminalMirror.ts` 쪽 판정) · `ConversationService` 보내기 확인. 격리 Claude 2.1.319 의 `Select login method` 메뉴.
- What: 그 메뉴에 문서 코멘트 120자를 보냈는데 시트는 `Sent to …` 를 보이고 대화 기록은 0건이었다. `phone-input` 은 1건 남았고 메뉴는 그대로였다.
- Surfaced by: 합친 판 실기기 시험(위 결함으로 실제 CLI 가 뜬 세션).
- Impact: 로그인 전 세션에서만 생긴다. 보낸 글이 사라지는데 성공으로 보인다.
- Workaround: 터미널에서 로그인한 뒤 다시 보낸다.
- Fix direction: 이 메뉴를 질문 대기로 읽거나, 보낸 뒤 기록에 글이 들어왔는지로 판정한다.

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

### 🐛 `src/main/index.ts` — 업데이트 확인이 「버전이 다르면 업데이트」라 더 낮은 버전도 권한다
- Date: 2026-10-21
- Where: `src/main/index.ts` 의 `check-for-update` 핸들러 — `if (latestVersion && latestVersion !== currentVersion)` 이면
  `hasUpdate: true`. 받는 쪽은 `App.tsx` 의 주기 확인(토스트)과 `Settings.tsx` 의 수동 확인.
- What: 크기 비교가 아니라 같은지만 본다. 게시 전 v1.14.2 설치본을 띄우자 왼쪽 아래에 「Update Available v1.14.1」이 떴다 —
  지금 버전보다 낮은 GitHub 최신 릴리즈를 업데이트로 권한 것이다.
- Surfaced by: v1.14.2 릴리즈 중 설치본에서 세션 링크를 캡처하다가.
- Impact: 평소 사용자에겐 안 보인다(게시 뒤엔 최신 = 지금 버전). 릴리즈를 내려 최신이 한 단계 낮아졌을 때와, 게시 전 빌드를 돌릴 때
  다운그레이드를 권한다. 「Download」를 누르면 무엇이 되는지는 확인하지 않았다(`autoUpdater.allowDowngrade` 는 설정하지 않음).
- Workaround: 「Later」.
- Fix direction: semver 로 `latest > current` 일 때만 `hasUpdate`. electron-updater 의 `update-available` 이벤트는 이미 크기를 비교하니
  그 결과(`result.isUpdateAvailable` 등)를 그대로 쓰는 쪽이 간단하다.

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
- Surfaced by: 저장소 ops 부트스트랩 중 `scripts/CLAUDE.md`를 쓰면서 "recordings는 커밋되어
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
