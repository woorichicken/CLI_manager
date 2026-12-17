# Chat 회귀 검사 실행

[검증 구조](../../docs/verification/chat-regression.md)와 [시험 목록](../../docs/verification/chat-regression.json)을 함께 관리한다.
레포 루트에서 의존성을 설치한 후 실행한다. 단일 작업자가 순서대로 실행하며 자동 실행에서는 계정과 모델을 쓰는 T521을 제외한다.

| 명령 | 범위 |
| --- | --- |
| `pnpm test:chat plan` | 제보별 경로와 기대 결과를 출력하고 중복 ID, 없는 스펙, 끊어진 샘플 참조를 검사 |
| `pnpm test:chat versions` | 두 CLI의 버전과 정확히 일치하는 대표 화면 파일 확인 |
| `pnpm test:chat offline` | 저장된 화면과 합성 이벤트로 동작을 검사 |
| `pnpm test:chat watch` | 시작할 때와 두 CLI 중 하나의 버전이 달라질 때 offline 실행 |
| `pnpm test:chat app` | 빌드한 Electron 앱에서 모의 CLI로 검사 |
| `pnpm test:chat all send` | 전송을 공유하는 경로의 offline과 app 스펙을 각각 한 번 실행 |
| `pnpm test:chat all` | 모든 자동 검사. 실계정 확인은 별도 |
| `node --test tests/chat-regression/run.test.mjs` | 검증 목록, 실행 선택, 결과 판정, 업데이트 감지 자체 검사 |

app 또는 all을 실행할 때는 같은 커밋에서 `pnpm exec electron-builder install-app-deps`와 `pnpm build`를 먼저 실행한다.
offline·app·all 뒤에는 plan의 시나리오 ID를 하나 넣을 수 있다. 파일 단위 선택이므로 같은 파일의 다른 시험도 함께 돈다.

watch는 터미널에서 실행한 동안 5분마다 두 CLI의 `--version`만 읽는다. 첫 검사는 즉시 실행하며 다음 검사는 앞선 검사가 끝난 뒤 예약한다.
별도로 설치하는 서비스가 없으며 Ctrl+C로 종료한다. 버전을 읽지 못하거나 시험이 실패하면 종료 코드 1로 멈춘다.
검증 목록에 등록한 샘플의 정확한 버전만 출력한다. 예컨대 0.166은 0.166.1의 직접 증거가 아니다.
새 CLI의 동작은 새 샘플 재생이나 별도 승인된 T521 기록으로 확인한다.

실행 후 JSON의 missing은 빠진 스펙, failures는 다시 실행할 파일과 줄 번호다. 수집 오류·중단·건너뜀·불안정한 결과는 통과로 처리하지 않는다.
문제가 생기면 `pnpm exec playwright test <파일>:<줄> --workers=1 --repeat-each=3`로 확인한다.
T522 내부의 적용 불가 항목은 Playwright 통과 수와 별개다. `T522_OUT` 또는 기본 `tests/terminal/results/current/`의 화면별 JSON을 확인한다.
