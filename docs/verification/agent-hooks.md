---
description: When changing or proving agent hook install/uninstall (Settings › Agents) — what "installed without breaking the user's config" means and which command proves it
authority: Proof map for the agent hook install feature (sub-features, drive steps, proof, gaps)
status: active
owner: maintainer
last-reviewed: 2026-12-05
---

# agent-hooks

Settings › Agents 에서 Claude Code·Codex 의 공식 훅을 켜면, 앱이 사용자의 `~/.claude/settings.json`·`~/.codex/config.toml` 에 훅 브리지를 넣는다.
이 저장소에서 **사용자가 가진 설정 파일을 고치는 유일한 코드**다. 결정은 [`0001`](../decisions/0001-hook-delivery-via-file-spool.md)·[`0002`](../decisions/0002-wrap-not-replace-user-config.md)·[`0003`](../decisions/0003-keep-heuristic-as-fallback.md).

## 사실

- 증명 등급: **P1** — 손 등급(도구 0건 · miss `m26120414593`). 사용자 설정 파일 쓰기 · settings.json·config.toml · 90일 `HookInstaller.ts` 0 커밋(조용하지만 쓰기 + 권한이라 P1)
- main: `src/main/HookInstaller.ts`(설치·제거·래핑) · `src/main/hookScripts.ts`(sh 브리지) · `src/main/AgentHookBridge.ts`(스풀 감시) · `src/main/AgentStatusResolver.ts`
- 쓰는 것: `~/.claude/settings.json`(hooks·statusLine) · `~/.codex/config.toml`(notify) · 스풀 `$CLIMANAGER_HOME/events/`
- 변경 등급: `HookInstaller.ts`·`hookScripts.ts` 는 ship-bar **T3**(사람 승인)

## 하위 기능

- `install` — 훅·statusLine·notify 를 넣는다. 이미 값이 있으면 지우지 않고 감싸서(chain) 우리 스크립트가 대신 부른다(불변식 3)
- `reinstall` — 다시 설치해도 자기 자신을 감싸지 않는다(마커로 판별 — 무한 재귀 방지)
- `uninstall` — 끄면 감쌌던 원래 값으로 돌아간다(ship-bar 「롤백」의 사용자 설정 파일 항목)
- `deliver` — 훅 이벤트는 HTTP 가 아니라 파일 스풀로, mtime 순으로 처리(불변식 1·4). 브리지 sh 는 항상 `exit 0`(불변식 2)

## 사용자 경로

- Settings › Agents › 「Claude Code — session events」·「Claude Code — usage」·「Codex — turn completion」 스위치 → Save
- 끄기: 같은 스위치를 끄고 Save → 원래 설정으로

## 몰아보는 법

**이번 회차(2026-12-05)엔 손으로 몰지 않았다.** 손으로 몰면 실제 `~/.claude` 를 고친다 — 시험 모드에서 거부되는 것은 켤 때의 설치뿐이다(`hookIntegrationAllowed()`). Settings 의 스위치는 막히지 않는다.
몰려면 **가짜 `$HOME` 과 함께만** `CLIMANAGER_ALLOW_HOOK_INSTALL=1` 을 준다(Electron `userData` 는 `$HOME` 을 안 따르므로 `CLIMANGER_TEST_USERDATA` 도 따로). T11 이 바로 그 왕복이다 — 손 대신 T11 을 돌린다.

## 증명

- **자동(ship-bar `e2e-changed`·`invariant-specs`)**: `pnpm build` 뒤
  `heavy-run -- pnpm exec playwright test tests/terminal/t8-hook-install.spec.ts tests/terminal/t11-ui-round-trip.spec.ts --workers=1`
  (루트 `AGENTS.md` 「Agent Hook Invariants」 = t8·t11)
- 화면: Settings › Agents 스위치가 켜진 채 남음(T11 은 실제로 클릭한다)
- **파일: 가짜 HOME 의 `settings.json`·`config.toml` 을 다시 읽는다** — 기존 statusLine·notify 가 감싸졌고, 끄면 원래 값 그대로
- 거절: 시험 모드에서 허용 플래그 없이는 설치되지 않는다(실제 `~/.claude` 무변화)

## 지금 있는 것과 빈칸 (2026-12-05 대조)

| 하위 기능 | 지금 | 빈칸 |
| --- | --- | --- |
| install · reinstall · uninstall | E2E `t8-hook-install`(**CI 에 있음**) · `t11-ui-round-trip`(UI 로 켜고 끔 — 모듈 시험이 다 초록인 채 남던 Codex notify 삭제를 잡은 유일한 시험) | t11 은 CI 에 없다. 이번 회차 미실행 |
| deliver | `t7-agent-integration` · `t9-agent-modules`(둘 다 CI) | — |
| 손 증명 | 없음 | 손으로 모는 대신 T11 — 실제 홈을 건드릴 위험이 더 크다 |

## 실제 QA

배포 dev 가 없다. 릴리즈 뒤(ship-bar `post-update-smoke`) 이 Mac 에서 Settings › Agents 를 껐다 켜고 `~/.claude/settings.json` 의 원래 statusLine 이 감싸진 채 동작하는지, Claude Code 한 턴에 상태 점이 바뀌는지 본다.
그 전후로 `~/.claude/settings.json` 을 저장소 밖에 복사해 두고 diff 한다.

## 함정

- `userData` 와 `$HOME` 은 따로 격리해야 한다 — 한쪽만 하면 실제 설정 파일을 고친다
- Codex 사용량 창(`primary`/`secondary`)은 위치가 아니라 `window_minutes` 로 가른다(불변식 6)
- 스풀 파일 이름은 랜덤이라 순서가 없다 — mtime 으로 정렬하지 않으면 turn-start·turn-end 가 뒤집힌다
