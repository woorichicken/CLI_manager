---
description: When Claude Code or Codex changes version, or when changing or proving how a new session's first prompt goes in with its start command
authority: Proof map for the first prompt given with the start command (decision 0033)
status: active
owner: maintainer
last-reviewed: 2026-12-23
---

# first-prompt

새 세션의 첫 말을 시작 명령과 함께 파일로 넘긴다([결정 0033](../decisions/0033-first-prompt-goes-in-with-the-start-command.md)). 등급 **P1** — PTY 입력이고, 틀리면 같은 일을 두 번 시킨다.

## 설치된 CLI 가 아직 이렇게 받는가

`claude < 파일` 은 공식 문서에 없는 동작이다. CLI 판이 바뀌면 이것부터 돌린다. 로그인·토큰을 쓰지 않고 사람 설정도 읽지 않는다. 약 15초.

```bash
python3 scripts/check-first-prompt.py          # claude 만: … check-first-prompt.py claude
```

`OK` = 첫 말이 원문 그대로 한 번 들어가고, 셸이 그 글을 실행하지 않았고, 그 뒤 키보드도 받는다. 마지막 확인: 2026-12-23 claude 2.1.356·2.1.357 · codex 0.178.0 둘 다 OK.

`FAIL` 이면 앱은 멈추지 않는다 — `promptSent: false`·`promptPending: true` 와 까닭(`note`)을 답하고 다시 치지 않는다. 고칠 곳은 `src/main/firstPrompt.ts` `INPUT_FORMS` 한 줄이다.

## 증명

| 무엇 | 명령 |
| --- | --- |
| 어떤 명령에 붙나 · 셸이 글을 실행하지 않나 · 들어간 증거 · 막기 | `pnpm test:term t870-first-prompt-unit` |
| 실제 창과 셸: 한 번만 들어감 · 신뢰 질문 · 앱 재시작 · 터미널 데몬 | `pnpm build && pnpm test:term t871-first-prompt` |

「들어갔다」의 증거는 화면이 아니라 에이전트가 받은 말의 기록(T871 의 `AGENT_LOG`)이다.
