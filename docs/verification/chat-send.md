---
description: When changing or proving Chat view sending (message, queue, question card answer, Stop) — what "it was sent" means and which command proves it
authority: Proof map for the Chat send feature (sub-features, drive steps, proof, gaps)
status: active
owner: maintainer
last-reviewed: 2026-12-05
---

# chat-send

세션 헤더의 Chat 보기에서 사람이 쓴 말을 에이전트(Claude Code·Codex·agy·OpenCode)의 입력 상자로 보내고, 질문 카드로 메뉴에 답하고, 일하는 중이면 줄 세운다.
같은 부품을 폰 Chat 이 쓴다(`ChatTransport` — 폰 쪽 접근은 [phone-access](phone-access.md)).

## 사실

- 증명 등급: **P1** — 손 등급(도구 0건 · miss `m26120414593`). PTY 입력 · awaitingInput · 90일 `ConversationService.ts` 67 · `components/ChatView/` 136 커밋
- main: `src/main/ConversationService.ts`(보내기·대기열·질문 답 `answerPrompt`) · `src/main/promptScreen.ts`(화면의 질문 메뉴) · `src/main/screenLines.ts`(입력 상자·일하는 중)
- 화면: `src/renderer/src/components/ChatView/`(Composer·질문 카드·대기열) · Electron 쪽 전송 `utils/electronChatTransport.ts`
- 쓰는 것: 에이전트 PTY 입력 · 읽는 것: 에이전트 대화 기록(`~/.claude/projects/…` 등) — 「보냈다」의 증거는 기록에 그 사람 턴이 생긴 것

## 하위 기능

- `send` — 쉬는 에이전트에 말 + Enter. 입력 상자에 사람이 쓰다 둔 글이 있으면 `input_busy`(한 줄이면 「지우고 보내기」 제안 — T88)
- `queue` — 일하는 중이면 대기열에 두고 턴이 끝나면 보낸다. 안 가면 「Not sent」 줄(`left_input`·`no_agent`·`exited` — T164)
- `answer` — 화면의 질문 메뉴를 카드로 그리고 보기·직접 입력으로 답한다. 보내기 직전 같은 메뉴인지 다시 읽는다(`prompt_changed`)
- `stop` — 일하는 중 화면일 때만 Esc. Claude 가 되돌린 프롬프트는 Chat 입력칸으로(T156·T202)
- `refuse` — 질문이 떠 있으면 글을 보내지 않는다(`awaiting_input`) — Enter 가 강조된 보기를 고르기 때문(Control API 불변식 3 과 같은 이유)

## 사용자 경로

- 사이드바에서 에이전트 세션 → 헤더 Chat(⌘⇧M) → 입력칸(⌘⇧I) → Enter
- 질문이 뜨면 대화 아래 카드 → 보기 누름 또는 번호 입력
- 폰: 세션 → Chat 탭 → 같은 Composer

## 몰아보는 법

에이전트 대신 모의 프로그램을 쓴다 — `scripts/mock-cli/chat-mock.cjs`(Claude/Codex 모양 화면 + 기록 파일 쓰기, 질문 화면은 2.1.312 배치).
손으로 몰 때는 하네스 `verify-climanager` 의 「띄우기」로 격리한 앱을 띄우고, 그 세션의 `cliCommand` 에 chat-mock 을 심는다(T74 의 시드가 본보기).
**이번 회차(2026-12-05)엔 손으로 몰지 않았다** — 아래 증명 스펙이 같은 경로를 지난다.

1. Chat 입력칸에 글 → Enter → 터미널에 모의가 찍은 `ANSWER[n]: <글>`
2. 그 세션의 대화 기록 파일을 다시 읽는다 — 마지막 사람 턴이 그 글
3. 모의 `ASK` → 카드 → 보기 → 모의 `CHOSE: …`

## 증명

- **자동(ship-bar `e2e-changed`)**: `pnpm build` 뒤
  `heavy-run -- pnpm exec playwright test tests/terminal/t74-chat-view.spec.ts --workers=1`
  — 질문 카드·보기 판정을 만졌으면 `t113-chat-gap-r4.spec.ts`·`t164-fb1123-r2-chat.spec.ts`, 화면 읽기 순수 함수는 `t73-chat-view-unit.spec.ts`·`t88-named-input-box-unit.spec.ts`
- 화면: 내 말풍선 + 답 · 터미널의 `ANSWER[n]`
- **기록: 다시 읽은 대화 기록의 사람 턴** — 말풍선만으로는 부족하다(보낸 척 흐린 말풍선이 있다)
- 거절: 질문이 떠 있을 때 글 보내기는 거절되고 모의가 `CHOSE`/`ANSWER` 를 찍지 않는다

## 지금 있는 것과 빈칸 (2026-12-05 대조)

| 하위 기능 | 지금 | 빈칸 |
| --- | --- | --- |
| send · refuse | E2E `t74`(보내기·입력줄 글 있으면 거부·Codex) · 유닛 `t73`·`t88`·`t82` | **CI 에 없다** — 로컬 증명뿐. 이번 회차 미실행 |
| queue | `t74 r2`(대기·Send now·버리기) · `t164`(Not sent·Retry) · `t160`(Enter 가 첫 대기만) | 이번 회차 미실행 |
| answer | `t74`(카드)·`t113`(MCP 확인·Codex 질문)·`t164`(탭 넷)·`t2079-codex-limit-app`(Codex 한도 메뉴) · 유닛 `t112`·`t2079` | 실제 Claude 화면은 사본 픽스처 — 새 Claude 판이 화면을 바꾸면 사본부터 다시 뜬다 |
| stop | `t74 r2` · `t202`(되돌아온 프롬프트) | 이번 회차 미실행 |
| 손 증명 | 없음 | 다음 회차 — 하네스로 chat-mock 세션 하나 |

## 실제 QA

배포 dev 가 없다. ship-bar `post-update-smoke` 에서 실사용 앱의 진짜 Claude Code 세션 하나에 Chat 으로 한 줄 보내고 답을 받는다.
새 Claude Code 판이 나오면(화면이 바뀐다) 질문 카드 하나를 실제로 띄워 답해 본다 — 사본 픽스처는 판이 바뀐 걸 모른다.

## 함정

- 화면은 미러를 flush 한 뒤에만 읽는다 — 아니면 그리기 전 화면을 읽고 카드가 남는다(루트 `AGENTS.md` Chat view 항목)
- Claude Code 2.1.318 부터 일하는 중에 「esc to interrupt」 를 안 찍는다 — 스피너 줄로 판정(`screenLines.isBusyRow`, T94)
- 시험 기록은 합성(`tests/terminal/fixtures/transcripts`) — 실제 대화 기록을 커밋하지 않는다
