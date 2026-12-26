---
description: When changing or proving who may reach the phone server (Tailscale owner, paired devices, view-only, revoke) — what "only the right phone gets in" means and which command proves it
authority: Proof map for the phone access and pairing feature (sub-features, drive steps, proof, gaps)
status: active
owner: maintainer
last-reviewed: 2026-12-05
---

# phone-access

Settings › Phone 을 켜면 `127.0.0.1` 의 두 번째 서버가 폰 페이지를 낸다. 들어올 수 있는 것은 이 Mac 의 Tailscale 주인과, 6자리 코드로 짝지은 기기뿐이다.
결정은 [`0009`](../decisions/0009-phone-connection-second-server.md)(파일·문서는 [`0010`](../decisions/0010-phone-reads-only-what-the-chat-names.md)·[`0011`](../decisions/0011-phone-documents-in-a-sandboxed-frame.md) — 이 지도 밖).

## 사실

- 증명 등급: **P1** — 손 등급(도구 0건 · miss `m26120414593`). 기기 밖 · token·tailscale·funnel·pairing·0600 · 90일 `src/main/phone/` 106 커밋(접근 판정 파일 자체는 `phoneAccess.ts` 4 · `PhoneDevices.ts` 4)
- 서버: `src/main/phone/PhoneServer.ts`(경로·Host/Origin) · `phoneAccess.ts`(누가 들어오나 — 순수 함수) · `PhoneDevices.ts`(짝짓기·철회) · `tailscaleStatus.ts`(주인 로그인 읽기만)
- 쓰는 것: 짝지은 기기 목록(해시만 · 0600) · 폰이 보낸 입력은 Chat 보내기 경로([chat-send](chat-send.md))로 PTY 에
- 변경 등급: `phoneAccess.ts`·`PhoneDevices.ts` 는 ship-bar **T3**(사람 승인)

## 하위 기능

- `owner` — Tailscale serve 가 붙인 주인 로그인 머리말 + tailnet XFF 면 짝짓기 없이 들어온다
- `pair` — Mac 이 낸 6자리 코드(10분 · 5회)로 짝짓는다 — 「Code — can type」·「Code — view only」 두 권한
- `refuse` — 머리말 없음·남의 로그인 401 · Funnel(공개 인터넷) 403 · 남의 Host 421 · 남의 Origin POST 403 · `/v1`·`/mcp` 없음
- `view-only` — watch 기기는 읽기만(입력 403)
- `revoke` — 짝 끊기 → 그 기기의 열린 소켓·흐르던 응답까지 끊김(T79)
- `off` — 끄면 소켓 끊김·접속 거부

## 사용자 경로

- Mac: Settings › Phone 켜기 → (Tailscale serve 명령 안내 · QR) → 다른 기기면 「Pair another device」 의 코드 버튼
- 폰: 주소 열기 → 주인이면 바로 목록, 아니면 코드 입력 → 세션 목록 → Chat
- 끊기: Settings › Phone 기기 줄의 Disconnect(전부는 「Disconnect all」) · 사이드바 「Phone on」 ✕ → 확인 → 끄기

## 몰아보는 법

**이번 회차(2026-12-05)엔 손으로 몰지 않았다.** 폰 화면은 앱 안 390×844 창(CDP 터치·배율 3)으로 T76 이 몬다 — Playwright 브라우저는 CI 에 없다.
손으로 몰 때는 하네스 `verify-climanager` 로 격리 앱을 띄우고 Settings › Phone 을 켠 뒤 `curl` 로 거절을 먼저 본다(머리말 없음 401 · `Host: evil` 421).
실기기 터치는 `phone-qa` 스킬 — 합성 이벤트는 증거가 아니다.

## 증명

- **자동(ship-bar `e2e-changed`·`invariant-specs`)**: `pnpm build` 뒤
  `heavy-run -- pnpm exec playwright test tests/terminal/t75-phone-unit.spec.ts tests/terminal/t76-phone.spec.ts tests/terminal/t79-phone-security-unit.spec.ts --workers=1`
  (루트 `AGENTS.md` 의 폰 접근 불변식 시험 = t75·t76·t79)
- 화면: 폰 창의 세션 목록 = Mac 사이드바 순서 · 짝 끊으면 짝짓기 화면
- **저장: 다시 읽은 기기 파일** — 해시만 있고 0600 · 끊은 기기는 빠짐
- 거절: 위 `refuse` 표의 상태 코드 + 끊은 기기의 소켓 입력이 PTY 에 닿지 않음 · Mac PTY 크기 그대로(`resized` 0)

## 지금 있는 것과 빈칸 (2026-12-05 대조)

| 하위 기능 | 지금 | 빈칸 |
| --- | --- | --- |
| owner · refuse | 유닛 `t75`(접근 판정 표) · E2E `t76`(HTTP 접근·Funnel·Host·Origin) | `t75`·`t79` 는 CI 에서 돈다(2026-12-27) · `t76` 은 로컬 증명뿐. 이번 회차 미실행 |
| pair · view-only | `t75`(6자리·10분·5회·해시 0600) · `t76`(짝짓기·보기 전용 403) | 이번 회차 미실행 |
| revoke · off | `t79`(철회된 기기의 열린 소켓·본문 받는 중 철회) · `t76`(끊기·끄기) | 이번 회차 미실행 |
| 실제 Tailscale | 없음 — 시험은 머리말을 흉내 낸다 | 실제 QA 칸 |

## 실제 QA

배포 dev 가 없다. 릴리즈 뒤(ship-bar `post-update-smoke`) 실제 폰으로: Tailscale 주인 계정이면 바로 들어가고, 다른 기기는 코드로만 들어가고, Disconnect 하면 그 폰 화면이 짝짓기로 돌아가는지.
실기기 조작은 `phone-qa` 스킬.

## 함정

- 폰 서버는 Control API 와 **다른 서버**다 — Control API 토큰을 폰에 주지 않는다(0009)
- `adb reverse` 로 붙인 폰은 주소가 localhost 라 「로컬」처럼 보인다 — 접근 판정은 주소가 아니라 머리말·쿠키로 한다
- 폰이 붙었다 떠나도 Mac PTY 크기는 그대로여야 한다(폰은 크기 메시지를 보낼 수 없다 — 렌더링 불변식과 같이 본다)
