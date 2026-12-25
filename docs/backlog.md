---
description: When picking up deferred work, or when parking something found mid-task
authority: Work observed in this repository and consciously not done yet
status: active
owner: maintainer
last-reviewed: 2026-09-30
---

# Backlog

Work that was **seen in this repository**, with evidence, and deliberately left undone. Not a
roadmap and not a wishlist: every entry names a path and a trigger that makes it actionable.

Any session may append to `## Open` without running a curation skill.

## Open

- **Autocron 폼에서 쓰던 글이나 남이 고친 것을 잃는 길 셋** (2026-12-25 PR 리뷰, 전부터) — ① 이 맥 예약의 Save 는 그사이 폰·에이전트·다른 창이 고친 것을 말없이 덮는다(`src/renderer/src/components/LoopDashboard/AutocronPanel.tsx`, 재현). 다른 맥 예약은 판을 견줘 막는다 ② 폼을 쓰다 목록의 다른 줄이나 다른 봇을 누르면 묻지 않고 글이 사라진다(두 리뷰어가 따로 봄) ③ 이 맥의 폴더 고르개를 연 채 맥을 바꾸고 고르면 이 맥의 폴더가 다른 맥 예약에 들어간다(드묾, 칸에는 보임). 트리거: 예약이 옛 내용으로 돌아갔거나 쓰던 폼이 사라졌다는 제보, 또는 이 폼을 다시 만질 때. 방향: 이 맥 것도 연 때의 판과 견주고, 고친 폼은 다른 줄을 누를 때 남겨 둔다.
- **닫힌 세션의 메모에서 글을 잃을 수 있는 드문 길 둘** (2026-12-25 PR 리뷰에서 실제 화면 부품과 저장 모듈로 재현, 전부터) — ① Memos 카드를 고치는 채로 두고 세션이 50개 더 닫히면, 그 뒤 친 글이 말없이 저장되지 않는다: `src/main/ClosedMemos.ts` 는 최근에 닫힌 50개만 기억하고, `MemoCard.tsx` 는 거절을 읽지 않는다 ② 다른 맥 세션의 카드에 치는 0.5초 사이에 그 맥의 새 글이 오고 세션이 닫혔다 돌아오면 그 맥의 글이 없어진다: `src/main/index.ts` 의 `update-session-memo` 가 `lateSave` 에 보고 있던 글(`seen`)을 넘기지 않는다. 트리거: 메모가 옛 글로 돌아갔다는 제보, 또는 `ClosedMemos` 를 다시 만질 때(「다른 맥이 안 닿을 때 지운 메모」 항목과 함께). 방향: 남아 있는 닫힌 메모에는 늦은 저장도 받되 지운 메모는 되살리지 않는다. `seen` 을 넘겨 다르면 둘 다 남긴다.
- **터미널 기록이 사라질 수 있는 좁은 길 둘** (2026-12-25 #579 리뷰에서 두 리뷰어가 유닛으로 재현, 전부터 — 실제로 겪은 사람은 없음) — `src/main/ScrollbackStore.ts` ① `load()` 가 읽기 오류도 「기록 없음」으로 돌려준다. 시작할 때 한 번 못 읽으면 다음 저장이 옛 기록을 덮는다 ② `run()` 의 `mirror.snapshot()` 이 `try` 밖이라 한 터미널의 읽기가 던지면(해석 안 된 출력이 50MB 넘게 밀릴 때) 같은 회차의 다른 세션 글도 저장되지 않는다. 트리거: 다시 켠 뒤 터미널 기록이 비었다는 제보, 또는 이 파일을 다시 만질 때. 방향: 못 읽은 것과 없는 것을 가르고, 못 읽었으면 그 세션은 덮어쓰지 않는다. 읽기는 세션마다 따로 잡는다.
- **설정을 못 읽은 채 바로 적용되는 스위치를 누르면 기본값이 저장된 값을 덮음** (2026-12-25 #572 리뷰에서 재현, 전부터) — `src/renderer/src/components/ControlApiSettings.tsx` `apply`(포트와 폴더 이름이 기본값으로 바뀜), `AgentIntegrationSettings.tsx` `apply` 도 같은 모양(코드로만). 화면은 「Save is off」라고 하는데 이 스위치들은 Save 를 거치지 않는다. 트리거: AI Control API 의 포트나 훅 설정이 처음 값으로 돌아갔다는 제보, 또는 이 두 화면을 다시 만질 때. 방향: 설정을 못 읽었으면 이 스위치들도 끈다.
- **Settings 의 Save 가 실패하면 아무 말이 없음** (2026-12-25 같은 리뷰, 전부터) — `src/renderer/src/components/Settings.tsx` 의 저장. 창과 편집은 남아 잃는 것은 없지만 저장됐는지 알 수 없다. 트리거: Settings 를 다시 만질 때. 방향: 실패를 받아 Save 옆에 한 줄로 말한다.
- **폰 Chat 에서 답을 잃으면 이미 간 말이 입력칸에 돌아오고 「Failed to fetch」만 보임** (2026-12-25 #578 리뷰에서 두 리뷰어가 확인, 전부터) — `src/renderer/src/phone/phoneChatTransport.ts` `send`·`sendQueuedNow`. 말이 이미 갔을 수 있는데 그렇게 말하지 않아 두 번 보내기 쉽다. 문서에서 보내는 코멘트는 #578 이 고쳤다(`docMessages.ts`). 봇 질문 답(`PhoneBotQuestionsSheet.tsx`)은 「Couldn't send it」이라고 단정한다. 트리거: 다음에 폰 Chat 을 만질 때 먼저 — 코멘트보다 훨씬 자주 쓰는 길이다. 방향: 답이 없거나 502·503·504 면 「갔을 수 있음, 대화를 보고 보내라」고 말한다.
- **폰의 문서 코멘트 시트 — 닫았다 열면 「갔을 수 있음」 경고가 사라지고, 답이 안 오면 「Sending…」에서 Cancel 도 못 누름** (2026-12-25 #578 리뷰, 전부터) — `src/renderer/src/phone/DocSendSheet.tsx`. 요청에 시간 제한이 없다. 트리거: 이 시트를 다시 만질 때.
- **Source Control 에서 Commit 을 누른 바로 그때 폴더가 바뀌면 이어 친 글이 새 폴더의 Chat 으로 감** (2026-12-25 #568 리뷰에서 부품으로 재현, 드묾, 전부터) — 단추가 꺼지며 키보드가 빠지고 폴더가 바뀌면 패널이 쥐고 있었는지 모른다. 새 폴더의 세션에 스레드 카드가 열려 있을 때(`ThreadPanel.tsx`)도 같다. 트리거: 커밋 패널의 키보드를 다시 만질 때. 방향: 「지금 패널에 있나」 대신 「방금까지 패널이었나」로 본다.
- **줄 선 말 둘을 Stop 으로 멈추면 답을 받은 말이 Chat 에서 숨는 순서가 남음** (2026-12-25 #573 리뷰에서 합성 기록으로 재현, 화면뿐) — `src/main/claudeTranscript.ts` 가 「꺼냄」을 세는데 중단 표지도 하나를 쓴다. 다른 세션이 보낸 말·작업 알림·줄 선 명령은 셈을 줄이지 않아 멈춘 말이 다시 보일 수도 있다. 그림이 든 줄 선 말은 아직 안 나온다. 실제 Claude Code 가 그 순서로 적는지는 확인하지 못했다. 트리거: Chat 에 말이 안 보인다는 제보, 또는 이 셈을 다시 만질 때. 방향: 중단 표지는 셈을 쓰지 않고, 위 기록들은 하나를 줄인다.
- **OpenCode 2.x 를 `-p` 로 연 세션은 다시 열 때 대화를 잇지 못할 수 있음** (2026-12-25 회사 맥의 2.5.1 도움말로 확인, 재현 안 함) — 2.x 에서 `-p` 는 `--prompt` 의 짧은 꼴인데 `src/main/OpencodeSessionSync.ts` 는 모른다. 되살리는 명령에 `-p` 가 남으면 뒤의 `--session` 을 제 값으로 먹는다. 1.x 의 `attach` 에서는 `-p` 가 비밀번호라 그냥 더하면 안 된다. 2.5.1 의 `opencode --help` 에는 `--agent`·`--model` 도 없다. 트리거: OpenCode 되살리기를 다시 만질 때, 또는 다시 켠 뒤 새 대화로 열렸다는 제보.
- **받아쓰는 중에 거절된 글이 입력칸으로 돌아오면 그 글이 사라짐** (2026-12-25 PR 리뷰에서 함수로 재현, 전부터) — `src/renderer/src/components/ChatView/useDictation.ts` 는 받아쓰기를 시작할 때의 칸을 기억해 두고, 조각이 올 때마다 칸을 통째로 다시 쓴다. 그 사이 돌아온 글(보내기 거절 · 대기 글 Edit)이 다음 조각에 덮인다. 트리거: 말하거나 쓴 글이 사라졌다는 제보, 또는 받아쓰기를 다시 만질 때. 방향: 쓰기 직전에 저장된 초안(`readDraft`)이 지난번에 쓴 글과 다르면 새로 들어온 글을 앞뒤에 남기고 자리를 다시 잡는다. 화면의 글로 견주면 안 된다 — 다시 그리기 전에 조각이 둘 오면 말이 두 번 적힌다.
- **다른 맥의 백그라운드 예약 세션에 Mac 앱에서 글을 써도 그 맥이 10분 뒤 닫을 수 있음** (2026-12-24 폰 쪽을 고치며 코드로 확인, 재현 안 함) — 사이드바 검색이나 인박스 요청으로 연 경우다. `src/main/index.ts` 의 `push-recent-session` 은 이 맥의 숨김만 풀고, `shared-inbox-open` 은 이미 목록에 있는 세션이면 그 맥에 부탁하지 않는다. Loop 탭의 「Open session」은 부탁한다. 트리거: 다른 맥 세션에서 이야기하던 중 세션이 사라졌다는 제보, 또는 그 두 IPC 를 다시 만질 때. 방향: 폰이 쓰는 `src/main/HostSessionKeeper.ts` `written()` 을 Mac Chat 보내기에서도 부른다.
- **폰에서 닫힌 예약 세션을 다시 열 수 없음** (2026-12-24) — Autocron 실행 줄에 「Closed」만 보인다. Mac 은 대화를 이어 새 세션으로 연다. 폰이 세션을 새로 여는 일이라 결정 0009 를 먼저 고쳐야 한다. 트리거: 밖에서 지난 실행의 대화를 잇고 싶다는 요청.
- **다른 맥이 안 닿을 때 지운 메모가 되살아날 수 있음** (2026-12-24 PR 리뷰에서 재현, 전부터) — 그 맥에 못 전한 지우기는 이 맥의 세션 기록(`hostMemo.unsent`)에만 있는데, `src/main/ClosedMemos.ts` `keep` 은 빈 메모를 보관하지 않는다. 그 세션이 목록에서 빠졌다가 다시 보이면 지웠다는 것을 잊고 그 맥의 옛 글을 받는다. Memos 카드에 휴지통이 생겨(ad465d91) 만나기 쉬워졌다. 트리거: 지운 메모가 돌아왔다는 제보, 또는 `ClosedMemos`·`HostMemos` 를 다시 만질 때. 방향: 못 전한 지우기면 빈 메모도 `base` 와 함께 남겼다가 다시 보일 때 먼저 보낸다.
- **낮은 창에서 위로 밀린 메뉴도 창 끌기 영역에 걸려 안 눌릴 수 있음** (2026-12-24 6e36cb4e 를 고치며 코드로 확인, 재현 안 함) — 세션 우클릭 메뉴와 봇 메뉴는 창 위쪽 y 8 까지 올라가고 헤더의 끌기 영역은 y 9~49 다: `Sidebar/ContextMenus.tsx`, `SidebarBotMenu.tsx`, `SidebarRemoteBotMenu.tsx`, `PageSessionMenu.tsx`. 트리거: 메뉴 위쪽 줄이 안 눌린다는 제보. 방향: 봇 일감 목록에 한 것처럼 그 메뉴들을 끌기 영역에서 뺀다.
- **영어 화면에 맥 언어를 따라간 날짜·시각이 섞임** (2026-12-24 42203123 을 고치며 셈, 고친 것은 daemon 날짜뿐) — 한국어 맥에서: Git 패널 커밋 시각(`GitPanel.tsx` 는 `ko-KR` 고정이라 영어 맥에서도 한국어) · Autocron 「Today 오후 03:04」(`AutocronPanel.tsx`) · 다른 맥 「as of 오후 9:04」(`shared/hostCatalog.ts`) · 대화 연결 창 · Settings › Phone 기기와 연결 · Settings 포트 기록 · 플러그인 찾기 · 툴팁(별표·스레드·옆 칸·인박스) · 맥 알림(사용량·놓친 Autocron·승인). Chat 답 아래 시각은 일부러 그렇다(T122). 트리거: 같은 제보가 한 번 더. 방향: 날짜 만드는 곳을 하나로 두고 영어로 — 여러 곳을 묶는 일이라 먼저 컨펌.
- **맥에서 `build:win`·`build:linux`·`publish:all` 을 돌리면 Windows·Linux 앱에 macOS 용 node-pty 가 실린다** (2026-12-24 Intel 앱 고침의 리뷰에서 코드로 확인, 전부터 — 묶어 보지는 않음) — `electron-builder.yml` 이 `npmRebuild: false` 라 `node_modules` 의 것을 그대로 담고, `scripts/after-pack.cjs` 는 macOS 앱만 본다. 트리거: Windows 나 Linux 판을 낼 때. 방향: 그 OS 에서 묶거나, 훅이 다른 OS 의 앱에 macOS 용이 들었으면 멈추게 한다.
- **늦게 뜬 봇이 말없이 안 보이거나, 그사이 고른 화면을 가져가는 남은 길** (2026-12-25 PR 리뷰) — ① 봇이 뜨기를 기다리는 사이 Control API 의 `focus` 가 다른 세션을 띄우면 봇이 안 보이고 아무 말도 없다(재현). 봇은 깨어 있고 다시 누르면 보인다. Settings 나 New session 창을 열었다 닫은 때(그대로 두기로 함)와 새 세션이 못 뜬 때도 같다. 인박스의 다른 맥 요청(재현)과 다른 맥 예약의 「Open session」(코드로 확인)도 새 세션이 못 뜬 때 말없이 안 열린다. ② 탭 메뉴의 Side by Side · Close Others / to the Right / All, 탭을 끌어 놓기, 세션을 끝내고 옆 세션으로 가기는 「사람이 고름」(`src/renderer/src/utils/screenChoice.ts`)으로 세지 않아, 늦게 뜬 봇이 화면을 가져간다(코드로 확인). ③ 분할 화면에서 시작한 새 세션은 칸에 안 나타난다(재현, 전부터). 봇을 누르고 이어서 새 세션을 시작했으면 둘 다 안 보이고 사이드바에만 있다. ④ 거꾸로, 느리게 뜬 새 세션은 나중에 눌러 이미 보이는 봇의 화면을 가져간다(재현, 전부터). 트리거: 봇을 눌렀는데 안 뜬다거나 화면을 뺏겼다는 제보, 또는 `screenChoice` 를 다시 만질 때. 방향: ①은 봇 줄과 봇 화면에 「떠 있음 — 누르면 보임」 한 줄, ②는 그 동작들에서도 세기, ③은 새 세션을 지금 칸에 띄우기, ④는 새 세션도 시작할 때의 수와 견주기(`App.tsx` `handleAddSession`).
- **새 세션을 연 뒤 봇이 거절되면 봇 줄 아래에 까닭이 안 뜸** (2026-12-25 PR 리뷰, 코드로 확인) — 사이드바에서 봇 줄을 누르고 새 세션을 열거나 New session 창을 연 뒤 그 봇이 못 떴다는 답이 오면, `src/renderer/src/components/Sidebar/SidebarBots.tsx` 는 사람이 다른 것을 골랐다고 보고 까닭까지 버린다. 봇 화면의 Talk 는 그때도 까닭을 보인다. 트리거: 봇을 눌렀는데 아무 일도 없다는 제보, 또는 봇 줄의 열기를 다시 만질 때. 방향: 화면은 그대로 두고 거절은 줄 아래에 늘 보이기.
- **자원 기록 — 헬퍼가 멈추거나 파일 가운데가 깨진 때** (2026-12-24 #543 리뷰, 코드와 유닛으로 확인 — 실제로 겪은 사람은 없음) — ① 헬퍼가 죽지 않고 멈추면 `ResourceHistory` 가 모르고 마지막 숫자를 「지금」으로 준다 ② `history.sqlite` 의 가운데가 깨지면 `open()` 은 성공하고 `tidy()` 가 계속 던져 60MB 상한과 7일 삭제가 안 돈다(`ResourceLog.open` 은 여는 순간의 손상만 치운다) ③ 시계가 7일 넘게 앞으로 튀었다 돌아오면 기록이 다 지워진다 ④ 창을 최소화해도 모니터 탭이 앞이면 다른 맥을 1분마다 묻는다. 트리거: 자원 기록이 멈춰 있거나 60MB 를 넘었다는 제보, 또는 이 파일을 다시 고칠 때. 방향: ①은 마지막 읽기가 세 번 넘게 늦으면 `now` 를 비우고 헬퍼를 다시 띄움, ②는 `tidy` 의 손상 오류도 파일을 옆으로 치움, ④는 창이 보일 때만. 함께 볼 것(2026-12-25 코드 확인): 다른 맥을 거쳐서만 아는 맥은 묻지 않고 「no answer」로 보인다 — `resources-macs` 가 `hostCatalog.otherMacs()` 를 그대로 준다.
- **잠깐 못 뜬 플러그인 서버가 다음 실행에도 꺼져 있고 까닭이 안 보임** (2026-12-25 PR 리뷰에서 코드로 확인, 드묾) — 서버가 1.5초쯤 네 번 이어 못 뜨면 `src/main/plugins/PluginManager.ts` `onServerExit` 가 플러그인을 끄고 그것을 저장한다(`docs/architecture/plugins.md` 가 정한 대로). 까닭(`live.problem`)은 메모리에만 있어 앱을 다시 켜면 그냥 Off 다. 트리거: 끄지 않은 플러그인이 꺼져 있다는 제보, 또는 `onServerExit` 를 다시 만질 때. 방향: 앱이 끈 까닭도 함께 저장해 Settings 에 보인다.
- **디스크가 찬 채 켜면 창이 안 뜨는 드문 길 넷** (2026-12-25 창 앞의 저장을 코드로 훑음, 재현 안 함) — 창 앞의 정리는 하나씩 따로 실패한다(`src/main/tidyAtStart.ts`). 남은 것은 그 밖의 저장이다: ① 저장된 대화 파일이 사라진 세션이 있을 때 그 연결을 지우는 `validateCliSessionIds`(`src/main/index.ts`) — 넷 가운데 가장 흔하다 ② 앱이 꺼진 사이 온 맥 그룹 소식(`group/toldFolder.ts` → `MacGroup.take`) — 파일을 먼저 지우고 저장하므로 그 소식도 잃는다 ③ 마법사 전부터 쓰던 사람의 표시(`Onboarding.ts` `noteExistingUser`, 한 번만) ④ 설정 파일이 없거나 기본 항목이 빠진 첫 시작(electron-store). ③④는 앱이 준비되기 전이라 macOS 오류 창만 뜬다. 트리거: 앱이 안 켜진다는 제보, 또는 시작 순서를 다시 만질 때. 방향: ①②는 `tidyAtStart` 로 감싸고 ②는 저장한 뒤에 파일을 지운다. ②는 감싸기만 하면 모자라다: `ToldFolder.start` 는 먼저 읽고 나서 2초 타이머를 걸어, 그 첫 읽기가 던지면 앱이 도는 내내 그룹 소식을 안 읽는다. 타이머를 먼저 건다.
- **디스크가 찬 동안 전한 공지와 「끝난 세션」 알림이 다시 켠 뒤 한 번 더 감** (2026-12-25 PR 리뷰에서 재현, 전부터) — 보냈다는 표시가 메모리에만 있고 저장되지 않는다(`src/main/NoticeStore.ts` 의 `sentAt` · `src/main/FinishedSessions.ts` 의 `save`). 그 뒤 다른 저장이 되기 전에 앱을 다시 켜면 같은 줄을 또 친다. 자리가 먼저 나면 한 번만 간다. 트리거: 같은 공지나 알림이 두 번 왔다는 제보, 또는 두 저장을 다시 만질 때.
- **한 번도 안 뜬 플러그인 서버에도 「its server stopped 4 times」라고 말함** (2026-12-25 같은 리뷰, 문구만) — `src/main/plugins/PluginManager.ts` `onServerExit` 의 문장이 떴다가 끝난 것과 아예 못 뜬 것을 가르지 않는다. 뒤의 `last:` 까닭은 맞다. 트리거: 위 항목을 고칠 때 함께.
- **다른 맥 봇에게 보낸 답이 갔는지 모를 때, 이어 누른 빠른 답이 새 질문에 갈 수 있음** (2026-12-25 PR 리뷰, 코드로 확인, 전부터) — 답을 잃으면 `src/renderer/src/components/Sidebar/SidebarBots.tsx` `answerItem` 이 목록을 바로 다시 읽는다. 그사이 그 맥에서 질문이 바뀌었으면 새 질문이 뜨는데, 칸에는 「Check whether this answer went」 만 있고 질문이 바뀌었다는 말은 없다. 그 맥이 답을 거절한 뒤와 그 맥에 닿지 못한 뒤 20초마다의 읽기가 새 질문을 가져온 때도 같다: 같은 이름의 빠른 답이 같은 자리에 있어, 잠깐 뒤 다시 누르면 새 질문에 간다(거절된 때는 0.7초쯤 뒤로 재현, 닿지 못한 때는 코드로만). 거절된 때는 까닭과 새 질문이 이미 보인다. 더블클릭과 누르고 있기는 막혀 있다. 트리거: 읽지 않은 질문에 답이 갔다는 제보, 또는 `answerItem` 을 다시 만질 때. 방향: 새 질문이 떴으면 그 까닭을 칸에 말하거나, 쓴 답처럼 한 번 더 누르게 한다.
- **마감의 한 부분만 지운 뒤 고르개의 Clear 를 누르고 패널 밖을 눌러 닫으면 마감이 안 지워짐** (2026-12-25 PR 리뷰에서 실제 고르개로 확인, 드묾) — `src/renderer/src/components/Checklists/DueEditor.tsx`. 날짜의 한 부분이 빈 채 Clear 를 누르면 Chromium 이 변경 신호를 안 주고, 패널이 사라질 때는 기다리던 저장만 한다. Enter 나 패널 안을 누르면 지워진다. 마감이 남는 쪽이고 다시 열면 그대로 보인다. 트리거: 지운 마감이 돌아왔다는 제보, 또는 이 칸을 다시 만질 때.
- **훅 연동 — 기억 파일이 없거나 깨졌으면 끌 때 사람의 상태 줄과 Codex 알림이 안 돌아오는데, 됐다고 말함** (2026-12-25 PR 리뷰, 임시 HOME 에서 재현, 전부터) — `src/main/HookInstaller.ts` `readState` 는 못 읽은 것도 「기억 없음」으로 돌려준다. 그 파일과 두 설정 파일(`~/.claude/settings.json` · `~/.codex/config.toml`)은 임시 파일 없이 바로 덮어써서, 쓰는 도중 앱이 죽으면 깨질 수 있다(코드로만). 켜기 전의 파일은 `~/.climanager/backups` 에 있다. 트리거: 끈 뒤 상태 줄이나 알림이 없어졌다는 제보, 또는 이 파일을 다시 만질 때. 방향: 옆에 쓴 뒤 이름을 바꾸고(심링크와 권한은 지킴), 앱의 줄이 있는데 기억이 없으면 그렇게 말한다.
- **훅 연동 — 드문 꼴의 설정 파일에서 남는 것 셋** (2026-12-25 같은 리뷰, 임시 HOME 에서 재현, 전부터) — `src/main/HookInstaller.ts` ① 앱의 상태 줄 스크립트를 이어 부르는 사람의 명령은 앱의 줄로 여겨 덮이고, 꺼도 안 돌아온다(`isOurScriptPath`) ② 맨 앞에 BOM 이 있고 `notify` 가 없는 `config.toml` 은 켜면 그 앞에 줄이 들어가 틀린 파일이 된다. 끄면 원래대로다 ③ 한 줄에 여닫는 여러 줄 글이 따옴표 넷으로 끝나면 대괄호를 잘못 세어, 그 아래의 `notify` 를 못 찾고 하나 더 쓸 수 있다. 트리거: 이 셋 가운데 하나의 제보, 또는 `config.toml` 을 읽는 법을 다시 만질 때.
- **훅 연동 — 1.62.0 이 이미 잃은 것과 켜기 전 사본의 한계** (2026-12-25 같은 리뷰) — 1.62.0 이 여러 줄 글 속의 `notify = …` 를 바꾸면서 못 읽은 것(홑따옴표 등)은 기억에 없어, 꺼도 그 글이 원래대로 안 된다. 원래 글은 `~/.climanager/backups` 의 사본에만 있다. 그 사본은 처음 켤 때 한 번만 남아(`backupOnce`) 그 뒤에 사람이 바꾼 것은 담지 않는다. 트리거: 켜기 전으로 되돌려 달라는 제보. 방향: 끌 때 못 돌려놓은 것이 있으면 사본의 자리를 알려 준다.
- **훅 연동 — 끄기의 작은 것 둘** (2026-12-25 같은 리뷰, 코드로 확인) — ① 켜 둔 동안 앱의 상태 줄에서 `padding` 을 지우면 끈 뒤 예전 값이 돌아온다. 바꾼 값은 지킨다(`src/main/HookInstaller.ts` `theirStatusLine`) ② 한 연결을 끄다 실패한 까닭이 Settings › Agents 에 떠 있을 때 다른 연결을 켜면 그 말이 사라진다. 앱의 줄은 파일에 남아 있다(`src/renderer/src/components/AgentIntegrationSettings.tsx` `apply`). 트리거: 그 화면이나 상태 줄 되돌리기를 다시 만질 때.
- **시험들이 이 맥의 시스템 클립보드를 같이 써서 서로의 글을 읽음** (2026-12-24 resource-history-1224 작업 중 재현) — T1101 이 Copy 뒤 `clipboard.readText()` 로 다른 세션 시험의 글(「It is a single pixel…」)을 받았다. `heavy-run` 이 둘을 동시에 돌리면 T28·T72·T292·T349·T352 처럼 클립보드를 읽는 시험이 가끔 실패할 수 있다. T1101 은 페이지 안에서 `navigator.clipboard.writeText` 를 받아 피했다. 트리거: 클립보드를 읽는 시험이 단독으로는 통과하는데 가끔 실패할 때. 방향: 같은 방법을 `helpers.ts` 에 두고 옮긴다.
- **맥 그룹 — 계정 이름에 `+`·공백·한글이 있는 맥은 앱이 로그인을 만들지 못함** (2026-12-24 beastbane 제보, 코드로 확인 — 실제로 겪은 사람은 없음) — `src/shared/macGroup.ts` `isGroupUser` 가 영문자·숫자·`._-` 만 받는다. 지금은 아무것도 안 바꾸고 까닭을 말하며 멈춘다(T1003·T1004). 트리거: 그런 계정(회사 계정 `corp+kim` 등)으로 맥을 넣으려는 사람이 있을 때. 방향: 그 이름이 `~/.climanager/group/config` 의 `User` 줄로 들어가므로 따옴표와 `%` 확장을 실제 ssh 로 먼저 확인하고 넓힌다.
- **T409 「a shell in the daemon outlives a killed app」 은 임시 폴더 이름이 길면 실패** (2026-12-24 restore-input-1224 회귀 실행에서 확인, 옛 앱도 같음) — `tests/terminal/t409-pty-daemon.spec.ts:133` 은 `T409-WHILE-AWAY-5` 가 한 줄에 있기를 기다리는데, macOS 기본 `$TMPDIR` 과 긴 호스트 이름이 프롬프트에 붙으면 화면 폭에서 접힌다. `TMPDIR=/tmp` 로는 통과. 트리거: T409 를 고치거나 새 기계에서 전체 시험을 돌릴 때. 방향: 접힌 줄을 이어 읽는다.
- **T838 이 확인을 다 통과하고도 뒷정리에서 가끔 떨어짐** (2026-12-24 맥 그룹 머지 전 검사, june) — `tests/terminal/t838-host-restart.spec.ts` 의 `finally` 가 터미널 데몬을 SIGKILL 한 바로 뒤 임시 폴더를 `rmSync` 로 지운다. 그때 끝나던 zsh 가 `home/.zsh_history` 를 쓰면 `ENOTEMPTY … rmdir …/home` 이 난다(남은 폴더 넷에 모두 그 파일이 있었다). v1.61.1(39bc1dad)에서 20번 중 2번, 맥 그룹 e20eee03 에서 7번 중 2번. 제품 문제는 아니다. 트리거: 전체 시험이나 새벽 릴리즈가 이 줄로 또 멈추거나 T838 을 다시 만질 때. 방향: 셸이 끝난 것을 보고 지우거나, 시험용 HOME 에서 zsh 기록을 끈다.
- **화면보다 긴 보통 승인은 잘려 안 보이는 윗부분만 다르면 Chat 카드가 구별하지 못함** (2026-12-23 approval-alert-1223 작업 중 확인, 고치지 않음) — `src/main/promptScreen.ts` `readApproval` 은 화면에 남은 글로 서명을 만들고, 삭제 명령일 때만 `whole` 이 아니면 `answerable: false` 로 막는다. 트리거: 긴 명령·편집 승인에 다른 창의 답이 들어갔다는 제보가 있거나 승인 카드를 다시 만질 때. 방향: 윗부분이 화면 밖이면 보통 승인도 터미널에서만 답하게 한다.
- **Loop 화면이 막 띄우는 셸에 시작을 부르면 셸 설정이 다 안 읽힐 수 있음** (2026-12-25 PR 리뷰에서 함수와 zsh 로 확인, 전부터 — 앱으로는 안 봄) — 화면이 셸을 띄우는 중이면 `src/main/LoopLauncher.ts` `freeShell` 은 있던 셸로 보고 Ctrl-C 를 먼저 친다. zsh 는 `.zshrc` 를 읽던 자리에서 멈춘다. 트리거: Loop 를 막 연 뒤 다른 맥이나 API 로 시작했을 때 `claude` 를 못 찾는다는 제보, 또는 `LoopLauncher` 를 다시 만질 때. 방향: 부른 때 셸이 없었으면 첫 프롬프트를 본 뒤에 Ctrl-C 를 친다. 데몬이 살려 둔 셸은 프롬프트를 새로 안 찍으니 따로 갈라야 한다.
- **눈(`/snow`)이 오면 Loop 의 Claude 가 「ready」가 안 됨** (2026-12-23 시작 판정 고침에서 코드로 확인, 실제로 본 적 없음) — `src/main/LoopManager.ts` `handleOutput` 은 화면이 아니라 출력만 보고 1.5초(`QUIET_READY_MS`) 조용해야 ready 로 바꾼다. 160ms 마다 눈을 그리면 계속 running 이고 `LoopCounter` 도 회차를 못 센다. 미러를 모르는 모듈이라 이번엔 안 고쳤다. 트리거: Loop 의 활동 판정을 다시 만질 때 — `TerminalMirror.lastScreenChangeAt` 으로 잰다.
- **눈이 오는 화면의 「마지막 줄」·재시도 이유가 눈송이로 읽힐 수 있음** (2026-12-23 같은 고침, 코드로만 확인) — `src/main/screenLines.ts` `lastMeaningfulLine`(`NOTHING_TO_READ` 에 점자·`*`·`✻` 없음)·`screenRetry`(상자 바로 위 줄만 봄). 표시만 틀리고 입력·닫기 판정에는 안 쓴다. 트리거: 목록에 점자 한 줄이 보인다는 제보.
- **맥북의 세션이 june 세션에 보낸 말은 june 쪽 Chat 에서 사람 말로 보인다** (2026-12-23 chat-senders-1223 작업 중 확인, 코드로만) — 보낸 쪽 맥의 `ApiInputLog` 에만 남고 `src/main/HostApiInputs.ts` 는 보는 맥이 세션이 도는 맥에게 묻는 한 방향이다. 트리거: june 화면이나 june 에 붙은 폰에서 맥북 세션이 보낸 말이 「Mine」에 섞인다는 제보. 방향: 다른 맥 세션에 칠 때 해시·시각·보낸 이를 그 맥 API 로 함께 넘긴다.
- **앱이 넣은 재개 명령도 `personTypedSince` 의 시각을 바꾼다** (2026-12-22 #462 병합 검수, 6db7221b) — `src/main/TerminalManager.ts` `writeInput` 은 출처가 `control` 일 때만 `personTypedAt` 을 그대로 둬서, `startup`(앱이 스스로 친 시작·재개 명령)도 사람이 친 것으로 남는다. 지금은 영향이 없다 — 이 시각을 읽는 조건부 Autocron 은 원격 터미널이면 앞 프로그램 확인(`foregroundBotProcess` 가 null)에서 먼저 거절한다. 트리거: 이 시각을 읽는 곳이 늘거나 조건부 Autocron 이 원격 세션을 받을 때. 방향: `startup` 도 뺀다.
- **앱을 켠 뒤 처음 붙기 전에 남이 셸을 바꾸면 구별하지 못함** (2026-12-22 입력을 붙은 터미널에 묶는 고침에서 재현, 고치지 않기로 함) — `src/main/TerminalManager.ts` `attachedPtys` 는 이번 실행에서 붙은 PTY 만 안다. 앱을 켠 뒤 첫 부착 전에 다른 클라이언트가 같은 ID 의 셸 A 를 B 로 바꾸면 A 앞으로 받은 글이나 일반 닫기가 B 에 닿는다. 순서를 끼워 넣은 시험이고 실제로 본 적은 없다. 마지막 gen 을 저장해 비교하면 이 맥·상대 맥의 재시작, 끝난 셸 재개, 봇 깨우기처럼 이 앱이 새 셸을 띄우는 정상 경우까지 거절된다(경우 18가지를 나눠 확인). 트리거: 실제 사례가 나오거나 세션 기록에 셸 식별값을 둘 다른 이유가 생길 때.
- **다른 맥의 앱만 꺼지고 터미널 데몬은 도는 동안, 그 맥의 목록 줄에 언제 것인지가 안 보임** (2026-12-25 리뷰 뒤 확인, 결정 0030 이 정한 동작이라 바꾸지 않음) — `src/shared/hostCatalog.ts` `hostUnreachable` 은 데몬이 답하면 닿는 맥으로 봐서, 앱이 주던 목록 사본을 흐림·「as of」 없이 그린다(T803). 트리거: 다른 맥 목록이 낡아 보인다는 제보.
- **같은 맥이 Remote hosts 에 두 이름으로 있으면, 여기서 한 번 닫은 그 맥의 세션이 다른 이름 아래 다시 뜸** (2026-12-25 리뷰어가 재현, 전부터) — `src/main/HostSessions.ts` 의 닫은 기억(`dismissed`·`ended`)이 ssh 목적지별이다. 트리거: 닫은 세션이 다시 보인다는 제보, 또는 두 이름의 맥을 하나로 묶는 일을 할 때. 방향: 목적지가 아니라 맥 번호로 기억한다.
- **화면에서 세션을 닫는 두 요청 사이에 새 셸이 붙으면 그 셸도 끝남** (2026-12-22 같은 고침의 검수에서 재현, 전부터) — `src/renderer/src/App.tsx` 가 `terminal-kill` 뒤에 `remove-session` 을 따로 보내고, 뒤 요청은 지금 붙은 PTY 를 끝낸다. 트리거: 화면의 닫기를 다시 만질 때 — 두 요청을 하나로 합치거나 첫 요청의 gen 을 끝까지 넘긴다.
- **다른 맥 세션을 처음 넘겨받는 중에 끊기면 그동안의 출력이 미러에서 빠짐** (2026-12-22 #461 작업 중 재현) — `src/main/TerminalManager.ts` `openRemotePty` 가 첫 `attach` 의 화면을 까는(`history.adopt`) 동안은 아직 `registerPty` 전이라 `onReattached` 가 없다. 그 사이 다시 붙으면 새 화면을 버리고 `attached` 만 보낸다. 뒤 출력은 정상이다. 트리거: 처음 넘겨받기·재연결을 다시 만질 때 — 화면을 깐 뒤 연결이 바뀌었으면 최신 연결로 한 번 더 붙는다.
- **새 셸을 띄우는 도중 닫은 ID 의 취소 표시가 남을 수 있음** (2026-12-22, 코드로만 확인) — `src/main/TerminalManager.ts` `restartAfterHostLoss` 는 `cancelledStarts` 를 지우지 않는다. 같은 ID 를 다시 열면 첫 부착이 취소될 수 있다. 트리거: 같은 ID 로 세션을 되살리는 길을 만질 때 — 먼저 재현한다.
- **다시 연결된 뒤 화면이 오기 전의 첫 입력은 옛 화면을 보고 들어감** (2026-12-22 입력을 붙은 터미널에 묶는 고침의 합격 시험에서 재현, 전부터) — `src/main/ptyDaemon/PtyDaemonClient.ts` 의 `writable` 은 연결만 보고, 재부착과 이력 복원은 그 뒤에 끝난다. 그 사이 API·봇·Loop 의 첫 쓰기는 새로 뜬 질문을 모르고 Enter 를 보낸다. 모의 호스트에서 화면을 460ms 늦춰 재현했고 실제 빈도는 재지 않았다. 트리거: 재연결을 다시 만질 때 — 화면을 받은 뒤에만 제어 입력을 받을지 정한다.
- **새 셸의 에이전트가 다른 대화인데 저장된 대화 id 가 아직 옛것이면 Chat 대기 글이 그리로 감** (2026-12-22 Chat 입력을 터미널에 묶는 고침의 검수에서 재현, 전부터) — `src/main/ConversationService.ts` `sameConversation` 은 저장된 `cliSessionId` 만 비교한다. 재현: 다른 맥의 세션에서 글을 보내고 셸을 바꾼 뒤, 새 셸에 입력칸을 보이되 저장된 id 를 그대로 두면 새 셸이 그 글과 Enter 를 받는다. id 가 바뀐 뒤에는 `conversation_changed` 로 막힌다. 모의 화면이고 실제로 본 적은 없다. 트리거: 새 셸에서 에이전트를 알아보는 길(원격 대화 조회)을 다시 만지거나, 글이 다른 대화로 갔다는 제보가 올 때.
- **다른 맥 세션의 셸 프롬프트가 에이전트 입력칸으로 읽힐 수 있음** (2026-12-22 같은 검수에서 재현, 전부터) — 가로줄 두 개와 그 사이 빈 `❯` 를 그리는 프롬프트, Codex 세션에서 `›` 로 시작하는 프롬프트, 멈춘 agy 의 입력칸이 위에 온전히 남은 보통 프롬프트는 `TerminalMirror` 의 `inputBox`·`codexInput` 이 입력칸으로 읽어 Chat 글과 Enter 가 셸에 들어간다. 이 맥의 세션은 앞 프로그램이 셸인지 보아 막는다. 멈춘 Claude 화면 아래에 보통 프롬프트가 뜬 모양은 80·120·200칸에서 모두 막혔다. 모의 화면으로 재현했다. 트리거: 입력칸 읽기를 다시 만지거나, 상대 맥의 앞 프로그램을 보내기 직전에 물을 수 있게 될 때.
- **앞 글이 앞 프로그램 확인에서 늦으면 뒤에 보낸 Chat 글이 먼저 나감** (2026-12-22 같은 검수에서 재현, 전부터) — `src/main/ConversationService.ts` `send` 는 `agentInFront` 를 기다린 뒤에야 줄에 선다. 재현: 앞 글의 그 확인만 늦추고 뒤 글을 보내면 셸이 그대로여도 뒤 글 → 앞 글 순서로 들어간다. 그 사이 셸까지 바뀌면 먼저 줄에 섰던 뒤 글을 `waitForNewTerminal` 이 대기열 맨 앞에 되돌려, 이미 대기열에 든 앞 글보다 먼저 나간다(이 경우는 그 고침 전에는 우연히 순서가 맞았다). 앞 글의 확인이 더 늦어야 해서 드물다고 보고, 실제 빈도는 재지 않았다. 트리거: Chat 대기열을 다시 만지거나 글 순서가 바뀌었다는 제보가 올 때 — 번호 `q<n>` 은 이미 보낼 때 매기므로 맨 앞이나 끝이 아니라 번호 순서로 끼워 넣는다.
- **셸이 바뀌어 기다린다는 문구가 Chat 입력칸에서 바로 지워짐** (2026-12-22 같은 검수에서 재현) — `src/renderer/src/components/ChatView/Composer.tsx` 는 `queued` 알림을 에이전트가 일하는 중이 아니면 지우는데, 셸이 바뀐 때는 일하는 중이 아니다. 재현: Composer 만 브라우저에 올려 `working: false` 로 `{ status: 'queued', notice }` 를 돌려주면 문구가 뜨자마자 사라진다(일하는 중 문구는 0.6초 뒤에도 남음). 글은 대기열에 남고 그 아래 「Waiting — the agent's input line is not on screen.」이 이유를 말한다. 트리거: 입력칸 알림을 다시 만질 때 — `notice` 가 있는 알림은 일하는 중인지로 지우지 않고 대기열이 비면 지운다.
- **공지의 「Left in its input box」가 셸이 바뀐 뒤에는 사실이 아님** (2026-12-22 같은 고침, 코드로만 확인) — 본문이 앞 셸에 들어가고 Enter 전에 다른 셸이 붙으면 공지는 `left` 로 남는데, 글은 새 셸의 입력창에 없다. 맞는 문구가 아직 없다. 다시 자동으로 쓰지는 않는다. 트리거: 공지 결과 문구를 만질 때.
- **고치던 공지가 그사이 끝나면 쓰던 글이 말없이 사라짐** (2026-12-25 PR 리뷰에서 재현, 전부터) — 기간이 지나거나 다른 데서 해제되면 `src/renderer/src/components/Notices/NoticesPage.tsx` 가 그 카드를 Ended 칸에 새로 그려, 열려 있던 고치기 폼이 없어진다. 트리거: 공지 폼을 다시 만지거나 쓰던 글이 없어졌다는 제보. 방향: 폼이 열린 카드는 닫을 때까지 자리에 두고, 끝났다고 알린다.
- **공지 둘을 거의 함께 좁히면 뒤의 것이 다른 맥의 세션을 잊을 수 있음** (2026-12-25 PR 리뷰, 드묾) — `src/main/NoticeShare.ts` `bring` 은 그 맥에서 뺄 공지의 세션을 `readLeaving` 으로 한 번 더 묻고, 답을 기다린 뒤에 남길 목록을 다시 센다. 그 사이에 좁혀진 공지는 묻지 않은 채 빠져서, 막 받은 세션이 목록에 없고 공지가 끝난 것도 못 듣는다. 전에는 하나만 좁혀도 그랬다. 트리거: 공지 나르기를 다시 만질 때. 방향: 이번에 물은 뒤 새로 빠지는 것이 있으면 `keep` 을 보내기 전에 그것도 묻는다.
- **답을 잃은 메모 저장 뒤 못 닿은 저장이 열 번 이어지면 가장 오래된 것을 잊음** (2026-12-25 PR 리뷰에서 재현, 전부터) — `src/main/HostMemos.ts` `UNANSWERED_MAX`. 그 맥에 실제로 닿았던 저장을 제 글로 못 알아본다. 보통은 옛 글이 한 쪽 더 붙는 데 그치지만, 메모를 비웠다가 원래 글로 되돌리는 순서에서는 빈 메모가 이긴다. 트리거: 다른 맥의 메모가 비거나 두 벌이 됐다는 제보. 방향: 답을 못 들은 것이 확실한 첫 저장은 수에 상관없이 남긴다.
- **봇 웹훅은 본문이 들어간 뒤의 거절도 409 로 답함** (2026-12-22 같은 고침, 코드로만 확인) — `src/main/BotWebhooks.ts` 는 거절을 숫자로만 답해, 409 를 다시 보내는 발신자라면 같은 일이 두 번 들어갈 수 있다. 이제 거절된 Enter 도 409 라 이 경우가 늘었다. 트리거: 웹훅 응답을 다시 만지거나 재시도하는 발신자를 붙일 때 — 본문이 들어간 거절을 다른 코드로 답할지 정한다.
- **셸 내장 명령으로 조용히 오래 걸리는 시작 파일이면 다른 맥의 「AI 시작 중」 거절이 일찍 풀림** (2026-12-22 다른 맥의 새 셸 입력 고침에서 재현, 고치지 않기로 함) — `src/main/remoteResume.ts` `typeRemoteStart` 는 명령을 친 뒤 셸만 앞에 두 번 보이면 명령이 끝난 것으로 읽는다. 시작 파일이 외부 프로그램 없이 2초 도는 셸(`zselect -t 200`)에서 2.08초에 풀려, 연 직후 보낸 글이 AI 입력칸에 제출되지 않은 채 남았다(격리 앱 1회). 고치기 전에는 같은 글이 200 을 받고 사라졌다. `sleep 2` 는 정상이다. 트리거: 실제 사례가 나오거나 명령이 끝난 것을 아는 방법을 바꿀 때.
- **이 맥이 모르는 별칭으로 연 다른 맥의 새 세션은 AI 가 뜨기 전 입력을 거절하지 않음** (2026-12-22 같은 고침, 코드로 확인, 전부터) — `src/main/remoteResume.ts` `startsAgent` 는 이 맥의 별칭만 풀어, 상대 맥에만 있는 별칭을 AI 명령으로 못 알아본다. 그 세션에 AI 가 뜨기 전 보낸 글은 전처럼 셸에 닿을 수 있다(알려진 `opencode` 명령으로 연 직후 0.45초에 보낸 글이 고치기 전 셸에서 실행됐다). 대화가 한 번 저장되면 별칭이어도 거절한다. 트리거: 상대 맥의 별칭을 읽어 오게 되거나 실제 사례가 나올 때.
- **셸이 인수를 바꾸는 Codex·OpenCode 시작 명령이면 다른 맥의 「AI 시작 중」 거절이 늦게 풀림** (2026-12-22 같은 고침, 코드로만 확인) — `src/main/remoteResume.ts` `showsTyped` 는 앞에 뜬 명령줄이 친 명령과 같을 때만 AI 로 본다. 상대 맥에만 있는 별칭·셸 함수, `~`·`$변수`·`$(…)` 가 든 인수, 1,024자를 넘는 명령은 `ps` 에 다르게 보이거나 안 실려, 대화 ID 가 생기거나 20초가 지나야 풀린다. Claude 는 뜨자마자 대화 ID 가 있어 해당 없다. 못 알아보는 쪽이 안전해서 이렇게 두었다. 트리거: 새 Codex·OpenCode 세션이 뜬 뒤에도 409 `agent_starting` 이 이어진다는 제보.
- **시작 명령에 리다이렉션이나 닫히지 않은 따옴표가 있으면 다른 맥의 「AI 시작 중」 거절이 일찍 풀릴 수 있음** (2026-12-23 같은 고침의 재검수에서 모의 셸로 재현) — `src/shared/agentCommand.ts` `commandWords` 가 리다이렉션(`2>/tmp/log`) 뒤의 인수와 닫히지 않은 따옴표를 비교에 넣지 않는다. 그래서 시작 파일이 돌린 같은 AI 가 다른 인수로 앞에 있어도 우리가 친 명령으로 볼 수 있고, 그때 보낸 글은 셸에 닿을 수 있다. 이 고침 전의 main 에는 AI 가 뜨기 전 거절이 아예 없었다. 트리거: 그런 시작 명령을 쓰는 실제 사례가 나오거나 명령을 나누는 함수를 다시 만질 때.
- **시작 파일이 우리가 칠 것과 똑같은 명령을 돌리면 다른 맥의 「AI 시작 중」 거절이 일찍 풀릴 수 있음** (2026-12-23 같은 고침의 재검수에서 모의 셸로 재현) — `src/main/index.ts` `onAgent` 는 조회의 답이 온 때에 친 명령과 견준다. 시작 파일의 그 프로그램을 본 답이 우리가 명령을 친 뒤에 늦게 오면 우리 AI 로 읽는다. 이 고침 전의 main 에는 AI 가 뜨기 전 거절이 아예 없었다. 트리거: 시작 파일에서 AI 를 돌리는 실제 사례가 나오거나 조회에 물은 때를 실을 때.
- **다른 맥의 봇에게 보낸 폰 글이 거절되는 사이 폰을 끄면, 다시 켤 때 저절로 나갈 수 있음** (2026-12-23 폰 글 취소 고침 중 모의 시험으로 재현, 전부터) — `src/main/index.ts` 의 Chat `type` 은 첫 글을 `remoteBots.sendOwed` 로 넘기기 전에만 폰 권한을 본다. 답을 기다리는 동안 폰이 꺼지고 그 맥이 `awaiting_input` 으로 거절하면 `src/main/ConversationService.ts` `drainQueue` 가 취소된 글을 대기열에 되돌린다. 이 맥에서 바로 치는 길은 고쳤다(T805). 트리거: `sendOwed` 나 대기 글 되돌리기를 다시 만질 때 — 거절을 받은 뒤 권한을 한 번 더 보되, 들어갔는지 모르는 답(`outcome_unknown`)은 다시 치지 않게 둔다.
- **폰의 봇 질문 시트에서 답을 쓰는 동안 질문이 바뀌면 쓴 글이 안 보임** (2026-12-25 체크리스트 PR 리뷰, 코드로 확인, 전부터) — `src/renderer/src/phone/PhoneBotQuestionsSheet.tsx` 는 쓰던 글을 질문마다(`questionKey` 에 `askId`) 따로 둔다. 목록을 다시 읽어 새 질문이 오면 그 질문의 빈 칸이 뜨고, 앞 글은 보여 줄 곳이 없다. 엉뚱한 질문의 답으로 가지는 않는다. 트리거: 폰에서 쓰던 답이 사라졌다는 제보, 또는 그 시트를 다시 만질 때. 방향: Mac 의 `ItemAskBox` 처럼 글을 새 질문의 칸에 옮기고, 질문이 바뀌었다고 말한 뒤 한 번 더 눌러야 보낸다.
- **글이 가는 사이 폰 연결을 껐다가 바로 다시 켜면 그 글이 취소되지 않고 들어감** (2026-12-23 폰 글 취소 고침의 재검수에서 모의 데몬으로 재현, 전부터) — 폰을 끌 때 `src/main/phone/phoneQueue.ts` 는 대기열에 있는 글만 지운다. 가는 중인 글은 터미널을 기다린 뒤 `src/main/phone/PhoneServer.ts` `stillAllowed` 로 권한을 다시 보는데, 이 함수는 그때의 상태만 봐서 껐던 것을 모른다. 재현에서 대기 중이던 글은 지워지고 가는 중이던 글은 새 셸에 한 번 들어갔다. 끈 채로 두거나, 거절된 뒤에 켜면 들어가지 않는다(T805). 트리거: 껐다 켠 뒤 글이 나갔다는 제보가 있거나 폰 권한 확인을 다시 만질 때 — 끌 때마다 올라가는 번호를 글에 실어 비교한다.
- `src/main/TerminalManager.ts`의 `foregroundBotProcess`는 웹훅에서 `other-bot` 앞에 뜬 Claude·Codex도 허용한다. npx·셸 함수·실행 스크립트로 시작한 정상 봇을 구별할 수 있을 때 웹훅의 명령 일치 검사를 강화한다.
- **시작 실패 정리·「Open session」이 같은 ID 의 다른 등록을 고를 수 있음** (2026-12-22 스택 재검수, #449) — 세션 ID 만 넘기고 어느 등록인지는 안 본다: `src/main/BotService.ts` 가 터미널이 안 뜬 봇 세션을 `deps.close(opened.sessionId)` 로 닫고, 실패한 실행 기록(`src/main/CronService.ts` `addRun` 의 `sessionId`)의 「Open session」(`AutocronPanel.tsx` `open`)이 그 ID 의 지금 등록을 연다. 새 봇은 새 UUID 라 ID 가 겹치는 생성 경로는 못 찾았다. 트리거: 봇 세션이 `fixedId` 로 열리거나 다른 맥의 등록과 ID 가 겹치는 경로가 생길 때 — 등록마다 다른 값(열 때의 제어 세대 등)을 함께 넘겨 비교한다.
- **워크스페이스가 하나도 안 남은 때 끝낸 세션의 프로세스가 남음** (2026-12-25 #567 리뷰, 코드로 확인, 전부터) — `src/main/EndedSessions.ts` `finish` 는 되돌려 둘 워크스페이스가 없으면 그대로 닫기를 부르고, `src/main/ControlApiService.ts` `closeSession` 은 저장된 세션이 없어 404 로 던진다. 그 오류는 기록만 되고 띠에서는 사라져 터미널이 남는다. Home 은 지울 수 없어 보통은 생기지 않는다. T1506 의 그 경우는 가짜 `close` 라 통과한다. 트리거: `closeSession` 을 다시 만질 때. 방향: 저장된 기록 없이도 터미널을 끝내는 닫기를 `finish` 에 준다. 같은 자리에서 볼 것 둘(#588 리뷰, 실제 두 클래스를 실패하는 저장소로 돌림, 전부터): ① `closeSession` 은 터미널을 먼저 끝내고 목록을 나중에 써서, 그 저장이 실패하면 셸은 없는데 줄이 저장된 목록에 남아 다음 시작에 돌아온다. ② Undo 나 끝내기의 둘째 저장이 실패한 뒤 그 세션이 다른 데서 끝나고 기다리는 목록이 다시 저장되기 전에 앱이 꺼지면, 다음 시작이 옛 기록으로 한 번 더 끝낸다(닫은 세션의 메모가 옛 것이 될 수 있다).
- **웹훅 본문 뒤 키가 회전하면 Enter 한 번이 나갈 수 있음** (2026-12-22 스택 재검수, `f729c7f4` 부터) — `src/main/ControlApiService.ts` `typeAndSubmitNow` 의 `checkBot` 이 키(`stillWanted`)를 보고 돌아온 뒤 `pressEnter` 가 `stillAllowed`(해제)만 다시 보고 Enter 를 쓴다. 본문 쓰기 직전 검사는 #440 이 넣었다. 트리거: 웹훅 키 회전·입력 순서를 다시 만질 때 — Enter 를 쓰는 같은 실행 흐름에서 `stillWanted` 를 한 번 더 보고, 본문이 이미 입력된 409 를 호출자에게 어떻게 알릴지 함께 정한다.
- **폴더가 바뀐 뒤에도 앞 폴더의 것이 남는 곳 셋** (2026-12-25 Source Control PR 리뷰, ①② 는 전부터 · ③ 은 폴더마다 패널을 따로 두면서) — ① `src/renderer/src/components/DiffModal/index.tsx` 는 코멘트를 받을 세션(`targetSessionId`)을 열 때 한 번만 정해, 창을 연 채 다른 프로젝트로 가면 앞 프로젝트의 세션이 그대로 골라져 있다(부품으로 재현). `App.tsx` 에서 워크스페이스마다 새로 그리면 되지만 쓰던 코멘트도 비워지니 함께 정한다 ② `src/renderer/src/components/FileSearch.tsx` 는 새 답이 올 때까지 앞 폴더의 결과를 보이고 Enter 로 열린다(코드로 확인) ③ Source Control 의 GitHub 로그인을 한 폴더에서 누르고 다른 폴더를 연 채 끝나면, 그 폴더는 다시 열 때까지 「로그인 필요」로 보인다(코드로 확인). 트리거: 코멘트나 파일이 다른 프로젝트의 것이었다는 제보, 또는 세 파일을 다시 만질 때.
- **Source Control 의 버튼이 실제 git 상태와 어긋나는 곳 둘** (2026-12-25 같은 리뷰, 전부터) — ① `src/main/index.ts` 의 git 상태는 병합 중인지를 `<폴더>/.git/MERGE_HEAD` 로 봐서, `.git` 이 파일인 워크트리와 하위 폴더에서는 늘 아니라고 나온다. 스테이지할 것이 없는 병합은 거기서 커밋 버튼이 꺼진 채이고 ⌘Enter 로만 된다(코드로 확인). 방향: `git rev-parse --git-path MERGE_HEAD` ② push · pull 이 도는 중에 패널을 닫았다 열면 그 버튼이 다시 눌린다(`src/renderer/src/components/GitPanel.tsx` `loading` 하나를 상태 읽기와 같이 쓴다, 부품으로 재현). 트리거: 워크트리에서 병합을 버튼으로 못 끝낸다는 제보, 또는 push 가 두 번 나갔다는 제보.

### 폰에서 스레드를 세션으로 열면 갈라진 뒤만 — 만들어 두고 미룸 (2026-12-22 사람 결정: 백로그)

제보 회차 12-22 에 만들어 둔 다섯 가운데 남은 하나다. 넷(4e0e385f · 6781dcc3 · 516830ad · 70031d35)은 2026-12-23 사람 결정으로 들어갔다(T974–T979).

- 무엇 — 72bfaead 의 폰 몫. Mac 은 T842 로 들어갔다.
- 커밋 — `1aade84a`(june 로컬 브랜치 `feat/fb-1222-decided`, 1.58.0 기준·push 안 함)의 `phoneSetup.ts`·`shared/phone.ts`·`SessionScreen.tsx`·`chat.css` 의 44px 줄. 시험은 그 커밋의 T843 과 T263 고침. 꺼낼 때 번호가 그사이 쓰였는지 먼저 본다.
- 트리거 — 같은 제보가 다시 오거나 폰에서 스레드를 여는 것을 다시 만질 때.

### 스레드를 세션으로 연 Chat — 검수가 남긴 것 (2026-12-22 #464 검수, report-b)

- 스레드의 터미널에서 `/resume` 으로 다른 대화를 열거나 다른 에이전트를 띄워도 예전 갈라진 시각을 적용한다 — 그 시각보다 오래된 턴이 접힌 채 시작한다. 「Show what came before」 한 번이면 다 보인다. `threadOriginsOf` 는 관계만 보고 대화 id 를 안 본다.
- 앞 대화를 펼치는 순간 새 글이 같은 렌더에 들어오면 그 글 높이만큼 읽던 줄이 밀린다 — `ChatView/index.tsx` `keepPlace` 가 열의 끝에서 잰다. 수식으로만 확인했고 앱에서 재현하지는 않았다.
- 관계를 기록한 뒤 CLI 가 부모 대화를 복사하기 전에 부모가 답하면, 그 답은 갈라진 뒤 시각이라 스레드의 말로 보인다(`ControlApiService.ts` `openFork`). 시각을 만들어 확인했고 실제 CLI 에서 재지 않았다.
- 근거 — `~/briefs/feature-review-1222/report-b.md`(june).
- 트리거 — 스레드에서 `/resume` 을 쓴 사람이 대화가 짧다고 하거나, 스레드에 그 스레드 것이 아닌 답이 보일 때. 방향: 관계에 갈라진 때의 대화 id 를 같이 적고, 지금 대화가 다르면 접지 않는다.

### Browser 주소 칸 — Clear history 키보드 접근 · 한글 조합 중 Enter · 늦은 추천 행 · 비워지는 제목 (2026-12-22 #465 검수)

- 관찰 1 — 주소 칸에서 Tab 을 누르면 추천 목록이 닫히고 포커스가 body 로 간다. 목록 맨 아래 「Clear history」는 마우스로만 누를 수 있다(`components/Browser/BrowserPage.tsx` 주소 칸 `onBlur` 가 목록을 닫음, #465).
- 관찰 2 — 한글을 조합하는 중에 Enter 를 누르면 조합이 끝나기를 기다리지 않고 주소가 제출된다. main 에도 있다. Chromium 에 CDP 로 조합을 넣어 확인했고, 실제 입력기로는 아직 안 눌러 봤다.
- 관찰 3 — 글자를 바꾼 뒤 새 조회의 답을 기다리는 동안 이전 조회의 행이 남아 있어 ↓ 로 고를 수 있다(`components/Browser/AddressSuggestions.tsx` `useAddressSuggestions`, #465). 답을 늦춰 확인했고, 실제 타자에서 얼마나 자주 나는지는 재지 않았다.
- 관찰 4 — 정상 제목이 비워질 수 있다: `src/main/browser/BrowserVisits.ts` `SIGN_IN_TITLE` 의 `step`·`code` 가 단어 일부에도 맞아, 연도처럼 네 자리 숫자가 같이 있으면 「Footsteps 2026」·「Decode 2026」·「Barcode 2026」의 제목이 안 남는다(`visitTitle` 로 확인, 주소는 추천에 남음). 방향: 영어 단어는 경계까지 보기 — 「passcode」·「authentication」은 계속 맞아야 한다.
- 근거 — june `~/briefs/feature-review-1222/report-a.md` · `report-a2.md`.
- 트리거 — 주소 칸을 다시 만지거나, 주소 칸에 한글을 치다 엉뚱한 곳으로 간다는 제보가 올 때. 방향: 목록 안으로 가는 포커스에서는 닫지 않기 · 폼 제출 전에 `isComposing` 확인(먼저 실제 입력기로 재현) · 지금 글자의 답이 아닌 행은 고르지 못하게.

### 시험 번호(T번호)가 겹쳐도 아무것도 막지 않는다 (2026-12-22 #453 머지 중 발견)

- 관찰 — 규칙은 AGENTS.md 「새 시험 번호는 `origin/main` 에서 고른다」에 있지만 손으로 챙긴다. #453 의 T770·T771 을 고른 뒤 main 에 봇 웹훅 시험이 같은 번호로 들어와 머지 직전에 T803·T804 로 바꿨다. 파일 이름이 달라 git 충돌도 CI 실패도 없다. 이미 main 에 서로 다른 기능이 같은 번호를 쓴다: T157·T158·T710(`bot-relations-follow-bot`·`phone-drawer-map-scroll`)·T711·T740(`bot-items`·`phone-bots`)·T741·T742. 그래서 AGENTS.md 의 「T740」이 두 시험을 가리킨다.
- 근거 — `git ls-tree --name-only origin/main tests/terminal/ | sed 's#.*/##' | grep -oE '^t[0-9]+' | sort | uniq -d`. 이 목록에는 한 기능을 `-unit` 과 앱으로 나눈 짝도 섞여 있으니 그대로 실패 조건으로 쓰면 안 된다.
- 왜 미룸 — 회고에서 백로그로 두기로 함(사람, 12-22). 지금 겹친 것의 번호를 바꿀지도 정해야 한다.
- 트리거 — 번호를 머지 직전에 바꾸는 일이 한 번 더 생기거나 `ci.yml` 의 위생 검사를 고칠 때. 방향: 같은 번호의 파일이 `<이름>` 과 `<이름>-unit` 짝이 아니면 CI 실패, 지금 겹친 것은 예외 목록으로 시작해 줄이기만 한다. 메시지에 다음 빈 번호를 찍는다. PR 끼리 겹치는 것은 main 과 합친 결과에서 돌아야 잡힌다.

### 다른 맥 세션 — 검수가 남긴 것 (2026-12-22 fb-1222 결함 검수, 6db7221b)

- 닫아 둔 다른 맥 세션이 다시 열린다 — 그 맥이 빈 목록을 한 번 답하면 `dismissed` 에서 빠져(`HostSessions.ts`·`ForeignSessions.ts` 의 `plan.forget`) 같은 id 가 다시 보일 때 뜬다. 1.58.0 에도 있다. 관계는 안 돌아온다(T836). 방향: 데몬 `gen` 이 바뀐 빈 목록에서는 안 지우거나 날짜를 둔다.
- `exec claude` 로 연 대화를 놓친다 — `ClaudeSessionSync.ts` 가 셸과 같은 pid 를 안 보고 부모부터 본다. 1.58.0 에도 있다. OpenCode 쪽 `terminalOf` 는 자기 pid 부터 본다.
- 6px 로도 안 맞는 격자의 가장자리에 닿을 수 없다 — 큰 호스트 격자를 좁은 분할 칸에서 열면 넘친 열·행이 잘리고 가로로 옮길 길이 없다(`hostSizedTerminal.ts` `MIN_FONT_SIZE`).
- 호스트에 살아 있는 자기 터미널이 없을 때 그 데몬이 죽으면 앱이 다시 안 띄운다 — T838 을 쓰다 봄(Mini 의 세션을 Enter 로 살리지 않으면 `daemon.pid` 가 20초 넘게 그대로). `sessionsFromOtherMacs` 가 켜져 있어도 다른 맥은 `no-daemon` 을 본다. 원인 코드는 아직 안 봤다.
- 재검수(같은 날, 근거 `~/briefs/fb-review-1222/report-r2.md`)에서 뒤로 미룬 것:
  - AskUserQuestion 의 미리보기 글에 「Esc to interrupt」가 있으면 노랑이 파랑으로 바뀐다 — 미리보기는 마지막 보기 아래에 그려져 `TerminalMirror.ts` `asksInItsOwnWords` 가 도는 턴으로 읽는다.
  - job control 을 끈 셸(`set +m`)에서 백그라운드 작업이 돌면 셸이 바쁘다고 읽혀 대화를 이어 열지 않는다(`RemoteTranscripts.ts` `shellInFront` 가 그룹 인원을 센다). 16번 본 뒤 다시 시도하지 않는다.
  - 사람이 시작 명령에 직접 적은 `--resume`·`-c` 는 앞에 다른 프로그램이 있는지 보지 않고 그대로 들어간다(`remoteResume.ts` `launchStep`, 1.58.0 과 같음).
  - 같은 봇의 두 세션이 같은 자식을 가졌을 때, 한 세션이 자식을 되찾으면 다른 세션 쪽의 삭제 표식도 지워진다(`SessionRelations.ts` `dropWaiting` 이 받는 쪽만 본다) — 사람이 뺀 짝이 다시 생길 수 있다. 봇이 서로 다르면 나지 않는다(#539).
  - 자식이 부재 중일 때 `handTo` 로 넘기며 닫으면 그 자식의 짝을 잃는다 — `inherit` 은 살아 있는 짝만 읽고, 이어지는 `forget` 이 기다리는 짝을 버린다(`SessionRelations.ts` `inherit`). 2026-12-24 T1131 작업 중 발견, 이전부터 있음.
  - 부재 세션 둘이 같은 때 만료되고 그 전에 사람이 부모를 바꿨으면, 고리가 아닌 짝 하나가 빠질 수 있다(`SessionRelations.ts` `expired`).
  - 다른 맥이 막 연 세션을 이 맥이 받아 여는 동안 그 맥이 끝내면, 목록에서 최대 15초 늦게 빠진다 — `ForeignSessions.ts` `tick` 이 `openSession` 을 기다리고, 그 안의 터미널 기다림이 `PTY_START_TIMEOUT_MS` 15초다. 1.58.0 도 같다. T421 이 같은 15초를 기다려 드물게 실패한다(12-22 9회 중 1회).
  - 이어 열기를 건너뛴 이유가 화면에 없다 — 빈 셸만 보인다(`index.ts` `remoteCommandToType`).
  - 재접속 스냅샷이 올 때 main 미러에 아직 해석되지 않은 출력이 있으면 그 글이 새 화면 첫 줄에 섞인다 — `TerminalMirror.ts` `adopt` 의 `reset()` 은 바로 돌고 줄 선 `write` 는 그 뒤에 해석된다. 1.58.0 도 같다(4회차에 T839 로 재현: `before the gap` 뒤에 스냅샷 글).
  - 부재 기록 상한 500 은 한 세션의 짝이 501개면 안 걸리고, 부모 64 × 자식 64(임시 짝 4,096)를 계산하는 데 약 1.1초 걸린다(66f8df60 은 약 80ms, 검수 실측).
- 트리거 — 다른 맥 세션을 매일 쓰는 사람이 이 중 하나를 짚거나, HostSessions·ForeignSessions 를 다시 고칠 때.

### 다른 맥 목록 교환 — 토큰을 가진 누구나 남의 맥 줄을 밀어 넣을 수 있다 (2026-12-22 결정 0030 조각 5 리뷰)

- 관찰 — `POST /v1/host-catalog`(조각 5, `feat/host-catalog-upsert-1222`)는 Control API 토큰만 보고, 밀어 넣은 줄의 `owner` 가 보낸 맥인지 묻지 않는다(전달이 남의 줄을 넘기는 일이라 묶을 수 없다). 그 토큰을 가진 에이전트 세션이 가짜 맥·가짜 줄·큰 `pulse`·`purgedUpTo` 를 넣으면 모든 맥으로 퍼진다. 조각 5 에서 막은 것: 하루 넘게 앞선 시각은 거절 · 자기 id 를 앞질러 알려지면 그 맥이 새 id 로 갈아탐(`yourPulse`·`formerIds`) · 살아 있는 줄 상한 1000. 안 막은 것: 남의 `owner` 로 줄을 꾸미기, 남의 `purgedUpTo` 를 키워 그 맥 줄을 지우기. 16MB 본문 10만 줄의 가리기 시간은 안 쟀다.
- 근거 — 독립 리뷰 6번(12-22). `src/main/hostCatalogStore.ts` `merge` · `src/main/ControlApiServer.ts` `HOST_CATALOG_ROUTE`.
- 트리거 — 다른 사람의 맥이 이 교환에 들어올 때, 또는 에이전트 세션에 토큰을 넘기는 범위가 넓어질 때. 방향: 주인 맥이 자기 줄에 서명(맥마다 키 한 쌍, 공개키는 Remote hosts 항목·첫 교환에)하고 받는 쪽은 서명이 맞는 줄만 넘긴다. 가리기 시간은 T802 에 10만 줄 경우를 더해 먼저 잰다.
- 2026-12-23 결정 0035 조각 1 — 그룹이 있으면 그룹 밖 주인의 예약·체크리스트·Loop·인박스·공지는 안 받는다. 세션 줄은 그대로이고, 멤버의 토큰으로 다른 멤버의 줄을 꾸미는 것은 여전히 된다.

### 다른 맥 세션 줄 — 서로 다 등록한 맥이 늘면 같은 줄이 여러 번 간다 (2026-12-23 결정 0034 조각 1 작업 중 발견)

- 관찰 — 0030 조각 5 의 교환은 받은 세션 줄을 모두에게 다시 넘긴다. 서로 다 등록한 맥이면 주인에게서 직접 받는데도 나머지 맥에게서 또 온다. 맥마다 세션 20개일 때 처음 한 번 2대 40KB · 5대 1.2MB · **10대 12MB**, 아무것도 안 바뀐 바퀴도 10대면 169KB(펄스가 든 맥 항목). 지금 세 대에서는 작다.
- 근거 — `SHARED_WORK_PERF=1 npx playwright test tests/terminal/t883` 의 `shared: false` 줄. `src/main/hostCatalogStore.ts` `delta`.
- 트리거 — 서로 등록한 맥이 다섯 대가 넘거나 교환이 느려질 때. 방향: 0034 의 `sharedItemStore.ts` 방식(직접 읽는 맥의 줄은 그 맥에게서만, 못 닿는 맥만 `holds` 로 청함)을 세션 줄에도. 같은 시험에서 줄 쪽이 처음 70MB → 12MB, 바뀐 바퀴 1.6MB → 0.1MB 가 됐다.

### 다른 맥 목록 사본 — 호스트마다 10초에 ssh 두 번 (2026-12-22 결정 0030 작업 중 발견)

- 관찰 — `feat/host-catalog-1222` 의 `HostCatalog` 가 `GET /v1/sessions?scope=all&view=catalog` 를, 0029 의 `ControlApiService.refreshHostMetadata` 가 `…&view=host-metadata` 를 각각 10초마다 같은 호스트에 `ssh -W` 로 보낸다. catalog 줄은 host-metadata 필드(이름·역할·태그)를 거의 다 담는다(AI 표시 셋만 없음). catalog 는 창이 보일 때만 묻지만, 이 맥 Control API 가 꺼져 있어도 묻는다(RemoteBots 는 안 묻는다).
- 근거 — `src/main/HostCatalog.ts` `read` · `src/main/ControlApiService.ts` `refreshHostMetadata`(호출 `HostSessions.tick`).
- 트리거 — 호스트가 셋 이상이 되거나, ssh 요청 수가 체감될 때(맥미니 부하·배터리). 방향: catalog 보기에 AI 표시 셋을 더해 한 요청으로 합치고, 0029 의 겹침(쓰는 중인 id 건너뛰기) 규칙을 그 읽기에 옮긴다.

### 맥이 전부 꺼져도 폰으로 보기 — Cloudflare 릴레이 (2026-12-21 사람 결정: 백로그)

- 결정 — 결정 0030 「Every Mac shows every Mac's sessions」: 맥끼리 목록 사본을 나눠 갖는다. 별도 서버·릴레이는 두지 않는다. 오르카(stablyai/orca)는 tailnet 밖 폰을 위해 릴레이를 쓴다.
- 왜 미룸 — 사본 방식은 맥 하나만 켜져 있어도 모두 보인다. 릴레이는 폰과 맥 말고 제3자(Cloudflare)가 연결에 끼는 일이라 결정 0009 「제3자를 끼우는 길은 따로 결정」이 먼저다.
- 트리거 — (1) 맥이 전부 꺼진 상태에서 폰으로 세션 목록·마지막 화면을 봐야 할 때 · (2) Tailscale 이 없는 사람이 붙어야 할 때.
- 방향 — 각 맥이 목록 사본(0030 `host-catalog`)을 릴레이에 암호화해 올리고 폰은 릴레이에서 읽기만. 입력·끝내기는 여전히 그 세션을 가진 맥만.

### 꺼진 맥에 보낸 글을 맡아 두었다가 켜지면 전하기 (2026-12-25 사람 결정: 보류)

- 지금 — 닿지 않는 맥의 세션에 글을 보내면 그 자리에서 거절하고(`remote_disconnected`) 맡아 두지 않는다. 늦게라도 전하는 것은 공지와 인박스 읽음뿐이다(결정 0034).
- 근거 — `src/main/HostCatalog.ts` `inputRefusal` · `src/main/ControlApiService.ts` 의 `inputStopped(… 'remote_disconnected' …)`.
- 트리거 — 꺼진 맥에 글을 보내려다 막히는 일이 실제로 생길 때. 방향: 늘 켜 둔 맥 하나가 맡았다가 그 맥이 켜지면 전한다. 그 전에는 시작하지 않는다.

### 다른 맥에 「Save & run now」 뒤 바로 닫으면 저장만 되고 안 돈다 (2026-12-25 검토, 코드로만 읽음)

- 관찰 — Autocron 폼에서 다른 맥을 골라 「Save & run now」를 누르고, 저장 답이 오기 전에 Cancel 이나 탭 닫기로 폼을 닫으면 작업은 그 맥에 저장되지만 돌지 않고, 안 돌았다는 말도 없다.
- 근거 — `src/renderer/src/components/LoopDashboard/AutocronPanel.tsx` `save` 의 `saveOwnerCron` 바로 뒤 `if (closed.current) return`.
- 트리거 — 「저장했는데 안 돌았다」는 제보. 방향: 닫혔어도 사람이 누른 실행은 끝까지 하고, 실패하면 알림으로.

### 옆 칸 한 줄 입력 · `&Mac` — 머지 전 검토에서 남긴 것 넷 (2026-12-24 decided3 검토, 코드로만 읽음)

- 관찰
  - 방향키만 누르거나 `less` 를 `q` 로 닫은 뒤에도 「Something was typed…」로 한 번 거절한다(`TerminalManager.ts` `ENDS_THE_LINE`) — 다시 누르면 되고 잘못 실행되지는 않는다.
  - 커서를 줄 가운데 둔 채 「Clear it and run mine」을 누르면 bash·zsh vi 모드의 ⌃U 가 커서 앞만 지울 수 있다(`shellLine.ts` `CLEAR_LINE`, 실행해 보지 않음).
  - `&Mac` 으로 보낸 뒤 그 맥이 뜨기 전(최대 1분쯤)에 앱을 끄거나 새로 고치면 글이 사라지고, 이 길에는 `MAX_CHAT_TEXT_LENGTH` 검사가 없다(`Composer.tsx` `sendToMac`).
  - 다른 맥 tmux 안의 vim·less 를 「전체 화면」으로 못 알아봐 옆 칸 입력이 살아 있다(원격은 `frontProgram` 이 늘 `unknown`, tmux 가 대체 화면을 끔).
- 트리거 — 이 중 하나의 제보가 오거나 `shellLine.ts` 를 다시 만질 때. 둘째·셋째부터.

### 공지 고치기 · 끝난 세션 알리기 · 숨기기 — 머지 전 검토에서 남긴 것 다섯 (2026-12-24, 코드로만 읽음)

- 관찰
  - 공지의 대상을 「세션 폴더」나 이 맥 세션에서 「All sessions」로 고치면 모든 맥으로 넓어지는데 고치는 폼이 그 말을 하지 않는다(`NoticeForm.tsx` `asksMacs`, `ControlApiService.updateNotice`). 친 줄은 되돌릴 수 없다. 방향: 안내 한 문장이나 맥 고르는 줄.
  - 다른 맥이 만든 공지를 고칠 때 이 맥의 세션 폴더를 고를 수 있지만 늘 거절된다(같은 폼).
  - 「끝났다」는 줄이 입력칸 확인과 타자 사이의 짧은 틈에 막 치기 시작한 글과 붙을 수 있다(`ConversationService.deliverNotice` — 공지도 같다).
  - 한 맥에서 숨긴 세션은 다른 맥의 목록 줄에서도 빠지는데, 거기에는 숨겼다는 말이 없다(`unlistedSessionIds`).
  - Browser 탭의 세션 고르개는 숨긴(`putAway`) 세션을 그대로 보인다(`App.tsx`).
- 트리거 — 첫 줄은 공지가 뜻하지 않은 맥에 갔다는 말이 나오거나 폼을 다시 만질 때, 나머지는 제보가 올 때.

### 봇 사진 · 봇 이름 — 머지 전 검토에서 남긴 것 둘 (2026-12-24 decided2 검토, 코드로만 읽음)

- 관찰
  - Control API 로 큰 PNG(8192×8192 · 10MB 까지)를 넣으면 main 이 한 번에 풀어(RGBA 약 268MB) 그동안 모든 터미널 출력이 설 수 있다(`src/main/index.ts` `shrinkPicture`, 멈추는 시간은 재지 않음). 앱 화면은 미리 줄여 보낸다.
  - 폰에서 봇 이름이 두 가지로 보인다: 목록은 보여 줄 이름, 푸시 알림은 진짜 이름. 봇 세션 이름을 진짜 이름으로 바꾸면 그 화면만 진짜 이름으로 남는다(`phoneSetup.ts`, `phone/SessionScreen.tsx`).
- 트리거 — API 로 봇 사진을 넣다 앱이 멈췄다는 말, 또는 폰의 봇 이름 제보.

### Loop 탭의 × 와 Restart 를 새 길(`LoopLauncher`)로

- 관찰 — 이 맥 Loop 탭의 × 는 목록에서만 빼고 터미널(과 그 안의 Claude)은 남긴다: 어디서도 안 보인 채 앱이 꺼질 때까지 돈다. Restart 는 Ctrl-C 한 번 뒤 곧바로 `claude --resume …` 을 친다 — Claude 가 살아 있으면 그 줄이 말로 들어갈 수 있다. API·다른 맥에서 부르는 길(결정 0034 조각 5)은 끝난 것을 보고 치고, 지우면 끝낸다.
- 왜 미룸 — 이 맥 버튼의 동작이 달라지는 일이라 사람이 정한다.
- 트리거 — Loop 를 지웠는데 사용량이 계속 줄거나, Restart 뒤 명령이 대화에 말로 남는 제보. 방향 — 두 버튼이 `loopLauncher.remove`·`launch({ restart: true })` 를 부르게.

### 맥끼리 같이 쓰기 — 머지 전 검토에서 남긴 것 일곱 (2026-12-23 결정 0034, #486·#489·#492·#493)

- 관찰(독립 검토자 셋이 코드로 읽음 — 앱에서 재현하지는 않았다)
  - 다른 맥이 409 로 거절한 항목·제목의 고친 글이 버려진다 — 0034 는 다시 저장할 수 있다고 적었다.
  - 공지 `macs: "this"` 에 다른 맥 세션을 이름으로 주면 만들었다고 답하고 아무 데도 안 간다(`ControlApiService.ts` `checkMacs`). 방향: 빠진 세션을 답에 적거나 거절.
  - userData 를 복제한 맥이 `noticeOriginIds` 를 물려받아, 원래 맥이 새로 만든 공지를 셋째 맥에서 지우게 할 수 있다(`NoticeStore.ts` `originIds`·`keepCopies`).
  - Loop 의 `problem` 이 그 Loop 를 가진 맥의 Loop 화면에는 안 보이고, 다음 회차가 돌면 사라진다.
  - 지운 맥의 인박스 요청을 셋째 맥이 계속 전하면, 읽은 것이 다시 안 읽음으로 돌아올 수 있다(`SharedInbox.ts`).
- 트리거 — 누가 이 중 하나를 겪거나 그 파일을 다시 고칠 때. 쓰던 답이 사라지는 첫 줄부터.

### 폰 — 다른 맥의 체크리스트·Loop (Mac 짝: 결정 0034 조각 4–5)
### 맥 그룹을 API 로 만들고 빼기 (2026-12-24 사람 결정: 열기 — 다음 그룹 PR)

- 관찰 — 그룹은 API 로 읽기만 된다(`GET /v1/group`). 결정 0035 「Only the person adds or removes」 가 막아 두었고, 멤버의 `DELETE /v1/hosts/:host` 는 409 `in_group` 이다. 사람(12-24): 「당연히 필요하고 관리할 수 있어야」.
- 방향 — 이미 등록된 맥끼리 묶기와 빼기를 REST·MCP 로. 화면과 같은 함수(`MacGroup.confirm`·`remove`·`removePlan`)를 쓴다. 새 맥 넣기는 암호를 물을 수 있어 화면에서만. 같은 PR 에서 0035 의 그 규칙을 먼저 고친다.
- 트리거 — 맥 그룹이 든 첫 판(12-25 새벽 릴리즈 예정)이 나간 뒤.

### 폰에서 맥 그룹에 넣기·빼기 (2026-12-24 사람 결정: 백로그)

- 관찰 — My Macs(보기·넣기·빼기)는 Mac 화면에만 있다(결정 0035). 폰에서 맥끼리의 로그인을 바꾸는 길은 없다.
- 트리거 — 밖에서 맥을 빼야 하는 일(잃어버린 맥 등)이 실제로 생길 때. 방향 — 보기와 빼기부터.

### ssh 연결 폴더 주인 확인을 그룹 밖의 원격 연결에도 (2026-12-24 사람 결정: 보류)

- 관찰 — 이어 둔 연결은 `/tmp/climanager-ssh-<uid>`(`src/main/index.ts` `remoteSshControlDir`)에 있고 이름을 누구나 짐작할 수 있다. 링크나 남의 폴더인지 보는 `privateFolder`(`src/main/group/groupFiles.ts`)는 그룹의 연결(`AddMac.ts`·`groupOverSsh.ts`)만 부른다. 같은 맥에 다른 사용자가 있을 때만 문제가 된다. 코드로만 확인.
- 트리거 — 여러 사람이 쓰는 맥에서 원격 연결을 쓰거나 `remoteSshControlDir` 를 다시 만질 때. 방향 — 폴더를 만드는 자리마다 `privateFolder` 를 부른다.

### 폰 — 다른 맥의 예약·체크리스트·Loop·인박스 (Mac 짝: 결정 0034 조각 3–6)

- 관찰 — 폰에는 체크리스트·Loop 화면이 없다(인박스·Autocron·봇의 질문만 있다). Mac 은 이제 어느 맥에서나 모든 맥의 것을 보고 고친다.
- 트리거 — 밖에서 체크리스트를 볼 일이 생길 때. 방향 — 보기부터. 사본(`HostCatalog.items`)은 폰을 내는 맥에 이미 있다.

### 폰 — 공지 보기·해제, 다른 맥 것까지 (Mac 짝: 결정 0034 조각 2)

- 관찰 — 폰에는 공지 화면이 아예 없다(0025). 공지가 모든 맥에 가게 됐으니 밖에서 하나를 끝내려면 맥 화면이 있어야 한다.
- 트리거 — 밖에서 공지를 만들거나 끝내고 싶은 일이 생길 때. 방향 — 보기 + 해제만, `changeNotice` 를 그대로 부른다.

### 폰 — 다른 맥 세션 목록·「Can't reach」 표지 (Mac 짝: 결정 0030)

- 관찰 — 0030 은 Mac 사이드바에만 다른 맥 목록 사본·끊김 표지를 그린다. 폰 목록은 그 폰이 붙은 맥의 세션뿐이다(0009).
- 트리거 — 0030 조각 1~3 이 릴리즈된 뒤, 폰에서 꺼진 맥의 세션을 찾다 못 찾는 일이 생길 때.
- 방향 — `/api/phone/sessions` 에 호스트별 사본 줄(읽기만)과 `hostReach` 를 싣고 폰 목록 줄에 같은 표지. 폰 「Mac order」(0024 조각 4)와 겹치는 부분을 먼저 정한다.

- **원격 Chat의 Python 없는 호스트 회귀 시험** — PR #442 이후 가짜 SSH 호스트 시험은 Python 경로를 탄다. 다음에 `src/main/RemoteTranscripts.ts`의 `remoteSyncScript`를 바꿀 때 Xcode CLT가 없어 `/usr/bin/python3`만 보이고 실행은 실패하는 맥과 Python이 아예 없는 호스트를 T761에서 모사해 Claude 대화가 sh 경로로 계속 동기화되는지 확인한다.

### 다른 맥 — 그 호스트에서 도는 세션을 연 맥과 상관없이 모두 보이게 (2026-12-19 사람 요청)

- **Discovered**: 맥미니(macmini-1)에 Remote hosts 「June」(`macmini-june`, runsCliManager)을 넣은 뒤 June 데몬의 셸 넷 중 하나(`event` — June 자기 세션)만 맥미니 사이드바 「June」 폴더에 떴다. 나머지 셋(리디자인 팀장 · CLI 피드백 june · 스탠드업 이름표 목업)은 다른 맥(맥북)이 연 세션이라 June 에서 「From other Macs」에 있고, 맥미니엔 안 보인다. 사람: 「가능하면 작업하던 거 전부 보였으면 좋겠는데 일단 백로그로」.
- **Evidence**: `src/main/HostSessions.ts` `planHostSessions` 가 `t.hostOwn && !t.meta?.from` 만 띄운다 — 데몬은 다른 맥 손님에게 그 호스트 자기 pty 만 보여 준다(결정 0024 3b, T480 「원격 손님은 호스트 자기 pty 만」). 연 맥(`meta.from`)의 pty 는 그 맥 3a 몫이라 셋째 맥에는 길이 없다.
- **Why deferred**: 셋째 맥이 남이 연 세션을 붙여 보면 같은 세션이 두 맥에 「주인 세션」으로 뜨고, 닫기·이름·resize·끝내기 권한을 누가 갖는지(연 맥 · 호스트 · 셋째 맥)를 다시 정해야 한다 — 결정 0024 고침이 먼저다.
- **Trigger**: 맥이 셋 이상(맥북 · 맥미니 · June)인 채로 다른 맥이 연 세션을 다른 맥에서 이어 봐야 하는 일이 다시 생길 때.
- **Fix direction**: 데몬 hello 에 새 feature(예 `all-sessions`)로 다른 맥 손님에게 `meta.from` 이 다른 맥인 pty 도 목록·attach·input 만 허용 → `HostSessions` 가 그것도 「<항목 이름>」 폴더에 읽기·입력 세션으로(닫기는 detach, kill·resize 거절 — 호스트 자기 세션과 같은 규칙), 연 맥 이름을 줄에 표지. T480·T481 에 셋째 맥 경우를 더한다.
- **Owner**: 없음
- **2026-12-21 사람 결정(결정 0030)**: 붙지 못해도 보이게는 한다 — 호스트 목록 사본에만 있는 세션은 읽기만 하는 「목록 줄」로 뜬다(0030 조각 3). 위 fix direction(붙기·입력)은 그대로 남는다.

### 원격 호스트의 「Main」 빈 셸이 사이드바 「Not in a tree」에 쌓인다 (2026-12-19 실측)

- **Discovered**: 총괄 905f24a2 가 사람 요청(「not in tree 에 빈 터미널이 많다」)으로 셈 — macmini-june 4 · macmini-company 6, 전부 프롬프트만 뜬 「Main」/「Terminal」 셸. 팀장 a34daa55 가 호스트에서 닫음(`clim --on <host> close`).
- **Evidence**: 그 셸들은 호스트 앱 자기 세션(`remote.runsIn: cli-manager`, 0024 조각 3b `HostSessions`)이고 cwd 가 그 맥의 워크트리 폴더다. 호스트 앱이 워크트리를 발견해 워크스페이스를 만들 때 기본 세션 「Main」을 같이 연다 — `src/main/index.ts:1869`(워크트리 스캔) · `:2916`(워크트리 만들기) · `:2747`(add-workspace) · `:1720`(Home). 그 맥 쪽에서 셸을 아무도 안 써도, 3b 가 호스트 자기 pty 를 전부 이 맥 사이드바에 같은 id 로 띄우고 관계가 없으니 Tree 의 「Not in a tree」에 쌓인다.
- **Why deferred**: 고칠 곳이 둘로 갈린다 — (a) 워크트리 발견·API 등록 때 기본 「Main」 셸을 만들지 않기(사람이 그 폴더를 열 때만), (b) 3b 가 띄우는 호스트 세션을 거르기(빈 셸·한 번도 입력 없는 셸은 안 띄움, 또는 호스트 폴더 아래 접기). 어느 쪽이 맞는지는 사람이 그 맥 앱에서 직접 쓰는 방식에 달렸다.
- **Trigger**: 다음에 사이드바에 원격 「Main」 셸이 다시 5개 넘게 보일 때, 또는 0024 3b 를 다시 만질 때.
- **2026-12-20 june 재실측**: june 앱이 12:37:12 에 시작하며 `syncWorktreeWorkspaces`(App.tsx 시작 1회)가 그 순간 있던 워크트리 6개를 「Main」 셸과 함께 가져왔다(config createdAt 6개 모두 12:37). API 로 연 워크트리(부모 없음)는 셸이 안 생긴다. 시험·CI 는 무관 — `CLIMANGER_TEST_USERDATA` 로 userData·pty 데몬 소켓이 따로다. 워크트리 폴더를 지운 뒤에도 셸은 다음 시작 전까지 남는다. (a) 는 #429 가 고친다 — 가져온 워크트리는 셸 없이 둔다. (b) 는 남았다.

### 시험 몇 개가 june(macmini-june)에서만 실패한다 (2026-12-20 인계)

- 관찰 — june 에서 T102·T296·T3·T400·T409·T58 이 실패하고 T234 는 간헐(위 T234 항목). 같은 판이 맥북에서는 통과했다. 1.55.0 은 `--skip-tests` 로 빌드했다.
- 2026-12-22 — 1.58.0(f729c7f4)을 june 에서: T409 「outlives a killed app」 3/3 실패(`T409-WHILE-AWAY-5` 가 안 나옴) · T296 「#281 review ②」 는 열린 스레드 칸이 누르려는 칩을 덮어 시간 초과 · T485 쿠키 암호화는 `Ad-hoc codesign` 실패 · T231 은 View ▾ 의 탭 줄이 셋(Board · Map · Bots)인데 기대값이 2 라 어느 맥에서나 실패할 것(기대값만 3 으로 고치면 끝까지 통과).
- 2026-12-22 — june 의 전역 pnpm 은 9.15 라 새 워크트리 `pnpm install --frozen-lockfile` 이 `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`(patchedDependencies 해시)로 멈춘다. `npx -y pnpm@10.34.10 install --frozen-lockfile` 은 된다(CI 도 pnpm 10). 위 「pnpm 9」 차이의 한 근거.
- 트리거 — 다음 릴리즈를 june 에서 시험까지 돌려 낼 때. 한 개씩 june·맥북에서 같은 판으로 돌려 환경 차이(화면 크기·폰트·셸 PATH·pnpm 9)인지 제품 결함인지부터 가른다.

### pnpm 심이 둘 겹치면 서로 exec 해 멈춘다 (2026-12-19 실측)

- 관찰 — june 릴리즈 빌드가 1h17m 멈췄다. `~/.local/bin/pnpm`(remote-job-runner pnpm-shim)은 PATH 를 훑어 진짜 pnpm 을 찾는데, PATH 앞에 둔 다른 심을 다시 찾아 둘이 서로를 부른다. 지금은 `/tmp/clim-pnpm-shim/pnpm` 이 자기 폴더를 PATH 에서 빼서 피한다(운영 문서 「Releasing from june」).
- 트리거 — remote-job-runner `pnpm-shim.sh` 를 다시 만질 때. 고칠 곳은 그 스크립트가 자기·다른 심을 건너뛰는 것(실행 파일이 심이면 다음 후보로) — 스킬 저장소 쪽이다.

### 봇 기억 — 봇이 날짜 없이 쓴 줄이 「주인 줄」이 되어 영원히 정리되지 않는다

- 관찰 (2026-12-21, june 봇 넷) — 정리는 날짜로 시작하는 목록 줄만 다룬다(`isBotLine`, 결정 0027). 그런데 봇이 인계 때 옮겨 적은 줄 대부분이 날짜 없이 들어가 주인 줄로 읽힌다: contest 목록 20줄 중 15 · content 15 중 11 · cli 10 중 8. 그 줄에 든 사실은 낡아도(contest 「수상 확정 …」·cli 「1.55.0(12-19) …」) 정리가 손대지 못하고, 사람이 쓴 줄과도 안 갈린다. 한도는 목록 줄 전체의 5분의 1이라 날짜 줄이 적은 봇은 사실상 날짜 줄을 다 내보낼 수도 있다(cli 날짜 2줄·한도 2).
- 이번에 한 것 — 정리 요청(`botTidyPrompt`)이 「새 줄은 YYYY-MM-DD 로 시작」을 매일 말한다(fix/bot-tidy-limit-1221). 이미 날짜 없이 들어간 줄은 그대로다.
- 12-21 사람 결정 「날짜 없는 줄 개선안」 → `feat/bot-memory-owner-1221`: `## 주인` 칸이 있는 파일은 칸 밖 목록 줄이 다 봇 줄, 초안 `date`·`owner` 로 한 번 옮김(결정 0027 「Whose lines」). 남은 것 — 그 판이 june 에 닿은 뒤 봇마다 이전 초안을 하나씩 적용하고(undo 가능), 아침 보고로 3~5일 지켜본다. 이전 뒤에도 날짜 없는 줄이 다시 늘면 이 항목을 다시 연다.

### 봇 기억 — 정리 실행이 늘리기만 해도 「tidied」로 기록된다

- 관찰 (2026-12-20, content 7eb39243) — `tidied: 13 → 16 lines (kept 1 · merged 0 · retired 0 · added 3)`. 빼거나 합친 것 없이 새 교훈 셋만 더했다. 실패가 아니라 실행 기록만 보면 정리가 된 줄 안다.
- 트리거 — 늘기만 한 정리가 한 봇에서 사흘 넘게 이어지면. 후보: 기록 줄에 「grew」 표시, 날짜 줄이 한도를 넘지 않을 때 add 만 있는 초안은 `nothing_to_tidy` 로 돌려보내기. 매일 아침 보고(june `~/.climanager/bin/bot-tidy-report.mjs`)가 이 경우를 `늘기만` 으로 센다.

### T234 「a Map tab in front keeps the Chat keys」가 origin/main 에서도 흔들린다

- 관찰 (2026-12-20, fb-1220 bots r2) — origin/main 빌드에서 `--repeat-each=10` 4/10 실패, fb-1220-bots 브랜치는 0/10(전체 묶음에서 한 번 실패). 제품 결함인지 시험 대기 문제인지는 아직 안 가렸다.
- 트리거 — T234 가 CI·머지 게이트에서 다시 빨간불일 때. 실패한 판의 단언 줄과 그때 키보드가 어디 있었는지(`document.activeElement`)부터 본다.

### 원격 Chat — 호스트 HTML 문서를 열면 옆 그림·데이터가 안 따라온다

- 관찰 (2026-12-19, remote-chat-home-1219) — june 데몬 세션 Chat 의 `~/Downloads/_batches/june-feedback-1218/review/CLImanger/index.html`(1.4MB)은 이제 복사돼 앱 미리보기로 열리지만, 그 문서가 부르는 `shots/*.png`(52개 · 2.6MB)·`reported/`(16MB)는 호스트에 남아 그림 칸이 비어 보인다. `RemoteFiles` 는 결정 0026 대로 대화가 이름 댄 파일 하나만 복사한다.
- 트리거 — 원격 세션이 만든 리뷰·보고 HTML 을 이 맥에서 보려는 일이 다시 생길 때. 문서 폴더의 옆 파일까지 복사할지(0013 이 로컬 문서에 허락한 종류·64MB 안)는 0026 을 고치는 결정이라 사람이 정한다.

### 시험 — 워크스페이스 경로를 안 준 시드는 저장소 루트라 워크트리마다 터미널이 뜬다

- 관찰 (2026-12-18, release-153-blockers) — `tests/terminal/helpers.ts` 의 `launchAppWithWorkspaces` 는 `path` 가 없으면 `REPO_ROOT` 를 쓴다. 맥북 주 체크아웃엔 git 워크트리가 99개라 시험 앱 하나가 pty 약 100개를 연다. 앱 둘을 띄우는 T421·T481 이 pty 한도(511)에 닿아 실패했고, 두 스펙은 임시 폴더를 주게 고쳤다(#406).
- 트리거 — 앱을 둘 이상 띄우는 스펙을 새로 쓰거나 맥북에서 pty 관련 실패가 다시 보일 때, 기본값을 임시 폴더로 바꾸고 저장소 루트가 꼭 필요한 스펙만 명시하게 한다.

### 사이드바 — 원격 호스트 세션이 맥북 세션과 섞여 지금 도는 것을 못 찾는다

- 관찰 (2026-12-18, 이벤트 팀장 b3c4fa1f 실사용) — june 에서 돌린 실행 세션을 사람이 사이드바에서 찾지 못하고, 같은 이름의 예전 idle 세션 「이벤트 체험단 폰」(109e9eb1)을 봤다. 호스트 표시(`RemoteHostMark`)는 줄에 있지만 작아서 눈에 안 띄고, 실행 중인지 아닌지도 이름만으로는 갈리지 않는다.
- 근거 — 이벤트 팀장 lead-log 12-18 16:0x~17:3x · 로그 세션 03d5e0b7.
- 트리거 — 원격 세션이 여러 호스트에서 동시에 돌 때, 또는 같은 이름의 원격·로컬 세션이 함께 남을 때. 방향 후보는 호스트별 묶음이나 배지 강조, 실행 중 표시. 이 중 무엇으로 할지 기획이 필요하다.

### Control API — 새 세션의 조용한 화면과 입력 준비를 구분하기

- 관찰 (2026-12-18) — T19의 네 번째 사례에서 새 세션의 `POST /v1/sessions/:id/wait`가 끝난 뒤에 보낸 Escape가 `agent-mock ready`보다 먼저 기록됐다. 바로 이어 보낸 `after escape`가 `ANSWER[1]: fter escape`로 찍혔다. 입력 준비를 확인한 뒤에는 같은 순서로 세 번 통과했다.
- 범위 — `src/main/ControlApiService.ts`의 `waitForIdle`은 출력이 조용한 시간을 본다. 그 결과만으로 셸에서 다음 프로그램으로 넘어갔는지는 알 수 없다. 이번 회차는 기존 API의 의미를 유지한다.
- 트리거 — 새 세션 첫 입력 또는 `/wait` 계약을 다룰 때 시작 지연을 제어한 모의 프로그램으로 재현한다. 기존 대기 동작을 유지하면서 호출자가 프로그램의 준비 신호까지 기다릴 수 있는 방안을 검토한다. Escape 다음 첫 글자와 명령 전달 횟수를 검사한다.

### 데몬 재attach — 답 없는 호스트에 attach 를 끝없이 다시 묻는다
- Discovered: 2026-12-18 remote-exited-1218 독립 검증(PR #398).
- Evidence: `PtyDaemonClient.reattach` 는 `timeout` 이면 `hostMayStillRun()` 동안 10초마다 다시 묻고 상한이 없다. 로컬은 원래 같은 모양(`daemonAlive()` 동안), #398 이 원격도 같게 했다. 연결은 살아 있는데 호스트가 영영 답하지 않으면 그 pty 는 끝도 다시 붙음도 아닌 채 남는다.
- Why deferred: 늦음을 끝으로 읽던 결함(세션이 exited 로 보이고 키가 보이지 않게 감)이 더 컸다. 상한을 두면 그때 무엇을 보일지(「Lost track」 줄 + Enter) 정해야 한다.
- Trigger: 재attach 가 몇 분씩 멈춘 채 화면이 안 움직였다는 제보, 또는 호스트 daemon.log 에 같은 id 의 attach 가 계속 쌓임.
- Fix direction: 몇 번(예 6번·1분) 뒤 원격은 `recheckRemote` 와 같은 줄을 띄우고 Enter 에 맡기기, 로컬은 지금대로.
- Owner: 없음

### 폰 작업 줄의 「실행 중 카드 + 출력 보기」 (2026-12-17 mobile-ux-1217 M4 남은 것)

- 근거: 리뷰 페이지 `~/Downloads/_batches/mobile-ux-1217/review-muse/data.html` M4. 밝은 화면에서 작업 줄은 흰 카드·40px 줄로 바꿨지만(CSS), 목업의 「테스트 실행 중 · 38/41 · 출력 보기」 한 장 카드와 바꾼 파일 목록 카드는 `WorkBlock` 구조를 폰에서만 다르게 그려야 해서 안 했다.
- 트리거: 사람이 폰에서 작업 줄이 길어 못 읽겠다고 할 때.

### 시험 — T149 탭 단축키(분할)가 가끔 실패
- Discovered: 2026-12-23 fb-round-1223 features2 — `t149-session-tabs.spec.ts:647`, 분할에서 ⌘⇧W 뒤 남아야 할 칸이 아니라 닫혀야 할 칸이 남는다(기대 s-2 · 받음 s-1).
- Evidence: june 에서 `--repeat-each=15` 두 번, 제품 코드가 서로 안 겹치는 두 브랜치에서 똑같이 2/15. main 만으로는 안 돌려 봤다. 시험 경쟁인지 분할의 활성 칸이 늦게 바뀌는 결함인지 모른다.
- Why deferred: 이번 두 기능과 무관.
- Trigger: 분할·탭 단축키를 고칠 때, 또는 CI 가 이 시험으로 빨개질 때.
- Fix direction: 키를 누르기 직전 시험이 읽은 포커스 칸(`focused`)과 App 의 `activeSplitIndex` 를 같이 찍어 어느 쪽이 늦는지 가른다.
- Owner: 없음

### 폰 ↔ Mac 격차 — 「Send to agent…」가 폰에 없음 (Mac 짝: 6b9dff6e)
- Discovered: 2026-12-23 fb-round-1223 — Mac 세션 메뉴에 받을 세션·글·빠른 답을 골라 보내는 창이 생겼다.
- Evidence: 폰 줄 메뉴(`phone/SessionRowMenu.tsx`)에는 「Copy for agent」도 「Send to agent…」도 없다.
- Why deferred: 제보는 Mac 우클릭이었다. 폰은 작은 화면이라 창 모양을 따로 정해야 한다.
- Trigger: 폰에서 세션을 다른 에이전트에게 넘기고 싶다는 요청.
- Fix direction: `/api/phone/chat/<id>/mentions` 가 이미 같은 목록을 준다. 정보 줄은 main 이 만들고 가린 뒤 보낸다. 보내기는 폰 Chat 보내기 길, drive 기기만.
- Owner: 없음

### 폰 ↔ Mac 격차 — 답에 나온 HTML 문서를 폰 Chat 안에 그리기 (Mac 짝: 65d6475e, 결정 0013 「In the chat」)

- 관찰 (2026-12-23) — Mac Chat 은 Settings › Chat 「Show documents in the chat」를 켜면 문서를 답 아래에 그린다. 폰은 링크 그대로다: `phoneChatTransport` 에 `openDocument` 가 없어 카드가 안 뜬다. 폰 문서 칸은 기기마다 토큰 8개(0011)이고, 스크롤되는 Chat 안의 칸이 손가락 스크롤을 가져간다.
- 트리거 — Mac 에서 써 보고 폰에서도 원할 때. 0011 의 토큰 수·한 번에 뜨는 칸 수(1~2)·접힌 칸만 그릴지를 같이 정한다.

### 폰 ↔ Mac 격차 — 다른 맥 봇 세션의 사진 (Mac 짝: 55b297f1, 결정 0027 「A bot's shown name and picture」)

- 관찰 (2026-12-23) — 폰 목록의 다른 맥 봇 세션은 보여 줄 이름만 따라오고 사진 자리는 예전 아이콘이다(`/api/phone/bots/<name>/picture` 는 그 맥 자기 봇만).
- 트리거 — 다른 맥 봇이 폰 Bots 묶음에 들어올 때(아래 항목) 같이.

### 폰 ↔ Mac 격차 — 다른 맥의 봇이 폰 Bots 묶음에 없음 (Mac 짝: 결정 0027 「Bots on another Mac」)
- Discovered: 2026-12-20 #415(폰 봇)를 main 에 합치며 — main 의 remote-bots-1219 가 Mac Bots 구역에 다른 맥 봇 줄(호스트 표지·누르면 그 맥에서 열어 3b 세션 Chat)을 더했다.
- Evidence: 폰 Bots 묶음(`phone/PhoneBotsGroup.tsx`)은 이 맥 `BotService` 봇만 그린다 — `RemoteBots` 목록을 안 읽고, 3b 세션의 봇 표지(`useRemoteBotOf` 짝)도 폰 목록에 없다.
- Why deferred: #415 범위는 이 맥 봇(결정 0009 고침 2026-12-18). 원격 봇 열기는 그 맥 `POST /v1/bots/:name/open` 을 부르는 길이라 0009 를 또 넓힌다.
- Trigger: 폰에서 다른 맥 봇을 보거나 깨우고 싶다는 요청.
- Fix direction: `/api/phone/sessions` 에 `RemoteBots` 마지막 목록(호스트 표지)을 싣고, 누름은 Mac `open-remote-bot` 과 같은 길 — 0009 에 한 줄 더 고친 뒤.

### 폰 ↔ Mac 격차 — 폰 Bots (Mac 짝: 사이드바 Bots 구역, 결정 0027)
- Discovered: 2026-12-17 bots PR 3 — Mac 에 앱 탭 `app:bots`(Needs you 묶음·봇 카드·Wake…·New bot…)가 생겼다. 2026-12-18 PR 6 에 탭은 사이드바 Bots 구역(봇 줄·세션·앰버 수·우클릭 메뉴)으로 옮겼다.
- Evidence: 폰 ☰ 서랍에는 Board·Dock·Usage 만 있다. 봇 needs_you 일감은 폰에서 답할 길이 없다(체크리스트도 폰에 없다).
- Why deferred: PR 3 범위는 Mac 탭. 바깥 창구(폰)는 사람 결정으로 백로그(2026-12-17 대화 6턴).
- Trigger: 폰에서 봇 질문에 답하고 싶다는 요청.
- 2026-12-20: Mac 사이드바에 봇 일감 목록이 생겼다(결정 0027 「A bot's items list」 — 수를 누르면 Needs you·빠른 답·Up next·Recently done, 다른 맥 봇도 그 맥에서 읽고 답함). 폰엔 아직 없다.
- 2026-12-22 bots-screen-1222: Mac 에 봇 하나의 상세 화면(`app:bots` — MEMORY·SOUL·명령 편집, 그 봇의 Autocron, 다른 맥 봇 포함)이 생겼다(결정 0027 「A bot's detail is a tab」). 그 봇을 깨우는 웹훅 목록과 Settings › Bots(결정 0031)도 Mac 에만 있다. 폰엔 없다 — 폰이 봇 파일을 읽고 고치는 것은 결정 0009·0010 범위를 넓히는 일이라 먼저 컨펌.
- Fix direction: 폰 목록에 Mac 사이드바처럼 Bots 묶음(봇 줄·그 세션·일감 수), 수를 누르면 Mac 과 같은 일감 목록(`src/shared/botItems.ts` `botItemSections` 그대로) — 답은 drive 기기만, 새 폰 경로(`POST /api/phone/checklist/answer`, 다른 맥 봇이면 main `RemoteBots.answer`) — 결정 0009 고침이 필요하니 먼저 컨펌.
- Owner: 없음

### 폰 — 봇 세션 표지·봇 깨우기 (Mac 짝: 봇 계획 PR 2, 결정 0027)
- Discovered: 2026-12-17 bots PR 2 — Mac 사이드바 줄에 `data-session-bot` 표지와 우클릭 「Bot ▸」가 생겼다.
- Evidence: 폰 목록(`phone/SessionList.tsx`·`sessionListLines.ts`)은 따로 그려 `TerminalSession.bot` 을 안 본다. 폰에는 봇을 깨우는 길도 없다(Control API 만).
- Why deferred: PR 2 범위는 Mac 의 봇·깨우기. 바깥 창구(폰·슬랙)는 사람 결정으로 백로그(2026-12-17 대화 6턴).
- Trigger: 봇을 폰에서 보거나 깨우고 싶다는 요청, 또는 Bots 탭(PR 3)을 폰에 옮길 때.
- Fix direction: `GET /api/phone/sessions` 줄에 `bot` 을 싣고 목록 줄에 같은 표지. 깨우기는 결정 0009 범위(drive 기기만)부터 정한다.
- 2026-12-18 PR 7(봇 = 한 줄 대화): Mac 의 「Bot ▸」 는 없어졌고(봇 세션은 앱이 봇 집에서만 연다) 봇 줄 누름이 그 세션 Chat 이 된다. 폰 Chat 은 같은 `ConversationService` 라 새 대화의 첫 말 프리앰블·「Sent with the bot preamble」 표지는 따라온다 — 폰 목록의 봇 표지와 잠든 봇 열기(`POST /v1/bots/:name/open` 의 폰 짝)만 남았다.
- 2026-12-18 bots-list-1218: Mac 사이드바 Bots 구역이 All sessions(List·Tree)에도 생겼다(결정 0027 고침, T660) — 폰 목록의 List·Tree 짝도 이 구역을 받을 자리다.
- 2026-12-19 remote-bots-1219: Mac Bots 구역에 다른 맥(Remote hosts)의 봇도 호스트 표지와 함께 뜨고 누르면 그 맥에서 열어 3b 세션 Chat 으로 간다(결정 0027 「Bots on another Mac」, T690·T691) — 폰은 아직 이 맥 봇도 줄이 없다. 폰 짝을 만들 때 `GET /api/phone/sessions` 의 봇 표지는 원격 봇 세션(같은 id 의 3b 세션)도 덮어야 한다.
- Owner: 없음

### 원격 API — 30초 제한이 그 맥의 긴 `wait` 를 자른다
- Discovered: 2026-12-17 remote-api-forward-1217(PR 4) — 팀장 결정 「30초 그대로, 백로그 줄로만」.
- Evidence: `RemoteControlApi.ts` `REMOTE_API_TIMEOUT_MS` 가 토큰 읽기까지 합쳐 호출 하나에 30초. `/v1/sessions/:id/wait` 는 그 맥에서 최대 10분(`MAX_WAIT_MS`)이라 30초 넘는 대기는 이 맥이 `504 remote_timeout` 으로 끊는다(그 맥의 대기는 소켓이 닫혀 같이 끝남).
- Why deferred: 첫 쓰임(맥미니 Autocron 고치기)은 짧은 호출뿐이다.
- Trigger: 다른 맥 세션을 이 맥에서 `wait` 로 기다려야 하는 일이 처음 생길 때.
- Fix direction: `/wait` 일 때만 본문 `timeoutMs` + 10초(최대 10분)까지 늘린다. 그동안 ssh `-W` 자식이 하나 떠 있다.

### 앱이 SIGTERM 에 안 꺼진다 — 창만 닫히고 Control API 가 계속 답함
- Discovered: 2026-12-17 bots-talk-1217 B-2 케이스 시험(격리 앱 정리) — 증거 `~/Downloads/_verify/climanager/bots/261217184212/11-sigterm-probe.txt`.
- Evidence: main 판(989024c4)·봇 쌓기 판 둘 다, 셸 0·1개, 「Keep Sessions Across Restarts」 끔(기본, `src/main/index.ts:531`)이면 SIGTERM 뒤 10초에도 앱 pid 생존·`control-api.json` 남음. 스위치를 켜면 꺼지고 파일도 지워짐. 짐작: Chromium 이 SIGTERM 에 창만 닫고, macOS 에서 `window-all-closed`(`index.ts:5358`)가 quit 하지 않아 before-quit·will-quit 이 안 돈다.
- Why deferred: 봇 1차 범위 밖 · 사람 손 종료(⌘Q·트레이 Quit)는 정상.
- Trigger: `launchctl`·스크립트·업데이트 도구가 SIGTERM 으로 앱을 끄려다 남는 일, 또는 시험 정리에서 다시 걸릴 때.
- Fix direction: main 에서 `process.on('SIGTERM')` → `app.quit()`(종료 경로를 그대로 타게), 시험 하나(격리 앱 SIGTERM → pid 사라짐·발견 파일 지워짐).
- Owner: 없음

### 다른 맥 봇 — Folders 의 ⌘[ ] 가 숨긴 줄을 밟음 (2026-12-19)

- **Discovered**: remote-bots-1219 설계 검토.
- **Evidence**: Folders 보기는 다른 맥 봇의 3b 세션 줄을 그리지 않고 Bots 구역 줄로만 두지만(`Sidebar/index.tsx` `foldersDrawBotsOnly`), App 의 ⌘[ ] 순서(`withBotHomesAsRows`)는 여전히 그 세션을 그 워크스페이스 목록에 넣는다. (같은 PR 의 첫 판에 있던 「새 대화 첫 말에 프리앰블 없음」은 팀장 결정으로 그 PR 에서 고쳤다 — 그 맥 `wake` 로 보냄, 결정 0027.)
- **Why deferred**: 원격 봇 줄을 Bots 구역 한 칸으로 넣는 `botRowOfSession` 확장이 필요하다.
- **Trigger**: Folders 에서 ⌘[ ] 가 보이지 않는 세션으로 갔다는 제보.
- Owner: 없음

### 다른 맥 봇 — 리뷰(12-19)에서 남긴 셋

- **Discovered**: PR #420 독립 리뷰(팀장 a34daa55).
- **Evidence**: ① 사이드바가 닫혀 있으면(Bots 구역이 안 보이면) 원격 목록을 안 읽어 그 맥이 연 새 대화의 `preambleOwed` 를 모른다 — 이 맥 누름으로 연 것(`opened`)만 안다(`RemoteBots.owedPreamble`). ② 그 맥 `wake` 의 거절 `details`(입력칸 초안)가 이 맥 Chat 의 「Clear and send」 초안(`draft`)으로 안 온다 — 거절 글만(`RemoteBots.sendOwed`). ③ 느린 호스트 하나가 목록을 4초 붙잡는 동안 다른 호스트 결과도 그만큼 늦고(`list` 가 `Promise.all` 을 기다림), 한 번도 읽힌 적 없는 실패 호스트는 줄도 이유도 안 보인다(문제 줄은 목록이 있을 때만).
- **Why deferred**: 리뷰가 「막힘 없음」으로 남긴 항목 — 셋 다 기본 경로(사이드바를 연 채 깨어 있는 june 봇)를 막지 않는다.
- **Trigger**: 사이드바를 닫은 채 원격 새 봇에 첫 말을 보냈다는 제보 · 원격 봇에서 「Clear and send」가 안 뜬다는 제보 · 호스트가 둘 이상이고 하나가 자주 꺼질 때.
- Owner: 없음

### 봇 2차 — 바깥 창구 · 다른 봇 등록 · 봇 기억 동기화 · 봇마다 밤 정리
- Discovered: 2026-12-17 bots-talk-1217 대화(맥북 62e52157) — 봇 1차(체크리스트 일감 · Autocron 봇 대상 · Bots 탭 · 원격 API, 브랜치 feat/bot-items-1217 → feat/bot-wake-1217 → feat/bots-tab-1217 → feat/remote-api-forward-1217)에서 사람이 「이번엔 안 한다」로 뺀 넷.
- Evidence:
  1. 바깥 창구(슬랙·폰에서 봇과 대화): 지금 받는 길이 없다 — 회사 슬랙은 보내기만. Orca 는 Slack → Orca Cloud 보관 → 맥이 `/v1/connector/poll` 로 당겨 봇 턴 → 같은 스레드에 답(열린 포트 없음, `orca-ref` README 18-44 · `src/shared/connectors/`). 폰은 결정 0009 가 세션 만들기를 막는다.
  2. 다른 봇 등록: 봇 목록은 이 기계 봇 집 폴더(`<botsRoot>/<이름>/SOUL.md`)뿐이다. 다른 기계의 봇·다른 앱의 봇(Orca `bot-import`)을 들일 길이 없다.
  3. 봇 기억 동기화: 원본은 봇이 사는 기계(사람 12-17 「일단은 봇이 사는 곳을 원본으로, 동기화는 고민 중」). 맥북에서 맥미니 봇 기억은 원격 API(PR 4) 또는 ssh 로만 읽는다.
  4. 봇마다 밤 정리: 본부(`~/.climanager/chief`)는 `dream.mjs` 가 MEMORY 를 정리한다(Orca tidy-up 패턴). 봇 집 폴더엔 그런 정기 실행이 없다 — Autocron 봇 대상(PR 2)으로 걸 수는 있지만 시간 제한·조용히 끝내기(Orca `bot-background-run.ts` · BOT_QUIET_MARKER)가 없다.
- Why deferred: 사람 12-17 — 1차 목적은 CLI Manager 안에서 봇을 잘 쓰는 것. 동기화는 사람이 방향을 아직 고민 중.
- Trigger: (1) 슬랙·폰에서 봇에게 일을 맡기고 싶다는 요청 · (2) 두 번째 기계에 봇이 생길 때 · (3) 같은 봇을 두 기계에서 쓰게 될 때 · (4) 봇 MEMORY.md 가 200줄을 넘거나 낡은 줄이 눈에 띌 때.
- Fix direction: (1) 보내기만 먼저(봇이 정해진 채널에 보고), 받기는 중계 서버 없이 맥이 당기는 Orca 방식부터 검토 · (2) 원격 API(PR 4)의 `GET /v1/hosts/:host/api/v1/bots` 로 다른 기계 봇을 목록에 읽기만 · (3) 원본 하나 + 읽기 사본(쓰기는 원본 기계로 보냄) — 양방향 병합은 피한다 · (4) Autocron 봇 대상에 「시간 제한 · 할 일 없으면 조용히」 실행 종류를 더하고 dream.mjs 의 규칙을 봇 집 폴더로.
- Owner: 없음

### 봇 1차 앱 캡처에서 본 화면 결함 — 사이드바로 옮긴 PR 6 이 안 푸는 것
- Discovered: 2026-12-18 bots-talk-1217 앱 화면 캡처 68장(`_batches/bots-talk-1217/flow-report/app-shots/manifest.json` 의 note 42건, 워크트리 feat-bot-memory-tidy-1217 @2a53ac57). 사람이 캡처를 본 뒤 「봇을 Playground 처럼 사이드바에 · Playground 기본 끔」을 정했고(PR 6 feat/bots-sidebar-1217), 그 PR 은 Bots 탭이 없어지며 사라지는 것(390 폭·헤더 버튼·단축키·카드 Up next·카드 상태 두 말·빈 봇 워크스페이스 폴더)만 푼다.
- Evidence(manifest id · 남는 것):
  1. 오류 글 색이 폼마다 다름 — New bot 폼 이름 오류는 회색 안내 줄(`j1-form-bad-name`·`j1-form-taken`), 일감 담당 폼은 빨강(`j4-assign-bad`), Bots 폴더 설정은 오류인데 테두리 초록(`j8-invalid`).
  2. 앱 안에서 누른 답이 말풍선에 「Sent through the Control API」 표지로 흐리게 그려진다(`j2-preamble`·`j5-peek-arrived`) — 앱 IPC 가 `client: 'app'` 으로 Control API 입력 길을 타서 API 입력 기록(`ApiInputLog`)에 남는다.
  3. 세션을 전체 UUID 로 말하는 문구(`j3-in-use` — 「already has a session (<uuid>)」).
  4. 체크리스트 일감: 담당 지정 버튼이 마우스를 올려야 보임(`j4-hover`) · Bot 칸이 봇 목록이 아닌 빈 글 칸(`j4-assign-form`) · 상태·끝이란은 사람 화면에서 바꿀 칸이 없음(`j4-working`) · 빠른 답 뒤 「Sent」 없이 줄만 사라짐(`j5-quick-reply`) · 답 뒤 Working 으로 돌아가는데 깨웠다는 말이 없음(`j5-panel-after-quick`) · 답 textarea 가 안 늘어남(`j5-direct-typed`) · 답 칸 포커스에서 Esc 로 패널이 안 닫힘(`j5-bots-after`).
  5. Autocron: 빈 상태 안내에 봇 깨우기가 없음(`j6-autocron-empty`) · 새 작업 자리표시가 진한 글(`j6-new-job`) · tidy 실행 중 RUNS 에 진행 줄 없음(`j6-tidy-starting`) · 실패 이유가 API 호출자용 「pass force: true」이고 실패 줄에 Open session 이 없음(`j6-failed`) · 옛 실행 줄 Open session 이 같은 봇의 지금 세션 대신 닫힌 세션을 가리켜 막힘(`j6-open-closed`).
  6. 기억 정리: 결과(뺀 것·더한 것)가 실행 줄 숫자뿐(`j7-tidied`) · 거절 이유가 잘림(`j7-refused`) · Undo 뒤 「never tidied」로 보이고 직전 거절 줄도 사라짐(`j7-undone` — `botMemoryView` 가 undo 기록 뒤 마지막 정리를 못 찾는 것으로 보임) · Undo 알림이 몇 분 남음(`j5-bots-900`).
  7. 원격 봇(PR 4)은 화면이 없다 — clim/API 만(`j9-remote-hosts`).
- Why deferred: 사람 12-18 지시 「캡처 발견 42개 전부는 안 함 — 사이드바로 옮기며 풀릴 것만」.
- Trigger: 봇 2차를 시작할 때, 또는 위 화면을 다시 만질 때 그 줄부터.
- Fix direction: 1 은 폼 오류 한 꼴(빨강 글 + 칸 테두리)로 · 2 는 앱 IPC 입력을 API 입력 기록에서 빼거나 `via` 를 「app」으로 · 3 은 세션 이름 + 앞 8자 · 6 의 never tidied 는 `log.jsonl` 의 undo 줄 다음 마지막 적용을 읽게(T600 유닛에 한 줄).
- Owner: 없음

### 폰 — 다른 세션 알림(droplet)이 Chat 첫 줄을 6초 덮는다
- Discovered: 2026-12-17 mobile-ux-1217 — T498 캡처 `before-02-chat-bottom`·`-03-chat-top`·`-15-offline`.
- Evidence: `phone-droplet` 이 머리 바로 아래 위에 떠(오버레이) 대화 맨 위 말풍선·끊김 띠를 `DROPLET_HOLD_MS`(6초) 동안 가린다. 누르면 그 세션으로, ✕ 로 닫힌다.
- Why deferred: 6초 뒤 사라지고 ✕ 가 있다. 이번 범위(답하기·끊김 표시)와 다른 자리 문제.
- Trigger: 「알림이 글을 가린다」 제보 한 건, 또는 끊김 띠가 알림에 가려 놓친 일.
- Fix direction: 알림을 머리 아래 흐름에 넣어(내용을 밀어 내림) 덮지 않거나, 끊김 띠가 있을 때는 알림을 그 아래에 둔다. 390 캡처로 전후.
- Owner: 없음

### 폰 — Terminal 보기가 Mac 크기로 줄어 위쪽이 비고 글자가 작다
- Discovered: 2026-12-17 mobile-ux-1217 — T498 `before-10-terminal`(103×41)·`-11-shell`(112×41).
- Evidence: 폭 맞춤이라 글자가 약 7px, 41줄 중 쓴 줄은 아래 몇 줄인데 위 2/3 가 빈 칸으로 남는다. 결정 0009 가 폰의 터미널 크기 바꾸기를 막아 다시 그릴 수 없다.
- Why deferred: 크기는 결정 0009 몫. 읽기는 Chat 과 `phone-terminal-fit`(가로 밀기)·확대로 한다.
- Trigger: 폰 Terminal 을 읽기 어렵다는 제보, 또는 0009 를 다시 볼 때.
- Fix direction: 빈 위쪽을 접고(마지막 내용 줄까지만 높이) 셸 세션은 확대 모드를 기본으로. 크기 자체는 결정부터.
- Owner: 없음

### Control API — 작업 세션을 연 팀장과 Tree에 표시할 부모를 구분
- Discovered: 2026-12-17 Chat 피드백을 대화 세션에서 팀장에게 맡김. 작업 세션 6개가 요청 대화와 같은 깊이에 놓여 대화 아래에서는 보이지 않았다.
- Evidence: `src/main/ControlApiService.ts`의 세션 생성은 `X-Caller-Session`으로 연 쪽을 기록한다. 결정 0020에 따라 입력·조회는 관계를 만들지 않는다. 지금은 생성 뒤 `POST /v1/sessions/:id/relations`로 부모를 추가하고 자식 쪽을 다시 읽어야 한다. 중간에 실패하면 세션만 열릴 수 있다. 호출자 환경변수가 없는 Codex에서는 대화 ID로 앱 세션을 찾을 방법도 필요하다.
- Why deferred: 사용자 요청으로 이번에는 로컬 스킬에서 기존 관계 API를 사용하고 앱 API 변경은 보류한다.
- Trigger: 다음 Control API 세션 생성·관계 계약 변경 또는 위임 도중 연결이 누락되는 사례가 다시 발생할 때.
- Fix direction: REST와 MCP에서 선택적으로 표시 부모를 받아 생성과 연결을 함께 처리하고, 실제 생성자와 Tree 부모를 구분해 반환한다. 부모 생략 시 기존 동작을 유지한다. 없는 부모·순환·사용자가 제거한 관계·응답 유실 후 재시도에 대해 잘못된 연결과 중복 생성이 없는지 시험한다. 대화 ID로 세션을 찾는 읽기 경로는 단일 일치만 허용하고 연결 표시나 관계를 바꾸지 않는다.
- Owner: 없음

### Browser 탭 다음 조각 — 링크 연결·다운로드·탭 저장·폰
- Discovered: 2026-12-15 Browser 탭 1차(결정 0026)를 만들며 범위 밖으로 둔 것.
- Evidence: 터미널·Chat 의 http 링크는 여전히 기본 브라우저(`shell.openExternal`)로 간다 · 다운로드는 Electron 기본 저장 창(`will-download` 처리 없음 — `browserSetup.ts`) · 탭 목록은 메모리만(`BrowserService`, 재시작하면 없음 — 쿠키는 파티션에 남음) · 탭 태그는 API(`/tags`)로만 바뀌고 사람이 고치는 칸이 없다 · 폰엔 Browser 가 없고 원격 Chat 파일은 폰에서 글 그대로(`phoneChatTransport` 에 `fetchRemoteFile` 없음).
- Why deferred: 1차는 「앱 안에서 보고·에이전트가 쓰고·세션에 넘긴다」만. 링크를 가로채면 지금 습관(⌘-클릭 = 바깥 브라우저)이 바뀐다 — 사람이 정할 것.
- Trigger: 사람이 Browser 탭을 써 보고 링크를 앱 안으로 열고 싶다고 할 때 · 다운로드가 필요한 사이트를 열 때 · 재시작 뒤 탭이 사라져 불편하다는 말이 나올 때.
- Orca 에서 아직 안 옮긴 것(12-15 CDP 2회차): 스크린캐스트(폰·원격 보기) · 에이전트 포인터 표시 · 다른 사이트 iframe 입력 길 · 사람 입력 보호(에이전트가 치는 동안 사람 키 막기) · 페이지 명령 줄 세우기(한 페이지 명령을 하나씩) — 근거 `~/Downloads/opensource/orca/src/main/browser/cdp/`.
- UX 리뷰(12-16, 별도 세션)에서 안 한 것: 원격 파일 미리보기 머리가 앱 사본 경로(`remote-files/<세션>/…`)를 보인다 — 호스트 경로를 보이려면 `ChatTransport.openFile` 에 보일 이름을 넘겨야 해 폰까지 닿음 · Pick 시트에 잡은 요소 썸네일(렌더러 CSP 가 `file:` 그림을 막음 — data URL 로 넘겨야) · 로딩은 2px 막대뿐(진행률 없음).
- 독립 리뷰(12-15, CLI Manager 별도 세션 둘)가 남긴 것 — 고친 것은 커밋에, 아래는 아직: 시험이 없는 약속(탭 20개 `too_many_tabs` · `stale_ref` · `bad_url` 코드 · `press`·`activate` · `/json/list` · MCP `browser_*` 도구 · 에이전트 탭의 팝업 → 탭 · 15초 붙기 대기 · 잡힌 탭이 뒤에서 opacity 0 으로 그려짐 · 날 CDP 로 친 글자(`Input.insertText`)) · 하위 프레임 이동은 `will-navigate` 가 안 본다(`will-frame-navigate` 없음 — Chromium 이 file:·앱 스킴은 막음) · T486 의 ssh ControlPath 가 실제 앱과 같은 `/tmp/climanager-ssh-<uid>`(가짜 ssh 라 무해) · T485 「실제 Chrome 안 읽음」은 Chrome 이 깔린 맥에서만 뜻이 있다.
- PR #390 독립 보안 리뷰(12-17, 팀장 a34daa55 판정 「낮은 항목은 백로그」 — 전문 맥북 `~/Downloads/_batches/inapp-browser-1215/review/independent-diff-review-390.md`): ① 팝업 가드가 늦음 — `setWindowOpenHandler`·`will-navigate` 가 guest 의 attach 보고(dom-ready) 뒤에 붙어, 그 사이 `window.open` 이면 주소창 없는 창이 뜰 수 있다(고칠 곳: `web-contents-created` 에서 `getType()==='webview'` 일 때 바로) · ② 홀드 주인은 `X-Caller-Session` 헤더라 인증이 아니다(다른 세션 id 를 대면 홀드를 넘겨받음) · 사람이 연 탭도 아무 세션이 닫을 수 있고 20개 한도로 사람의 + 를 막을 수 있다 · ③ `browser-shots`·`browser-picks` PNG 와 `remote-files` 사본을 지우는 곳이 없다(기한 정리) · ④ 픽 초안의 `url`·`selector` 길이 제한 없음(`text` 만 80자) · ⑤ 쿠키 가져오기가 프로필 `Cookies` DB 를 통째로 tmp 에 복사(크래시 땐 남음, `-wal` 만 복사·`-shm` 없음) · ⑥ 문서 어긋남 — 이 항목 위 줄과 `AGENTS.md` 의 「에이전트는 자기 탭만」·단일 `app:browser` 서술이 결정 0026(아무 세션이 아무 탭, 페이지마다 탭)과 다름.
- Fix direction: 링크 — 설정 「Open web links in the Browser tab」(기본 끔) · 다운로드 — `will-download` 로 `~/Downloads` 에 저장하고 탭 줄에 알림 · 탭 저장 — 주소·연 쪽·세션·태그만(쿠키는 이미 파티션) · 태그 — 탭 우클릭 「Edit Tags…」(세션 태그 창 재사용) · 폰 원격 파일 — 0010 의 보기 전용 규칙 뒤에서 `fetchRemoteFile`.
- Owner: 없음

### 안드로이드 화면을 앱 안에서 보기·조작 (scrcpy)
- Discovered: 2026-12-15 standup 메모 19b30c3f 「브라우저, 안드로이드 등을 앱 내에서 보고 싶음」 기획. 사람 결정(같은 날): 「안드로이드는 백로그」.
- Evidence: Orca(stablyai/orca @04039cd, MIT)는 scrcpy-server 2.4 를 adb 로 올리고 H.264 를 WebCodecs `VideoDecoder` 로 그린다 · ws-scrcpy·Tango(MIT)도 같은 길. 기획 페이지 `~/Downloads/_batches/inapp-browser-1215/eli5-inapp-browser.html`.
- Why deferred: 웹 페이지가 먼저(사람 결정). adb·scrcpy-server 배포(라이선스 Apache-2.0, 바이너리 동봉)와 기기 권한을 따로 정해야 한다.
- Trigger: 사람이 안드로이드 미러를 시작하자고 할 때 · Expo/RN 저장소 QA 를 앱 안에서 하고 싶다는 말이 다시 나올 때.
- Fix direction: 앱 탭 `app:android` 하나 · adb 는 사람 PATH 의 것(로그인 셸) · scrcpy-server 는 받은 판 고정 · 그림은 WebCodecs · 에이전트는 Browser 와 같은 소유 규칙(자기가 연 기기 칸만) · Pick 은 Browser 의 시트 재사용. 결정 기록 먼저.
- Owner: 없음

### Control API — 인박스 밖의 경로와 도구는 모르는 필드를 조용히 버린다
- Discovered: 2026-12-17 qa-1217 갈래 A(인박스에서), 2026-12-24 PR #532 리뷰에서 나머지를 확인.
- Evidence: `POST /v1/inbox` 와 MCP `inbox_notify` 는 이제 모르는 이름을 거절한다. `POST /v1/sessions` · `POST /v1/checklists` 와 다른 MCP 도구는 아무 말 없이 버린다.
- Why deferred: 경로마다 받는 필드 목록을 세야 하고, 옛 clim·다른 맥이 보내는 칸을 하나라도 빠뜨리면 되던 요청이 막힌다.
- Trigger: 잘못된 이름으로 보낸 값이 사라진 사례 한 건, 또는 Control API 본문 검사를 손볼 때.
- Fix direction: 경로마다 받는 필드 목록을 두고 `rejectUnknownFields`(ControlApiServer) · `refuseUnknown`(controlApiMcp)을 쓴다. 옛 판이 보내는 칸은 받는 것으로 적는다.
- Owner: 없음

### `record-claude.cjs` 로 메뉴를 한 키씩 밟을 수 없다
- Discovered: 2026-12-16 fb-1216 — 2.1.348 질문 화면을 녹화하려다 단계마다 Enter 가 두 번 가서(프롬프트 칸이 붙여넣기로 먹는 경우 대비) 질문이 바로 넘어갔다. 세션 스크래치패드에 따로 짠 node-pty 드라이버로 찍었다.
- Why deferred: 이번엔 한 번 쓰고 버리는 드라이버로 충분했다. 다음 판 화면 녹화가 또 필요하면 같은 걸 다시 짠다.
- Trigger: Claude Code 판이 바뀌어 질문·권한 화면을 다시 녹화할 일.
- Fix direction: `record-claude.cjs` 에 `--keys "mark:q1;key:down;text:…;key:enter;mark:after"` 같은 단계와 표식마다 화면 덤프(`@xterm/headless`)를 더한다. `docs/integrations/AGENTS.md` 「question screens change between versions」가 가리킨다.
- Owner: 없음

### T408 QA-05 — 데몬 셸의 첫 입력을 10초 안에 못 보는 회차가 있다
- Discovered: 2026-12-16 api-restart-1216(PR #381) 회귀 실행.
- Evidence: `pnpm exec playwright test tests/terminal/t408-pty-daemon-revert.spec.ts tests/terminal/t421-*.spec.ts --workers=1` 첫 회차에서 T408 이 75행 `expect.poll(() => fs.existsSync(pidFile) && fs.existsSync(tick), { timeout: 10_000 })` 로 실패(Received false) — 터미널 호스트를 건드리기 **전**, `activateSession` 뒤 데몬 셸에 친 첫 `echo $$ > pid; (… date > tick …) &` 가 10초 안에 파일을 못 남겼다. 같은 스펙만 다시 2회는 2/2 통과(9.2s · 8.3s). 그 PR 의 변경(`writeInput` host-lost 분기)은 이 단계에서 타지 않는다. 그때 다른 세션들이 함께 돌았다(load 약 7~10).
- Why deferred: 한 번뿐이고 재현이 안 됐다. 원인이 셸이 늦게 뜬 것인지(키가 셸 프롬프트 전에 감) 시험의 대기인지 아직 모른다.
- Trigger: 같은 75행 실패가 한 번 더 — pre-push·CI·회귀 어디서든.
- Fix direction: `writeToTerminal` 전에 데몬 셸 프롬프트(또는 `termText` 에 첫 출력)를 기다리게 하고, 실패하면 그 터미널의 `termText` 를 남긴다. T405 7 도 같은 모양이다.
- Owner: 없음

### 설정 API(`/v1/settings`)에서 아직 막아 둔 키 — 하나씩 열지 정한다
- Discovered: 2026-12-16 — 사람 규칙 「Settings 에서 바꿀 수 있는 것은 API 로도」(팀장 a34daa55)를 `feat/settings-api-1216` 이 지었다: `GET`/`PATCH /v1/settings`·MCP `get_settings`·`update_settings`, 키 표 `src/main/settingsApi.ts`(T488·T489). 연결 쪽(Keep Sessions Across Restarts·포트 넷·Git 둘·Loop·상태 명령 둘)과 표시 설정 대부분·`feedbackEmail` 은 열렸다. 규칙은 루트 AGENTS.md 「AI Control API Invariants」 8 로 옮겼다.
- 남은 줄(지금 `locked`, 이유는 `GET /v1/settings` `keys`):
  - `agentHooks` — 사람 설정 파일(`~/.claude/settings.json`·`~/.codex/config.toml`)을 고친다(0002). 사람: 「일단 백로그」(12-16). 열려면 설치 결과(`HookInstallState`)를 답에 싣고 실패를 숨기지 않을 것.
  - `hooks`(Session Monitoring 화면 추측) — 사람이 훅과 같이 백로그로 둠(12-16). 파일은 안 고친다 — 여는 비용은 객체 검사 하나.
  - `phone` — 밖으로 듣는 서버를 켠다(0009). 사람: 「일단 백로그」. 열려면 0009 를 먼저 고친다.
  - `controlApi.enabled`·`controlApi.port` — API 가 자기를 끄거나 옮긴다. 열 계획 없음(`aiFolderName` 은 열림).
  - `chat` 의 나머지(보내기 키·마지막 말 고정·앱에서 파일 열기·작업 접기·다른 세션 말·받아쓰기 기록 둘) — 빠른 답 셋과 `keyboard` 는 2026-12-23 에 열었다(T990·T991). 받아쓰기 기록은 사람이 정할 것(0012), 나머지는 검사만 쓰면 된다.
- 읽기만(사람이 Settings 에서 고르는 값이 아님): `github`(git config 확인 결과) · `theme`(Dark 뿐) · `fontFamily` · `notifications` · `portActionLogs` · `hasCompletedOnboarding`.
- Trigger: 위 키를 API 로 바꿔야 하는 일이 생길 때(맥미니를 화면 없이 설정할 때 등), 또는 사람이 막음 목록을 바꿀 때.

### 실행 중인 세션을 다른 맥으로 옮기기·되가져오기 (세션 우클릭 「Move to <host>…」/「Bring back to this Mac」)
- Discovered: 2026-12-13 night-1213 이어받기 — 사람 요청 「작업 중 빠르게 맥미니로 보내고 가져올 수 있어야 한다」. 앱보다 먼저 개인 스킬 `mac-handoff`(스킬 저장소 `mac-handoff/scripts/handoff.mjs`)로 만들었고, 사람이 그걸 써 본 뒤 앱에 넣을지 정하기로 함(12-14).
- Evidence: 스킬 실측 17건 — 워크트리+미커밋(스테이지·삭제·미추적·바이너리·한글 경로) git 스냅샷 + 번들 + 대화 jsonl 홈 경로 고쳐 쓰기 → 맥미니 `claude --resume` 이 같은 id 로 이어 씀, 되가져온 맥북 resume 이 양쪽 턴을 다 앎. 받는 쪽 더러움·갈라짐·대화 충돌은 아무것도 안 바꾸고 거부. 결과표는 스킬 `mac-handoff/references/test-results.md`.
- Design: 초안 결정 0025 — PR #364(브랜치 `docs/0025-move-session-between-macs-n1213`, 닫힘 · 머지 안 함). 단계: 유휴 확인 → 스냅샷 → 번들(받는 쪽이 가진 커밋 제외) → 경로 매핑 → 대화 복사 → 0024 로 그 맥에 resume 세션 → 원래 세션 닫기.
- 함께 본 것(12-14 실측): 맥미니 Claude 는 키체인 로그인이 비어 있고 셋업 토큰(`~/.config/climanager-tokens/token-*`, 0021)으로 돈다. 그때는 `ControlApiService` 가 `via !== 'daemon'` 일 때만 토큰을 넣어 0024 데몬 세션의 `claude` 가 「Login expired」였다 — v1.51 PR #365(T471·T472)부터 데몬 세션도 호스트 항목의 계정으로 뜬다. 옮기기를 앱에 넣을 때는 그 길(`remoteDaemonAccountShell`)을 쓰면 된다(스킬은 토큰 파일을 명령 앞에 붙여 우회). 호스트 앱이 **스스로 연** 세션은 v1.52.0(PR #371)부터 Settings › Agents 「Claude account on this Mac」으로 토큰을 읽는다.
- Trigger: 사람이 스킬을 써 보고 「앱에 넣자」고 할 때, 또는 스킬을 주 2회 넘게 쓰게 될 때.

### 문서 칸(`climanager-doc:`)에서도 앱 단축키 — 플러그인 프레임과 같은 규칙으로
- Discovered: 2026-12-12 fb-1212 147a14f2(플러그인 프레임 단축키, PR #357) 작업 중. 팀장 결정: 이번 릴리즈엔 안 넣음.
- Evidence: T468 「document pane (measured)」 — 문서 분할 칸 포커스(`focusedFrame` = `climanager-doc:`)에서 ⌘B·⌘4 를 main `before-input-event` 가 안 막고 아무것도 안 넘긴다(고치기 전후 같음). 문서 칸도 OOPIF 라 렌더러가 그 키를 못 받는다.
- Fix direction: `src/main/index.ts` `pluginFrameFocused` 의 스킴 판정에 문서 스킴을 더해 `sendPluginFrameShortcut` 을 태우고, ⌘W 경로(`plugin-frame-close-key` → 렌더러 `pluginFrameCloseRef` 는 플러그인 탭·칸만 닫음 · 메뉴 Close)를 문서 칸·미리보기 창에서 어떻게 할지 검토. T468 측정 단언을 뒤집어 회귀로.
- Trigger: 문서 칸에서 단축키가 안 된다는 제보, 또는 다음 키 작업.

### 세션이 `forget` 을 안 거치고 사라지는 자동 정리 둘 — 관계를 잇지도, 탭·인박스를 지우지도 않는다
- Discovered: 2026-12-12 fb-1212 39d95d19(닫힌 세션의 아래를 위로 잇기) 리뷰 중 — 닫는 길을 거꾸로(세션을 저장소에서 빼는 곳) 훑었다.
- Evidence:
  1. `src/main/index.ts` `syncWorktreeWorkspaces` — git 에서 사라진 워크트리의 워크스페이스를 `nextWorkspaces` 에서 빼고 `store.set` 만 한다(그 안 세션에 `controlApiService.forgetSession` 없음).
  2. 같은 파일 Home 워크스페이스 처리 — Settings 「Home Workspace」를 끄면 `workspaces.filter(w => !w.isHome)` 로 Home 과 그 세션을 빼고 `store.set` 만 한다.
  3. 두 길 모두 관계는 다음 시작의 `SessionRelations.prune` 이 지우고(잇지 않음), 탭·인박스·스크롤백·최근 본 목록도 그때까지 남는다. 사용자가 「닫는」 길(Delete·⌘W·API·폰·End All·워크스페이스 삭제)은 전부 `forget` 을 탄다.
- Trigger: 워크트리를 앱 밖에서 지운 뒤 Tree 가 끊겼다는 제보, 또는 Home 끄기 뒤 남은 탭·인박스 제보.

### 백그라운드 에이전트가 도는 동안 Control API 상태가 계속 busy — `clim wait` 가 안 돌아옴
- Discovered: 2026-12-12 fb-1212 973275a9 조사(실제 claude 2.1.345 녹화 `tests/terminal/fixtures/claude-345/background-wait.jsonl.gz`).
- Evidence: 메인 턴이 끝난 `✻ Waiting for 1 background agent to finish` 동안 입력 상자 아래 에이전트 패널 타이머·OSC 제목이 매초 출력된다(녹화 12–21.5초 최대 간격 890ms). `ControlApiService.stateOf` 는 `recentOutput`(1.5초) 이면 busy 라 그동안 계속 busy, idle 을 기다리는 `wait` 가 백그라운드 에이전트가 끝날 때까지 안 돌아온다. Claude 는 그때 입력을 바로 받는다(같은 녹화 21.8초에 친 말 → 25초 답).
- 고친 것과 다른 점: Chat 대기열은 이번에 「상자까지의 화면 변화」로 쟀다(T452). API 의 busy 는 다른 계약(`wait` 의 뜻)이라 손대지 않았다.
- Trigger: 총괄·팀장이 백그라운드 에이전트를 쓰는 세션에 `wait` 를 걸어 안 돌아올 때, 또는 API 상태 계약을 다시 볼 때.

### agy 의 작업 패널이 입력칸 글로 읽혀 Chat 보내기가 막힘
- Discovered: 2026-12-12 fb-1212 9ac97de0 녹화(agy 1.5.29, `tests/terminal/fixtures/agy/agy-1.5.29-queued-task.txt`).
- Evidence: 백그라운드 작업이 있으면 agy 가 입력 상자 아래에 `● [01:02:55] sleep 45 running` 줄과 규칙선 하나를 더 그린다. `TerminalMirror.inputBox` 는 마지막 두 선 사이를 상자로 읽어 `typed: "● [01:02:55] sleep 45 running"` 을 낸다(실측) — Chat 보내기·대기열이 「입력칸에 글이 있다」로 거절될 수 있다.
- Trigger: agy 세션 Chat 보내기가 작업이 도는 동안 input_busy 로 막힌다는 제보, 또는 agy 입력 읽기를 손볼 때.

### 옛 상태 배지(Session Monitoring)는 Esc 로 멈춘 턴을 30분 Running 으로 둔다
- Discovered: 2026-12-12 fb-1212 20e528d0.
- Evidence: Claude 는 중단된 턴에 Stop 훅을 안 부른다(2.1.345 실측). 이번 고침은 화면을 읽는 곳(`hookSaysRunning` — 점·Board·Map·폰·System Monitor·API)만이고, `AgentStatusResolver` 의 hook `running` 은 다음 프롬프트나 `HOOK_AUTHORITY_MS`(30분)까지 남는다 — Settings › Sidebar 「Show Session Status」를 끈 사람의 옛 배지와 제보의 `agentStatus` 가 그 값이다.
- Trigger: 옛 배지 경로를 다시 손볼 때(또는 「Show Session Status」를 기본 켬으로 바꿀 때 이 항목은 닫는다).

### 폰 메모 읽기에서도 스킬 칠하기 (Mac 짝: fb-1212 a9d272f2)

- Why: Mac 메모 읽기 보기는 세션이 아는 `/스킬` 을 Chat 입력칸 색으로 칠한다(T457, `memoReadPieces`). 폰 `PhoneMemoPanel` 은 같은 글을 그냥 그린다.
- Evidence: `src/renderer/src/phone/PhoneMemoPanel.tsx` 는 `splitMemoLinks` 계열만 쓰고 명령 목록을 안 받는다 — 폰은 `GET /api/phone/chat/<id>/commands` 로 같은 목록을 받을 수 있다(T238).
- Trigger: 폰 메모를 다시 만질 때, 또는 사람이 폰에서도 원할 때.

### 메인서버 — 원격 세션을 호스트 데몬으로 (결정 0024, 조각 1·2·3a·4 됨)

- Why: 12-08 사람 결정 「맥미니에도 CLI manager 를 설치하고 … 둘다 데몬에서 관리」 · 「평소엔 맥북이고 맥미니인데, 이 순서는 설정에서」 · 12-09 「맥끼리 서로 다리 · 관계는 출처로 읽기만 · 조각 1~3 Preview 로 릴리즈」.
- 됨(`feat/main-server-1208`, T420·T421): 브리지 · 원격 데몬 세션 열기·이어받기·끝내기 · 호스트 「Sessions from other Macs」로 받아 보이기·놓기. v1.51: 원격 데몬 세션의 Claude 계정(PR #365, T471·T472) · ④ 폰 맥 순서 + 오프라인 페이지(PR #366, T469·T470).
- ⑤ 실기(12-14~15, 팀장 a34daa55 전달): 맥미니 1.51 업데이트 · 맥북이 연 데몬 세션이 맥미니에서 살아남음 · 계정 토큰 해시 일치까지 됨. 남은 것은 폰 실기 전환(맥북 끄고 폰이 맥미니로 넘어가는지)뿐.
- 됨(v1.52.0, 12-16): ③b(PR #370, T480·T481 — 각 맥이 `runsCliManager` 호스트의 자기 세션을 「<호스트>」 폴더에 읽기·입력, 끝내기·크기·shutdown 은 그 맥만 · 0024 보안 경계 절) · 이 맥 로컬 세션의 Claude 계정(PR #371, T482·T483 — Settings › Agents · `/v1/claude-account`) · aswap 문구 「on this Mac」(PR #368). `clim` 은 (다) 그대로 호스트 API 에 붙는다(12-15 사람 결정).
- 됨(12-23, 361e4b77): ③b 세션의 크기는 마지막에 본 맥 것이고 호스트 화면도 그 격자를 그린다(0024 「Whose size a session has」). 3a(다른 맥이 연 세션)의 호스트 화면은 그대로다.
- 남음: 이름 바꾸기 따라가기 · 관계 읽기만 그리기(`openedBy` 는 실림) · New session 창에서 CLI Manager 호스트에 tmux 「Session」 고르개 숨기기 · 폰 실기 전환 · `clim` 스킬에 `/v1/claude-account` 명령 · 사람 질문(③b 입력 허용 유지 · 폴더 이름 · #371 계정이 다시 뜬 옛 세션 셸에도 붙음 · 로컬 aswap 모드를 둘지).
- 같이 본 것(12-15): 「Follow aswap」을 호스트의 aswap 으로 읽을 수 있는 문구 둘(행 「Claude: follows aswap」·Remote hosts 도움말) — 제품 PR #368(`fix/aswap-wording-n1215`, 머지 대기 — 사람)로 「on this Mac」을 붙였다. 앱은 원래 **이 맥**의 aswap 을 읽는다(`remoteClaudeAccount.ts`); 맥미니엔 aswap 이 없다(12-15 실측 `command not found`, 팀장 전달) — 맥미니 항목은 「Mac mini · solhun」(One account)으로 새로 만들어 씀.
- 따로 열린 것: PR #322(`feat/remote-control-api-1206`, 12-06 · tmux 원격 세션(0018)용 맥북 API 역방향 터널, 머지 안 됨 · 시험 번호 T372·T373 이 main 과 겹침) — 이번 배치로 닫히지 않았다. CLI Manager 가 도는 호스트(0024)엔 쓰지 않는다(위 (다)).
- Trigger: 실기에서 크기·이름 어긋남이 보일 때. 폰 실기는 맥북을 끌 일이 있을 때.

### Autocron 을 다른 기계(맥미니)에서 돌리기 — 맥북이 꺼져 있어도 같은 목록으로
- Discovered: 2026-12-09 brand 세션의 사람 요청(「맥미니든 맥북이든 Anthropic 클라우드와 별개로 예약하고, CLI Manager(Autocron · `clim cron`)에서 관리·실행하고 싶다 — 맥미니가 직접 돌리되 지금 cron 목록을 공유」).
- Evidence:
  1. `docs/architecture/control-api.md` Autocron 절 「Not in this version: script/remote kinds, running on another machine when this Mac is off」 — cron 작업에 host 칸이 없다.
  2. 결정 0018 「Attach ④」 — 새 세션 › Where › host › Session 으로 호스트 tmux 세션에 붙기는 되지만 Control API·`clim` 에는 Attach 가 없다.
  3. 맥미니(12-09 실측): `/opt/homebrew/bin/tmux` 있음 · crontab 비어 있음 · CLI Manager.app v1.6.0 설치돼 있으나 꺼짐.
- Why deferred: 사람이 「일단 적립만, 구현은 승인 뒤」. 결정 0018 의 「호스트에 우리 것을 설치하지 않는다」를 고쳐야 하는 일이다.
- Trigger: 사람이 구현을 승인할 때 · 맥북이 꺼진 동안 돌아야 할 예약이 처음 생길 때.
- Fix direction(추천): Autocron 작업에 `host`·`remoteCwd` 칸. 저장·수정·멈춤·삭제 때 맥북 앱이 ssh 로 호스트의 launchd 예약(plist + 실행 스크립트)을 맞춘다 → 그 시각 호스트가 `tmux -L climanager new-session -d -s clim-cron-…` 로 에이전트를 띄우고 실행 기록을 호스트 파일에 남김 → 맥북 앱이 켜지면 그 기록을 읽어 Runs 에 보이고 「Open session」은 Attach 로 연다. 같이: Control API·`clim` 에 호스트 tmux 세션 Attach. 대안: 맥미니에서도 앱을 켜고 그 앱의 Autocron 을 맥북에서 원격 API 로 다룬다 — 목록이 두 앱으로 갈라지고 그 세션은 맥북에서 붙을 수 없지만, 사람이 12-17 「remote host 에 등록된건 할수 있도록」으로 이 길을 열었다(아래).
- 2026-12-17 원격 API(`feat/remote-api-forward-1217` — `/v1/hosts/:host/api/…` · MCP `host_api` · `clim --on <호스트>`, 결정 0005 고침)로 맥북에서 맥미니 앱의 Autocron 을 보고·만들고·고칠 수 있게 됨 — 남은 것: 맥미니 앱이 꺼져 있을 때(그때는 `409 remote_api_off`, 예약도 안 돎).
- 2026-12-23 다른 맥의 예약을 같은 목록에서 보고 고치기는 [결정 0034](decisions/0034-shared-work-has-one-owner-mac.md) 조각 3 으로 됐다(목록·멈춤·고치기·실행·만들기·세션 열기). 꺼진 맥 대신 돌리기는 거기서도 안 한다 — 이 항목에 남는 것.
- Owner: 없음

### 터미널 데몬 8차 후속에서 남긴 것 — 폰 터미널 다시 그리기 · 옛 프로토콜 데몬 세션 이어받기
- Discovered: 2026-12-07 pty-daemon-followup8-1207(브리프 #5 · QA-01).
- Evidence:
  1. gap·끊김 뒤 main 미러를 데몬 사본으로 채우고 열린 **Mac** 뷰는 `terminal-redraw-<id>` 로 다시 그린다(T405 5). 폰 터미널 뷰(`phone/PhoneTerminal`·`phoneSockets.ts`)는 그 신호를 받지 않아, 그 사이 빠진 출력 구멍을 다시 연결할 때까지 그대로 보인다.
  2. 옛 프로토콜 데몬(QA-01)은 세션이 0 이면 끝내고, 있으면 남겨 Settings 에서 끝내게만 한다(`PtyDaemonClient.retireLegacy`·`endLegacy`). Orca 처럼 그 세션을 **이어받지는** 못한다 — 0023 「Stage 2」(데몬 사이 핸드오버) 몫.
- Why deferred: 브리프 범위는 Mac 뷰와 「옛 데몬이 안 보이게 남지 않음」까지. 폰 짝은 phone-parity 체크리스트상 백로그로 적는다.
- Trigger: 폰 터미널을 만질 때 · 데몬 프로토콜을 다음에 올릴 때(그 전에 Stage 2 를 할지 정한다).
- Fix direction: (1) `phoneSockets.ts` 가 `terminal-redraw` 와 같은 때(TerminalManager `onReattached`)에 연결된 폰 터미널 소켓으로 스냅샷을 다시 보낸다(스냅샷 → 이어 붙이기 순서 그대로). (2) Stage 2 — 마스터 fd 를 `SCM_RIGHTS` 로 넘기는 핸드오버(0023 Decision).
- Owner: 없음

### 스위치를 켜는 순간 이미 떠 있던 앱 셸을 데몬으로 넘기기(앱 → 데몬 핸드오버)
- Discovered: 2026-12-07 pty-daemon 머지 준비.
- Evidence: Settings › Terminal «Keep Sessions Across Restarts» 를 켜면 **새** pty 만 데몬에서 뜬다(T409 — 이미 열린 셸은 앱에 남음). 그 셸들은 켠 뒤 첫 재시작에 앱과 함께 끝난다.
- Why deferred: 사람 결정 12-07 — 지금은 백로그. 0023 「Stage 2」(데몬 사이 핸드오버)와 같은 fd 넘기기가 필요하다.
- Trigger: 켠 뒤 첫 재시작에 셸이 끊긴다는 제보.
- Fix direction: 켜는 순간 앱이 쥔 pty 의 마스터 fd 를 `SCM_RIGHTS` 로 데몬에 넘기고, 데몬이 같은 id·미러 사본으로 이어 쥔다(Stage 2 와 한 번에).

### 플러그인 로그 API (#318) 리뷰 MINOR 3건 — 로그 이중 보관 · 토큰 끝 `/` 예외 · raw `postMessage` 길이 미제한
- PR 2026-12-12 night-1212: #355 — 머지 대기(사람). 머지되면 이 줄을 닫는다.
- Discovered: 2026-12-06 PR #318(merge `8f7154a`) 독립 리뷰(harsh-critic, GO).
- Evidence:
  1. `src/main/plugins/PluginServer.ts:200-204` — 서버 로그가 `PluginServer.logLines` 와 `PluginManager` 의 `Live.log` 두 곳에 200줄씩 이중 저장된다. `PluginServer.log` getter 는 앱 코드에서 더 이상 읽지 않는다(직접 `PluginServer` 유닛 시험 T218 만 사용 — 플러그인당 최대 ~200KB 중복).
  2. `src/main/plugins/PluginManager.ts:42` (`PANEL_TOKEN_URL`) · `src/main/plugins/pluginPanel.ts:150-152` (`cleanUrl`) — `climanager-plugin://plugin/[^/\s)]+/` 패턴이 토큰 뒤 `/` 를 요구한다. `climanager-plugin://plugin/<token>` 처럼 `/` 없이 적은 개발자 로그에는 토큰이 남는다(`docs/decisions/0016`·`docs/architecture/plugins.md` 의 "never enters the log" / "never leaks" 표현이 과장).
  3. `src/renderer/src/components/Plugins/PluginPanelView.tsx:51` — `data.text` 를 길이 자름 없이 `window.api.logPluginPanelError` IPC 로 넘긴다. 브리지(1,000자 상한)를 우회한 raw `postMessage` 가 거대 문자열을 보내면 main `recordPanelLog` 가 `appendLog` 의 500자 절단 전에 정규식 2번을 전체 문자열에 돌린다.
- Why deferred: 세 건 모두 차단 결함이 아닌 MINOR 라 #318(GO) 머지 뒤 후속 정리로 분리했다.
- Trigger: 플러그인 개발 ②(패널 피드백) 구현이나 `src/main/plugins/` (`PluginServer`·`PluginManager`·`pluginPanel`·`PluginPanelView`) 를 다시 만질 때 함께 정리한다.
- Fix direction: (1) `PluginServer` 에 `onLog` 가 주어지면 내부 `logLines` 저장을 생략하거나 로그 버퍼를 한 곳으로 통합(T218 의 `PluginServer` 단독 시험 유지). (2) `PANEL_TOKEN_URL`·`cleanUrl` 의 뒤 `/` 를 선택(`/?`)으로 바꾸고 토큰 없는 꼬리 처리 + 단위 시험 추가. (3) `PluginPanelView.tsx:51` 과 `PluginManager.recordPanelLog` 입구에서 문자열을 먼저 상한(예: 1,000자)으로 자른 뒤 정규식을 적용.
- Owner: 없음

### TUI 에이전트 화면 오류(줄 사라짐 등) — 여러 에이전트로 재현·원인·수정
- Discovered: 2026-12-05 사람(대화 d51d99f0): 「일단, 관련 피드백이 안오는건 내가 TUI 를 사용 안하고 GUI를 계속 사용해서 그래 / 관련해서는 다양한 에이전트 사용해서 잡아줘봐」 · 「백로그로 TUI 에이전트 오류 관련하여 잡는건 백로그로 적어줘」.
- Evidence: 제보 f2a636b9(1.17.0) · 477ecebd · 6bf8af84(1.21.0) — 셋 다 11-05 높이 보정(v1.25.0) **이전** 빌드. 그 뒤 같은 제보 0건은 고쳐진 증거가 아니다 — 사람이 Chat(GUI)만 써서 터미널(TUI)을 안 봤다. 12-05 읽기 전용 조사(OpenCode + DeepSeek, `~/Downloads/_batches/term-loss-1205/report.md`): 손실 모양(줄 중간부터 아래가 지워짐·중복 없음)은 들어온 지우기 시퀀스(EL/ED0)가 위쪽까지 지운 쪽 — 1순위 후보는 C1 폭 변경 reflow · C2 TUI 과다 지우기. 들어간 것: PR #306(T363 폭 reflow 재생 시험) · PR #307(T364 60초 지우기 시퀀스 통계 + resize 버퍼 델타, 제보에 실림). 12-05 갈래 3: 진짜 claude 2.1.337 수동 `/compact` 가 `ESC[H`+줄마다 `ESC[2K` 로 화면 줄을 지움을 녹화로 확정(T368). 갈래 4(PR #312, 838affe — 제보 셋에 코멘트, 보류 유지): 그 지우기 앞에 `ESC[2J` 를 넣어 화면을 스크롤백으로 올림 — 렌더링 불변식 8, T369·T370. **idle 자동 압축이 같은 지우기인지는 아직 미재현**이라 「Compacted while idle」 제보가 고쳐졌다고는 못 한다. #312 에 남은 한계(독립 리뷰 `~/Downloads/_batches/term-loss-1205/reports/review-a11.md`): F1 T369 녹화 재생이 50ms 보류 내보내기를 흉내 내지 않는다(지우기가 50ms 넘게 끊긴 녹화면 앱과 셈이 다르다) · F3 Enter 뒤 1초 안에 끝난 `/compact` 는 키 창에 걸려 안 올라간다(실측 5.7초) · 실제 Codex 오탐 0 은 사용량 한도로 답이 안 흐른 시작·끝 화면뿐인 녹화에서 잰 것 — 답이 흐르는 Codex 녹화로 다시 잴 것.
- Why deferred: 사람 12-06 「일단, 백로그로 두고 싶어서, 우리 터미널을 데몬으로 전환할거 같아서, 그 이후 작업으로 빼면 어떨까」 — #312 까지만 넣고 나머지(idle 자동 압축 재현 · Codex 재측정 · 제보 셋 닫기)는 아래 「데몬을 앱과 분리」 뒤로 미룬다. 그 전 사람 12-05 「터미널 관련해서는 리뷰가 필요하기는 한데, 일단 보류」 — 지금은 GUI 를 쓴다. 원본 출력 링버퍼(A1, 세션당 0.25~2MB · 비밀값 가림 미정)는 11-14 보류 그대로.
- Trigger: 터미널 데몬 전환이 끝났을 때(주된 트리거 — 출력 경로가 바뀌므로 그 위에서 다시 잰다) · T364 통계·`screen-saved` 사건이 실린 줄 사라짐 제보가 올 때 · 사람이 TUI 리뷰를 시작할 때.
- Fix direction: 남은 것은 idle 자동 압축 재현(제보에 `screen-saved` 사건·지우기 통계가 실리면 그것으로 가른다)과 위 #312 한계. 처음 방향: 여러 에이전트(task-grade `--count`, Claude·Codex·DeepSeek 섞어)로 ① 실제 TUI(claude) 재현 — Chat 이 아니라 터미널 보기, `script -q -r` 로 원본 확보 ② T363·T364 결과로 C1/C2 가르기 ③ 고칠 때는 렌더링 불변식 1~7·T86/T87 회귀 유지(ED0·EL 억제는 하지 않는다 — 보고서 A8). 필요하면 A1 링버퍼 보류 해제를 사람에게 묻는다. 옛 항목: 아래 「xterm 리사이즈 — 창이 커질 때 커서가 맨 아래면 …」.
- Owner: 없음

### 스트리밍 중 창 크기 변경이 출력이 멎을 때까지 터미널에 안 닿는다
- Discovered: 2026-12-05 term-loss-1205 갈래 3(T367 격리 앱 + 진짜 claude 2.1.337).
- Evidence: 스트리밍 중 창 동작 18번에 PTY resize 5번. 터미널이 72x30 에 머물다 102.1초에 103x41 로 따라갔다 — `TerminalView` 의 `term.onScroll` 이 스트리밍 줄마다 불려 `isScrollingRef` 가 켜진 채라 ResizeObserver 가 건너뛰고, 200ms 조용해진 뒤에만 적용한다(`TerminalView.tsx` onScroll · ResizeObserver).
- Why deferred: 줄 사라짐 조사 범위 밖이고, 그 덕에 스트리밍 중 resize 폭풍이 PTY 에 안 간다(불변식 2 취지). 체감 문제(긴 답 동안 창에 안 맞는 폭)가 제보된 적은 없다.
- Trigger: 「창을 키웠는데 터미널이 안 따라온다」 제보, 또는 resize 경로를 다시 만질 때.
- Fix direction: 「사람이 스크롤 중」과 「출력이 밀어 올림」을 가른다(viewport 가 맨 아래면 출력 스크롤로 보고 보류하지 않음) — T38·T87 로 회귀 확인.
- Owner: 없음

### 높이 확대가 Claude 프레임 한가운데 떨어지면 `resizeKeepingBottom` 도 중복 5줄
- Discovered: 2026-12-05 term-loss-1205 갈래 3(T366 녹화 height — `tests/terminal/fixtures/claude-337-markers/height.jsonl.gz`).
- Evidence: 같은 ms 의 두 청크 사이(커서가 상태줄 = 프레임 중간)에 높이 확대가 오면 중복 5 · 손실 0. 10·50ms 앞당긴 재생은 0. 렌더러는 PTY 보다 먼저 xterm 을 resize 하므로 실제 앱에선 드물 것.
- Why deferred: 손실이 아니라 중복이고 앵커 판정(불변식 7)을 바꾸는 일이다.
- Trigger: 높이 변경 뒤 중복 제보가 오거나 `terminalResize.ts` 를 다시 만질 때.
- Fix direction: 커서가 프레임 안(입력 상자 위)일 때 앵커 기준을 「마지막 내용 줄」로 — T86·T366 height 로 확인.
- Owner: 없음

### Chat 아래에서 resize 하면 렌더러와 미러가 1행 다르게 처리
- Discovered: 2026-12-05 term-loss-1205 갈래 3(T367 시나리오 ③ Chat↔Terminal).
- Evidence: 같은 실행에서 렌더러 중복 10 ↔ 미러 9(손실 0). 재현성 미확인(1회).
- Why deferred: 손실 아님 · 1회 관찰.
- Trigger: 복원 히스토리가 사용자 화면과 다르다는 제보, 또는 T367 을 다시 돌릴 때 같은 차이가 다시 나면.
- Fix direction: Chat 보기 중 숨긴 터미널 resize 경로(불변식 2)와 미러 resize 가 같은 크기 순서를 받는지 사건 기록으로 대조.
- Owner: 없음

### 라이트 테마
- Discovered: 2026-12-05 fb-1205b(QA c684259e — Light 를 골라도 아무 일도 안 함).
- Evidence: `index.css` 의 `.light …` 규칙 57곳이 한 번도 붙지 않았다(`<html>` 에 클래스를 붙이는 코드 없음). 새 컴포넌트의 `text-gray-200`·`bg-white/5` 등은 오버라이드가 없다. 12-05 팀장 결정으로 Light 옵션을 꺼진 채 「not ready yet」 으로 막았다(`found-defects.md`).
- Why deferred: 규칙이 지금 화면을 감당하는지 검증하지 않았다 — 붙이면 읽을 수 없는 화면이 나올 수 있다.
- Trigger: 사람이 라이트 테마를 원할 때.
- Fix direction: 화면마다 라이트 캡처로 대비를 보고 빠진 오버라이드를 채운 뒤, `theme` 에 따라 `<html class="light">`. Settings 의 Light 옵션을 다시 켜고 T338 의 「꺼짐」 단언을 바꾼다.
- Owner: 없음

### Settings › Phone 에 포트 칸이 없다
- Discovered: 2026-12-05 fb-1205b 갈래 C(폰 포트 겹침 문구 — 팀장 결정).
- Evidence: `PhoneSettings.tsx` 에 포트 입력이 없다(grep `port` 0건) — 포트는 `config.json` `phone.port`(기본 47830)뿐. 그래서 EADDRINUSE 문구(`phoneListenError`, T350)는 「Settings › Phone 에서 바꾸라」가 아니라 「quit that program, then turn Phone on again」뿐이다 — 키는 `settings.phone.port` 지만 Settings 저장이 렌더러 사본으로 덮을 수 있어 안내하지 않았다. 배지는 켜졌을 때만 떠서 실패는 Settings 스위치 아래 줄에만 보인다.
- Why deferred: 이번 회차는 문구만(UI 를 새로 만들지 않음).
- Trigger: 포트 겹침 제보가 다시 오거나 폰 설정 칸을 고칠 때.
- Fix direction: Settings › Phone 에 포트 칸(1024–65535, 바꾸면 서버 재시작) + 문구를 「change it in Settings › Phone」로.
- Owner: 없음

### T307 분할 칸 단언이 main 에서 실패한다
- PR 2026-12-12 night-1212: #361 — 머지 대기(사람). 머지되면 이 줄을 닫는다.
- Discovered: 2026-12-05 fb-1205b 갈래 C(겹치는 스펙으로 돌림).
- Evidence: `t307-chat-find-button.spec.ts` 「split 1280px」 — 찾기 버튼과 메모 토글 y 차이 2.34px(origin/main af23a47 빌드) · 2.84px(이 브랜치) > 허용 2px. 분할 칸 머리 높이(h-7) 뒤 메모 자리가 소수점만큼 다르다.
- Why deferred: 이번 변경 밖(옛 빌드에서 이미 실패).
- Trigger: 다음에 T307·분할 칸 머리를 만질 때.
- Fix direction: 메모 토글과 찾기 버튼의 top 기준을 같은 상자로 맞추거나, 시험 허용을 3px 로(원인부터 확인).
- Owner: 없음

### 검증 지도 2회차 — 지도 없는 P1 넷과 손 증명 셋
- Discovered: 2026-12-05 verify-system 적용(`docs/verification/README.md` 손 등급표).
- Evidence: P1 여덟 중 지도는 넷(control-api · chat-send · phone-access · agent-hooks). 터미널 히스토리 · 원격 세션 · 플러그인 · Autocron 은 지도가 없다. 지도 넷 중 하네스로 끝까지 몬 것은 control-api 하나(`verify-climanager` 증명 기록) — chat-send · phone-access · agent-hooks 는 증명 스펙 이름만 있고 이 회차에 돌리지 않았다.
- Why deferred: 이번 요청 범위가 「P1 3~5개 지도 + 한 기능 끝까지」였다.
- Trigger: 그 기능을 바꾸는 PR 이 ship-bar `e2e-changed` 를 채우려 할 때 — 지도가 없으면 그때 만든다. 또는 다음 검증 회차.
- Fix direction: `vsys.mjs map` 은 이 저장소에서 기능 0개라 쓸 수 없다(miss m26120414593) — 손으로 같은 틀(사실·하위 기능·몰아보는 법·증명·빈칸·실제 QA·함정). chat-send 는 하네스에 `scripts/mock-cli/chat-mock.cjs` 세션을 심어 한 번 몬다.
- Owner: 없음

### P1 증명 스펙 대부분이 CI 에 없다
- Discovered: 2026-12-05 verify-system 적용.
- Evidence: `.github/workflows/ci.yml` 은 loop-counter · t1 · t4 · t5 · t6 · t7 · t8 · t9 · t31 만 돈다. P1 지도의 증명 스펙 t15 · t21 · t74 · t75 · t76 · t79 · t11 은 없다 — `ci-green` 이 초록이어도 그 기능은 증명되지 않는다. ship-bar `e2e-changed` 가 로컬 실행으로 메운다.
- Why deferred: CI 시간(이미 25분 상한 근처)과 macOS 러너 비용을 사람이 정해야 한다. CI 는 T3 경로다.
- Trigger: P1 회귀가 로컬 `e2e-changed` 를 건너뛰고 머지된 일이 한 번이라도 생기면.
- Fix direction: 단위(app 안 띄우는) 스펙 t75 · t79 부터 ci.yml 에 더하고 시간을 잰다. 앱을 띄우는 t15 · t74 · t76 은 따로 판단.
- Owner: 없음

### Control API 의 deprecated `orchestrator` 필드를 뺀다(결정 0020)
- PR 2026-12-12 night-1212: #346 — 머지 대기(사람). 머지되면 이 줄을 닫는다.
- Discovered: 2026-12-04 release-todos 처리(v1.45.0 설치 뒤 `climanager-session` 스킬에 `clim relate`·`unrelate`·`hosts` 를 넣음).
- Evidence: `climanager-session` 스킬(clim.mjs·watch-sessions.sh·orch-board 등)은 `orchestrator` 를 읽지 않는다 — `grep -rn orchestrator` 에 걸리는 것은 옛 시범 기록 파일 이름뿐. 연 세션 수는 `openedBy` 와 Related `opened` 짝으로 센다. `docs/architecture/control-api.md` 70줄은 「kept one release for the skill」.
- Why deferred: 앱 코드 변경이라 문서 PR 과 따로 간다(제품 코드는 그 PR 의 승인으로).
- Trigger: 다음 앱 PR 이 `ControlApiService.describe`·`ApiSession` 을 만질 때, 또는 v1.46 준비.
- Fix direction: `ControlApiService.describe`·`ApiSession` 의 `orchestrator` 와 `ORCHESTRATOR_IDLE_MS` 추적을 빼고, `control-api.md` 의 그 줄·T22·T290 의 `orchestrator` 단언을 고친다.
- Owner: 없음

### 폰 ↔ Mac 격차 — 메모를 한눈에 보는 화면이 폰에 없다 (Mac 짝: Memos 탭)
- Discovered: 2026-12-23 Memos 탭(`app:memos`)과 닫은 세션의 메모 보관(`closedMemos`).
- Evidence: 폰은 세션마다 메모를 읽고 쓰지만(T256) 모아 보는 화면이 없고, 닫은 세션의 메모는 폰 경로(`/api/phone/memo/<id>`)로 닿지 않는다.
- Why deferred: 요청이 Mac 화면이었다. 폰은 탭 바 자리와 모든 메모를 한 번에 내보내는 경로(비밀값 가림 포함)를 따로 정해야 한다.
- Trigger: 폰에서 메모를 모아 보고 싶다는 요청.
- Fix direction: `phoneMemoView` 로 가린 목록을 주는 경로 하나 + 목록 ⋯ 의 화면. 닫은 메모는 읽기만.
- Owner: 없음

### 폰 ↔ Mac 격차 — 폰 메모의 `/` 명령 목록이 없다(fb-1204 577a424b 의 폰 짝)
- Discovered: 2026-12-04 fb-1204 thread 묶음(T298 — Mac 메모 `/` 가 Chat 과 같은 명령 목록을 띄움).
- Evidence: 폰 메모(`phone/PhoneMemoPanel.tsx`)는 쓰기가 되지만(T256) `/` 목록이 없다. 폰 Chat 입력칸은 `phoneChatTransport.listCommands` 로 같은 목록을 받는다(T91).
- Why deferred: 이번 제보는 Mac 메모였고, 폰 메모 칸은 키보드·화면 높이가 달라 목록 자리를 따로 정해야 한다.
- Trigger: 폰에서 메모에 스킬을 적는다는 제보가 오거나, 폰 메모를 다시 고칠 때.
- Fix direction: `MemoCommandMenu.tsx` 의 `useMemoCommands` 를 `listCommands` 함수를 받게 열고(지금은 `window.api` 직접) 폰은 `phoneChatTransport.listCommands` 를 넘긴다 — 공용으로 묶는 일이라 먼저 컨펌.
- Owner: 없음

### ship-bar classify 가 Control API 입력 길 변경을 T2 로 본다
- Discovered: 2026-12-04 qa-1203 PR #266(`src/main/ControlApiService.ts` 의 입력 줄 세우기).
- Evidence: 58c1b0f 에서 `ship-bar.mjs check --base origin/main` 첫 줄이 「등급 T2」·판정 GO. `docs/ship-bar.md` 13줄은 「AI 가 셸에 입력하는 길(Control API)」을 T3(사람 승인 뒤 머지)로 적는다.
- Why deferred: 이번엔 손으로 T3 로 다뤘다(PR 까지만). 분류 규칙 고침은 ship-bar 설정 범위.
- Trigger: 다른 세션이 Control API 변경에서 GO 를 보고 스스로 머지하려 할 때 — 그 전에.
- Fix direction: inventory 의 T3 경로에 `src/main/ControlApiService.ts`·`ControlApiServer.ts`·`controlApiMcp.ts` 를 더하고 classify 로 T3 가 나오는지 확인.
- Owner: 없음

### Chat Stop 뒤에도 대기열이 다음 글을 이어 보낸다
- Discovered: 2026-12-03 qa-1203 탐색(세션 A, A7-1 캡처 runs/A-mac/shots/A7-1-after-stop.png).
- Evidence: 일하는 중 대기 글 3개 → Stop → 턴이 끝나자 대기 글이 하나씩 그대로 나감. `ConversationService.drainQueue` 에 Stop 구분이 없다. 실제 Claude Code 의 Esc 는 대기 글을 입력칸으로 돌린다.
- Why deferred: 동작을 바꾸는 결정(사람) — 「멈추려고 눌렀는데 다음 말이 간다」가 의도인지.
- Trigger: 사람 결정 · Stop 뒤 원치 않은 전송 제보.
- Fix direction(추천): Stop 이 대기열을 멈추고 「N queued — Send / Discard」를 보인다. 폰 Chat 도 같은 ChatView.
- Owner: 없음

### Autocron — 저장 때 폴더를 검사하지 않고, `*/61` 같은 범위 밖 단계를 받는다
- Discovered: 2026-12-03 qa-1203 탐색(세션 A, A10-3 · A10 크론 식 31종).
- Evidence: 없는 폴더·상대 경로·파일 경로가 저장되고 실행 때 `failed · Folder does not exist` 로 깨끗이 실패. `*/61 * * * *` 는 통과(다음 실행 정각), `*/0` 은 거절.
- Why deferred: 실패는 깨끗하고, 단계 해석은 cron 구현마다 다르다(vixie 는 첫 값만) — 정책을 먼저 정할 일.
- Trigger: 잘못된 폴더로 만든 작업이 아무도 모르게 실패한다는 제보 · 크론 식 문서화 때.
- Fix direction: 폼 저장 때 폴더 존재 검사(경고) · 범위보다 큰 단계는 미리보기에 「매시 0분만」 한 줄.
- Owner: 없음

### qa-explore 재시작 하네스가 종료 단계에서 90초 넘게 선다
- Discovered: 2026-12-03 qa-1203 B2(OpenCode/agy 재시작 resume 탐색, `tests/qa-explore/B2-resume.spec.ts` — 커밋 안 함).
- Evidence: 격리 앱을 닫고 같은 userData 로 다시 띄우는 시험이 두 번 모두 종료 대기에서 멈춰 resume 판정 불가. 고아 Electron 과 자식은 PID 로 정리.
- Why deferred: QA 범위 밖 · 원인(앱 quit 확인 창인지 하네스인지) 미확인.
- Trigger: 재시작 복원 회귀를 다시 볼 때.
- Fix direction: T29·T237 이 쓰는 SIGKILL 재시작 꼴로 바꿔 본다(quit 확인 창을 피함).
- Owner: 없음

### Board Agent ▾ — muse 세션이 「Shell (no agent)」로 센다
- Discovered: 2026-12-03 fb-1203 Board 제보 172d3f35 고치며(#260), 이 Mac 실측(읽기만).
- Evidence: 세션 68개 = claude 61 · agy 2 · Shell 5 — 그중 muse 3개(나머지 원격 hostname 1 · 셸 1). `utils/board.ts` `countBoardAgents` 는 `chatAgentOf`/`agentOfCommand` 가 아는 다섯(Claude Code·Codex·Antigravity·OpenCode·Shell)만 가른다. 제보 96bf17be 와 같은 줄기.
- Why deferred: muse 를 에이전트로 볼지(로고·Chat·상태 점까지 갈지) 사람 결정.
- Trigger: 96bf17be 처리 때 · muse 를 Agent ▾ 로 거르고 싶다는 제보.
- Fix direction: 거르기만이면 `agentOfCommand` 에 muse 를 더하고 Agent ▾ 에 「Muse」 줄 — Chat·상태 점은 따로.
- Owner: 없음

### T150 「sessions show working and waiting」 — 3회 중 1회 working 0
- PR 2026-12-12 night-1212: #361 — 머지 대기(사람). 머지되면 이 줄을 닫는다.
- Discovered: 2026-12-03 작업 세션 e2b3bf58 보고.
- Evidence: `t150-system-monitor.spec.ts:60` — 3번 돌려 1번 working 0. WORK 모의 에이전트가 뜨기 전에 시험이 「go」를 보내는 경쟁으로 추정(확인 안 함).
- Why deferred: 그 회차 범위 밖.
- Trigger: T150 이 한 번 더 떨어질 때 · System Monitor 세션 수가 틀렸다는 제보.
- Fix direction: 모의 에이전트의 시작 표식(`waitForBufferText`)을 기다린 뒤 go — 제품 쪽 경쟁이 아닌지 먼저 화면으로 확인.
- Owner: 없음

### Board·Map 세션 칸 — #262 리뷰 nit 셋(N2~N4)
- PR 2026-12-12 night-1212: #351 (N2·N4 — N3 는 남김: 피드백 팀장과 조율해 이번엔 안 함) — 머지 대기(사람). 머지되면 이 줄을 닫는다.
- Discovered: 2026-12-03 #262 2회차 독립 리뷰(`~/Downloads/_batches/fb-1203-app/reviews/pr262.md`).
- Evidence: N2 — 메인 Chat 에서 받아쓴 글이 있을 때 칸이 보내면, 알림으로 비워진 메인 입력칸이 `dictation.boxEmptied()` 를 불러 받아쓰기 기록이 「edited-away」가 될 수 있다(드묾). N3 — Map 칸의 답 스레드는 `forkedAt` 만 넘기고 `threadView` 가 꺼져 「Show earlier」가 원본 `truncated` 기준으로 보이고 인용(`ThreadQuote`)이 없다. N4 — `App.tsx` 의 Autocron·Control API 경로가 같은 「terminal 전환 + peek」 코드를 `utils/showSessionTerminal.ts` 대신 직접 쓴다.
- Why deferred: nit — 머지 판정을 막지 않음(팀장).
- Trigger: 받아쓰기 기록에 edited-away 가 잘못 쌓인다는 제보 · Map 에서 스레드 칸 제보 · 터미널 전환 코드를 또 고칠 때.
- Fix direction: N2 알림으로 비운 경우 `boxEmptied` 건너뛰기 · N3 `threadView={embedded || forkedAt !== undefined}` · N4 두 곳을 `showSessionTerminal` 로.
- Owner: 없음

### #260 Board·Map 세션 메뉴 — 빠진 시험 셋
- PR 2026-12-12 night-1212: #351 — 머지 대기(사람). 머지되면 이 줄을 닫는다.
- Discovered: 2026-12-03 #260 1·2회차 독립 리뷰(`reviews/pr260.md` #10).
- Evidence: 코드는 있으나 시험이 없다 — ① 체크된 채 0개가 된 에이전트를 풀 수 있는 분기(`&& !checked`)와 풀 때 포커스 복구 ② 탭 줄이 켜진 채 Board 메뉴 Delete 뒤 탭 이웃이 활성인지(착지 규칙 `tab`) ③ Map 알약 메뉴의 Delete·Go to Folder(T267 은 Board 카드만).
- Why deferred: 같은 코드 경로를 Board 쪽 시험이 지나서 이번엔 안 더함.
- Trigger: `PageSessionMenu`·`handleRemoveSession` 착지·`BoardMenu` 를 다시 고칠 때.
- Fix direction: T267 에 ①② · T268 에 ③.
- Owner: 없음

### CI — push 판이든 pull_request 판이든 한쪽이 러너를 못 받아 15분 뒤 끝난다(단계 0개)
- Discovered: 2026-12-03 #260·#261 머지 전 CI 확인.
- Evidence: #260 a5d596a push 판 47114480024 failure(13:19→13:34) · PR 판 47114493490 success(4분). #261 push 판 47117946444 failure(13:39→13:54, job `verify` 단계 0개 cancelled) · PR 판 47117961170 success. 같은 커밋인데 push 판만 러너를 못 받고 시간 초과.
- Evidence(11-14, 옛 따로 된 항목): PR 판 쪽 — #127 두 번·#128 한 번, 단계 0개·`runner_name` 빈 값으로 15분 뒤 cancelled(`actions/jobs/132014364211`·`…/132023831866`), 같은 커밋 push 판은 통과.
- Evidence(12-16, n1215): 양쪽 다 — #370 push 판 49579449405 두 번 cancelled(단계 0개) · 같은 커밋 PR 판 통과(3분 20초). #371 은 거꾸로 PR 판 49580777838 두 번 cancelled · push 판 통과. 머지 판단은 「그 커밋에 초록 하나」로 했다. `concurrency: ci-${{ github.ref }}` 는 push·PR 의 ref 가 달라 서로 안 끊는다.
- Why deferred: 이 회차는 제보 고침 — CI 설정은 범위 밖, 머지 판단은 PR 판으로 했다.
- Trigger: push 판 failure 로 main 이 빨간색이 될 때 · 러너 대기 시간이 또 15분을 채울 때.
- Fix direction: 브랜치 push 와 PR 이 같은 커밋을 두 번 돌리지 않게(`push` 는 main 만, 브랜치는 `pull_request`) 또는 `concurrency` 로 같은 커밋 하나만 — macOS 러너 동시 한도부터 확인.
- Owner: 없음

### T170 `@` 세션 메뉴 — 전체 스위트에서만 간헐 실패(Tab 고른 글이 다음 `fill` 뒤에 끼어듦)
- PR 2026-12-12 night-1212: #362 (제품 경쟁 확인 — Composer 의 rAF 커서가 그사이 친 글 앞으로 커서를 되돌림, 고치기 전 10/10 실패) — 머지 대기(사람). 머지되면 이 줄을 닫는다.
- Discovered: 2026-12-03 v1.43.0 릴리즈 빌드의 전체 스위트(2,292 통과 · 1 실패 · 45.4분).
- Evidence: `t170-session-mentions.spec.ts:159` — Tab 으로 세션을 고른 직후 `composer.fill('@zeta')` 를 했는데 값이 `T170 kid old (climanager://session/170b0002) @zeta`. 같은 커밋(185eb52)에서 그 스펙만 `--workers=1 --repeat-each=3` → 21/21 통과. 부하 아래에서 고른 글을 넣는 처리가 다음 입력보다 늦게 도는 경쟁으로 보인다(제품에서도 빠르게 치면 같은 일이 날 수 있는지는 아직 확인 필요).
- Why deferred: 릴리즈 중이었고 단독 실행은 통과 — 그 빌드는 같은 트리 전체 실행 뒤 `--skip-tests` 로 진행했다.
- Trigger: 전체 스위트에서 T170 이 한 번 더 떨어질 때 · 「@ 로 고른 세션 글이 뒤에 친 글 앞에 붙는다」 제보.
- Fix direction: 시험은 Tab 뒤 `toHaveValue(...)` 를 기다린 다음 `fill` 하게(지금도 기다리지만 그 뒤 고른 글이 한 번 더 들어오는지 본다) · 제품은 고른 글 넣기를 한 번만 하도록 입력칸 갱신 경로 점검(`ChatView` 자동완성 pick).
- Owner: 없음

### 에이전트 시각화 ①②③④ — 독립 리뷰가 남긴 nit 묶음의 남은 줄(#235 #236 #237 #239 #241)
- 본 묶음은 끝났다(2026-12-02 사람 결정 — 목업·결정 `~/Downloads/_batches/standup-1201/review-agent-viz/data.html`). 자리 판정 한곳으로·폰 목록 점(ⓑ)은 r3 PR1 #244, 나머지 nit 은 r3-pr5 #249(`fix/agent-viz-review-nits`)가 고쳤다 — ① 포커스 직후 깜빡임·T68·`judged` 주석, ② 접힘·거르기·체크·스위치·이름·접힌 가지 error·done, ③ Board 직속 묶음·Loading·같은 peek·탭 끈 때 탭·설정 문구, ④ Map Esc·⌥·카드·memo·뒤 List·범례·둘째 선·「+N above」, 블라인드 QA 둘(헤더 ↰ = Around 위 칸 · 「Also related」 칸). 「다른 세션에서 ⌘⇧L 은 List」·「좁은 창 탭 약 110px」은 0017 대로 둔다. 남은 것은 아래 한 줄과 「폰 ↔ Mac 격차」 Map 탭(요약 띠는 #247, Board 는 #250), 「끝났는데 아직 안 봄」 ⓐ·ⓒ·ⓓ.
- Discovered: 2026-12-02 에이전트 시각화 PR 셋의 독립 리뷰(서브에이전트 — 셋 다 important 0, ship-bar independent-verify).
- Evidence (남은 줄): ② #236 Folders 보기의 요약 띠(지금 All sessions 만) — 그 보기에서 거르기를 어떻게 할지(워크스페이스 묶음 안에서 거르기)부터 사람이 정해야 한다(2026-12-02 팀장).
- Why deferred: 거르기 모양이 사람 결정.
- Trigger: Folders 보기 거르기 모양이 정해질 때 · 같은 요청 제보.
- Fix direction: 띠는 All sessions 와 같은 `SidebarStatusSummary` · 거르기는 워크스페이스 묶음 안에서 상태가 맞는 세션만.
- Owner: 없음

### 원격 세션 2단계 남은 것 — 호스트 tmux 가 사라진 뒤 resume (결정 0018 ②)
- Discovered: 2026-12-02 원격 Chat 작업. 12-06 사람 결정으로 끝난 원격 세션 다시 붙이기는 백로그에 남겼다.
- Evidence: 호스트가 재부팅돼 tmux 가 사라지면 런처는 처음 명령을 새로 띄운다. 저장된 `remote.conversation` 으로 대화를 재개하지 않는다.
- Update 2026-12-21: Codex·agy·OpenCode 원격 Chat은 [0028](decisions/0028-remote-chat-transcripts.md)과 T760·T761에서 다뤘다. Codex 기록이 여러 파일로 나뉘면 현재 열린 조각만 읽는다. 이전 턴이 필요해지면 호스트에서 `history_base` 경계를 확인해 이어 읽어야 한다.
- Trigger: 호스트 재부팅 뒤 대화가 끊긴 제보.
- Fix direction: `src/shared/remoteSession.ts` 런처에서 tmux 세션이 없을 때만 에이전트별 재개 명령을 검토한다. 아래 「작은 남은 것들」의 Reconnect와 함께 본다.
- Owner: 없음

### 원격 세션 — 작은 남은 것들 (결정 0018 1단계)
- Discovered: 2026-12-02 1단계 구현·맥미니 실측.
- Evidence / Fix direction:
  - 폴더 보기 워크스페이스 「+」 메뉴·⌘T 템플릿에는 호스트 고르기가 없다 — 지금은 New session 창·Control API 만.
  - 런처 한 줄(`exec /bin/sh '<긴 경로>'`)이 터미널 첫 줄에 그대로 보인다 — 짧은 경로나 시작 뒤 지우기.
  - tmux 가 한꺼번에 다시 그리는 빠른 출력은 앱 스크롤백에 마지막 화면만 남는다(맥미니 실측: `seq 1 300` 은 40줄, 천천히 나온 150줄은 전부). 호스트 tmux 에는 다 있다 — 필요하면 `capture-pane -S -` 로 가져오기.
  - 로컬 resume 도 「명령이 뜨기 전 0.5초」 창이 있다(원격은 2단계 ①에서 연결 표시가 오기 전 입력을 409 `remote_disconnected` 로 막았다) — 「명령이 떴는지」를 보는 첫 프롬프트 규칙을 일반 입력에도.
  - 파일 링크·Finder/에디터 열기는 원격 경로를 이 맥에서 찾는다 — 원격 세션에서는 끄거나 ssh 로 받기.
  - Shift+Enter 같은 확장 키가 tmux 를 지나는지 확인 안 함(`set -s extended-keys on` 후보). `-f /dev/null` 이라 tmux 안 TERM 이 기본값 — 실제 Claude 의 색·키는 아직 본 적 없다(맥미니 Claude 로그인 만료로 1단계는 맨 셸까지만 실호스트 확인).
  - 런처가 끝난 원격 세션(원격에서 exit·폴더 없음)은 다시 붙는 길이 없다 — 지우고 새로 만들어야 한다. 세션 메뉴 「Reconnect」 후보. (2단계 ④: 호스트의 tmux 가 살아 있으면 New session 「Session」에서 붙을 수 있다 — Control API `open` 에는 아직 붙기 인자가 없다.)
  - 인증 실패·호스트 키 오류도 ssh 종료코드가 255 라 끝없이 다시 시도한다(12-02 부터 1·2·5…30초 사다리 — 30초마다) — 한 번도 안 붙었으면 빨간 「cannot connect」·안내 줄에 Retry now. 이유(인증·호스트 키·이름 없음·닿지 않음)를 가려 보이기는 아직 — `ssh -o BatchMode=yes` 탐침 후보.
  - 폰은 원격 세션의 호스트 이름표 색만 따라간다 — 맥의 안내 줄(끊긴 지 · 다음 시도 · Retry now)·「호스트에서 새로 시작됨」 알림은 폰에 아직 없다(`phoneSetup` 의 `remoteState` 가 상태만 넘긴다).
  - 사람의 ssh config 에 `ControlMaster`·`ControlPersist` 가 있으면 터미널 ssh 도 그 마스터를 탄다 — 오래 잔 뒤 끊고 다시 걸어도 죽은 마스터를 다시 쓸 수 있다(그 마스터의 keepalive 가 끝낼 때까지). `ssh -O exit` 를 사람 마스터에도 보낼지, 터미널 ssh 에 `ControlPath=none` 을 줄지(2단계 인증 호스트는 매번 묻게 됨) 정해야 한다.
  - tmux 2.1 미만 호스트는 `has-session -t =이름` 을 몰라 재접속마다 「새로 시작됨」이 잘못 뜰 수 있다(검토 지적, 확인 안 함).
  - 「호스트에서 새로 시작됨」은 앱이 켜져 있는 동안의 재접속에서만 안다 — 앱이 꺼진 사이 호스트가 재시작했으면 첫 연결이라 구분 못 한다.
  - 독립 검토(2026-12-02, c9c780e 뒤 남은 낮은 것): ① 대화 id 로만 원격 사본을 고르므로, 같은 UUID 를 로컬에서 resume 한 세션도 원격 사본을 읽는다(기록을 기계 사이에 복사했을 때만) — `pinnedFile` 에 세션 key 를 넘기기. ② 런처가 실패했거나 끝난 저장 원격 세션의 거절 문구도 「still connecting」이다. ③ 원격 연결이 끊긴 채 Terminal → Chat 초안 옮기기는 「입력칸이 안 비었다」로 보인다(실제 이유는 연결).
- Trigger: 원격 세션을 매일 쓰기 시작했을 때, 또는 위 항목 제보.
- Owner: 없음

### 제보에서 별표의 보관한 글을 지목하면 그 글이 실린다 (2f128ff1 store 검수)
- Discovered: 2026-12-22 #470 store 검수.
- Evidence: 「This conversation can't be opened again」 창이나 ★ 목록의 글을 제보 위젯으로 직접 지목하면 요소의 글이 제보에 실린다. Chat 의 글을 지목할 때와 같고, 보관한 글은 이미 `maskSecrets` 를 거쳤다.
- Why deferred: 사람이 직접 고른 요소의 글이라 기존 동작과 같다(팀장 판단).
- Trigger: 제보에 실리는 요소 글의 범위를 바꿀 때 — 별표 창·목록도 같이 정한다.
- Owner: 없음

### 별표 — 같은 대화에 시각·역할이 같은 다른 말이 있을 때 남은 것 (#470 재검수)
- Discovered: 2026-12-22 #470 재검수(chat · store).
- Evidence: 넷이 남는다. 글도 같거나 앞부분일 때 셋 — 끝난 마지막 답이 같은 시각의 더 긴 답으로 되감기면 그 답을 같은 말로 본다 · 16MB 앞(못 읽는 곳)에 똑같은 답이 있으면 읽힌 쪽으로 간다 · 순번이 밀린 같은 말을 다시 별표하고 옛 별을 되돌리면 별이 둘이다(잃는 것은 없음). june 의 실제 기록 683개·말 7,007개에서 그런 쌍은 0쌍이다(시각·역할만 같은 것은 Codex 222쌍, 글은 모두 다름). 글이 다를 때 하나 — 목록에서 별을 끈 뒤 기록이 바뀌어 같은 순번·역할·시각(ms)에 온 다른 답에 다시 별을 달면, 둘 중 하나가 마지막 답일 때 단 별(`mayGrow`)인 경우 `isSameMessage` 가 같은 말로 봐서 빈 행이 사라지고 앞 별을 되돌릴 수 없다(c684a89c 재현, 끈 별 하나만 잃는다). 순번까지 같은 쌍은 실제 기록에서 따로 세지 않았다.
- Why deferred: 앞의 셋은 실제 기록에 없는 전제이고, 넷째는 별을 끈 직후 같은 자리의 기록이 바뀌어야 한다(팀장 판단).
- Trigger: 별표가 다른 말로 갔다는 제보, 또는 에이전트가 턴 id 를 기록에 남기기 시작할 때.
- Owner: 없음

### 폰에서 별표 보기·달기 (952d50ec · 2f128ff1 · c899d111 의 폰 짝)
- Discovered: 2026-12-22. Mac 은 별표 하나로 끝났다(「메시지 태그」 — 사람 결정 12-22: 저장·할 일 구분 없음, [`decisions/0032`](decisions/0032-starred-messages-keep-their-words.md)).
- Evidence: 폰 Chat 에는 별 버튼이 없다(`phoneChatTransport` 에 `stars` 없음). 목업은 별표 리뷰 페이지 8·9번 — 답·내 말의 별, 목록 ⋯ › Starred, 닫힌 세션은 보관한 글만(0009).
- Why deferred: 사람이 「Mac 먼저, 폰은 다음 PR」로 정했다. 폰에 보관한 글을 주는 길이라 접근 규칙(0009·0010)을 같이 봐야 한다.
- Trigger: Mac 별표가 머지된 뒤 바로 다음 PR.
- Owner: 없음

### All sessions — 세션 폴더 여러 개 골라 거르기 · 정렬 바꾸기 (b592c929 남은 것, 기능 요청)
- Discovered: 2026-12-05 대화 d51d99f0 — b592c929 를 닫으며(PR #170·#228·#205·커밋 827389e 로 해소된 부분) 남긴 것.
- Evidence: 지금 All sessions 는 세션 폴더로 묶어 보이기만 하고, 폴더 여러 개를 골라 그것만 보는 거르기가 없다. 순서는 최근 본 순(`orderByRecent`)·고정 순(Tree)뿐이라 다른 정렬(이름·만든 순 등)을 고를 수 없다.
- Why deferred: 거르기 UI(역할/태그 거르기 옆인지)·정렬 종류를 사람이 정해야 한다. 폰 목록도 같은 순서를 따르므로 폰 짝을 같이 정한다.
- Trigger: 다음 기능 회차에서 사람이 모양을 정할 때.
- Owner: 없음

### 세션 삭제 10~20초 되돌리기 (fb-1201 5b9c8949, 기능 요청)
- Discovered: 2026-12-01 fb-1201 트리아지.
- Evidence: 제보 5b9c8949 — 지운 세션(특히 ⌘W)을 아래 알림에서 10~20초 안에 되돌리기. PTY 종료를 늦춰야 해서 세션 수명·탭·관계 정리·Control API close·히스토리 파일 삭제 시점이 함께 바뀐다.
- Why deferred: 방식(종료를 늦춤 vs resume 으로 다시 열기)이 사람 결정.
- Trigger: 사람이 방식을 고를 때.
- Owner: 없음

### 에이전트 카드(A2UI, PR #207) — Chat 에만 그리기 · 테마 다듬기 · 더 넣을 부품 (사람 결정 대기)
- Discovered: 2026-11-28 a2ui-gui-1127 UI 검사(`~/Downloads/_batches/a2ui-1127/review/eli5-agent-card-ui-audit.html` · 테마 전후 목업 `theme-review.html`).
- Evidence: 카드가 어색한 이유 8개를 실측 — 6개는 앱 테마가 `--a2ui-*` 를 일부만 넣은 탓(본문이 14px 로 남음: `--a2ui-font-size-m: 12px` 는 본문에 안 먹음 · 라벨 12px/700 · 설명 글 `<em>` 기울임 · 체크박스·버튼만 8px 안쪽 · 버튼 38/40px · 모서리 4/8 섞임), 1개는 허용 목록이 제목(h1~h5)을 막음, 1개는 위험 버튼 변형이 없음. 목업(캡처 때 CSS 만 씌움)에서 왼쪽 끝 x=369 한 줄 · 버튼 28/28 · 모서리 6 으로 맞음. 기울임과 파란 버튼 테두리는 변수로 못 바꿔 CSS 덮어쓰기가 필요하다(`Button.js` 의 `border: none`).
- Why deferred: PR #207 이 사람 확인 대기(머지 안 함) — 어디에 그릴지부터 사람이 정한다(11-28 「일단 chat 에서만 쓰고 싶고」).
- Trigger: PR #207 을 이어서 손볼 때.
- Fix direction: ① 저장은 인박스(`InboxRequest.ui`)를 그대로 두고 그리는 자리만 Chat 입력칸 위(질문 카드 자리)로 — `ChatTransport` 에 카드 읽기·누르기 메서드, 폰 transport 도 같이(없으면 말없이 숨음 — `.claude/rules/phone-parity-checklist.md`), 인박스에는 「Chat에서 답하기」 한 줄만(추천) ② `AgentUiCard.tsx` `CARD_THEME` 에 본문 12px·라벨 11/400·여백 0·`--a2ui-button-padding: 4px 12px`·모서리 6 + 기울임·primary 테두리 CSS ③ 허용 목록에 Text h4 만 열기 ④ 더 넣을 부품 후보: 세션 링크 칩·문서 링크(앱 전용) > `DateTimeInput` > `Slider` > `Tabs` · `List`(반복 틀 — 막아 둔 이유 0016) · `Image`(16KB 한도로 사실상 불가). 캡처 스펙은 워크트리의 `tests/terminal/_capture-a2ui-usecases.spec.ts`(커밋 안 함, `UC_THEME_MOCK=1`).
- Owner: 없음

### 릴리즈 전체 스위트에서만 지는 시험 두 개 — T160:162 · T40 좁은 창 (부하 간헐)
- Discovered: 2026-11-29 v1.39.0 `release.cjs --build`(78829b7, 37.1분).
- Evidence: 전체 스위트 2005 통과 · 2 실패 — T160 `a failed Codex turn shows why …`(모의 Codex 화면에 「Approaching rate limits」가 안 뜬 채 시간 초과) · T40 `narrow window keeps rows readable`(`[data-related-last-line=…helper…]` 5초 안에 안 보임). 같은 커밋에서 둘만 `--workers=1 --repeat-each=3` → 18/18 통과. 그때 머신 부하 7~92(다른 세션 Electron·claude·tsc). 기록: `~/Downloads/_batches/rel-1390/full-suite-78829b7.log` · `rerun-main.log`.
- Why deferred: 단독에서는 늘 통과해 결함이 아니라 시간 상한·대기 조건 문제로 보이고, 릴리즈가 먼저였다(이번엔 따로 돌린 결과로 `--skip-tests` 빌드).
- Trigger: 다음 릴리즈 빌드에서 둘 중 하나가 또 지면.
- Fix direction: T160 은 모의 화면 문구를 기다리는 시간 상한을 부하에 맞게(또는 화면 대신 모의 출력 파일로 판정), T40 은 Related 창 열림을 먼저 기다린 뒤 마지막 줄을 본다.
- Owner: 없음

### Getting started 「Connect an AI agent」 — 리뷰 nit 3건(#208, 머지 ddd4e34)
- PR 2026-12-12 night-1212: #350 — 머지 대기(사람). 머지되면 이 줄을 닫는다.
- Discovered: 2026-11-28 PR #208 독립 리뷰(서브에이전트, head 1c85200 — important 0 · nit 4, ship-bar independent-verify).
- Evidence: ① 스킬 감지(`skillInstallPaths`, `src/shared/gettingStarted.ts` · `src/main/index.ts` `isSkillInstalled()`)가 `homedir()` 아래 `.claude|.agents|.codex/skills` 만 본다 — 앱의 다른 곳은 `CLAUDE_CONFIG_DIR`·`CODEX_HOME` 을 따르므로, 그걸 쓰고 `~/.agents` 에 스킬이 없는 사람은 4번째 칸이 영영 안 체크된다 ② `GettingStartedCard.tsx` 의 시작 실패 문구(`controlApiError`)가 App 상태에 남아, Settings 에서 API 를 켰다 끈 뒤 옛 오류가 다시 보일 수 있다 ③ `src/main/GettingStarted.ts` `check()` 주석은 「그 칸이 열려 있을 때만 읽는다」인데 실제로는 `ai` 가 미완료인 동안 다른 칸이 열려 있어도 3초마다 플래그 1개 + `existsSync` 3번(비용은 무시할 만함, 주석만 어긋남). (리뷰의 넷째 — 다시 보기 직후 한 확인 동안 「API: Off」 깜빡임 — 은 다음 확인이 고쳐서 뺐다.)
- Why deferred: 머지 기준(T2 GO) 통과 뒤 나온 nit 이고, 기본 설정 사용자에게는 안 보인다.
- Trigger: 4번째 칸이 안 체크된다는 제보(특히 `CLAUDE_CONFIG_DIR` 사용자) · Getting started 를 다시 만질 때.
- Fix direction: ① `skillInstallPaths` 에 `CLAUDE_CONFIG_DIR/skills`·`CODEX_HOME/skills` 를 더하고(환경변수가 있을 때만) T159 유닛에 한 줄 ② API 가 켜진 상태를 받으면 `controlApiError` 를 비움 ③ 주석을 실제 동작에 맞춤.
- Owner: 없음

### Getting started 카드가 좁은 창에서 찌그러진다 — 사이드바가 열린 채 메인 칸이 약 110px 일 때
- Discovered: 2026-11-27 온보딩 4번째 칸 작업(onboarding-1127)의 390 폭 캡처.
- Evidence: 창 폭 390 + 사이드바 열림(256px)이면 메인 칸이 약 110px 라 풀 카드(`w-[360px] max-w-[calc(100%-32px)]`)의 글이 한 글자 폭으로 접힌다 — 4번째 칸을 넣기 **전 판에서도 같다**(`~/Downloads/_batches/onboarding-1127/review/shots/a-fresh-full-390-before.png`). 데스크톱 앱이라 실사용 폭이 아닐 수 있다.
- 제안: 메인 칸이 카드 최소폭(약 240px)보다 좁으면 풀 카드 대신 사이드바 아래 compact 로 보내거나 사이드바를 접는 안내.
- Why deferred: 이번 범위(4번째 칸)가 아니고, 이 폭이 실제로 쓰이는지 사람이 정해야 한다.
- Trigger: 좁은 창 제보가 오거나 앱 최소 창 폭을 정할 때.

### OpenCode — 남은 것: 질문·권한 카드 · fork · `@skill` · 2.x 저장소 · 기본 밖 저장소
- Discovered: 2026-11-27 `feat/opencode-1127` 1차(세션 찾기·재시작 resume·Chat 읽기/보내기/Stop·화면 상태 — T193–T196). 조사 브리프 `~/Downloads/_batches/agents-port-1127/port-opencode.md`.
- Evidence: 질문 패널(`↑↓ select  enter submit  esc dismiss`, 실제 화면 `tests/terminal/fixtures/opencode/opencode-1.18.15-question.*`)은 카드 없이 터미널에서 답한다 — 카드 파서(`promptScreen.ts`)는 Claude·Codex 형식뿐. 권한 화면(`△ Permission required`)은 herdr 규칙만 있고 녹화 못 함(기본 권한이 bash 를 허락). `opencode --session <id> --fork` 가 1.18.15 에 있어 Reply in thread 가 가능. `@skill` 보내기는 ovis `opencode-skill-attach.ts`(Tab 으로 자동완성 받기, 픽스처 필요). 2.x(`session_v2` · 백그라운드 서비스 `service.json`)는 ovis 가 읽지만 이 Mac 은 1.18.15. 리더는 앱 환경의 기본 저장소만 읽는다 — 프로세스가 `OPENCODE_DB` 로 다른 저장소를 쓰면 동기화는 찾아도(lsof) Chat 은 「not found」.
- Why deferred: 1차 범위는 agy 와 같은 「정상 사용」(사람 11-27 「opencode 까지」).
- Trigger: opencode 질문을 Chat 에서 답하고 싶다는 제보 → 녹화한 화면으로 카드 · 권한 화면이 보이면 그때 녹화 · opencode 2.x 로 올리면 `session_v2` 읽기(ovis 2.x 시험 fixme 를 풀면서) · `OPENCODE_DB` 를 쓰는 사람이 나오면 세션에 저장소 경로를 같이 저장.
- 폰: OpenCode 세션도 폰에서는 Terminal 만이다 — `phoneSetup.ts` 의 에이전트 판정 두 줄이 claude·codex 만 본다. agy 와 같은 결함으로 `found-defects.md` 「폰 — agy(Antigravity) 세션에 Chat 이 없다」에 적혀 있고, 그 고침(「Chat 이 읽는 에이전트」 목록 한 곳)이 OpenCode 도 함께 연다.
- Owner: 없음

### OpenCode — 코드 리뷰가 남긴 작은 것 5건 (#210)
- PR 2026-12-12 night-1212: #348 (①②③⑤ — ④ 는 뺌: 앱 env 만 보면 셸 .zshrc 의 OPENCODE_DB·XDG_DATA_HOME 사용자 연결을 지울 수 있다 · 로그인 셸 env 로 판정할지 사람 결정 · 추천 그대로) — 머지 대기(사람). 머지되면 이 줄을 닫는다.
- Discovered: 2026-11-28 `/code-review feat/opencode-1127`(중요 2건은 같은 PR 에서 고침 — 이름 겹침 소거 · 보낸 글 확인).
- Evidence: ① Stop 이 둘째 Esc 를 못 보내도(`esc again to interrupt` 가 1초 안에 안 뜸) `stopped` 를 돌려준다(`ConversationService.ts` `secondEsc`) ② `OpencodeSessionSync.sync()` 가 터미널을 보기 전에 mark·titles·scannedAt 을 저장해, 한 터미널의 SQLite busy 예외가 그 틱 전체를 버리고 30초까지 미룬다 ③ 잘린 제목 비교가 JS UTF-16 `slice(0, 37)` ↔ SQLite `substr` 코드포인트라 37자 근처 이모지 제목은 못 찾는다(`opencodeStore.ts`) ④ `validateCliSessionIds` 가 OpenCode 를 건너뛰어 지운 세션의 묶음이 남는다(재시작마다 `--session ses_gone`) ⑤ 렌더러 `resumeCommand.ts` 의 OpenCode 재시작 명령이 저장된 `cliCommand` 옵션을 빼고 보인다(main 이 치는 것과 다름).
- Why deferred: 리뷰 등급 nit — 정상 사용에선 안 보이거나 드물다.
- Trigger: OpenCode Stop 이 「멈췄다」는데 계속 돈다는 제보 · OpenCode 세션이 Chat 버튼을 늦게 얻거나 못 얻음 · 지운 세션이 재시작마다 열림 → 그 줄부터.
- Fix direction: ① `secondEsc` 가 보냈는지 돌려주고 못 보냈으면 `not_stopped` ② 루프 뒤에 저장하고 터미널마다 try/catch ③ `Array.from(title)` 로 자르기 ④ 앱 저장소를 읽을 수 있고 `OPENCODE_DB`·`XDG_DATA_HOME` 이 없을 때만 지움 ⑤ `opencodeStartCommand` 규칙으로 만들기.
- Owner: 없음

### 폰 ↔ Mac 격차 첫 묶음 ③ — 답 스레드가 폰에서는 칩과 검색으로만 닿는다(☰ Threads 목록이 없다)
- Discovered: 2026-11-28 phone-parity-1128(위와 같음).
- Evidence: 폰 세션 목록은 답 스레드를 뺀다(`phone/sessionListLines.ts:25`, Mac 사이드바와 같은 규칙 1b965ad1). 답 아래 칩은 2026-12-03 phone-gap-1202 에서 들어갔다(T262·T263 — 칩을 누르면 그 스레드 세션의 Chat, 뒤로 = 부모). 남은 것은 Mac 사이드바 💬 Threads 목록(앱 전체 스레드·waiting 배지)의 폰 짝 — 지금 폰에서 「어디서 나를 기다리는 스레드가 있나」는 부모 Chat 을 하나씩 열어야 보인다.
- Why deferred: 폰은 한 화면이라 「옆 칸」을 그대로 못 쓴다 — 칩부터 했다(사람 11-28 순서).
- Trigger: 폰에서 스레드를 못 찾는다는 제보, 또는 다음 격차 묶음을 고를 때.
- Fix direction: ☰ 서랍에 Threads 줄 → 대화 위 패널(Board·Dock 과 같은 틀), 데이터는 main `chat-threads-all`(`allChatThreads` + 인용)을 폰 라우트로. 줄을 누르면 칩과 같은 길(`onOpenThreadSession` — 그 스레드 Chat 으로 push).
- Owner: 없음

### 폰 ↔ Mac 격차 — 세션 공지 보기(결정 0025)
- Discovered: 2026-12-16 세션 공지(`feat/session-notices-1216`).
- Evidence: Mac 은 헤더 확성기 → Notices 탭(`components/Notices/`)에서 공지와 세션마다 보냄·대기·읽음을 본다. 폰(`phone.html`)에는 공지 목록도 만들기도 없다 — 폰 Chat 에는 친 줄이 「Session notice」 표지로 보일 뿐.
- Why deferred: PLAN(clim-notice-1216 §2)이 폰을 이번 범위 밖으로 정했다.
- Trigger: 밖에서 폰으로 공지를 올리거나 확인하고 싶다는 말이 나올 때.
- Fix direction: 읽기는 폰 서버에 `GET /api/phone/notices`(Mac `noticeViews()` 그대로, 보기 전용도 읽음), 만들기·해제는 drive 기기만(0009 고침 필요 — 폰이 세션에 글을 치게 하는 길이다).
- Owner: 없음

### 세션 공지를 매 턴 훅으로 붙이기(결정 0025 의 뒤집기 조건)
- Discovered: 2026-12-16 세션 공지 대화(785305ac) — 사람 결정 「훅은 백로그」.
- Evidence: 공지는 쉴 때 한 번 친다. `/clear`·압축 뒤 에이전트가 잊을 수 있고, 「읽음」은 에이전트가 `clim notices` 를 불렀을 때만 찍힌다. UserPromptSubmit 훅으로 매 턴 붙이는 길은 Claude 만 실측됐다(Codex·agy 는 바이너리 문자열만).
- Why deferred: 사람 결정(PLAN §1 「보류」).
- Trigger: 공지를 잊은 세션 제보, 또는 Codex·agy 훅이 실측될 때.
- Fix direction: Claude → Codex → agy 순. 훅 스크립트는 앱 불변식(파일 스풀·`exit 0`·출력 없음)과 따로 둔 스크립트가 `~/.climanager` 의 공지 사본을 읽어 내보낸다 — 앱이 공지가 바뀔 때 그 사본을 쓴다.
- Owner: 없음

### 세션 공지 전달 — 동시성 상한 없음 · 기록마다 config.json 전체를 다시 씀
- Discovered: 2026-12-17 PR #392 독립 리뷰(낮음).
- Evidence: `NoticeDelivery.tick` 이 대상 세션 모두를 `Promise.all` 로 한 번에 시도하고, `noteSent`·`noteWaiting`·`noteSeen` 이 쓸 때마다 electron-store 가 config.json 전체를 다시 쓴다. 세션 수십 개에 공지 하나면 첫 틱에 세션 수만큼 동시 타자 시도 + 그만큼의 전체 쓰기.
- Why deferred: 실측 세션 수(수십)에서 문제를 본 적이 없다. 칠 수 있는 세션은 쉬는 것뿐이라 실제 동시 타자는 적다.
- Trigger: 세션 50개 이상에서 공지 하나가 앱을 멈칫하게 했다는 제보, 또는 config.json 쓰기 시간을 잴 일.
- Fix direction: 틱당 동시 시도 상한(예: 4) + 한 틱의 기록을 모아 한 번에 쓰기(`NoticeStore` 에 묶음 쓰기).
- Owner: 없음

### 세션 공지 — 「until released」 공지가 있으면 3초 타이머가 해제까지 계속 돈다
- Discovered: 2026-12-17 PR #392 독립 리뷰(낮음).
- Evidence: `NoticeDelivery.live()` 는 살아 있는 공지가 하나라도 있으면 참이라 해제까지(며칠이어도) 3초마다 틱이 돌고, 틱마다 저장소(`store.list()`·세션 목록)를 몇 번 읽는다. 보낼 게 없어도 돈다 — 새로 열린 세션을 알려 주는 사건이 없어서(결정 0025).
- Why deferred: 틱 하나는 읽기뿐이라 싸다고 봤고, 비용 실측은 안 했다.
- Trigger: 「until released」 공지를 둔 채 앱 CPU·전력 소비 제보, 또는 세션 생성 사건이 생길 때.
- Fix direction: 보낼 세션이 없으면 간격을 늘리고(예: 30초), 세션이 열리거나 에이전트가 붙는 사건(`add-session`·`cli-session-detected`)에서 `poke()`.
- Owner: 없음

### 세션 공지 글의 제어 문자를 거르지 않는다 · bracketed paste 를 안 켠 프로그램엔 줄마다 제출
- Discovered: 2026-12-17 PR #392 독립 리뷰(낮음).
- Evidence: `checkNoticeText` 는 길이·빈 글만 본다. 글에 ESC·`ESC[201~` 가 있으면 그대로 터미널에 들어가 붙여넣기 끝을 속이거나 화면을 바꿀 수 있다. 여러 줄 글은 `encodeText` 가 bracketed paste 를 안 켠 프로그램에 줄마다 `\r` 로 보내 줄마다 제출된다.
- Why deferred: 공지를 쓰는 건 이 Mac 의 사람이나 토큰을 가진 API 호출자뿐이다(같은 신뢰 경계).
- Trigger: 제어 문자가 든 공지가 화면을 깨뜨린 사례, 또는 Control API 글 입력 검사를 손볼 때.
- Fix direction: 공지 글에서 C0·C1 제어 문자(줄바꿈 빼고)를 거절하거나 지움, 여러 줄은 한 줄로 접기(줄은 ` · `).
- Owner: 없음

### 세션 공지 저장값 — `isNotice` 가 최상위 모양만 본다
- Discovered: 2026-12-17 PR #392 독립 리뷰(낮음).
- Evidence: `NoticeStore.all()` 의 `isNotice` 는 id·text·target 정도만 확인한다. 사람이 config.json 을 손으로 고쳐 `target`·`sessions` 안쪽 모양이 틀리면 `targetMatches`·`viewNotice` 가 틱마다 예외를 던질 수 있다.
- Why deferred: 앱만 쓰는 값이고 손으로 고친 사례가 없다.
- Trigger: 공지 틱 예외 로그(`[notices] tick failed`) 한 건.
- Fix direction: 읽을 때 `checkNoticeTarget` 으로 대상까지 검사하고, 틀린 공지는 버리거나 그 칸만 고친다(다른 저장소의 방어 읽기처럼).
- Owner: 없음

### 세션 공지 — 확인과 타자 사이에 에이전트가 끝나면 셸로 들어갈 틈
- Discovered: 2026-12-17 PR #392 독립 리뷰(낮음).
- Evidence: `deliverNotice` 는 화면·앞 프로그램(`agentInFront`)을 본 뒤 `typeForChat` 으로 친다. 그 사이(수십 ms)에 에이전트가 끝나면 공지 줄이 셸 명령으로 들어갈 수 있다. Chat 보내기도 같은 틈이 있다.
- Why deferred: 틈이 짧고, 줄이 `[Notice · …]` 로 시작해 셸에선 대개 「command not found」로 끝난다.
- Trigger: 공지 줄이 셸에서 실행된 사례 한 건.
- Fix direction: 타자 직전 `foregroundProgram` 을 한 번 더 보거나, 셸 앞이면 쓰지 않는 쓰기 경로(pty 앞 프로세스 그룹 확인)를 둔다. 결정 0025 「Never」 줄에도 적었다.
- Owner: 없음

### 폰 ↔ Mac 격차 — 폰 Board 줄에 마지막 줄·시각이 없다
- Discovered: 2026-12-02 에이전트 시각화 r3 PR3(폰 Board — ☰ → Board, T244·T245). 목업 A-폰: `~/Downloads/_batches/standup-1201/review-agent-viz/shots/r2-phone.png`.
- Evidence: 폰 Board(`src/renderer/src/phone/PhoneBoardPanel.tsx`)는 `/api/phone/sessions` 가 이미 주는 값(상태·이름·작업 영역·질문·오류)만 그린다. 목업 카드의 마지막 줄·시각·짧은 id 는 Mac Board 가 `peekSessions` 로 읽는 값이라 폰 응답에 없다. 팀장 칸(Group Lead)은 일부러 안 했다 — 폰은 한 화면이라 칸 여럿을 가로로 못 두고, 팀장별 묶음은 폰 목록의 Tree 가 이미 한다.
- Why deferred: 이번 범위가 폰 렌더러만(서버 `src/main/phone/**` 변경 없음). 마지막 줄은 세션마다 화면을 읽는 비용이라 목록 폴링(3초)에 그대로 얹을지부터 재야 한다.
- Trigger: 폰 Board 에서 「무엇을 하는지」가 안 보인다는 말이 나올 때.
- Fix direction: Board 가 열려 있을 때만 부르는 따로 된 경로(`GET /api/phone/board` 등)로 Mac Board 의 peek 값(마지막 줄·`lastOutputAt`)을 가려서(`maskLine`) 준다 — 목록 응답은 그대로.
- Owner: 없음

### 플러그인 확장 자리 더 — 지금은 서버 · 칸(탭·분할) · Chat `@` 셋뿐
- Discovered: 2026-11-29 talk-paseo-plugins-1124 화면 리뷰 P-4 사람 코멘트 「chat 말고도 플러그인으로 사용할수 있는게, 어떤게 있고」.
- Evidence: 계약(`docs/architecture/plugins.md`)의 부분은 `server`·`panel`·`mentions` 셋. Paseo 에 있고 여기 없는 자리(배치 노트 §2): 세션 수명주기 훅(열림·턴 끝·질문 대기), 테마, 사이드바 칸, 명령 팔레트·`/` 명령, 상태·사용량 칸, 에이전트 열 때 env·MCP 얹기.
- Why deferred: 1차는 남의 코드가 닿는 곳을 셋으로 좁혔다(결정 0016) — 자리마다 신뢰 표면이 늘어난다.
- Trigger: 실제 플러그인이 그 자리를 원하는 요청(예: 턴 끝에 알림을 보내는 플러그인).
- Fix direction: 훅은 읽기 전용 알림(서버 메서드 `events.*`)부터 — 앱 동작을 막거나 바꾸지 않는다. 테마는 코드 없는 데이터 파일로. 자리마다 0016 「Consequences」를 함께 고친다.
- Owner: 없음

### 플러그인 자동 업데이트 — 지금은 사람이 Check for update 로만 옮긴다
- Discovered: 2026-11-29 talk-paseo-plugins-1124 화면 리뷰 P-3 사람 코멘트 「자동 업데이트는 백로그로 해줘 일단 좋아」.
- Evidence: GitHub 플러그인은 커밋 하나에 고정되고(`userData/plugins/<id>/<commit>`), 판을 옮기는 길은 Settings › Plugins 줄의 Check for update → diff → Update 하나뿐이다(`PluginInstaller.previewGithub(update)`, T219). 주기적으로 새 커밋을 확인하는 코드는 없다.
- Why deferred: 1차는 남의 코드가 사람 모르게 바뀌지 않는 것을 우선했다(결정 0016) — 자동으로 옮기면 diff 를 본 사람이 없는 코드가 돈다.
- Trigger: 설치한 GitHub 플러그인이 여럿이 되어 손으로 확인하기 번거롭다는 요청, 또는 플러그인 쪽 보안 수정이 늦게 반영된 사례.
- Fix direction: 먼저 「새 판 있음」 표시만(하루 한 번 `git ls-remote`, 받지 않음 — 줄에 점·Check for update 강조). 자동 적용은 그다음, 플러그인마다 켜는 스위치 + `network`·`server` 가 바뀐 판은 자동 적용하지 않고 묻기. 0016 「Consequences」를 함께 고친다.
- Owner: 없음

### 플러그인 검토·인증 — 차단 목록 → 검토 목록·검토 카드·인증 배지
- Discovered: 2026-12-02 talk-plugin-market-1202 사람 결정 「다른 인증은 백로그」(결정 0019).
- Evidence: Browse(위 항목)는 검토 없이 topic 만 본다. 비교한 운영 방식(배치 노트 `~/Downloads/_batches/talk-plugin-market-1202/notes.md`): Paseo = 저장소 + 실행 없는 사람·봇 검토 + 커밋/해시 고정 + `review` 카드(점수·확인한 것·쓰는 능력) + 손으로 고른 featured + 원작자 확인 뒤 삭제 / Raycast = 한 저장소 PR 검토 / VS Code = 스스로 게시 + 인증된 게시자(도메인·6개월·팀 심사).
- Why deferred: 공개 플러그인이 0개(12-02 GitHub 코드 검색) — 검토 체계를 받을 제출이 없다. 검토는 판마다 계속되는 일이다.
- Trigger: 0019 Reversal — Browse 에서 악성·기만 플러그인 발견, 사람들이 승인 창을 안 읽고 설치한다는 말, 또는 별 정렬이 쓸모없을 만큼 많아질 때.
- Fix direction: ① 차단 목록(앱이 읽는 저장소 목록 — 숨기고 설치 거절)부터. ② 검토 목록 저장소(`index.json`, 항목마다 커밋, PR 검토)와 Browse 의 「Reviewed」 묶음·검토 카드. ③ 인증 배지는 그 뒤. 각 단계에서 0019 를 고친다.
- Owner: 없음

### 플러그인 설치 — 저장소 하위 폴더의 매니페스트를 못 읽는다
- Discovered: 2026-12-02 talk-plugin-market-1202 — 첫 공개 후보 auth-queue 가 `plugin/` 하위 폴더에 있었다.
- Evidence: `PluginInstaller.previewGithub` 는 clone 루트의 `climanager-plugin.json` 만 읽는다(`readManifestIn(staging)`), `parseGithubSpec` 은 `…/tree/<ref>/<path>` 의 경로를 ref 로 붙인다.
- Why deferred: 12-03 사람 결정 「스킬 가이드에 올리면」 — 코드 대신 작성 가이드(`climanager-plugin` 스킬 5번 「공유·게시」)에 「매니페스트는 저장소 맨 위, 하위 폴더 파일은 `plugin/server.mjs` 처럼 경로로 가리킨다」를 적었다. auth-queue 는 그렇게 공개했다(`woorichicken/auth-queue` — 맨 위 매니페스트 + `plugin/…` 경로, 저장소 전체가 복사돼 `../scripts` import 도 산다). 매니페스트 검사는 앱 `parsePluginManifest` 로 통과.
- Trigger: 맨 위에 매니페스트를 둘 수 없는 저장소(한 저장소에 플러그인 여럿 · 모노레포)를 올리고 싶다는 요청.
- Fix direction: 스펙에 경로(`owner/repo@ref:path` 또는 `…/tree/<ref>/<path>` 를 ref·path 로)를 받고, 매니페스트·파일 목록·복사 범위를 그 폴더로. Browse 는 topic 저장소의 루트만 보므로 0019 에 「하위 폴더는 루트에 경로 표시 파일」 같은 규칙을 같이 정한다.
- Owner: 없음

### 패널 피드백 (#324) 머지 전 독립 검증 MINOR 5건

- **무엇**: ① 피드백 저장 IPC(`plugins-feedback-save`)에 속도 제한이 없다 — 플러그인당 최대 200건 × 그림 4MB 까지 쌓일 수 있다. ② 플러그인을 지워도 `userData/plugin-feedback/<id>/` 가 남아, 같은 id 로 다시 깔면 옛 피드백을 이어받는다(의도 — `docs/architecture/plugins.md` 「Panel feedback」에 적힘. 바꾸려면 그 문서부터). ③ `plugins-feedback-capture` 가 영역을 플러그인 칸으로 제한하지 않는다 — 렌더러를 믿는 0016 모델 안이지만 `capturePage` 노출이 넓어진다. ④ T372 경로 탈출 시험의 미끼 파일이 원래 닿지 않는 자리에 있어, id 정규식을 빼도 시험이 통과한다(시험이 아무것도 증명하지 않음). ⑤ 목록의 수정 칸이 `onBlur` 저장과 Esc 취소를 둘 다 가진다 — 지금은 React 배치로 Esc 가 이기지만 순서에 기대는 구조다.
- **결함 아님**: 리뷰어 MAJOR 「API 의 `capturePath` 가 절대 경로」 — 기존 API 도 절대 `cwd`·경로를 주고, 로컬·토큰 전용이다.
- **근거**: 2026-12-06 대화 세션 85cc1510 이 띄운 독립 검증(GO · 막을 결함 0) · PR #324(bcf7fe5) · `pluginsSetup.ts` IPC · `PluginFeedbackStore.ts` · `tests/terminal/t372-plugin-feedback-unit.spec.ts` · `PluginFeedbackList.tsx` `FeedbackRow`.
- **트리거**: ④ 는 이 저장소 시험을 손볼 때 먼저(미끼를 정규식이 막는 자리로 옮기고, 정규식을 뺀 빌드에서 실패를 본다). ①③ 은 공개(GitHub) 플러그인에 피드백을 켜는 요청이 오면. ⑤ 는 수정 칸이 저장되지 않았다·취소가 안 먹었다는 제보.

### 패널 피드백 (#324) 독립 검토 MINOR 3건

- **무엇**: ① 지목 중 다리가 `mousemove` 마다 `hover` 를 보낸다(로그 메시지의 초당 상한이 없음 — 빠르게 움직이면 창이 그만큼 다시 그림) ② 그림이 4MB 를 넘으면 조용히 빠지고(`capture: false`) 시트에 말이 없다 ③ 깨진 JSON 한 건은 목록에서 빠지지만 `remove()` 로도 못 지운다(`get()` 이 못 읽음 — 폴더에 남음).
- **근거**: 2026-12-06 harsh-critic 독립 검토(GO, BLOCKER·MAJOR 0) · `pluginPanel.ts` 다리 mousemove · `PluginFeedbackStore.ts` `CAPTURE_MAX_BYTES`·`remove`.
- **트리거**: 피드백을 쓰는 플러그인에서 지목이 버벅인다는 제보, 또는 손으로 고친 피드백 파일이 지워지지 않는다는 제보.

### 플러그인 개발 — 에이전트가 Restart 를 부를 길이 없다 (로그·피드백은 닫음)
- PR 2026-12-12 night-1212: #354 — 머지 대기(사람). 머지되면 이 줄을 닫는다.
- Discovered: 2026-12-06 talk-plugin-dev-feedback-1206 사람 고민 「플러그인을 만들 때 피드백을 어떻게 전달하고, 에이전트와 어떻게 주고받으며 진행해야 하는지 모르겠다」.
- 닫은 것: ① 로그 API — #318(`8f7154a`, `GET /v1/plugins` · `GET /v1/plugins/:id/log` · 패널 오류 `[panel]`, T371). ② 패널 피드백 — feat/plugin-feedback-1206(탭·분할 칸 머리 버튼 → 지목 → 한 줄 → `userData/plugin-feedback/<id>/` 0600 · `GET /v1/plugins/:id/feedback?open=1` · `POST …/:fid/working` · `POST …/:fid/done` · MCP 셋 · `window.climanager.feedback.open()`, 0016 고침 2026-12-06, T372·T373). 폴더 플러그인은 기본 켬, GitHub 고정은 매니페스트 `"feedback": true` 일 때만(사람 결정 12-06).
- Evidence(남은 것): 에이전트 혼자 할 수 있는 검증은 `climanager-plugin` 스킬의 `check-plugin.mjs --run` 까지 — 고친 뒤 서버를 다시 띄우는 Restart 와 그려진 패널 보기는 여전히 사람이 탭 머리에서 누른다. 피드백 처리 순서(목록 → 고침 → Restart → done)의 Restart 칸이 사람 손이다.
- Why deferred: 로그 API(#318)·피드백(위)에서 범위를 나눴다 — Restart 는 「같이 넣을지 따로 정한다」로 남겼다.
- Trigger: 에이전트가 피드백을 처리하다 Restart 를 사람에게 부탁하는 일이 되풀이될 때.
- Fix direction: `POST /v1/plugins/:id/restart`(Settings·탭의 Restart 와 같은 `PluginManager.restart`) + MCP `restart_plugin`. 결과는 상태·이유만.
- Owner: 없음

### 플러그인 설치할 때 그룹의 어느 기기까지 같이 할지 고르기 (2026-12-23 사람 요청: 백로그)
- Discovered: 2026-12-23 스탠드업 플러그인(`standup-todos`·`standup-notes`)을 june 에 설치하려다. 사람: 「플러그인 설치할때, 그룹 단계에서 어디까지 같이 할지 설정하는게 있어야할거 같음」.
- Evidence: 설치 목록은 맥마다 따로다(`src/main/plugins/PluginManager.ts` 의 store `plugins`). june 은 `GET /v1/plugins` 가 `{ enabled: false, plugins: [] }` 였다 — 맥이 셋이면 설치·전역 스위치를 세 번 한다. 결정 0034·0035 의 그룹이 나누는 것(공지·Autocron·체크리스트·Loop·인박스)에 플러그인은 없다.
- Why deferred: 그룹(0035)이 아직 제안 상태이고 조각 1 이 안 나왔다. 플러그인은 그 맥에서 프로그램을 돌리므로, 한 맥의 승인으로 다른 맥에 설치해도 되는지는 0016(사람이 설치 창에서 승인)을 고치는 결정이 먼저다.
- Trigger: 0035 조각 1(이미 등록된 맥들의 그룹)이 릴리즈될 때.
- Fix direction: 설치 창에 「어디에」 — 이 맥만(기본) · 그룹의 맥 골라서 · 그룹 전체. 정할 것: ① 한 번의 승인으로 되나, 맥마다 승인하나 ② 업데이트·끄기·지우기도 같이 가나 ③ 나중에 들어온 맥에도 설치하나 ④ 폴더 설치(`source.kind: 'folder'`)는 그 경로가 상대 맥에 없을 수 있다 — GitHub 설치만 되게 하거나 경로를 먼저 확인 ⑤ 토큰 같은 비밀은 옮기지 않고 「이 맥에는 설정이 필요함」을 보인다 ⑥ 꺼진 맥은 켜지면 이어서. 폰은 붙은 맥의 것을 쓰면 되므로 따로 고를 것이 없다.
- Owner: 없음

### 폰 ↔ Mac 격차 — 플러그인(`@` 묶음·패널)이 폰에 없다
- Discovered: 2026-11-29 talk-paseo-plugins-1124 사람 결정 「1차는 Mac 만, 백로그에 적기」(결정 0016).
- Evidence: `ChatTransport.listPluginMentions` 는 선택 메서드고 Mac 만 구현한다(`utils/electronChatTransport.ts`). `phone/phoneChatTransport.ts` 에 없어 폰 `@` 메뉴에 플러그인 묶음이 말없이 없다. 패널은 Mac 창의 `climanager-plugin:` 칸과 다리(`PluginPanelView.tsx`)로만 그린다 — 폰 서버(0009)에는 경로가 없다.
- Why deferred: 폰이 플러그인 서버를 부르게 하는 것은 0009(폰은 정해진 경로만) 를 넓히는 일이라 그 결정과 함께 정한다.
- Trigger: 폰에서 플러그인 `@` 묶음·패널을 쓰고 싶다는 사람 요청.
- Fix direction: `@` 묶음 먼저 — 폰 서버 `GET /api/phone/chat/<id>/plugin-mentions?q=`(drive·watch 둘 다 읽기만, main `PluginManager.mentions` 그대로). 패널은 0011 의 `/doc/` 처럼 토큰 경로 + 다리를 폰 서버에 — 0009 갱신이 먼저.
- Owner: 없음

### 폰 ↔ Mac 격차 — 아직 정하지 않은 줄(폰에 필요한지부터)
- Discovered: 2026-11-28 phone-parity-1128 격차표(`~/Downloads/_batches/phone-parity-1128/eli5-phone-parity.html` 4번 패널 — 로컬, 커밋 안 함).
- Evidence(origin/main 307ee78): 폰에 없는 것 — ~~`@` 파일 찾기~~(2026-12-03 이름만·금지 목록 뺌으로 넣음 — 0010 고침, T260·T261) · 세션 폴더 만들기(옮기기는 2026-12-03 넣음 — T264·T265) · Related 창 · Autocron·Loop·Git·Diff·포트. 이미 따로 적힌 것: 「세션 역할·태그 2차」 · 「폰 받아쓰기」 · 「폰 페이지 — Mac 기능 전반」(체크리스트).
- 2회차(11-28, 사람 「꽤 다른점이 있었는데」 → 「이건 수정하면 될거 같은데」): 빨간 점 · 「Collapse work」 · Back to Chat 띠 · 줄 ⋯ Copy Session ID 는 고쳤다(T210). 남은 것:
  - **터미널 링크(http·세션 링크)** — Mac 은 `@xterm/addon-web-links`(`TerminalView.tsx`), 폰 `usePhoneTerminal.ts` 엔 없다. 그냥 붙이면 안 된다: 폰 터미널은 `transform: scale()` 로 그려져(`PhoneTerminal.tsx` `phone-term-host`) xterm 의 칸 계산(`getCoordsRelativeToElement` — `getBoundingClientRect` 를 축소 안 한 칸 폭으로 나눈다)이 틀린 칸을 짚고, 「화면 폭으로 감싸기」·위 히스토리 칸은 xterm 이 아니라 따로 그린다. 세 보기에서 탭 → 칸 → 링크를 직접 풀어야 해서 M. 파일 경로 링크는 0010 밖.
  - ~~**고정(Pin)·세션 폴더로 옮기기**~~ — 2026-12-03 phone-gap-1202 에서 넣음(결정 0009 고침, T264·T265 — 줄 ⋯ Pin to Top·Move to Folder ▸, drive 만). 폴더 만들기·이름·지우기·워크스페이스 옮기기·끌어 놓기는 Mac 만으로 둔다. Copy Path 는 Mac 절대 경로가 폰으로 나가서 안 한다(Dock 도 경로를 안 보낸다).
  - ~~**인박스 요청 → 폰 알림·목록 점**~~ — 2026-12-24 넣음(결정 0009 고침, T1030~T1034). 줄에서 바로 답하는 칸(Mac 의 Reply)은 없다 — 줄을 누르면 그 세션 Chat.
  - **헤더 ‹ › 뒤로·앞으로 · 상위 세션 바로가기 · Search Files · System Monitor(줄 관리)** — 폰은 한 화면이라 ‹ › 는 브라우저 뒤로 가기와 겹친다. Search Files 는 0010(대화가 이름 댄 파일만), 줄 관리는 0014 범위라 결정이 먼저.
- Why deferred: 사람이 고른 첫 묶음(②·③ 과 agy) 밖. (`@` 파일·`@` 세션·고정·폴더로 옮기기는 2026-12-03 phone-gap-1202 에서 닫음.)
- Trigger: 사람이 그 줄을 폰에서 찾거나, 첫 묶음이 끝났을 때 이 목록에서 다음을 고른다.
- Fix direction: 하나씩 이 항목에서 떼어 제 항목으로 옮긴다. 새 기능 PR 은 `.claude/rules/phone-parity-checklist.md` 의 「폰:」 한 줄을 적는다.
- Owner: 없음

### clim 에 질문 카드 읽기·답하기(B2) — Control API 경로가 없다
- Discovered: 2026-11-29 cli-gap-1129 조사(`~/Downloads/_batches/cli-gap-1129/reports/cli-gap.md` B2 — 진행 추천·상위 5 의 다섯째). 같은 회차에 B1·B3·B6 은 #224 로 넣고 B2 는 크기(M) 때문에 뺐다.
- Evidence: 앱은 `promptScreen.readPrompt` 로 질문 메뉴를 카드로 읽고 `prompt-answer` IPC 가 서명을 다시 확인한 뒤 키를 보낸다(Chat 카드). Control API 에는 이 둘이 없어 AI 는 `clim read` 로 화면을 보고 `--keys down,enter` 로 키 순서를 짐작한다 — 메뉴가 바뀐 뒤에 답할 수 있다.
- Why deferred: 이번 회차 범위(S 크기 먼저) 밖. 키 순서·서명은 Chat 카드 경로를 그대로 써야 해서 T73·T112 수준의 시험이 같이 필요하다.
- Trigger: AI 가 질문 메뉴에 잘못 답한 사례가 나오거나, 팀장 세션이 질문 대기 세션에 자동으로 답해야 할 때.
- Fix direction: `GET /v1/sessions/:id/prompt` → `ConversationService` 의 카드(보기·강조·서명) · `POST /v1/sessions/:id/prompt` `{ signature, choice | text }` → `prompt-answer` 와 같은 서명 확인(바뀌었으면 409 `prompt_changed`). MCP 도구 둘 · `clim prompt` · 폰 아님(0009).
- Owner: 없음

### `check:publish` 의 「unpushed release commit」이 `docs(release-todos)` 커밋을 릴리즈로 읽는다
- PR 2026-12-12 night-1212: #342 — 머지 대기(사람). 머지되면 이 줄을 닫는다.
- Discovered: 2026-11-28 fb-1128 팀장 — `git switch -c <브랜치> origin/main` 으로 딴 브랜치(upstream = origin/main)에서 ship-bar `check:publish` 가 exit 1.
- Evidence: `scripts/prepublish-check.cjs:194-205` — `@{upstream}..HEAD` 커밋 제목을 `/릴리즈|release|chore: v\d/i` 로 보고, `docs(release-todos): …` 한 줄이 걸려 FAIL. upstream 을 제 원격 브랜치로 바꾸자(`git branch -u origin/<브랜치>`) 통과. 같은 회차 sidebar 브랜치는 처음부터 제 원격을 추적해 통과했다.
- Why deferred: 이번 범위(제보) 밖이고, 우회(upstream 바로잡기)가 한 줄이다.
- Trigger: 다음에 이 FAIL 을 또 보거나 prepublish-check 를 만질 때 → 정규식을 버전 꼴(`release v\d`·`chore: v\d`·`릴리즈 \d`)로 좁히고, upstream 이 기본 브랜치면 그 검사를 건너뛴다. 시험: `release-todos` 제목 커밋은 통과 · `chore: v1.39.0` 은 FAIL.
- Owner: 없음

### Grok CLI(`grok`, xAI Grok Build) 붙이기 — 설치·실제 화면 녹화가 먼저
- Discovered: 2026-11-27 `/opensource` 조사(사람: 「opencode 까지 하고 나머지는 백로그로」). 브리프 `~/Downloads/_batches/agents-port-1127/port-grok.md`(ovis 175d24c MIT · herdr e8d7d97 Apache-2.0).
- Evidence: 설치 `curl -fsSL https://x.ai/cli/install.sh | bash` → `~/.grok/bin`, 데이터 `$GROK_HOME` 또는 `~/.grok`(이 Mac 에 없음). 대화 `<home>/sessions/<cwd 그룹>/<id>/updates.jsonl` — ACP `session/update` 줄(`user_message_chunk`·`agent_message_chunk`·`tool_call`/`tool_call_update`(toolCallId 로 합침)·`turn_completed`·`rewind_marker`). 재시작 `grok --resume <id>`, fork 없음. 멈추기는 Esc 가 아니라 Ctrl+C(권한 패널에서 Esc 는 포커스만 옮김), 작업 중 Enter 는 대기열. **세션 묶기가 가장 어렵다** — grok 은 옛 세션의 `events.jsonl` 도 계속 열어 두어 `lsof` 만으로는 못 고르고, ovis 는 herdr 훅(`~/.grok/hooks/herdr.json`, `SessionStart` 만 — 따로 소유한 파일이라 0002 와 충돌 없음)에서 id 를 받는데 TUI 안 `/resume` 은 훅이 안 불린다. 화면 규칙 herdr `grok.toml` 13개(작업 중 `⠋… [stop]`·`esc:cancel`, 질문 `┃ N (○)`). 옮길 원본 시험: `grok.test.ts` 48건 중 순수 파싱 약 15 + 픽스처 4개.
- Why deferred: 이 Mac 에 grok 이 없어 형식·화면이 전부 ovis 가상 픽스처와 herdr 글에서 왔다 — 실측 없이 옮기면 옛 가정을 들여온다(`opensource` 이식 3단계).
- Trigger: 사람이 grok 을 설치하면 → 프롬프트·도구·`/resume` 한 번씩 실제 `updates.jsonl`·화면·`lsof` 캡처 → agy 와 같은 1차(읽기 Chat·세션 찾기·resume, 모호하면 안 묶음).
- Owner: 없음

### Devin CLI(`devin`) 붙이기 — 설치·로그인·실제 화면 녹화가 먼저
- Discovered: 2026-11-27 같은 조사. 브리프 `~/Downloads/_batches/agents-port-1127/port-devin.md`.
- Evidence: 대화는 SQLite `~/.local/share/devin/cli/sessions.db`(`sessions`·`message_nodes`·`tool_call_state`, 보이는 대화는 `main_chain_id` 조상만, 노드 `created_at` 은 믿을 수 없음, ovis `server/devin.ts:60`). 스키마가 닫힌 바이너리 것이라 3000.11 ↔ 3000.12 사이에도 달라졌다 — 읽기는 안 되는 쪽으로 닫아야 한다. 세션 id 는 ovis 가 `devin acp` 자식의 `session_locks/<id>.lock` flock 으로(리눅스 `/proc` 전용) — macOS 는 `ps`+`lsof` 로 agy 처럼 하되 미실측. 재시작 `devin --resume <id>`, fork 는 앱 안 `/fork` 뿐. 멈추기 Esc 두 번(약 150ms, ovis `src/lib/hermesStop.ts:47`) — 우리 `ESC_TO_INTERRUPT` 가 「esc twice to interrupt」를 못 잡는다. herdr `devin.toml` 7규칙(신뢰 `Do you trust the authors of this directory?` · 권한 `approve once`). 옮길 원본 시험 약 30건(`devin.test.ts` 25 · `devin-session.test.ts` 6 + 스킬).
- Why deferred: 이 Mac 에 없고 `devin auth login` 이 필요하다(픽스처에 「Free plan」 — 유료 아닐 가능성, 미확인).
- Trigger: 사람이 설치·로그인하면 → 실제 DB·화면·lock 캡처 → agy 와 같은 1차. `node:sqlite` 읽기는 opencode 이식(`feat/opencode-1127`)이 먼저 깐 길을 쓴다.
- Owner: 없음

### 사용량이 두 출처로 갈려 보인다 — 앱 값과 agent-swap 값을 한 목록으로 (플러그인 작업 뒤)
- Discovered: 2026-11-27 CLI 팀장 대화 세션(`~/Downloads/_batches/talk-resource-usage-1126/notes.md` 「11-26 실측」).
- Evidence: 폰 `src/renderer/src/phone/PhoneUsagePanel.tsx` 가 「Claude Code」·「Codex」(앱 `UsageTracker`)와 「agent-swap accounts」·「Codex (agent-swap)」(`src/main/phone/phoneUsage.ts` 의 `aswap list --json`)를 칸을 나눠 따로 그린다. 데스크톱 `src/renderer/src/components/UsageIndicator.tsx` 는 앱 값만 읽는다. 앱의 Claude 값은 statusLine 브리지가 마지막으로 받은 페이로드 하나(계정 표시 없음, 쉬는 세션은 갱신 안 함)라, statusLine 을 래핑하지 않은 Mac 에서는 비어 있다(11-26 이 Mac: statusLine = omc-hud). 같은 날 aswap 은 work 7d 98% · codex·muse `timed out`.
- 제안(대화에서 낸 것): 숫자 출처를 하나로 — agent-swap 이 있으면 그것, 없으면 앱 값을 같은 모양으로. 계정마다 한 줄(「work 98% · 리셋 · n분 전」), 데스크톱·폰이 같은 데이터를 쓴다. 앱 값만 따로 있는 칸은 없앤다.
- Why deferred: 사람 결정 11-27 — 「플러그인으로 해결해 보고 싶다, 플러그인 작업 이후로」.
- Trigger: 플러그인 작업이 끝나 사용량을 플러그인이 낼 수 있게 되면 — 이 제안을 그 설계에 맞춰 다시 본다. codex·muse 시간 초과는 agent-swap 쪽 몫(agent-swap 팀장).
- Owner: 없음

### agy 동기화의 `lsof` 에 시간 제한이 없다 — 한 번 걸리면 agy 대화 찾기가 멈춘다
- PR 2026-12-12 night-1212: #343 — 머지 대기(사람). 머지되면 이 줄을 닫는다.
- Discovered: 2026-11-25 v1.38.0 릴리즈 전 독립 리뷰(harsh-critic, v1.37.0..35e7914 전체 diff — `~/Downloads/_batches/rel-1380/review-harsh-critic.md`).
- Evidence: `src/main/AgySessionSync.ts:201` `readOpenFiles` 의 `execFile('lsof', …)` 에 `timeout` 이 없다. 응답이 안 오면 `running` 래치가 true 로 남아 다음 틱이 모두 건너뛴다. `ClaudeSessionSync` 도 같은 꼴(기존 설계)이라 실제로 걸린 사례는 아직 없음 — lsof 가 멈추는 건 대개 네트워크 마운트.
- Why deferred: 릴리즈를 막는 결함이 아니고(BLOCK 0) 실측 사례가 없다.
- Trigger: 「agy 세션 재시작 resume·Chat 이 어느 순간부터 안 된다」 제보, 또는 이 Mac 에 네트워크 볼륨을 붙여 쓰게 될 때 — 두 동기화 모두 `execFile` 에 `timeout: 10_000` 과 실패 시 래치 해제를 넣는다.
- Owner: 없음

### agy 판정 다듬기 — 점자 스피너 범위 · `>` 프롬프트 셸의 흐린 글 · 복원 감시 60초 · 목록의 hidden 표시
- Discovered: 2026-11-25 v1.38.0 릴리즈 전 독립 리뷰(같은 파일, NIT 2~5).
- Evidence: `screenLines.ts:52` `AGY_SPINNER_ROW` 가 점자 전체(npm 진행 바도 씀)를 받는다 — cancel 꼬리와 AND 라 오탐은 드묾 · `TerminalMirror.ts:437-443` greyHint 가 첫 줄 `>` 로 agy 를 추정해 `PS1='> '` 셸의 bright black 글을 추천으로 볼 수 있음 · `index.ts:1539` agy 복원에도 신뢰 질문 감시가 60초 돎(해 없음) · `ControlApiService.ts:521-523` `scope=all` 이 Autocron 숨김 세션을 돌려주지만 응답에 `hidden` 필드가 없다.
- Why deferred: 넷 다 해가 작거나 드문 경우다.
- Trigger: 「입력하지 않은 글이 추천으로 보인다」·「npm 설치 화면이 작업 중으로 보인다」 제보, 또는 AI 가 숨김 세션을 사람이 연 세션으로 착각한 기록이 나오면.
- Owner: 없음

### 세션 역할·태그 2차 — 폰 목록·Related·탭 줄 표시, 거르기 켠 채 새 세션
- Discovered: 2026-11-25 세션 역할·태그 구현(decision 0015, feat/session-role-tags-1125).
- Evidence: 1차는 Mac 사이드바 줄(아이콘 자리·작업 영역 글 뒤 태그)·우클릭·탭 메뉴·편집 창·All sessions 거르기·Control API/MCP 만. 폰 목록 줄의 **역할 아이콘**은 2026-12-04 결정 0020 에서 넣었다(왕관 자리 — `icon: 'role'`·`workRole`, T152). 폰의 태그·역할 거르기·Related 창 줄·탭 줄에는 아직 역할이 안 나온다. 거르기는 localStorage 에 남아, 켜 둔 채면 새로 연 세션(API 가 연 것 포함)이 All sessions 에 안 보인다 — 버튼의 파란 점만 알린다. Tree 에서 부모가 걸러진 자식은 「Not in a tree」로 내려간다.
- Why deferred: 사람이 고른 1차 범위(사이드바에서 부여·보기). 폰·Related 는 아이콘 자리 순서(T22·T134·T152)를 같이 정해야 한다.
- Trigger: 「폰에서 역할이 안 보인다」·「새 세션이 목록에 없다」 제보, 또는 스킬 쪽이 role/tag 조회로 바뀐 뒤(그 일 자체는 `docs/release-todos.md`).
- Owner: 없음

### t170 `@` 세션 태그 시험 — Tab 직후 `fill` 이 앞 글 뒤에 붙는 경합(가끔 실패)
- PR 2026-12-12 night-1212: #362 — 머지 대기(사람). 머지되면 이 줄을 닫는다.
- Discovered: 2026-11-25 fb-1125 ship-bar 독립 검증(7f57caf).
- Evidence: 1차 실행 41/42, `t170-session-mentions.spec.ts:157-159` 가 `Received: "T170 kid old (…) @zeta"`. Tab 이 건 `requestAnimationFrame(setSelectionRange)`(`Composer.tsx:212`)가 바로 뒤 `composer.fill('@zeta')` 의 전체 선택을 풀어 값이 이어 붙는다. 단독 2회·전체 재실행 통과. 사람 타이핑 속도로는 안 난다.
- Why deferred: 시험 쪽 경합이고 GO 판정에 영향 없음.
- Trigger: CI·pre-push 에서 t170 이 한 번 더 떨어지면 — `fill` 전에 입력칸 값·선택을 기다리는 줄을 넣는다.
- Owner: 없음

### Control API `template` 로 연 세션 — 별칭을 다 읽기 전이면 Open in Chat 표시가 안 붙을 수 있다
- Discovered: 2026-11-25 fb-1125 ship-bar 독립 검증(7f57caf).
- Evidence: `ControlApiService.ts:597` 의 `templateOpensInChat(template, resolveAlias)` 는 `ensureShellAliases()` 를 기다리지 않는다(사이드바 길 `index.ts:1883` 은 기다림). 앱 시작 직후 별칭 명령(`cld`) 템플릿으로 API 가 세션을 열면 표시가 빠져 Terminal 로 열린다. 이론상 — 재현 안 해 봄.
- Why deferred: 결과가 「Terminal 로 열림」(옛 동작)이라 해가 작다.
- Trigger: 「API 로 연 세션이 템플릿 설정과 달리 Terminal 로 열린다」 제보 — `createSession` 에서 별칭 준비를 기다리게 한다.
- Owner: 없음

### t150 디스크 기대값이 10GB 미만 여유에서 틀린다 — 시험의 반올림이 앱과 다르다
- Update 2026-12-12 night-1212(#361 작업 세션): 10GB 위에서도 흔들린다 — 기대 `49 GB free` · 받음 `50`. 시험이 df 를 읽는 때와 앱이 읽는 때 사이에 여유가 반올림 경계(49.5GB 근처)를 넘었다. 고칠 때는 두 값을 같은 시점에 읽거나 ±1 허용.
- Discovered: 2026-11-20 fb-1120b 상태 패널(t157) 작업 중 회귀 확인으로 t150 을 돌렸을 때.
- Evidence: 여유 9.9GB(`df -k /System/Volumes/Data` 사용 가능 9,655,596 KiB)에서 `Expected: "10 GB free" · Received: "9.9 GB free"`. 시험의 `expectedDisk()` 는 늘 `Math.round` 로 정수 GB 를 만들고, 앱 `formatStorage` 는 10GB 미만이면 `toFixed(1)` 이다. 앞선 회차는 사용량이 측정 사이에 1GB 바뀌어 `985 GB` vs `986 GB` 로도 실패했다(다른 세션이 디스크를 쓰는 중).
- Why deferred: 이번 변경은 디스크 코드를 건드리지 않았다(`git diff origin/main -- src/main/systemMonitorInfo.ts` 0줄). 고칠 때는 시험이 `formatStorage` 와 같은 규칙으로 만들고, 사용량은 ±1GB 를 허용한다.
- Trigger: 디스크 여유가 10GB 아래인 기계에서 t150 을 돌릴 때.

### Antigravity CLI(`agy`) — 남은 것: 되감기 반영 · 질문 카드 · 사용량 · fork
- Discovered: 2026-11-20 brand 총괄 세션(「climanager 에 백로그로 안티그래비티 파싱도 넣어줘」). 1차는 2026-11-25 `feat/agents-1125` 에서 했다 — 대화 찾기(presence lock)·재시작 resume·Chat 읽기/보내기/Stop·화면 상태·읽기만 모델 칩(T176–T179, AGENTS.md `AgySessionSync.ts` 줄).
- Evidence: 본문은 `.db` blob 이 아니라 `brain/<id>/.system_generated/logs/transcript_full.jsonl`(JSONL)에 있다(이 Mac 590개 전부). ovis 는 `.db` 를 되감기 색인(살아 있는 step 번호)으로만 읽는다(server/agy.ts:30–110, bun:sqlite — Electron 39 의 `node:sqlite` `DatabaseSync` 로 열리는 것 확인, ExperimentalWarning 1줄). agy 대화상자는 `↑/↓ Navigate · enter Select · esc Skip`(질문)·`tab Amend`(권한)·`enter Confirm`(신뢰) 힌트로 읽히지만 카드 파서(`promptScreen.ts`)는 Claude·Codex 형식뿐 — ovis 도 agy 카드 없음(server/dialogs/agy.ts 빈 파일). `/` 명령은 ovis server/skills/agy.ts(`~/.gemini/config/skills`). 사용량은 ovis 가 키체인 `gemini/antigravity` OAuth 토큰으로 `cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary` 를 부른다(server/usage.ts:684) — 새 외부 통신·자격증명 읽기라 사람 결정.
- `/` 메뉴는 2026-12-06 fb-1206 S1(75c9209c)에서 넣었다 — 아래 「agy `/` 메뉴 — 남은 것」.
- Why deferred: 1차 범위는 「정상 사용」(사람 11-25). 되감기는 ledger 가 step_index 를 다시 쓸 때만 반영된다 — idle 되감기는 DB 가 먼저 바뀐다(ovis 주석).
- Trigger: agy 에서 되감은 턴이 Chat 에 남는다는 제보 → `.db` 색인 이식 · agy 질문에 Chat 에서 답하고 싶다는 제보 → 화면 사본(`tests/terminal/fixtures/agy/agy-1.5.16-question.txt`·`-permission.txt`)으로 카드 · 사용량은 사람이 외부 호출을 허락하면.
- Owner: 없음

### agy `/` 메뉴 — 남은 것: `skills.json` 매니페스트 · 플러그인 스킬 · 별칭
- Discovered: 2026-12-06 fb-1206 S1(제보 75c9209c, `feat/agy-slash-1206`).
- Evidence: agy 1.5.25 바이너리 문구에 `.agents/skills.json`(entries·inherits·include_only·exclude)과 `~/.gemini/config/plugins/<이름>/skills` 가 있다 — 이 Mac 에는 둘 다 없어 메뉴로 확인 못 했고 `chatCommands.ts` 는 읽지 않는다(ovis server/skills/agy.ts 는 1.4.0 기준으로 읽는다). 별칭(new·cs·settings·quit·branch·switch·conversation·undo·quota)은 메뉴에 안 넣었다 — 손으로 친 `/switch` 는 터미널로 안 넘어간다. `~/.gemini/config/skills` 와 `~/.agents/skills` 의 우선순위는 agy changelog 문구만 근거(이 Mac 은 두 폴더가 같은 심링크라 실측 불가). 사용자 스킬과 내장 명령의 같은 이름 우선순위도 미실측(내장을 앞에 둠). `/스킬 글` 전송은 12-07 fb-1206b 에서 실측했다 — 맨 앞이면 agy 가 본문을 펼치고, 글 중간·둘째 줄이면 모델이 SKILL.md 를 읽어 따른다(그래서 글 중간·둘째 줄도 스킬 메뉴·파란 칠, T393·T394 — 둘째 줄 맨 앞도 스킬만이고 내장은 없다: Claude 는 둘째 줄 맨 앞에서 내장까지 열지만 agy 는 맨 앞 아닌 `/help` 를 글로 읽는다). 내장 `/help ` 는 공백 뒤 Enter 로 실행됨을 확인.
- Why deferred: 제보 범위는 「`/` 메뉴가 안 뜬다」. 매니페스트·플러그인은 쓰는 사람이 아직 없다.
- Trigger: `.agents/skills.json` 이나 agy 플러그인을 쓰는 저장소에서 「스킬이 메뉴에 없다」 제보 → 그 폴더로 agy 메뉴를 다시 떠서(T380 opt-in `AGY_MENU_NAMES`) 대조 · agy 판이 바뀌면 내장 목록 표를 다시 뜬다.
- Owner: 없음

### agy 내장과 같은 이름의 스킬이 `/` 메뉴에서 가려진다
- Discovered: 2026-12-07 fb-1206b 리뷰(PR #331, 팀장 59a8164d).
- Evidence: `src/main/chatCommands.ts` 의 이름 중복 거르기는 먼저 들어온 것을 남긴다. Claude 는 스킬을 내장보다 먼저 넣어 스킬이 이기지만, agy(`agyCommands`)는 내장 48개를 먼저 넣어 같은 이름(`/review` 같은) 스킬은 메뉴·파란 칠에서 빠진다. agy 가 그 이름에서 실제로 무엇을 돌리는지는 미실측(위 항목 「같은 이름 우선순위도 미실측」). #327(75c9209c) 부터 그랬고 #331 은 바꾸지 않았다.
- Why deferred: 제보 범위 밖이고 이 Mac 에는 내장과 이름이 겹치는 agy 스킬이 없다.
- Trigger: agy 에서 「내 스킬이 `/` 메뉴에 없다」 제보 → 그 이름이 내장 목록(`AGY_BUILTINS`)에 있는지 보고, agy 에 `/<이름>` 을 보내 내장·스킬 중 무엇이 도는지 실측한 뒤 순서를 정한다.
- Owner: 없음

### 폰 세션 목록 Tree 계산 — 3초 폴링 비용 미측정
- Discovered: 2026-11-17 fb-1117 2회차 작업 세션 E.
- Evidence: 목록 응답(폰이 3초마다 읽음)에 `sessionForestFor` 계산이 더해졌다. 세션 34개 규모의 비용을 재지 않았다.
- Why deferred: 화면 리뷰 대기 중인 브랜치.
- Trigger: `feat/fb-1117-phone-list` 머지 전 — 세션 40개 시드로 목록 응답 시간 중앙값을 전후로 잰다(T144 방식).
- Owner: 없음

### Codex 녹화 — 시작 업데이트 메뉴가 첫 입력을 먹는다
- Discovered: 2026-11-17 fb-1117 2회차 작업 세션 D.
- Evidence: codex-cli 0.166 → 0.169 업데이트 알림이 시작 때 떠서 첫 녹화의 입력이 그 메뉴로 갔다.
- Why deferred: 이번 녹화는 다시 떠서 끝냈다.
- Trigger: `scripts/mock-cli/record-claude.cjs` 로 Codex 를 다시 녹화할 때 — `-c check_for_update_on_startup=false` 안내 한 줄을 스크립트·`scripts/AGENTS.md` 에.
- 2026-11-23 fb-1123 재발: 0adc1255 확인용 pty 스크립트의 Enter 가 같은 메뉴의 「Update now」를 골라 이 Mac 의 codex 가 `brew upgrade --cask codex`(0.166 → 0.171)로 올라갔다. 실제 codex 를 띄우는 모든 탐침·녹화에 이 옵션을 기본으로.
- Owner: 없음

### Codex 사용량 한도 메뉴(「Switch to …?」)를 Chat 카드로
- Discovered: 2026-11-23 fb-1123 0adc1255(PR #183).
- Evidence: Codex 0.17x 는 한도 실패 뒤 「Switch to gpt-…?」 보기 메뉴를 띄운다. #183 부터 이 메뉴는 질문으로 읽혀(꼬리 `enter select|default … esc back`, 화면 맨 아래 줄) Chat 보내기·모델 칩이 거절 이유를 보이지만, Chat 에 카드가 없어 답하려면 Terminal 로 가야 한다.
- Why deferred: 카드 파서(`promptScreen.ts`)에 Codex 보기 메뉴 형식을 더하는 일 — 0adc1255 범위 밖.
- Trigger: 한도 메뉴에 Chat 에서 답하고 싶다는 제보, 또는 Codex 질문 카드 작업 때.
- Owner: 없음

### 시험 — Settings 는 마지막에 본 분류로 열린다
- Discovered: 2026-11-17 fb-1117 2회차 작업 세션 E(T153).
- Evidence: T63 처럼 `settings-show-session-tree` 를 바로 누르는 시험은 앞 시험이 다른 분류를 열어 두면 막힌다(T153 은 General 을 먼저 누름). 같은 화면에서 `button[title^="Settings"]` 가 2개로 잡혀 `.first()` 가 필요했다.
- Why deferred: 지금 시험은 통과한다.
- Trigger: Settings 를 여는 시험을 새로 쓸 때 — 하네스에 「분류를 골라 여는」 도움 함수를 둔다.
- Owner: 없음

### 시험 캡처에 이 Mac 의 열린 포트·폴더 이름이 찍힌다
- Discovered: 2026-11-17 fb-1117 작업 세션 B 캡처(`_batches/fb-1117/review/CLImanger/r1/B/quick-row-mac-*.png`).
- Evidence: 하단 「Active Ports」가 테스트 모드에서도 실제 `lsof` 를 읽어 `jeong-gyeonghun`·`brand`·`orch-console` 같은 폴더 이름이 리뷰 캡처에 남는다.
- Why deferred: 이번 제보 범위 밖. 캡처가 외부로 나가는 일은 아직 없다.
- Trigger: 리뷰 캡처를 밖에 공유하거나 문서(공개 사이트)에 쓸 때. 테스트 모드에서 포트 모니터를 끄거나 가짜 목록을 쓴다.
- Owner: 없음

### Codex fork — 세션 중 `/approvals` 로 바꾼 권한이 자식에 따라가는지 미실측
- Discovered: 2026-11-17 fb-1117 작업 세션 A(제보 d2b9bf31 고침 중).
- Evidence: `codex … fork <id>` 는 사람의 시작 옵션(`-a`·`-s`·`--yolo`)은 유지한다. 세션 중 바꾼 승인 모드는 확인하지 않았다(토큰·시간).
- Why deferred: 제보는 Claude 세션이었다.
- Trigger: Codex 스레드에서 권한이 풀린다는 제보가 오면 — 실제 codex 로 fork 해 자식 화면의 승인 모드를 잰다.
- 같이 볼 것(#158 diff 리뷰 minor): Claude `don't ask` 모드의 화면 문구가 미실측이라 그 모드는 fork 에 안 붙고 예전 동작으로 떨어진다 · 구분자가 있는 별칭(`prepare && claude --dangerously-skip-permissions`) 안의 skip 플래그는 빼지 못해 그 플래그가 이긴다.
- Owner: 없음

### T58 「a folder made from the All view menu…」 실제 마우스 끌기 — 묶음 실행에서 간헐 실패
- PR 2026-12-12 night-1212: #361 — 머지 대기(사람). 머지되면 이 줄을 닫는다.
- Discovered: 2026-11-17 fb-1117 작업 세션 C.
- Evidence: 묶음 첫 실행에서 1회 `data-drop-state` idle 로 실패, 단독 3회 반복 3/3 통과, 옛 코드 실행에서도 통과.
- Why deferred: 코드 변경과 무관한 부하 간헐로 판단.
- Trigger: 같은 시험이 다시 떨어질 때 — `--repeat-each=10` 으로 부하 아래 재현해 끌기 사이 대기를 상태 기반으로 바꾼다.
- Owner: 없음

### 시험 하네스 `launchAppWithWorkspaces` 기본 경로가 저장소 루트 — 이 머신의 워크트리를 세션으로 붙인다
- Trigger hit 2026-12-12 night-1212(#361 작업 세션): 기본 경로가 저장소 루트라 이 맥의 워크트리 약 40개가 실제 zsh 셸로 뜬다 — 세션 수·상태를 세는 시험(T150 등)이 같은 오염을 받는다. 기본값을 임시 폴더로 바꿀 차례.
- Discovered: 2026-11-17 fb-1117 작업 세션 C(T150 에서 세션 수 14).
- Evidence: 기본 워크스페이스 경로가 저장소 루트라 시작 때 워크트리 스캔이 이 머신의 git 워크트리를 전부 세션으로 붙인다. 세션 수를 세는 시험은 기대값을 config 에서 읽어야 한다.
- Why deferred: 지금 시험들은 config 에서 기대값을 읽어 통과한다.
- Trigger: 세션 수·목록 길이를 고정값으로 보는 시험을 새로 쓸 때. 기본 경로를 임시 폴더로 바꾼다.
- Owner: 없음

### 세션 활동 판정 규칙 두 벌 — `countSessionActivity` 와 `SessionScreenStatusPoller.judge`
- Discovered: 2026-11-17 fb-1117 #156(시스템 모니터 「Now N working · M waiting」).
- Evidence: `countSessionActivity` 가 사이드바 점 판정(`SessionScreenStatusPoller.judge`)의 3줄 규칙을 다시 쓴다. 한쪽만 고치면 모니터 숫자와 사이드바 점이 갈라진다.
- Why deferred: 공용 함수로 묶는 것은 모듈화라 사람 컨펌 대상.
- Trigger: 둘 중 하나의 판정 규칙을 고칠 때 — 그 전에 공용 함수(예 `judgeSessionActivity`)로 묶는 안을 컨펌받는다.
- Owner: 없음

### Autocron attach 를 일반 세션에도 — 쓰던 세션에 정해진 시각에 프롬프트 넣기
- Discovered: 2026-11-16 루프 활용 기획 세션. 사람: 「현재, 내가 사용하는 세션에도 cron 혹은 schedule 로 예약이 가능한지」 → 「일반 세션 사용은 백로그로」.
- Evidence: attach 모드는 Loop Dashboard 프로젝트(`loopProjectId`)의 터미널만 고른다 — 폼 `autocron-loop` 선택지가 `loopProjects`, 실행은 `ControlApiService.typeIntoLoop`. 사이드바 세션(총괄·팀장 등)은 고를 수 없다. 지금 길은 세션 안의 Claude Code `/loop`(간격 반복, 정시 아님, 세션이 살아 있어야 함)뿐.
- Why deferred: 사람 결정 「백로그로」. 입력 경로(`typeIntoLoop` 의 초안 검사·Enter 재시도·질문 거절)는 일반 세션에도 그대로 쓸 수 있어 보이지만, 사람이 쓰는 세션에 정시 입력이 끼는 규칙(작업 중이면 기다릴지 실패할지 · AI 표시를 붙일지 · 세션이 닫히면 작업을 어떻게 둘지)은 정해야 한다.
- Trigger: 사람이 착수를 말할 때. 그때 정할 것 — ① 대상 고르기: 폼에서 세션 고르기 vs 세션 우클릭 「Schedule a prompt…」 ② 세션이 일하는 중이면: 실패(지금 attach 규칙) vs 대기열(Chat 의 대기열처럼) ③ 세션이 닫히면 작업을 끄고 문제로 표시할지 ④ 저장은 세션 id(`targetSessionId`) — 재시작 뒤에도 같은 id 라 그대로 이어짐.
- Owner: 없음

### `AutocronPanel.tsx` 512줄 — 컴포넌트 300줄 규칙 넘음
- Discovered: 2026-11-17 Autocron 「Save & run now」·Loop 창 대화 구현(PR — `feat/autocron-run-once-chat-1116`) 뒤. 원래 410줄 → 490줄(기능) → 512줄(codex 검수 고침: 닫힌 세션 건너뛰기·`useOpenSessionIds`).
- Evidence: `wc -l src/renderer/src/components/LoopDashboard/AutocronPanel.tsx` = 512. 목록·폼·상세(Details·Chat 탭·실행 줄)가 한 파일. Chat 은 이미 `AutocronChat.tsx` 로 나뉘어 있다.
- Why deferred: 상세 화면 분리는 모듈화라 사람 컨펌 대상(전역 규칙) — 구현 세션·기획 세션 둘 다 나누지 않았다. 동작 문제는 없다(T148·T128·T133 통과).
- Trigger: 다음에 Autocron 화면을 고칠 때. 그때 상세(`AutocronDetail.tsx` — Details·Chat 탭·실행 줄)와 폼(`AutocronForm.tsx`)을 떼는 안을 먼저 컨펌받는다.
- Owner: 없음

### 의존성 보안 — Electron 39 → 42 등 `pnpm audit --prod` high 18건 · dependabot PR 정리
- Discovered: 2026-11-14 v1.34.0 릴리즈 뒤 열린 의존성 PR 을 보다가.
- Evidence: `pnpm audit --prod` → critical 0 · high 18 · moderate 9 · low 5. 고치려면 ① `electron` `^39.8.10` → 41.10.4+/42.11.16+(메이저, high·moderate·low) — 그 안의 `extract-zip@2.0.1` high 는 패치 없음 ② `electron-updater@6.8.9` 의 `js-yaml@4.1.1` → 4.3.2+ ③ `electron-store@11.0.2 > conf > ajv@8.17.1 > fast-uri@3.1.0` → fast-uri 3.1.9+·ajv 8.18.0+ ④ 직접 의존 `uuid@13.0.0` → 13.0.1+. 열린 dependabot PR 9개(#2~#5·#7~#10 은 08-18, #115 는 11-10) 중 이 넷을 고치는 것은 없다. `gh api repos/woorichicken/CLI_manager/dependabot/alerts` → 403 「Dependabot alerts are disabled」 — 버전 올리기 PR 은 오지만 보안 알림·보안 PR 은 꺼져 있다.
- Why deferred: 사람 결정 2026-11-14 「일단 백로그로」. Electron 메이저는 node-pty ABI·xterm·`install-app-deps`·공증 빌드까지 다시 봐야 하는 작업이다.
- Decided 2026-11-24(사람, v1.37.0 뒤 fb-1123): 다시 보류. 다음 릴리즈 준비 때 또 묻지 않는다 — critical 이 생기거나 사람이 시작을 말할 때.
- Trigger: 다음 릴리즈 준비 때, 또는 audit 에 critical 이 생길 때. 순서 추천: ②③④(패치 버전, 작음) → ① Electron 메이저를 따로 한 갈래. 08-18 PR 8개는 충돌 상태라 닫고 dependabot 이 다시 열게 두고, #115 는 CI 다시 돌려 초록이면 머지. 저장소 설정 Security › Dependabot alerts 켜기는 사람 몫.
- Owner: 없음

### Chat 웹 문서 → Artifact Dock 을 실제 Chrome 으로 눌러 보기 — 제보 fc98b340
- Discovered: 2026-11-14 fb-1114b #136.
- Evidence: T140 은 가짜 Dock 소켓(`ARTIFACT_DOCK_SOCKET`)으로만 본다. 실제 Chrome + Artifact Dock 확장에서 Chat 의 `.html` 경로를 눌러 「열렸다 닫힘」이 사라졌는지는 안 눌러 봤다.
- Trigger: 이 수정이 든 릴리즈를 설치한 뒤 첫 Chat 사용 — `.html` 경로를 눌러 탭이 하나 열리고 남는지 본다. 안 되면 fc98b340 을 다시 연다.
- Owner: 없음

### 빠른 답 색을 밝은 테마에서 재기 — 제보 93bd4834
- Discovered: 2026-11-14 fb-1114b #139.
- Evidence: T135 의 대비 4.5 검사는 어두운 테마(300 색)만 잰다. 밝은 테마 칩 색·대비는 재지 않았다.
- Trigger: 밝은 테마를 쓰는 사람이 칩 글씨가 안 보인다고 하거나, 테마 색을 손볼 때. T135 에 밝은 테마 한 벌을 더하면 된다.
- Owner: 없음

### 폰 Chat — 바뀌면 바뀐 만큼만(ETag·304, ovis 방식)
- Discovered: 2026-11-10 fb-1110 91e1b27e · 1e556f10. 첫 쪽은 3회차에 고쳤다(사람 결정 11-10) — 폰은 최근 20턴(`PHONE_CHAT_TURN_PAGE`)만 읽고 「Show earlier」로 20턴씩 더(T123). 16MB 사본 T118: Wi-Fi 0.22→0.14초, LTE 중계 0.51→0.28초, 전송 130→36KB.
- Evidence: 남은 몫은 턴이 바뀔 때마다 첫 쪽 창 전체를 다시 받는 것(지금 36KB)과 렌더 ~0.06초(폰 CPU 4배 감속). ovis 는 `If-None-Match` 로 안 바뀌면 304·클라이언트 캐시로 먼저 그림(`refs/ovis` `server/pane-routes.ts:289`, `src/lib/api.ts:584`).
- Trigger: 폰에서 Chat 이 바쁜 턴 동안 버벅인다는 제보가 다시 오거나, 실기기 측정에서 렌더가 0.3초를 넘을 때.
- Fix direction: 응답에 ETag(revision + limit) → 304. 재는 법: `PHONE_READ_PERF=1 PHONE_READ_TRANSCRIPT=<익명 사본> npx playwright test tests/terminal/t118-phone-read-perf.spec.ts`.
- Owner: 없음

### 질문 판정 — 메뉴가 화면 맨 아래면 위쪽 스피너 글은 무시(ovis·herdr 규칙)
- Discovered: 2026-11-10 fb-1110 4f10a0fc 비교.
- Evidence: 우리는 화면 어디든 일하는 중 줄(`isBusyRow`)이 있으면 질문 카드를 안 읽는다(`promptScreen.readPrompt` 첫 줄, T94 「a menu is not read under a 2.1.318 spinner」가 그 결정을 고정). ovis 는 메뉴 키 안내가 마지막 1~3줄이면 그 위 스피너 글을 무시하고(`refs/ovis server/dialogs/live.ts:87-99`), herdr 도 질문 규칙(980)이 스피너 줄(970)보다 높다(`claude.toml`). 이번 실제 캡처에서는 질문 중 스피너가 남지 않아 재현되지 않았다.
- Why deferred: T66·T94 가 일부러 정한 방향(에이전트 출력 속 대화상자 글은 질문이 아님)을 뒤집는 일이라 사람이 정한다.
- Trigger: 질문이 떠 있는데 Chat 이 「working」으로 남는 제보가 1.31 이후에도 다시 올 때.
- Fix direction: Claude 만, 메뉴의 첫 보기 줄 위에 있는 busy 줄은 무시. 키 안내가 마지막이어야 한다(`menuIsLast`)는 조건은 그대로.
- Owner: 없음

### 앱 안 브라우저 — HTML 보고서·웹 페이지를 앱에서 열기
- Discovered: 2026-11-10 사람 요청: 「html 일정 이상 넘어가면 too large 떠서 브라우저에서 보고 있는데 … 다른 것처럼 이 앱 안에서 브라우저를 쓸 수 있으면 좋겠는데 일단 백로그로」.
- Evidence: Mac 미리보기는 글 파일을 500KB 까지만 읽고(`read-file-content`, `src/main/index.ts` `maxSize = 500000`) 넘으면 `File too large (NNNKB)`, 그 아래여도 `.html` 은 소스만 보인다(`components/FilePreview.tsx`). Fork 리뷰 페이지가 925KB 였다. 폰은 이미 HTML 을 분리 칸에서 64MB 까지 그린다(`phone/phoneDoc.ts`, 결정 0011 — `connect-src 'none'`, 바깥 스크립트·글꼴 막음, localStorage 는 칸 안 대체).
- Why deferred: 범위가 갈린다 — (a) 보고서만 폰 칸 방식으로 그리기(바깥 자원 막힘) vs (b) 바깥 사이트까지 여는 진짜 브라우저 탭(`WebContentsView`, 주소창·뒤로·로그인 쿠키 분리). (b) 는 보안 경계(앱 IPC 와 분리·권한 요청·다운로드)를 새로 정해야 한다.
- 2번째(2026-11-12 fb-1112 90043d9d 「렌더링이 안됨」): 사람 답 「html climanager 안에서 열거나 누르면 크롬에서 볼수 있도록」 → 이번엔 뒤쪽만 했다 — Chat 의 `.html` 은 기본 브라우저(`shell.openPath`), `:줄` 이면 미리보기 + Browser 버튼(T96). 앱 안에서 그리기는 그대로 이 항목.
- Trigger: 사람이 시작하자고 할 때, 또는 큰 HTML 보고서를 앱 밖으로 여는 일이 계속 불편하다는 말이 다시 나올 때.
- Fix direction: 먼저 (a) — `.html` 은 기본으로 그려서 보이고 Source 전환 · 「Open in browser」 버튼, 한도는 폰과 같은 64MB. (b) 는 그 뒤 따로 결정 기록을 쓰고.
- Decided 2026-11-16(기획 세션, 목업 리뷰 `~/Downloads/_batches/plan-backlog-1116/review/data.html` H-A·H-B 3차 승인): (a) 를 착수. 사람: 「기본적으로 A 로 나오되 B 로도 볼 수 있고, 세션·문서로 나누는 게 아니라 저렇게 나오는 건 분할 화면」 — ~~탭 줄(VS Code 식 편집기 탭)은 만들지 않는다~~ **(2026-11-17 정정: 잘못 읽은 것이다.** 사람은 1차에 「세션들도 저렇게 볼 수 있었으면」으로 탭을 원했고, 2차 코멘트는 「세션 칸·문서 칸으로 갈라 묶지 말라 — 두 칸이 나란히 나오는 건 분할 화면」이라는 뜻이었다. 세션 탭 줄은 아래 Update 2026-11-17 로 따로 만든다.) (b) 진짜 브라우저 탭은 그대로 이 항목에 남는다.
- Spec:
  - A(기본): Chat 의 `.html` 경로를 누르면 기본 브라우저 대신 미리보기 창(`ChatFilePreview.tsx`·`FilePreview.tsx` 의 창)을 크게 열어 **그려서** 보인다. 머리: 경로 · `[Preview | Source]` · `Side by side` · `Browser`(지금 동작) · 닫기. `:줄` 이면 Source 로 열고 그 줄. 그리기는 폰과 같은 분리 칸(결정 0011 — sandbox iframe, `connect-src 'none'`, 바깥 자원 막힘, 한도 64MB). 지금 글 미리보기의 500KB 한도(`read-file-content`)는 HTML 그리기에 쓰지 않는다. 아래 줄 「Sandboxed · no network」.
  - B(옆으로): `Side by side` 를 누르면 창이 닫히고 문서가 지금 분할 화면(`showSessions`, 최대 4칸 `MAX_LINKED_SESSIONS`)에 세션처럼 한 칸으로 들어간다. 칸 머리는 세션 칸과 같은 경로 머리 + `Preview/Source` · 브라우저 · 닫기. 칸이 이미 4개면 버튼을 끄고 이유를 툴팁으로. 문서 칸은 저장하지 않는다(재시작 뒤에는 없음) — 저장 여부는 써 보고 정한다.
  - 끝 조건: 925KB 보고서가 A·B 둘 다에서 그려짐 · 문서 안 스크립트가 앱 IPC·네트워크에 닿지 않음(폰 T102 탐침과 같은 판정을 Mac 에서) · B 칸 옆 세션에 바로 입력 가능 · Esc/닫기 뒤 포커스가 Chat 으로.
  - 시험: E2E — chat-mock 답에 `.html` 경로 → 클릭 → 창 iframe 이 그려짐(`shell.openPath` 0번, main 에서 가로챔) · Source 전환 · `:줄` 은 Source · Side by side → 분할 칸 2개(세션 + 문서) · 4칸이면 버튼 꺼짐 · 탐침 페이지의 fetch·beacon·폼이 main `webRequest` 에 안 잡힘 · Browser 버튼은 지금처럼 `shell.openPath`. 1280 캡처.
- Update 2026-11-16: A·B 구현(`feat/html-preview-1116` — 결정 [0013](decisions/0013-mac-documents-on-a-custom-scheme.md), T146 유닛·T147 앱). 남은 것: (b) 진짜 브라우저 탭, 문서 칸 저장 여부(써 보고 정함), Source 의 500KB 한도(큰 문서는 「File too large」), 문서 칸 끌어 옮기기·⌘W 로 닫기는 없음.
- Update 2026-12-15: (b) 진짜 브라우저 탭을 만들었다(`feat/inapp-browser-1215`, 결정 [0026](decisions/0026-browser-tab-in-its-own-partition.md) proposed, T484·T485·T486) — 앱 탭 `app:browser`·자기 파티션의 webview·에이전트는 자기 탭만(`/v1/browser`)·Pick → 세션 입력칸·Chromium 로그인 복사·원격 Chat 파일 링크. 사람 확인 전(기획 권장안으로 진행, 21시 이후 확인). 남은 것은 아래 「Browser 탭 다음 조각」.
- Update 2026-11-17: 세션 탭 줄(`feat/session-tabs-1117`, T149 유닛·앱). 사람이 정한 것: ① 화면 맨 위(메인 칸 첫 줄, 사이드바 머리와 같은 높이) ② ⌘W 는 지금처럼 세션 종료 + 탭도 닫히고 옆 탭(오른쪽, 없으면 왼쪽)으로 ③ ⌘> ⌘<(⌘⇧. ⌘⇧,)로 탭 이동, 끝에서 돌아 감 ④ 재시작하면 탭·보던 탭 그대로. 사이드바와 별개 — 화면에 뜬 세션(분할 칸 포함)이 지금 탭 오른쪽에 탭으로 열리고, 탭 ×·가운데 클릭은 탭만 닫는다(세션·사이드바는 그대로). 끌어서 순서 바꿈. Settings › General 「Show Session Tabs」(기본 켬). 저장 키 `sessionTabs`(`{ ids, activeId }`). 문서 칸(`doc:`)은 탭이 아니다. 남은 것: 문서도 탭으로 둘지, 탭을 끌어 분할 칸으로, 탭 메뉴의 Rename·Pin·Copy(사이드바 메뉴에 있음 — 복사 알림이 사이드바 안에만 있어 이번엔 뺐다).
- Update 2026-11-17 리뷰 1회차(T-1 코멘트 「설정 등 부분보다 내려가야」·「여러 개면 작아지는 부분」·「우클릭 & 어디까지」): ① 탭 줄을 헤더(경로·설정 버튼 줄) **아래**로 옮겼다 — 헤더는 예전처럼 사이드바 머리와 같은 줄, 탭 줄은 창 끌기 영역이 아니다. ② 탭이 많으면 VS Code 「shrink」처럼 이름 폭(최대 200px)에서 80px 까지 줄고, 그래도 넘치면 가로 스크롤(보던 탭은 보이게). ③ 우클릭 메뉴: Close Tab · Close Other Tabs · Close Tabs to the Right · Close All Tabs · Open Side by Side · End Session(⌘W 와 같은 착지, 프로세스가 돌면 묻는다).
- Decided 2026-11-17(사람, PR #152 머지 승인 때): 문서 칸은 재시작 뒤 **남기지 않는다** — 기본값(메모리만, `useDocPanes`) 그대로. 재시작 뒤 다시 여는 일이 불편하다는 말이 나오면 다시 정한다.
- Owner: 없음

### Chat 「새 세션으로 보내기」 전용 명령(`/split`)
- Discovered: 2026-11-10 사람 요청 — 한 세션에서 여러 이야기가 나올 때 한 갈래를 새 세션으로 떼어 보내고 여기서는 하던 일을 계속하고 싶다.
- Evidence: 먼저 Chat 말풍선 머리의 Fork 버튼 → 모달(대화 전체 복사 `claude --resume <id> --fork-session` · `codex fork <id>` 기본, 기록 발췌 선택)로 만들기로 했다. 같은 동작을 입력칸에서 치는 길은 없다. `split` 은 Claude·Codex 명령 표(`src/main/chatCommands.ts`)에 없어 겹치지 않는다(같은 날 확인).
- Why deferred: 사람 결정 「전용 명령어는 일단 백로그로」 — 버튼 + 모달을 먼저 써 보고 정한다.
- Update 2026-11-10: Fork 버튼 들어감(`feat/chat-fork-1110` — `ChatView/ForkDialog.tsx`, main `ConversationService.fork`·`ControlApiService.openFork`, 폰 `POST …/fork`). `/split` 은 이 모달을 여는 길로 만들면 된다.
- Trigger: Fork 버튼을 쓰면서 키보드·폰 입력칸에서 바로 보내고 싶다는 말이 나올 때.
- Fix direction: 앱이 Chat 입력칸에서 가로채는 `/split <이야기>`(에이전트에는 안 보냄), `/` 메뉴에 「CLI Manager」 묶음으로, 고른 뒤 같은 모달을 연다.
- Owner: 없음

### 폰 받아쓰기
- Discovered: 2026-11-09 사람 결정: 「목소리 기록도 병렬로 바로 시작」, 폰 받아쓰기는 백로그 — 폰 키보드의 마이크로 우선 대체.
- Evidence: Chat 받아쓰기는 Mac 에서만 돈다(`src/main/Dictation.ts` + Swift 헬퍼). 폰 Chat 은 `phoneChatTransport` 에 `dictation` 이 없어 마이크 버튼이 안 그려진다(`ChatDictation` 이 없으면 숨김, `src/shared/dictation.ts`). 받아쓰기 기록(`DictationLog.ts`)도 Mac 실행만 담는다.
- Why deferred: 폰 키보드(iOS·Android)의 마이크가 이미 같은 일을 한다. 폰 소리를 Mac 으로 보내면 소리가 네트워크를 탄다 — 결정 0009·0012 를 다시 봐야 한다.
- Trigger: 폰 키보드 마이크로 부족하다는 말이 나올 때(한국어 인식 품질·코드 낱말·긴 말).
- Fix direction(후보): 폰 마이크 → (Tailscale 위) Mac 헬퍼 인식 — 헬퍼에 소리 입력 모드(`listen --stdin-audio`)를 더하고 폰 서버에 WS 경로. 기록에는 `surface: 'phone'`.
- Owner: 없음

### D4 통합 뒤 명령 판정·이어짐 입력·복원 브리지 후속 (N16~N20)
- Discovered: 2026-11-08 D4 재검수 3회차(`review-claude-3.md`).
- Evidence: `shared/agentCommand.ts`는 프롬프트 뒤 옵션(N17)을 버리고, 불명확한 마지막 구간에서 준비/감싸는 명령도 입력에서 빠지며(N18), 앞 구간에 있는 에이전트 프롬프트는 남을 수 있다(N19). `preload.writeRestoredTerminal(id, data)`는 임의 글을 받는 형태다(N20, 권한 문제는 아님). `TerminalMirror.hasContinuationPrompt`는 cmdand/cmdor/if/subsh/cursh/array/복합·사용자 PROMPT2를 모두 알지 못한다(N16).
- 걸러지지 않은 터미널 응답(예: DECRQM)이 셸 프로필 실행 중에 오면 사람 입력으로 세어(`CLISessionTracker.processInput` 의 `terminalsWithInput`) 재시작 때 resume 을 안 칠 수 있다. 코드 근거이고 재지 않았다(Claude 5회차 검수, 2026-11-08).
- Why deferred: 기획 세션 fix-3 지시로 통합 이후 범위. 이번에는 판정/패턴을 늘리지 않고 수동 Connect의 Enter를 제거했다. 따라서 판정이 빗나가 글이 붙어 보이더라도 Connect가 Enter를 보내 실행하지는 않는다. 세션 재시작은 별도의 기존 Enter 동작을 유지한다.
- Trigger: D1~D4 통합·실기기 확인 뒤 후속 명령/복원 계약을 재설계할 때.
- Fix direction: N17 뒤 옵션/원문 보존, N18 준비 구간과 마지막 도구 fallback 분리, N19 앞 구간 에이전트 재전송 차단, N20 main의 restoreSession(id)로 입력 조립 범위 축소, N16 이어짐/사용자 PROMPT2 한계 정리. 이번 커밋에서 해당 패턴과 판정은 바꾸지 않는다.
- Owner: 기획 세션 후속.
- 4회차 추가: 시작 명령 재입력 — initialCommand의 프롬프트가 id 없는 세션에서 다시 쳐진다(main도 같음). Enter 안내에 줄을 확인하라는 문구를 더한다. pendingSessionRestores가 안 풀리는 길(복원 전에 뷰가 닫히거나 렌더러가 재개 명령을 묻지 않음)을 정리한다.

### 세션 상태 — 「끝났는데 아직 안 봄」을 따로 표시하기(herdr `Done`)
- Discovered: 2026-11-14 탐구 세션(Whosup·herdr 비교) 뒤 사람 결정: 「일단 백로그로」.
- Evidence: 우리 상태는 `SessionStatus` = `idle | running | ready | error` 와 `awaitingInput` 뿐이다(`src/shared/types.ts:9`, `Sidebar/SessionItem.tsx`). 일이 끝난 세션은 사람이 봤든 안 봤든 같은 `ready` 라, 세션이 20~30개면 끝난 뒤 방치된 칸이 「쉬는 중」에 섞인다. herdr(`herdrdev/herdr` ee5bfb5)는 `app/api_helpers.rs` `pane_agent_status(state, seen)` 에서 Idle 이면서 `seen=false` 면 `Done`, 봤으면 `Idle` 로 나눈다(API `AgentStatus` = Idle·Working·Blocked·Done·Unknown).
- Trigger: 여러 세션을 돌리다 끝난 세션을 놓쳤다는 말이 나올 때, 또는 아래 「보드 보기」를 시작할 때(그 전제다).
- Fix direction: `running → ready` 전이 때 세션에 `unseenSince` 를 찍고, 그 세션을 선택(포커스)하면 지운다. 사이드바 점·Control API `state` 에 `done` 을 더한다. 재시작 뒤 유지 여부는 따로 정한다.
- 진행(2026-12-02, 에이전트 시각화 ① PR): 사이드바 점까지 했다 — `src/main/UnseenDone.ts`(메모리만) + 폴러 `done` 상태 + 초록 점(T225). **남은 것**: ⓐ Control API `state` 에 `done` 더하기(이번 범위 밖) ⓒ Grid·Loop 창·스레드 칸·폰에서 본 것도 「봄」으로 칠지(지금 폰 목록의 `done` 은 Mac 에서 봐야 꺼진다 — 폰에서 열어도 안 꺼진다) ⓓ 재시작 뒤 유지 ⓔ 「Show Session Status」가 꺼지면 폴러가 안 돌아 `done` 도 없다 — Board·Map 이 쓰려면 폴러를 켜는 이유를 설정과 따로 두고, 메시지의 `enabled`(사이드바 옛 배지로 돌아갈지)와 나눠야 한다. — **ⓔ 는 ③ PR 에서 했다**: main `applySessionStatusReasons`(설정 · `board-tab-open`), 메시지에 `running` 을 더해 `enabled` 는 사이드바 설정만 뜻한다. — **ⓑ 는 r3 PR1 에서 했다**: 폰 폴러가 자기 `UnseenDone`(`index.ts` `phoneUnseenDone` — 같은 「봄」·같은 화면 목록, 사이드바 설정·② 스위치와 무관)을 가져 폰 목록에 `done`·초록 점, 푸시·안 알림은 `done` 을 idle 로 읽는다(T240·T241).
- Owner: 없음 — 사이드바 점은 에이전트 시각화 ① #235 로 끝났고 ⓔ 는 ③ #237, ⓑ 는 r3 PR1 에서 했다. ⓐ·ⓒ·ⓓ 가 남았다

### 세션 상태 판정 — 화면 규칙을 에이전트별 파일로 빼고 앱 배포 없이 갱신(herdr manifest)
- Discovered: 2026-11-14 같은 탐구 세션.
- Evidence: 우리 판정 문구(「esc to interrupt」, 「Enter to confirm · Esc to cancel」 등)는 코드 안에 있다(`promptScreen.ts`·`SessionScreenStatus.ts`·`TerminalMirror.ts`) — Claude·Codex 화면 문구가 바뀌면 릴리스가 필요하다. herdr 는 `src/detect/manifests/*.toml`(22개, 규칙 143개)에 영역(`bottom_non_empty_lines(N)`·`after_last_horizontal_rule`·`osc_title`)·우선순위·정규식을 두고, `manifest_update.rs` 가 `https://herdr.dev/agent-detection/index.toml`(엔진 버전 3, 256KB 상한)에서 받아 갱신한다. 대화 기록 보기 화면은 `transcript_viewer` 규칙으로 상태 갱신을 건너뛴다.
- Why deferred: 원격 갱신은 서명·버전 고정·실패 시 내장 규칙으로 되돌림을 새로 정해야 한다.
- Trigger: CLI 업데이트로 문구가 바뀌어 상태 오판 제보가 한 달에 두 번 이상 올 때.
- Fix direction: 먼저 규칙을 앱 안 JSON 으로만 빼서(원격 없음) 시험을 규칙 표로 돌린다. 원격 갱신은 그다음 결정 기록과 함께.
- Owner: 없음

### 보드 보기 — 세션 전부를 카드 한 장에, 「다음 볼 칸」 한 줄(Whosup)
- Discovered: 2026-11-14 같은 탐구 세션. Whosup(`fivetaku/whosup`, MIT, herdr 0.9+ 플러그인, `127.0.0.1:4790`)을 읽었다.
- Evidence: Whosup 은 herdr 상태를 3초마다 모아 카드 보드로 보여 주고, 「다음 볼 칸」 한 줄 · 오래 기다린 순 정렬 · 15분 재알림(최대 4회) · 「봤음」 30분 숨김 · 재부팅 뒤 `--resume` · 누르면 그 칸으로 이동(`pane.focus`)을 한다. 우리는 사이드바 목록과 인박스뿐이다.
- Trigger: 위 「끝났는데 아직 안 봄」이 들어간 뒤, 또는 세션 20개 이상을 한 화면에서 보고 싶다는 말이 나올 때.
- Fix direction: 새 창 대신 메인 창의 보기 하나로. 정렬 기준은 `awaitingInput` > 안 본 끝남 > 일하는 중, 같은 칸 안에서는 기다린 시간 순.
- Owner: 에이전트 시각화 ③ #237 — 2026-12-02 Board 탭으로 했다(정렬 waiting > error > done > working > idle, 칸 안은 하위 가지까지 본 급한 순). Whosup 의 재알림·「봤음」 숨김·「다음 볼 칸」 한 줄은 안 했다 — 필요하다는 말이 나오면 이 항목을 다시 연다.

### 데스크톱 터미널 — 글꼴 크기만 바뀌면 xterm 스크롤 영역이 옛 줄 높이로 남을 수 있다
- Discovered: 2026-11-14 fb-1114 세션 C. 폰에서 번들 글꼴이 스냅샷보다 늦게 오면 xterm 6.0.0 Viewport 가 스크롤 영역(줄 높이 × 줄 수)을 다시 재지 않아 끌기·`scrollLines` 가 안 먹었다(셸이 다시 출력할 때까지). 폰은 `src/renderer/src/phone/xtermViewportSync.ts`(렌더러 dimension 변경 → `_viewport.queueSync()`)로 고쳤다(PR #127).
- Evidence: 실패 회차 내부값 Viewport `height 645 / scrollHeight 4575`(=15px×43·305줄) 인데 렌더러 cell 13px — 보고 `~/Downloads/_batches/fb-1114/reports/C.md`.
- 제안: 데스크톱 `TerminalView` 도 같은 Viewport 를 쓴다. 줌(Cmd+±)·글꼴 설정 변경처럼 버퍼 resize 없이 셀 크기만 바뀌는 경로가 있는지 보고, 있으면 같은 `keepViewportInSync` 를 연결(공용 모듈로 옮김 — 컨펌 대상).
- Why deferred: 이번 제보 범위 밖이고 데스크톱에서 재현을 아직 못 했다.
- Trigger: 데스크톱에서 「줌 뒤 스크롤이 안 된다」 제보, 또는 xterm 업그레이드 때.
- Owner: Maintainer

### `scripts/release.cjs --check` — main CI 가 빨간 채로 릴리즈해도 아무도 모른다
- Discovered: 2026-11-11 회고(PR #117). main CI 는 08-16 부터 11-11 까지 한 번도 끝까지 못 갔고(취소·실패), 그사이 v1.31·v1.32 는 로컬 `--skip-tests` 로 나갔다. 프리플라이트에 CI 상태를 보는 칸이 없어 석 달 동안 아무도 몰랐다.
- Evidence: `gh run list --branch main --limit 3` — 42857459382 failure(8653ea9) · 42942657150 cancelled(63a918f) · 42950644250 success(7535eff, #117 머지 뒤 처음).
- 제안: `--check` 가 `gh run list --branch main --commit <HEAD> --json conclusion` 을 읽어 success 가 아니면 경고 한 줄(막지는 않는다 — 오프라인·gh 미인증이면 「확인 못 함」으로).
- Why deferred: 제품 스크립트 변경이라 사람 승인이 필요하다. CI 는 지금 초록이다.
- Trigger: 다음 릴리즈 `--check` 를 돌리기 전, 또는 main CI 가 다시 빨개질 때.
- Owner: Maintainer

### 폰 Chat — 맨 위로 스크롤하면 앞 턴 자동 불러오기
- Discovered: 2026-11-11, 폰 첫 쪽 20턴(T123) 뒤 후속으로 나온 안. 사람 결정 11-11: 보류.
- Evidence: 지금은 맨 위의 「Show earlier」 버튼을 눌러야 20턴씩 더 붙는다(`src/renderer/src/components/ChatView/index.tsx:157` `showEarlier`). 읽던 줄 유지는 손으로 한다(Safari 에 스크롤 앵커가 없다).
- Why deferred: 사람이 버튼으로 두기로 정했다.
- Trigger: 사람이 다시 요청할 때.
- Fix direction: 맨 위 근처에서 `showEarlier` 를 부르는 관찰자(IntersectionObserver) — 같은 `earlierAnchor` 로 줄 유지, T123 에 자동 불러오기 판정 추가.
- Owner: 없음

### 음성 지휘(herdr-voice형)·질문에 말로 답(Hark형)
- Discovered: 2026-11-08 Orca·herdr 보이스 모드 비교 뒤 사람 결정: 「orca 형으로 하고 herdr 는 백로그로」. Chat 받아쓰기(Orca형)는 같은 날 들어갔다(`src/main/Dictation.ts`).
- Evidence: herdr-voice 는 실시간 음성 AI(Grok·OpenAI·Gemini)가 `list_agents`·`start_agent`·`read_pane` 같은 도구로 세션을 부린다. Hark 는 막힌 에이전트의 질문을 스피커로 묻고 답을 키로 넣는다. 우리 쪽 재료는 이미 있다 — Control API·MCP(세션 열기·입력·대기·화면 읽기), 질문 대기 감지(`SessionScreenStatus.ts`), 질문 카드(`promptScreen.ts`, 보내기 직전 같은 메뉴 재확인), 인박스, 폰 푸시.
- Why deferred: 음성 AI 가 셸에 입력하는 길이 하나 더 생긴다 — API 키 비용·클라우드로 나가는 음성·위험 동작 확인(Hark R0~R3 같은)을 설계해야 한다. 앱에 「메인 에이전트」가 없어 누가 지휘하는지도 정해야 한다.
- Trigger: 받아쓰기를 쓰면서 「말로 시키고 싶다」는 요구가 나올 때, 또는 사람이 시작하자고 할 때. Hark형(질문에 답)이 재료가 더 많이 있어 먼저 볼 후보다.
- Fix direction(미정): Hark형 — 질문 대기가 뜨면 TTS 로 읽고, 받아쓰기 헬퍼로 답을 듣고, 질문 카드 경로로 보낸다. herdr형 — 실시간 음성 클라이언트가 Control API MCP 를 도구로 쓴다.
- Owner: 없음

### 받아쓰기 — 듣는 언어를 고르는 설정
- PR 2026-12-12 night-1212: #359 — 머지 대기(사람). 머지되면 이 줄을 닫는다.
- Discovered: 2026-11-08 Chat 받아쓰기 시범.
- Evidence: 헬퍼는 Mac 의 언어로 듣는다(`SFSpeechRecognizer()`, `native/dictation/main.swift`). `--locale` 은 받지만 앱이 넘기지 않는다.
- Why deferred: 시범이라 가장 좁게 시작했다. 한국어 Mac 에서 영어로 말하면 한국어로 받아 적힌다.
- Trigger: 시스템 언어와 다른 언어로 받아 적고 싶다는 말이 나올 때.
- Fix direction: Settings › Terminal(Chat) 에 언어 선택, `dictation-start` 가 locale 을 넘기고 `status` 도 그 locale 로 기기 안 지원을 다시 본다.
- Owner: 없음

### 보낸 기기에 맞춘 답변 형태(폰/컴퓨터)
- Discovered: 2026-11-07 사람 아이디어: 「각 메세지 앞에, 컴퓨터에서 보내는지, 핸드폰에서 보내는지를 헤더처럼 달아서, 각 화면에서 보기 좋은 형태의 답변을 내게」.
- Evidence: 폰 폭 390 에는 넓은 표가 맞지 않는다. 앱은 폰 입력을 이미 안다(`recordPhoneInput`, `src/main/phone/phoneApi.ts:64`).
- Why deferred: 넣는 방식이 정해지지 않았고, 에이전트 훅 경로를 건드린다.
- Trigger: 폰에서 받은 답이 표·긴 줄로 읽기 어렵다는 말이 다시 나올 때, 또는 사람이 시작하자고 할 때.
- Fix direction(제안, 미정): 글에 머리말을 박으면 기록·말풍선에 남는다. 앱이 세션별 마지막 입력 출처를 파일에 적고 `UserPromptSubmit` 훅이 그 값을 보이지 않는 문맥으로 넣는 쪽을 먼저 본다. 스풀·훅 불변식(앱이 꺼져도 멈추지 않음)을 지킨다. Codex 는 훅 경로가 달라 따로 본다.
- Owner: 없음

### Muse Code Chat 지원
- Discovered: 2026-11-07 사람 결정: 「muse 는 일단 백로그로 두자」.
- Evidence: `agentOf`(`src/main/ConversationService.ts:871`)가 claude·codex 만 받아 전환 버튼·읽기·보내기·대화 id 추적이 없다. 재료(아직 형식 미확인): `~/.local/share/muse/sessions` · `muse export`(세션 JSON) · `muse serve`(MSP) · ovis 에 Muse 리더가 있었다(`src/main/transcript/metadata.ts:2` 주석).
- 2026-12-05 fb-1205 실측 덧붙임: Muse 1.4.15 는 `~/.local/share/muse/sessions/<YYYY/MM/DD>/<id>/session.jsonl` 에 MSP 레코드(`record_type`·`payload_type`)를 쓴다 — 프롬프트는 `runtime.user_intent.accepted` 의 `refill_blocks`, pid·cwd 는 `runtime.session.route_facts`, 모델은 `run.model.configured`. 답 본문이 어느 레코드에 있는지는 아직 못 찾았다. 대화 id 는 `--session-id <UUID>` 로 정하고 `muse resume` 로 잇는다.
- Why deferred: 사람 결정.
- Trigger: 사람이 Muse 를 Chat 으로 쓰자고 할 때.
- Fix direction: 읽기·보내기 먼저, 질문 카드는 실제 화면 사본을 모은 뒤.
- Owner: 없음

### `scripts/post-release.cjs` — 끝날 때 아직 안 닫은 제보를 알려 주기
- Discovered: 2026-11-06 v1.26.1 회고. 릴리즈 스크립트가 모두 성공해도 제보 상태는 그대로라, 고친 제보 17건이 열린 채 끝 보고가 나갔다.
- Evidence: `.claude/commands/release.md` 에 절차를 적었지만 문서라 건너뛸 수 있다. 같은 일이 2026-09-22 standup 에서도 있었다(제보 14건이 엿새 동안 열림).
- Why deferred: 스크립트 수정이라 문서 변경과 따로 승인받아야 한다. 또 어떤 제보가 이번 릴리즈 몫인지 스크립트가 알 방법부터 정해야 한다.
- Trigger: 다음 릴리즈에서 제보 닫기가 또 빠졌을 때.

### `scripts/release.cjs` — 업데이트를 바뀐 만큼만 받게 `*.zip.blockmap` 도 올리기
- Discovered: 2026-11-11 「안드로이드 OTA 처럼 작은 업데이트가 되나」 질문을 조사하며. 사람 결정: 「일단, 백로그로만 넣어줘」.
- Evidence: electron-updater 는 직전 판 zip 의 blockmap 과 새 판 blockmap 을 비교해 바뀐 블록만 받는다(differential download). 그런데 `scripts/release.cjs` `verifyArtifacts` 의 `expected` 목록(dmg 2 · zip 2 · `latest-mac.yml`)만 `publish` 가 `gh release create` 에 넘겨서 blockmap 은 GitHub 릴리즈에 없다 — 그래서 업데이트마다 zip 전체를 받는다. 설치 단계(`quitAndInstall` → 앱 종료)는 이것과 무관하게 그대로다.
- Why deferred: 릴리즈 스크립트 수정이라 문서 변경과 따로 승인받아야 하고, 한 번 올린 뒤에야 **다음** 판부터 효과가 난다(첫 판은 비교할 옛 blockmap 이 없다).
- Trigger: 다음 릴리즈를 준비할 때, 또는 업데이트 용량·시간에 대한 제보가 나올 때.
- Fix direction: `expected` 에 `cli-manager-${version}-{arm64,x64}.zip.blockmap` 을 더한다(없으면 fail). 효과는 두 판을 올린 뒤 업데이트 로그의 다운로드 바이트로 잰다. 앱을 끄지 않고 세션을 살리는 쪽은 아래 데몬 항목이다.
- Owner: 없음

### 데몬을 앱과 분리 — 앱을 꺼도 세션이 사는 구조(Paseo 방식)
- Discovered: 2026-11-06 폰 기능 기획 세션에서 Paseo(`getpaseo/paseo`)와 비교하며. 사람 결정: 「파세오 - 데몬 관련해서는 일단 백로그로」.
- Evidence: 지금은 앱 main 프로세스가 세션을 쥔다(`src/main/TerminalManager.ts` 의 node-pty, 폰 서버 `src/main/phone/PhoneServer.ts`). 그래서 앱을 끄면 세션과 폰 연결이 같이 끝난다. Paseo 는 데몬이 에이전트를 쥐고 데스크톱·모바일·웹이 클라이언트로 붙는다.
- Why deferred: 구조 변경이 크다 — 지금 진행 중인 폰 화면 작업과 섞으면 둘 다 늦어진다.
- Trigger: 앱을 끈 뒤에도 세션을 계속 돌려야 하는 요구가 실제로 나올 때. 다른 기계의 세션은 2026-12-02 결정 [`0018`](decisions/0018-remote-sessions-over-ssh-and-tmux.md)(ssh + tmux, 설치 없음)로 먼저 풀었다 — 원격 호스트에 훅·Chat·resume 이 모두 필요해지면 이 항목이 다시 트리거된다.
- Fix direction: 폰 기능 작업과 분리해 따로 기획한다. 터미널 히스토리 원본(결정 [`0008`](decisions/0008-terminal-history-lives-in-main.md))과 폰 서버(결정 [`0009`](decisions/0009-phone-connection-second-server.md))가 main 에 있다는 전제가 함께 바뀐다.
- 옮길 때 지킬 것(term-loss-1205, 2026-12-06): 화면 지우기 가드(`src/main/screenWipeGuard.ts`, 렌더링 불변식 8)는 pty 출력을 읽는 **모든 곳보다 앞** 한 곳에 있어야 한다 — 데몬으로 pty 를 옮기면 가드도 데몬의 출력 지점으로 같이 옮긴다(입력·resize 시각도 그쪽에서 받아야 1초 창이 맞다). 회귀는 T368·T369·T370. 옮긴 뒤 위 「TUI 에이전트 화면 오류」 항목의 남은 일을 다시 연다.
- 2026-12-06 1단계 시제품(브랜치 `feat/pty-daemon-1206`, 결정 [`0023`](decisions/0023-terminals-live-in-a-pty-daemon.md), Settings › Terminal «Keep Sessions Across Restarts» PREVIEW · 기본 끔, T409): Node 데몬이 pty·미러·가드를 쥐고, 같은 프로토콜이면 업데이트 뒤 새 앱이 이어 받는다. 가드는 데몬으로 옮겼다(위 조건 충족). 남은 것 — ① 2단계: 프로토콜이 바뀌는 업데이트에서 살아 있는 pty 를 새 데몬으로 넘기기(SCM_RIGHTS) ② 실제 Squirrel 업데이트(서로 다른 서명 판) 확인 ③ TCC 책임 프로세스 ④ 고아 pty 정리(루프 터미널은 사이드바에 없어 단순 비교로는 지우면 안 됨) ⑤ 느린 클라이언트 backpressure ⑥ 종료 창 「세션 남기고 끄기」는 사람 결정 ⑦ 엔드포인트 경쟁(Orca link→rename) ⑧ 「TUI 에이전트 화면 오류」 측정을 데몬 경로에서 다시.
- Owner: 없음

### 폰 연결 — N시간 안 쓰면 자동으로 끄기
- Discovered: 2026-11-05 사람 질문(「N 시간 사용을 안하면 phone 기능을 끄는 기능이 있는지」). 2026-11-06 사람 결정: 백로그.
- Evidence: 설정은 `enabled`·`port` 둘뿐이다(`src/shared/types.ts` `DEFAULT_PHONE`). 켜 두면 앱을 끌 때까지 tailnet 에 열려 있고, 켜고 끈 기록도 남지 않는다.
- Why deferred: 지금 불편은 배지 ✕ 실수로 꺼지는 쪽이었고 v1.26.1 확인 창으로 막았다. 자동 끄기는 반대 방향(꺼지는 일이 늘어남)이라 정할 게 있다.
- Trigger: 폰 연결을 켜 둔 채 잊는 일이 실제로 문제가 될 때, 또는 폰 화면 다음 회차.
- Fix direction: 설정에 「N시간 안 쓰면 끄기」(기본 끔). 「안 씀」 기준(폰 소켓 연결 수 0 이 N시간)과 꺼질 때 Mac·폰에 무엇을 보여 줄지 먼저 정한다. 켜고 끈 사건 기록도 같이 넣으면 「왜 꺼졌나」를 잴 수 있다.
- Owner: 없음

### `src/renderer/src/phone/phone.css` — 폰 스타일이 한 파일(919줄)이다
- Discovered: 2026-11-06 사람 질문(「한 파일이면 기능 추가가 힘들 것 같다」)에 구조를 재며. 폰 화면 TS/TSX 는 약 25개 파일로 나뉘어 있고 이 파일만 한 덩어리다.
- Evidence: `wc -l` 919줄. 화면별 파일로 안 나뉘어 있어 기능을 넣을 때마다 같은 파일이 겹쳐 충돌하기 쉽다(병렬 세션이 많은 저장소).
- Why deferred: 지금 막히는 일은 없고, 파일만 쪼개는 일은 사용자에게 보이는 변화가 없다.
- Trigger: 폰 화면 기능을 여러 세션이 동시에 고쳐 이 파일에서 충돌이 날 때, 또는 1,500줄을 넘을 때.
- Fix direction: 화면별 파일(목록·세션·터미널·설정)로 나눠 각 컴포넌트가 import. 공용 토큰만 `phone.css` 에 남긴다. 스타일 변화 없음을 폰 캡처 전후로 확인.
- Owner: 없음

### 입력 상자 읽기 — edge-audit 나머지(4~13)와 복원 구분선
- Discovered: 2026-11-05 phone-fixes(A 확장 1·2·3·14 는 끝, T88). `~/Downloads/_batches/plan-ovis-1103/fixes/edge-audit/report.md` 4~13번(Stop 뒤 Claude 가 되돌려 놓은 초안 · /rewind 대화상자 · 보이지 않는 글자로 붙잡힌 전송 · 200자 넘는 한 줄 · 화면 어디든 `esc to interrupt` 면 작업 중 · 질문 판정 범위 · 계획 승인 문구 · 끝이 `\`·`@` · 숨긴 중단 힌트 · `/btw`·상세 기록 보기)와 14c(좁은 칸 줄바꿈 head 비교).
- Evidence: 새로 생긴 것 하나 — ovis 라벨 선(`/^─{2,}\s.*─$/`)이 우리 복원 구분선 `── Restored from previous session · saved … ──` 에도 맞는다. 복원 직후 Claude 가 상자를 그리기 전에는 선이 하나뿐이라 `clipped` → Claude 세션 Chat 이 잠깐 `input_busy`(실제 개발판 화면에서 그 줄을 봤다, 거절 자체는 재현 안 함).
- Why deferred: 총괄 지시로 이번 범위는 1·2·3·14.
- Trigger: 다음 Chat 안정화 회차, 또는 복원 직후 「input line already has text」 제보.
- Fix direction: 4~13 은 report 「추천 순서」대로(8·9 먼저). 구분선은 판정에서 `Restored from previous session` 을 빼거나 구분선 모양을 라벨 선과 다르게.
- Owner: 없음

### E2E 전체 실행 — 회차마다 다른 1~2건이 흔들린다(부하·동시 앱)
- Discovered: 2026-11-05 밤샘 시험(plan-ovis-1103) — 같은 브랜치 전체 실행 6회: 893·911건 중 실패 2 · 2 · 0 · 2 · 2 · 1, 실패한 건은 매번 다시 3번 돌리면 대부분 통과.
- Evidence: 회차별 실패 — T3(녹화 파일 없음, 환경) · T20 잠자기(R1′ 「Execution context was destroyed」) · T74 r2(질문 카드 10초 623행 — 11-03 에도 1/6) · T77 가로 폭 맞춤 83/103 · T19 #5 흐린 제안(3/3 통과). 로그 `~/Downloads/_batches/plan-ovis-1103/regress/full-final{,2,3,4,5,6}.log`. 같은 시간에 실제 Claude 세션이 든 격리 개발판·갤럭시 장시간 시험이 함께 돌았다.
- Done tonight: T20 깨우기 순서(df7052c 자식 먼저 → 64ae70d 메인 먼저: 단독 4/10 → 10/10, 단 전체 실행 중 1회 재발) · T77 폭 맞춤 기준 폭을 ResizeObserver 로(0e34b09 — 원인은 계측으로 확인, 강제 재현은 못 함).
- Why deferred: 남은 건 시험 장치·부하 문제로 보이고 제품 결함 증거가 없다. 머지를 막을 정도는 아님(실패 건은 다시 돌리면 통과).
- Trigger: pre-push·CI 에서 같은 건이 두 번 넘게 떨어질 때, 또는 T20 을 실제 잠자기로 다시 볼 일이 생길 때.
- Fix direction: T20 은 앱 메인까지 SIGSTOP 하지 말고 PTY 아래만 멈추기 · T74 r2 카드 단계는 「카드가 뜨기 전 화면」을 기다리는 조건을 개수로 · 전체 실행은 다른 Electron 앱이 없는 깨끗한 맥미니(remote-job-runner)로.
- Owner: 없음

### 폰 페이지 — Mac 기능 전반(헤더 체크리스트·총괄 보기)을 폰에서 확인
- Discovered: 2026-11-05, 사람 요청(「climanager 기능 총괄 / 체크리스트 등 핸드폰에서 확인 가능」) — 밤샘 갤럭시 시험 직후.
- Evidence: 폰 페이지(`src/renderer/src/phone/*`)에는 세션 목록·Chat·Terminal·알림만 있다. 헤더 체크리스트는 `src/main/ChecklistStore.ts` 에 있고 Mac 헤더와
  Control API(`/v1/checklists`)·MCP(`checklist_*`)로만 닿는다 — `src/main/phone`·`src/renderer/src/phone` 에서 `checklist` 0건. 총괄이 만든 목록(예: 03ec3e81 「폰 연결 머지 전」 3/5)은
  Mac 앞에서만 보인다. 총괄 세션은 폰 세션 목록에 한 줄로 섞여 있어 「총괄이 지금 뭘 맡겼고 무엇이 남았나」를 따로 볼 화면이 없다.
- Why deferred: 이번 범위(폰 연결 품질·검증) 밖. 먼저 `feat/phone-1103` 머지가 정해져야 한다.
- Trigger: 사람이 Mac 을 떠나 폰으로 밤샘·배치 진행을 확인하는 일이 다시 생길 때, 또는 총괄 체크리스트를 폰에서 체크하려 할 때.
- Fix direction: ① 폰 서버에 체크리스트 읽기 경로(+ control 역할만 항목 체크) — `ChecklistStore` 변경을 폰 소켓으로 밀어 실시간 반영 ② 폰 ☰ 에 「체크리스트」 화면(목록별 진행 n/m, 항목 탭 = 체크)
  ③ 세션 목록에서 「대화:」·총괄 세션을 위로 묶거나 따로 표시 ④ Mac 에만 있는 기능 목록(헤더 체크리스트·Related·split view·설정)을 표로 만들어 폰에서 볼 것/뺄 것을 사람이 고른다. 보기 전용(watch) 기기는 읽기만.
- Owner: 없음

### Mac 터미널 기본 글꼴 — 한글이 글자마다 벌어져 보인다(폰 G3 와 같은 증상)
- Discovered: 2026-11-05, Chat 보기 위치 안내 캡처(격리 개발판, 설정 기본값) — 터미널에 「안 녕 하 세 요 !」처럼 글자 사이 틈. 캡처 `~/Downloads/_batches/plan-ovis-1103/review/where-chat/1-terminal.png`.
- Evidence: 기본 글꼴 `DEFAULT_TERMINAL_FONT_FAMILY = 'Menlo, Monaco, "Courier New", monospace'`(`src/renderer/src/components/TerminalView.tsx`)에 한글 글리프가 없어 대체 글꼴로 그리는데, 그 폭이 2칸보다 좁아 xterm 이 남는 폭을 글자 뒤 틈으로 둔다.
  폰은 G3 에서 한글 고정폭 부분 글꼴(`CLIM Phone Mono`)로 2.00 을 맞췄다. 사람이 쓰는 실제 앱 설정도 글꼴을 따로 고르지 않았다(`config.json` 에 `terminalFontFamily` 없음) — 같은 기본값을 쓴다.
- Why deferred: 이번 범위(릴리즈 v1.26.0) 밖. 실제 앱 화면에서 같은 틈이 보이는지 사람 확인이 먼저다.
- Trigger: 사람이 Mac 터미널 한글 간격을 말할 때, 또는 새 사용자 기본 글꼴을 다시 정할 때.
- Fix direction: 기본 글꼴 목록 끝에 한글 고정폭(예: 폰과 같은 나눔고딕코딩 부분 글꼴을 데스크톱에도 싣거나 `D2Coding` 이 있으면 사용) — 한글/라틴 폭 비를 T81 처럼 재서 2.00 확인.
- Owner: 없음

### 폰 알림 — Chrome 「스팸일 수 있음」 안내 · 두 주소로 붙은 같은 폰에 알림 두 번 · 번역 팝업
- Discovered: 2026-11-05 Tailscale 주소(`tailscale serve`) 점검, 갤럭시 M23 · Chrome 156.
- Evidence: ① 처음 받는 알림은 주소마다 Chrome 이 내용을 「스팸일 수 있음(1개) — Chrome에서 <주소>의 스팸 가능성이 감지되었습니다」로 바꿔 보여 준다(localhost:8765 · *.ts.net 둘 다).
  알림을 펼쳐 「알림 표시」 → 「항상 허용」을 한 번 누르면 그 주소의 다음 알림부터 제목·본문이 그대로 온다(`dumpsys notification`: title=CLI Manager · text=Test alert from your Mac). 앱 화면 어디에도 이 안내가 없다.
  ② 같은 폰이 USB(localhost)와 Tailscale 두 주소에서 알림을 켜면 구독이 2개(`pushDevices: 2`)라 알림이 두 번 온다. Mac 기기 목록에는 같은 이름 「Galaxy M23」이 3줄로 보여 어느 게 어느 주소인지 모른다.
  ③ `src/renderer/phone.html` 이 `lang="en"` 이라 한글 세션 이름이 많은 목록에서 Chrome 이 「페이지를 번역하시겠습니까?」를 띄운다.
- Why deferred: 이번 범위(밤샘 검증) 밖이고 사람이 한 번 누르면 풀린다.
- Trigger: 다른 사람·새 폰이 Tailscale 로 처음 붙을 때, 또는 알림이 두 번 온다는 말이 나올 때.
- Fix direction: ① 알림 메뉴 「Send a test alert」 결과 줄에 「알림이 『스팸일 수 있음』으로 오면 펼쳐서 알림 표시 → 항상 허용」 한 줄 ② 기기 목록에 들어온 주소(USB/Tailscale)를 같이 표시하고, 같은 폰의 옛 구독은 새 구독이 생길 때 끄기를 제안 ③ `<meta name="google" content="notranslate">` 또는 `translate="no"`.
- Owner: 없음

### 폰 서버 — 앱을 켠 채 다시 빌드하면 폰 페이지 새 청크가 404
- Discovered: 2026-11-04, 폰 품질 3회차(quality-phone) — 시험 앱을 띄운 채 `pnpm build` 를 하자 폰 페이지가 빈 화면(자산 404).
- Evidence: `PhoneServer.assets()` 가 `out/renderer/.vite/manifest.json` 으로 만든 허용 목록을 처음 한 번만 읽고 `allowedAssets` 에 들고 있다(`src/main/phone/PhoneServer.ts` 403행 근처).
  빌드가 청크 이름(해시)을 바꾸면 새 이름은 목록에 없어 404. 앱을 다시 켜면 풀린다. 배포 앱은 실행 중에 `out/` 이 안 바뀌므로 개발 중에만 생긴다.
- Why deferred: 이번 범위(폰 화면 품질) 밖이고 사용자 영향 없음.
- Trigger: 폰 페이지를 고치며 앱을 띄워 둔 채 빌드를 되풀이하는 일이 다시 생길 때(재시작이 귀찮아질 때).
- Fix direction: 매니페스트 파일의 mtime 이 바뀌면 목록을 다시 읽는다(요청마다 `statSync` 한 번) — 또는 개발 빌드(`CLIMANGER_TEST_USERDATA`/dev)일 때만 캐시하지 않는다.
- Owner: 없음

### xterm 리사이즈 — 창이 커질 때 커서가 맨 아래면 스크롤백 줄이 화면으로 내려와 Claude 리페인트에 지워진다
- Discovered: 2026-10-13, T29 에 「에이전트 리페인트 뒤에도 구분선이 남는가」 검사를 넣다가.
- Evidence: 30줄 → 43줄 맞춤 리사이즈가 지우기와 겹치자, 스크롤백 맨 아래였던 구분선(305행, 화면 시작 306)이 화면으로 내려와
  지워졌다. xterm 은 행이 늘 때 커서가 맨 아래면 스크롤백에서 줄을 끌어내리고, Claude 는 다시 그릴 때 화면 줄을 전부 지운다.
  이번 변경 전에도 있던 동작이다 — 그때는 Claude 자신의 이전 출력이 같은 식으로 사라졌다. 미러도 같은 리사이즈를 거치므로 두 사본은 같이 잃는다.
- Why deferred: 히스토리 복원과 별개인 xterm·Claude 상호작용이고, 실제 복원 흐름(리사이즈가 리페인트보다 먼저 끝남)에서는 재현되지 않았다.
- Trigger: 창 크기를 키운 뒤 대화 몇 줄이 사라졌다는 제보가 나올 때.
- Trigger hit: 2026-10-25 fb-1025 — 제보 f2a636b9(오랜만에 돌아오면 마지막 표 앞이 잘림, 1.17.0). 제보에 실린 미러 줄에도 같은 줄이 빠져 있고(124→125행) 스크롤백 삭제(CSI 3 J) 사건은 0 — 렌더러만의 문제가 아니다. 이 항목과 idle 압축 때 다시 그리기 둘 중 무엇인지는 크기 변경 사건이 없어 못 갈랐다 → PR #59 가 제보에 `resized` 사건을 싣는다. 고칠 방향은 아래 「높이만 바뀌는 resize」 공용 모듈 컨펌과 같이 정한다.
- Fix direction: 행이 늘 때 스크롤백을 끌어내리지 않게 xterm 리사이즈 전에 빈 줄로 커서를 올려 두는 식의 보정 — 먼저 실제 Claude 로 재현을 잰다.
- Trigger hit 2 (크기 변경 **없이**): 2026-10-29 fb-1028 — 제보 477ecebd(1.21.0). 「(페이지 검사」 줄 뒤 약 10줄(표 머리·첫 줄)이 빠졌고 미러 줄에도 똑같이 없다.
  그 세션의 사건 기록은 `restored`·`started` 뿐(`resized` 0 · `scrollback-erased` 0 — PR #59 뒤라 크기 변경이 있었으면 남는다). 빠진 줄은 그 답이 화면 맨 위에 있던
  부분이고 바로 뒤에 Claude Code 의 「Compacted while idle」이 찍혀 있다 → 이 경우는 이 항목(리사이즈)이 아니라 **Claude Code 가 쉬는 동안 압축하며 다시 그릴 때**로 본다(재현 못 함 — 압축을 일부러 일으키기 어렵다).
  (2026-12-05 갈래 4: 수동 `/compact` 의 같은 모양 지우기는 화면 지우기 가드로 막았다 — 불변식 8. idle 압축이 그 모양인지는 미재현.)
  제보는 needs_review 로 「idleCompaction 끄기」(사용자 Claude 설정)를 추천했다. f2a636b9 도 「오랜만에 돌아오면」이라 같은 원인일 수 있다 — 그러면 아래 보정은 둘 중 리사이즈 쪽만 덮는다.
- 정정 (2026-10-30, 총괄 재조사 — 사람: 「idleCompaction 이 아니라 터미널(CLI Manager) 문제 같다」): 위 「압축 때 다시 그리기」는 **시각이 겹친다는 정황뿐**이고, 남은 기록으로는 원인을 못 가른다.
  - 원 답(Claude 대화 기록 `~/.claude/projects/-Users-jeong-gyeonghun/031f2aec-….jsonl`, 16:15 KST)과 맞대면 빠진 것은 약 8줄 — 158행 꼬리 「 `check`·`verify` 모두 통과)」, 빈 줄, 표 윗선·머리·구분선, 첫 줄 「넘길 몫」(2줄), 구분선.
    **손실이 158행 72번째 칸, 줄 중간에서 시작한다** — 그 줄은 71칸에서 끊겼고 남은 글(24칸)은 103열에 충분히 들어간다. 줄이 통째로 밀려난 게 아니라 그 자리에서 「여기부터 지우기」가 들어간 흔적이다.
  - 언제 지워졌는지도 모른다 — 답 16:15 · 압축 17:09~17:10 · 제보 17:35 사이 어디든 된다.
  - 「미러 줄에도 없다」는 **CLI Manager·xterm.js 를 무죄로 만들지 않는다.** 화면과 미러(`TerminalMirror`) 모두 xterm.js 6.0.0 이 같은 바이트를 해석한 결과라, 해석 쪽 문제면 둘 다 같이 잃는다. 렌더러(그리기)만의 문제가 아니라는 뜻뿐이다.
  - 판정에 필요한 것은 **PTY 에서 들어온 원본 바이트**인데 어디에도 남지 않는다 — `TerminalEventLog` 는 메모리 사건 기록, `ScrollbackStore`(`.ans`)는 xterm 이 처리한 결과를 덮어쓰고 세션을 닫으면 사라진다.
  - 제안(사람 결정 대기): 터미널마다 최근 원본 출력 링버퍼(메모리 약 2MB)를 두고 제보에 첨부한다. 같은 바이트를 Terminal.app·iTerm 과 CLI Manager 에서 재생해 **CLI Manager 에서만 사라지면 앱·xterm.js, 둘 다 사라지면 Claude Code** 로 가른다.
    앱 변경 없이 당장 쓸 길: CLI Manager 터미널에서 `script -q -r <파일> claude …` 로 원본을 기록해 두고 재현되면 같은 비교를 한다.
- 부분 해결 (2026-11-05 resize-anchor-1105): 높이 변경은 이제 `src/shared/terminalResize.ts`(렌더러·미러 공용)가 「화면 아래 기준」으로 한다 — 커서 아래에 입력 상자가 있는 TUI 는
  줄 때 위 줄을 스크롤백으로, 늘 때는 **화면이 찼을 때만** 스크롤백에서 되돌린다(짧은 프로그램 위의 복원 구분선은 안 끌어내린다, T86). 남은 것: ① 커서가 **맨 아래 줄**에 있는 경우는
  xterm 기본(늘 때 끌어내림) 그대로다 — 셸 프롬프트의 정석 동작이라 바꾸지 않았다. ② 크기 변경 없이 사라진 477ecebd 계열(원본 바이트 링버퍼 제안)은 그대로 열려 있다.
- Owner: 없음

### `electron-vite.config.ts` — 이 설정 파일은 읽히지 않는다
- PR 2026-12-12 night-1212: #344 — 머지 대기(사람). 머지되면 이 줄을 닫는다.
- Discovered: 2026-10-13, StrictMode 확인용 개발 번들을 만들다가.
- Evidence: electron-vite 는 `electron.vite.config.*` 를 찾는다. 같은 내용으로 `--config` 를 주면 `Cannot find package '@vitejs/plugin-react'` 로
  죽는다 — 그 플러그인은 설치돼 있지 않다(`ls node_modules/@vitejs` 없음). 지금 빌드는 기본 설정(esbuild JSX)으로 돌고 `@renderer` alias 도 없다.
- Why deferred: 빌드는 정상이고, 이름을 바꾸면 플러그인 설치·alias 사용처 확인까지 따라오는 별개 변경이다.
- Trigger: 빌드 설정(alias·React 플러그인·Fast Refresh)을 실제로 바꾸려 할 때 — 그 전에 이 파일이 읽히는지부터 고친다.
- Trigger hit: 2026-11-03 phone-1103 — 폰 페이지(렌더러 두 번째 입구)와 main `define` 이 필요해 **`electron.vite.config.ts`(점)를 새로 만들었다**:
  기본값 그대로(main·preload `{}`) + 렌더러 입구 둘 + `manifest: true` + main `define`(ws 스위치). 빌드 결과 main 크기 2,151.93 kB 그대로(전후 같음).
  하이픈 파일은 손대지 않았다 — 지우거나 합치는 일(React 플러그인·`@renderer` alias 를 실제로 켤지)이 남았다.
- Owner: 없음

### `src/renderer/src/App.tsx` — 렌더러가 새로 뜨면 보고 있던 세션이 선택돼 있지 않다
- Discovered: 2026-10-13, 크래시 자동 복구(0008)를 캡처하다가. 새로고침 뒤 화면이 「please select a terminal」로 시작했다.
- Evidence: 기록은 미러에서 복원되지만 활성 세션은 렌더러 상태라 사라진다. 사용자는 사이드바를 한 번 눌러야 한다.
- Why deferred: 히스토리 유실 수정과 별개 UX 이고, 앱 첫 실행 때도 같은 동작이다(어디로 복귀할지 정해야 함).
- Trigger: 크래시 복구·창 재오픈에서 「마지막으로 보던 세션으로」 요청이 나올 때.
- Owner: 없음

### `src/renderer/src/components/TerminalView.tsx` — 렌더러 xterm 스크롤백 10,000줄이 세션 수만큼 메모리를 잡는다
- Discovered: 2026-10-13, 「용량 때문에 화면이 하얘진다」 제보로 히스토리 유실을 고치다가(0008).
- Evidence: xterm 줄 버퍼는 폭에 비례한다 — headless 실측 200열 2,000줄 = arrayBuffers 4.7MB, 그러니 렌더러의 `scrollback: 10000` 은
  가득 차면 터미널당 약 24MB(200열). 실사용 세션 44개가 다 차면 1GB 근처다. 실행 중 앱의 렌더러는 새로 뜬 지 40분에 RSS 321MB
  (`ps -axo rss,etime,command`). 하얀 화면의 원인이 OOM 인지는 **확인 못 했다** — 그때는 크래시 사유를 남기는 코드가 없었다.
- Why deferred: 히스토리 유실 수정과 별개 결정이다(보관 줄 수를 줄이면 사용자가 위로 스크롤할 수 있는 양이 준다).
- Trigger: 하얀 화면이 다시 나올 때 — 이제 main 로그에 `[renderer] gone: <reason>` 이 남으니 `oom` 인지부터 본다.
- Fix direction: main 미러가 2,000줄을 들고 있으니 렌더러 스크롤백을 줄여도 새 창·재시작 복원은 그대로다. 줄이기 전에 세션 수별 렌더러 RSS 를 잰다.
- Measured 2026-11-24 (fb-1123, 제보 아님 — 사람 질문 「탭이 늘면 느려지는 것 같다」): 같은 출력 12,000줄·103칸·세션 40개에서 렌더러 833MB(탭 40)·889MB(탭 2)·스크롤백 빈 40개 116MB, 세션 5개 173MB(`/usr/bin/footprint`). 메모리는 탭 수가 아니라 세션 수 × 스크롤백 채움이다(세션당 약 16.5MB). 탭 전환은 5·40세션 모두 15~17ms(숨김 창 rAF 하한) — 출력이 흐르는 중의 전환은 안 쟀다. 기록 `~/Downloads/_batches/fb-1123/work/perf-tabs-ram.md`. 제안은 Settings 에 줄 수(기본 5000).
- Decided 2026-11-24(사람): 「40개 기준으로 800MB 면 크다는 느낌은 안 든다」 — 기본값·설정 추가 보류. 위 Trigger 그대로.
- Owner: 없음

### `scripts/post-release.cjs` — README 의 다운로드 링크는 릴리즈 때 갱신하지 않는다
- Discovered: 2026-10-12, 레딧·쓰레드 공유 준비 중. README 「Download」 표가 R2 의 `cli-manager-1.5.0-*.dmg` 를 직접 가리키고 있었다(최신 v1.13.0).
- Evidence: `post-release.cjs` 의 `SITE_LINK_FILES` 는 웹사이트 파일 3개뿐이다 — 사이트는 1.13.0 으로 맞는데 README 는 4월 이후 그대로였다.
  이번엔 표를 `releases/latest` + 파일 이름 안내로 바꿔서 버전이 박히지 않게 했다(문서만).
- Why deferred: 직접 다운로드 링크를 README 에 다시 두려면 릴리즈 스크립트 코드 변경이 필요하다.
- Trigger: README 에 버전별 직접 링크를 다시 넣고 싶을 때 — 그때 `post-release.cjs` 가 README 도 갱신·검증하게 한다.
- Owner: 없음

### `src/main` 세션 복원 — 앱 재시작 때 세션을 전부 한꺼번에 띄워 머신이 멈추고 MCP 가 빠진다
- Discovered: 2026-10-10 10:09 앱 재시작. 복원된 Claude 세션 35개의 시작 시각이 전부 1분 안(`ps -axo etime,comm | awk '$2=="claude"'` → 3:22 26개 · 3:23 9개).
- Evidence: 1분 부하 **362**(10코어, `uptime`) → 4분 뒤 160. 복원된 세션 하나에서 MCP 6개(context7·hyperbrowser·slack·sentry·chrome-devtools·unsplash)가
  `connection timed out after 30000ms` 로 빠졌다. MCP 프로세스 139개 — 세션 31개 기준 예상치(약 380)의 1/3 → 다른 세션들도 MCP 없이 떠 있었을 가능성이 크다(세션별 확인은 안 함).
  함께 확인된 것: kill 로 닫은 세션 4개가 이 재시작 때 그대로 되살아났다 — 탭이 남아 있으면 복원 대상이다(`clim close` 로 닫으면 안 돌아온다).
- Why deferred: 리소스 점검 세션(workspace-sweep) 중 발견. 앱 코드 변경은 범위 밖.
- Trigger: 다음에 세션 복원 코드를 만지거나, 재시작 직후 부하·MCP 누락 제보가 다시 나올 때.
- Update 2026-11-06: v1.26.1 업데이트 재시작(09:00:56)에서 다시 잼 — claude 프로세스 65개의 시작 시각이 5초 안(`ps -axo etime,comm`). 31분 뒤 15분 부하 평균이 아직 15.56. 재시작 직후 최고 부하와 MCP 누락은 안 쟀다.
- Fix direction: 복원을 몇 개씩 나눠 띄운다(예: 4개씩, 앞 묶음의 에이전트가 프롬프트를 띄운 뒤 다음). 오래 쉰 세션은 탭만 복원하고 프로세스는 첫 포커스 때 띄우는 선택지.
- Owner: 없음

### `tests/terminal/t26-session-navigation.spec.ts` — 「split view 삭제」가 셸 자식 대기 뒤에도 간헐로 남는다
- Discovered: 2026-10-27 v1.21.0 릴리스 빌드 1회차 사전 점검 — `t26-session-navigation.spec.ts:187` 「deleting a session shown in split view removes its pane」이 `deleteFromSidebar` 의 `expect(row).toHaveCount(0, { timeout: 10_000 })` 에서 실패(Received 1, 24회 확인). 302 passed · 1 failed(12.3m), 게시 없음. 부하 1분 값 38(배치 밖 헤드리스 크롬 4개). 단독 `--repeat-each=3` 3/3, 2회차 빌드 303 passed 로 공개. 로그 `/tmp/climanager-release-121-build-try1.log` → 전체 `/var/folders/cx/yf5b5yt170q7jsdn4xz6pfhr0000gn/T/release-tests-1793070940740.log` · `/tmp/climanager-release-121-t26split.log`.
- 앞 이력: 10-09 v1.13.0 · 10-25 1.18.0(T40) · 10-26 1.19.0(T40) 에 같은 사이드바 삭제 버튼에서 났다. 원인 경로(코드로 확인): `App.tsx` `handleRemoveSession` 이 `hasRunningProcess` 참이면 네이티브 확인 상자를 띄운다 — 숨긴 시험 창에서는 아무도 답하지 않는다. 2026-10-26 PR #62 가 클릭 전에 `hasRunningProcess === false` 를 기다리게 했고 day-1027 #69 가 이 줄을 닫았지만, **대기를 지난 뒤에도 줄이 남았다** — 대기와 클릭 사이에 자식이 생겼는지, 클릭이 hover 전환 중에 빗나갔는지는 아직 모른다.
- 「Ctrl keys」(같은 파일)는 PR #66 뒤 1.21.0 사전 점검 두 번 모두 통과 — 그 줄의 트리거대로 지웠다.
- **재발(트리거 충족)**: 2026-10-29 v1.22.1 릴리스 빌드 1회차 — `:132` 「Cmd+] skips a session deleted from the sidebar」·`:141` 「deleting the active session from the sidebar shows its neighbour」 둘 다 `Delete session` 클릭이 **「performing click action」에서 끝나지 않고** 4.5분 시간 초과(줄이 남은 게 아니라 클릭이 안 돌아옴 → 네이티브 확인 상자 쪽으로 기운다). 단독 `--repeat-each=2` 4회 중 1회 같은 멈춤(`/tmp/climanager-release-1221-t26.log`), 2회차 빌드 345 passed 로 공개. 1회차 로그 `/tmp/climanager-release-1221-build-try1.log` → 전체 `/var/folders/cx/yf5b5yt170q7jsdn4xz6pfhr0000gn/T/release-tests-1793215725560.log`.
- 재발: 2026-10-30 세션 작업 리스트 1차 회귀 묶음(10 스펙 · 스왑 48G) — `:141` 1회 실패(행이 10초 안에 안 사라짐), 단독 재실행 15/15 통과.
- 재발: 2026-10-31 헤더 체크리스트 2차 회귀 묶음(8 스펙 · 스왑 49~54G, 30분 대기 뒤) — `:132` 「Cmd+] skips a session deleted from the sidebar」가 `Delete session` 클릭 「performing click action」에서 4.5분 멈춤(10-29 와 같은 모양). 같은 빌드 계열로 T26 단독 11/11 통과.
- 재발: 2026-11-01 v1.24.0 사전 점검 2·3회차(스왑 49~51G) — `:132` 가 두 번 모두, 3회차에는 `t40-session-tree.spec.ts:156` 「what you looked at … survives a restart」도 같은 `Delete session` 클릭 「performing click action」에서 4.5분 멈춤. 두 시험 단독 `--repeat-each=3` 6/6 통과(16초). 로그 `/tmp/climanager-release-124-build-2.log` · `/tmp/climanager-release-124-build.log` → 전체 `/var/folders/cx/yf5b5yt170q7jsdn4xz6pfhr0000gn/T/release-tests-1793464630529.log` · `-1793467211086.log`.
- 재발: 2026-11-17 v1.35.0 사전 점검(전체 1671건 · 29.9분) — `:132` 「Cmd+] skips a session deleted from the sidebar」 행이 10초 안에 안 사라짐, 같은 회차 T11 은 정리 `ENOTEMPTY`. 둘 다 단독 재실행 12/12 통과 → `--skip-tests` 로 빌드. **트리거는 이미 충족 — 고칠 차례**(위 Fix direction).
- Trigger: 사전 점검·묶음 실행에서 사이드바 삭제 시험이 다시 실패할 때.
- Fix direction: 실패 때 화면(확인 상자 여부)과 `hasRunningProcess` 값을 남긴다 → 원인이 상자면 시험 모드에서 확인을 건너뛰는 길, 빗나간 클릭이면 「hover → 버튼 보임 대기 → 클릭 → 행 사라짐」 재시도. 여러 시험(T26·T40·T45·T52)의 사이드바 삭제를 공용 도우미로 묶는 것은 사람 컨펌.
- Owner: 없음

### `src/renderer/src/components/TerminalView.tsx` — macOS 에서 Option 이 Meta 로 동작하지 않는다
- Discovered: 2026-10-06, 단축키·터미널 키 충돌 점검 중
- Why deferred: Ctrl 충돌 수정과 별개 동작이고, 켜면 Option 으로 특수문자(₩·€ 등)를 치던 사용자의 입력이 바뀐다.
- Trigger: Option+B/F(단어 이동)·Option+Enter 가 안 된다는 제보, 또는 터미널 키 설정을 추가할 때.
- Evidence: `src/` 에 `macOptionIsMeta` 설정이 없다(grep 0건). xterm 기본값은 false 라 Option+B 는 `∫` 를 보낸다.
- Fix direction: Settings > Keyboard 에 "Use Option as Meta" 토글을 두고 xterm 옵션에 연결한다.
- Owner: 없음

### `src/main/AgentStatusResolver.ts` — Codex 세션의 "실행 중"은 훅이 아니라 입력 가로채기에 의존한다
- Discovered: 2026-08-16, 공식 훅 통합 구현 중
- Why deferred: Codex CLI가 제공하는 이벤트가 `agent-turn-complete` **하나뿐**이라 턴 시작 신호가
  존재하지 않는다. 우리 코드로 메울 수 없고 Codex 쪽 기능 추가가 필요하다.
- Trigger: Codex CLI가 turn-start 계열 이벤트(또는 범용 hook 시스템)를 추가하면. 추적 대상:
  `github.com/openai/codex` discussions #2150 (Hook 기능 요청)
- Evidence: `AgentStatusResolver.ts`의 `EVENT_STATUS`에 Codex는 `turn-end`만 매핑된다.
  `src/main/hookScripts.ts`의 `CODEX_NOTIFY_SCRIPT` 주석 참고. 현재는 사용자가 Enter를 치는 순간을
  `CLISessionTracker`가 잡아 running으로 간주한다 — 사용자가 CLI Manager 밖에서 Codex를 조작하면
  (예: 다른 터미널에서 붙임) running이 안 잡힌다.
- Owner: 없음 (외부 의존)

### `src/renderer/src/components/` — 디자인 토큰/컴포넌트 가이드가 없다
- Discovered: 2026-08-16, 저장소 ops 부트스트랩 중 구조 감사가 검출
- Why deferred: 이번 요청은 문서 구조 정리였고, 디자인 가이드를 쓰려면 실제 토큰 체계를 먼저
  정해야 한다. 없는 체계를 문서로 만들어내면 그 문서가 곧 거짓이 된다.
- Trigger: 테마 커스터마이징(root `AGENTS.md`의 Future Improvements)에 착수하거나, 컴포넌트가
  20개를 더 넘어 색·간격이 갈리기 시작할 때
- Evidence: `audit-repository.mjs`가 component/token 파일 27개를 검출했고 인덱스된 디자인 가이드
  없음. 현재 디자인 규칙은 `.claude/rules/tip-box-style.md` 한 건뿐이고 나머지는 컴포넌트마다
  하드코딩된 Tailwind 클래스다 — 패널 배경 `bg-[#1e1e20]` 하나만 해도 9개 파일에 흩어져 있다.
- Owner: Human Review (디자인 방향 결정 필요)

### `src/main/AgentStatusResolver.ts` — OSC title 계층이 인터페이스만 있고 구현이 없다
- Discovered: 2026-08-16, 공식 훅 통합 구현 중
- Why deferred: 훅 경로를 먼저 완성하는 게 우선이었다. `'osc'`는 우선순위 표에 자리만 잡아둔 상태.
- Trigger: 훅을 켜지 않은 사용자에게서 상태 오판 제보가 들어오면. OSC는 설치 없이 정확도가
  올라가는 유일한 구간이라 그때 가치가 가장 크다.
- Reference: Orca에 구현이 있다 — `orca-ref/src/shared/osc-title-extraction.ts`(전역 정규식 대신
  경계 있는 수동 파서, `MAX_OSC_TITLE_CHARS=1024`)와 `agent-title-status.ts`(제목 변화 →
  working/idle 전이 추적, 스피너 글리프 제거로 "종료했는데 계속 working" 방지). 다만 에이전트별
  제목 패턴이 제각각이라 표면적이 크다.
- Evidence: `AgentStatusResolver.ts`의 `SOURCE_RANK`에 `osc: 2` 자리가 있으나 이 소스로
  `applyObservedStatus`를 호출하는 코드가 없다 — `grep -rn "'osc'" src/`의 결과는
  `src/shared/types.ts`의 타입 선언과 주석 2줄뿐이다.
- 2026-11-14 참고 추가: herdr 도 Claude 창 제목의 스피너(Braille·반원 글자)를 「일하는 중」 규칙 `osc_title_working` 으로 쓴다(`src/detect/manifests/claude.toml`). 우리의 1.5초 출력 기준(`DEFAULT_QUIET_MS`)보다 덜 흔들린다.

### `src/main/TerminalManager.ts` + `AgentStatusResolver.ts` — pane 단위 식별자가 없어 이벤트를 cwd로 추측한다
- Discovered: 2026-08-16, Orca 소스 대조 중
- Why deferred: 이미 배포·테스트된 경로를 바꾸는 설계 변경이고, 이번 요청은 참고 조사였다.
- Trigger: 같은 디렉토리에서 에이전트를 2개 이상 돌리는 사용 패턴이 늘어 상태가 안 잡힌다는
  제보가 나오면. 또는 권한 프롬프트를 앱에서 승인하는 기능(훅 **응답**이 필요)을 만들 때.
- Evidence: Orca는 pty에 `ORCA_AGENT_HOOK_PORT`/`ORCA_AGENT_HOOK_TOKEN`/`ORCA_PANE_KEY`를 주입하고
  훅 스크립트가 그 셋이 없으면 즉시 `exit 0` 한다(`orca-ref/src/main/*/hook-service.ts`). paneKey가
  요청에 실려 오므로 매칭 추측이 아예 없다. CLImanger도 `TerminalManager`가 모든 pty를 직접
  띄우므로 전제 조건은 이미 충족한다. 현재는 `AgentStatusResolver.findTerminal`이 cwd가 모호하면
  판정을 포기한다(`t9-agent-modules.spec.ts`의 "a genuinely ambiguous cwd is not guessed at").
- Owner: Human Review (설계 변경 승인 필요)

### `.env.release` — 배포 자격증명이 이 머신에만 있고 백업이 없다
- Discovered: 2026-08-18, 배포 자산 정리 중
- Why deferred: 어디에 백업할지(1Password / 다른 안전한 곳)는 소유자 결정이고, 이번 요청 범위 밖.
- Trigger: 머신 교체·재설치·디스크 장애 전에. 또는 다른 사람이 릴리즈를 돌려야 할 때.
- Evidence: `.env.release`(권한 600, gitignored)에 R2 키 4개가 있고 이 파일이 유일한 사본이다.
  잃으면 Cloudflare에서 키를 재발급해야 하며, 재발급 전까지 `post-release.cjs`가 preflight에서
  막힌다(`R2 credentials missing`).
- Owner: Human Review

### `scripts/sync-node-pty-prebuilds.cjs` — 새 클론·워크트리에서 앱 구동 테스트가 전부 죽는다
- Discovered: 2026-09-11, 워크트리에서 t12~t14를 붙이며
- Why deferred: 이번 범위(사용자 보고 4건) 밖이고, 고치는 방법이 두 갈래라 선택이 필요하다 —
  postinstall이 `electron-builder install-app-deps`를 직접 부르게 할지(설치가 매번 느려진다),
  아니면 SKIP을 경고로 올리고 문서로 안내할지.
- Trigger: 새 머신·새 워크트리에서 `pnpm test:term`을 돌려야 할 때. (CI 는 2026-11-11 PR #117 부터 `ci.yml` 이 install-app-deps 를 직접 돈다.)
- Evidence: `pnpm install --frozen-lockfile` 직후 Electron이 뜨자마자 죽는다 —
  `Cannot find module '../build/Debug/pty.node'` (node-pty가 Node ABI로 빌드돼 있다). postinstall은
  `[node-pty] SKIP: missing prebuilds dir .../prebuilds/darwin-arm64`만 남기고 성공으로 끝난다
  (node-pty@1.0.0에는 그 디렉토리가 아예 없다). 해결: `pnpm exec electron-builder install-app-deps`
  (electronVersion=39.8.10, arm64, 약 30초). 현재는 루트 `AGENTS.md`의 실행 절차에만 적어뒀다.
- Owner: Maintainer

### `src/main/index.ts` — worktree sync가 심링크 경로를 다른 경로로 읽어 워크스페이스를 자기 자신의 워크트리로 등록한다
- Discovered: 2026-09-11, T12를 쓰다가 시딩한 워크스페이스가 이유 없이 하나 늘어서
- Why deferred: 제품 결함이지만 이번 보고 4건과 무관하고, 고치려면 `realpath` 도입이 기존 등록
  경로 비교 전반에 영향을 준다(이미 저장된 워크스페이스 경로도 같이 정규화해야 하는지 판단 필요).
- Trigger: 사용자가 심링크 아래(`/tmp`, 일부 홈 구성) 워크스페이스를 등록했을 때. 또는 워크트리
  목록에 "내가 만든 적 없는 워크트리"가 생겼다는 제보가 오면.
- Evidence: `syncWorktreeWorkspaces()`는 `path.resolve()`로만 비교하는데(`index.ts:440` 부근)
  `git worktree list --porcelain`은 realpath를 돌려준다. macOS에서 `/var/folders/...`(mkdtemp)로
  등록한 워크스페이스를 git이 `/private/var/folders/...`로 보고해 `item.path === parentResolvedPath`
  가 false가 되고, 그 부모 자신이 discovered 목록에 남아 새 워크트리 워크스페이스로 import된다.
  실측: 워크스페이스 3개를 시드했는데 `getWorkspaces()`가 4개를 돌려줬다(home 포함 시 4→5).
- Owner: Maintainer

### `src/main/TerminalManager.ts` — pty가 앱의 환경변수를 통째로 물려받아 에이전트 세션 마커까지 새어 들어간다
- Discovered: 2026-09-22, AI Control API를 실제 Claude Code로 검증하다가
- Why deferred: 이번 범위(AI Control API) 밖이고, 어떤 변수를 걸러야 하는지(CLAUDE_CODE_* 전체인지
  일부인지)는 Claude Code 쪽 의미를 확인해야 정할 수 있다. Finder에서 띄운 배포 앱에는 해당 변수가
  없으므로 일반 사용자는 영향이 없다.
- Trigger: 에이전트 세션 안에서 앱을 띄우는 개발·테스트 흐름(`pnpm dev`를 Claude Code 터미널에서
  실행, Playwright를 에이전트가 실행)에서 내부 Claude Code 세션이 이상하게 동작한다는 제보가 나오면.
- Evidence: Claude Code 세션이 실행한 Playwright → Electron → pty 안의 `claude`가
  `⚠ Transcript saving is off — inherited CLAUDE_CODE_CHILD_SESSION marker`를 띄웠다.
  `createTerminal()`이 `env: { ...process.env, ... }`로 앱 환경을 그대로 넘긴다.
- Owner: Maintainer

### `src/main/ControlApiServer.ts` — MCP 없이 쓰려면 사용자가 curl 을 직접 조립해야 한다
- Discovered: 2026-09-23, Control API 를 스킬로 감싸면서
- Why deferred: 제품에 CLI 를 붙이려면 배포 형태(앱 번들 안의 bin? npx? Homebrew?)와 PATH
  등록 방식을 정해야 하고, 그건 이번 범위 밖이다. 지금은 REST 예제와 유지 관리자의 로컬
  스킬 스크립트(의존성 없는 Node 단일 파일)로 충분하다.
- Trigger: MCP 를 안 쓰는 사용자가 "명령줄에서 쓰고 싶다"고 하거나, 앱과 함께 배포할 CLI 가
  필요해질 때. 참고 구현: `~/skills/macbook-cc/climanager-session/scripts/clim.mjs`
  (발견 파일에서 url·token 을 읽고 REST 만 호출, 종료 코드로 질문 대기/회수/시간 초과 구분).
- Evidence: `docs/architecture/control-api.md`「MCP 없이 쓰기」의 curl 예제는 토큰을 발견
  파일에서 꺼내는 준비 과정을 매번 요구한다.
### `scripts/release.cjs` — 프리플라이트 테스트가 간헐적으로 실패하는데 원인을 못 잡았다
- Discovered: 2026-09-23, v1.9.0 배포 중 두 번
- Why deferred: 실패가 재현되지 않았고(직접 돌린 전체 스위트는 87건 통과), 배포를 멈추고 추적할
  단계가 아니었다. 같은 날 게이트가 실패 내역을 남기도록 고쳤으니(5e3edff) 다음에 재현되면
  어느 스펙인지 바로 나온다.
- Trigger: 다음 릴리즈에서 또 실패하면 그때 남는 `/tmp/release-tests-*.log` 로 스펙을 특정한다.
- Evidence: `--check` 1회차와 `--build` 1회차가 `tests failed` 로 멈췄고, 사이에 돌린
  `pnpm test:term` 은 87 passed (3.7m). 세 번째 `--check` 도 87 passed.
- 2026-10-29 v1.22.0 사전 점검(부하 15~21 · 스왑 49~56GB, 배치 밖 dev 서버·Docker): 1회차 T19-4 「text sent right after Escape arrives whole」 · 2회차 T1 「single visible terminal keeps seq output contiguous」(`last` 228478 / 300000 — `SEQ-DONE` 를 본 뒤에도 화면이 덜 따라옴) 각 1건 실패, 둘 다 단독 3/3 통과(T1 은 gap 0), 3회차 340 passed 로 공개. 로그 `/tmp/climanager-release-122-build-try1.log` · `-try2.log` · `/tmp/climanager-release-122-t19.log` · `-t1.log`. 바꾼 곳과 무관한 시험이 부하 높을 때만 하나씩 걸린다 — 한 회차에 한 건이면 단독 재실행 후 다시 빌드가 지금 절차.
- 2026-11-01 v1.24.0(스왑 49~51G · 부하 49): 세 회차가 매번 다른 시험에서 멈췄다 — 1회차 5건(T2 · T22 · T30 · T64 · T71, 367 passed) · 2회차 T19-4 · T26(370) · 3회차 T26 · T40(370). 기준판 bede9e5 에서도 T22 · T30 이 실패해 회귀가 아니었고, 실패한 시험은 모두 다른 회차 전체 실행에서 통과했다. 그래서 4회차는 두 시험 단독 6/6 확인 뒤 `--build --skip-tests` 로 공개했다(typecheck · build 는 그대로 돎). 로그 `/tmp/climanager-release-124-build-1.log` · `-2.log` · `/tmp/climanager-release-124-build.log` · `-build4.log`. 「한 회차에 한 건」 절차가 부하 높은 날은 세 회차를 먹는다 — 시험 실패만 따로 다시 돌리는 옵션(`--retry-failed`)이 있으면 회차마다 30분을 아낀다.
- Owner: Maintainer

### 개선안 — 여러 AI 세션의 상태 변화를 한 번에 기다리는 `watch`
- Discovered: 2026-09-29, 저녁 매니저 세션이 세션 5~6개를 동시에 관리하며
- Why deferred: 이번엔 외부 스크립트(상태를 20초마다 폴링하고 busy→idle 전환만 알림)로 대신했다.
- Trigger: Control API 개선 작업 착수 시
- Evidence: `wait` 는 세션 하나만 기다린다. 여러 개를 폴링하면 (1) 감시를 다시 거는 사이에 끝난 세션을 놓쳤고
  (2) 백그라운드 셸을 기다리며 잠깐 쉬는 세션을 완료로 잘못 알렸다(화면의 `shell still running` 으로 구분).
  제안: `GET /v1/events` 또는 `POST /v1/wait-any` — busy→idle·질문 대기 전환을 이벤트로, 백그라운드 셸 대기는 제외.
- Evidence 2026-10-31 (AI TOP 100 예선, 인터뷰 세션 8개 + 압축 세션 1개를 `watch-sessions.sh` 스트림 모드로 감시):
  - 한 세션(홍보라)이 12:0x~12:2x 사이 `QUESTION`↔`IDLE` 을 8번 넘게 오갔다. 원인은 아래 「Claude Code 안내 창」 항목이고, 감시에서 그 세션을 `grep -v` 로 빼서야 조용해졌다.
  - 세션이 Bash 명령을 배경으로 돌리고 턴을 끝내면(`1 shell still running`) 일은 계속 도는데 감시는 `IDLE` 로 알렸다 — 위 (2) 와 같은 것이 9개 세션 규모에서 계속 났다.
  - 감시를 Claude Code `Monitor` 로 걸면 30분마다 끝나 다시 걸어야 했다(4시간 동안 6번). 앱 쪽 이벤트 스트림이 있으면 감시 스크립트 재기동이 필요 없다.
  - 재현 명령: `SESSION_PREFIX='AI: aitop' WATCH_STREAM=1 zsh ~/skills/macbook-cc/climanager-session/scripts/watch-sessions.sh` — 안내 창이 뜬 세션 하나만 있어도 같은 줄이 반복된다.
- Owner: 없음

### `src/main/ControlApiService.ts` — 사용자와 AI 가 같은 세션에 동시에 입력하면 글자가 섞인다
- Discovered: 2026-09-30, Control API 가 모든 세션에 닿도록 바꾸면서
  ([`decisions/0006`](decisions/0006-control-api-reaches-every-session.md))
- Why deferred: 접근 규칙을 바꾸는 작업의 범위 밖이고, 막는 방식(사용자 타이핑 중 API 입력 거부 vs 대기열)이
  사람 결정이다.
- Trigger: AI 가 사용자 세션에 입력한 글자가 사용자 입력과 섞였다는 보고가 나올 때
- Evidence: `typeAndSubmit()` 은 화면에 질문이 있는지만 보고 `terminals.writeInput()` 을 부른다. 사용자 키 입력도 같은
  pty 로 바로 간다. 중재하는 코드가 없다.
- Owner: Human Review

### `src/main/TerminalMirror.ts` `showsAwaitingInput` — 일하는 세션도 화면에 대화상자 문구가 있으면 「질문 대기」로 읽힌다
- Discovered: 2026-10-29, fb-1029b 상태 점 작업 중 총괄 관찰(14:30) — 시험 픽스처의 `Esc to cancel` 이 도구 출력으로 화면에 떠 있던 세션 4개가 스피너가 도는데도 `clim sessions`·Related 에서 질문 대기였다
- Why deferred: 이 판정은 API 입력 거부(409, AI Control API 불변식 3)의 안전장치다. 느슨하게 바꾸면 진짜 질문에 글이 들어가 Enter 가 보기를 고를 수 있어 따로 정한다. 사이드바 상태 점(`screenStatus`)은 1.23.0 에서 엄격한 규칙을 이미 쓴다
- Trigger: `clim send` 가 일하는 세션에 409 로 막히거나, Related 「Waiting for you」 가 일하는 세션에 뜬다는 제보
- Evidence: 실제 Claude Code 2.1.312 권한 질문·AskUserQuestion 화면에는 스피너(`esc to interrupt`)도 입력 상자(─ 규칙선 둘 + `❯`)도 없다(fb-1029b `review/climanager/evidence/*-claude-2.1.312.txt`). 제안: `screenStatus` 와 같은 두 규칙 — 작업 중이면 질문 아님, 입력 상자가 있으면 그 아래만 — 을 `showsAwaitingInput` 에도. 먼저 Codex 질문 화면 한 장으로 확인(Codex 입력 상자에는 ─ 규칙선이 없다). T66 의 「API 는 그대로 true」 단언을 같이 바꾼다
- Owner: Human Review

### `src/main/ControlApiService.ts` — API 를 켠 채로 특정 세션만 AI 에게서 잠글 방법이 없다
- Discovered: 2026-09-30, 같은 작업
- Why deferred: 0006 에서 "켜져 있으면 전부 열림"으로 정했다. 해제(release)는 걸려 있던 `wait` 와 아직 다 쓰지 않은 입력만 끊고, 다음 호출은 다시 잡는다.
- Trigger: 사용자가 API 를 끄지 않고 세션 하나를 AI 로부터 지키고 싶다고 할 때
- Evidence: `connect()` 가 표시 없는 세션을 첫 접근에서 다시 표시한다. 0006 의 Reversal 에 설계(세션별 차단 +
  "Connect to AI")를 적어 뒀다.
- Owner: Human Review

### 개선안 — Control API 로 세션 메모 쓰기
- Discovered: 2026-09-29, API 응답에 `memo`(읽기 전용)를 추가하면서
- Why deferred: 쓰기는 AI 가 사용자가 적은 메모를 바꾸게 되는 일이라 허용 여부가 사람 결정이다.
- Trigger: AI 가 작업 인계 노트·진행 상황을 메모에 남기게 하고 싶을 때
- Evidence: 2026-10-26 fb-1026b(PR #62)로 메모가 여러 쪽이 됐다 — 1쪽 `memo`, 2쪽부터 `memoPages`. **읽기는 2026-10-27 day-1027(PR #67)에 넣었다** — API 세션 응답 `memoPages` 는 1쪽부터 모든 쪽(저장소 배열과 뜻이 다르다, `docs/architecture/control-api.md`). 남은 것은 쓰기뿐이다.
- 2026-10-27 사람 답: 「쓰기는 보류하고 싶어. 읽기 관련해서는 좋아.」 — 쓰기는 다시 물을 때까지 그대로 둔다. 2026-12-23 에 생긴 `POST /v1/sessions/:id/memo` 는 다른 맥의 앱만 쓰고 AI 호출은 403 이다(결정 0029).
- Evidence: 읽기는 `describe()` 가 `session.memo` 를 돌려준다. 쓰기 경로는 renderer IPC `update-session-memo`
  (`src/main/index.ts` 1385행 부근)뿐이다. 열 때 고를 것: 덮어쓰기 vs 덧붙이기, 사용자가 메모를 편집 중일 때의 충돌,
  `aiControl` 세션만 허용(기존 경계 유지).
- Evidence 2026-10-31 (AI TOP 100 예선): 인터뷰 세션 8개의 진행(질문 N/100 · 발굴률 X%)을 보려고 각 세션이 자기 장부 파일 첫 줄에
  `<!-- 상태: … -->` 를 쓰고 총괄이 `head -1 ledger/*.md` 로 읽었다. 사이드바에서 한눈에 보이지 않아 사람이 진행을 물을 때마다 총괄이 표로 다시 옮겼다.
  메모 쓰기가 보류라면 대안: 사용자 메모와 **별도인 「AI 상태 한 줄」 필드**(AI 만 쓰고 사람 메모를 건드리지 않음 — 위 충돌 문제를 피한다)를 사이드바 세션 행 아래에.
- Owner: Human Review

### Claude Code 안내 창(「Teach auto mode about your environment?」)이 쉬는 세션을 막는다 — API 로는 닫을 길이 없다
- Discovered: 2026-10-31, AI TOP 100 예선 — auto 모드로 연 인터뷰 세션들.
- Evidence: Claude Code 가 auto 모드 세션이 턴을 마칠 때 `Teach auto mode about your environment? ❯ 1. Yes 2. Not now 3. Don't show again · Enter to confirm · Esc to cancel` 를 띄운다.
  - 이 창은 권한 질문이 아니라 기능 안내인데, 화면 판정이 질문 대기로 읽어 `clim send` 가 종료코드 3 으로 거부됐다(홍보라·고길동 세션, 12:0x).
  - 총괄 AI 가 `clim send <세션> --keys down,enter`(Not now)로 닫으려 하자 총괄 쪽 auto 모드 검사기가 「Auto-Mode Bypass」로 막았다 — 결국 사람이 세션마다 눌러야 했다.
  - 세션이 배경 셸로 턴을 끝낼 때마다 다시 떠서(「Not now」) 같은 세션에 반복된다.
- Why deferred: 어떤 창을 AI 가 대신 닫아도 되는지는 안전 경계(질문 대기 = 입력 거부, AI Control API 불변식 3)라 사람 결정이다.
- Trigger: 사람이 세션마다 이 창을 닫아 달라는 요청을 또 받을 때, 또는 Claude Code 가 비슷한 안내 창을 더 늘릴 때.
- 제안: ① 판정에서 「알려진 안내 창」(권한·AskUserQuestion 이 아님)을 따로 분류해 `awaitingInput` 대신 `tip` 상태로 · ② 앱 설정 「AI 세션의 안내 창은 자동으로 Not now」(허용 목록 문구만) · ③ 화면에 안내 창이 있을 때 사이드바 행에 「사람 확인 필요 — 안내 창」 표시.
- Owner: Human Review

### 세션 템플릿 — auto 모드로 여는 Claude Code 템플릿이 없다
- Discovered: 2026-10-31, AI TOP 100 예선 — 외부 글(관계자 답)을 다루는 세션을 우회 모드(`cldy`) 대신 열려다.
- Evidence: `clim templates` 는 `claude-code`(cldy = 권한 우회) 뿐이다. `--command "claude --permission-mode default --allowedTools …"` 로 연 세션 3개는
  첫 명령 `pwd; ls; ls ..; date` 에서 바로 승인 창에 섰다(허용 목록이 복합 셸을 못 덮음). `--command "claude --permission-mode auto --disallowedTools Agent Task WebFetch WebSearch"` 로 다시 열어 9개가 승인 창 없이 돌았다.
- Why deferred: 템플릿 목록은 사용자 설정이라 기본값을 바꾸는 건 사람 결정이다.
- Trigger: 외부 글을 읽는 세션을 우회 모드 없이 여러 개 열 일이 또 생길 때.
- 제안: 기본 템플릿에 `claude-auto`(`claude --permission-mode auto`)를 추가하고, `clim open --template claude-auto` 로 열 수 있게.
- Owner: Human Review

### 숨긴 세션의 시작 크기 — PR #47 뒤에 남은 것
- Discovered: 2026-10-23 day-1023, PR #47 총괄 독립 리뷰.
- Evidence: #47 은 숨긴 채 만든 세션도 상자 크기로 PTY 를 띄운다. 그래도 남는 경우가 셋이다.
  ① 숨긴 세션은 **보이기 전에 잰 크기**를 그대로 쓴다 — 앱 시작 중 사이드바·글꼴 로딩으로 상자가 최종 크기와 다르거나, 숨긴 동안 창 크기를 바꾸면 처음 볼 때 resize 가 한 번 일어난다(옛 코드보다 확률은 낮다).
  ② 분할 화면에서 숨긴 세션은 **전체 폭**으로 재서 시작하고, 칸에 처음 보일 때 resize 된다(옛 코드와 같음).
  ③ 시험 공백: T41 은 20×5 가드(`MIN_HIDDEN_FIT_COLS`·`MIN_HIDDEN_FIT_ROWS`) · 분할 칸 · 이미 살아 있는 PTY 에 다시 붙는 경로(`existed: true`) · 실제 Claude 를 덮지 않는다.
- Why deferred: #47 이 가장 흔한 원인(80×30 시작)을 없앴고, 남은 셋은 처음 볼 때 resize 를 0 으로 만드는 일이라 위 「높이만 바뀌는 resize」 보정(공용 모듈, 사람 컨펌)과 같이 풀어야 덜 겹친다.
- Trigger: 사람이 높이 보정 공용 모듈을 승인할 때, 또는 #47 뒤에도 재시작·분할 화면에서 표 잘림 제보가 올 때.
- Fix direction: 보이기 직전에 한 번 더 재서 다르면 그때 PTY 를 맞추고(보이기 전이라 잔해가 화면에 안 남음), 분할 칸은 칸 상자로 잰다. T41 에 가드·분할·`existed` 경우를 더하고, 실제 Claude 녹화 재생을 고정 입력으로 쓴다.
- 2026-11-05 resize-anchor-1105 판정: 높이 보정(공용 모듈)과 PTY resize 한 번 묶기는 들어갔다. ①·②는 **안 함** — 보이기 직전에 재든 직후에 재든 PTY resize 는 한 번이라
  SIGWINCH·다시 그리기 횟수는 같고, 그 resize 가 높이만 다르면 이제 무해하다(T86·T87). 폭이 다른 경우(분할 칸·숨긴 동안 창 폭 변경)는 Claude 가 화면만 다시 칠하는 문제라
  미리 재도 「어느 칸에 보일지」를 레이아웃보다 먼저 알아야 해서 위험 대비 이득이 작다. ③ 시험 공백은 그대로(T41 에 가드·분할·`existed` 경우 없음).
- Trigger (갱신): 분할 화면에 처음 띄운 세션에서 표가 끊긴다는 제보(폭 변경 계열)가 오면 ②부터.
- Owner: Human Review

### `tests/terminal/helpers.ts` — 첫 시드 작업 영역이 닫힌 폴더 안이면 앱 구동이 30초 시간 초과
- Discovered: 2026-10-23 day-1023, T45 를 쓰다가(4건 시간 초과).
- Evidence: `launchAppWithWorkspaces` 가 첫 작업 영역 이름이 보일 때까지 기다리는데, 닫힌 폴더 안이면 이름이 안 그려진다. 시드 순서를 바꿔 피했다(T45 주석). 워크트리 시드를 저장소 루트 경로로 주면 시작 때 워크트리 스캔이 지운다는 것도 같은 날 나왔다(T13 패턴).
- Why deferred: 피하는 길이 있고 하네스 변경이다.
- Trigger: 폴더를 닫은 상태를 시드하는 시험을 또 쓸 때.
- Fix direction: 「사이드바가 그려졌다」를 첫 이름 대신 사이드바 루트 요소로 기다린다.
- Owner: 없음

### `scripts/mock-cli/record-claude.cjs` — 녹화 Claude 가 폴더 신뢰 질문에서 꺼지고, 부른 세션에 훅이 붙을 수 있다
- Discovered: 2026-10-23 day-1023, 터미널 잘림 녹화.
- Evidence: cwd 가 HOME 이라 신뢰 질문이 뜨고 기본 선택 「No, exit」로 바로 끝난다. 또 `CLIMANAGER_SESSION_ID` 를 물려받아 녹화 Claude 의 훅이 부른 앱 세션에 붙을 수 있다. 둘 다 처리한 녹화기: `~/Downloads/_batches/day-1023/review/climanager/terminal/evidence/record.cjs`.
- Why deferred: 녹화는 그 날 scratch 녹화기로 했다.
- Trigger: 다음에 실제 CLI 를 녹화할 때.
- Fix direction: 임시 폴더를 cwd 로 쓰고(신뢰는 그 폴더에서 Yes), 자식 환경에서 `CLIMANAGER_SESSION_ID` 를 지운다.
- Owner: 없음

### 링크 허용 규칙이 두 곳에 있다 — 터미널 `ALLOWED_LINK_PROTOCOLS` 와 메모의 http(s) 정규식 (모듈화 사람 컨펌)
- Discovered: 2026-10-23 day-1023, 메모 링크(PR #45).
- Evidence: `src/renderer/src/components/TerminalView.tsx:66` 의 `ALLOWED_LINK_PROTOCOLS` 는 컴포넌트 안에 있어 메모가 못 쓰고, `SessionMemo.tsx` 는 http(s)만 따로 고른다(터미널 허용의 부분집합이라 지금은 안전).
  - 2026-10-24 night-1023: 터미널 판정은 PR #50 이 `src/renderer/src/utils/terminalLinks.ts`(기본 허용 + Settings 의 앱 스킴 · 예약 스킴)로 옮겼다. **트리거가 걸렸다** — 인박스(PR #54)가 링크를 여는 세 번째 곳이다. 렌더러는 `terminalLinks.ts` 를 그대로 쓰지만, API(main) 쪽 예약 스킴 5개(`javascript`·`data`·`vbscript`·`blob`·`about`)는 그 파일의 `RESERVED_SCHEMES` 와 같은 내용을 따로 들고 있다. 메모는 여전히 http(s) 정규식.
- Why deferred: 공용으로 빼면 새 공용 모듈이다 — 사람 컨펌 뒤에 한다(night-1023 팀장 보고 「정할 것」에 올림).
- Trigger: 링크를 여는 곳이 세 번째로 생기거나, 허용 규칙을 바꿀 때. — **걸림(인박스)**. 지금은 사람 컨펌 대기.
- Fix direction: `utils/` 에 허용 판정 함수 하나를 두고 터미널·메모가 같이 쓴다.
- Owner: Human Review

### 분할 화면 칸 헤더에는 ‹ › 와 상위 세션 바로가기가 없다
- Discovered: 2026-10-23 day-1023, PR #46(38121cd5 · 1ae4d3c8).
- Evidence: 단일 화면 헤더(`App.tsx`)에만 넣었다. `SplitTerminalHeader.tsx` 는 칸이 좁아 넣지 않았다(Related 아이콘도 메인 헤더에만 — 0017 의 12-04 고침).
- Why deferred: 제보는 단일 화면 헤더를 가리켰고, 분할 칸은 공간이 없다.
- Trigger: 분할 화면에서도 쓰고 싶다는 제보가 올 때.
- Fix direction: 칸 헤더에는 아이콘만(↰) 넣고, ‹ › 는 활성 칸 기준으로 단일 헤더 자리에 둔다.
- Owner: 없음

### `src/main/screenLines.ts` — Related 줄의 recap 은 Claude Code 의 `※ recap:` 표기에 기댄다
- Discovered: 2026-10-23 day-1023, PR #46(9f4f923e).
- Evidence: `recapOf()` 는 `※ recap:` 로 시작하는 줄 + 들여쓴 이어짐 줄을 읽고 「(disable recaps in /config)」를 뗀다. 형식은 이 맥의 스크롤백 스냅샷에서 확인했고 시험(T34·T50)은 그 모양을 흉내 낸 가짜 화면이다 — 실제 Claude 로 돌린 시험은 없다.
- Why deferred: 지금 형식으로는 맞는다.
- Trigger: Claude Code 업데이트 뒤 Related 줄이 비거나 recap 이 안 보인다는 제보가 올 때.
- Fix direction: 실제 Claude 녹화(`scripts/mock-cli/record-claude.cjs`)에서 recap 줄을 뽑아 T34 고정 입력으로 쓴다.
- Owner: 없음

### `scripts/post-release.cjs` — 링크 커밋을 웹사이트 **주 체크아웃**(`~/Downloads/solhun-web-page`)에 만든다
- Discovered: 2026-10-01, v1.11.0 배포 중(뒤처짐 부분은 2026-10-24 night-1023 preflight 검사로 닫음 — `checkWebsiteUpToDate`).
- Why deferred: 지금은 preflight 가 「깨끗함 · main · origin 과 같음」을 먼저 확인하므로 커밋은 안전하게 들어간다.
- Trigger: 웹사이트 저장소를 다른 세션이 동시에 만지는 날, 또는 주 체크아웃을 main 그대로 두는 규칙을 이 스크립트에도 맞출 때.
- Evidence: `SITE_DIR = ~/Downloads/solhun-web-page` 에서 `git add`·`commit`·`push origin main` 을 한다 — 주 체크아웃은 main 그대로 두고 커밋하지 않는 운영 규칙과 충돌(2026-09-30 확인).
- Fix direction: 임시 워크트리(`git worktree add … origin/main`)에서 링크를 고치고 커밋·push 한 뒤 워크트리를 지운다.
- Owner: Maintainer

### 사이드바로 세션을 닫을 때 Related 짝을 넘길 길이 없다(API 는 1.21 `handTo` 로 된다)
- Discovered: 2026-10-26, 사람 질문 「새 총괄을 만들 때를 대비해 Related 를 옮기는 게 있나」에 답하다가.
- 2026-10-27 day-1027(PR #67): `SessionRelations.inherit(from, to)` + `DELETE /v1/sessions/:id?handTo=<id>` + MCP `close_session` 의 `hand_to` + 스킬 `clim close <옛> --hand-to <새>`(스킬은 1.21.0 공개 뒤 원본에 반영). 자기 자신 · 이미 있는 짝 · 사람이 뺀 짝은 건너뛴다. 총괄 교대는 이것으로 된다.
- 남은 것: 사람이 사이드바에서 닫을 때(`forgetSession`)는 여전히 짝이 전부 사라진다 — 화면에서 「넘기기」 대상을 고르는 흐름이 없다(day-1027 범위 밖으로 정함).
- Why deferred: 사람 결정(2026-10-27 지시문 「화면의 「넘기기」 고르기는 범위 밖」).
- Trigger: 사람이 손으로 닫은 세션의 Related 가 사라졌다는 말이 나올 때.
- Fix direction: 닫기 확인 상자(또는 Related 창)에 「Hand relations to…」 세션 고르기 → 같은 `inherit`. 반나절.
- Owner: 없음

### 터미널 ⌘-클릭 링크는 한글 파일명·이미지 확장자·끊긴 경로를 잡지 않는다
- PR 2026-12-12 night-1212: #360 — 머지 대기(사람). 머지되면 이 줄을 닫는다.
- Discovered: 2026-10-29 fb-1028, 제보 09eff960 · 85703148 작업 세션 A(`A-30-options.md`).
- Evidence: `src/renderer/src/utils/filePathLinkProvider.ts` 정규식은 `\w`·코드 확장자만 본다 — `/private/tmp/…/1-비교표-시안.jpg` 는 링크가 아니다. 1.22.0 은 **선택**(우클릭·⌘⇧O/E·⌘C)만 고쳤다(`terminalPathSelection.ts`).
- Why deferred: 확장자 목록·문자 집합과 URL 오탐 가드를 같이 손봐야 해서 별도 작업.
- Trigger: 한글 경로·사진 경로를 ⌘-클릭해도 안 열린다는 제보.
- Fix direction: 「한글 포함 절대경로 + 이미지·문서 확장자」만 더하고, 들여쓴 이어짐은 `terminalPathSelection` 의 잇기 규칙을 같이 쓴다. T14 에 한글·jpg 경우.
- Owner: 없음

### 앱 안 HTML 보기 — Source 는 500KB 까지만(큰 보고서는 「File too large」)
- Discovered: 2026-11-16 impl-1116 htmlpreview(`feat/html-preview-1116`).
- Evidence: 그리기는 64MB(`src/main/docPreview.ts` `DOC_PREVIEW_MAX_BYTES`)지만 Source 보기(`components/HtmlDoc/HtmlDocView.tsx` `HtmlSource`)는 글 미리보기 `read-file-content` 의 기본 한도 500KB(`src/main/index.ts` `maxSize = 500000`)를 그대로 써서, T147 의 925KB 보고서는 미리보기 창·분할 칸 둘 다 Source 에서 `File too large (925KB)` 가 뜬다. 큰 글을 `react-syntax-highlighter`(Prism)로 한 번에 색칠하는 비용은 재지 않았다.
- Why deferred: 한도를 올리면 렌더러가 몇 MB 를 한 번에 색칠해야 한다 — 가상화된 코드 보기나 색칠 생략이 필요해 이번 명세 밖.
- Trigger: 큰 보고서의 Source 를 앱 안에서 보고 싶다는 말, 또는 `:줄` 링크가 500KB 넘는 HTML 을 가리키는 제보.
- Fix direction: 먼저 925KB·5MB 문서로 색칠 시간을 잰다. 느리면 큰 파일은 색칠 없이(또는 `:줄` 주변 N줄만) 보이고, 한도는 그리기와 같은 64MB 로.
- Owner: 없음

### 앱 안 HTML 보기 — 문서 칸은 끌어 옮기기·⌘W 닫기가 없다
- Discovered: 2026-11-16 impl-1116 htmlpreview.
- Evidence: 세션 칸 머리(`components/SplitTerminalHeader.tsx`)는 끌어 자리 바꾸기(`onReorder` → App `handleSplitReorder`)가 있지만 문서 칸 머리(`components/HtmlDoc/DocSplitPane.tsx`)엔 손잡이가 없다. ⌘W(`useKeyboardShortcuts` `closeActiveSession`)는 활성 칸의 id 로 워크스페이스를 찾는데 `doc:` id 는 없어서 아무 일도 안 한다 — 문서 칸은 머리의 ✕ 로만 닫힌다.
- Why deferred: 명세(「칸 머리 = 경로 + Preview/Source · 브라우저 · 닫기」)에 없었다.
- Trigger: 문서 칸을 쓰면서 자리를 바꾸거나 키로 닫고 싶다는 말.
- Fix direction: `DocSplitPane` 머리에 같은 끌기 데이터(`application/x-session-id` 대신 칸 id)를 붙여 `handleSplitReorder` 를 쓰고, `closeActiveSession` 이 `isDocPaneId` 면 `handleRemoveFromSplit` 을 부르게.
- Owner: 없음

### 분할 칸 이동(⌘`)이 Chat 입력칸에서는 안 먹는다
- Discovered: 2026-11-16 impl-1116 htmlpreview — T147 B 를 쓰다가.
- Evidence: `src/renderer/src/hooks/useKeyboardShortcuts.ts` 는 Chat 단축키(⌘⇧M·⌘⇧I 등)·메모·⌘W 만 입력칸 판정보다 먼저 받고, 그 뒤 `if (tag === 'textarea' && !el.closest('.xterm')) return` 으로 나머지를 버린다. Chat 의 입력칸(`chat-composer`)은 textarea 라 ⌘`·⌘⇧` 가 분할 칸을 옮기지 않는다 — 터미널 보기(xterm textarea)에서는 된다(T26). 문서 칸과 무관한 원래 동작.
- Why deferred: 이번 범위 밖이고, 입력칸에서 어떤 단축키를 받을지는 다른 키와 함께 정해야 한다.
- Trigger: Chat 보기로 분할을 쓰면서 키로 칸을 못 옮긴다는 말.
- Fix direction: `nextSplitPane`·`prevSplitPane` 을 Chat 단축키 묶음처럼 입력칸 판정 앞으로(⌘` 는 글자를 치지 않는다). T26 에 Chat 입력칸에서 누르는 경우를 더한다.
- Owner: 없음

### Chat 입력칸 `@`·`/` 메뉴 — 빠르게 ↓ 를 누르면 선택이 첫 줄로 돌아간다
- Discovered: 2026-12-12 night-1212 흔들리는 시험 작업 세션(#361·#362).
- Evidence: `Composer.tsx` 의 `useEffect(() => setMenuIndex(0), [trigger?.kind, trigger?.query])` 가 passive effect 라 `@` 를 친 직후의 ↓ 보다 늦게 돌 수 있다 — 옛 빌드 탐침에서 대기 없이 30회 중 16회가 첫 줄을 골랐다(시험은 목록이 다 그려질 때까지 기다리게 고침).
- Why deferred: #362(같은 파일의 커서 경쟁) 범위 밖.
- Trigger: 「`@`·`/` 메뉴에서 ↓ 가 안 먹고 첫 줄이 골라진다」 제보, 또는 Composer 를 다시 만질 때.
- Fix direction: 그 초기화를 `useLayoutEffect` 로(#362 의 커서와 같은 계열) + 빠른 ↓ 탐침 시험.
- Owner: 없음

### 참고 — 세션 입력칸 음성 받아쓰기 (omher 사례, 2026-12-20 탐구)

- Discovered: 탐구 세션 `~/.climanager/explore/items/261215-3028a17f.md` — omher(Hermes 데스크톱 앱, MIT `rlaope/oh-my-hermes`)가 채팅 입력칸 받아쓰기를 넣었다. 사람: 「잘 모르겠네, 백로그로 이런 것도 있다 정도로만」.
- Evidence: `apps/omher/src/chat/voice/useVoiceMic.tsx` — 4초 뒤 첫 쉼(RMS<0.015 · 350ms)이나 최대 8초에 녹음을 잘라 한 번에 하나씩 STT 로 보내고, 결과를 커서 자리에 넣되 자동 전송은 하지 않는다(3분·20MB 상한). STT 는 omher 가 아니라 Hermes(로컬 faster-whisper · Groq·OpenAI 등)가 한다. 시연은 스레드 원글 40초 영상 1개(`threads.com/@rlaope/post/Dg4AdzHAuXo`).
- Why deferred: 쓸지 정하지 않았다. 우리에겐 STT 뒷단이 없다(어디서 돌릴지 — 로컬 whisper · 스파크 · 클라우드 API — 가 먼저다).
- Trigger: 세션·Chat 에 말로 지시하고 싶다는 요청이 나올 때.
- Fix direction: 화면 쪽 자르기·삽입·한 번에 하나 로직은 MIT 라 참고 가능. 터미널에서는 글자를 PTY 에 쓰고 Enter 는 치지 않는다.
- Owner: 없음

### 끝난 세션 알림(결정 0037) — 멈춘 일을 끝났다고 알리고, 멈춘 팀장을 다시 돌린다
- Discovered: 2026-12-24 orch-lab 재현(격리 앱 + 가짜 Claude, 진짜 Claude 로는 안 봄).
- Evidence: 일꾼을 Esc 로 멈추면 4/4 로 위 세션에 `[Session finished …]` 이 가고, 이번 턴에 답이 없으면 앞선 일의 답이 붙는다. 멈춰 둔 팀장은 그 일꾼이 끝나면 5/5 로 새 턴을 시작한다.
- Why deferred: 1.61.0 직전이라 기본값만 끔으로 냈다(`TELL_PARENT_WHEN_DONE_DEFAULT`).
- Trigger: 이 알림을 기본 켬으로 돌리기 전에 반드시.
- Fix direction: 마지막 턴이 끊긴 아래 세션은 「멈췄다」고 알리거나 버리고, 끊긴 위 세션에는 다시 말을 걸 때까지 들고 있는다. 진짜 Claude 의 `[Request interrupted by user]` 기록과 답을 쓰다 끊긴 턴으로 시험한다. 같이: 밖에서 `X-Client-Name: finished` 를 쓰면 앱 줄로 보인다(`sanitizeClient`).
- Owner: 없음

### Chat 입력칸 — 칸 폭이 바뀌면 높이를 다시 안 재고, 칩 줄 스크롤 막대가 흰색이다 (2026-12-24 302a5ede 작업 중 발견)
- Discovered: 2026-12-24 Chat 확대 작업의 전후 캡처(v1.61.1 빌드에도 같음).
- Evidence: 창 1280 → 900 분할 두 칸에서 안내 글 「Message Claude (Enter to send)」 둘째 줄이 잘린다 — `Composer.tsx` 높이 계산이 글·배율이 바뀔 때만 돈다. 같은 화면에서 `.chat-composer-status` 가 넘치면 어두운 화면에 흰 가로 스크롤 막대가 뜬다(`scrollbar-width: thin` 이 `::-webkit-scrollbar` 규칙을 끈다 · 스크롤 막대를 늘 보이는 Mac). 확대하면 더 넓은 칸에서도 보인다.
- Why deferred: 확대와 별개인 기존 결함이고, 칩 줄 CSS 는 폰과 같이 쓴다.
- Trigger: 입력칸이나 칩 줄을 다시 만질 때, 또는 같은 제보.
- Fix direction: 입력칸 폭을 `ResizeObserver` 로 보고 높이를 다시 잰다 · 줄에 `scrollbar-color` 를 준다(폰 캡처와 함께).
- Owner: 없음

## Blocked

없음.
