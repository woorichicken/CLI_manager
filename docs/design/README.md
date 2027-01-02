---
description: When creating or changing a Mac screen, or drawing list rows, buttons, switches, find fields, copy buttons, dialogs or form fields
authority: Approved Mac screen rules, component sizes, states and design token values
status: active
owner: maintainer
last-reviewed: 2026-12-29
---

# 맥 화면을 만들거나 고칠 때

**목록은 좁으면 두 줄, 넓으면 한 줄이다. 실행·편집 단추는 상세에 둔다. 입력을 마치는 단추 하나만 파랑으로 채운다.**

2026-12-26에 화면 규칙 다섯 가지를, 2026-12-27에 단추·스위치·찾기 칸·목록 줄·복사 단추와 창·입력 칸을 비교 화면에 맞춰 공용 부품으로 묶는 안을 승인했다.
새 화면부터 적용하고, 기존 화면은 그 화면을 고칠 때 맞춘다. 맥 앱의 어두운 바탕을 유지한다. Studio의 밝은 모양은 가져오지 않는다.

## 화면 규칙 다섯 가지

| 규칙 | 그리는 법 | 지금 있는 본보기 |
|---|---|---|
| 1. 목록은 두 줄까지 | 좁으면 첫 줄은 제목만, 둘째 줄은 시각·상태를 흐리게 쓰고 넓으면 한 줄에 나란히 둔다. 긴 글과 지난 결과, 단추는 고른 항목의 오른쪽이나 바로 아래에 펼친다. | [봇 작업을 한 줄씩 펼치기](../../src/renderer/src/components/Bots/BotCronSection.tsx) |
| 2. 여덟 항목을 넘으면 찾기 | 거르기 전 목록이 아홉 항목 이상이면 목록 위에 찾기 칸을 둔다. 찾는 동안 결과가 줄어도 칸을 유지하고 열어 둔 상세는 바꾸지 않는다. | [예약 작업 찾기](../../src/renderer/src/components/LoopDashboard/AutocronPanel.tsx) |
| 3. 붙여 넣을 값 옆에 복사 | 이름·맥·폴더 경로 옆에 항상 보이는 복사 단추를 두고, 화면에서 줄인 값도 전체를 복사한다. 상태나 횟수에는 붙이지 않는다. | [루프 상세의 CopyButton](../../src/renderer/src/components/LoopDashboard/OwnerLoops.tsx) |
| 4. 같은 키는 같은 일 | ⌘F는 보고 있는 탭의 찾기 칸으로 초점을 옮기고, 찾기 칸에서 Esc는 검색어부터 지운다. ⌘R은 사이드바가 닫혀 있어도 보고 있는 세션 탭에서 이름을 고치도록 한다. | [메모에서 ⌘F로 찾기](../../src/renderer/src/components/Memos/MemosPage.tsx) |
| 5. 색은 뜻이 있을 때만 | 고른 줄은 어두운 파랑, 기다림은 노랑, 실패는 빨강으로 표시하고 상태를 글로도 쓴다. 끝난 공지에는 대기 색을 쓰지 않는다. 별(중요·별표)의 노랑은 사람이 달아 둔 표시라 기다림과 다른 뜻으로 그대로 쓴다. | [공지 선택과 미전달 수](../../src/renderer/src/components/Notices/NoticesPage.tsx) |

### 예외

별표·인박스·메모 카드·스레드는 글 자체가 내용이므로 두세 줄까지 보여 준다.
Board와 Map에는 목록 배치를 적용하지 않는다. Settings에서는 템플릿·서버·훅·플러그인·Guide 목록, General의 Memo paper, Keyboard의 단축키 묶음에 카드를 유지한다. Chat의 각 줄도 카드를 쓴다. 폰에는 규칙 1과 3만 적용한다.

## 부품을 고를 때

치수는 CSS px다. 같은 줄의 단추와 찾기 칸은 높이를 맞추고, 제목·보조 글·펼친 내용은 같은 선에서 시작한다. 구역 안 여백은 12 또는 16을 쓴다.

| 부품 | 크기와 간격 | 상태와 동작 |
|---|---|---|
| 창 | 폭은 최대 420, 사방 여백은 최소 16, 안쪽 16, 모서리 반경 8. 제목은 14/20 굵기 600, 아래 12. 본문은 12/18 | 바탕은 `--ds-surface`, 선은 `--ds-line`. 뒤 화면은 검정 50%로 덮고 흐리게 하지 않는다. 높이가 모자라면 창 안에서 스크롤한다. 단추는 위로 16 띄우고 오른쪽에 8 간격으로 놓는다. |
| 입력 칸 | 이름은 칸 위에 12/16, 아래 4. 한 줄 입력과 고르기는 높이 28, 긴 글은 줄 수에 맞춘다. 좌우 8, 글자 12/16, 모서리 반경 5, 칸 사이 12 | 이름은 `--ds-ink-2`, 바탕은 흰색 5%, 선은 `--ds-line`이다. 초점을 받으면 선을 `--ds-focus`로 바꾼다. |
| 목록 줄 | 좁은 칸은 높이 52에 위아래 8씩, 제목 20과 보조 글 16. 넓은 칸은 한 줄 36 | 고른 줄만 파랗게 채우고 멈춤은 흐리게 쓴다. 맥 이름과 상태는 상자 없이 쓴다. 봇 작업마다 달력을 반복하지 않고 시각과 펼침 표시는 남긴다. |
| 단추 | 높이 28, 좌우 10, 모서리 반경 5, 그림과 글 사이 6, 단추 사이 8. 그림만 있으면 28×28 안에 그림 14 | 보통은 투명 바탕에 선을 두른다. 주 단추는 파란 바탕에 흰 글자, 삭제는 빨간 글자나 그림이다. 같은 단추를 한 번 더 눌러야 삭제될 때는 두 번째 누름을 기다리는 동안만 빨간 바탕에 흰 글자를 쓴다. 그림만 있는 단추에도 동작 이름을 준다. |
| 스위치 | 44×24, 흰 손잡이 16, 안쪽 4. 행 높이는 최소 46px, 글과 스위치 사이는 최소 16, 이름과 설명 사이는 4 | 끄면 흰색 20% 바탕에 손잡이는 왼쪽, 켜면 초록 바탕에 오른쪽이다. 한 줄 설명과 이름을 스위치에 연결하고 `role="switch"`와 `aria-checked`로 상태를 알린다. |
| 찾기 칸 | 높이 28, 좌우 8, 안쪽 간격 6(결과 수 생략 시 4), 모서리 반경 5, 흰색 5% 바탕. 예약 작업은 맥 선택과 나란히 놓일 때만 폭 152, 그 외에는 전체 폭을 쓴다. 메모는 폭 248이다. | 빈칸에는 돋보기와 안내, 오른쪽에는 연결된 경우에만 ⌘F를 보인다. 입력하면 ×를 보인다. 결과 수를 받으면 `3 / 14` 또는 `No match`도 보인다. 초점을 받으면 선을 밝은 파랑으로 바꾼다. |
| 복사 단추 | 값에서 최소 4 띄우고 28×28 안에 흐린 그림 14. 상세에서는 단추의 위아래 여백을 각각 −6으로 두어 글줄 높이 16과 줄 사이 6을 유지한다. | 성공하면 체크와 `Copied`, 실패하면 경고 그림과 `Could not copy`를 누른 자리에서 오른쪽으로 펼친다. 높이는 28을 유지하고 `role="status"`로 결과를 알린 뒤 1.5초 후 원래 그림으로 돌아간다. |

- **주 단추**는 편집을 마치는 Save, 새로 만드는 폼의 Create 또는 Save & run now 중 하나다. 상세의 Run now와 Start는 누르면 곧장 일이 시작되므로 보통 단추로 둔다. 공지의 Copy와 Edit도 같은 보통 단추다.
- **단추와 스위치**는 쓸 수 없으면 불투명도 40%로 둔다. 키보드 초점선은 바깥으로 2 띄워 두께 2로 그린다.
- **설정 설명**은 한 줄로 요약하고 이름에서 6 띄운 ⓘ(12)에 원문을 둔다. [Settings › Sidebar의 Show Bots](../../src/renderer/src/components/SidebarBotsSetting.tsx)처럼 `title`과 `aria-label`에 같은 원문을 넣는다.

### Settings에 적용할 때

- 묶음 제목은 `h3`와 소개 문단을 유지한다. 스위치 이름 자체가 묶음 제목이면 `Switch`에 `heading`을 준다. 제목 바로 아래 칸은 같은 이름을 `aria-label`로 준다. 별도 이름이 있는 칸에는 `Field`를 쓴다. 설정 검색이 화면의 이름으로 해당 줄을 찾는다.
- 경고, 연결 상태, 오류는 계속 화면에 표시한다. 설명이 없는 목록 줄에는 `SwitchControl`을 쓴다. Chat과 Phone에서 기존 토글 단추의 역할을 유지할 때는 `role="button"`과 `aria-pressed`를 함께 준다.
- Settings 아래의 Save가 주 단추다. 별도로 제출하는 훅·웹훅·서버 양식에는 제출 단추 하나만 파랗게 둔다. Plugins의 Browse는 제출할 때 GitHub에 묻기 때문에 검색어 칸에 `Input`을 쓴다.
- 템플릿 편집과 업데이트 도움말에는 `Dialog`를 쓴다. Settings 자체, 터미널을 담은 Add a Mac, 변경 내역을 보여 주는 플러그인 설치, 긴 라이선스 본문은 기존 창 크기를 유지한다.

### Chat에 적용할 때

- 질문 카드의 입력 칸, 대기 중인 메시지, 터미널에 남은 글, 모델과 문맥 확인, 스레드 창과 칸, 찾기 칸에 공용 부품을 쓴다. 찾기 줄에는 닫는 `×`가 따로 있으므로 찾기 칸을 `clearable={false}`로 두고 순서는 `1 / 3`처럼 옆에 쓴다.
- 답과 내 메시지 아래의 단추는 테두리를 빼고 위아래 여백을 각각 −6으로 두어 줄 높이를 늘리지 않는다. Markdown과 내 메시지는 `CopyButton`, 나머지 세 복사는 서로 구별되는 그림이 필요하므로 그림만 있는 `Button`이다. 복사 결과는 그림으로만 보이고 글은 화면 읽기로 알린다. 결과가 떠 있는 동안 옆 단추가 움직이면 다른 단추를 누르게 된다.
- 메시지를 쓰는 칸과 보내기, 그 아래 칩, 빠른 답, 글 속 링크, 질문의 보기, 도구 줄, 우클릭 메뉴, 전체 화면 그림은 제 모양을 유지한다.
- 폰도 같은 Chat을 그린다. [phone-chat.css](../../src/renderer/src/phone/phone-chat.css)가 공용 부품의 모양을 지우고 폰의 모양을 입힌다. Chat에 공용 부품을 더하면 이 파일에도 폰의 모양을 적는다.

## 글자와 색

| 이름 | 글자 크기 / 줄 높이 | 쓰는 자리 |
|---|---|---|
| `--ds-meta` | 11 / 16 | 시각·건수 |
| `--ds-control` | 12 / 16 | 설명·단추·찾기 |
| `--ds-label` | 14 / 20 | 목록 제목·설정 이름 |
| `--ds-detail-title` | 16 / 24 | 상세 제목만 |

본문·사용자 지정 글꼴·터미널 출력·문서 내용에는 이 크기를 강제하지 않는다.

| 이름 | 값 | 뜻 |
|---|---|---|
| `--ds-page` | `#121216` | 화면 바탕. 더 어두운 기존 목록은 검정 30%를 겹친다. |
| `--ds-surface` | `#1e1e20` | 설정·패널 바탕 |
| `--ds-fill` | `#252526` | 입력·도구 바탕 |
| `--ds-line` | 흰색 10%, 1px | 일반 테두리와 구분선 |
| `--ds-ink` / `--ds-ink-2` | `#e5e7eb` / `#9ca3af` | 일반 글자 / 보조 글자·멈춤·복사 그림 |
| `--ds-selected` | `#1b2740` | 고른 줄의 바탕 |
| `--ds-primary` / `--ds-primary-pressed` | `#2563eb` / `#1d4ed8` | Settings의 Save / 누르는 동안 |
| `--ds-focus` | `#60a5fa` | 초점선 |
| `--ds-switch-on` | `#059669` | 켜진 스위치 |
| `--ds-warning` / `--ds-warning-fill` | `#fcd34d` / 노랑 12% | 대기 글자 / 경고 바탕 |
| `--ds-danger` | `#f87171` | 실패·삭제 |
| `--ds-success` | `#6ee7b7` | 복사 성공 |

## 공용 부품을 쓸 때

맥 화면은 [tokens.css](../../src/renderer/src/design/tokens.css)를 불러온다.
[Tailwind 설정](../../tailwind.config.cjs)에서 연결한 `text-ds-label`, `bg-ds-selected`, `border-ds-line`처럼 역할에 맞는 이름을 쓴다.
폰에는 이 값을 불러오지 않는다.

[components/ui](../../src/renderer/src/components/ui/index.ts)에서 아래 부품을 가져온다. 부품은 접근성 이름과 초점선, 결과 안내를 맡는다.
화면은 실행과 삭제 확인, 목록 거르기, 단축키 연결을 맡는다. `ref`, `data-*`, `title`, `aria-*`는 실제 단추나 입력 칸으로 전달된다.

| 부품 | 쓰는 법과 본보기 |
|---|---|
| [Dialog · DialogActions](../../src/renderer/src/components/ui/Dialog.tsx) | 제목은 `title`, 본문은 자식으로 넣는다. 기본은 전체 창이고 [Related 안의 새 세션](../../src/renderer/src/components/NewSessionDialog.tsx)은 `overlay="parent"`로 부모만 덮는다. 바깥을 눌러 닫는 창만 `onBackdropClick`을 준다. `DialogActions` 안에 취소는 기본 Button, 완료는 primary, [맥 빼기](../../src/renderer/src/components/RemoteHosts/RemoveMacDialog.tsx)는 danger로 넣는다. |
| [Field · Input · Select · TextArea](../../src/renderer/src/components/ui/Field.tsx) | `Field`의 `label`에 이름을 쓰고 `htmlFor`를 칸의 `id`와 맞춘다. 한 줄은 Input, 고르기는 Select, 긴 글은 TextArea에 `rows`를 준다. 칸들을 `space-y-3`으로 묶는다. [프로젝트 고르기](../../src/renderer/src/components/ProjectPicker.tsx)는 Input에 목록 조작을 더한다. |
| [Button](../../src/renderer/src/components/ui/Button.tsx) | 기본은 보통 단추다. 폼을 마칠 때 `variant="primary"`, 삭제할 때 `variant="danger"`를 쓴다. 같은 단추로 삭제를 확인할 때만 `confirming`을 켠다. `iconOnly`에는 `aria-label`이 필요하다. [공지 작성과 저장](../../src/renderer/src/components/Notices/NoticeForm.tsx) · [공지 상세의 Copy와 Edit](../../src/renderer/src/components/Notices/NoticeCard.tsx) |
| [Switch](../../src/renderer/src/components/ui/Switch.tsx) | 이름 `label`, 한 줄 설명 `description`, 원문 `more`를 준다. 화면에서 `checked`와 `onClick`을 연결한다. [Settings › Sidebar](../../src/renderer/src/components/Settings.tsx)의 이름은 설정 검색에 쓰이므로 그대로 둔다. |
| [SwitchControl](../../src/renderer/src/components/ui/Switch.tsx) | 줄에 이름이 이미 있고 설명이 필요 없으면 끝에 스위치만 둔다. 무엇을 켜고 끄는지 `aria-label`로 알리고 `checked`와 `onClick`을 연결한다. [Interface의 Running](../../src/renderer/src/design/InterfaceGallery.tsx)처럼 쓴다. |
| [FindField](../../src/renderer/src/components/ui/FindField.tsx) | 검색어 `value`와 `onChange`를 준다. 일치 수 `matches`와 거르기 전 전체 수 `total`은 함께 준다. [Settings 찾기](../../src/renderer/src/components/SettingsCategoryList.tsx)처럼 아래에 결과가 보이면 둘 다 생략해 입력할 폭을 남긴다. ×는 기본으로 검색어가 있을 때 보인다. `clearable`로 표시 여부를 정하면 검색어가 비어 있어도 누른 단축키를 지울 수 있다. `clearTestId`는 ×의 `data-testid`다. ⌘F를 연결했을 때만 `shortcut`을 켠다. [예약 작업](../../src/renderer/src/components/LoopDashboard/AutocronPanel.tsx)은 좁으면 목록을 먼저 열고, [메모](../../src/renderer/src/components/Memos/MemosPage.tsx)는 찾기 칸 옆에 Important와 정렬(Select)을 둔다. 한글 조합 중에는 Esc로 검색어를 지우지 않는다. |
| [ListRow](../../src/renderer/src/components/ui/ListRow.tsx) | `selected`로 선택을 표시한다. [다른 맥의 예약 작업](../../src/renderer/src/components/LoopDashboard/OwnerCrons.tsx)과 [공지 목록](../../src/renderer/src/components/Notices/NoticesPage.tsx)처럼 `secondary`를 주면 두 줄이다. [봇 목록](../../src/renderer/src/components/Bots/BotsPage.tsx)은 얼굴을 `leading`에 넣고 `aria-pressed={undefined}`로 선택을 `aria-current`에만 표시한다. [봇 작업](../../src/renderer/src/components/Bots/BotCronSection.tsx)처럼 한 줄을 펼칠 때는 `aria-expanded`를 준다. |
| [CopyButton](../../src/renderer/src/components/ui/CopyButton.tsx) | 복사할 대상의 이름 `label`과 전체 값 `value`를 준다. 다른 단추와 한 줄에 놓이면 `keepWidth`를 켜서 결과가 떠도 폭 28을 지킨다. [봇의 Home](../../src/renderer/src/components/Bots/BotDetail.tsx)은 경로를 읽을 수 있을 때만 전체 경로를 복사한다. [루프 상세](../../src/renderer/src/components/LoopDashboard/OwnerLoops.tsx)에서 맥 이름과 경로 옆에 `-my-1.5`를 쓴다. |

창을 여는 화면이 Esc·Enter·한글 조합 처리와 초점 이동, 초안 보관을 맡는다. `layer`는 덮는 영역에, 나머지 HTML 속성은 안쪽 패널에 전달된다.
[별표 창](../../src/renderer/src/components/StarWindow.tsx)은 두 곳에 각각 ref를 연결해 초점을 돌려준다. [Source Control의 PR 입력 칸](../../src/renderer/src/components/GitPanel.tsx)에서 제목의 Enter는 제출하지 않고 설명의 Enter는 줄을 바꾼다. Create PR을 눌러 제출한다.

개발 빌드에서 **Settings › Interface**를 열면 [공용 부품의 상태](../../src/renderer/src/design/InterfaceGallery.tsx)를 한 화면에서 확인할 수 있다.
첫 찾기 칸에 ⌘F로 가서 입력한 뒤 Esc를 누르면 검색어가 지워진다. 한 번 더 누르면 모음이 닫힌다. 아래쪽에서 맥을 고르고 PR 제목을 써 볼 수 있다. 예시의 Create PR은 예시 창만 닫는다.

## 변경을 확인할 때

`pnpm check:publish`에 [디자인 검사](../../scripts/design-check.cjs)가 포함된다. 이것만 보려면 `node scripts/prepublish-check.cjs --only=design`을 실행한다.
PR·push의 CI에서 `checks`는 설치 전에 `--only=secrets`와 `--exclude=design`을 차례로 실행한다.
디자인 검사에는 TypeScript와 PostCSS가 필요하므로 설치 직후 `--only=design`을 실행한다.
릴리즈 사전 검사는 `--exclude=design`으로 디자인 검사만 빼고 나머지를 모두 실행한다.
Git이 추적하는 맥 화면에서 직접 만든 창·입력 칸·스위치·찾기 칸·복사 단추·작은 테두리 단추와 글자 크기·바탕색을 파일별, 종류별로 센다.
창(`dialog`)은 HTML `<dialog>`, `role="alertdialog"`, `aria-modal`이 참인 요소와 화면을 덮고 가운데 정렬하는 고정 레이어를 센다.
고정 레이어는 역할이 없거나 `role="dialog"`일 때 세고, 바로 안쪽에 모달이 있으면 한 번만 센다. 화면을 막지 않는 팝오버는 `role="dialog"`만으로 세지 않는다.
입력 칸(`field`)은 input·select·textarea를 센다. 찾기 칸은 `find`에서만 센다. 단추·체크박스·라디오·색·파일·숨김·이미지·범위 선택용 input은 뺀다.
터미널 출력, 문서 내용, 폰, `components/ui/`, `design/`은 제외한다.

[기록](../../scripts/design-baseline.json)보다 늘거나 줄면 검사가 실패한다. 늘면 표시된 파일과 줄에서 제안한 공용 부품이나 값을 쓴다.
줄면 해당 항목을 검사 결과에 나온 실제 개수로 낮춘다. 0이 된 항목은 지운다. 파일 경로는 `src/renderer/src/`부터의 상대 경로다.
Git이 추적하지만 읽을 수 없는 파일(2 MiB 초과, 작업 트리에 없음, 이진 파일 등)은 비교에서 빼고 파일마다 경고를 한 줄 표시한다.
이때는 기록을 유지한다. Git에서 삭제한 파일의 기록이 남으면 검사가 실패한다.

클래스를 `const style = { action }`으로 묶고 `style.action`을 쓰면 해당 범위의 `action` 선언에서 문자열을 찾는다.
검사는 소스에 적힌 이름·속성·클래스와 값을 살핀다. 실행 중 조합되는 모양과 줄 정렬은 화면에서도 확인한다.
